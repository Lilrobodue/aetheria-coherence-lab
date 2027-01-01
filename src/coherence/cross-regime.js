// coherence/cross-regime.js
//
// Cross-regime coherence — Doc 2 §5. Two questions about the GUT, HEART and HEAD lines:
//   triunePLV     do they rise and fall together?
//   harmonicLock  do their speeds stand in a simple ratio (3:2, 2:1, 3:1 ...)?
//
// v2.0: chance is taken off both, so 0 means "no more than luck".
//   - The lines used to be cut into three different frequency bands before they were compared.
//     Two rhythms of different speed cannot keep step, so the number was the filter's, not the
//     person's. All lines are now compared in one band (see lines.js).
//   - The ratio test asked for a match within 1.5%, which any random pair of speeds hits about
//     one time in three. A line now has to have one clear speed before it is tested, and the
//     share that luck would hit is taken off.

import { instantaneousPhase } from '../math/hilbert.js';
import { fftInPlace } from '../math/fft.js';
import { chanceShifts } from './lines.js';

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

/** How much two phase tracks agree: 1 = always at the same point of the wave, 0 = unrelated. */
function agreement(a, b, shift) {
  const n = a.length;
  let s = 0;
  for (let i = 0; i < n; i++) s += Math.cos(a[i] - b[(i + shift) % n]);
  return s / n;
}

/** Togetherness of two lines with luck taken off, 0 to 1; null when a line is missing. */
export function computePLV(phaseA, phaseB) {
  if (!phaseA || !phaseB) return null;
  const seen = agreement(phaseA, phaseB, 0);
  const luck = mean(chanceShifts(phaseA.length).map(([k]) => Math.abs(agreement(phaseA, phaseB, k))));
  return Math.max(0, Math.min(1, (seen - luck) / (1 - luck)));
}

/** @param {{gut, heart, head}} lines - from RegimeLines.get() */
export function computeTriunePLV({ gut, heart, head }) {
  const [g, h, d] = [gut, heart, head].map((x) => (x ? instantaneousPhase(x) : null));
  const plvGH = computePLV(g, h), plvHD = computePLV(h, d), plvGD = computePLV(g, d);
  const have = [plvGH, plvHD, plvGD].filter((v) => v !== null);
  return { triunePLV: have.length ? mean(have) : null, plvGH, plvHD, plvGD };
}

// --- Harmonic lock ---

const HARMONIC_RATIOS = [
  9/8,   6/5,   9/7,   4/3,   3/2,   5/3,   9/5,   2/1,
  9/4,   3/1,   9/2,   6/1,   9/1,
];
const TOLERANCE = 0.015;
const MIN_FREQ_SEPARATION_HZ = 0.01;
const LUCKY_SHARE = 0.36; // of random pairs of speeds in this band that hit a ratio
const CLEAR_SHARE = 0.5;  // of a line's movement that has to sit at one speed

/** The one clear speed (Hz) of a line, or null when it has none. */
export function clearSpeed(line) {
  const N = 1024, n = Math.min(line.length, N), re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < n; i++) re[i] = line[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)));
  fftInPlace(re, im);
  const p = (k) => re[k] * re[k] + im[k] * im[k], df = 4 / N;
  let total = 0, at = 0;
  for (let k = Math.round(0.03 / df); k <= Math.round(0.32 / df); k++) { total += p(k); if (!at || p(k) > p(at)) at = k; }
  let near = 0;
  for (let k = at - 5; k <= at + 5; k++) if (k > 0) near += p(k);
  if (!(total > 0) || near / total < CLEAR_SHARE) return null;
  const l = p(at - 1), c = p(at), r = p(at + 1), bend = l - 2 * c + r;
  return (at + (Math.abs(bend) > 1e-12 ? 0.5 * (l - r) / bend : 0)) * df; // the top of the curve through three points
}

/**
 * Share of pairs whose speeds stand in a simple ratio, right now, with luck taken off.
 * Can dip below zero for one moment: averaged over time, unrelated lines come to 0.
 * @returns {number|null} null when fewer than two lines are measured
 */
export function detectHarmonicLock({ gut, heart, head }) {
  const lines = [gut, heart, head].filter(Boolean);
  if (lines.length < 2) return null;
  const speeds = lines.map(clearSpeed).filter(Boolean);
  let hits = 0, pairs = 0;
  for (let i = 0; i < speeds.length; i++) for (let j = i + 1; j < speeds.length; j++) {
    const hi = Math.max(speeds[i], speeds[j]), lo = Math.min(speeds[i], speeds[j]);
    if (hi - lo < MIN_FREQ_SEPARATION_HZ) continue;
    pairs++;
    if (HARMONIC_RATIOS.some((r) => Math.abs(hi / lo - r) / r < TOLERANCE)) hits++;
  }
  return pairs ? (hits / pairs - LUCKY_SHARE) / (1 - LUCKY_SHARE) : 0;
}
