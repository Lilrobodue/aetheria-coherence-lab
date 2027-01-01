// The HEART number is how much of the heart's swing sits in one smooth slow wave, with luck taken
// off. It used to rate fast breathing above slow breathing, and went blank for the whole window
// after one odd beat. Breathing rate comes from the heartbeat; it used to say 7.5 for everyone.
//
// Run: node tests/heart-rhythm.test.mjs

import assert from 'node:assert/strict';
import { makeLab, heart, gauss, mean } from './lab-sim.mjs';

const lab = await makeLab();
let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
/** HEART and breathing numbers, once a second, after the first 70 seconds. */
const read = (rr, { seed = 1, secs = 30 } = {}) => {
  const s = lab.run({ rr, eeg: false, before: 70, secs, seed, policy: false });
  return {
    heart: s.coh.filter((c) => c.t > 0).map((c) => c.heart ?? null),
    breath: s.feat.filter((f) => f.t > 0).map((f) => f.respiration?.breathRate ?? null),
    n: s.feat.filter((f) => f.t > 0).length,
  };
};
const avg = (v) => { const x = v.filter((a) => a !== null); return x.length ? mean(x) : NaN; };

console.log('\nHeart rhythm:');

await test('6 breaths a minute scores far above 15 and 18, at small and large swings', () => {
  for (const depth of [30, 60, 120]) {
    const slow = avg(read(heart({ bpm: 6, depth })).heart);
    for (const bpm of [15, 18]) {
      const fast = avg(read(heart({ bpm, depth })).heart);
      assert.ok(slow > fast + 0.4, `swing ${depth} ms: 6 a minute ${slow.toFixed(2)}, ${bpm} a minute ${fast.toFixed(2)}`);
    }
  }
});

await test('5, 6 and 7 breaths a minute all score high', () => {
  for (const bpm of [5, 6, 7]) for (const depth of [40, 80]) {
    const v = avg(read(heart({ bpm, depth, slow: 4, drift: 6 })).heart);
    assert.ok(v > 0.65, `${bpm} a minute, ${depth} ms: ${v.toFixed(2)}`);
  }
});

await test('random beats and drifting beats score near zero', () => {
  const kinds = {
    random: (sd) => (t, r) => 850 + sd * gauss(r),
    drifting: (sd) => { let w = 0; return (t, r) => { w = 0.97 * w + sd * 0.25 * gauss(r); return 850 + w; }; },
  };
  for (const [name, make] of Object.entries(kinds)) {
    const all = [];
    for (const sd of [20, 50]) for (const seed of [1, 2, 3, 4, 5, 6]) all.push(avg(read(make(sd), { seed, secs: 20 }).heart));
    assert.ok(mean(all) < 0.12, `${name}: ${mean(all).toFixed(3)}`);
  }
});

await test('beats that arrive in one packet get their own times, one gap apart', async () => {
  const { EventBus } = await import('../src/streams/event-bus.js');
  const { PolarH10 } = await import('../src/sensors/polar-h10.js');
  const bus = new EventBus(), h10 = new PolarH10(bus), got = [];
  bus.subscribe('Aetheria_RR', (p) => { if (p.rr_ms > 0) got.push(p); });
  for (const pair of [[600, 620], [640, 610]]) {
    const b = new DataView(new ArrayBuffer(6));
    b.setUint8(0, 0x16); b.setUint8(1, 98);
    pair.forEach((ms, i) => b.setUint16(2 + 2 * i, Math.round(ms * 1.024), true));
    h10._parseHR(b);
  }
  assert.equal(got.length, 4);
  const t = got.map((p) => p.beat_t ?? p.timestamp);
  for (const [i, ms] of [[1, 620], [2, 640], [3, 610]]) assert.ok(Math.abs(t[i] - t[i - 1] - ms / 1000) < 0.002, `gap ${i}: ${(t[i] - t[i - 1]).toFixed(3)} s, the strap said ${ms} ms`);
});

await test('a fast heart, two beats in most packets, reads the same as a slow one', () => {
  const v = [600, 700, 880, 1100].map((base) => avg(read(heart({ base, bpm: 6, depth: 60 })).heart));
  assert.ok(Math.min(...v) > 0.7 && Math.max(...v) - Math.min(...v) < 0.12, v.map((x) => x.toFixed(2)).join(', '));
});

await test('one bad beat never blanks the reading and hardly moves it', () => {
  const clean = avg(read(heart({ bpm: 6, depth: 60 })).heart);
  for (const bad of [1750, 430]) for (const when of [-50, -20, -3]) {
    const wave = heart({ bpm: 6, depth: 60 });
    let used = false;
    const r = read((t, rnd) => { const x = wave(t, rnd); if (!used && t > when) { used = true; return bad; } return x; });
    const seen = r.heart.filter((v) => v !== null);
    assert.equal(seen.length, r.n, `${bad} ms beat at ${when} s: ${seen.length} readings in ${r.n} s`);
    assert.ok(clean > 0.7 && Math.min(...seen) > clean - 0.2, `${bad} ms beat at ${when} s: fell to ${Math.min(...seen).toFixed(2)} from ${clean.toFixed(2)}`);
  }
});

await test('a strap that misses, doubles or mistimes a few beats a minute reads like a good one', () => {
  const steady = avg(read(heart({ bpm: 6, depth: 60 })).heart);
  const slips = {
    missed: (next) => next() + next(),
    doubled: (next, late) => { const x = next(); late(0.6 * x); return 0.4 * x; },
    'early, then late': (next, late) => { const x = next(); late(next() + 0.35 * x); return 0.65 * x; },
  };
  for (const [name, slip] of Object.entries(slips)) {
    const wave = heart({ bpm: 6, depth: 60 });
    let i = 0, at = 0; const waiting = [];
    const v = read((t, r) => {
      if (waiting.length) return waiting.shift();
      at = Math.max(at, t);
      const next = () => { const x = wave(at, r); at += x / 1000; return x; };
      return ++i % 17 ? next() : slip(next, (x) => waiting.push(x));
    }, { secs: 90 });
    const seen = v.heart.filter((x) => x !== null);
    assert.equal(seen.length, v.n, `${name}: ${seen.length} readings in ${v.n} s`);
    assert.ok(Math.min(...seen) > steady - 0.2, `${name}: fell to ${Math.min(...seen).toFixed(2)} from ${steady.toFixed(2)}`);
  }
});

await test('a strap that drops out for 12 seconds does not turn a steady heart into an unsteady one', () => {
  const run = (rr) => { const s = lab.run({ rr, eeg: false, before: 90, secs: 200, policy: false }); return s.coh.filter((c) => c.t > 0 && c.heart !== null).map((c) => c.heart); };
  const gone = (t) => ((t % 70) + 70) % 70 < 12;
  const wave = heart({ bpm: 6, depth: 60 }), v = run(Object.assign((t, r) => wave(t, r), { gone }));
  assert.ok(v.length > 170 && Math.min(...v) > 0.7, `${v.length} readings, lowest ${Math.min(...v).toFixed(2)}`);
  const luck = run(Object.assign((t, r) => 850 + 30 * gauss(r), { gone }));
  assert.ok(mean(luck) < 0.12, `random beats with the same holes: ${mean(luck).toFixed(2)}`);
});

await test('a slow wave of the heart itself is not shown as breathing', () => {
  // Fifteen breaths a minute, and a wave of the heart's own that wanders like a real one.
  const wrong = (breathSize, ownSize) => {
    let slow = 0, shown = 0;
    for (let seed = 1; seed <= 8; seed++) for (const own of [0.075, 0.1, 0.13]) {
      const breath = heart({ bpm: 15, depth: breathSize, slow: 0, drift: 0, jitter: 6 });
      let at = 0, ph = 0, size = 1;
      const wave = (t, r) => {
        ph += 6.283 * own * (t - at) + 0.35 * gauss(r); size += 0.1 * (1 - size) + 0.2 * gauss(r); at = t;
        return ownSize * size * Math.sin(ph);
      };
      const b = read((t, r) => breath(t, r) + wave(t, r), { seed, secs: 60 }).breath.filter((v) => v !== null);
      shown += b.length; slow += b.filter((v) => v < 12).length;
    }
    assert.ok(shown > 300, `only ${shown} rates shown`);
    return slow / shown;
  };
  const same = wrong(20, 20), twice = wrong(14, 26);
  assert.ok(same < 0.01, `as big as the breath: ${(100 * same).toFixed(1)}% of shown rates are the slow wave`);
  assert.ok(twice < 0.15, `twice as big: ${(100 * twice).toFixed(1)}%`);
});

await test('breathing rate is right when the breath is clear, and a dash when there is none', () => {
  for (const bpm of [5, 6, 7, 8, 9, 10, 11, 12, 15, 18]) {
    const b = read(heart({ bpm, depth: 45, slow: 6, drift: 6 })).breath.filter((v) => v !== null);
    assert.ok(b.length >= 20, `${bpm} a minute: only ${b.length} readings`);
    assert.ok(Math.abs(avg(b) - bpm) < 0.8, `${bpm} a minute read as ${avg(b).toFixed(1)}`);
  }
  let shown = 0, n = 0;
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) { const r = read((t, rnd) => 850 + 30 * gauss(rnd), { seed, secs: 20 }); shown += r.breath.filter((v) => v !== null).length; n += r.n; }
  assert.ok(shown / n < 0.2, `random beats still gave a breathing rate ${(100 * shown / n).toFixed(0)}% of the time`);
});

console.log(`\n${failures ? '✗' : '✓'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
