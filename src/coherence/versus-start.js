// coherence/versus-start.js
// "Compared with your start": how far each part has moved since the baseline, in words.
//
// A score that has only wandered the way it always does reads as "close". The limits are how
// far a 30-second average strays, nine times in ten, in real people sitting or sleeping quietly.

const WINDOW = 30;
const LIMIT = { gut: 0.30, heart: 0.25, head: 0.20, tcs: 10 };
const LEAVE = 0.7; // once moved, stays moved until it is well back inside

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

export class VersusStart {
  constructor() { this.reset(); }

  reset() {
    this._recent = { gut: [], heart: [], head: [], tcs: [] };
    this._word = {};
    this._start = null;
  }

  /** @param {Array<{tcs:number, parts:number}>} samples - totals seen during the baseline */
  setStart(samples) {
    const good = samples.filter((s) => s && s.tcs !== null && isFinite(s.tcs));
    this._start = good.length >= 3
      ? { tcs: mean(good.map((s) => s.tcs)), parts: good[good.length - 1].parts } : null;
  }

  _part(name, diff) {
    const list = this._recent[name];
    if (diff === null || diff === undefined) { list.length = 0; this._word[name] = null; return null; }
    list.push(diff);
    if (list.length > WINDOW) list.shift();
    const change = mean(list), size = Math.abs(change), limit = LIMIT[name];
    const side = change > 0 ? 'higher' : 'lower';
    const was = this._word[name];
    if (list.length < 10) this._word[name] = null;
    else if (size >= limit || (was === side && size >= limit * LEAVE)) this._word[name] = side;
    else this._word[name] = 'close';
    return this._word[name] ? { change, word: this._word[name] } : null;
  }

  /** @returns {{gut, heart, head, tcs}} each null, or { change, word: 'higher' | 'close' | 'lower' } */
  update({ gut, heart, head, tcs, parts }) {
    // A total made of other parts than at the start cannot be compared with it.
    const sameParts = this._start && parts === this._start.parts && tcs !== null;
    return {
      gut: this._part('gut', gut?.vsStart),
      heart: this._part('heart', heart?.vsStart),
      head: this._part('head', head?.vsStart),
      tcs: this._part('tcs', sameParts ? tcs - this._start.tcs : null),
    };
  }
}
