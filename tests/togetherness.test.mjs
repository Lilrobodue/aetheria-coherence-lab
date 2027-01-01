// BCS and UNIFIED ask one question: do GUT, HEART and HEAD move together? 0 = what luck gives,
// 100 = fully shared. It used to say 60 to 97 for pure noise, unrelated waves and flat lines.
//
// Run: node tests/togetherness.test.mjs

import assert from 'node:assert/strict';
import { makeLab, heart, rng, gauss } from './lab-sim.mjs';

const lab = await makeLab(); // installs the made-up clock
const { EventBus } = await import('../src/streams/event-bus.js');
const { BCSEngine } = await import('../src/bcs/bcs-engine.js');
const { CoherenceEngine } = await import('../src/coherence/coherence-vector.js');
const log = console.log; console.warn = () => {};

let failures = 0;
async function test(name, fn) {
  try { await fn(); log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

/** One look at three lines of 60 seconds. Every field either version of the engine reads is filled. */
function look([g, h, d]) {
  console.log = () => {};
  const bus = new EventBus(), bcs = new BCSEngine(bus, null), ce = new CoherenceEngine(bus), out = {};
  bus.subscribe('Aetheria_BCS', (p) => { out.bcs = p.bcs; });
  bus.subscribe('Aetheria_Coherence', (p) => { out.plv = p.triunePLV; });
  bcs.start(); ce.start();
  const now = performance.now;
  for (let i = 0; i < 60; i++) {
    performance.now = () => 1000 * (1000 + i);
    bus.publish('Aetheria_Features', {
      type: 'all_features',
      gut: g && { swingNow: g[i], rsaAmplitude: g[i], hfPower: g[i] ** 2, sd1: g[i] / 2 },
      heart: h && { hrNow: h[i], meanHR: h[i], rmssd: h[i], hrvCoherence: h[i] / 20, rhythm: 0.5, hfNorm: 0.4 },
      head: d && { alphaNow: d[i], alphaPowerNorm: d[i], alphaAbove: 2, thetaAbove: 1, betaAbove: 0, thetaAlphaRatio: 1, betaPower: 0.2 },
    });
  }
  ce._compute(); bcs._compute();
  bcs.stop(); ce.stop(); performance.now = now; console.log = log;
  return out;
}

const r = rng(11), T = Array.from({ length: 60 }, (_, i) => i);
const units = [[60, 15], [65, 5], [0.3, 0.06]]; // GUT in ms, HEART in beats a minute, HEAD as a share
const lines = (shape) => units.map(([m, a], k) => { const f = shape(k); return T.map((i) => m + a * f(i)); });
const kinds = {
  noise: () => lines(() => () => gauss(r)),
  'slow noise': () => lines(() => { let w = 0; return () => (w = 0.8 * w + 0.6 * gauss(r)); }),
  'unrelated waves': () => lines((k) => { const f = [0.07, 0.1, 0.13][k] + 0.02 * (r() - 0.5), p = 6.283 * r(); return (i) => Math.sin(6.283 * f * i + p) + 0.2 * gauss(r); }),
};
const shared = () => { const f = 0.06 + 0.06 * r(), p = 6.283 * r(); return lines(() => (i) => Math.sin(6.283 * f * i + p) + 0.25 * gauss(r)); };
const N = 60;

log('\nMoving together:');

for (const [name, make] of Object.entries(kinds)) {
  await test(`${name}: reads near 0 and passes 60 in under 2% of checks`, () => {
    const v = Array.from({ length: N }, () => look(make()).bcs).filter((x) => x !== null);
    const high = v.filter((x) => x >= 60).length, sorted = [...v].sort((a, b) => a - b);
    assert.ok(high / N < 0.02, `${high} of ${N} at 60 or more, middle value ${sorted[sorted.length >> 1]?.toFixed(0)}`);
    assert.ok(sorted[sorted.length >> 1] < 20, `middle value ${sorted[sorted.length >> 1].toFixed(0)}`);
  });
}

await test('one truly shared wave passes 60 nearly always', () => {
  const v = Array.from({ length: N }, () => look(shared()).bcs);
  assert.ok(v.filter((x) => x >= 60).length / N > 0.95, `${v.filter((x) => x >= 60).length} of ${N}`);
});

// The two checks above hand over finished lines. These start from the body: beats in strap packets
// and raw brain signal, through every step the app takes. Each part is measured over a different
// length of time, so if the delays are not taken off, a shared wave reads as out of step.
const body = (rate, swing, alpha, { seed = 1, gone } = {}) => {
  const wave = ([hz, p = 0]) => (t) => Math.sin(6.283 * hz * t + p);
  const [r1, s1, a1] = [rate, swing, alpha].map(wave);
  const rr = heart({ base: (t) => 860 - 45 * r1(t), bpm: 15, depth: (t) => 40 * (1 + 0.7 * s1(t)), slow: 0, drift: 0, jitter: 6 });
  const s = lab.run({ rr: gone ? Object.assign((t, r) => rr(t, r), { gone }) : rr, eeg: { alpha: 14 }, alphaWave: (t) => 1 + 0.7 * a1(t), before: 90, secs: 420, seed, policy: false });
  return s.bcs.map((b) => b.bcs).filter((x) => x !== null);
};

await test('from the body: heart rate, breath and alpha on one wave light UNIFIED nearly always', () => {
  for (const hz of [0.05, 0.065, 0.08, 0.095]) {
    const v = [1, 2].flatMap((seed) => body([hz], [hz], [hz], { seed })), high = v.filter((x) => x >= 60).length;
    assert.ok(v.length > 70 && high / v.length > 0.9, `${hz} Hz: ${high} of ${v.length} at 60 or more`);
  }
});

await test('from the body: three waves of their own never do, with or without holes in the strap signal', () => {
  const v = [1, 2, 3].flatMap((seed) => [undefined, (t) => ((t % 60) + 60) % 60 < 12].flatMap((gone) =>
    body([0.053, seed], [0.071, 2 * seed], [0.09, 3 * seed], { seed, gone })));
  const high = v.filter((x) => x >= 60).length;
  assert.ok(v.length > 100 && high / v.length < 0.02, `${high} of ${v.length} at 60 or more`);
});

await test('the three measured parts of the total move apart in the same way', () => {
  const avg = (make) => { const v = Array.from({ length: 30 }, () => look(make()).plv).filter((x) => x != null); return v.reduce((a, b) => a + b, 0) / v.length; };
  const together = avg(shared), noise = avg(kinds.noise);
  assert.ok(together > 0.7 && noise < 0.2, `shared ${together.toFixed(2)}, noise ${noise.toFixed(2)}`);
});

await test('a flat line or a missing part gives no reading, not a high one', () => {
  const [g, h, d] = shared();
  const flat = (x) => T.map(() => x);
  for (const [name, set] of Object.entries({
    'all flat': [flat(60), flat(65), flat(0.3)], 'one flat': [g, h, flat(0.3)], 'no strap': [null, null, d], 'no headband': [g, h, null],
  })) assert.equal(look(set).bcs, null, `${name}: ${look(set).bcs}`);
});

log(`\n${failures ? '✗' : '✓'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
