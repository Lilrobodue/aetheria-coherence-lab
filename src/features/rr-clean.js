// features/rr-clean.js
// Beat times and beat clean-up. Everything that reads the heartbeat uses these two.
//
// A heart strap sends one packet a second, often with two beats in it. Those beats
// did not happen at the same moment, so the packet's arrival time is not a beat time.
// The gaps between beats (R-R) are measured by the strap itself and are exact:
// adding them up gives the true beat times.

const MAX_DRIFT_SEC = 2.5; // re-anchor when beat time and arrival time part by more than this

/** Turns R-R gaps into beat times. Feed it every packet, in order. */
export class BeatClock {
  constructor() { this.last = null; }

  reset() { this.last = null; }

  /**
   * @param {number[]} rrMs - the gaps in this packet, oldest first
   * @param {number} arrival - when the packet arrived (seconds)
   * @returns {number[]} one time per gap, always increasing
   */
  add(rrMs, arrival) {
    if (!rrMs.length) return [];
    const total = rrMs.reduce((a, b) => a + b, 0) / 1000;
    const end = this.last === null ? null : this.last + total;
    // First packet, a pause in the signal, or lost beats: the last beat happened about now.
    let t = (end === null || Math.abs(end - arrival) > MAX_DRIFT_SEC)
      ? Math.max(arrival - total, this.last ?? -Infinity)
      : this.last;
    const times = rrMs.map((ms) => { t += ms / 1000; return t; });
    this.last = t;
    return times;
  }
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

/**
 * Puts back plain slips of the strap. A gap twice (or three times) the usual one is two (or three)
 * beats with one missed between them. Two short gaps that add up to one usual gap are one beat
 * counted twice. An early beat and the wait after it add up to two. Only the split is made up:
 * the time it covers was measured. Anything less plain is left for cleanBeats.
 *
 * @returns {{rr:number[], t:number[], made:boolean[]}} made marks gaps that were split evenly
 */
export function mendBeats(rr, t) {
  const out = { rr: [], t: [], made: [] }, n = rr.length;
  const put = (ms, at, made) => { out.rr.push(ms); out.t.push(at); out.made.push(made); };
  const split = (ms, at, k) => { for (let j = k - 1; j >= 0; j--) put(ms / k, at - j * ms / k / 1000, true); };
  const near = (ms, usual) => Math.abs(ms - usual) < 0.15 * usual;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, Math.min(i - 6, n - 13)), mid = median(rr.slice(a, a + 13));
    // What a beat here should be: between the last and the next one that look like beats. The
    // middle value alone is too far off at the top and bottom of a deep, slow breath.
    const fits = (ms) => Math.abs(ms - mid) < 0.2 * mid;
    const last = out.rr.slice(-3).reverse().find(fits);
    const between = (from) => { const next = rr.slice(from, from + 4).find(fits); return last && next ? (last + next) / 2 : last || next || mid; };
    const x = rr[i], y = i + 1 < n ? rr[i + 1] : 0, one = between(i + 1), usual = between(i + 2), k = Math.round(x / one);
    if (k >= 2 && k <= 3 && near(x / k, one)) split(x, t[i], k);
    else if (x < 0.75 * usual && y && y < 0.75 * usual && near(x + y, usual)) put(x + y, t[++i], false);
    else if (x < 0.8 * usual && y > 1.2 * usual && near((x + y) / 2, usual)) split(x + y, t[++i], 2);
    else put(x, t[i], false);
  }
  return out;
}

/**
 * Sets aside beats that cannot be real: an extra beat, a missed beat, a skipped beat.
 * Each beat is compared with the middle value of the five around it, so a big, smooth
 * breathing swing is kept and a single odd beat is not. A beat far from the
 * middle value of the thirteen around it that also got there in one jump is odd too: that
 * catches several odd beats close together, which would vouch for each other.
 *
 * @param {number[]} rr - gaps in ms
 * @param {number[]} t - beat times in seconds, increasing
 * @returns {{rr:number[], t:number[], ok:boolean[], share:number}}
 *   rr and t hold the good beats only; ok marks every beat given; share is the part of the
 *   time that good beats cover, 0 to 1.
 */
export function cleanBeats(rr, t) {
  const n = rr.length, ok = new Array(n).fill(false), outRR = [], outT = [];
  let good = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, Math.min(i - 2, n - 5)), b = Math.max(0, Math.min(i - 6, n - 13));
    const near = median(rr.slice(a, a + 5)), wide = median(rr.slice(b, b + 13));
    const jump = Math.max(i ? Math.abs(rr[i] - rr[i - 1]) : 0, i < n - 1 ? Math.abs(rr[i + 1] - rr[i]) : 0);
    ok[i] = rr[i] >= 300 && rr[i] <= 2200 && Math.abs(rr[i] - near) <= 0.2 * near
      && !(Math.abs(rr[i] - wide) > 0.25 * wide && jump > 0.25 * wide) && (i === 0 || t[i] > t[i - 1]);
    if (ok[i]) { outRR.push(rr[i]); outT.push(t[i]); good += rr[i] / 1000; }
  }
  const span = n ? t[n - 1] - t[0] + rr[0] / 1000 : 0;
  return { rr: outRR, t: outT, ok, share: span > 0 ? Math.min(1, good / span) : 0 };
}
