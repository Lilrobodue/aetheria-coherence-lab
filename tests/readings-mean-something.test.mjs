// What the numbers on the screen mean, through the real modules:
//   one scale for the whole session, nothing measured gives no number, a sensor that goes quiet
//   clears its number, and a headband that is not on a head is not read.
//
// Run: node tests/readings-mean-something.test.mjs

import assert from 'node:assert/strict';
import { makeLab, heart, brainMaker, rng, gauss, mean } from './lab-sim.mjs';

const lab = await makeLab();
let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const has = (v) => v !== null && v !== undefined && isFinite(v);
const steady = () => heart({ bpm: 14, depth: 45 });
const avg = (s, k, a, b) => mean(s.coh.filter((c) => c.t >= a && c.t < b && has(c[k])).map((c) => c[k]));

console.log('\nOne scale for the whole session:');

await test('a steady person keeps the same numbers when the start ends', () => {
  const s = lab.run({ rr: steady(), eeg: { alpha: 12 }, secs: 240, before: 80 });
  const end = s.classes[0][0];
  for (const [k, room] of [['gut', 0.12], ['heart', 0.12], ['head', 0.12], ['tcs', 8]]) {
    const before = avg(s, k, end - 25, end), after = avg(s, k, end + 2, end + 27);
    assert.ok(Math.abs(after - before) < room, `${k}: ${before.toFixed(2)} before, ${after.toFixed(2)} after`);
  }
});

await test('the same body gives the same total whatever start is remembered', () => {
  const run = (calibrate) => {
    const s = lab.run({ rr: steady(), eeg: { alpha: 12 }, secs: 60, before: 80, policy: false,
      on: (t, { ce }) => { if (calibrate && Math.abs(t - 20) < 0.6) ce.calibrate(calibrate, []); } });
    return avg(s, 'tcs', 40, 60);
  };
  const start = (x) => Object.fromEntries(['hfPower', 'sd1', 'rsaAmplitude', 'hrvCoherence', 'rmssd', 'hfNorm', 'rhythm', 'alphaPowerNorm', 'thetaAlphaRatio', 'hbDiff', 'betaPower', 'alphaAbove', 'thetaAbove', 'betaAbove']
    .map((k) => [k, Array.from({ length: 30 }, (_, i) => x * (1 + 0.05 * Math.sin(i)))]));
  const none = run(null), low = run(start(0.1)), high = run(start(100));
  assert.ok(Math.abs(low - none) < 0.5 && Math.abs(high - none) < 0.5, `no start ${none.toFixed(1)}, low start ${low.toFixed(1)}, high start ${high.toFixed(1)}`);
});

await test('"since your start" says close for a steady person and higher for a real change', () => {
  const calm = lab.run({ rr: steady(), eeg: { alpha: 8 }, secs: 260, before: 80 });
  const words = calm.coh.filter((c) => c.t > 140).map((c) => c.versusStart?.head?.word);
  assert.ok(words.filter((w) => w === 'close').length > 0.9 * words.length, 'steady HEAD should read close');
  const rise = lab.run({ rr: heart({ bpm: (t) => (t < 130 ? 15 : 6), depth: (t) => (t < 130 ? 20 : 70) }), eeg: (t) => ({ alpha: t < 130 ? 2 : 18 }), secs: 260, before: 80 });
  const last = rise.coh[rise.coh.length - 1].versusStart;
  assert.equal(last?.heart?.word, 'higher'); assert.equal(last?.head?.word, 'higher');
});

console.log('\nNothing measured gives no number:');

await test('no headband: no HEAD number, and the total says it is made of two parts', () => {
  const s = lab.run({ rr: steady(), eeg: false, secs: 60, before: 80, policy: false }), c = s.coh[s.coh.length - 1];
  assert.equal(c.head, null); assert.ok(has(c.gut) && has(c.heart) && has(c.tcs)); assert.equal(c.parts, 2);
});
await test('no strap: no GUT, no HEART, one part', () => {
  const s = lab.run({ rr: null, eeg: { alpha: 14 }, secs: 20, before: 80, policy: false }), c = s.coh[s.coh.length - 1];
  assert.equal(c.gut, null); assert.equal(c.heart, null); assert.ok(has(c.head)); assert.equal(c.parts, 1);
});

await test('a strap that goes quiet clears GUT and HEART within 10 seconds', () => {
  const rr = Object.assign(steady(), { gone: (t) => t >= 30 });
  const s = lab.run({ rr, eeg: { alpha: 12 }, secs: 80, before: 80, policy: false });
  assert.ok(has(s.coh.find((c) => c.t > 27).heart));
  const late = s.coh.filter((c) => c.t > 40.5);
  assert.ok(late.every((c) => c.heart === null && c.gut === null), `still ${late.find((c) => c.heart !== null)?.heart} after 10 s`);
  assert.ok(late.every((c) => has(c.head)), 'HEAD goes on');
});
await test('a headband that goes quiet clears HEAD within 10 seconds', () => {
  const s = lab.run({ rr: steady(), eeg: (t) => (t < 30 ? { alpha: 12 } : null), secs: 60, before: 80, policy: false });
  assert.ok(has(s.coh.find((c) => c.t > 27).head));
  const late = s.coh.filter((c) => c.t > 40.5);
  assert.ok(late.every((c) => c.head === null), `still ${late.find((c) => c.head !== null)?.head}`);
});

console.log('\nIs the headband on a head?');

const wave = (f) => (n, i0, ch, r) => Float32Array.from({ length: n }, (_, i) => f((i0 + i) / 256, r, ch));
const notAHead = {
  'open sensor at the end of the scale': wave((t, r) => (Math.sin(t) > 0 ? 1450 : 0) + r()),
  'flat line': wave(() => 725),
  'plain hiss': wave((t, r) => 725 + 15 * gauss(r)),
  'power-line hum': wave((t, r) => 725 + 60 * Math.sin(2 * Math.PI * 60 * t) + 0.3 * gauss(r)),
  'being carried about': (() => { const w = [0, 0, 0, 0]; return (n, i0, ch, r) => Float32Array.from({ length: n }, () => { w[ch] = 0.995 * w[ch] + 45 * gauss(r); return 725 + w[ch]; }); })(),
};
for (const [name, rawEeg] of Object.entries(notAHead)) {
  await test(`${name}: no HEAD number`, () => {
    const s = lab.run({ rr: null, eeg: {}, rawEeg, secs: 40, before: 30, policy: false });
    const seen = s.coh.filter((c) => c.t > 0 && has(c.head));
    assert.equal(seen.length, 0, `HEAD ${seen[0]?.head?.toFixed?.(2)} shown for ${seen.length} s`);
    // A tense forehead sounds like hiss: that headband is on, only too noisy. The others are not on.
    const said = s.feat[s.feat.length - 1].sensors?.headband;
    assert.equal(said, name === 'plain hiss' ? 'noisy' : 'not touching');
  });
}
await test('a real brain signal reads as touching on all four, and more alpha reads higher', () => {
  const at = (alpha) => lab.run({ rr: null, eeg: { alpha }, secs: 30, before: 30, policy: false });
  const low = at(1), high = at(16);
  assert.ok(high.feat.slice(-10).every((f) => f.sensors?.eeg && f.sensors.headband === 'good'));
  assert.ok(avg(high, 'head', 5, 30) > avg(low, 'head', 5, 30) + 0.25, `${avg(low, 'head', 5, 30).toFixed(2)} to ${avg(high, 'head', 5, 30).toFixed(2)}`);
});
await test('one loose sensor is named and does not change what the other three say', () => {
  const run = (loose) => {
    const makers = [1, 2, 3, 4].map((i) => brainMaker(rng(i), i));
    const rawEeg = (n, i0, ch, r) => (loose && ch === 1 ? Float32Array.from({ length: n }, () => 1450 - r()) : makers[ch](n, i0, { alpha: 12 }));
    return lab.run({ rr: null, eeg: {}, rawEeg, secs: 30, before: 30, policy: false });
  };
  const three = run(true), four = run(false), eeg = three.feat[three.feat.length - 1].sensors?.eeg;
  assert.equal(eeg?.count, 3); assert.notEqual(eeg.sensors.AF7, 'good');
  const d = avg(three, 'head', 5, 30) - avg(four, 'head', 5, 30);
  assert.ok(Math.abs(d) < 0.12, `HEAD moved by ${d.toFixed(2)}`);
});

console.log(`\n${failures ? '✗' : '✓'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
