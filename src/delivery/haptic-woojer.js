// delivery/haptic-woojer.js
// Woojer Strap 3 haptic driver.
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
    if (hapticFreq !== freqHz) {
      this._sub = new Voice(this.ctx, hapticFreq, this._dest);
      this._sub.fadeTo(this._subAmplitude * TONE_LEVEL, fadeSec);
    }
    this._currentFreq = hapticFreq;
    this._active = true;
  }

  /** Stop the sub-octave oscillator. */
  async stop(fadeSec = 3) {
    this._endSub(fadeSec);
    this._active = false;
    this._currentFreq = null;
  }

  _endSub(fadeSec) {
    if (this._sub) this._sub.end(fadeSec);
    this._sub = null;
  }
}
