// Runs the whole lab (strap driver, features, coherence, BCS, policy) on a made-up clock, so a
// 30-minute session takes seconds. Made-up signals only. Used by the *.test.mjs files here.
//
//   const lab = await makeLab();
//   const s = lab.run({ secs: 1800, rr: heart({ bpm: 6, depth: 60 }), eeg: { alpha: 14 } });

import { readFileSync } from 'node:fs';

export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
export const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

const at = (v, t) => (typeof v === 'function' ? v(t) : v);

/** Heartbeats of a person breathing `bpm` times a minute with a swing of `depth` ms. */
export function heart({ base = 880, bpm = 14, depth = 30, slow = 10, drift = 10, jitter = 7 } = {}) {
  let ph = 0, last = null;
  return (t, r) => {
    const b = at(bpm, t);
    if (b === null) return null; // strap gone
    if (last === null) last = t;
    ph += 2 * Math.PI * b / 60 * (t - last); last = t;
    return at(base, t) + at(depth, t) * Math.sin(ph) + slow * Math.sin(2 * Math.PI * 0.097 * t + 1)
      + drift * Math.sin(2 * Math.PI * 0.012 * t) + at(jitter, t) * gauss(r);
  };
}

/** One sensor's brain signal: a slope like a real brain's, plus alpha, theta and beta (microvolts). */
export function brainMaker(r, phase = 0) {
  let a = 0, b = 0, c = 0, env = 1;
  return (n, i0, { alpha = 6, theta = 0, beta = 0, back = 10 } = {}, alphaWave = 1) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const w = gauss(r), t = (i0 + i) / 256;
      a = 0.99765 * a + w * 0.099046; b = 0.963 * b + w * 0.2965164; c = 0.57 * c + w * 1.0526913;
      env += (1 - env) * 0.004 + 0.03 * gauss(r);
      out[i] = 725 + back * (a + b + c + w * 0.1848) / 2.6
        + Math.max(0, env) * (alpha * alphaWave * Math.sin(2 * Math.PI * 10 * t + phase) + theta * Math.sin(2 * Math.PI * 6 * t + phase) + beta * Math.sin(2 * Math.PI * 20 * t + phase));
    }
    return out;
  };
}

export async function makeLab(src = '../src/') {
  // --- a clock that only moves when told to ---
  let T = 0, Q = [], ids = 1;
  const add = (f, ms, every) => { const e = { id: ids++, at: T + Math.max(ms || 0, every ? 1 : 0), f, every: every ? Math.max(ms, 1) : 0 }; Q.push(e); return e.id; };
  const drop = (i) => { Q = Q.filter((e) => e.id !== i); };
  performance.now = () => T;
  globalThis.setTimeout = (f, ms) => add(f, ms, false); globalThis.setInterval = (f, ms) => add(f, ms, true);
  globalThis.clearTimeout = drop; globalThis.clearInterval = drop;
  /** The next thing to happen, or false when there is none before `end`. */
  const next = (end) => {
    let n = null;
    for (const e of Q) if (!n || e.at < n.at || (e.at === n.at && e.id < n.id)) n = e;
    if (!n || n.at > end) { T = end; return false; }
    T = Math.max(T, n.at);
    if (n.every) n.at += n.every; else drop(n.id);
    n.f();
    return true;
  };
  const runTo = (end) => { while (next(end)); };
  const runSlowlyTo = async (end) => { while (next(end)) await new Promise(setImmediate); };
  const say = console.log;
  const quiet = (on) => { console.log = on ? () => {} : say; console.info = console.log; console.warn = console.log; };

  const at_ = (p) => new URL(src + p, import.meta.url);
  const [{ EventBus }, { PolarH10 }, { FeatureEngine }, { CoherenceEngine }, { BCSEngine }, { PolicyEngine }] = await Promise.all([
    'streams/event-bus.js', 'sensors/polar-h10.js', 'features/feature-engine.js', 'coherence/coherence-vector.js', 'bcs/bcs-engine.js', 'policy/state-machine.js',
  ].map((p) => import(at_(p))));
  const config = JSON.parse(readFileSync(at_('config/policy.json'), 'utf8'));
  const library = JSON.parse(readFileSync(at_('config/frequencies.json'), 'utf8'));

  /**
   * rr(t, rand) -> ms or null; eeg: false | {alpha,..} | (t) => ({...}) | null when gone;
   * shake(t) -> multiplies alpha; before: seconds of sensors before Start; on(t, ctx): called each second.
   * slowly: true lets what waits for a promise go on in between, as the sound does. Then it gives back a promise.
   */
  function run({ rr, eeg = {}, secs, before = 20, seed = 1, policy = true, config: cfg = {}, on, alphaWave, rawEeg, slowly = false } = {}) {
    quiet(true);
    T = 1000; Q = [];
    const r = rng(seed), bus = new EventBus(), h10 = new PolarH10(bus);
    const fe = new FeatureEngine(bus), ce = new CoherenceEngine(bus), bcs = new BCSEngine(bus, null);
    fe.start(); ce.start(); bcs.start();
    const out = { coh: [], feat: [], bcs: [], states: [], tones: [], holds: [], told: [], events: [], classes: [], baseline: null, end: null };
    let t0 = null;
    const rel = () => (t0 === null ? T / 1000 - 1 - before : T / 1000 - t0);
    bus.subscribe('Aetheria_State', (p) => {
      if (p.type === 'calibrate_baseline') ce.calibrate(p.history, p.totals);
      if (p.type === 'state_transition') {
        out.states.push({ t: rel(), from: p.from, to: p.to, reason: p.reason });
        if (p.to === 'COMPLETE' && !out.end) out.end = { t: rel(), reason: p.reason };
      }
      if (p.type === 'baseline_classified') { out.baseline = p.baseline; out.classes.push([rel(), p.classification]); }
      if (p.type === 'classification_shift') out.classes.push([rel(), p.to]);
      if (p.type === 'hold') out.holds.push({ t: rel(), reason: p.reason, message: p.message });
      if (p.type === 'session_complete') out.end = { t: rel(), reason: p.reason };
      if (p.type === 'session_info' && p.phase !== 'baseline') out.told.push(p.line || '');
      if (p.type !== 'session_info') out.events.push({ t: rel(), ...p });
    });
    bus.subscribe('Aetheria_Coherence', (p) => out.coh.push({ t: rel(), ...p }));
    bus.subscribe('Aetheria_Features', (p) => out.feat.push({ t: rel(), ...p }));
    bus.subscribe('Aetheria_BCS', (p) => out.bcs.push({ t: rel(), ...p }));
    bus.subscribe('Aetheria_Prescription', (p) => out.tones.push({ t: rel(), action: p.action, hz: p.frequency?.frequency_hz, regime: p.frequency?.regime }));

    if (rr) { // the strap: beats when they happen, one packet a second
      let buf = [];
      const beat = () => { const x = rr(rel(), r); if (x === null) { setTimeout(beat, 1000); return; } buf.push(x); setTimeout(beat, x); };
      setTimeout(beat, 300);
      setInterval(() => {
        if (rr.gone && rr.gone(rel())) { buf = []; return; }
        const b = new DataView(new ArrayBuffer(2 + buf.length * 2));
        b.setUint8(0, buf.length ? 0x16 : 0x06); b.setUint8(1, buf.length ? Math.round(60000 / buf[buf.length - 1]) : 70);
        buf.forEach((x, i) => b.setUint16(2 + 2 * i, Math.round(x * 1.024), true));
        buf = []; h10._parseHR(b);
      }, 1000);
    }
    if (eeg) {
      const makers = [0, 1, 2, 3].map((i) => brainMaker(r, i));
      let n = 0;
      setInterval(() => {
        const e = at(eeg, rel()); n += 64;
        if (!e) return;
        const wave = alphaWave ? alphaWave(rel()) : 1, batch = {};
        ['TP9', 'AF7', 'AF8', 'TP10'].forEach((c, i) => { batch[c] = rawEeg ? rawEeg(64, n, i, r) : makers[i](64, n, e, wave); });
        bus.publish('Aetheria_EEG', { batch });
      }, 250);
    }
    if (on) setInterval(() => on(rel(), { bus, pol, fe, ce, bcs, out }), 1000);

    let pol = null;
    const begin = () => {
      fe.reset(); ce.reset(); bcs.reset();
      if (policy) { pol = new PolicyEngine(bus, { ...config, ...cfg }, library); t0 = T / 1000; pol.start(); } else t0 = T / 1000;
    };
    const end = () => { out.pol = pol; quiet(false); return out; };
    if (slowly) return runSlowlyTo(1000 + before * 1000).then(begin).then(() => runSlowlyTo(T + secs * 1000)).then(end);
    runTo(1000 + before * 1000); begin(); runTo(T + secs * 1000);
    return end();
  }
  return { run, config, library, say };
}
