// Does the strap count the vest's thumps as heartbeats? The check alone, on made-up hearts that do not
// care about the vest, then the headband's pulse, then the controller that connects it all to the Lab.
// (The alarm lines were set on real public heartbeats, which are not in this repo: see echo-check.js.)
//
// Run: node tests/vest-echo.test.mjs

import assert from 'node:assert/strict';
import { EchoCheck } from '../src/vest/echo-check.js';
import { headPulse } from '../src/vest/head-pulse.js';
import { VEST_LOOP } from '../src/vest/vest-loop.js';
import { BeatClock } from '../src/features/rr-clean.js';
import { EventBus } from '../src/streams/event-bus.js';
import { makePerson, hugVest, rng } from './person.mjs';

let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

/** Ten minutes of Hug at a share of the heart. Seconds until the alarm, or null; and the highest share seen. */
function listen(who, { at = VEST_LOOP.share, dub = false, late = 0, secs = 600 } = {}) {
  const person = makePerson({ settles: 0, ...who }), vest = hugVest((who.rate ?? 68) * at), check = new EchoCheck(), clock = new BeatClock();
  let most = 0;
  for (let s = 0; s < secs; s++) {
    const v = vest(person.t), got = person.second(dub ? { ...v, thumps: v.thumps.flatMap((x) => [x, x + 0.3]) } : v);
    check.add(got.packets.flatMap((p) => clock.add(p.rr, p.at + late)), v.thumps);
    const r = check.read(person.t);
    if (r) { most = Math.max(most, r.share); if (r.alarm) return { after: s + 1, most }; }
  }
  return { after: null, most };
}

console.log('\nDoes the strap hear the vest?');

await test('a clean strap: no alarm in ten minutes, at any resting heart', () => {
  let seed = 0;
  for (const rate of [55, 59, 64, 70, 76, 81]) for (let i = 0; i < 4; i++) { const r = listen({ seed: ++seed, rate }); assert.equal(r.after, null, `heart ${rate}, seed ${seed}: alarm after ${r.after} s, share ${r.most.toFixed(2)}`); }
});

await test('a very even heart does not fall in step with the thumps', () => {
  const even = { drift: 2, jitter: 6, ownWave: 2, swing: 4, stirs: 0 }, alarms = (at) => [1, 2, 3, 4, 5, 6].filter((seed) => listen({ seed, rate: 54 + 4 * seed, ...even }, { at }).after !== null).length;
  assert.equal(alarms(VEST_LOOP.share), 0); assert.ok(alarms(0.8) > 2, 'at 80%, 5 beats to 4 thumps, it does');
});

await test('thumps counted as beats are heard: all or 1 in 4 within two minutes, 1 in 10 within ten', () => {
  const cases = { all: [{ countsThumps: 1 }, 70], 'all, with the softer knocks': [{ countsThumps: 1 }, 70, true], 'half, and half the beats hidden': [{ countsThumps: 0.5, hidesBeats: 0.5 }, 90], '1 in 4': [{ countsThumps: 0.25 }, 120], '1 in 10': [{ countsThumps: 0.1 }, 600], 'only thumps': [{ countsThumps: 1, hidesBeats: 1 }, 70] };
  for (const [name, [strap, within, dub]] of Object.entries(cases)) for (let seed = 1; seed <= 4; seed++) {
    const r = listen({ seed, rate: 60 + 4 * seed, strap }, { dub }); assert.ok(r.after !== null && r.after <= within, `${name}, seed ${seed}: ${r.after} s, share ${r.most.toFixed(2)}`);
  }
});

await test('how late the strap\u2019s packets come does not matter', () => {
  for (const late of [0.1, 0.35, 0.7, 1.2]) {
    assert.ok(listen({ seed: 3, strap: { countsThumps: 0.5 } }, { late }).after <= 90, `${late} s late: not heard`);
    assert.equal(listen({ seed: 3 }, { late }).after, null, `${late} s late: false alarm`);
  }
});

/** n beats, a share of them at one place after the thump and the rest spread evenly, one thump a second. */
function made(share, n = 100) {
  const c = new EchoCheck(), beats = [], thumps = [];
  for (let i = 0; i < 90; i++) thumps.push(i);
  for (let i = 0; i < n; i++) { const k = Math.floor(i * 88 / n); beats.push(k + (i % 100 < share * 100 ? 0.5 : ((i * 0.618) % 1) * 0.4 + (i % 2 ? 0.55 : 0))); }
  c.add(beats.sort((a, b) => a - b), thumps);
  return c;
}

await test('a headband pulse that differs lowers the line, but is no alarm without the check', () => {
  let between = 0;
  for (let s = 0; s <= 0.3; s += 0.01) {
    const r = made(s).read(90), w = made(s).read(90, true);
    if (r.alarm) assert.ok(w.alarm); else if (w.alarm) between++;
  }
  assert.ok(between > 0, 'the line is the same');
  assert.equal(made(0).read(90, true).alarm, false);
});

await test('says nothing while there is too little to go by, and forgets on reset', () => {
  const c = new EchoCheck(); assert.equal(c.read(100), null);
  c.add([1, 2, 3], [0, 1, 2, 3, 4, 5]); assert.equal(c.read(6), null);
  const m = made(0.5); assert.ok(m.read(90).alarm); m.reset(); assert.equal(m.read(90), null);
});

await test('beats in a silence say nothing', () => {
  const c = new EchoCheck(), gap = 0.9;
  c.add(Array.from({ length: 90 }, (_, i) => 20 + i * gap), Array.from({ length: 18 }, (_, i) => i * 1.1));
  assert.equal(c.read(100), null);
});

console.log('\nThe headband\u2019s pulse:');

const pulseWave = (bpm, noise, { secs = 30, rate = 64, seed = 1 } = {}) => {
  const r = rng(seed), f = bpm / 60;
  return Array.from({ length: secs * rate }, (_, i) => { const t = i / rate; return 500 + Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t + 1) + 0.3 * Math.sin(0.2 * t) + noise * (r() + r() + r() - 1.5) * 2; });
};

await test('finds the pulse of a clear wave, from 45 to 120', () => {
  for (const bpm of [45, 58, 72, 95, 120]) { const p = headPulse(pulseWave(bpm, 0.4), 64); assert.ok(p.clear, `${bpm}: not clear`); assert.ok(Math.abs(p.bpm - bpm) < 2, `${bpm}: ${p.bpm}`); }
});

await test('speaks up only when it is clear: not for noise, a flat line, or a short piece', () => {
  for (let seed = 1; seed <= 20; seed++) assert.equal(headPulse(pulseWave(70, 0, { seed }).map((x, i, a) => rng(seed * 1000 + i)()), 64).clear, false, `noise ${seed}`);
  assert.equal(headPulse(new Array(1920).fill(3), 64).clear, false);
  assert.equal(headPulse(pulseWave(70, 0, { secs: 20 }), 64), null); assert.equal(headPulse(null, 64), null); assert.equal(headPulse([1, 2], undefined), null);
});

console.log('\nThe controller:');

/** The controller on a real bus, with a clock that moves when told to, and a voice that only writes down. */
async function bench() {
  let T = 50000, tick = null, cleared = false;
  performance.now = () => T;
  globalThis.setInterval = (f) => { tick = f; return 7; }; globalThis.clearInterval = (id) => { if (id === 7) cleared = true; };
  const { VestController } = await import('../src/vest/vest-controller.js');
  const bus = new EventBus(), out = [], calls = [];
  const voice = {
    mode: 'off', pace: null, level: 1, next: 0, all: [],
    setMode(m) { this.mode = m; this.next = T / 1000 + 0.1; calls.push(m); }, setPace(p) { this.pace = p; }, setLevel(x) { this.level = x; },
    pump() { if (this.mode === 'hug') for (; this.next <= T / 1000; this.next += 60 / this.pace) this.all.push(this.next); },
    stop() { this.mode = 'off'; calls.push('stop'); }, thumps(since) { return this.all.filter((x) => x > since); },
    get now() { return { mode: this.mode, phase: 0.25, level: this.level, pitch: 40 }; },
  };
  const delivery = { vest: voice, playing: false, setVestOn(on) { calls.push(on ? 'on' : 'off'); if (!on) voice.stop(); } };
  const vest = new VestController({ bus, delivery });
  bus.subscribe('Aetheria_Vest', (p) => out.push(p));
  let beat = T / 1000;
  const go = (secs, { rate = 70, strap = 'good' } = {}) => {
    for (let i = 0; i < secs; i++) {
      T += 1000;
      for (let n = 0; beat + 60 / rate <= T / 1000; n++) { beat += 60 / rate; if (strap === 'good') bus.publish('Aetheria_RR', { rr_ms: 60000 / rate, beat_t: beat }); }
      bus.publish('Aetheria_Features', { type: 'all_features', sensors: { strap, headband: 'off' }, heart: { meanHR: rate }, respiration: { breathRate: 12 }, head: null });
      tick();
    }
    return out.at(-1);
  };
  const state = (to) => bus.publish('Aetheria_State', { type: 'state_transition', from: 'x', to });
  return { vest, voice, bus, out, calls, delivery, go, state, get cleared() { return cleared; } };
}

await test('Off: plays nothing and publishes nothing, but has listened when the vest is switched on', async () => {
  const b = await bench(); b.state('BASELINE'); b.go(90); b.state('COHERENCE_BUILDING'); b.go(20);
  assert.equal(b.out.length, 0); assert.deepEqual(b.calls, []);
  b.vest.setMode('hug'); // at once, not with the next second
  assert.equal(b.out.length, 1); assert.equal(b.out[0].voice, 'hug'); assert.equal(b.voice.mode, 'hug'); assert.ok(Math.abs(b.voice.pace - 70 * VEST_LOOP.share) < 0.5, `${b.voice.pace}`);
});

await test('one plan a second with place and thumps, silent in the quiet start, and silent at once when the closing begins', async () => {
  const b = await bench(); b.vest.setMode('hug'); b.state('BASELINE'); b.go(90);
  assert.ok(b.out.length >= 90 && b.out.every((p) => p.voice === 'off')); assert.ok(!b.calls.includes('hug'));
  b.state('COHERENCE_BUILDING'); const n = b.out.length; const p = b.go(30);
  assert.equal(b.out.length, n + 30); assert.equal(p.voice, 'hug'); assert.equal(p.phase01, 0.25);
  const told = b.out.slice(n).flatMap((x) => x.thumps); assert.deepEqual(told, b.voice.all, 'each thump once');
  b.state('CLOSING'); assert.equal(b.out.at(-1).reason, 'closing'); assert.equal(b.voice.mode, 'off');
  b.state('COMPLETE'); assert.equal(b.go(1).reason, 'no session');
});

await test('without the strap Hug waits, and the switch to Off is heard at once', async () => {
  const b = await bench(); b.vest.setMode('hug'); b.state('BASELINE'); b.go(90, { strap: 'off' }); b.state('SEEKING');
  const p = b.go(20, { strap: 'off' }); assert.equal(p.state, 'waiting'); assert.equal(b.voice.mode, 'off');
  b.vest.setMode('tone'); assert.equal(b.voice.mode, 'tone');
  const n = b.out.length; b.vest.setMode('off'); assert.equal(b.voice.mode, 'off'); b.go(5); assert.equal(b.out.length, n);
});

await test('Ease off is heard at once, a short session goes by its own step, and a tone without a session hums', async () => {
  const b = await bench(); b.vest.setMode('flow'); assert.equal(b.out.at(-1).voice, 'off');
  b.delivery.playing = true; assert.equal(b.go(1).voice, 'tone'); b.delivery.playing = false; assert.equal(b.go(1).voice, 'off');
  b.state('BASELINE'); b.bus.publish('Aetheria_State', { type: 'length', range: 'HEAD' }); b.go(90); b.state('SEEKING');
  assert.ok(Math.abs(b.go(1).pace - 12) < 0.01); b.go(34);
  assert.ok(Math.abs(b.out.at(-1).pace - 12 / 1.03) < 0.01, `${b.out.at(-1).pace}`);
  const before = b.out.at(-1).pace; b.vest.easeOff(); assert.ok(Math.abs(b.out.at(-1).pace - before - 2) < 0.01); assert.equal(b.out.at(-1).state, 'eased');
});

await test('Flow goes round from side to side only for someone who chose that in the Vest check', async () => {
  const flow = async (kept) => {
    globalThis.localStorage = { getItem: (k) => (k === 'aetheria_vest_check' ? kept : null) };
    const b = await bench(); b.vest.setMode('flow'); b.state('BASELINE'); b.go(90); b.state('SEEKING'); b.go(2); assert.equal(b.voice.mode, 'flow'); return b.voice.sway;
  };
  assert.equal(await flow('{"sway":"A","pick":"A"}'), true);
  for (const kept of ['{"sway":"A","pick":"B"}', '{"sway":"A","pick":"same"}', '{"sway":"A"}', null, 'broken']) assert.equal(await flow(kept), false, String(kept));
  delete globalThis.localStorage;
});

await test('the sound stands still: no voice, and it is not told as playing', async () => {
  const b = await bench(); b.vest.setMode('flow'); b.state('BASELINE'); b.go(90); b.state('SEEKING'); assert.equal(b.go(40).voice, 'flow');
  b.voice.held = true; const p = b.go(30); assert.deepEqual([p.voice, p.state, p.reason], ['off', 'waiting', 'sound paused']);
  b.voice.held = false; assert.equal(b.go(1).voice, 'flow');
});

await test('no sound started yet: it still says what it will do; stop ends everything', async () => {
  const b = await bench(); const { vest } = b.delivery; b.delivery.vest = null; b.vest.setMode('tone'); assert.equal(b.go(2).state, 'silent');
  b.delivery.vest = vest; b.vest.stop(); assert.ok(b.cleared); assert.equal(vest.mode, 'off');
  const n = b.out.length; b.state('BASELINE'); assert.equal(b.out.length, n);
});

console.log(failures ? `\n${failures} failed\n` : '\nAll passed\n');
process.exit(failures ? 1 : 0);
