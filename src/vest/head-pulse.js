// vest/head-pulse.js
// A second pulse, from the headband's light sensor: the strongest beat in half a minute of it.
//
// It speaks only when that beat is clear. Then it was within 3 a minute of a finger sensor 99 times
// in 100 (public data, 28 people lying awake); the pulse number of the headband library itself was
// right half the time. It never sets the vest's beat. It is only a witness against the strap.

import { fft } from '../math/fft.js';

const MIN_SEC = 25;
const CLEAR = 0.5;            // share of the signal that sits at the pulse and at twice its speed
const LOWEST = 0.67, HIGHEST = 2.2; // 40 to 132 a minute

/**
 * @param {number[]|Float64Array} wave - the pulse wave, the last half minute, newest last
 * @param {number} rate - samples a second
 * @returns {{bpm:number, clear:boolean}|null} null when there is too little of it
 */
export function headPulse(wave, rate) {
  const n = Math.min(wave?.length ?? 0, Math.round(30 * rate));
  if (!(rate > 0) || n < MIN_SEC * rate) return null;
  const x = new Float64Array(8192), from = wave.length - n;
  if (n > x.length) return null;
  let m = 0;
  for (let i = 0; i < n; i++) m += wave[from + i] / n;
  for (let i = 0; i < n; i++) x[i] = (wave[from + i] - m) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)));
  const { re, im, N } = fft(x), df = rate / N, power = (k) => re[k] * re[k] + im[k] * im[k];
  let at = 0, all = 0;
  for (let k = Math.ceil(LOWEST / df); k * df < HIGHEST; k++) if (!at || power(k) > power(at)) at = k;
  for (let k = Math.ceil(0.5 / df); k * df < 8; k++) all += power(k);
  const around = (f) => { let s = 0; for (let k = Math.ceil((f - 0.1) / df); k * df < f + 0.1; k++) s += power(k); return s; };
  return { bpm: at * df * 60, clear: all > 0 && (around(at * df) + around(2 * at * df)) / all > CLEAR };
}
