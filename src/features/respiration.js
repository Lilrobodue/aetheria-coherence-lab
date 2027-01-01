// features/respiration.js
// Breathing rate, read from the heartbeat.
//
// The heart speeds up on the in-breath and slows on the out-breath. When that wave is clear,
// its speed is the breathing rate. When it is not clear there is no rate: null, never a guess.
// (The old version looked for a peak in the light sensor with a filter that always answered 7.5.)

import { powerIn, peakIn, breathWave } from './beat-spectrum.js';
import { heartRhythm } from './heart-features.js';

// With ordinary breathing the heart often has a slower wave of its own, 5 to 12 a minute, and that
// wave is not breath. So a slow rate is only shown when it stands alone, with no second, faster
// wave beside it, and under 8.5 a minute the HEART rhythm has to be clear too.
function standsAlone(beats, hz) {
  if (hz < 0.142 && heartRhythm(beats).rhythm < 0.5) return false;
  const size = (f) => powerIn(beats, f - 0.03, f + 0.03), step = beats.df;
  for (let f = Math.max(0.2, hz + 0.06); f < 0.42; f += step) {
    if (Math.abs(f - 2 * hz) < 0.03 || Math.abs(f - 3 * hz) < 0.03) continue; // its own echo
    if (peakIn(beats, f - step, f + step) && size(f) > 0.05 * size(hz)) return false;
  }
  return true;
}

/**
 * @param {object|null} beats - from readBeats()
 * @returns {{breathRate:number|null}|null}
 */
export function breathingFromBeats(beats) {
  if (!beats || !beats.power) return null;
  if (!beats.settled) return { breathRate: null };
  const { hz } = breathWave(beats);
  if (!hz || (hz < 0.2 && !standsAlone(beats, hz))) return { breathRate: null };
  return { breathRate: hz * 60 };
}
