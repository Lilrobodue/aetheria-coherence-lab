// delivery/audio-binaural.js
// Web Audio binaural beat generator.
//
// For each target frequency f, generates two sine carriers — one per ear —
// whose difference equals f. The left ear keeps one steady carrier for the
// whole session; the right ear crossfades from tone to tone.
//
// Carriers are placed in the 200-400 Hz range (comfortable hearing).
//
//   voices -> tone bus -> room -> volume -> limiter -> speakers
//   heartbeat ------> pulse bus -^
//   vest voice -----> vest bus --^

import { TONE_LEVEL, Glide, Ramp, Voice, makeLimiter } from './voice.js';

/** The tones' level while the vest is on, -1.9 dB. Two tones crossing (0.24) and the vest (0.08) then
 *  stay under the limiter's knee (0.28). The higher carriers sound louder, so the ears hardly notice. */
const VEST_ROOM = 0.8;

export class BinauralPlayer {
  constructor(audioContext) {
    const ctx = this.ctx = audioContext || new (window.AudioContext || window.webkitAudioContext)();
    this._volume = ctx.createGain();
    this._volume.gain.value = 0.25; // half on the slider, until the saved volume is set
    const limiter = makeLimiter(ctx);
    this._volume.connect(limiter);
    limiter.connect(ctx.destination);

    this._room = ctx.createGain();
    this._room.connect(this._volume);
    this._roomLevel = new Ramp(this._room.gain, 1);
    this._toneBus = ctx.createGain();
    this._toneBus.connect(this._room);
    this._toneLevel = new Glide(this._toneBus.gain, 1);
    this._pulseBus = ctx.createGain();
    this._pulseBus.connect(this._volume);
    this._pulseLevel = new Glide(this._pulseBus.gain, 1);
    this._vestBus = ctx.createGain();
    this._vestBus.connect(this._volume);
    this._vestLevel = new Glide(this._vestBus.gain, 1);

    this._merger = ctx.createChannelMerger(2);
    this._merger.connect(this._toneBus);

    // Current playing state
    this._left = null;
    this._right = null;
    this._rights = [];        // the right ear's voices that still sound, also those fading out
    this._carrierHz = 200;
    this._carrier = null;     // the glide of the left ear's carrier; the right ear keeps its distance to it
    this._currentFreq = null;
    this._playing = false;
  }

  get playing() { return this._playing; }
  get currentFrequency() { return this._currentFreq; }

  /**
   * Play a binaural beat at the target frequency.
   * If already playing, crossfades from the current frequency.
   *
   * @param {number} targetFreqHz - the binaural difference frequency
   * @param {number} [carrierBaseHz=200] - base carrier frequency
   * @param {number} [crossfadeSec=4] - crossfade duration
   */
  async play(targetFreqHz, carrierBaseHz = 200, crossfadeSec = 4) {
    // Resume AudioContext if suspended (Chrome autoplay policy)
    if (this.ctx.state === 'suspended') await this.ctx.resume();

    // Left ear: one carrier that stays. Two of them crossing would beat against each other.
    this.setCarrier(carrierBaseHz, crossfadeSec);
    if (!this._left) {
      this._left = new Voice(this.ctx, carrierBaseHz, this._merger, 0, 0);
      this._carrier = new Ramp(this._left.osc.frequency, carrierBaseHz);
    }
    const now = this.ctx.currentTime;
    if (this._carrier.end <= now) this._left.osc.frequency.value = carrierBaseHz;
    this._left.fadeTo(TONE_LEVEL, crossfadeSec);

    // Right ear: the old tone glides down while the new one glides up.
    if (this._right) this._right.end(crossfadeSec);
    this._right = new Voice(this.ctx, this._carrier.at(now) + targetFreqHz, this._merger, 0, 1);
    this._right.beat = targetFreqHz;
    if (this._carrier.end > now) this._follow(this._right, now);
    this._rights = [...this._rights.filter((v) => v.until > now), this._right];
    this._right.fadeTo(TONE_LEVEL, crossfadeSec);

    this._currentFreq = targetFreqHz;
    this._playing = true;
  }

  /** Fade out and stop current playback. */
  async stop(fadeSec = 3) {
    if (!this._playing) return;
    this._left.fadeTo(0, fadeSec);
    this._right.end(fadeSec);
    this._right = null;
    this._playing = false;
    this._currentFreq = null;
  }

  /** Move both ears' carriers together. The difference between the ears, which is the tone, stays as it is. */
  setCarrier(hz, sec = 3) {
    if (hz === this._carrierHz) return;
    this._carrierHz = hz;
    if (!this._left) return;
    const now = this.ctx.currentTime;
    this._carrier.to(hz, sec, now);
    for (const v of this._rights) if (v.until > now) this._follow(v, now);
  }

  /** A right-ear voice goes along with the carrier's glide from here on. */
  _follow(voice, now) { this._carrier.draw(voice.osc.frequency, now, this._carrier.end - now, voice.beat); }

  /** While the vest is on, the tones make a little room for it. */
  makeRoom(on, sec = 3) { this._roomLevel.to(on ? VEST_ROOM : 1, sec, this.ctx.currentTime); }

  /** Make room for the heartbeat: the tone dips, and comes back by itself after `sec` seconds. */
  duck(sec, downSec = 0.8, upSec = 3) { this._dip(this._toneLevel, sec, downSec, upSec); }

  /** The same for the vest. */
  duckVest(sec, downSec = 0.8, upSec = 3) { this._dip(this._vestLevel, sec, downSec, upSec); }

  _dip(level, sec, downSec, upSec) {
    const now = this.ctx.currentTime;
    level.to(0, downSec, now);
    level.to(1, upSec, now + downSec + sec);
  }

  /** Quiet any heartbeat that is still sounding (Stop was pressed). */
  hushPulses() {
    this._pulseLevel.to(0, 0.3, this.ctx.currentTime);
  }

  readyPulses() { this._pulseLevel.to(1, 0.02, this.ctx.currentTime); }

  /** Set the volume, 0 to 1 as on the slider. Squared, so the slider feels even to the ear. */
  setVolume(v) {
    const x = Math.max(0, Math.min(1, v));
    this._volume.gain.setTargetAtTime(x * x, this.ctx.currentTime, 0.1);
  }

  /** Get the AudioContext (for Woojer driver to share). */
  get audioContext() { return this.ctx; }

  /** Where the chest undertone joins the tone. */
  get toneBus() { return this._toneBus; }

  /** Where the heartbeat joins. */
  get pulseBus() { return this._pulseBus; }

  /** Where the vest voice joins. */
  get vestBus() { return this._vestBus; }
}
