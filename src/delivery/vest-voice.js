// delivery/vest-voice.js
// What the vest plays: a steady hum (Tone), a swell that breathes (Flow) or a slow lub-dub (Hug).
// Always one low sine, the same pitch on both sides, with its own way into the volume:
//
//   sine -> strength left, right -> fade -> level -> vest bus -> volume
//
// It is planned in whole rounds (a breath, a beat) a few seconds ahead on the audio clock. A page in
// the background, whose timers run once a second, leaves no gap, and when the sound is held up
// (a phone call) the plan waits with it instead of piling up.

import { FINE, Ramp } from './voice.js';
import { ROUND, dubPitch } from './heartbeat-signature.js';
import { bodyPitch, flowPitches, NO_TONE_PITCH } from '../vest/pitch.js';

/** The highest peak of everything the vest voice plays, at full volume. */
export const VEST_LEVEL = 0.08;
const AHEAD = 5;      // seconds planned ahead; called once a second, 4 always remain
const SOON = 0.1;     // what begins within this is not touched any more, and nothing new begins sooner
const TONE_ROUND = 20; // seconds
const HUM = 0.25;     // Hug's hum between the thumps: 12 dB under the lub

const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : (1 - Math.cos(Math.PI * x)) / 2);
const bump = (x) => (x <= 0 || x >= 1 ? 0 : (1 - Math.cos(2 * Math.PI * x)) / 2);

// Each shape tells, at place x (0 to 1) in round r: the strength on the left, on the right, and the pitch.
// Strength is 1 at most, and a round begins at the strength and pitch the one before it ended with.
const SHAPES = {
  // A hum that never changes is soon not felt any more: it breathes 2 dB up and down.
  tone(x, r) {
    const s = 10 ** ((Math.cos(2 * Math.PI * x) - 1) / 10);
    return [s, s, r.hz];
  },

  // In 40%, full 10%, out 50%. Around the crest the strength goes round: left, right, left.
  flow(x, r) {
    const { low, high } = flowPitches(r.hz);
    const up = x < 0.45 ? ease(x / 0.4) : 1 - ease((x - 0.5) / 0.5);
    const s = 0.2 ** (1 - up), from = x < 0.45 ? r.from : low;
    const turn = Math.PI * (x - 0.4) * r.sec, sway = r.sway ? bump((x - 0.3) / 0.4) / 3 : 0; // a full turn in 2 s
    return [s * (1 - sway * (1 - Math.cos(turn))), s * (1 - sway * (1 - Math.sin(turn))), from * (high / from) ** up];
  },

  hug(x, r) {
    const t = x * r.sec, dubEnd = ROUND.gap + ROUND.dub;
    const s = HUM + (1 - HUM) * bump(t / ROUND.lub) + (ROUND.soft - HUM) * bump((t - ROUND.gap) / ROUND.dub);
    const lub = r.from + (r.hz - r.from) * ease(t / 0.05);
    const down = ease((t - ROUND.lub) / (ROUND.gap - ROUND.lub)) - ease((t - dubEnd) / 0.1);
    return [s, s, lub + (dubPitch(r.hz) - lub) * down];
  },
};
const lastPitch = (mode, r) => SHAPES[mode](1, r)[2];

/** One sine playing one mode, from its first round until it has faded out. */
class Part {
  constructor(ctx, mode, hz, destination) {
    this.ctx = ctx; this.mode = mode; this.rounds = []; this.until = Infinity;
    this.startHz = mode === 'flow' ? flowPitches(hz).low : hz;
    this.osc = ctx.createOscillator();
    this.osc.type = 'sine';
    this.pitch = new Ramp(this.osc.frequency, this.startHz);
    this.sides = [ctx.createGain(), ctx.createGain()];
    this.out = ctx.createGain();
    this.fade = new Ramp(this.out.gain, 0);
    const both = ctx.createChannelMerger(2);
    this.sides.forEach((g, side) => {
      g.gain.value = SHAPES[mode](0, { hz, from: this.startHz, sec: 1 })[side];
      this.osc.connect(g); g.connect(both, 0, side);
    });
    both.connect(this.out); this.out.connect(destination);
    this.nodes = [this.osc, ...this.sides, both, this.out];
    this.osc.start(ctx.currentTime);
  }

  /** Where the next round begins. */
  get end() { const r = this.rounds.at(-1); return r ? r.start + r.sec : 0; }

  /** Plan the next round. Whole or not at all: false when the browser would not take it. */
  add(sec, hz, sway) {
    const last = this.rounds.at(-1);
    const r = { start: 0, sec, hz, sway, from: last ? lastPitch(this.mode, last) : this.startHz };
    const curves = [0, 1, 2].map(() => new Float32Array(FINE));
    for (let i = 0; i < FINE; i++) SHAPES[this.mode](i / (FINE - 1), r).forEach((v, k) => { curves[k][i] = v; });
    const set = this.sides.map((g, side) => [g.gain, curves[side]]);
    if (this.mode !== 'tone') set.push([this.osc.frequency, curves[2]]);
    // Only now the start: the page may have been held up, and the browser moves a curve that begins
    // in the past to this moment, where it runs into the next one.
    r.start = Math.max(this.end, this.ctx.currentTime + SOON);
    for (let i = 0; i < set.length; i++) {
      try { set[i][0].setValueCurveAtTime(set[i][1], r.start, sec); }
      catch { for (const [param] of set.slice(0, i)) param.cancelScheduledValues(r.start + 0.001); return false; }
    }
    r.start = Math.max(r.start, this.ctx.currentTime); // one that was set too late ends later, and the next waits for it
    this.rounds.push(r);
    return true;
  }

  /** Take back the rounds that have not begun. */
  takeBack() {
    const now = this.ctx.currentTime, begun = this.rounds.filter((r) => r.start < now + SOON);
    if (begun.length === this.rounds.length) return;
    this.rounds = begun;
    const from = Math.max(now, this.end) + 0.001; // just after the last round that stays
    for (const g of this.sides) g.gain.cancelScheduledValues(from);
    this.osc.frequency.cancelScheduledValues(from);
  }

  fadeOut(sec) {
    const until = this.ctx.currentTime + sec;
    if (until >= this.until) return; // already on its way, and sooner
    this.fade.to(0, sec, this.ctx.currentTime);
    this.until = until;
    this.osc.stop(until + 0.05);
    if (this.mode === 'hug') this.takeBack(); // no new beat begins, only the hum fades
  }
}

export class VestVoice {
  constructor(ctx, destination) {
    this.ctx = ctx;
    this.sway = true; // Flow's sway around the crest; false for a swell without it (from the next breath)
    this._out = ctx.createGain();
    this._out.connect(destination);
    // Silence that never ends. Chrome does not work on a gain that nothing plays into: a change of strength made while
    // the vest is quiet (Ease off in Hug's quiet minute) would be lost, and so would the vest bus coming back after the heartbeat.
    this._awake = ctx.createConstantSource();
    this._awake.offset.value = 0;
    this._awake.connect(this._out);
    this._awake.start();
    this._level = new Ramp(this._out.gain, VEST_LEVEL);
    this._wanted = 1;
    this._mode = 'off';
    this._lastMode = null;
    this._parts = [];    // the one that plays is last; the ones before it are fading out
    this._body = NO_TONE_PITCH;
    this._pace = { flow: 10, hug: 60 };
    this._thumps = [];   // when each LUB was heard, in seconds on the performance clock
    this._at = -1; this._movedAt = performance.now() / 1000; // where the sound's clock was, and when it last moved
    ctx.addEventListener?.('statechange', () => this._hear()); // before the two clocks drift apart
  }

  /** 'off', 'tone', 'flow' or 'hug'. The old one fades out while the new one fades in. */
  setMode(mode, fadeSec = 3) {
    if (!SHAPES[mode]) return this.stop(fadeSec);
    if (mode === this._mode) return;
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    for (const p of this._parts) p.fadeOut(fadeSec);
    const part = new Part(this.ctx, mode, this._body, this._out);
    part.osc.onended = () => {
      this._hear();
      for (const n of part.nodes) n.disconnect();
      this._parts = this._parts.filter((p) => p !== part);
    };
    part.fade.to(1, fadeSec, this.ctx.currentTime);
    this._parts.push(part);
    this._mode = this._lastMode = mode;
    this.pump();
  }

  /** The tone to follow. Tone glides there; Flow and Hug take it up with the next breath or beat. */
  setTone(hz, fadeSec = 4) {
    if (!(hz > 0)) return; // no tone: the last pitch stays
    const body = bodyPitch(hz);
    if (body === this._body) return;
    this._body = body;
    if (this._mode === 'tone') this._parts.at(-1).pitch.to(body, fadeSec, this.ctx.currentTime);
    else this._replan();
  }

  /** Breaths a minute for Flow (3 to 25), beats a minute for Hug (30 to 100). From the next breath or beat. */
  setPace(perMinute) {
    const kind = perMinute >= 30 && perMinute <= 100 ? 'hug' : perMinute >= 3 && perMinute <= 25 ? 'flow' : null;
    if (!kind || this._pace[kind] === perMinute) return;
    this._pace[kind] = perMinute;
    if (this._mode === kind) this._replan();
  }

  /** 0 to 1. */
  setLevel(level, sec = 3) {
    const x = level > 0 ? Math.min(1, level) : 0;
    if (x === this._wanted) return;
    this._wanted = x;
    this._level.to(x * VEST_LEVEL, sec, this.ctx.currentTime);
  }

  /** Plan ahead. Call it at least once a second. */
  pump() {
    this._hear();
    const now = this.ctx.currentTime;
    if (now !== this._at) { this._at = now; this._movedAt = performance.now() / 1000; }
    if (this.held && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); // a phone call ends by itself, this does not
    for (const p of this._parts) {
      const until = p.mode === 'hug' && p.until < Infinity ? 0 : Math.min(now + AHEAD, p.until);
      while (p.end < until) {
        const sec = p.mode === 'tone' ? TONE_ROUND : 60 / this._pace[p.mode];
        if (!p.add(sec, this._body, this.sway)) break; // the next call tries again
      }
      p.rounds = p.rounds.filter((r, i) => r.start + r.sec > now - 1 || i === p.rounds.length - 1);
    }
  }

  stop(sec = 3) {
    for (const p of this._parts) p.fadeOut(Math.min(3, sec));
    this._mode = 'off';
  }

  /** What is playing at this moment: the place in the breath or beat, the strength set (0 to 1, fades included) and the pitch. */
  get now() {
    const t = this.ctx.currentTime, p = this._parts.at(-1), r = p?.rounds.findLast((q) => q.start <= t);
    const phase = r ? Math.min(1, (t - r.start) / r.sec) : 0;
    const pitch = !p ? this._body : p.mode === 'tone' ? p.pitch.at(t) : r ? SHAPES[p.mode](phase, r)[2] : p.startHz;
    return { mode: this._mode, phase, level: p ? p.fade.at(t) * this._level.at(t) / VEST_LEVEL : 0, pitch };
  }

  /** The LUBs heard after `since`: when each began, in seconds on the performance clock. Its middle is 0.125 s later. */
  thumps(since = -Infinity) {
    this._hear();
    return this._thumps.filter((t) => t > since);
  }

  /** The strength asked for, 0 to 1. */
  get strength() { return this._wanted; }
  /** The sound has stood still for 2 seconds: a phone call, say. Ask after pump(). */
  get held() { return performance.now() / 1000 - this._movedAt > 2; }
  /** Something still sounds, be it a fade. */
  get sounding() { return this._parts.length > 0; }
  /** The pitch the body gets for the present tone. */
  get bodyPitch() { return this._body; }
  /** Hug's last pace, when Hug was the last to play. */
  get lastBeat() { return this._lastMode === 'hug' ? this._pace.hug : null; }

  /** A new pace or pitch: what has not begun is planned again. */
  _replan() {
    const p = this._parts.at(-1);
    if (this._mode === 'off' || !p) return;
    p.takeBack();
    this.pump();
  }

  /** Note the thumps that have come out of the speakers since the last time. */
  _hear() {
    const out = this.ctx.getOutputTimestamp?.();
    const heard = out?.performanceTime > 0 ? out.contextTime : this.ctx.currentTime - (this.ctx.outputLatency || 0);
    const ahead = (out?.performanceTime > 0 ? out.performanceTime : performance.now()) / 1000 - heard;
    for (const p of this._parts) {
      if (p.mode !== 'hug') continue;
      for (const r of p.rounds) if (!r.told && r.start <= heard && r.start < p.until) { r.told = true; this._thumps.push(r.start + ahead); }
    }
    if (this._thumps.length > 600) this._thumps = this._thumps.slice(-300);
  }
}
