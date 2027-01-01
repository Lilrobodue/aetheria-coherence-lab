// features/beat-spectrum.js
// One spectrum of the heartbeat, used by HEART, GUT and breathing alike.
//
// The window is 64 seconds. A 6-a-minute wave needs that long: the old 16-second pieces
// put 4, 6 and 8 breaths a minute into the same two bins and could not see the wave at all.

import { fftInPlace } from '../math/fft.js';
import { resampleLinear } from '../math/filters.js';
import { std } from '../math/stats.js';
import { cleanBeats, mendBeats } from './rr-clean.js';

export const BEAT_WINDOW_SEC = 64;
export const MIN_SPAN_SEC = 30;      // no spectrum from less than this
export const SETTLED_SPAN_SEC = 55;  // the reading has its full meaning from here
const FS = 4, N = 1024;              // 4 Hz grid, zero-padded: a bin every 0.0039 Hz
const MIN_GOOD_SHARE = 0.7;          // under this too many beats were unreadable
const RECENT_SEC = 8;                // a strap that has slipped shows here first
const HOLE_SEC = 3;                  // no good beat for this long is a hole

/**
 * @param {number[]} rrMs - gaps in ms
 * @param {number[]} tSec - beat times in seconds
 * @returns {object|null} null when there is not enough clean heartbeat to say anything
 */
export function readBeats(rrMs, tSec) {
  if (!rrMs || rrMs.length < 10) return null;
  if (rrMs.slice(-10).every((ms) => ms === rrMs[rrMs.length - 1])) return null; // no heart beats that evenly: stuck
  const from = tSec[tSec.length - 1] - BEAT_WINDOW_SEC;
  let a = 0;
  while (a < tSec.length && tSec[a] < from) a++;
  const { rr, t, made } = mendBeats(rrMs.slice(a), tSec.slice(a));
  const clean = cleanBeats(rr, t);
  if (clean.rr.length < 10 || clean.share < MIN_GOOD_SHARE) return null;
  let recentGood = 0, recentAll = 0;
  for (let i = rr.length - 1; i >= 0 && t[i] > t[t.length - 1] - RECENT_SEC; i--) { recentAll += rr[i]; if (clean.ok[i]) recentGood += rr[i]; }
  if (recentGood < recentAll / 2 || std(clean.rr) < 1) return null; // slipped, or stuck on one number
  const span = clean.t[clean.t.length - 1] - clean.t[0];

  const beats = { rr, made, ok: clean.ok, good: clean.rr, goodT: clean.t, share: clean.share, span, heard: span,
    settled: span >= SETTLED_SPAN_SEC, power: null, df: FS / N };
  if (span < MIN_SPAN_SEC) return beats;

  const x = resampleLinear(clean.rr, clean.t, FS).data, n = Math.min(x.length, N);
  beats.heard = span - fillHoles(x, n, clean.t);
  let m = 0, sxy = 0, sxx = 0, w2 = 0;
  for (let i = 0; i < n; i++) m += x[i] / n;
  for (let i = 0; i < n; i++) { const u = i - (n - 1) / 2; sxy += u * (x[i] - m); sxx += u * u; }
  const slope = sxy / sxx;
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
    w2 += w * w;
    re[i] = (x[i] - m - slope * (i - (n - 1) / 2)) * w;
  }
  fftInPlace(re, im);
  const p = new Float64Array(N / 2 + 1);
  for (let k = 0; k <= N / 2; k++) p[k] = 2 * (re[k] * re[k] + im[k] * im[k]) / (N * w2); // adds up to ms^2
  beats.power = p;
  return beats;
}

/**
 * A strap that drops out for a few seconds leaves a straight line in the middle of the wave, and a
 * steady person would read as unsteady. So a hole is filled with the three waves that fit the
 * beats on both sides of it best. Random beats fit no wave well, so for them this adds little.
 * @returns {number} seconds filled
 */
function fillHoles(x, n, t) {
  const known = new Uint8Array(n).fill(1);
  let holes = 0;
  for (let i = 1; i < t.length; i++) {
    if (t[i] - t[i - 1] <= HOLE_SEC) continue;
    holes += t[i] - t[i - 1];
    for (let k = Math.floor((t[i - 1] - t[0]) * FS) + 1; k < Math.min(n, (t[i] - t[0]) * FS); k++) known[k] = 0;
  }
  if (!holes) return 0;
  const left = Float64Array.from(x.subarray(0, n)), made = new Float64Array(n);
  /** Take the best mix of two shapes out of what is left. Returns how much of it that explains. */
  const fit = (p, q, take) => {
    let pp = 0, qq = 0, pq = 0, px = 0, qx = 0;
    for (let i = 0; i < n; i++) if (known[i]) { const a = p(i), b = q(i); pp += a * a; qq += b * b; pq += a * b; px += a * left[i]; qx += b * left[i]; }
    const det = pp * qq - pq * pq || 1, a = (px * qq - qx * pq) / det, b = (qx * pp - px * pq) / det;
    if (take) for (let i = 0; i < n; i++) { const v = a * p(i) + b * q(i); left[i] -= v; made[i] += v; }
    return a * px + b * qx;
  };
  const wave = (k) => [(i) => Math.cos(2 * Math.PI * k * i / N), (i) => Math.sin(2 * Math.PI * k * i / N)];
  fit(() => 1, (i) => i - (n - 1) / 2, true);
  for (let round = 0; round < 3; round++) {
    let best = 0, at = 0;
    for (let k = Math.ceil(0.03 * N / FS); k <= 0.42 * N / FS; k++) { const v = fit(...wave(k), false); if (v > best) { best = v; at = k; } }
    if (at) fit(...wave(at), true);
  }
  for (let i = 0; i < n; i++) if (!known[i]) x[i] = made[i];
  return holes;
}

/** Power (ms^2) between two frequencies. */
export function powerIn(beats, lo, hi) {
  const { power: p, df } = beats;
  let s = 0;
  for (let k = Math.max(1, Math.round(lo / df)); k <= Math.min(p.length - 1, Math.round(hi / df)); k++) s += p[k];
  return s;
}

/**
 * The wave that looks most like breath.
 * @returns {{hz:number, ordinary:boolean}} hz is 0 when none is clear; ordinary means 9 to 25 a
 *   minute, otherwise it is a slow wave, 3 to 9 a minute
 */
export function breathWave(beats) {
  const half = 0.03;
  const lowHz = peakIn(beats, 0.045, 0.15), highHz = peakIn(beats, 0.15, 0.42);
  const low = lowHz ? powerIn(beats, lowHz - half, lowHz + half) : 0;
  const high = highHz ? powerIn(beats, highHz - half, highHz + half) : 0;
  const lowClear = low / powerIn(beats, 0.02, 0.5) > 0.6 && low > 25;
  // A strong slow wave that is not a perfect curve leaves echoes at two and three times its speed,
  // and its own foot reaches a little past it.
  const echo = lowHz > 0 && ((low > high && highHz - lowHz < 2 * half) || (low > 2 * high &&
    (Math.abs(highHz - 2 * lowHz) < 0.02 || Math.abs(highHz - 3 * lowHz) < 0.02)));
  const highClear = !echo && high / powerIn(beats, 0.15, 0.5) > 0.55 && high > 12;
  // A clear ordinary breath wins, unless the slow wave dwarfs it.
  if (highClear && !(lowClear && low > 6 * high)) return { hz: highHz, ordinary: true };
  return { hz: lowClear ? lowHz : 0, ordinary: false };
}

/** The highest real peak (higher than both neighbours) between two frequencies, or 0. */
export function peakIn(beats, lo, hi) {
  const { power: p, df } = beats;
  let best = 0, at = 0;
  for (let k = Math.ceil(lo / df); k <= Math.floor(hi / df); k++) {
    if (p[k] > best && p[k] >= p[k - 1] && p[k] >= p[k + 1]) { best = p[k]; at = k; }
  }
  return at * df;
}
