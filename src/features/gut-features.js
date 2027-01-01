// features/gut-features.js
// GUT regime features from Doc 2 §3.
// The GUT regime is read through the vagus nerve, not directly from the abdomen: it is how
// far the heartbeat swings with the breath. It comes from the same chest strap as HEART.
//   HEART asks how smooth and even the wave is. GUT asks how deep it is.

import { powerIn, peakIn, breathWave } from './beat-spectrum.js';
import { mean, std } from '../math/stats.js';

// Unlinked jitter (missed or random beats) is spread evenly, so it also fills the strip above
// ordinary breathing. That strip tells how much of the swing is jitter. Drawing the beats on an
// even grid softens the strip, which JITTER makes up for, with room for a lucky draw.
const STRIP = [0.42, 0.5];
const JITTER = 4;
// The highest of several random peaks stands about this many times above their average.
const LUCK = 3;

/** Swing with ordinary breathing (9 to 25 a minute), in ms^2, jitter taken off. */
function quickSwing(beats) {
  const jitter = powerIn(beats, STRIP[0], STRIP[1]) / (STRIP[1] - STRIP[0]);
  return Math.max(0, powerIn(beats, 0.154, 0.42) - JITTER * jitter * (0.42 - 0.154));
}

/** Swing with slow breathing (3 to 9 a minute), in ms^2: one clear wave above what lies beside it. */
function slowSwing(beats) {
  const f = peakIn(beats, 0.045, 0.15);
  if (!f) return 0;
  const half = Math.max(0.02, 1.25 / beats.span), lo = 0.02, hi = 0.2;
  const inPeak = powerIn(beats, f - half, f + half);
  const beside = Math.max(0, powerIn(beats, Math.min(lo, f - half), hi) - inPeak) / (hi - lo - 2 * half);
  return Math.max(0, inPeak - LUCK * beside * 2 * half);
}

const NOW_SEC = 10;

/**
 * Peak to trough, ms, over the last ten seconds only: a line to compare with HEART and HEAD.
 * With ordinary breathing it is read at the speed of the breath, so a slow rise and fall of the
 * heart rate itself does not get in. Slow breathing IS that slow rise and fall: there it is the
 * whole spread.
 */
function swingNow(beats) {
  const end = beats.goodT[beats.goodT.length - 1], ms = [], t = [];
  for (let i = 0; i < beats.good.length; i++) {
    if (beats.goodT[i] > end - NOW_SEC) { ms.push(beats.good[i]); t.push(beats.goodT[i] - end + NOW_SEC / 2); }
  }
  if (ms.reduce((a, b) => a + b, 0) < 6000) return null; // the strap was away for most of it
  const { hz, ordinary } = breathWave(beats);
  if (!ordinary) return 2 * Math.SQRT2 * std(ms);
  const w = t.map((s) => 1 + Math.cos(2 * Math.PI * s / NOW_SEC)), all = w.reduce((a, b) => a + b, 0), m = mean(ms);
  let a = 0, b = 0;
  for (let i = 0; i < ms.length; i++) {
    a += w[i] * (ms[i] - m) * Math.cos(2 * Math.PI * hz * t[i]);
    b += w[i] * (ms[i] - m) * Math.sin(2 * Math.PI * hz * t[i]);
  }
  return 4 * Math.hypot(a, b) / all;
}

/**
 * @param {object|null} beats - from readBeats()
 * @param {object|null} heart - from computeHeartFeatures()
 * @returns {object|null}
 */
export function computeGutFeatures(beats, heart) {
  if (!beats || !beats.power || !heart) return null;
  return {
    hfPower: heart.hf,
    sd1: heart.rmssd === null ? null : heart.rmssd / Math.SQRT2,
    // Peak to trough, ms: how far the heartbeat swings with the breath, slow or ordinary.
    rsaAmplitude: Math.sqrt(8 * (quickSwing(beats) + slowSwing(beats))),
    swingNow: swingNow(beats),
    swingLag: 6.8, // the middle of those ten seconds was this long ago, waiting for the strap included
    settled: beats.settled,
  };
}
