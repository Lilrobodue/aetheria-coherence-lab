// A made-up person in a vest, for testing the vest loop. No imports, same result every time for one seed.
//
//   const p = makePerson({ seed: 3, ownPace: 14, bestPace: 5.5, follows: 1 });
//   const vest = flowVest((t) => 8);                 // or hugVest((t) => 62), or what your loop plays
//   const s = p.second(vest(p.t));                   // one second goes by
//   s.packets.forEach((k) => h10._parseHR(packetBytes(k)));   // what the strap sends: 0, 1 or 2 packets
//   s.truth                                          // what was really going on, for the test to compare with
//
// What you tell it each second (the vest over the coming second):
//   { mode: 'off' | 'flow' | 'hug',
//     level: 0..1,            how strong the vest is; 0 means nobody can go with it
//     pace: breaths a minute, flow only
//     phase: 0..1,            flow only: where the swell stands when the second begins (0 = starts to rise, 0.5 = top)
//     thumps: [seconds] }     times of the thumps that start in this second, on the same clock as p.t
//
// What the numbers rest on. Size of the slow wave from minute to minute, drift and jitter are set so that the
// lab's own readings of this person stray as much as they do in real recordings. How the wave grows at the
// best pace and how well anyone follows a vest are ASSUMPTIONS, there to be varied, not facts.

export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const within = (list, t) => (list || []).some(([a, b]) => t >= a && t < b);
const STEP = 0.02;

export const PERSON = {
  seed: 1,
  // the heart
  rate: 68,          // beats a minute at the start
  settles: -5,       // beats a minute it changes BY ITSELF over ten minutes of sitting still, then it stays
  drift: 38,         // ms, slow wander of the gap between beats
  jitter: 8,         // ms, from beat to beat
  ownWave: 14,       // ms, the heart's own slow wave of 5 to 7 a minute. It is there without any breath behind it
  stirs: 8,          // times an hour they shift in the seat: the rate goes up by 4 to 14 for a quarter of a minute
  // breathing
  ownPace: 14,       // breaths a minute when nothing leads
  paceWander: 1,     // how far that strays over a minute
  uneven: 0.24,      // and how unequal one breath is to the next (share of its length). Led by a vest: a quarter of this
  bestPace: 5.8,     // the pace at which the heart's wave is largest
  swing: 120,        // ms from top to bottom at the best pace
  width: 0.5,        // how soon the wave shrinks away from it, in doublings of pace. 0.5: 9% smaller one breath off; 0.25: 25%
  build: 12,         // seconds for the wave to grow or shrink after a change of pace
  wander: 0.34,      // how much the size strays by itself from minute to minute (sd of its logarithm)
  // going with the vest
  follows: 1,        // share of the time they breathe with the vest: 0 never, 1 always
  stretches: null,   // [[from, to]] seconds in which they do, and at no other time. Then follows counts for nothing
  slower: null,      // [[from, to, pace]] seconds in which they breathe at a pace of their own choice, evenly, whatever the vest does
  slowest: 4.5,      // below this they give up and breathe at their own pace
  delay: 10,         // seconds before they begin
  hugPull: 0,        // share of the way the heart really goes towards the HUG's beat (0: not at all)
  hugReach: 5,       // and never more than this many beats a minute
  strap: {},
};
export const STRAP = {
  countsThumps: 0,   // chance that a thump is taken for a heartbeat
  hidesBeats: 0,     // chance that a real beat is missed while thumps are going on
  rumbleBeats: 0,    // false beats a second at full strength of a FLOW swell
  deaf: 0.3,         // seconds after a beat in which it hears nothing
  misses: 0.002, extra: 0.001, // ordinary slips, per beat
  late: 0.013,       // chance that a packet comes a second late, together with the next one
  gone: [],          // [[from, to]] seconds with no packets at all (radio)
  loose: [],         // [[from, to]] seconds with packets but no beats in them (skin contact)
};

/** How large the wave is at a pace, as a share of the largest. */
export const waveShare = (pace, best, width) => 1 / Math.sqrt(1 + (Math.log2(pace / best) / width) ** 2);

export function makePerson(options = {}) {
  const o = { ...PERSON, ...options }, strap = { ...STRAP, ...(options.strap || {}) };
  const r = rng(o.seed * 7919 + 13), rs = rng(o.seed * 104729 + 7); // body and strap draw apart, so a worse strap leaves the body the same
  let t = 0;
  // body
  let drift = o.drift * gauss(r), ln = o.wander * gauss(r), paceOff = 0, w1 = 0, w2 = 0;
  let breath = r(), pace = o.ownPace, size = waveShare(pace, o.bestPace, o.width);
  let going = false, goingSince = null, turnAt = 0, flowFor = 0, pulled = 0;
  let filled = r(), need = 1, thisBreath = 1, stir = 0;
  // strap
  let heard = null, skip = false, gaps = [], held = null, lastHr = Math.round(o.rate), shownRates = [], thumpedAt = -Infinity;

  /** With follows between 0 and 1 they go along for a while, lose it, and come back. */
  function decide(vest) {
    const can = vest.mode === 'flow' && vest.level > 0 && vest.pace >= o.slowest - 1e-9;
    flowFor = can ? flowFor + STEP : 0;
    if (o.stretches) { going = can && within(o.stretches, t); return; }
    if (!can || flowFor < o.delay || o.follows <= 0) { going = false; return; }
    if (o.follows >= 1) { going = true; return; }
    if (t >= turnAt) { going = flowFor < o.delay + STEP ? r() < o.follows : !going; turnAt = t - 120 * (going ? o.follows : 1 - o.follows) * Math.log(1 - r()); }
  }

  function second(vest = {}) {
    const v = { mode: 'off', level: 1, pace: 0, phase: 0, thumps: [], ...vest }, from = t, beats = [], n = Math.round(1 / STEP);
    for (let i = 0; i < n; i++) {
      t = from + i * STEP;
      decide(v); const self = o.slower?.find(([a, b]) => t >= a && t < b); if (self) going = false;
      // breathing
      paceOff += -paceOff * STEP / 40 + o.paceWander * Math.sqrt(2 * STEP / 40) * gauss(r);
      const want = self ? self[2] : going ? v.pace : Math.max(4, o.ownPace + paceOff);
      pace += (want - pace) * STEP / 6;
      let speed = pace / 60 * thisBreath;
      if (going) speed += 0.05 * Math.sin(2 * Math.PI * (v.phase + i * STEP * v.pace / 60 - breath)); // keeps step with the swell
      const before = Math.floor(breath); breath += speed * STEP;
      if (Math.floor(breath) > before) thisBreath = Math.exp(o.uneven * (going || self ? 0.25 : 1) * gauss(r));
      // the heart's answer to it
      size += (waveShare(pace, o.bestPace, o.width) - size) * STEP / o.build;
      ln += -ln * STEP / 70 + o.wander * Math.sqrt(2 * STEP / 70) * gauss(r);
      drift += -drift * STEP / 80 + o.drift * Math.sqrt(2 * STEP / 80) * gauss(r);
      // the heart's own wave: noise through a soft resonance at 6 a minute
      const w0 = 2 * Math.PI * 0.1, damp = 0.18 * w0; // the scale below gives it the rms asked for
      const a = -w0 * w0 * w1 - 2 * damp * w2 + o.ownWave * Math.sqrt(4 * damp * w0 * w0 / STEP) * gauss(r);
      w2 += a * STEP; w1 += w2 * STEP;
      let rate = o.rate + o.settles * Math.min(1, t / 600);
      const hug = v.mode === 'hug' && v.level > 0 && v.bpm ? clamp(o.hugPull * (v.bpm - rate), -o.hugReach, o.hugReach) : 0;
      pulled += (hug - pulled) * STEP / 60;
      if (r() < o.stirs / 3600 * STEP) stir = 4 + 10 * r();
      stir -= stir * STEP / 12;
      rate += pulled + stir;
      const gap = Math.max(330, 60000 / rate + drift + w1 - (o.swing / 2) * size * Math.exp(ln) * Math.sin(2 * Math.PI * breath));
      filled += STEP * 1000 / gap;
      if (filled >= need) { beats.push(t + STEP * (1 - (filled - need) * gap / (STEP * 1000))); filled -= need; need = 1 + o.jitter * gauss(r) / gap; }
    }
    t = from + n * STEP;
    return { t, packets: listen(beats, v, from), truth: { beats, rate: o.rate + o.settles * Math.min(1, t / 600) + pulled, pace, breath: breath % 1, going, share: size, swing: o.swing * size * Math.exp(ln) } };
  }

  /** What the strap makes of that second. */
  function listen(beats, v, from) {
    const noise = [], thumps = (v.level > 0 ? v.thumps : []).filter((x) => x >= from && x < from + 1);
    for (const x of thumps) { thumpedAt = x; if (rs() < strap.countsThumps * Math.min(1, v.level)) noise.push(x + 0.04); }
    if (v.mode === 'flow' && rs() < strap.rumbleBeats * v.level) noise.push(from + rs());
    const shaken = from + 1 - thumpedAt < 2;
    const real = beats.filter(() => rs() >= strap.misses && !(shaken && rs() < strap.hidesBeats));
    for (const x of beats) if (rs() < strap.extra) noise.push(x + 0.35 + 0.1 * rs());
    const loose = within(strap.loose, from);
    if (loose) skip = true; // it has lost its place: the next gap is not known
    else for (const x of [...real, ...noise].sort((a, b) => a - b)) {
      if (heard !== null && x - heard < strap.deaf) continue;
      if (heard !== null && !skip) gaps.push(Math.round((x - heard) * 1024) / 1.024);
      heard = x; skip = false;
    }
    if (gaps.length) { shownRates = [...shownRates, ...gaps].slice(-6); lastHr = Math.round(60000 * shownRates.length / shownRates.reduce((a, b) => a + b, 0)); }
    const packet = { at: from + 1 + 0.02 * rs(), hr: lastHr, rr: loose ? [] : gaps, contact: !loose };
    gaps = [];
    const out = held ? [held, packet] : [packet];
    held = null;
    if (within(strap.gone, from)) return [];
    if (rs() < strap.late) { held = out.pop(); if (out.length) { out[0].at = from + 1; } }
    for (const k of out) k.at = Math.max(k.at, from + 1);
    return out;
  }

  return { second, options: { ...o, strap }, get t() { return t; } };
}

/** One strap packet as the bytes a real one sends, for PolarH10._parseHR. */
export function packetBytes({ hr, rr = [], contact = true }) {
  const b = new DataView(new ArrayBuffer(2 + 2 * rr.length));
  b.setUint8(0, (contact ? 0x06 : 0x04) | (rr.length ? 0x10 : 0)); b.setUint8(1, clamp(Math.round(hr), 0, 255));
  rr.forEach((ms, i) => b.setUint16(2 + 2 * i, Math.round(ms * 1.024), true));
  return b;
}

// --- Two plain vests to try a person with. A real loop answers the same way. ---

/** A swell at pace(t) breaths a minute. Ask it once for every second, in order. */
export function flowVest(pace, level = () => 1) {
  let phase = 0;
  return (t) => { const p = typeof pace === 'function' ? pace(t) : pace, v = { mode: 'flow', level: level(t), pace: p, phase, thumps: [] }; phase = (phase + p / 60) % 1; return v; };
}

/** A lub-dub at bpm(t). thumps holds the LUBs; with dub: true the softer second knock as well. */
export function hugVest(bpm, level = () => 1, { dub = false } = {}) {
  let next = null;
  return (t) => {
    const thumps = []; let b = typeof bpm === 'function' ? bpm(t) : bpm;
    if (next === null || next < t) next = t;
    while (b && next < t + 1) { thumps.push(next); if (dub) thumps.push(next + 0.2); next += 60 / b; }
    return { mode: b ? 'hug' : 'off', level: level(t), bpm: b, pace: 0, phase: 0, thumps: thumps.filter((x) => x < t + 1) };
  };
}
