// How a whole session goes, for five made-up people and a dozen odd cases, on a made-up clock.
// Each one runs 32 minutes through the real modules in its own process.
//
//   A tone or a clear line within 20 seconds of the end of the start, sessions that close in time
//   for the range they began with (HEAD 10 to 15 minutes, HEART 15 to 20, and a long closing hug
//   on top of that; GUT 20 to 30, or from 15 when the signal is gone; none 15 to 30),
//   no tone for a part that is not measured, no tone picked on stale numbers.
//
// Run: node tests/session-flow.test.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { makeLab, heart, rng, gauss, brainMaker } from './lab-sim.mjs';

const calm = () => ({ rr: heart({ bpm: 6, depth: 70 }), eeg: { alpha: 16 } });
const heartLow = () => ({ rr: heart({ bpm: 15, depth: 55 }), eeg: { alpha: 16 } });
const gutLow = () => ({ rr: heart({ base: 680, bpm: 19, depth: 6, jitter: 5, slow: 5 }), eeg: { alpha: 16 } });
const strapGone = (o, from, to) => { const { rr } = o; return { ...o, rr: Object.assign((t, r) => rr(t, r), { gone: (t) => t >= from && t < to }) }; };
// Every sensor hears the same drift, as wide as a brain's waves, and the same hum. Only a little hiss is its own.
const oneForAll = (hiss, hum) => { let at = -1, x, make; return (n, i0, c, r) => { make ??= brainMaker(r); if (at !== i0) { at = i0; x = make(n, i0, { alpha: 9 }); } return x.map((v, i) => v + hum * Math.sin(2 * Math.PI * 60 * (i0 + i) / 256) + hiss * gauss(r)); }; };
const turn = (t, sec) => Math.floor(t / sec) % 2;

const PEOPLE = {
  calm,
  stressed: () => ({ rr: heart({ base: 680, bpm: 19, depth: 6, jitter: 5, slow: 5 }), eeg: { alpha: 2, beta: 7 } }),
  unsteady: () => ({ rr: heart({ bpm: (t) => (turn(t, 22) ? 6 : 17), depth: (t) => (turn(t, 22) ? 70 : 10) }), eeg: (t) => ({ alpha: turn(t, 25) ? 18 : 2 }) }),
  'heart low': heartLow,
  'head low': () => ({ rr: heart({ bpm: 6, depth: 70 }), eeg: { alpha: 2, beta: 4 } }),
  // Odd cases
  'very unsteady': () => ({ rr: heart({ bpm: (t) => (turn(t, 22) ? 6 : 19), depth: (t) => (turn(t, 22) ? 90 : 4) }), eeg: (t) => (turn(t, 25) ? { alpha: 22 } : { alpha: 0, beta: 8 }) }),
  'strap only': () => ({ rr: heartLow().rr, eeg: false }),
  'headband only': () => ({ eeg: { alpha: 3 } }),
  'nothing on': () => ({ eeg: false }),
  'headband on the table': () => ({ eeg: {}, rawEeg: (n, i0, c, r) => Float32Array.from({ length: n }, () => 725 + 12 * gauss(r)) }),
  'headband on the table, hum and drift': () => ({ eeg: {}, rawEeg: oneForAll(3, 20) }),
  'one signal on every sensor': () => ({ eeg: {}, rawEeg: oneForAll(0, 0) }),
  'strap off for a minute': () => strapGone(heartLow(), 300, 360),
  'strap off for good': () => strapGone(heartLow(), 300, 1e9),
  'headband off for good': () => ({ rr: heartLow().rr, eeg: (t) => (t < 300 ? { alpha: 16 } : null) }),
  'calm, headband only': () => ({ eeg: { alpha: 20 } }),
  'calm, then not': () => ({ rr: heart({ bpm: (t) => (t < 400 ? 6 : 15), depth: (t) => (t < 400 ? 70 : 8), slow: 5 }), eeg: (t) => ({ alpha: t < 400 ? 16 : 2 }) }),
  'settles later': () => ({ rr: heart({ bpm: (t) => (t < 250 ? 16 : 6), depth: (t) => (t < 250 ? 8 : 70), slow: 5 }), eeg: (t) => (t < 250 ? { alpha: 2, beta: 5 } : { alpha: 16 }) }),
  'strap comes and goes': () => { const o = heartLow(), { rr } = o; return { ...o, rr: Object.assign((t, r) => rr(t, r), { gone: (t) => t > 95 && t % 60 < 12 }) }; },
  'strap away for long bits': () => { const o = heartLow(), { rr } = o; return { ...o, rr: Object.assign((t, r) => rr(t, r), { gone: (t) => t > 95 && t % 90 < 25 }) }; },
  'strap goes, head was high': () => { const rr = heart({ bpm: 15, depth: 8, slow: 5 }); return { eeg: { alpha: 16 }, rr: Object.assign((t, r) => rr(t, r), { gone: (t) => t > 95 && t % 60 < 25 }) }; },
  'strap in and out from the start': () => { const { rr } = heartLow(); return { eeg: false, rr: Object.assign((t, r) => rr(t, r), { gone: (t) => t % 60 < 12 }) }; },
  'strap away too much from the start': () => { const { rr } = heartLow(); return { eeg: false, rr: Object.assign((t, r) => rr(t, r), { gone: (t) => t % 60 < 25 }) }; },
  'headband off for good, then a short strap gap': () => ({ rr: strapGone(heartLow(), 930, 940).rr, eeg: (t) => (t < 300 ? { alpha: 16 } : null) }),
  'strap silent in the middle of the start': () => ({ eeg: false, rr: strapGone(heartLow(), 40, 85).rr }),
  'strap alone, one long gap': () => ({ eeg: false, rr: strapGone(gutLow(), 1000, 1080).rr }),
  'strap alone, off for good in the start': () => ({ eeg: false, rr: strapGone(heartLow(), 40, 1e9).rr }),
  'strap alone, off for good': () => ({ eeg: false, rr: strapGone(heartLow(), 790, 1e9).rr }),
  'calm, mixed chosen by hand, then not': () => ({ ...PEOPLE['calm, then not'](), on: (t, { pol }) => { if (Math.abs(t - 130) < 0.5) pol.setClassificationOverride('mixed'); } }),
  'beats at random': () => ({ eeg: false, rr: (t, r) => 850 + 45 * gauss(r), seed: 11 }),
  'beats at random, noise on the headband': () => ({ rr: (t, r) => 850 + 45 * gauss(r), eeg: { alpha: 0, back: 9 }, seed: 5 }),
  'holding chosen by hand': () => ({ ...heartLow(), on: (t, { pol }) => { if (Math.abs(t - 130) < 0.5) pol.setClassificationOverride('regulated_active'); } }),
  'arrival changed by hand': () => ({ ...heartLow(), on: (t, { pol }) => { if (Math.abs(t - 130) < 0.5) (pol.setClassificationOverride ? pol.setClassificationOverride('dysregulated') : (pol._classification = 'dysregulated')); } }),
};

if (process.argv[2]) { // one person, in a process of its own
  const lab = await makeLab(), s = lab.run({ secs: 1900, ...PEOPLE[process.argv[2]]() });
  const last = s.coh[s.coh.length - 1];
  process.stdout.write('\n#' + JSON.stringify({
    range: s.pol._lengthRange ?? null, classes: s.classes, tones: s.tones, holds: s.holds, end: s.end, final: s.pol.classification, last,
    held: s.told.filter((l) => /Holding until|Listening again/.test(l)).length / s.told.length,
    said: [...new Set(s.told)], states: s.states, lines: s.events.filter((e) => e.type === 'hold').length, bcs: s.bcs.map((b) => b.bcs).filter((b) => b !== null),
  }) + '\n');
  process.exit(0);
}

const names = Object.keys(PEOPLE), results = {}, queue = [...names];
await Promise.all(Array.from({ length: Math.max(2, Math.min(8, availableParallelism() - 2)) }, async () => {
  for (let name; (name = queue.shift());) {
    results[name] = await new Promise((resolve) => {
      let out = '';
      const p = spawn(process.execPath, [fileURLToPath(import.meta.url), name], { stdio: ['ignore', 'pipe', 'inherit'] });
      p.stdout.on('data', (d) => { out += d; });
      p.on('close', () => { const at = out.lastIndexOf('\n#'); resolve(at < 0 ? null : JSON.parse(out.slice(at + 2))); });
    });
  }
}));

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const played = (r) => r.tones.filter((t) => t.action === 'play');
const startEnd = (r) => r.classes[0]?.[0] ?? null;
const five = ['calm', 'stressed', 'unsteady', 'heart low', 'head low'];

console.log('\nHow each session went:');
for (const n of names) {
  const r = results[n], t = played(r);
  console.log(`  ${n.padEnd(24)} start ends ${startEnd(r)?.toFixed(0) ?? '-'} s, first tone ${t[0]?.t.toFixed(0) ?? '-'} s, ${t.length} tones, ends ${r.end ? r.end.t.toFixed(0) + ' s: ' + r.end.reason : 'not by itself'}`);
}

console.log('\nEvery measured person:');
const measured = names.filter((n) => !['nothing on', 'headband on the table', 'headband on the table, hum and drift', 'one signal on every sensor', 'strap away too much from the start', 'strap silent in the middle of the start', 'strap alone, off for good in the start'].includes(n)); // the start waits for a silent strap
for (const n of measured) {
  const r = results[n];
  test(`${n}: the start lasts at most two minutes and two extensions`, () => assert.ok(startEnd(r) !== null && startEnd(r) <= 182, `${startEnd(r)} s`));
  test(`${n}: a tone or a clear line within 20 s of that`, () => {
    const at = Math.min(played(r)[0]?.t ?? Infinity, r.holds.find((h) => h.t >= startEnd(r) - 1 && h.message)?.t ?? Infinity);
    assert.ok(at - startEnd(r) <= 20, `nothing until ${at.toFixed(0)} s, the start ended at ${startEnd(r)?.toFixed(0)} s`);
  });
  const [from, to] = { HEAD: [10, 18], HEART: [15, 23], GUT: [/signal/i.test(r.end?.reason) ? 15 : 20, 30] }[r.range] ?? [15, 30];
  test(`${n}: closes by itself between ${from} and ${to} minutes (${r.range ?? 'no range'})`, () => assert.ok(r.end && r.end.t >= from * 60 && r.end.t <= to * 60, `end ${r.end ? r.end.t.toFixed(0) : 'never'} s`));
}

console.log('\nThe details:');
test('calm people are told they are steady, and get at most one tone besides the closing one', () => {
  const r = results.calm;
  assert.match(r.holds.map((h) => h.message).join(' '), /already steady/);
  assert.ok(played(r).length <= 2, `${played(r).length} tones`);
});
test('people who need tones get them', () => { for (const n of ['stressed', 'unsteady', 'heart low']) assert.ok(played(results[n]).length >= 5, n); });
test('UNIFIED stays quiet when nothing is shared', () => {
  const all = five.flatMap((n) => results[n].bcs), high = all.filter((b) => b >= 60).length;
  assert.ok(all.length > 300 && high / all.length < 0.02, `${high} of ${all.length}`);
});
test('no tone for a part that is not measured', () => {
  assert.ok(played(results['strap only']).every((t) => t.regime !== 'HEAD'));
  assert.ok(played(results['headband only']).every((t) => t.regime === 'HEAD'));
  assert.ok(played(results['strap off for good']).filter((t) => t.t > 430).every((t) => t.regime === 'HEAD'));
  assert.ok(played(results['headband off for good']).filter((t) => t.t > 430).every((t) => t.regime !== 'HEAD'));
});
test('nothing measured: no tone at all, and the screen says why', () => {
  for (const n of ['nothing on', 'headband on the table', 'headband on the table, hum and drift', 'one signal on every sensor']) {
    assert.equal(played(results[n]).length, 0, n);
    assert.match(results[n].holds[0]?.message ?? '', /Waiting for a signal/);
  }
});
test('strap off for a minute: says so within 10 s, picks nothing new, then goes on', () => {
  const r = results['strap off for a minute'], said = r.holds.find((h) => h.reason === 'strap');
  assert.ok(said && said.t <= 311, `said at ${said?.t}`);
  assert.equal(played(r).filter((t) => t.t > 310 && t.t < 362).length, 0);
  assert.ok(played(r).some((t) => t.t > 370));
});
test('a strap that keeps coming and going does not hold the session still', () => {
  const r = results['strap comes and goes'], long = results['strap away for long bits'];
  assert.ok(r.held < 0.25 && played(r).length >= 5, `holding ${(100 * r.held).toFixed(0)}% of the time, ${played(r).length} tones`);
  assert.ok(long.held < 0.35 && played(long).length >= 4, `long bits: holding ${(100 * long.held).toFixed(0)}% of the time, ${played(long).length} tones`);
  assert.match(long.said.join(' '), /keeps coming and going. Carrying on with the headband alone/);
  // GUT and HEART began low: with the strap away nobody may be told that all was well.
  const high = results['strap goes, head was high'];
  assert.match(high.said.join(' '), /What is measured now needs no tone/);
  for (const x of [r, long, high]) assert.doesNotMatch(`${x.said.join(' ')} ${x.end.reason}`, /[Ee]very part|steady/);
});
test('a sensor that keeps dropping out during the start does not hold the session for ever', () => {
  const r = results['strap in and out from the start'], bad = results['strap away too much from the start'];
  assert.ok(played(r).length >= 5 && r.end && r.end.t >= 900 && r.end.t <= 1800, `${played(r).length} tones, end ${r.end?.t}`);
  assert.ok(bad.end && bad.end.t <= 1800, 'it never ended');
  assert.equal(bad.end.reason, 'No steady signal'); // there was a signal, most of the time
});
test('carrying on without one sensor, a short gap in the other does not end the session', () => {
  const r = results['headband off for good, then a short strap gap'];
  assert.ok(r.end && r.end.t > 1010, `end ${r.end?.t.toFixed(0)} s: ${r.end?.reason}`);
});
test('a silent sensor says so during the start too', () => {
  const said = results['strap silent in the middle of the start'].holds.find((h) => h.t > 40 && /Waiting for a signal/.test(h.message ?? ''));
  assert.ok(said && said.t < 60, `said at ${said?.t}`);
});
test('a strap taken off once, for good, is not called a signal that comes and goes', () => {
  for (const n of ['strap alone, off for good', 'strap alone, off for good in the start']) assert.equal(results[n].end.reason, 'No signal for two minutes', n);
});
test('a strap that was away once for over a minute, and is back, does not end the session', () => {
  const r = results['strap alone, one long gap'];
  assert.ok(r.end.t > 1250 && played(r).some((t) => t.t > 1100), `end ${r.end.t.toFixed(0)} s: ${r.end.reason}`);
  assert.doesNotMatch(r.end.reason, /signal/);
});
test('a choice made by hand stands, and what is said about the parts stays true', () => {
  const r = results['calm, mixed chosen by hand, then not'], after = played(r).filter((x) => x.t > 400);
  assert.equal(r.final, 'mixed');
  assert.ok(after.length >= 4 && after[0].t < 580, `${after.length} tones, the first at ${after[0]?.t.toFixed(0)} s`);
  assert.doesNotMatch(r.end.reason, /[Ee]very part/);
});
test('noise is never praised', () => {
  for (const n of ['beats at random', 'beats at random, noise on the headband']) assert.doesNotMatch(results[n].end.reason, /held|Goal|[Ss]teady on your own|[Ee]very part/, n);
});
test('someone who arrives calm with the headband alone gets a few gentle tones, not one every minute', () => {
  const r = results['calm, headband only'], t = played(r);
  assert.equal(r.classes[0][1], 'regulated_stable');
  assert.ok(t.length <= 6, `${t.length} tones`);
  for (let i = 1; i < t.length - 1; i++) assert.ok(t[i].t - t[i - 1].t >= 175, `${(t[i].t - t[i - 1].t).toFixed(0)} s`);
});
test('"steady the whole session" is only said to people who were', () => {
  assert.match(results.calm.end.reason, /for the whole session/);
  const r = results['settles later'], by = results['holding chosen by hand'];
  assert.match(r.classes[0][1], /mixed|dysregulated/);
  assert.match(r.end.reason, /by the end/); assert.match(r.said.join(' '), /steady now/); assert.doesNotMatch(r.said.join(' '), /already steady/);
  assert.match(by.end.reason, /as you chose/); assert.doesNotMatch(by.said.join(' '), /steady/);
});
test('someone who starts high and drops is noticed within three minutes, and gets tones for it', () => {
  const r = results['calm, then not'], after = played(r).filter((x) => x.t > 400);
  assert.ok(after.length >= 4 && after[0].t < 580, `${after.length} tones, the first at ${after[0]?.t.toFixed(0)} s`);
  assert.doesNotMatch(r.end.reason, /[Ss]teady|[Ee]very part/);
});
test('an arrival chosen by hand stays chosen', () => {
  const r = results['arrival changed by hand'];
  assert.equal(r.final, 'dysregulated');
  assert.ok(r.classes.filter(([t]) => t > 131).every(([, c]) => c === 'dysregulated'), JSON.stringify(r.classes));
});

console.log(`\n${failures ? '✗' : '✓'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
