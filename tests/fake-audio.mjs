// A tiny Web Audio stand-in that renders to numbers, so the sound can be measured in plain node.
// Only what the lab uses: sines (their pitch may glide), gains with their timelines, a channel merger, a wave shaper, a constant.
// As in Chrome, a gain is not worked on once nothing plays into it any more: a curve that ends in that time never happens.
// `wall` is the time on the wall in seconds: it runs on while the sound is suspended. For code that reads
// performance.now(), a test can set performance.now = () => ctx.wall * 1000.

export const RATE = 8000;

class Param {
  constructor(v, ctx) { this._v = v; this.ctx = ctx; this.events = []; }
  get value() { return this._v; }
  set value(v) { this._v = v; this.events = []; }
  _add(e) {
    for (const o of this.events) if (o.type === 'curve' && e.t >= o.t && e.t < o.t + o.d - 1e-9) throw new Error('overlaps a curve');
    if (e.type === 'curve') for (const o of this.events) if (o.t > e.t && o.t < e.t + e.d - 1e-9) throw new Error('overlaps what was planned');
    if (e.type === 'curve' && !e.curve.every(Number.isFinite)) throw new TypeError('not a number in a curve');
    this.events.push(e); this.events.sort((a, b) => a.t - b.t);
  }
  setValueAtTime(v, t) { this._add({ type: 'set', v, t }); }
  linearRampToValueAtTime(v, t) { this._add({ type: 'line', v, t }); }
  setTargetAtTime(v, t, c) { this._add({ type: 'target', v, t, c }); }
  setValueCurveAtTime(curve, t, d) { this._add({ type: 'curve', curve, t: Math.max(t, this.ctx.currentTime), d }); } // as Chrome does with a late one
  cancelScheduledValues(t) { this.events = this.events.filter((e) => e.t < t && !(e.type === 'curve' && e.t + e.d >= t)); }
  /** Nobody listens: the value stands still, and a curve that ends before somebody does is lost. */
  sleep(t) {
    if (!this.asleep) { this.asleep = true; this._v = this.at(t); }
    const over = (e) => e.type === 'curve' && e.t + e.d <= t, missed = this.events.filter(over).at(-1);
    this.events = this.events.filter((e) => !over(e));
    if (missed && this.events.length) this._v = missed.curve.at(-1); // with something still planned after it, Chrome takes its end
  }
  at(t) {
    let v = this._v, from = 0;
    for (let i = 0; i < this.events.length; i++) {
      const e = this.events[i], next = this.events[i + 1];
      if (e.type === 'line') { if (t < e.t) return v + (e.v - v) * (t - from) / (e.t - from); v = e.v; from = e.t; continue; }
      if (t < e.t) return v;
      const end = Math.min(t, next && next.type !== 'line' ? next.t : t);
      if (e.type === 'set') v = e.v;
      if (e.type === 'target') v = e.v + (v - e.v) * Math.exp(-(end - e.t) / e.c);
      if (e.type === 'curve') {
        const x = Math.min(1, (end - e.t) / e.d) * (e.curve.length - 1), k = Math.min(e.curve.length - 2, Math.floor(x));
        v = e.curve[k] + (e.curve[k + 1] - e.curve[k]) * (x - k);
      }
      from = e.t;
    }
    return v;
  }
}

class Node_ {
  constructor(ctx) { this.ctx = ctx; this.in = []; this.used = false; }
  /** It had something playing into it, and has no more. */
  get idle() { return this._from !== undefined ? !!this._done : this.used && this.in.every((c) => c.from.idle); }
  connect(to, out = 0, input = 0) { to.in.push({ from: this, input }); to.used = true; return to; }
  disconnect() { for (const n of this.ctx.nodes) n.in = n.in.filter((c) => c.from !== this); }
  sum(ch, t) { let s = 0; for (const c of this.in) s += c.from.out(ch, t); return s; }
  out(ch, t) { return this.sum(ch, t); }
}

export class FakeAudio {
  constructor() {
    this.currentTime = 0; this.wall = 0; this.state = 'running'; this.nodes = []; this.L = []; this.R = []; this._n = 0;
    this._sines = []; this._onstate = [];
    this.destination = this._node(new Node_(this));
    this.sampleRate = RATE;
  }
  _node(n) { this.nodes.push(n); return n; }
  async resume() { this._state('running'); }
  async suspend() { this._state('suspended'); }
  _state(s) { if (s === this.state) return; this.state = s; for (const fn of this._onstate) fn(); }
  addEventListener(name, fn) { if (name === 'statechange') this._onstate.push(fn); }
  getOutputTimestamp() { return { contextTime: this.currentTime, performanceTime: this.wall * 1000 }; }
  createGain() { const n = this._node(new Node_(this)); n.gain = new Param(1, this); n.out = (ch, t) => { const g = n.gain.at(t); return g === 0 ? 0 : g * n.sum(ch, t); }; return n; }
  createOscillator() {
    const n = this._node(new Node_(this)); n.frequency = new Param(440, this); n._from = Infinity; n._to = Infinity;
    n.start = (t = 0) => { n._from = n._at = Math.max(t, this.currentTime); n._turns = 0; n._hz = n.frequency.at(n._from); this._sines.push(n); };
    n.stop = (t = 0) => { n._to = Math.max(t, this.currentTime); };
    n.turn = (t) => { if (t < n._from) return; n._turns += n._hz * (t - n._at); n._at = t; n._hz = n.frequency.at(t); };
    n.out = (ch, t) => (t < n._from || t >= n._to ? 0 : Math.sin(2 * Math.PI * n._turns));
    return n;
  }
  createConstantSource() {
    const n = this._node(new Node_(this)); n.offset = new Param(1, this); n._from = Infinity; n._to = Infinity;
    n.start = (t = 0) => { n._from = Math.max(t, this.currentTime); }; n.stop = (t = 0) => { n._to = Math.max(t, this.currentTime); };
    n.out = (ch, t) => (t < n._from || t >= n._to ? 0 : n.offset.at(t));
    return n;
  }
  createChannelMerger() { const n = this._node(new Node_(this)); n.out = (ch, t) => { let s = 0; for (const c of n.in) if (c.input === ch) s += c.from.out(0, t); return s; }; return n; }
  createWaveShaper() {
    const n = this._node(new Node_(this));
    n.out = (ch, t) => { const x = Math.max(-1, Math.min(1, n.sum(ch, t))), p = (x + 1) / 2 * (n.curve.length - 1), k = Math.min(n.curve.length - 2, Math.floor(p)); return n.curve[k] + (n.curve[k + 1] - n.curve[k]) * (p - k); };
    return n;
  }
  _rest(t) { for (const n of this.nodes) if (n.gain) { if (n.idle) n.gain.sleep(t); else n.gain.asleep = false; } }
  /** Let `sec` seconds of sound happen. */
  advance(sec) {
    this.wall += sec;
    if (this.state === 'suspended') return;
    const end = this.currentTime + sec;
    for (; this._n / RATE < end; this._n++) { const t = this._n / RATE; if (this._n % 128 === 0) this._rest(t); for (const n of this._sines) n.turn(t); this.L.push(this.destination.out(0, t)); this.R.push(this.destination.out(1, t)); }
    this.currentTime = end;
    for (const n of this.nodes) if (n._to <= end && !n._done) { n._done = true; n.onended?.(); }
    this._sines = this._sines.filter((n) => !n._done);
    this.nodes = this.nodes.filter((n) => !(n._done && n.in.length === 0 && n._from !== undefined));
  }
}

export const peak = (x, a, b) => { let p = 0; for (let i = Math.floor(a * RATE); i < b * RATE && i < x.length; i++) p = Math.max(p, Math.abs(x[i])); return p; };
export const rms = (x, a, b) => { let s = 0, n = 0; for (let i = Math.floor(a * RATE); i < b * RATE && i < x.length; i++) { s += x[i] * x[i]; n++; } return Math.sqrt(s / n); };
export const dB = (v) => 20 * Math.log10(v + 1e-12);
