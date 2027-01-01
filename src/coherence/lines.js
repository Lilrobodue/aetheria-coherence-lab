// coherence/lines.js
// The three lines whose ups and downs are compared: GUT, HEART, HEAD, over the last minute.
//
// Each line has its own average and slow drift taken off first. Without that, any three lines
// look alike just because each one sits near its own average all the time.

import { resampleLinear, bandpass } from '../math/filters.js';

const FS = 4;
const KEEP_SEC = 60;
const MIN_SEC = 40;       // a rhythm of 6 a minute needs a few turns before it can be compared
const MAX_SILENCE_SEC = 6; // nothing new for this long, and there is no line
const MAX_HOLE_SEC = 20;  // a shorter hole inside the minute is bridged with a straight line
const BAND = [0.04, 0.3]; // 2.4 to 18 turns a minute

/** @returns {Float64Array|null} 4 Hz line around zero with size 1, or null when flat or too short */
export function prepareLine(values, times) {
  if (values.length < 16 || times[times.length - 1] - times[0] < MIN_SEC) return null;
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] > MAX_HOLE_SEC) return null;
  const x = resampleLinear(values, times, FS).data, n = x.length;
  let m = 0, sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) m += x[i] / n;
  for (let i = 0; i < n; i++) { const u = i - (n - 1) / 2; sxy += u * (x[i] - m); sxx += u * u; }
  const slope = sxy / sxx;
  const y = bandpass(x.map((v, i) => v - m - slope * (i - (n - 1) / 2)), BAND[0], BAND[1], FS);
  let s = 0;
  for (let i = 0; i < n; i++) s += y[i] * y[i] / n;
  s = Math.sqrt(s);
  if (!isFinite(s) || s <= 1e-6 * Math.max(Math.abs(m), 1e-3)) return null; // flat
  return y.map((v) => v / s);
}

/** The same line started k samples later, its end joined to its beginning. */
export function shiftLine(line, k) {
  const n = line.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = line[(i + k) % n];
  return out;
}

/**
 * Sixteen ways to slide the second and third line against the first. Slid lines keep their own
 * shape but cannot truly move together, so what they still share is luck.
 */
export function chanceShifts(n) {
  const edge = 8 * FS, out = [];
  if (n <= 2 * edge + 8) return out;
  for (let k = 1; out.length < 16 && k < 64; k++) {
    const a = edge + Math.floor((n - 2 * edge) * ((k * 0.618034) % 1));
    const b = edge + Math.floor((n - 2 * edge) * ((k * 0.754878) % 1));
    if (Math.abs(a - b) >= 4 * FS) out.push([a, b]);
  }
  return out;
}

/** The "right now" value, or the slower one in recordings made before there was one. */
const nowOr = (now, slow) => { const v = now === undefined ? slow : now; return v != null && isFinite(v) ? v : undefined; };

/** Collects the three lines from the feature stream. */
export class RegimeLines {
  constructor() { this.reset(); }

  reset() {
    this._l = { gut: { v: [], t: [] }, heart: { v: [], t: [] }, head: { v: [], t: [] } };
    this._heard = {}; // when each part last sent a value
  }

  /**
   * Each value is an average over some seconds, and its moment is the middle of them. The breath's
   * swing takes ten seconds to measure and the heart rate three: written down when they arrive, a
   * wave that all three share would look out of step.
   * @param {object} f - an Aetheria_Features payload  @param {number} t - seconds
   */
  add(f, t) {
    const now = {
      gut: nowOr(f.gut?.swingNow, f.gut?.rsaAmplitude),   // size of the breath's swing right now
      heart: nowOr(f.heart?.hrNow, f.heart?.meanHR),      // heart rate right now
      head: nowOr(f.head?.alphaNow, f.head?.alphaPowerNorm), // alpha share right now
    };
    const lag = { gut: f.gut?.swingLag ?? 0, heart: f.heart?.hrLag ?? 0, head: f.head?.alphaLag ?? 0 };
    for (const k of ['gut', 'heart', 'head']) {
      const l = this._l[k], at = t - lag[k];
      if (now[k] !== undefined && !(l.t.length && at <= l.t[l.t.length - 1])) { l.v.push(now[k]); l.t.push(at); this._heard[k] = t; }
      while (l.t.length && l.t[0] < t - KEEP_SEC) { l.v.shift(); l.t.shift(); }
    }
    this._now = t;
  }

  /** @returns {{gut, heart, head}} prepared lines of one length; null where there is none */
  get() {
    const out = {};
    for (const k of ['gut', 'heart', 'head']) {
      const l = this._l[k];
      out[k] = l.t.length && this._now - this._heard[k] <= MAX_SILENCE_SEC ? prepareLine(l.v, l.t) : null;
    }
    const have = Object.keys(out).filter((k) => out[k]);
    if (have.length > 1) { // cut them all to the same seconds
      const last = (k) => this._l[k].t[this._l[k].t.length - 1], end = Math.min(...have.map(last));
      for (const k of have) out[k] = out[k].slice(0, out[k].length - Math.round((last(k) - end) * FS));
      const n = Math.min(...have.map((k) => out[k].length));
      for (const k of have) out[k] = out[k].slice(-n);
    }
    return out;
  }
}
