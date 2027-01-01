// features/eeg-contact.js
// Is each headband sensor touching a head? Asked of the signal itself, two seconds at a time.
//
// Loudness alone cannot tell: a headband lying on a table passes a "between 1 and 200
// microvolts" test nearly all the time. What a head looks like:
//   - it does not sit against the end of the scale (that is an open sensor),
//   - it is not flat or stuck,
//   - it falls away towards the fast end (plain hiss does not),
//   - it is not being shaken about,
//   - its sensors do not all carry one and the same signal (a headband on a table picks up the same drift and hum everywhere).
// A sensor counts after four good looks out of five, and keeps counting while three of five are good.

import { fftInPlace } from '../math/fft.js';

export const EEG_CHANNELS = ['TP9', 'AF7', 'AF8', 'TP10'];
export const EEG_BANDS = { delta: [1, 4], theta: [4, 8], alpha: [8, 13], beta: [13, 30], gamma: [30, 45] };
const BN = Object.keys(EEG_BANDS);

const FS = 256, N = 512, HOP = 256;
const FULL_SCALE = 725;   // microvolts either side of the middle, Muse S Athena
const KEEP = 40;          // looks kept per sensor
const MIN_TOUCHING = 2;   // sensors needed before the headband counts as on a head

const dB = (p) => 10 * Math.log10(p + 1e-9);

// One signal on every sensor. In 48 real recordings (1440 looks) the lowest of the pair correlations over two seconds
// passed .93 twice, for one look each (a blink); one shared signal gives .95 and more, look after look. Two sensors of one head can be far more alike than that:
// over the ears up to .995, so with two sensors only what is above it counts. Three looks in a row, then it is not a head.
const SAME = { many: [0.93, 0.85], two: [0.995, 0.99] }; // [to begin, to go on]
const SAME_LOOKS = 3;

// Compared without the power-line hum (50 and 60 Hz): on a head that sits quite still the hum can be fifty times as loud
// as the brain, and the same on every sensor.
function withoutHum(x) {
  let y = Array.from(x);
  for (const w of [4, 5]) { const c = [0]; for (const v of y) c.push(c[c.length - 1] + v); y = y.slice(0, y.length - w + 1).map((_, i) => (c[i + w] - c[i]) / w); }
  return y;
}
// The signal without its slow waves. Deep sleep sends the same slow waves to every sensor of a head, so they alone show
// nothing. On a table the faster part is one signal too.
function faster(x) {
  const c = [0]; for (let i = 0; i < x.length; i++) c.push(c[i] + x[i]);
  const around = (i, w) => { const a = Math.max(0, i - w), b = Math.min(x.length, i + w); return (c[b] - c[a]) / (b - a); };
  return Array.from(x, (_, i) => around(i, 3) - around(i, 32));
}
function lowestPair(wins) {
  const z = wins.map(withoutHum).map((x) => { let m = 0, s = 0; for (const v of x) m += v / x.length; const y = x.map((v) => { s += (v - m) ** 2; return v - m; }); return { y, s }; });
  let low = 1;
  for (let a = 0; a < z.length; a++) for (let b = a + 1; b < z.length; b++) {
    let d = 0; for (let i = 0; i < z[a].y.length; i++) d += z[a].y[i] * z[b].y[i];
    const n = Math.sqrt(z[a].s * z[b].s); low = Math.min(low, n > 0 ? d / n : 0);
  }
  return low;
}
/** Do these windows, cut at the same moment, all carry one signal? going: they did the last time too. */
export function oneSignal(wins, going = false) {
  const over = (wins.length > 2 ? SAME.many : SAME.two)[going ? 1 : 0];
  return wins.length > 1 && lowestPair(wins) > over && lowestPair(wins.map(faster)) > over;
}

/** One two-second look at one sensor. */
export function lookAt(x) {
  let mean = 0, min = Infinity;
  for (let i = 0; i < N; i++) { mean += x[i] / N; if (x[i] < min) min = x[i]; }
  const middle = min >= 0 ? FULL_SCALE : 0; // Athena sends 0 to 1450; other sources sit around zero
  let sxy = 0, sxx = 0, atEnd = 0, same = 0;
  for (let i = 0; i < N; i++) {
    const u = i - (N - 1) / 2;
    sxy += u * (x[i] - mean); sxx += u * u;
    if (Math.abs(x[i] - middle) > 0.97 * FULL_SCALE) atEnd++;
    if (i && x[i] === x[i - 1]) same++;
  }
  const slope = sxy / sxx, re = new Float64Array(N), im = new Float64Array(N);
  let v = 0;
  for (let i = 0; i < N; i++) {
    const y = x[i] - mean - slope * (i - (N - 1) / 2);
    v += y * y;
    re[i] = y * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
  }
  fftInPlace(re, im);
  const p = (k) => (re[k] * re[k] + im[k] * im[k]) / (N * N * 0.375) * 2; // 0.5 Hz bins
  const power = {}, level = {};
  let total = 0;
  for (const b of BN) {
    const [lo, hi] = EEG_BANDS[b];
    let s = 0;
    for (let k = lo * 2; k < hi * 2; k++) s += p(k);
    power[b] = s; level[b] = dB(s / (hi - lo)); total += s;
  }
  const alphaBins = [];
  for (let k = 14; k <= 28; k++) alphaBins.push(p(k)); // 7 to 14 Hz, for the alpha peak

  let why = 'good';
  const sd = Math.sqrt(v / N);
  if (!isFinite(sd) || Math.sqrt(total) < 1 || same > N * 0.5) why = 'flat'; // power-line hum alone is not a brain
  else if (atEnd > N * 0.02) why = 'off';
  else if (Math.sqrt(total) > 150) why = 'moving';
  else if (dB((power.delta / 3 + power.theta / 4) / 2) - level.gamma < 3) why = 'noise';
  return { why, power, level, total: dB(total), alphaBins };
}

export class EegContact {
  constructor() { this.reset(); }

  reset() {
    this._buf = {}; this.looks = {}; this.touching = {}; this.why = {}; this._now = {}; this._sameRun = 0;
    for (const c of EEG_CHANNELS) { this._buf[c] = []; this.looks[c] = []; this.touching[c] = false; this.why[c] = 'waiting'; }
  }

  /** Add samples (microvolts) for one sensor. */
  push(channel, samples) {
    const buf = this._buf[channel];
    if (!buf) return;
    for (let i = 0; i < samples.length; i++) buf.push(samples[i]);
    let from = 0;
    while (buf.length - from >= N) {
      const x = buf.slice(from, from + N), look = lookAt(x);
      this._add(channel, look);
      this._now[channel] = { n: (this._now[channel]?.n ?? 0) + 1, x, look };
      this._compare();
      from += HOP;
    }
    if (from) buf.splice(0, from);
  }

  /** Once every sensor has had its look at the same two seconds: is it one signal everywhere? */
  _compare() {
    const now = Object.values(this._now);
    if (now.length < 2 || now.some((s) => s.n !== now[0].n)) return;
    const going = this._sameRun > 0, good = now.filter((s) => s.look.why === 'good');
    // All of them, and the good ones among themselves: a flat sensor is like nothing at all.
    this._sameRun = oneSignal(now.map((s) => s.x), going) || oneSignal(good.map((s) => s.x), going) ? this._sameRun + 1 : 0;
    if (this._sameRun < SAME_LOOKS) return;
    for (const c of EEG_CHANNELS) {
      for (const l of this.looks[c].slice(-SAME_LOOKS)) if (l.why === 'good') l.why = 'same';
      this._judge(c);
    }
  }

  _add(c, look) {
    const list = this.looks[c];
    list.push(look);
    if (list.length > KEEP) list.shift();
    this._judge(c);
  }

  _judge(c) {
    const list = this.looks[c], last = list.slice(-5), good = last.filter((l) => l.why === 'good').length;
    this.touching[c] = good >= (this.touching[c] ? Math.min(3, last.length) : 4);
    const bad = last.filter((l) => l.why !== 'good');
    this.why[c] = this.touching[c] ? 'good' : bad.length ? bad[bad.length - 1].why : 'waiting';
  }

  /** Sensors touching, by name. */
  get good() { return EEG_CHANNELS.filter((c) => this.touching[c]); }

  get onHead() { return this.good.length >= MIN_TOUCHING; }

  /** Not readable, and hiss is the main reason: a tense forehead or jaw, or a dry sensor. */
  get noisy() {
    const bad = EEG_CHANNELS.filter((c) => !this.touching[c]);
    return !this.onHead && bad.filter((c) => this.why[c] === 'noise').length > bad.length / 2;
  }

  /** @returns {{onHead:boolean, noisy:boolean, count:number, sensors:object}} */
  summary() { return { onHead: this.onHead, noisy: this.noisy, count: this.good.length, sensors: { ...this.why } }; }
}
