// delivery/haptic-woojer.js
// Woojer haptic driver: the undertone for the Strap 3, or for the Vest 4 with the vest control on Off.
// With the vest control on, the vest voice (vest-voice.js) plays for the body and this stays silent.
//
// The Woojer receives the same stereo signal as the headphones through
// the passive splitter. For frequencies within Woojer range (1-800 Hz),
// the binaural beat naturally produces tactile sensation.
//
// For frequencies ABOVE 800 Hz, this driver mixes a sub-octave sine
// into the stereo channels at controlled amplitude. The headphones hear
// it as a subtle bass undertone; the Woojer feels it as the dominant signal.

import { TONE_LEVEL, Voice } from './voice.js';

export class WoojerDriver {
  constructor(audioContext, destinationNode) {
    this.ctx = audioContext;
    this._dest = destinationNode;
    this._sub = null;
    this._subAmplitude = 0.15; // the undertone, as a share of the tone
    this._currentFreq = null;
    this._active = false;
    this._muted = false;
  }

  get active() { return this._active; }
  get currentFrequency() { return this._currentFreq; }

  /**
   * Play a haptic frequency. If the target exceeds the Woojer's 800 Hz
   * upper range, plays the sub-octave (freq/2) instead.
   *
   * @param {number} freqHz - target frequency
   * @param {number} [fadeSec=4] - glides in step with the tone
   */
  async play(freqHz, fadeSec = 4) {
    // Determine the haptic frequency
    let hapticFreq = freqHz;
    while (hapticFreq > 800) {
      hapticFreq /= 2; // drop octaves until in Woojer range
    }

    this._endSub(fadeSec);

    // If the haptic freq matches the binaural target, the Woojer already
    // receives it through the passive splitter — no extra oscillator needed.
    // Only add a sub-octave oscillator when we've octave-shifted.
    this._shifted = hapticFreq !== freqHz;
    this._currentFreq = hapticFreq;
    this._active = true;
    this._startSub(fadeSec);
  }

  /** The vest plays for the body instead: the undertone fades out, and comes back with the vest off. */
  mute(muted, fadeSec = 3) {
    if (muted === this._muted) return;
    this._muted = muted;
    if (muted) this._endSub(fadeSec); else this._startSub(fadeSec);
  }

  /** Stop the sub-octave oscillator. */
  async stop(fadeSec = 3) {
    this._endSub(fadeSec);
    this._active = false;
    this._currentFreq = null;
  }

  _startSub(fadeSec) {
    if (this._muted || !this._active || !this._shifted) return;
    this._sub = new Voice(this.ctx, this._currentFreq, this._dest);
    this._sub.fadeTo(this._subAmplitude * TONE_LEVEL, fadeSec);
  }

  _endSub(fadeSec) {
    if (this._sub) this._sub.end(fadeSec);
    this._sub = null;
  }
}
