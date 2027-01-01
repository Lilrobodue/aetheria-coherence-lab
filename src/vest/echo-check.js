// vest/echo-check.js
// Is the strap counting the vest's thumps as heartbeats?
//
// A heartbeat does not know when the vest thumps, a thump counted as a beat always comes the same
// time after it. That time is never known, only that it stays the same: the strap's packets arrive
// late, by an amount nobody can tell. Two questions, asked all the time Hug beats:
//   - Do too many beats fall in one 50 ms stretch of the time since the last thump?
//   - Two short gaps that add up to one usual gap have an extra beat between them. Do those extra
//     beats come the same time after a thump?
//
// The lines were set on 53 hours of real resting heartbeats (34 people, PhysioNet's Fantasia) with
// made-up thumps at 80% of the heart, looking once a second. A full stretch of 0.13 is passed by
// chance within ten minutes in one piece of three, 0.20 in 1 of 246. Counting every thump, or 1 in 4,
// was always noticed, half of the time within 50 s; 1 in 10 in 245 of 246, half within two minutes.
// Hug now beats at 78.5%: at 80%, 5 beats to 4 thumps, a very even heart reached 0.20 by itself.

const WINDOW_SEC = 90;
const MIN_BEATS = 40, MIN_SEC = 45;
const STRETCH_SEC = 0.05;
const SAME_SEC = 0.06;      // extra beats this close together came "the same time" after the thump
const SAME_SHARE = 0.6;
// [share of beats in one stretch, number of extra beats]. The lower line counts only with a second
// witness: a clear pulse from the headband that differs from the strap's.
const LINE = { alone: [0.2, 4], withWitness: [0.15, 3] };

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

/** Most of these times within one stretch, where the thumps repeat every T seconds. */
function fullest(times, stretch, T) {
  const s = [...times].sort((a, b) => a - b), n = s.length, round = [...s, ...s.map((x) => x + T)];
  let best = 0;
  for (let i = 0, j = 0; i < n; i++) { while (j < round.length && round[j] <= s[i] + stretch) j++; best = Math.max(best, Math.min(n, j - i)); }
  return best;
}

export class EchoCheck {
  constructor() { this.reset(); }

  /** Forget everything, when the vest starts to beat again. */
  reset() { this._beats = []; this._thumps = []; }

  /** New beat times and new thump times, in seconds. */
  add(beats, thumps) { this._beats.push(...beats); this._thumps.push(...thumps); }

  /**
   * @param {number} now - seconds
   * @param {boolean} witness - a clear headband pulse that differs from the strap's
   * @returns {{alarm:boolean, share:number, extra:number}|null} null: too little to say
   */
  read(now, witness = false) {
    while (this._beats[0] < now - WINDOW_SEC) this._beats.shift();
    while (this._thumps[0] < now - WINDOW_SEC - 3) this._thumps.shift();
    const thumps = this._thumps;
    if (thumps.length < 5) return null;
    const T = median(thumps.slice(1).map((x, i) => x - thumps[i]));
    const beats = [], after = [];
    let j = 0;
    for (const b of this._beats) {
      while (j + 1 < thumps.length && thumps[j + 1] <= b) j++;
      const d = b - thumps[j];
      if (d >= 0 && d < 1.5 * T) { beats.push(b); after.push(d % T); } // a beat in a silence says nothing
    }
    if (beats.length < MIN_BEATS || beats[beats.length - 1] - beats[0] < MIN_SEC) return null;

    const share = fullest(after, STRETCH_SEC, T) / beats.length;

    const gaps = beats.slice(1).map((x, i) => x - beats[i]), odd = [];
    for (let i = 0; i + 1 < gaps.length; i++) {
      const around = gaps.slice(Math.max(0, i - 8), i + 9).filter((g) => g > 0.45);
      const usual = around.length ? median(around) : 0;
      if (gaps[i] < 0.8 * usual && gaps[i + 1] < 0.8 * usual && Math.abs(gaps[i] + gaps[i + 1] - usual) < 0.2 * usual) odd.push(after[i + 1]);
    }
    const same = odd.length ? fullest(odd, SAME_SEC, T) : 0, extra = same >= SAME_SHARE * odd.length ? same : 0;

    const over = ([most, count]) => share >= most || extra >= count;
    return { alarm: over(LINE.alone) || (witness && over(LINE.withWitness)), share, extra };
  }
}
