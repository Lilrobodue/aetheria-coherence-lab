// coherence/regime-scoring.js
// Per-regime coherence scores, 0 to 1, on one fixed scale.
//
// The scale is the same before the baseline, after it, in the next session and for the next
// person. (Until v34 the baseline swapped a fixed scale for "how unusual is this for you", so
// the same body scored differently a second later.) How far a person has moved from their own
// start is a separate number, `vsStart`: the score now minus the average score of the baseline.
//
//   HEART  how smooth and even the heart's slow wave is        (rhythm, chance already off)
//   GUT    how far the heartbeat swings with the breath        (10 ms = 0, 150 ms = 1, log scale)
//   HEAD   how clearly alpha stands above its neighbours, helped by theta, lowered by beta

import { ZScorer } from '../math/stats.js';

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const real = (v) => v !== null && v !== undefined && isFinite(v);

const SWING_LOW = 10, SWING_HIGH = 150; // ms, peak to trough

// Doc 2 §4.4 weights. Its fourth term, HbDiff (0.20), is left out: the light sensor's oxygen
// figure is a filtered wave around zero, so it goes up and down by itself and has no level.
const HEAD_WEIGHTS = { alpha: 0.35, theta: 0.25, beta: 0.20 };
const HEAD_FULL_DB = 6;

const SCALES = {
  heart: (f) => (real(f.rhythm) ? f.rhythm : null),
  gut: (f) => (real(f.rsaAmplitude)
    ? Math.log(Math.max(f.rsaAmplitude, 1) / SWING_LOW) / Math.log(SWING_HIGH / SWING_LOW) : null),
  head: (f) => (real(f.alphaAbove)
    ? (f.alphaAbove
       + (HEAD_WEIGHTS.theta / HEAD_WEIGHTS.alpha) * Math.max(0, f.thetaAbove)
       - (HEAD_WEIGHTS.beta / HEAD_WEIGHTS.alpha) * Math.max(0, f.betaAbove)) / HEAD_FULL_DB : null),
};

export class RegimeScorer {
  constructor() {
    this._start = { heart: new ZScorer(), gut: new ZScorer(), head: new ZScorer() };
    this._calibrated = false;
  }

  get calibrated() { return this._calibrated; }

  /** Forget the previous session's start. The scale itself never changes. */
  reset() {
    for (const s of Object.values(this._start)) s.reset();
    this._calibrated = false;
  }

  /**
   * Remember where this person started. Called at the end of BASELINE.
   * @param {object} history - feature values over the baseline: { rhythm: [...], rsaAmplitude: [...],
   *   alphaAbove: [...], thetaAbove: [...], betaAbove: [...] }
   */
  calibrate(history) {
    const col = (part, ...keys) => {
      const n = Math.min(...keys.map((k) => history[k]?.length ?? 0));
      const out = [];
      for (let i = 0; i < n; i++) {
        const v = SCALES[part](Object.fromEntries(keys.map((k) => [k, history[k][i]])));
        if (v !== null) out.push(clamp01(v));
      }
      if (out.length >= 3) this._start[part].calibrate(out);
    };
    col('heart', 'rhythm');
    col('gut', 'rsaAmplitude');
    col('head', 'alphaAbove', 'thetaAbove', 'betaAbove');
    this._calibrated = true;
  }

  _score(part, features) {
    const raw = features ? SCALES[part](features) : null;
    if (raw === null || !isFinite(raw)) return null; // not measured is not zero
    const score = clamp01(raw), start = this._start[part];
    return { raw, sigmoid: score, vsStart: start.calibrated ? score - start.baselineMean : null };
  }

  /** @returns {{raw:number, sigmoid:number, vsStart:number|null}|null} `sigmoid` is the 0-1 score */
  scoreHeart(f) { return this._score('heart', f); }
  scoreGut(f) { return this._score('gut', f); }
  scoreHead(f) { return this._score('head', f); }
}
