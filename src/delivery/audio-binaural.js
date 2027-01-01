// delivery/audio-binaural.js
// Web Audio binaural beat generator.
//
// For each target frequency f, generates two sine carriers — one per ear —
// whose difference equals f. The left ear keeps one steady carrier for the
// whole session; the right ear crossfades from tone to tone.
//
// Carriers are placed in the 200-400 Hz range (comfortable hearing).
//
//   voices -> tone bus -> volume -> limiter -> speakers
//   heartbeat -> pulse bus -^

import { TONE_LEVEL, Glide, Voice, makeLimiter } from './voice.js';

export class BinauralPlayer {
  constructor(audioContext) {
    const ctx = this.ctx = audioContext || new (window.AudioContext || window.webkitAudioContext)();
    this._volume = ctx.createGain();
    this._volume.gain.value = 0.25; // half on the slider, until the saved volume is set
    const limiter = makeLimiter(ctx);
    this._volume.connect(limiter);
    limiter.connect(ctx.destination);

    this._toneBus = ctx.createGain();
    this._toneBus.connect(this._volume);
    this._toneLevel = new Glide(this._toneBus.gain, 1);
    this._pulseBus = ctx.createGain();
    this._pulseBus.connect(this._volume);
    this._pulseLevel = new Glide(this._pulseBus.gain, 1);

    this._merger = ctx.createChannelMerger(2);
    this._merger.connect(this._toneBus);

    // Current playing state
    this._left = null;
    this._right = null;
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
    if (!this._left) this._left = new Voice(this.ctx, carrierBaseHz, this._merger, 0, 0);
    this._left.osc.frequency.value = carrierBaseHz;
    this._left.fadeTo(TONE_LEVEL, crossfadeSec);

    // Right ear: the old tone glides down while the new one glides up.
    if (this._right) this._right.end(crossfadeSec);
    this._right = new Voice(this.ctx, carrierBaseHz + targetFreqHz, this._merger, 0, 1);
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

  /** Make room for the heartbeat: the tone dips, and comes back by itself after `sec` seconds. */
  duck(sec, downSec = 0.8, upSec = 3) {
    const now = this.ctx.currentTime;
    this._toneLevel.to(0, downSec, now);
    this._toneLevel.to(1, upSec, now + downSec + sec);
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
}
