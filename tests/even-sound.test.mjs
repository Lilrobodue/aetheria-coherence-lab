// The sound keeps one even level from the first tone to the last. It used to play the first tone
// at 1% and jump to 100% after the Heartbeat button or the closing heartbeat.
//
// Run: node tests/even-sound.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeAudio, peak, rms, dB } from './fake-audio.mjs';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
const audio = { ctx: null };
globalThis.window = { AudioContext: function () { return (audio.ctx = new FakeAudio()); } };
console.log = ((say) => (...a) => { if (!/^Delivery/.test(String(a[0]))) say(...a); })(console.log);

const { DeliveryCoordinator, savedVolume, savedHeartbeat } = await import('../src/delivery/delivery-coordinator.js');
const library = JSON.parse(readFileSync(new URL('../src/config/frequencies.json', import.meta.url), 'utf8'));
const tone = (hz) => library.find((f) => f.frequency_hz === hz);

let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const quietBus = { publish() {}, subscribe() { return () => {}; } };
const settle = async () => { for (let i = 0; i < 20; i++) await null; };
async function make(volume = 1) {
  const d = new DeliveryCoordinator(quietBus);
  d.setVolume(volume); await d.init();
  return { d, ctx: audio.ctx };
}
// The level in half-second pieces, both ears, in dB.
const levels = (ctx, a, b) => { const out = []; for (let t = a; t + 0.5 <= b; t += 0.5) out.push(dB(rms(ctx.L, t, t + 0.5)), dB(rms(ctx.R, t, t + 0.5))); return out; };
const spread = (v) => Math.max(...v) - Math.min(...v);

console.log('\nEven sound:');

await test('first tone to last within 3 dB, through crossfades and every kind of tone', async () => {
  const { d, ctx } = await make();
  for (const hz of [174, 285, 396, 528, 963, 1206, 3150, 4212, 6336, 174]) { d.playFrequency(tone(hz)); await settle(); ctx.advance(12); }
  const s = spread(levels(ctx, 4, 120));
  assert.ok(s < 3, `spread ${s.toFixed(2)} dB`);
  assert.ok(dB(peak(ctx.L, 0, 120)) < -10 && dB(peak(ctx.R, 0, 120)) < -10, `peak ${dB(peak(ctx.R, 0, 120)).toFixed(1)} dBFS`);
  assert.ok(dB(peak(ctx.R, 0, 120)) > -20, 'full volume should be loud enough to hear');
});

await test('three new tones within four seconds: never louder, only a small dip', async () => {
  const { d, ctx } = await make();
  d.playFrequency(tone(174)); await settle(); ctx.advance(8);
  for (const hz of [285, 396, 3150]) { d.playFrequency(tone(hz)); await settle(); ctx.advance(1.3); }
  ctx.advance(6);
  const all = levels(ctx, 5, 17), steady = levels(ctx, 5, 8)[1];
  assert.ok(Math.max(...all) < steady + 0.5, `up to ${(Math.max(...all) - steady).toFixed(2)} dB louder`);
  assert.ok(Math.min(...all) > steady - 4, `dips ${(steady - Math.min(...all)).toFixed(2)} dB`);
  assert.ok(dB(peak(ctx.R, 0, 17)) < -10);
});

await test('the Heartbeat button in a session: at most 3 dB over the tone, and the tone comes back as it was', async () => {
  const { d, ctx } = await make();
  store.aetheria_heartbeat_strength = '3.0'; // what an older version may have saved
  d.playFrequency(tone(174)); await settle(); ctx.advance(10);
  const tonePeak = peak(ctx.R, 6, 10), toneLevel = dB(rms(ctx.R, 6, 10));
  d.playHeartbeat(); await settle(); ctx.advance(5);
  d.playHeartbeat(); await settle(); // pressed twice
  ctx.advance(15);
  const hug = peak(ctx.R, 10.9, 14.5);
  assert.ok(hug > tonePeak * 0.5, 'the heartbeat is there');
  assert.ok(dB(hug) - dB(tonePeak) <= 3.05, `${(dB(hug) - dB(tonePeak)).toFixed(2)} dB over the tone`);
  assert.ok(Math.abs(dB(rms(ctx.R, 20, 30)) - toneLevel) < 0.2, 'the tone is back at its own level');
  for (const v of levels(ctx, 4, 30)) assert.ok(v < toneLevel + 3);
  delete store.aetheria_heartbeat_strength;
});

await test('closing heartbeat, then a second session at the same level as the first', async () => {
  const { d, ctx } = await make();
  d.playFrequency(tone(963)); await settle(); ctx.advance(10);
  const first = dB(rms(ctx.R, 6, 10));
  d._onPrescription({ action: 'heartbeat' }); await settle(); ctx.advance(9);
  assert.ok(dB(rms(ctx.R, 18, 19)) < -90, 'silent at the end');
  d.playFrequency(tone(963)); await settle(); ctx.advance(10);
  assert.ok(Math.abs(dB(rms(ctx.R, 25, 29)) - first) < 0.2, `second session ${(dB(rms(ctx.R, 25, 29)) - first).toFixed(2)} dB away`);
});

await test('fades take seconds, not an instant', async () => {
  const { d, ctx } = await make();
  d.playFrequency(tone(174)); await settle(); ctx.advance(8);
  assert.ok(rms(ctx.L, 0, 0.2) < 0.2 * rms(ctx.L, 6, 8), 'starts softly');
  assert.ok(rms(ctx.L, 1.9, 2.1) < 0.9 * rms(ctx.L, 6, 8), 'still rising after two seconds');
  d.stopPlayback(); await settle(); ctx.advance(6);
  assert.ok(rms(ctx.L, 9, 9.2) > 0.5 * rms(ctx.L, 6, 8), 'still fading a second after Stop');
  assert.ok(rms(ctx.L, 11.2, 12) < 1e-6, 'silent after the fade');
  // No step anywhere: a 200 Hz sine never moves faster than its own slope.
  let step = 0; for (let i = 1; i < ctx.L.length; i++) step = Math.max(step, Math.abs(ctx.L[i] - ctx.L[i - 1]));
  assert.ok(step < 0.17 * 2 * Math.PI * 200 / 8000 * 1.02, `largest step ${step.toFixed(4)}`);
});

await test('Stop while a tone is still fading in: it only goes down from there, with no click', async () => {
  const { d, ctx } = await make();
  d.playFrequency(tone(174)); await settle(); ctx.advance(1.2);
  const then = peak(ctx.R, 1.1, 1.2);
  d.stopPlayback(); await settle(); ctx.advance(5);
  for (let t = 1.2; t < 6; t += 0.1) assert.ok(peak(ctx.R, t, t + 0.1) <= then * 1.03, `louder again ${(t - 1.2).toFixed(1)} s after Stop: ${peak(ctx.R, t, t + 0.1).toFixed(3)} from ${then.toFixed(3)}`);
  let step = 0; for (let i = 1; i < ctx.R.length; i++) step = Math.max(step, Math.abs(ctx.R[i] - ctx.R[i - 1]));
  assert.ok(step < 0.17 * 2 * Math.PI * 200 / 8000 * 1.02, `largest step ${step.toFixed(4)}`);
  assert.ok(peak(ctx.R, 5, 6) < 1e-6);
});

await test('stop during the closing heartbeat really stops', async () => {
  const { d, ctx } = await make();
  d.playFrequency(tone(174)); await settle(); ctx.advance(6);
  d._onPrescription({ action: 'heartbeat' }); await settle(); ctx.advance(3.1);
  d.stopPlayback(); await settle(); ctx.advance(5);
  assert.ok(peak(ctx.L, 9.5, 14) < 1e-6, `still ${peak(ctx.L, 9.5, 14).toFixed(3)}`);
});

await test('volume starts modest, is remembered, and moves the level', async () => {
  delete store.aetheria_lab_volume;
  assert.equal(savedVolume(), 0.5);
  const d = new DeliveryCoordinator(quietBus); await d.init(); const ctx = audio.ctx;
  d.playFrequency(tone(174)); await settle(); ctx.advance(8);
  const half = dB(peak(ctx.R, 5, 8));
  assert.ok(half < -24 && half > -32, `default ${half.toFixed(1)} dBFS`);
  d.setVolume(0.2); ctx.advance(4);
  assert.ok(dB(peak(ctx.R, 10, 12)) < half - 10);
  assert.equal(savedVolume(), 0.2);
  store.aetheria_heartbeat_strength = '3.0'; assert.equal(savedHeartbeat(), 1.4);
});

console.log(`\n${failures ? '✗' : '✓'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
