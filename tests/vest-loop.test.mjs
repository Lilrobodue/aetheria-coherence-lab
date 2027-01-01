// The vest loop: what the vest does next. First rule by rule, with readings given by hand, then whole
// sessions with made-up people (person.mjs) whose strap is read the way the Lab reads a real one.
//
// Run: node tests/vest-loop.test.mjs

import assert from 'node:assert/strict';
import { VestLoop, VEST_LOOP } from '../src/vest/vest-loop.js';
import { BeatClock } from '../src/features/rr-clean.js';
import { readBeats } from '../src/features/beat-spectrum.js';
import { computeHeartFeatures } from '../src/features/heart-features.js';
import { breathingFromBeats } from '../src/features/respiration.js';
import { makePerson } from './person.mjs';

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const near = (a, b, by, what = '') => assert.ok(a !== null && Math.abs(a - b) <= by, `${what} ${a} is not ${b} (within ${by})`);
const lines = new Set(); // every line the vest said in this file
const SHARE = VEST_LOOP.share; // Hug's beat as a share of the heart rate

/**
 * A loop with readings by hand. go(secs, {...}) changes what is heard from then on and gives back the plans.
 * twice: the strap counts every beat a second time, a third of a second later (the T wave), but 1 in `twice` only once.
 * goes: the heart's wave goes with Flow's swell, this many seconds up and down. own: it has one of its own, [seconds up and down, how many a minute].
 */
function hand(mode, now = {}) {
  const loop = new VestLoop(), was = { rate: 70, phase: 'baseline', strap: 'good', headband: 'off', breathRate: null, thumps: [], ...now };
  let t = 100, beat = 100, n = 0, phase = null, pace = 0; const breaths = []; // the pace of each breath of the voice. late: it has begun the next one just before the plan came
  loop.setMode(mode, t);
  const go = (secs, change = {}) => {
    Object.assign(was, change);
    const plans = [];
    for (let i = 0; i < secs; i++) {
      t++;
      const { rate, goes = 0, own = [0, 0], ...rest } = was, beats = { rr: [], t: [] };
      const wave = (x) => (phase === null ? 0 : (typeof goes === 'function' ? goes(null, i) : goes) * Math.sin(2 * Math.PI * (phase + pace / 60 * (x - t)))) + own[0] * Math.sin(2 * Math.PI * own[1] / 60 * x);
      if (phase !== null) { phase += pace / 60; if (phase >= 1) { phase %= 1; pace = (was.late && plans.at(-2)?.pace) || plans.at(-1)?.pace || pace; breaths.push(pace); } }
      for (;;) { const gap = 60 / rate + 0.012 * Math.sin(n) + wave(beat); if (beat + gap > t) break; beat += gap; n++; for (const g of was.twice && n % was.twice ? [0.33, gap - 0.33] : [gap]) { beats.rr.push(g * 1000); beats.t.push(beat - (g === 0.33 ? gap - g : 0)); } }
      const input = { t, hr: rate, thetaAbove: null, headPulse: null, shortSession: false, vestPhase: phase, beats: was.strap === 'good' ? beats : { rr: [], t: [] }, ...rest };
      for (const k of Object.keys(input)) if (typeof input[k] === 'function') input[k] = input[k](plans.at(-1), i);
      plans.push(loop.step(input)); lines.add(plans.at(-1).line);
      if (plans.at(-1).voice !== 'flow') phase = null; else if (phase === null) { phase = 0; pace = plans.at(-1).pace; } // from the next second on, as the voice does
    }
    return plans;
  };
  return { loop, go, breaths, get t() { return t; }, one: (change) => go(1, change)[0] };
}
const paces = (plans) => plans.map((p) => p.pace);

console.log('\nThe vest, all modes:');

test('silent in the quiet start, in the closing and without a session, in every mode', () => {
  for (const mode of ['tone', 'flow', 'hug']) for (const phase of ['idle', 'baseline', 'closing', 'done']) {
    const h = hand(mode); h.go(70); h.go(60, { phase: 'active' });
    for (const p of h.go(30, { phase })) { assert.equal(p.voice, 'off', `${mode} ${phase}`); assert.equal(p.state, 'silent'); assert.ok(p.line); }
  }
});

test('Off says nothing and plays nothing, but what it heard is there when the vest is switched on', () => {
  const h = hand('off'); h.go(70);
  for (const p of h.go(30, { phase: 'active' })) assert.deepEqual([p.state, p.voice, p.line], ['off', 'off', '']);
  h.loop.setMode('hug', h.t);
  const p = h.one();
  assert.equal(p.voice, 'hug'); near(p.pace, 70 * SHARE, 0.5);
});

test('Tone is a steady hum, and plays without the strap', () => {
  const h = hand('tone', { strap: 'off' }); h.go(70);
  for (const p of h.go(30, { phase: 'active' })) assert.deepEqual([p.voice, p.pace, p.level], ['tone', null, 1]);
});

test('a tone tried by hand, without a session, gets the hum', () => {
  for (const mode of ['tone', 'flow', 'hug']) {
    const h = hand(mode, { phase: 'idle', playing: true });
    assert.equal(h.one().voice, 'tone');
    h.loop.easeOff(h.t); near(h.one().level, 0.6, 1e-9);
    assert.equal(h.one({ playing: false }).voice, 'off');
  }
});

test('Ease off in Tone: softer each time, never silent, and it stays softer', () => {
  const h = hand('tone'); h.go(70); h.go(10, { phase: 'active' });
  let last = 1;
  for (let i = 0; i < 6; i++) { h.loop.easeOff(h.t); const p = h.go(40).at(-1); assert.ok(p.level < last || p.level === 0.2); assert.equal(p.state, 'eased'); last = p.level; }
  near(last, 0.2, 1e-9);
});

test('Ease off says how soft it is and how long that holds, in a session and after it, and when it can do no more', () => {
  const h = hand('tone'); h.go(70); h.go(5, { phase: 'active' }); assert.match(h.one().line, /^It follows the tone, not your body\.$/);
  const say = (p, x) => { assert.ok(p.line.includes(x), p.line); return p; };
  for (const much of ['60%', '36%', '22%']) { h.loop.easeOff(h.t); const p = say(h.one(), `Eased off to ${much} this session.`); assert.ok(!p.softest); }
  h.loop.easeOff(h.t); assert.ok(say(h.one(), 'As soft as it goes, for this session.').softest);
  say(h.go(5, { phase: 'done', playing: true }).at(-1), 'As soft as it goes. A session starts at full strength.');
  h.loop.setMode('off', h.t); assert.equal(h.one({ phase: 'active', playing: false }).line, '', 'Off says nothing');
  const s = hand('hug', { strap: 'off' }); s.go(70); s.go(5, { phase: 'active' }); s.loop.easeOff(s.t); say(s.one(), 'It will be softer: 60%.');
});

test('Ease off in Flow can still do something at the lowest strength, and after the session it makes the hum softer at once', () => {
  const h = hand('tone', { breathRate: 12 }); h.go(70); h.go(5, { phase: 'active' }); for (let i = 0; i < 4; i++) h.loop.easeOff(h.t);
  h.loop.setMode('flow', h.t); for (const want of [false, false, true]) { assert.equal(h.one().softest, want); h.loop.easeOff(h.t); }
  const f = hand('flow', { breathRate: 12 }); f.go(70); f.go(60, { phase: 'active' }); f.one({ phase: 'done', playing: true });
  f.loop.easeOff(f.t); near(f.one().level, 0.6, 1e-9);
});

test('the closing heartbeat: says what it is, not that the vest is quiet', () => {
  for (const mode of ['tone', 'flow', 'hug']) for (const phase of ['done', 'idle']) {
    const h = hand(mode); h.go(70); h.go(20, { phase: 'active' }); h.go(5, { phase: 'closing' });
    const p = h.one({ phase, heartbeat: true }); assert.deepEqual([p.voice, p.reason, p.line], ['off', 'closing heartbeat', 'Three beats, each slower and softer.']);
    assert.equal(h.one({ heartbeat: false }).reason, 'no session');
  }
});

test('a second session starts afresh', () => {
  const h = hand('flow', { breathRate: 12 }); h.go(70); h.go(200, { phase: 'active' }); h.loop.easeOff(h.t); h.go(10); h.go(30, { phase: 'done' });
  h.go(70, { phase: 'baseline', breathRate: 9 });
  const p = h.one({ phase: 'active' });
  assert.equal(p.reason, 'start'); near(p.pace, 9, 0.01); assert.equal(p.level, 1);
});

test('how soft the person made it stays through every change of mode, and it says so', () => {
  const h = hand('hug'); h.go(70); h.go(10, { phase: 'active' });
  for (let i = 0; i < 3; i++) h.loop.easeOff(h.t);
  for (const mode of ['tone', 'flow', 'off', 'hug', 'tone']) {
    h.loop.setMode(mode, h.t);
    for (const p of h.go(70)) { near(p.level, 0.6 ** 3, 1e-9, mode); if (mode !== 'off') assert.match(p.line, /(Eased off to 22% this session|It will be softer: 22%)\./); }
  }
  h.loop.easeOff(h.t); near(h.one().level, 0.2, 1e-9, 'and softer from there');
});

test('the sound stands still: the vest waits and says so, and goes on from there', () => {
  const f = hand('flow', { breathRate: 12 }); f.go(70); const before = f.go(200, { phase: 'active', breathRate: (p) => p?.pace ?? 12 }).at(-1).pace;
  for (const p of f.go(240, { held: true })) { assert.deepEqual([p.voice, p.pace, p.state], ['off', null, 'waiting']); assert.match(p.line, /sound is paused/); }
  const after = f.go(60, { held: false }); near(after[0].pace, before, 0.25, 'the pace'); assert.ok(after.at(-1).pace < after[0].pace, 'and on');
  const h = hand('hug'); h.go(70); const beat = h.go(60, { phase: 'active' }).at(-1).pace;
  assert.ok(h.go(120, { held: true }).every((p) => p.voice === 'off'));
  const p = h.one({ held: false, rate: 66 }); assert.equal(p.voice, 'hug'); assert.ok(p.pace <= beat, 'two silent minutes were enough to listen in');
  const q = hand('hug'); q.go(70); q.go(30, { phase: 'active' }); assert.match(q.go(5, { held: true }).at(-1).line, /It beats again when the sound is back and it has listened to your heart\.$/); assert.equal(q.one({ held: false }).voice, 'off', 'and so it does');
  const s = hand('tone'); s.go(20, { held: true }); assert.ok(!/paused/.test(s.one().line), 'the quiet start is silent anyway');
});

test('the closing says that the session is closing', () => {
  const h = hand('flow'); h.go(70); h.go(10, { phase: 'active' }); assert.match(h.one({ phase: 'closing' }).line, /The session is closing/);
});

console.log('\nFlow:');

test('starts at the pace of the heart\u2019s wave, kept between 8 and 14, and at 10 when it is not known', () => {
  for (const [own, start, word] of [[12, 12, 'the pace of your heart\u2019s wave'], [18, 14, 'slower'], [6, 8, 'quicker'], [null, 10, 'showed no clear pace']]) {
    const h = hand('flow', { breathRate: own }); h.go(70);
    const p = h.one({ phase: 'active' });
    assert.equal(p.pace, start); assert.ok(p.line.includes(word), p.line); assert.equal(p.seen.ownPace, own);
  }
  const h = hand('flow', { breathRate: 12 }); h.go(9); h.go(61, { breathRate: null });
  assert.equal(h.one({ phase: 'active' }).pace, 10, 'nine seconds of readings are too few');
});

test('holds 30 s, then every breath is 2% longer (3% in a short session), down to 6 and never slower', () => {
  for (const [shortSession, longer] of [[false, 1.02], [true, 1.03]]) {
    const h = hand('flow', { breathRate: 12, shortSession }); h.go(70);
    const all = paces(h.go(700, { phase: 'active', breathRate: (p) => p?.pace ?? 12 }));
    assert.ok(all.slice(0, 30).every((x) => x === 12), 'not held for 30 s');
    const steps = all.slice(1).map((x, i) => all[i] / x).filter((x) => x !== 1);
    assert.ok(steps.slice(0, -1).every((x) => Math.abs(x - longer) < 1e-9), `steps ${steps.slice(0, 3)}`);
    assert.equal(steps.length, Math.ceil(Math.log(2) / Math.log(longer)));
    assert.equal(all.at(-1), 6); assert.ok(Math.min(...all) >= 6);
  }
});

const GOES = 'Your heart\u2019s wave goes with the vest. ', NOT_SEEN = 'Your heart\u2019s wave does not show the vest\u2019s pace just now. That is fine. ';
const SLOWER = 'Your heart\u2019s wave is slower than the vest now. That is fine. ', FOLLOWS = /^The vest follows you, at about \d(\.\d)? breaths a minute, \d+ seconds each\.$/;
/** Line, reason and what is recorded say the same in every second. */
const agree = (plans) => plans.forEach((p, i) => {
  const w = p.seen.withVest; assert.equal(p.line.startsWith(GOES), w === true, `${i}: ${w}, "${p.line}"`); if (p.state !== 'following') assert.equal(p.line.startsWith(NOT_SEEN) || p.line.startsWith(SLOWER), w === false, `${i}: ${w}, "${p.line}"`);
  assert.equal(p.state === 'following', p.reason.startsWith('following')); if (p.state === 'following') assert.ok(w !== false && !/does not show/.test(p.line) && !(/goes back/.test(p.line) && /slower|with the vest/.test(p.line)), p.line); else assert.ok(!/follows you|goes back/.test(p.line), p.line);
  if (/with the vest/.test(p.reason)) assert.equal(p.reason, w ? 'with the vest' : 'not with the vest');
});
/** How long each of them was said, in seconds. */
const stays = (plans) => { const out = []; for (const p of plans) { const last = out.at(-1); if (last?.w === p.seen.withVest) last.sec++; else out.push({ w: p.seen.withVest, sec: 1 }); } return out; };

test('the heart\u2019s wave goes with the vest: says so from the first minute and a half on, whatever the old number says', () => {
  for (const breathRate of [null, 17, (p) => p?.pace ?? 13]) { // none, another wave, the vest's own
    const h = hand('flow', { breathRate: 13 }); h.go(70);
    const all = h.go(700, { phase: 'active', goes: 0.04, breathRate }); agree(all);
    assert.ok(all.slice(0, 90).every((p) => p.seen.withVest === null), 'too early'); assert.ok(all.slice(92).every((p) => p.seen.withVest === true));
    assert.equal(all.at(-1).pace, 6); assert.equal(all.at(-1).line, `${GOES}It stays at 6 breaths a minute.`);
    assert.ok(h.go(30, { phase: 'closing' }).every((p) => p.seen.withVest === null), 'said of a silent vest');
  }
});

test('a wave of the heart\u2019s own does not go with it, and no wave neither', () => {
  for (const own of [[0.04, 13], [0.02, 4.5], [0, 0]]) {
    const h = hand('flow', { breathRate: 13 }); h.go(70); const all = h.go(1200, { phase: 'active', own }); agree(all);
    assert.ok(all.slice(300).every((p) => p.seen.withVest === false), `${own}`);
  }
});

test('it does not show: holds, tries once more, and after a second no the pace stays', () => {
  const h = hand('flow', { breathRate: 13 }); h.go(70);
  const all = h.go(1200, { phase: 'active', own: [0.03, 13] }), held = all.filter((p) => p.reason === 'not with the vest');
  const pace = [...new Set(held.map((p) => p.pace))]; agree(all);
  assert.equal(pace.length, 2, `held at ${pace}`); assert.ok(pace[1] < pace[0] && pace[1] > 6, `${pace}`);
  assert.ok(held.every((p) => p.state === 'holding' && p.line === `${NOT_SEEN}It stays at this pace.`));
  assert.ok(all.slice(-500).every((p) => p.pace === pace[1]), 'it did not stay');
});

test('after the second no it goes on only while the heart goes with the vest, and the words follow the heart each time', () => {
  const h = hand('flow', { breathRate: 13 }); h.go(70);
  let pace = h.go(900, { phase: 'active', own: [0.03, 13] }).at(-1).pace; const rest = [];
  for (const goes of [0.05, 0, 0.05]) {
    const part = h.go(150, { goes }); rest.push(...part); const p = part.at(-1); assert.equal(p.seen.withVest, goes > 0, `${goes}`);
    for (const x of part) { if (x.seen.withVest) assert.equal(x.state, 'leading'); else assert.ok(x.pace >= pace - 0.5 && x.pace <= pace, `${x.pace}`); pace = x.pace; }
    if (!goes) { assert.ok([`${NOT_SEEN}It stays at this pace.`, `${NOT_SEEN}It stays at 6 breaths a minute.`].includes(p.line), p.line); assert.equal(part.at(-20).pace, p.pace, 'it stays'); }
  }
  agree(rest); assert.ok(pace >= 6 && pace < 7); assert.equal(stays(rest).length, 4, 'three changes, no more');
});

test('the words do not flicker: each stays 20 seconds at least, also when the wave comes and goes', () => {
  let changes = 0;
  for (const sec of [7, 15, 25, 40, 60]) {
    const h = hand('flow', { breathRate: 13 }); h.go(70); h.go(95, { phase: 'active' });
    const all = h.go(1500, { goes: (p, i) => (Math.floor(i / sec) % 2 ? 0.02 : 0), own: [0.012, 9] }), s = stays(all); agree(all); changes += s.length - 1;
    for (const x of s.slice(1, -1)) assert.ok(x.sec >= 20, `${x.w} for ${x.sec} s`);
  }
  assert.ok(changes > 10, `only ${changes} changes: nothing was tried`);
});

test('not at first, then it comes along: goes on', () => {
  const h = hand('flow', { breathRate: 13 }); h.go(70);
  const a = h.go(200, { phase: 'active', own: [0.03, 13] }); assert.equal(a.at(-1).reason, 'not with the vest');
  const b = h.go(500, { goes: 0.05, own: [0, 0] }); assert.equal(b.at(-1).pace, 6); assert.equal(b.at(-1).seen.withVest, true);
});

console.log('\nFlow, when they go slower by themselves:');

/** With the vest down to 6, then a wave of their own. */
const slower = (own, secs = 240, more = {}) => { const h = hand('flow', { breathRate: 8 }); h.go(70); const led = h.go(280, { phase: 'active', goes: 0.05 }).at(-1); assert.equal(led.pace, 6); return [h, h.go(secs, { goes: 0, own, ...more })]; };
/** The pace each breath had, and that it changes only between two breaths. */
const steps = (plans) => { const at = plans.map((p) => p.pace).flatMap((x, i, a) => (i && x !== a[i - 1] ? [i] : [])); at.forEach((x, k) => { if (k > 1) assert.ok(x - at[k - 1] >= Math.floor(60 / Math.max(plans[x - 1].pace, plans[at[k - 1] - 1].pace)) - 1, `${plans[x - 1].pace} lasted ${x - at[k - 1]} s`); }); return at.map((x) => plans[x].pace / plans[x - 1].pace); };

test('a clear wave that is slower: the vest comes to it breath by breath, stays there, and says so', () => {
  for (const own of [5, 4, 3.3]) {
    const [, all] = slower([0.06, own]); agree(all);
    const first = all.findIndex((p) => p.state === 'following'), there = all.findIndex((p) => Math.abs(p.pace - own) <= 0.1 * own); assert.ok(first > 5 && first < 60, `${own}: follows after ${first} s`); assert.ok(there > 0 && there < 110, `${own}: there after ${there} s`);
    for (const p of all.slice(there + 5)) { near(p.pace, own, 0.13 * own, 'stays'); assert.equal(p.state, 'following'); assert.ok(FOLLOWS.test(p.line.replace(SLOWER, '').replace(GOES, '')), p.line); }
    for (const s of steps(all)) assert.ok(s >= 1 / 1.3 - 1e-9 && s <= 1.4 + 1e-9, `a breath ${s} of the one before`);
    for (const p of all.slice(first)) if (p.line.includes('follows you')) { const [, x, sec] = p.line.match(/at about ([\d.]+) breaths a minute, (\d+) seconds each\.$/); near(+x, p.pace, 0.051, 'the number above the line'); near(+sec, 60 / p.pace, 0.5, 'and how long a breath really is'); }
  }
});

test('Ease off while the sound is paused, before the first breath: an easier pace from the first breath on, as the line says', () => {
  const h = hand('flow', { breathRate: 12 }); h.go(70); h.go(20, { phase: 'active', held: true }); h.loop.easeOff(h.t); h.go(5); const all = h.go(300, { held: false, goes: 0.05 });
  assert.equal(all[0].voice, 'flow'); near(all.at(-1).pace, 14, 1e-9); assert.match(all.at(-1).line, /An easier pace, and it stays there\./); assert.ok(all.every((p) => p.state === 'eased' && p.pace >= 12)); steps(all);
});

test('what was measured and not in step while it follows is kept for the record: apart', () => {
  const [, all] = slower([0.06, 4]), F = all.filter((p) => p.state === 'following'); agree(all);
  assert.ok(F.some((p) => p.seen.apart) && F.some((p) => p.seen.withVest), 'both happen'); assert.ok(F.filter((p) => p.line.startsWith(SLOWER)).every((p) => p.seen.apart), 'slower is measured'); assert.ok(all.every((p) => !p.seen.apart || (p.seen.withVest === null && p.state === 'following')));
});

test('no strap at all: it says so from the first second, and not that the heart showed no clear pace', () => {
  const h = hand('flow', { strap: 'off', headband: 'good' }); h.go(70); const all = h.go(40, { phase: 'active' });
  assert.equal(all[0].line, 'The strap was not reading, so it starts at 10 breaths a minute.'); assert.ok(all.every((p) => /^The strap (was|is) not reading/.test(p.line) && p.pace === 10)); assert.match(all.at(-1).line, /is not reading/);
  const g = hand('flow'); g.go(70); const gaps = [...g.go(3, { phase: 'active' }), ...g.go(3, { strap: 'unclear' }), ...g.go(3, { strap: 'good' }), ...g.go(2, { strap: 'unclear' })]; assert.deepEqual([...new Set(gaps.map((p) => p.line))], ['Your heart showed no clear pace in the quiet start, so it starts at 10 breaths a minute.'], 'a strap that misses a few seconds changes nothing');
});

test('never under 3, however slow they go', () => {
  const [, all] = slower([0.08, 2.8]); agree(all); assert.ok(Math.min(...paces(all)) >= 3); near(all.at(-1).pace, 3, 0.25);
});

test('they come back up: so does the vest, and it leads on from there as soon as they are with it', () => {
  const [h, all] = slower([0.06, 4]); assert.equal(all.at(-1).state, 'following');
  const up = h.go(150, { own: [0.06, 5] }); near(up.at(-1).pace, 5, 0.5); assert.equal(up.at(-1).state, 'following');
  const back = h.go(90, { own: [0.06, 6.4] }); near(back.at(-1).pace, 6, 0.01); assert.ok([...up, ...back].every((p, i, a) => !i || !p.line.startsWith(SLOWER) || p.pace >= a[i - 1].pace - 0.6), 'down again on the way up');
  back.push(...h.go(200, { own: [0, 0], goes: 0.05 })); agree([...all, ...up, ...back]); steps([...all, ...up, ...back]);
  assert.equal(back.at(-1).pace, 6); assert.equal(back.at(-1).line, `${GOES}It stays at 6 breaths a minute.`); assert.ok(Math.max(...paces(back)) <= 6);
});

test('on its way back up it stops where they are, and does not run past them first', () => {
  const [h, all] = slower([0.06, 3.6]), mid = h.go(45, { own: [0, 0] }), rest = h.go(150, { own: [0.06, 5] }); agree([...all, ...mid, ...rest]); steps([...all, ...mid, ...rest]);
  const there = rest.findIndex((p) => p.state === 'following' && !p.reason.includes('back up')); assert.ok(there >= 0); assert.ok(rest.slice(there).every((p) => p.state === 'following' && p.pace < 6), 'up to 6 and down again'); near(rest.at(-1).pace, 5, 0.5);
});

test('nothing clear any more: it goes back to where it was, says why, and says nothing of the wave while it goes up, nor for a minute and a half after', () => {
  for (const own of [[0, 0], [0.04, 13]]) {
    const [h, all] = slower([0.06, 4]), rest = h.go(200, { own }), i = rest.findIndex((p) => p.reason.includes('back up')); agree([...all, ...rest]);
    assert.ok(i >= 10 && i <= 60, `${own}: back after ${i} s`); assert.equal(rest[i].line, 'Your heart\u2019s wave is not clear now, so it goes back to 6 breaths a minute.');
    const at6 = rest.findIndex((p, k) => k > i && p.pace === 6); assert.ok(at6 > 0 && at6 - i < 45, `${at6 - i} s on the way up`); assert.ok(rest.slice(at6).every((p) => p.pace === 6 && p.state !== 'following'));
  }
});

test('a slow wave that is small, or beside another one: it does not follow, and never goes under 6', () => {
  for (const own of [[0.012, 4], [0.02, 4.5]]) { const [, all] = slower(own); agree(all); assert.ok(all.every((p) => p.pace === 6 && p.state !== 'following'), `${own}`); }
  const [, both] = slower([0.04, 4], 240, { goes: 0.05 }); agree(both); assert.ok(both.every((p) => p.pace === 6), 'with the vest and slower at once');
});

test('after the way back nobody is told that they go with the vest before it has led again for a minute and a half, and it goes all the way back', () => {
  const h = hand('flow', { breathRate: 10 }); h.go(70); h.go(60, { phase: 'active', own: [0.04, 14] }); const all = h.go(160, { own: [0.06, 5] }), rest = h.go(240, { own: [0.04, 14] }); agree([...all, ...rest]);
  const home = +rest.find((p) => p.reason.includes('back up')).line.match(/back to ([\d.]+)/)[1], i = rest.findIndex((p) => p.reason.includes('back up')), end = rest.findIndex((p, k) => k > i && p.state !== 'following');
  assert.ok(home > 7, `${home}`); assert.ok(all.some((p) => p.seen.withVest), 'they did go together'); assert.ok(rest.slice(i).every((p) => p.seen.withVest !== true && !p.line.startsWith(GOES)), 'said of someone who breathes 14'); assert.ok(rest[end].pace > home / 1.03, `it goes back to ${home}, and stopped at ${rest[end].pace}`);
});

test('it begins only when the wave was clear and slower in four of the last ten seconds, not on one reading', () => {
  let starts = 0; for (const own of [[0.06, 5], [0.05, 4.4], [0.06, 3.6], [0.035, 4.8]]) for (const goes of [0, 0.012]) {
    const [, all] = slower([own[0], own[1]], 240, { goes }); all.forEach((p, i) => { if (p.state !== 'following' || i < 10 || all[i - 1].state === 'following') return; starts++;
      const w = all.slice(i - 9, i + 1).map((x) => x.seen.ownWave).filter((x) => x?.clear && x.pace <= 0.86 * all[i - 1].pace); assert.ok(w.length >= 4, `${w.length} clear seconds`); }); }
  assert.ok(starts >= 4, `${starts} starts`);
});

test('no breath is more than about 1.3 times as long as the one before, nor more than 1.4 times as short, also when the voice has already begun the next', () => {
  let n = 0, most = 1, least = 1; for (const late of [false, true]) for (const wait of [0, 3, 5, 8]) {
    const h = hand('flow', { breathRate: 8, late }); h.go(70); h.go(280 + wait, { phase: 'active', goes: 0.05 }); h.go(150, { goes: 0, own: [0.07, 3.6] }); if (wait % 2) { h.loop.easeOff(h.t); h.go(100); } else h.go(120, { own: [0, 0] });
    h.breaths.forEach((x, i, a) => { if (i) { n++; most = Math.max(most, a[i - 1] / x); least = Math.max(least, x / a[i - 1]); } }); assert.ok(Math.min(...h.breaths) < 4.2, 'it did follow'); }
  assert.ok(n > 300 && most <= 1.34 && most > 1.25, `longer by ${most}`); assert.ok(least <= 1.4 + 1e-9 && least > 1.25, `shorter by ${least}`);
});

test('\u201cslower than the vest\u201d is said only until the vest is there, and it does not blink', () => {
  for (const own of [[0.06, 5], [0.07, 4], [0.07, 3.4]]) for (const late of [false, true]) { const [h, all] = slower(own, 200, { late }), i = all.findIndex((p) => p.state === 'following'); let sec = 0;
    all.slice(i).forEach((p) => { if (p.line.startsWith(SLOWER)) sec++; }); const last = all.findLastIndex((p) => p.line.startsWith(SLOWER)); assert.ok(sec >= 5 && sec <= 60, `${own}: ${sec} s`); assert.equal(last - i + 1, sec, 'in one piece');
    const from = all.findIndex((p, k) => k > i && p.pace <= 1.05 * own[1]); assert.ok(last <= from + 22, `${own}: still said ${last - from} s after the vest got there`); void h; }
});

test('only a little slower than the vest is no reason to follow', () => {
  const [, all] = slower([0.06, 5.6]); agree(all); assert.ok(all.every((p) => p.pace === 6));
});

test('the first half minute stays as it is, and says that the wave is slower', () => {
  const h = hand('flow', { breathRate: 9, own: [0.08, 4] }); h.go(70); const all = h.go(60, { phase: 'active' }); agree(all);
  assert.ok(all.slice(0, 29).every((p) => p.pace === 9 && p.reason === 'start')); assert.ok(all.slice(0, 29).some((p) => p.line.startsWith(SLOWER)), all[20].line); assert.equal(all.at(-1).state, 'following'); assert.ok(all.at(-1).pace < 9);
});

test('Ease off while it follows: an easier pace that stays, and it follows no more', () => {
  const [h, all] = slower([0.06, 4]); assert.ok(all.at(-1).pace < 4.5); h.loop.easeOff(h.t); const p = h.go(200); agree(p);
  assert.ok(p.every((x) => x.state === 'eased')); assert.ok(p[0].pace > 5 && p[0].pace < 6, `${p[0].pace}`); assert.ok(p.slice(25).every((x) => x.pace === p[25].pace)); assert.ok(p[25].pace >= 6 && p[25].pace <= 6.5, `${p[25].pace}`); for (const s of steps(p)) assert.ok(s <= 1.4 + 1e-9); assert.equal(p.at(-1).line, `${SLOWER}An easier pace, and it stays there.`);
  h.loop.easeOff(h.t); assert.ok(h.go(60).every((x) => x.voice === 'tone' && x.pace === null && !x.line.includes('wave')));
});

test('the strap is lost while it follows: it stays a moment, then goes back up, and says why', () => {
  const [h, all] = slower([0.06, 4]), gone = h.go(120, { strap: 'off' }); agree([...all, ...gone]); const i = gone.findIndex((p) => p.reason.includes('back up'));
  assert.ok(i >= 8 && i <= 20, `${i}`); assert.ok(gone.slice(0, i).every((p) => p.pace === all.at(-1).pace), 'the pace moved before'); assert.ok(gone.slice(5, i).every((p) => p.line === 'The strap is not reading, so it stays at this pace for a moment.'), gone[6].line);
  assert.equal(gone[i].line, 'The strap is not reading, so it goes back to 6 breaths a minute.'); assert.equal(gone.at(-1).pace, 6); assert.match(gone.at(-1).line, /^The strap is not reading, so it stays at this pace/);
});

test('a phone call while it follows: it goes on at the pace from before, and looks again', () => {
  const [h] = slower([0.06, 4]); assert.ok(h.go(60, { held: true }).every((p) => p.voice === 'off' && p.state === 'waiting' && p.seen.withVest === null));
  const on = h.go(100, { held: false }); agree(on); assert.equal(on[0].pace, 6); assert.equal(on.at(-1).state, 'following');
});

test('another mode, or the closing, while it follows: nothing of it is left', () => {
  const [h] = slower([0.06, 4]); h.loop.setMode('tone', h.t); assert.ok(h.go(20).every((p) => p.voice === 'tone' && !p.line.includes('follows you')));
  h.loop.setMode('flow', h.t); const p = h.one(); assert.equal(p.reason, 'start'); assert.ok(p.pace >= 8);
  const [k] = slower([0.06, 4]); assert.ok(k.go(20, { phase: 'closing' }).every((x) => x.voice === 'off' && x.state === 'silent' && !x.line.includes('follows you')));
});

test('drifting off while it follows: softer, and the line says so', () => {
  const [h] = slower([0.06, 4], 240, { headband: 'good', thetaAbove: 0 }), p = h.go(300, { thetaAbove: 9 }).at(-1); assert.equal(p.state, 'following'); assert.equal(p.line.replace(SLOWER, '').replace(GOES, ''), 'You may be drifting off. The vest is softer.'); assert.ok(p.level < 0.9);
});

test('too few beats to compare: never says that it does not show, holds and says it cannot tell', () => {
  const h = hand('flow'); h.go(70);
  const all = h.go(1000, { phase: 'active', goes: 0.04, beats: { rr: [], t: [] } }); agree(all);
  assert.ok(all.every((p) => p.seen.withVest === null && !/with the vest/.test(p.reason)));
  assert.equal(all.at(-1).reason, 'cannot tell'); assert.ok(all.at(-1).pace >= 6); assert.match(all.at(-1).line, /^Your heart\u2019s wave is not clear enough to compare with the vest\. That is fine\. It stays/);
});

test('after a pause of the sound it compares afresh, and a strap that is gone for a moment is no new beginning', () => {
  const h = hand('flow', { breathRate: 12 }); h.go(70); h.go(200, { phase: 'active', goes: 0.04 });
  assert.ok(h.go(15, { strap: 'off' }).slice(VEST_LOOP.lostSaySec).every((p) => p.seen.withVest === null)); assert.equal(h.go(2, { strap: 'good' }).at(-1).seen.withVest, true);
  h.go(20, { held: true }); const b = h.go(120, { held: false }); agree(b);
  assert.ok(b.slice(0, 89).every((p) => p.seen.withVest === null)); assert.equal(b.at(-1).seen.withVest, true);
});

test('strap not reading for 5 seconds: holds and says so, softer after a minute, and goes on when it is back', () => {
  const h = hand('flow', { breathRate: 12 }); h.go(70); h.go(100, { phase: 'active', breathRate: (p) => p?.pace ?? 12 });
  assert.ok(h.go(VEST_LOOP.lostSaySec, { strap: 'off', breathRate: null }).every((p) => !p.line.includes('not reading'))); const a = h.go(45);
  assert.equal(new Set(paces(a)).size, 1); assert.ok(a.every((p) => p.line.includes('strap is not reading') && p.level === 1 && p.state === 'holding'));
  const b = h.go(60); assert.equal(b.at(-1).pace, a[0].pace); near(b.at(-1).level, 0.7, 1e-9);
  const c = h.go(120, { strap: 'good' }); assert.ok(c.at(-1).pace < a[0].pace); assert.equal(c.at(-1).level, 1);
});

test('a strap that is not clear for a second or two, again and again: the line does not blink, and the pace goes on', () => {
  const h = hand('flow', { breathRate: 13 }); h.go(70); h.go(100, { phase: 'active', goes: 0.04 });
  const all = Array.from({ length: 600 }, (_, i) => h.one({ strap: i % 12 < 2 ? 'unclear' : 'good' })); agree(all);
  assert.ok(all.every((p) => p.line.startsWith(GOES) && p.state === 'leading'), all.find((p) => !p.line.startsWith(GOES))?.line); assert.equal(all.at(-1).pace, 6);
});

test('Ease off: 2 a minute easier and it stays there, pressed again no pace at all, only a softer hum', () => {
  const h = hand('flow', { breathRate: 12 }); h.go(70); const before = h.go(200, { phase: 'active', breathRate: (p) => p?.pace ?? 12 }).at(-1).pace;
  h.loop.easeOff(h.t);
  const a = h.go(300); near(a[0].pace, before + 2, 1e-9); assert.equal(new Set(paces(a)).size, 1); assert.ok(a.every((p) => p.state === 'eased'));
  h.loop.easeOff(h.t);
  const b = h.go(300); assert.ok(b.every((p) => p.voice === 'tone' && p.pace === null)); near(b.at(-1).level, 0.6, 1e-9);
  assert.match(b[0].line, /For a pace again, choose Off and then Flow\./); h.loop.setMode('off', h.t); h.one(); h.loop.setMode('flow', h.t); assert.equal(h.one().pace, 12, 'and so it is');
});

console.log('\nHug:');

test('beats well under the quiet heart rate, 65 at most; slow hearts get no Hug, fast ones wait', () => {
  for (const [rate, beat] of [[59, 59 * SHARE], [70, 70 * SHARE], [90, 65], [99, 65]]) {
    const h = hand('hug', { rate }); h.go(70);
    const p = h.one({ phase: 'active' });
    assert.equal(p.voice, 'hug', p.line); near(p.pace, beat, 0.5); near(p.seen.firstQuietRate, rate, 0.5);
  }
  const slow = hand('hug', { rate: 45 }); slow.go(70);
  for (const p of slow.go(600, { phase: 'active' })) { assert.equal(p.voice, 'tone'); assert.ok(p.line.includes('no Hug')); }
  const fast = hand('hug', { rate: 110 }); fast.go(70);
  for (const p of fast.go(200, { phase: 'active' })) { assert.equal(p.voice, 'off'); assert.equal(p.state, 'waiting'); assert.ok(p.line.includes('more than 100')); }
  const p = fast.go(90, { rate: 92 }).at(-1); assert.equal(p.voice, 'hug'); assert.ok(p.pace <= 65);
});

test('goes quiet for a minute after about five, and follows down by at most 3 a minute for each minute', () => {
  const h = hand('hug', { rate: 75 }); h.go(70); let prev = null, prevAt = 0, silences = 0, was = 'off';
  for (let i = 0; i < 25 * 60; i++) {
    const p = h.one({ phase: 'active', rate: 75 - Math.min(9, i / 90) });
    if (p.voice === 'hug') { if (prev !== null) { assert.ok(p.pace <= prev + 1e-9, 'it sped up'); assert.ok(prev - p.pace <= 3 * (h.t - prevAt) / 60 + 1e-6, `down by ${prev - p.pace} in ${h.t - prevAt} s`); } prev = p.pace; prevAt = h.t; }
    if (was === 'hug' && p.voice === 'off') { silences++; assert.equal(p.reason, 'quiet minute'); }
    was = p.voice;
  }
  assert.ok(silences >= 3 && silences <= 6, `${silences} silences`); near(prev, SHARE * 66, 0.9);
});

test('the rate is never read while the vest beats, and the first 4 s of a silence do not count', () => {
  const h = hand('hug', { rate: 75 }); h.go(70); const first = h.one({ phase: 'active' }).seen.quietRate;
  const beating = h.go(290, { rate: 73 }); assert.ok(beating.every((p) => p.voice === 'hug' && p.seen.quietRate === first));
  const silence = h.go(100).filter((p) => p.voice === 'off'); assert.ok(silence.length >= 60 && silence.length <= 68, `${silence.length} s of silence`);
});

test('a heart that rises: the beat stays as it is', () => {
  const h = hand('hug', { rate: 70 }); h.go(70); const first = h.one({ phase: 'active' }).pace;
  const all = h.go(900, { rate: 88 }); assert.ok(all.every((p) => p.pace === null || p.pace === first)); assert.ok(all.some((p) => p.reason === 'heart faster'));
});

test('never under 70% of the first rate and never under 40; a heart that falls a lot ends in the hum', () => {
  const h = hand('hug', { rate: 85 }); h.go(70); let rate = 85;
  h.one({ phase: 'active' });
  for (let i = 0; i < 1500; i++) { rate = Math.max(58, rate - 0.03); const p = h.one({ rate }); if (p.voice === 'hug') { assert.ok(p.pace >= 0.7 * 85 - 0.3, `beat ${p.pace}`); assert.ok(p.pace / rate < 0.9, `beat ${p.pace}, heart ${rate}`); } }
  const p = h.one(); assert.equal(p.voice, 'tone'); assert.equal(p.reason, 'too near the heart');
});

test('no strap at all: waits in silence and says why', () => {
  const h = hand('hug', { strap: 'off' }); h.go(70);
  for (const p of h.go(300, { phase: 'active' })) { assert.equal(p.voice, 'off'); assert.ok(p.line.includes('strap does not give it')); }
  const p = h.go(64, { strap: 'good' }).at(-1); assert.equal(p.voice, 'hug'); near(p.pace, 70 * SHARE, 0.6);
});

test('a strap that counts most beats twice: no Hug from a rate that is nobody\u2019s, and it says why', () => {
  for (const twice of [Infinity, 10, 4]) {
    const h = hand('hug', { rate: 56, twice }); h.go(70);
    const all = h.go(600, { phase: 'active' }); assert.ok(all.every((p) => p.voice === 'off' && p.seen.quietRate === null), `1 in ${twice} counted once`);
    assert.ok(all.slice(70).every((p) => p.reason === 'heart rate not clear'), all.at(-1).line);
    const p = h.go(70, { twice: 0 }).at(-1); assert.equal(p.voice, 'hug'); near(p.pace, 56 * SHARE, 0.5);
  }
});

test('the headband\u2019s pulse is well under the strap\u2019s: no Hug, and one that beats goes quiet until they agree', () => {
  const h = hand('hug', { rate: 90, headband: 'good', headPulse: { bpm: 54, clear: true } }); h.go(70);
  for (const p of h.go(200, { phase: 'active' })) { assert.equal(p.voice, 'off'); assert.equal(p.reason, 'two different pulses'); }
  const a = h.go(80, { headPulse: { bpm: 88, clear: true } }); assert.equal(a.at(-1).voice, 'hug'); // 65 a minute
  const b = h.go(200, { headPulse: { bpm: 60, clear: true } }); assert.ok(b.findIndex((p) => p.voice === 'off') <= 10); assert.ok(b.slice(10).every((p) => p.voice === 'off')); assert.equal(b.at(-1).reason, 'two different pulses'); assert.match(b.at(-1).line, /or take the headband off\.$/);
  assert.ok(b.every((p) => p.pace === null || p.pace <= 65));
  assert.equal(h.go(80, { headPulse: { bpm: 60, clear: false } }).at(-1).voice, 'hug', 'an unclear pulse counts for nothing');
});

test('a headband that hears the vest: one silence that says why, then its pulse counts no more while the vest beats', () => {
  const h = hand('hug', { headband: 'good' }); h.go(70);
  const all = h.go(1200, { phase: 'active', headPulse: (p) => ({ bpm: p?.voice === 'hug' ? 40 : 70, clear: true }) }), why = all.filter((p, i) => p.voice === 'off' && all[i - 1].voice === 'hug').map((p) => p.reason);
  assert.equal(why.filter((x) => x === 'headband pulse slower').length, 1, why.join()); assert.ok(all.find((p) => p.reason === 'headband pulse slower').line.startsWith('The headband hears a slower pulse than the vest'));
  assert.ok(all.filter((p) => p.voice === 'hug').length > 900, 'most of the time it beats'); assert.ok(all.every((p) => p.reason !== 'two different pulses'));
});

test('a strap that comes and goes in a silence: what is missing stays there until it has read for ten seconds', () => {
  const h = hand('hug'); h.go(70); h.go(301, { phase: 'active' }); h.go(8, { strap: 'off' }); let changes = 0, was = h.one().line;
  for (let i = 0; i < 60; i++) { const p = h.one({ strap: i % 9 < 5 ? 'good' : 'off' }); if (p.line !== was) changes++; was = p.line; }
  assert.equal(changes, 0); assert.match(was, /strap does not give it now/); h.go(9, { strap: 'good' }); assert.ok(!/strap/.test(h.go(2).at(-1).line));
});

test('strap lost in Hug\u2019s silence: says so, and does not go on listening to nothing', () => {
  const h = hand('hug'); h.go(70); const a = h.go(310, { phase: 'active' }); assert.equal(a.at(-1).reason, 'quiet minute');
  const b = h.go(40, { strap: 'off' }); assert.ok(b.slice(6).every((p) => p.reason === 'strap not reading' && !/Listening/.test(p.line)));
});

test('strap lost while it beats: the beat stays, and after half a minute the vest is silent until it is back', () => {
  const h = hand('hug'); h.go(70); const first = h.go(60, { phase: 'active' }).at(-1).pace;
  const a = h.go(29, { strap: 'off' }); assert.ok(a.every((p) => p.voice === 'hug' && p.pace === first)); assert.ok(a.slice(5).every((p) => p.line.includes('not reading'))); // a blink of the strap is not worth a word
  const b = h.go(200); assert.ok(b.slice(5).every((p) => p.voice === 'off' && p.reason === 'strap not reading'));
  const c = h.go(70, { strap: 'good' }); assert.ok(c.at(-1).voice === 'hug' && c.at(-1).pace <= first);
});

test('Ease off: softer, the beat stays', () => {
  const h = hand('hug'); h.go(70); const first = h.go(60, { phase: 'active' }).at(-1).pace; h.loop.easeOff(h.t);
  const p = h.one(); assert.equal(p.pace, first); near(p.level, 0.6, 1e-9); h.loop.easeOff(h.t); near(h.one().level, 0.36, 1e-9);
});

test('mode changed in the middle: Hug first listens for a minute, and comes back no faster than it was', () => {
  const h = hand('flow', { breathRate: 12, rate: 75 }); h.go(70); h.go(300, { phase: 'active', breathRate: (p) => p?.pace ?? 12 });
  h.loop.setMode('hug', h.t);
  const a = h.go(90), wait = a.findIndex((p) => p.voice === 'hug'); assert.ok(wait >= 50 && wait <= 66, `beat after ${wait} s`); near(a.at(-1).pace, 75 * SHARE, 0.6);
  h.loop.setMode('flow', h.t); const f = h.go(60); assert.equal(f[0].voice, 'flow'); assert.equal(f[0].pace, 12);
  h.loop.setMode('hug', h.t); const b = h.go(120, { rate: 85 }); assert.ok(b.every((p) => p.pace === null || p.pace <= a.at(-1).pace)); assert.equal(b.at(-1).voice, 'hug');
  h.loop.setMode('off', h.t); assert.equal(h.one().voice, 'off');
});

console.log('\nThe headband only softens:');

test('missing, noisy or not touching: nothing changes', () => {
  for (const headband of ['off', 'noisy', 'not touching']) for (const mode of ['flow', 'hug']) {
    const h = hand(mode, { breathRate: 12, headband }); h.go(70);
    const all = h.go(280, { phase: 'active', thetaAbove: (p, i) => (i < 190 ? 0 : 9) });
    assert.ok(all.every((p) => p.level === 1 && !p.seen.drifting), `${mode}, ${headband}`);
  }
});

test('drifting off: a minute of it makes the vest softer, slowly, and it comes back slowly', () => {
  const h = hand('flow', { breathRate: 12, headband: 'good', thetaAbove: 1 }); h.go(70);
  h.go(200, { phase: 'active', breathRate: (p) => p?.pace ?? 12 });
  const a = h.go(55, { thetaAbove: 4 }); assert.ok(a.every((p) => p.level === 1 && !p.seen.drifting), 'too soon');
  const b = h.go(40); assert.ok(b.at(-1).seen.drifting); near(b.at(-1).level, 0.7, 1e-9); assert.ok(b.at(-1).line.includes('drifting off'));
  assert.ok(b.slice(1).every((p, i) => Math.abs(p.level - b[i].level) <= 0.021), 'a jump in the level');
  const c = h.go(200, { thetaAbove: 1 }); assert.equal(c.at(-1).level, 1); assert.ok(!c.at(-1).seen.drifting);
});

test('a little above the first minutes, or only now and then, is no drifting', () => {
  const h = hand('flow', { breathRate: 12, headband: 'good', thetaAbove: 1 }); h.go(70); h.go(200, { phase: 'active' });
  assert.ok(h.go(200, { thetaAbove: 3.2 }).every((p) => p.level === 1));
  assert.ok(h.go(200, { thetaAbove: (p, i) => (i % 40 < 20 ? 5 : 1) }).every((p) => p.level === 1));
});

test('another pulse from the headband: the beat holds and says so, but that alone is no alarm', () => {
  const h = hand('hug', { headband: 'good', headPulse: { bpm: 70, clear: true } }); h.go(70); h.go(70, { phase: 'active' });
  const a = h.go(60, { headPulse: { bpm: 56, clear: true } }); assert.equal(a[20].reason, 'beating'); assert.equal(a.at(-1).reason, 'two different pulses'); assert.ok(a.every((p) => p.voice === 'hug' && p.heartTrusted));
  assert.equal(h.go(40, { headPulse: { bpm: 56, clear: false } }).at(-1).reason, 'beating', 'an unclear pulse counts for nothing');
  assert.equal(h.go(40, { headPulse: { bpm: 64, clear: true } }).at(-1).reason, 'beating', '6 apart is not apart');
});

// --- Whole sessions ---

/** The vest as the voice plays it: a new pace from the next breath or beat, 3 s of fade when it stops. */
function player() {
  let was = 'off', phase = 0, next = 0, pace = 0, fade = 0;
  return (t, { voice, pace: want, level }) => {
    if (voice === 'flow') {
      if (was !== 'flow') { phase = 0; pace = want; }
      const v = { mode: 'flow', level, pace, phase }; was = 'flow';
      phase += pace / 60; if (phase >= 1) pace = want; phase %= 1;
      return v;
    }
    if (voice === 'hug' || (was === 'hug' && fade < 3)) {
      if (voice !== 'hug') fade++; else { if (was !== 'hug') next = t + 0.1; pace = want; fade = 0; }
      const thumps = []; for (; next < t + 1; next += 60 / pace) thumps.push(next);
      was = 'hug';
      return { mode: 'hug', level: level * (1 - fade / 3), bpm: pace, thumps };
    }
    was = voice; return { mode: voice, level };
  };
}

/** A quiet start of 90 s, then `secs` with the vest. The strap's packets are read as the Lab reads them. */
function session(mode, who, secs, { shortSession = false } = {}) {
  const person = makePerson(who), loop = new VestLoop(), clock = new BeatClock(), play = player(), rows = [];
  let rr = [], times = [], last = -Infinity, plan = { voice: 'off', level: 1 };
  loop.setMode(mode, 0);
  for (let s = 0; s < 90 + secs; s++) {
    const vest = play(person.t, plan), { packets, truth } = person.second(vest), t = person.t, beats = { rr: [], t: [] };
    for (const p of packets) if (p.rr.length) { beats.rr.push(...p.rr); beats.t.push(...clock.add(p.rr, p.at)); last = t; }
    rr = [...rr, ...beats.rr].slice(-150); times = [...times, ...beats.t].slice(-150);
    const from = times.findIndex((x) => x > t - 64), on = t - last <= 7, read = on && from >= 0 ? readBeats(rr.slice(from), times.slice(from)) : null;
    plan = loop.step({
      t, phase: s < 90 ? 'baseline' : 'active', shortSession, strap: !on ? 'off' : read ? 'good' : 'unclear', headband: 'off', thetaAbove: null, headPulse: null,
      vestPhase: vest.mode === 'flow' ? (vest.phase + vest.pace / 60) % 1 : null,
      beats, breathRate: mode === 'flow' ? breathingFromBeats(read)?.breathRate ?? null : null, hr: computeHeartFeatures(read)?.meanHR ?? null, thumps: vest.thumps ?? [],
    });
    lines.add(plan.line); rows.push({ t, plan, truth });
  }
  return rows;
}

/** How near Hug came to the true heart (half a minute of true beats): the longest stretch over 0.9, and whether it ever sped up. */
function nearness(rows) {
  const beats = rows.flatMap((r) => r.truth.beats), first = rows.find((r) => r.plan.seen.firstQuietRate)?.plan.seen.firstQuietRate;
  let run = 0, longest = 0, worst = 0, hug = 0, lowest = Infinity, up = false, prev = Infinity, a = 0, b = 0;
  for (const { t, plan } of rows) {
    while (beats[a] < t - 15) a++; while (beats[b] <= t + 15) b++;
    if (plan.voice !== 'hug') { run = 0; continue; }
    const q = plan.pace / (60 * (b - 1 - a) / (beats[b - 1] - beats[a]));
    hug++; run = q > 0.9 ? run + 1 : 0; longest = Math.max(longest, run); worst = Math.max(worst, q);
    lowest = Math.min(lowest, plan.pace); up ||= plan.pace > prev + 1e-9; prev = plan.pace;
  }
  return { hug, longest, worst, up, lowest, floor: Math.min(65, Math.max(40, 0.7 * first)) };
}
const only = process.argv[2]; // 'flow' or 'hug': only those sessions, to run them side by side

if (only !== 'hug') {
  console.log('\nFlow, whole sessions with made-up people:');
  const share = (rows, f) => rows.filter(f).length / rows.length;
  const people = (follows, n, more = {}) => Array.from({ length: n }, (_, i) => session('flow', { seed: 11 + i, follows, ...more }, 900));

  /** Of the seconds from the first answer on: how many say that it goes with the vest. */
  const says = (rows) => share(rows.filter((r) => r.plan.seen.withVest !== null), (r) => r.plan.seen.withVest);

  test('people who always follow are told so, nearly all the time, and get to 6', () => {
    for (const rows of people(1, 4)) {
      assert.ok(says(rows) > 0.95, `${says(rows)}`); assert.equal(rows.at(-1).plan.pace, 6);
      assert.ok(rows.every((r) => r.plan.pace === null || r.plan.pace >= 6));
    }
  });
  test('a small wave is seen too: half the swing nearly always, a quarter of it most of the time', () => {
    const mean = (swing) => { const all = people(1, 6, { swing }).map(says); return all.reduce((a, b) => a + b) / all.length; };
    assert.ok(mean(60) > 0.85, `${mean(60)}`); assert.ok(mean(30) > 0.5, `${mean(30)}`);
  });
  test('people who follow for 75 seconds now and then: each time is noticed, mostly while it lasts, and it is taken back', () => {
    const times = [[290, 365], [570, 645], [850, 925]], late = []; let after = 0, n = 0;
    for (const rows of people(0, 6, { stretches: times })) for (const [a, b] of times) {
      const first = rows.find((r) => r.t > a && r.t < b + 45 && r.plan.seen.withVest === true); late.push(first ? first.t - a : Infinity);
      for (const r of rows) if (r.t > b + 85 && r.t < b + 190) { n++; after += r.plan.seen.withVest === true; }
    }
    late.sort((a, b) => a - b); assert.ok(late.at(-2) < 100 && late[9] < 60, `noticed after ${late}`); assert.ok(after / n < 0.15, `${after / n} of the time long after it`);
  });
  test('people who follow half the time: "with the vest" is said mostly when they were', () => {
    let right = 0, said = 0;
    for (const rows of people(0.5, 6)) rows.forEach((r, i) => { if (r.plan.seen.withVest !== true) return; said++; right += share(rows.slice(i - 90, i), (x) => x.truth.going) > 0.25; });
    assert.ok(said > 500 && right / said > 0.9, `${right} of ${said} s`);
  });
  test('people who never follow are hardly ever told that they do, and the vest stops asking for slower', () => {
    const all = people(0, 8), wrong = all.map(says); // these have a slow wave of their own at 6 a minute, the hard case
    assert.ok(wrong.reduce((a, b) => a + b) / 8 < 0.1, `${wrong}`);
    for (const rows of all.filter((_, i) => wrong[i] === 0)) { assert.equal(rows.at(-1).plan.state, 'holding'); assert.equal(new Set(rows.slice(-300).map((r) => r.plan.pace)).size, 1, 'the pace still changes at the end'); }
  });
}

if (only !== 'flow') {
  console.log('\nHug, whole sessions with made-up people:');
  const STRAPS = {
    'a clean strap': {}, 'counts all thumps': { countsThumps: 1 }, 'counts 1 in 4': { countsThumps: 0.25 }, 'counts 1 in 10': { countsThumps: 0.1 },
    'counts half, hides half the beats': { countsThumps: 0.5, hidesBeats: 0.5 }, 'hears only thumps': { countsThumps: 1, hidesBeats: 1 },
    'gone for 3 minutes, then for 20 s': { gone: [[300, 480], [700, 720]] }, 'loose for 1 and for 5 minutes': { loose: [[200, 260], [500, 800]] },
  };
  const HEARTS = { '68 a minute': {}, '59 a minute': { rate: 59 }, '90 a minute': { rate: 90, settles: -10 }, '110 a minute': { rate: 110, settles: -14 }, 'a rising heart': { settles: 14 }, 'a falling heart': { settles: -10 } };
  let seed = 20;
  const check = (heart, strap) => {
    const rows = session('hug', { seed: ++seed, ...HEARTS[heart], strap: STRAPS[strap] }, 900), n = nearness(rows), who = `${heart}, ${strap}:`;
    assert.ok(n.hug > 150, `${who} only ${n.hug} s of Hug`);
    assert.ok(n.longest <= 5, `${who} over 0.9 of the heart for ${n.longest} s, ${n.worst.toFixed(2)} at worst`);
    assert.ok(!n.up, `${who} it sped up`);
    assert.ok(n.lowest >= n.floor - 1e-6, `${who} ${n.lowest} is under ${n.floor}`);
    return rows;
  };
  const quiet = (rows) => rows.filter((r, i) => r.plan.reason === 'the strap may count the vest' && r.plan.voice === 'off' && rows[i - 1].plan.voice === 'hug');

  test('a clean strap: never near the heart, never faster, no alarm', () => {
    for (const heart of Object.keys(HEARTS)) { const rows = check(heart, 'a clean strap'); assert.ok(rows.every((r) => r.plan.heartTrusted && !r.plan.seen.strapHearsVest), `${heart}: an alarm`); }
  });
  test('a strap that counts thumps: silent at the first alarm, a fixed beat and no trust in HEART after the second', () => {
    for (const [heart, strap] of [['68 a minute', 'counts all thumps'], ['a falling heart', 'counts all thumps'], ['59 a minute', 'counts 1 in 4'], ['a rising heart', 'counts half, hides half the beats'], ['68 a minute', 'hears only thumps']]) {
      const rows = check(heart, strap), first = rows.find((r) => r.plan.voice === 'hug').t, second = rows.findIndex((r) => r.plan.seen.strapHearsVest);
      const alarms = quiet(rows); assert.ok(alarms.length === 1, `${heart}, ${strap}: ${alarms.length} silences for it`);
      if (strap !== 'hears only thumps') assert.ok(alarms[0].t - first < 160, `${heart}, ${strap}: heard after ${alarms[0].t - first} s`);
      assert.ok(second > 0, `${heart}, ${strap}: no second alarm`);
      let run = 0; for (const { plan } of rows.slice(second)) { run = plan.voice === 'hug' ? run + 1 : 0; assert.ok(run <= 92, `${heart}, ${strap}: ${run} s without listening`); }
      rows.forEach(({ plan }, i) => { if (i >= second) assert.ok(plan.voice === 'hug' ? !plan.heartTrusted : plan.heartTrusted || rows[i - 5].plan.voice === 'hug', `${heart}, ${strap}: trust at ${rows[i].t} s`); });
    }
  });
  test('a strap that counts 1 thump in 10, or is gone or loose for minutes: still never near the heart', () => {
    for (const [heart, strap] of [['68 a minute', 'counts 1 in 10'], ['59 a minute', 'gone for 3 minutes, then for 20 s'], ['a falling heart', 'gone for 3 minutes, then for 20 s'], ['68 a minute', 'loose for 1 and for 5 minutes'], ['90 a minute', 'loose for 1 and for 5 minutes']]) check(heart, strap);
  });
  test('a resting heart of 45 gets the hum', () => {
    assert.ok(session('hug', { seed: 5, rate: 45, settles: -2 }, 300).slice(90).every((r) => r.plan.voice === 'tone'));
  });
}

test('words: plain sentences, nothing promised', () => {
  for (const line of lines) {
    assert.ok(line === '' || /[.]$/.test(line), line);
    assert.doesNotMatch(line, /not going|wrong|should|must|try harder|calm|heal|sync|entrain|resonan|you are breathing|best pace|safe|coheren|bpm|slows your/i);
  }
  assert.ok(lines.size > 20);
});

console.log(failures ? `\n${failures} failed\n` : '\nAll passed\n');
process.exit(failures ? 1 : 0);
