// features/heart-features.js
// HEART regime features from Doc 2 §2, from the gaps between heartbeats.
//
// The HEART score is `rhythm`: how much of the heart's swing sits in one smooth, slow
// wave (0.04 to 0.15 Hz, about 3 to 9 waves a minute). 0 = what random beats give, 1 = one clean wave.

import { powerIn, peakIn } from './beat-spectrum.js';
import { mean, std } from '../math/stats.js';

const SLOW = [0.04, 0.15];
const WHOLE = [0.008, 0.5];
const NOISE_MS2 = 9; // a 3 ms swing is too small to call a wave

// The share random and drifting beats reach by luck (about their 80th percentile), by seconds
// of heartbeat. Short pieces look smooth by accident, so they have to show more.
const CHANCE = [[20, 0.86], [30, 0.78], [40, 0.58], [50, 0.46], [64, 0.35]];
export function chanceShare(span) {
  if (span <= CHANCE[0][0]) return CHANCE[0][1];
  for (let i = 1; i < CHANCE.length; i++) {
    const [s1, c1] = CHANCE[i - 1], [s2, c2] = CHANCE[i];
    if (span <= s2) return c1 + (c2 - c1) * (span - s1) / (s2 - s1);
  }
  return CHANCE[CHANCE.length - 1][1];
}

/** @returns {{rhythm:number, freq:number, share:number}} */
export function heartRhythm(beats) {
  const freq = peakIn(beats, SLOW[0], SLOW[1]);
  const half = Math.max(0.02, 1.25 / beats.span);
  const share = freq ? powerIn(beats, freq - half, freq + half) / (powerIn(beats, WHOLE[0], WHOLE[1]) + NOISE_MS2) : 0;
  const c = chanceShare(beats.heard);
  return { rhythm: Math.max(0, Math.min(1, (share - c) / (1 - c))), freq, share };
}

/**
 * Compute all HEART regime features.
 *
 * @param {object|null} beats - from readBeats()
 * @returns {object|null} null when the heartbeat could not be read. Spectral values are null
 *   until there is enough heartbeat for them.
 */
export function computeHeartFeatures(beats) {
  if (!beats) return null;
  const { rr, ok, made, good } = beats;

  // --- Time-domain HRV: only pairs of good beats that really followed each other ---
  let sq = 0, pairs = 0, over50 = 0;
  for (let i = 1; i < rr.length; i++) {
    if (!ok[i] || !ok[i - 1] || made[i] || made[i - 1]) continue;
    const d = rr[i] - rr[i - 1];
    sq += d * d; pairs++;
    if (Math.abs(d) > 50) over50++;
  }
  const meanRR = mean(good);
  const out = {
    rmssd: pairs ? Math.sqrt(sq / pairs) : null,
    pnn50: pairs ? 100 * over50 / pairs : null,
    sdnn: std(good),
    meanHR: 60000 / meanRR,
    meanRR,
    hrNow: 60000 / mean(good.slice(-3)),
    hrLag: 2.7, // the middle of those three beats was this long ago, waiting for the strap included
    vlf: null, lf: null, hf: null, lfHfRatio: null, hfNorm: null,
    hrvCoherence: null, peakFreq: null, rhythm: null,
    beatShare: beats.share,
    settled: beats.settled,
  };
  if (!beats.power) return out;

  // --- Frequency-domain HRV (Doc 2 §2.2) ---
  out.vlf = powerIn(beats, 0.004, 0.036);
  out.lf  = powerIn(beats, 0.04, 0.15);
  out.hf  = powerIn(beats, 0.154, 0.40);
  out.lfHfRatio = out.hf > 0 ? out.lf / out.hf : 0;
  out.hfNorm = (out.lf + out.hf) > 0 ? out.hf / (out.lf + out.hf) : 0;

  // --- HeartMath-style coherence ratio (Doc 2 §2.3), kept as a recorded detail ---
  const pf = peakIn(beats, 0.04, 0.26);
  const peak = pf ? powerIn(beats, pf - 0.015, pf + 0.015) : 0;
  const total = powerIn(beats, 0.04, 0.26);
  out.hrvCoherence = total > 0 ? Math.min(20, (peak * peak) / (total * Math.max(total - peak, total * 0.01))) : 0;

  const r = heartRhythm(beats);
  out.rhythm = r.rhythm;
  out.peakFreq = r.freq || null;
  return out;
}
