// vest/in-step.js
// Does the heart's wave go in step with the vest's swell?
//
// The vest knows where in its breath it stands, the strap knows when the heart beat. So the question is put straight:
// over the last minute and a half, how much of the heart's up and down keeps the vest's own time? A wave that does
// turns when the vest turns, every time. One of the heart's own drifts past it, also when it is as slow as the vest.
// It is the heart's wave that is measured, not the breath: someone may breathe along without it showing.
//
// Two lines have to be passed: the share of the whole swing, and how much larger that is than what the paces beside
// the vest's get from the same beats (many hearts have a slow wave near 6 a minute, spread over several paces).
// The lines were set on real resting hearts that never felt a vest (34 people, PhysioNet's Fantasia). The measuring
// and the numbers are in docs/03_state_machine.md, 5.2.

import { mendBeats, cleanBeats } from '../features/rr-clean.js';

export const IN_STEP = {
  sec: 90,               // the stretch that is looked at
  share: 0.14, more: 4.5, // from here it goes with the vest: this share of the swing, this many times the paces beside it,
  keepShare: 0.09, keepMore: 3, // and it still does down to here
  clearShare: 0.35, clearMore: 10, // so strong that chance hardly ever gives it: 40 s of this in none of 132 sessions of hearts without a vest
  staySec: 20,           // what is said stays this long, so that the words do not flicker
  heard: 0.7,            // clean beats for this share of the stretch, or nothing can be said
};
const BESIDE = 4, SLOWEST = 3; // the paces beside it: up to 4 a minute away, none under 3 (that is drift, no wave)

// The person's own wave: when it is clear enough to follow.
export const OWN = {
  lowest: 2.7,                       // slower than this a breath cannot be told from drift
  size: 60,                          // ms, top to bottom
  long: { sec: 60, share: 0.7 },     // it takes up this share of everything that moved in the last minute,
  short: { sec: 30, share: 0.8 },    // or this share of the last half minute, for someone who was with the vest just before
  drift: 5.4, slowShare: 0.9,        // drift looks like a slow wave: from here on down it has to be more, up to this at the lowest
};

/** These gaps, with a steady drift taken off. Gives back what the best wave with these turns makes of them: its share of the whole swing, 0 to 1, and its size in ms, top to bottom. */
function swings(rr, t) {
  const n = rr.length, sum = (f) => { let s = 0; for (let i = 0; i < n; i++) s += rr[i] * f(i); return s; }; // a long gap is more time
  const time = sum(() => 1), mt = sum((i) => t[i]) / time, m = sum((i) => rr[i]) / time;
  const slope = sum((i) => (t[i] - mt) * (rr[i] - m)) / sum((i) => (t[i] - mt) ** 2);
  const y = rr.map((g, i) => g - m - slope * (t[i] - mt)), all = sum((i) => y[i] * y[i]) || 1;
  return (turns, k = 1) => {
    let cc = 0, ss = 0, cs = 0, yc = 0, ys = 0;
    for (let i = 0; i < n; i++) { const a = 2 * Math.PI * k * turns[i], c = Math.cos(a), s = Math.sin(a), w = rr[i]; cc += w * c * c; ss += w * s * s; cs += w * c * s; yc += w * y[i] * c; ys += w * y[i] * s; }
    const d = cc * ss - cs * cs;
    return { share: (yc * yc * ss + ys * ys * cc - 2 * yc * ys * cs) / d / all, size: 2 * Math.hypot(yc * ss - ys * cs, ys * cc - yc * cs) / d };
  };
}

/**
 * How much of these gaps turns once with every turn of the vest.
 * @param {number[]} rr - gaps in ms  @param {number[]} t - the middle of each, in seconds  @param {number[]} turns - the vest's breaths up to then, 2.5 is half way through the third
 * @returns {{share:number, more:number}} share: of the whole swing, 0 to 1. more: how many times what the paces beside it get
 */
export function inStep(rr, t, turns) {
  const n = rr.length, wave = swings(rr, t), shareAt = (k) => wave(turns, k).share; // the best wave with k turns to one of the vest
  const sec = t[n - 1] - t[0], pace = 60 * (turns[n - 1] - turns[0]) / sec, apart = 75 / sec; // nearer paces cannot be told from it
  const beside = [];
  for (let p = Math.max(SLOWEST, pace - BESIDE); p <= pace + BESIDE; p += 0.5) if (Math.abs(p - pace) >= apart) beside.push(shareAt(p / pace));
  const share = shareAt(1);
  return { share, more: share / Math.max(0.002, beside.reduce((a, b) => a + b, 0) / beside.length) };
}

/**
 * The wave that the heart makes by itself, whatever the vest does: the one that takes up most of these gaps.
 * @returns {{pace:number, share:number, size:number}|null} pace: waves a minute. null: slower than OWN.lowest, where a breath cannot be told from drift
 */
export function ownWave(rr, t) {
  const wave = swings(rr, t); let best = null;
  for (let pace = 2.4; pace < 20; pace *= 1.03) { const w = wave(t, pace / 60); if (!best || w.share > best.share) best = { pace, ...w }; }
  return best.pace < OWN.lowest ? null : best;
}

/** The clean beats of the last `sec` seconds: their gaps, and the middle of each. null: too few of them. */
function stretch(t, rr, beatT, sec) {
  const a = beatT.findIndex((x) => x > t - sec); if (a < 0) return null;
  const m = mendBeats(rr.slice(a), beatT.slice(a)), good = cleanBeats(m.rr, m.t);
  return good.rr.reduce((x, y) => x + y, 0) < 1000 * IN_STEP.heard * sec ? null : { rr: good.rr, mid: good.t.map((x, i) => x - good.rr[i] / 2000) };
}

/**
 * The person's own wave now, clear or not. Two looks: a short one, for someone whose wave is known to follow the
 * breath because it has just gone with the vest, and a longer one for everybody.
 * @returns {{pace:number, share:number, size:number, clear:boolean}|null}
 */
export function readOwn(t, rr, beatT, known) {
  let seen = null;
  for (const k of known ? ['short', 'long'] : ['long']) {
    const { sec, share } = OWN[k], good = stretch(t, rr, beatT, sec), w = good && ownWave(good.rr, good.mid); if (!w) continue;
    const clear = w.size >= OWN.size && w.share >= share + (OWN.slowShare - share) * Math.min(1, Math.max(0, (OWN.drift - w.pace) / (OWN.drift - OWN.lowest)));
    if (clear) return { ...w, clear }; seen ??= { ...w, clear };
  }
  return seen;
}

export class InStep {
  constructor(config = {}) { this.cfg = { ...IN_STEP, ...config }; this.reset(); }

  /** Begin again: the vest has started, or stood still. */
  reset() { this._at = []; this._says = null; this._since = -Infinity; this.clear = false; }

  /** Once a second: where the vest stands in its breath, 0 to 1, and about how many breaths a minute it makes. */
  add(t, phase, pace) {
    const last = this._at[this._at.length - 1];
    if (last && t <= last.t) return;
    const step = last ? phase - last.turns % 1 : 0; // the nearest place with this phase to where the pace would have brought it
    this._at.push({ t, turns: last ? last.turns + step + Math.round(pace / 60 * (t - last.t) - step) : phase });
    while (this._at[1]?.t < t - this.cfg.sec - 5) this._at.shift();
  }

  /** The vest has led for a whole stretch. */
  full(t) { return this._at.length > 1 && t - this._at[0].t >= this.cfg.sec; }

  /**
   * @param {number[]} rr - gaps as the strap gave them, in ms  @param {number[]} beatT - when each ended, in seconds
   * @returns {{share:number, more:number}|null} null: too early, or too few clean beats
   */
  read(t, rr, beatT) {
    const good = this.full(t) && stretch(t, rr, beatT, this.cfg.sec);
    if (!good) return null;
    const at = this._at, turns = []; let j = 1;
    for (const x of good.mid) { while (j < at.length - 1 && at[j].t < x) j++; const p = at[j - 1], q = at[j]; turns.push(p.turns + (q.turns - p.turns) * (x - p.t) / (q.t - p.t)); }
    return inStep(good.rr, good.mid, turns);
  }

  /** What can be said now: true, it goes with the vest. false, it does not show. null, not known. Ask once a second. */
  says(t, rr, beatT) {
    const c = this.cfg, r = this.read(t, rr, beatT), was = this._says;
    this.clear = false;
    if (!r) return (this._says = null);
    const now = was ? r.share >= c.keepShare && r.more >= c.keepMore : r.share >= c.share && r.more >= c.more;
    if (was === null || (now !== was && t - this._since >= c.staySec)) { this._says = now; this._since = t; }
    this.clear = this._says && r.share >= c.clearShare && r.more >= c.clearMore;
    return this._says;
  }
}
