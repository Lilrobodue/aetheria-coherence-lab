// delivery/delivery-coordinator.js
// Orchestrates binaural audio + Woojer haptic in sync, and holds the vest voice.
// Subscribes to Aetheria_Prescription events from the policy engine,
// manages crossfades, and publishes Aetheria_Audio / Aetheria_Haptic events.

import { BinauralPlayer } from './audio-binaural.js';
import { WoojerDriver } from './haptic-woojer.js';
import { VestVoice, VEST_LEVEL } from './vest-voice.js';
import { TONE_LEVEL } from './voice.js';
import { playHeartbeatSignature, heartbeatSeconds } from './heartbeat-signature.js';
import { bodyPitch } from '../vest/pitch.js';

const VOLUME_KEY = 'aetheria_lab_volume';
const HEARTBEAT_KEY = 'aetheria_heartbeat_strength';

const saved = (key, fallback, lo, hi) => {
  let v = NaN;
  try { v = parseFloat(localStorage.getItem(key)); } catch {}
  return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
};
const keep = (key, v) => { try { localStorage.setItem(key, String(v)); } catch {} };

/** The volume last chosen, 0 to 1. Starts at half, which is quiet. */
export const savedVolume = () => saved(VOLUME_KEY, 0.5, 0, 1);
/** Heartbeat strength, 0.5 to 1.4 times the tone, or the vest when that is on. (Older versions saved up to 3.) */
export const savedHeartbeat = () => saved(HEARTBEAT_KEY, 1, 0.5, 1.4);
export const saveHeartbeat = (v) => keep(HEARTBEAT_KEY, v);

export class DeliveryCoordinator {
  constructor(bus, config) {
    this.bus = bus;
    this.config = config || {};

    // Create shared AudioContext
    this._audioCtx = null;
    this._binaural = null;
    this._woojer = null;
    this._vest = null;
    this._vestOn = false;
    this._unsubscribers = [];
    this._currentFrequency = null;
    this._heartbeatUntil = 0;
    this._hushed = false; // Stop was pressed while the heartbeat played
    this._initialized = false;
  }

  get currentFrequency() { return this._currentFrequency; }
  get playing() { return this._binaural?.playing || false; }
  /** The three beats of the closing heartbeat are playing, or the tone is just making room for them. */
  get heartbeatPlaying() { return this._initialized && !this._hushed && this._audioCtx.currentTime < this._heartbeatUntil - 3; }
  /** The vest voice, or null before the sound has been started. */
  get vest() { return this._vest; }

  /**
   * Initialize audio (must be called from a user gesture).
   * Web Audio requires user interaction before creating/resuming context.
   */
  async init() {
    if (this._initialized) return;

    this._audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    this._binaural = new BinauralPlayer(this._audioCtx);
    this._binaural.setVolume(savedVolume());
    this._woojer = new WoojerDriver(this._audioCtx, this._binaural.toneBus);
    this._vest = new VestVoice(this._audioCtx, this._binaural.vestBus);
    this._initialized = true;
    if (this._vestOn) this._fitToVest(0);

    console.log('DeliveryCoordinator: audio initialized');
  }

  start() {
    // Subscribe to prescription events from the policy engine
    this._unsubscribers.push(
      this.bus.subscribe('Aetheria_Prescription', (p) => {
        this._onPrescription(p);
      })
    );
    console.log('DeliveryCoordinator: listening for prescriptions');
  }

  stop() {
    for (const unsub of this._unsubscribers) unsub();
    this._unsubscribers = [];
  }

  /**
   * Manually play a frequency (for testing, or manual override).
   * @param {object} freqEntry - from frequencies.json
   * @param {number} [crossfadeSec=4]
   */
  async playFrequency(freqEntry, crossfadeSec) {
    if (!this._initialized) await this.init();

    const fade = crossfadeSec ?? this.config.crossfade_duration_sec ?? 4;
    const carrierBase = this._carrierBase();
    const freq = freqEntry.frequency_hz;

    // Octave-shift frequencies above 963 Hz into sub-bass for binaural delivery
    let beatFreq = freq;
    if (beatFreq > 963) {
      while (beatFreq > 80) beatFreq /= 2;
    }

    console.log(`Delivery: playing ${freq} Hz → beat ${beatFreq.toFixed(1)} Hz (${freqEntry.regime} / root ${freqEntry.digital_root}) — ${freqEntry.name}`);

    // Start binaural (carriers at ~200 Hz, beat at sub-bass for high frequencies)
    await this._binaural.play(beatFreq, carrierBase, fade);

    // Start haptic
    await this._woojer.play(freq, fade);
    this._vest.setTone(freq, fade);

    this._currentFrequency = freqEntry;

    // Publish audio event
    this.bus.publish('Aetheria_Audio', {
      action: 'play',
      frequency_hz: freq,
      regime: freqEntry.regime,
      digital_root: freqEntry.digital_root,
      name: freqEntry.name,
      carrier_base_hz: carrierBase,
      crossfade_sec: fade
    });

    this._publishHaptic(freq);
  }

  _publishHaptic(freq) {
    const hapticFreq = this._vestOn ? bodyPitch(freq) : this._woojer.currentFrequency;
    this.bus.publish('Aetheria_Haptic', {
      action: 'play',
      target_frequency_hz: freq,
      haptic_frequency_hz: hapticFreq,
      octave_shifted: hapticFreq !== freq,
      transducer_id: this._vestOn ? 'woojer_vest_4' : 'woojer_strap_3'
    });
  }

  /**
   * The vest control is on Tone, Flow or Hug (true), or Off (false). With it on, the vest voice plays for
   * the body: the undertone is silent, both carriers sit higher and the tones make a little room.
   * A tone that is playing glides there. What the vest plays is set on `vest`.
   */
  setVestOn(on) {
    if (on === this._vestOn) return;
    this._vestOn = on;
    if (!this._initialized) return;
    this._fitToVest(3);
    if (!on) this._vest.stop();
    if (this._currentFrequency) this._publishHaptic(this._currentFrequency.frequency_hz);
  }

  _carrierBase() {
    return this._vestOn ? this.config.carrier_vest_hz ?? 300 : this.config.carrier_base_hz ?? 200;
  }

  _fitToVest(sec) {
    this._binaural.setCarrier(this._carrierBase(), sec);
    this._binaural.makeRoom(this._vestOn, sec);
    this._woojer.mute(this._vestOn, sec);
  }

  /** Stop all playback. "No tone needed" stops the tone only: the vest may go on. */
  async stopPlayback(fadeSec = 3, { vest = true } = {}) {
    if (!this._initialized) return;
    if (vest) this._vest.stop(fadeSec);
    this._binaural.hushPulses();
    this._hushed = true;
    await this._binaural.stop(fadeSec);
    await this._woojer.stop(fadeSec);
    this._currentFrequency = null;

    this.bus.publish('Aetheria_Audio', { action: 'stop' });
    this.bus.publish('Aetheria_Haptic', { action: 'stop' });
  }

  /**
   * Play the closing heartbeat signature. It plays alone: the tone makes room first.
   * With the vest on it is the vest's own lub-dub, and after Hug it starts at Hug's last pace. Its strength then
   * counts from what the vest played, so it is never a jolt for someone who set Sensation for Hug or eased it off.
   * @param {boolean} [closing=false] true at the end of a session: the tone does not come back.
   * @param {object} [how] { bpm, round }, when they should be something else
   */
  async playHeartbeat(closing = false, { bpm, round = this._vestOn } = {}) {
    if (!this._initialized) await this.init();
    if (this._audioCtx.state === 'suspended') await this._audioCtx.resume();
    if (!closing && this._audioCtx.currentTime < this._heartbeatUntil) return; // one at a time
    const strength = savedHeartbeat() * (this._vestOn ? this._vest.strength * VEST_LEVEL / TONE_LEVEL : 1);
    bpm ??= (this._vestOn && this._vest.lastBeat) || 60;
    const seconds = heartbeatSeconds(bpm);

    let lead = 0;
    if (this._vestOn) {
      const fade = closing ? 3 : 0.8;
      if (this._vest.sounding) lead = fade;
      this._binaural.duckVest(seconds, fade);
      if (closing) this._vest.stop(fade);
    }
    if (this._binaural.playing) {
      lead = closing ? 3 : 0.8;
      if (closing) {
        this._binaural.stop(lead);
        this._woojer.stop(lead);
        this._currentFrequency = null;
        this.bus.publish('Aetheria_Audio', { action: 'stop' });
        this.bus.publish('Aetheria_Haptic', { action: 'stop' });
      } else {
        this._binaural.duck(seconds, lead);
      }
    }

    console.log(`Delivery: playing heartbeat signature (strength ${strength.toFixed(1)}×)`);
    this._heartbeatUntil = this._audioCtx.currentTime + lead + seconds + 3;
    this._hushed = false;
    this._binaural.readyPulses();
    const hz = round ? this._vest.bodyPitch : 64;
    await playHeartbeatSignature(this._audioCtx, this._binaural.pulseBus, hz, strength, lead, { bpm, round });
  }

  /** Set and remember the volume, 0 to 1. */
  setVolume(v) {
    keep(VOLUME_KEY, v);
    if (this._binaural) this._binaural.setVolume(v);
  }

  _onPrescription(p) {
    if (p.action === 'play' && p.frequency) {
      this.playFrequency(p.frequency, p.crossfade_sec);
    } else if (p.action === 'stop') {
      this.stopPlayback(3, { vest: false });
    } else if (p.action === 'heartbeat') {
      this.playHeartbeat(true);
    }
  }
}
