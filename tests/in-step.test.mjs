// Does the heart's wave go in step with the vest? The measure by itself: beats and the vest's place in its breath go
// in, yes, no or "not known" comes out. How the vest's words follow from it is in vest-loop.test.mjs. The lines were
// set on real hearts that are not in this repo (docs/03_state_machine.md, 5.2).
//
// Run: node tests/in-step.test.mjs

import assert from 'node:assert/strict';
import { InStep, inStep, readOwn, IN_STEP } from '../src/vest/in-step.js';
import { rng } from './person.mjs';

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  \u2713 ${name}`); }
  catch (e) { failures++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

/**
 * Seconds of a vest at pace(t) and a heart at 64 a minute. gap(t, turns): what its waves add, in ms. The strap's times
 * are `late` seconds late. Gives back what is said each second, and the measure at the end.
 */
function sit(secs, pace, gap, { late = 0.6, seed = 1, jitter = 8, drop = () => false, every = () => 1 } = {}) {
  const s = new InStep(), r = rng(seed), turnsAt = [0], says = [], rr = [], t = [];
  for (let i = 0; i < secs + 5; i++) turnsAt.push(turnsAt[i] + pace(i) / 60);
  const turns = (x) => { const i = Math.max(0, Math.floor(x)); return turnsAt[i] + (turnsAt[i + 1] - turnsAt[i]) * (x - i); };
  let beat = 0.3, last = null;
  for (let now = 1; now <= secs; now += every(now)) {
    for (;;) { const g = 937 + gap(beat, turns(beat)) + jitter * (2 * r() - 1); if (beat + g / 1000 > now) break; beat += g / 1000; if (!drop(beat)) { rr.push(g); t.push(beat + late); } }
    s.add(now, turns(now) % 1, pace(now)); says.push(s.says(now, rr.slice(-200), t.slice(-200))); last = s.read(now, rr.slice(-200), t.slice(-200));
  }
  return { says, last, s };
}
const wave = (ms, lag = 0) => (t, turns) => ms * Math.sin(2 * Math.PI * (turns + lag)), own = (ms, pace) => (t) => ms * Math.sin(2 * Math.PI * pace / 60 * t);
const slower = (t) => Math.max(6, 14 - t / 20), after = (x) => x.says.slice(90);

test('a wave that turns with the vest is its share of the whole swing, while the pace changes too, and wherever in the breath it turns', () => {
  for (const pace of [() => 6, () => 12, slower]) for (const lag of [0, 0.3, 0.5, 0.8]) {
    const x = sit(200, pace, wave(40, lag)); assert.ok(x.last.share > 0.9, `${x.last.share}`); assert.ok(x.last.more > 10); assert.ok(after(x).every((w) => w === true));
  }
  const two = sit(200, () => 6, (t, turns) => wave(30)(t, turns) + own(30, 15)(t)); assert.ok(Math.abs(two.last.share - 0.5) < 0.08, `half of the swing: ${two.last.share}`);
});
test('an equal wave of the heart\u2019s own beside the vest\u2019s pace is not in step, and steady drift or plain unrest neither', () => {
  for (const [pace, what] of [[() => 6, own(40, 7)], [() => 6, own(40, 5)], [() => 6, own(40, 15)], [slower, own(40, 9)], [() => 6, (t) => t], [() => 6, (t) => 60 * Math.sin(t / 60)], [() => 6, () => 0]]) {
    assert.ok(after(sit(400, pace, what, { jitter: 12 })).every((w) => w === false), String(what));
  }
});
test('nothing is said before the vest has led for a minute and a half, nor from too few beats', () => {
  assert.deepEqual(sit(IN_STEP.sec, () => 6, wave(40)).says.filter((w) => w !== null), []);
  assert.equal(sit(200, () => 6, wave(40), { drop: (t) => t > 150 && t < 185 }).says.at(-1), null);
  assert.equal(sit(200, () => 6, wave(40), { drop: (t) => t > 150 && t < 160 }).says.at(-1), true, 'ten seconds without are no reason');
  const s = new InStep(); assert.equal(s.says(100, [], []), null); s.add(1, 0, 6); s.add(95, 0.4, 6); assert.equal(s.says(95, [], []), null);
  const x = sit(200, () => 6, wave(40)).s; x.reset(); assert.equal(x.full(201), false);
});
test('an extra second from a press, and seconds that come late, do not lose the vest\u2019s turns', () => {
  const s = new InStep(); let turns = 0;
  for (let t = 0, i = 0; i < 300; i++) { const dt = [1, 0.02, 1.3, 1, 4, 0][i % 6], pace = 16 - i / 40; t += dt; turns += pace / 60 * dt; s.add(t, turns % 1, pace); }
  const last = s._at.at(-1); assert.ok(Math.abs(last.turns - turns) < 1e-6, `${last.turns} of ${turns}`);
  assert.ok(after(sit(300, slower, wave(40), { every: (t) => (t % 30 === 0 ? 4 : 1) })).every((w) => w === true));
});
test('what is said stays 20 seconds, and it takes more to begin than to go on', () => {
  for (const sec of [6, 14, 22, 50]) {
    const { says } = sit(1200, () => 6, (t, turns) => (Math.floor(t / sec) % 2 ? 1 : 0) * wave(14)(t, turns) + own(9, 9.3)(t)); let since = null;
    says.forEach((w, i) => { if (i && w !== says[i - 1]) { if (since !== null && says[i - 1] !== null) assert.ok(i - since >= 20, `${i - since} s`); since = i; } });
  }
  assert.ok(IN_STEP.keepShare < IN_STEP.share && IN_STEP.keepMore < IN_STEP.more);
  const s = new InStep(); let r; s.read = () => r; const say = (t, share, more) => { r = { share, more }; return s.says(t, [], []); };
  assert.equal(say(0, 0.12, 9), false); assert.equal(say(30, 0.2, 4), false); assert.equal(say(40, 0.15, 5), true); assert.equal(say(45, 0, 0), true, 'not yet'); assert.equal(say(70, 0.1, 3.5), true); assert.equal(say(71, 0.05, 9), false);
});
test('a strong stretch is marked as clear, a weak one not, and nothing is clear that is not said', () => {
  const s = new InStep(); let r; s.read = () => r; const say = (t, share, more) => { r = share === null ? null : { share, more }; return [s.says(t, [], []), s.clear]; };
  assert.deepEqual(say(0, 0.5, 3), [false, false]); assert.deepEqual(say(30, 0.2, 20), [true, false]); assert.deepEqual(say(31, 0.5, 9), [true, false]); assert.deepEqual(say(32, 0.35, 10), [true, true]); assert.deepEqual(say(33, null), [null, false]);
  s.says(34, [], []); r = { share: 0.5, more: 20 }; s.says(60, [], []); assert.equal(s.clear, true); s.reset(); assert.equal(s.clear, false);
});
test('beats with slips of the strap are mended first', () => {
  const rr = [], t = []; let x = 0; const s = new InStep();
  for (let i = 0; x < 100; i++) { let g = 937 + 30 * Math.sin(2 * Math.PI * x / 10); if (i % 20 === 7) g *= 2; x += g / 1000; if (i % 20 === 13) { rr.push(g * 0.4, g * 0.6); t.push(x - 0.0006 * g, x); } else { rr.push(g); t.push(x); } }
  for (let now = 0; now <= 100; now++) s.add(now, (now / 10) % 1, 6);
  const r = s.read(100, rr, t); assert.ok(r.share > 0.85, `${r.share}`);
});
test('no beats at one and the same time, or all the same, break it', () => {
  for (const g of [1000, 0.001]) { const n = 90, r = inStep(Array(n).fill(g), Array.from({ length: n }, (_, i) => i), Array.from({ length: n }, (_, i) => i / 10)); assert.ok(r.share >= 0 && r.share < 0.01 && Number.isFinite(r.more), JSON.stringify(r)); }
});

/** A minute and a half of a heart at 64 with these waves, and what readOwn makes of it in every second after the first 60. */
const look = (gap, { known = false, jitter = 8, seed = 2, drop = () => false, secs = 150 } = {}) => {
  const r = rng(seed), rr = [], t = [], out = []; let beat = 0.3;
  for (let now = 1; now <= secs; now++) { for (;;) { const g = 937 + gap(beat) + jitter * (2 * r() - 1); if (beat + g / 1000 > now) break; beat += g / 1000; if (!drop(beat)) { rr.push(g); t.push(beat); } } if (now > 62) out.push(readOwn(now, rr.slice(-200), t.slice(-200), known)); }
  return out;
};
test('the person\u2019s own wave: its pace, from 3 to 14 a minute, and clear when it is large and nearly alone', () => {
  for (const pace of [3, 3.5, 4, 5, 6, 8, 10, 14]) for (const known of [false, true]) for (const w of look(own(60, pace), { known })) { assert.ok(w.clear, `${pace}, ${known}: ${JSON.stringify(w)}`); assert.ok(Math.abs(w.pace / pace - 1) < (known && pace < 4 ? 0.15 : 0.09), `${pace}, ${known}: ${w.pace}`); assert.ok(w.size > 90 && w.size < 150, `${w.size} ms from top to bottom`); }
});
test('a small wave, two waves, plain drift and unrest are not clear', () => {
  for (const known of [false, true]) {
    for (const g of [own(15, 4), (t) => own(40, 4)(t) + own(40, 11)(t), (t) => 2 * t, (t) => -3 * t, () => 0]) assert.ok(look(g, { known }).every((w) => !w?.clear), `${known}: ${g}`);
  }
  let walk = 0; const r = rng(5), noise = Array.from({ length: 400 }, () => (walk += 12 * (2 * r() - 1))), got = look((t) => noise[Math.floor(t)], { secs: 380 }); assert.ok(got.filter((w) => w?.clear && w.pace < 6).length < 0.05 * got.length, 'a heart that wanders');
});
test('too few beats, or none: no wave is made up', () => {
  assert.equal(readOwn(100, [], [], true), null); assert.ok(look(own(60, 4), { drop: (t) => t > 70 && t < 110, secs: 112 }).slice(-4).every((w) => w === null));
});

console.log(`\n${failures ? '\u2717' : '\u2713'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
