// What the vest plays, rendered to numbers: its pitch, its strength, its timing, and that nothing
// clicks, piles up or falls silent. With the vest off, the sound is what it was before there was one.
//
// Run: node tests/vest-sound.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeAudio, RATE, peak, rms, dB } from './fake-audio.mjs';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
const audio = { ctx: null };
globalThis.window = { AudioContext: function () { return (audio.ctx = new FakeAudio()); } };
console.log = ((say) => (...a) => { if (!/^Delivery/.test(String(a[0]))) say(...a); })(console.log);

const { DeliveryCoordinator } = await import('../src/delivery/delivery-coordinator.js');
const { VestVoice, VEST_LEVEL } = await import('../src/delivery/vest-voice.js');
const { bodyPitch, flowPitches } = await import('../src/vest/pitch.js');
const library = JSON.parse(readFileSync(new URL('../src/config/frequencies.json', import.meta.url), 'utf8'));
const tone = (hz) => library.find((f) => f.frequency_hz === hz);
const KNEE = 0.28;

let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const settle = async () => { for (let i = 0; i < 20; i++) await null; };
async function make() {
  const events = [], d = new DeliveryCoordinator({ publish: (n, p) => events.push([n, p]), subscribe: () => () => {} });
  d.setVolume(1); await d.init();
  return { d, ctx: audio.ctx, events };
}
/** The vest voice alone. */
function voice() { const ctx = new FakeAudio(); return { ctx, v: new VestVoice(ctx, ctx.destination) }; }
/** Time goes by with a page in the background: its timer fires once a second and no more. */
function run(ctx, v, sec) { for (let left = sec; left > 1e-9; left -= 1) { v.pump(); ctx.advance(Math.min(1, left)); } }
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a.toFixed(4)}, should be ${b.toFixed(4)}`);

/** Strength and pitch over `sec` seconds around time t, from the sound itself. */
function read(x, t, sec = 0.1) {
  const from = Math.round((t - sec / 2) * RATE), n = Math.round(sec * RATE);
  const ups = [];
  for (let i = from + 1; i < from + n; i++) if (x[i - 1] < 0 && x[i] >= 0) ups.push(i - 1 + x[i - 1] / (x[i - 1] - x[i]));
  return { level: peak(x, t - sec / 2, t + sec / 2), hz: ups.length > 1 ? (ups.length - 1) * RATE / (ups.at(-1) - ups[0]) : 0 };
}
/** How much of one pitch is in there. */
function part(x, a, b, hz) {
  let c = 0, s = 0, n = 0;
  for (let i = Math.floor(a * RATE); i < b * RATE; i++) { const w = 1 - Math.cos(2 * Math.PI * (i / RATE - a) / (b - a)), f = 2 * Math.PI * hz * i / RATE; c += w * x[i] * Math.cos(f); s += w * x[i] * Math.sin(f); n++; }
  return 2 * Math.hypot(c, s) / n;
}
/** A click is a corner the sine itself does not have. Returns the sharpest corner over what the sine may do. */
function corners(x, level, hz, a = 0, b = Infinity) {
  let c = 0; for (let i = Math.max(2, Math.floor(a * RATE)); i < Math.min(x.length, b * RATE); i++) c = Math.max(c, Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]));
  return c / (level * (2 * Math.PI * hz / RATE) ** 2);
}
const step = (x) => { let s = 0; for (let i = 1; i < x.length; i++) s = Math.max(s, Math.abs(x[i] - x[i - 1])); return s; };
/** No half second under this strength. */
const noGap = (x, a, b, least) => { for (let t = a; t + 0.5 <= b; t += 0.25) assert.ok(peak(x, t, t + 0.5) > least, `only ${peak(x, t, t + 0.5).toFixed(4)} at ${t} s`); };

console.log('\nThe vest voice:');

await test('a tone comes down in whole octaves to 45-90 Hz, and Flow has a fifth to move in', () => {
  near(bodyPitch(528), 66, 1e-9, '528'); near(bodyPitch(963), 60.1875, 1e-9, '963'); near(bodyPitch(174), 87, 1e-9, '174');
  for (const { frequency_hz: hz } of library) {
    const p = bodyPitch(hz), { low, high } = flowPitches(hz);
    assert.ok(p >= 45 && p < 90 && Math.abs(Math.log2(hz / p) % 1) < 1e-9, `${hz} -> ${p}`);
    assert.ok(Math.abs(p - 64) > 1, `${hz} lands on 64 Hz`);
    assert.ok(low >= 45 && high < 102 && Math.abs(high / low - 1.5) < 1e-9 && (low === p || high === p), `${hz}: ${low}-${high}`);
  }
  for (const odd of [0, -5, NaN, null, undefined, Infinity]) assert.equal(bodyPitch(odd), 66);
  assert.equal(bodyPitch(20), 80); assert.equal(bodyPitch(90), 45);
});

await test('vest off: the sound of the version before the vest', async () => {
  const { d, ctx, events } = await make();
  d.vest.setLevel(0.5); d.vest.setPace(6); d.vest.setMode('off'); d.setVestOn(false); // all of it means nothing while it is off
  for (const hz of [174, 1206]) { d.playFrequency(tone(hz)); await settle(); d.vest.pump(); ctx.advance(3); }
  d.playHeartbeat(); await settle(); ctx.advance(6);
  // Written down from v35: [sample, left, right] in the first tone, the crossing, the second tone with its undertone, and the heartbeat.
  const was = [[8011, 0.064336, -0.005824], [16007, 0.107141, 0.106359], [23003, 0.069772, 0.097777], [26011, 0.154057, 0.029279], [30007, 0.133652, -0.189145], [36013, 0.145394, -0.085913], [44021, -0.015432, 0.120184], [47003, 0.057585, -0.119985], [50021, -0.004623, -0.110397], [54983, 0.035038, 0.035038], [55403, -0.151953, -0.151953], [57011, -0.054438, -0.054438], [64303, 0, 0], [73999, 0.032399, 0.032399], [90001, 0.000928, -0.033416], [95003, 0.030456, 0.020673]];
  for (const [i, l, r] of was) { near(ctx.L[i], l, 2e-6, `left ${i}`); near(ctx.R[i], r, 2e-6, `right ${i}`); }
  assert.equal(events.filter(([n]) => n === 'Aetheria_Haptic')[0][1].transducer_id, 'woojer_strap_3');
});

await test('full volume, two tones crossing: no mode ever reaches the point where the limiter bends the sound', async () => {
  for (const mode of ['tone', 'flow', 'hug']) {
    const { d, ctx } = await make();
    // The worst moment to switch it on: in the middle of a crossing, with the undertone playing.
    d.playFrequency(tone(1206)); await settle(); ctx.advance(6);
    d.playFrequency(tone(2178)); await settle(); ctx.advance(0.8);
    d.setVestOn(true); d.vest.setMode(mode); run(ctx, d.vest, 5.2);
    for (const hz of [396, 1206, 963]) { d.playFrequency(tone(hz)); await settle(); run(ctx, d.vest, 5); }
    d.playFrequency(tone(174)); await settle(); run(ctx, d.vest, 2);
    d.setVestOn(false); d.vest.setMode('off'); run(ctx, d.vest, 3.5);
    const top = Math.max(peak(ctx.L, 0, 99), peak(ctx.R, 0, 99));
    assert.ok(top < KNEE, `${mode}: ${top.toFixed(4)}`);
    assert.ok(peak(ctx.R, 12, 22) > 0.2, 'and it is as loud as meant');
  }
});

await test('all changes of mode, tone, pace and level: never over its own peak, no step, no corner', async () => {
  const { ctx, v } = voice();
  v.setTone(528); v.setMode('flow'); v.setPace(12); run(ctx, v, 6.3);
  v.setMode('hug'); v.setPace(55); run(ctx, v, 4.37); v.setTone(174); run(ctx, v, 2.21); v.setMode('tone'); run(ctx, v, 1.1);
  v.setMode('flow'); run(ctx, v, 0.9); v.setMode('hug'); run(ctx, v, 0.77); v.setMode('tone', 1); run(ctx, v, 3.3); // four at once, still fading
  v.setTone(963); run(ctx, v, 1.5); v.setTone(741, 2); v.setLevel(0.3, 1); run(ctx, v, 3); v.setLevel(1); run(ctx, v, 4);
  v.setMode('flow'); v.setPace(8); run(ctx, v, 4.9); v.setPace(7); v.setTone(852); run(ctx, v, 9); v.stop(1); run(ctx, v, 0.5); v.setMode('hug'); run(ctx, v, 4); v.stop(); run(ctx, v, 4);
  for (const x of [ctx.L, ctx.R]) {
    assert.ok(peak(x, 0, 99) <= VEST_LEVEL + 1e-6, `peak ${peak(x, 0, 99).toFixed(4)}`);
    assert.ok(peak(x, 5, 30) > 0.9 * VEST_LEVEL, 'it was really playing');
    assert.ok(step(x) < VEST_LEVEL * 2 * Math.PI * 101.5 / RATE * 1.02, `largest step ${step(x).toFixed(5)}`);
    assert.ok(corners(x, VEST_LEVEL, 101.5) < 1.1, `corner ${corners(x, VEST_LEVEL, 101.5).toFixed(2)} times the sine's own`);
    assert.ok(peak(x, ctx.currentTime - 0.9, 99) === 0, 'silent three seconds after Stop');
  }
  assert.ok(!v.sounding && v._out.in.length === 1 && v._out.in[0].from === v._awake, 'nothing is left behind but the silence that keeps it awake');
});

await test('a strength asked for while the vest is silent is there when it plays again: Ease off in the quiet minute, and full again for the next session', async () => {
  const { ctx, v } = voice(); v.setTone(528); v.setMode('hug'); v.setPace(55); run(ctx, v, 8); near(peak(ctx.L, 4, 8), VEST_LEVEL, 0.001, 'full');
  v.stop(); run(ctx, v, 6); v.setLevel(0.6); run(ctx, v, 8); v.setMode('hug'); run(ctx, v, 8); near(peak(ctx.L, 26, 30), 0.6 * VEST_LEVEL, 0.001, 'eased in the silence');
  v.stop(); run(ctx, v, 6); v.setLevel(1); run(ctx, v, 8); v.setMode('hug'); run(ctx, v, 8); near(peak(ctx.L, 48, 52), VEST_LEVEL, 0.001, 'the next session');
});

await test('Stop right after the closing heartbeat was pressed: the words stop with it, and the vest is as strong as before the next time', async () => {
  for (const wait of [1, 2.5]) {
    const { d, ctx } = await make(); d.setVestOn(true); d.vest.setMode('tone'); run(ctx, d.vest, 6); const full = peak(ctx.L, 4, 6);
    d.playHeartbeat(); await settle(); run(ctx, d.vest, wait); assert.ok(d.heartbeatPlaying); d.stopPlayback(); await settle(); assert.equal(d.heartbeatPlaying, false); run(ctx, d.vest, 12);
    const t = ctx.currentTime; assert.ok(peak(ctx.L, t - 8, t) < 1e-9, 'silent'); d.vest.setMode('tone'); run(ctx, d.vest, 6); near(peak(ctx.L, t + 4, t + 6), full, 0.002, `after ${wait} s`);
    d.playHeartbeat(); await settle(); assert.ok(d.heartbeatPlaying, 'and the heartbeat can be heard again'); run(ctx, d.vest, 3); assert.ok(peak(ctx.L, t + 7.5, t + 9) > 0.01);
  }
});

await test('the check for corners does hear a click: a step of 2% at the top of the wave', () => {
  const x = (after) => Array.from({ length: 800 }, (_, i) => (i < 394 ? 1 : after) * 0.08 * Math.sin(2 * Math.PI * 66 * i / RATE));
  assert.ok(corners(x(1), VEST_LEVEL, 101.5) < 0.5); assert.ok(corners(x(0.98), VEST_LEVEL, 101.5) > 2, corners(x(0.98), VEST_LEVEL, 101.5));
});

await test('Tone: the body pitch, breathing 2 dB up and down in 20 seconds, gliding with the tone', () => {
  const { ctx, v } = voice();
  v.setTone(528); v.setMode('tone'); run(ctx, v, 44);
  near(dB(read(ctx.L, 20).level / VEST_LEVEL), 0, 0.1, 'top'); near(dB(read(ctx.L, 30).level / VEST_LEVEL), -4, 0.1, 'bottom');
  near(read(ctx.L, 25, 1).hz, 66, 0.05, 'pitch');
  v.setTone(174); run(ctx, v, 5);
  const way = [44.2, 45, 46, 47, 48.5].map((t) => read(ctx.L, t, 0.3).hz);
  near(way[2], 76.5, 1, 'half way after 2 s'); near(way[4], 87, 0.2, 'there after 4 s');
  for (let i = 1; i < way.length; i++) assert.ok(way[i] > way[i - 1], 'only upwards');
  v.setTone(null); run(ctx, v, 3); near(read(ctx.L, 51, 1).hz, 87, 0.05, 'no tone: the last pitch stays');
  for (let i = 0; i < ctx.L.length; i++) if (ctx.L[i] !== ctx.R[i]) assert.fail('the sides differ');
});

await test('Flow, one breath of 10 s: in 4, full 1, out 5; 14 dB and a fifth', () => {
  const { ctx, v } = voice();
  v.sway = false; v.setTone(528); v.setPace(6); v.setMode('flow'); run(ctx, v, 31);
  const at = (x) => read(ctx.L, 10.1 + 10 * x, 0.12), share = (x) => at(x).level / VEST_LEVEL;
  near(share(0), 0.2, 0.01, 'start'); near(share(0.2), 0.447, 0.02, 'half way in'); near(share(0.41), 1, 0.01, 'full'); near(share(0.49), 1, 0.01, 'still full');
  near(share(0.75), 0.447, 0.02, 'half way out'); near(share(1), 0.2, 0.01, 'end');
  near(at(0.005).hz, 66, 0.3, 'low'); near(at(0.45).hz, 99, 0.3, 'high'); near(at(0.2).hz, 66 * 1.5 ** 0.5, 1, 'between'); near(at(0.995).hz, 66, 0.3, 'low again');
  for (let x = 0.02; x < 0.4; x += 0.04) assert.ok(share(x + 0.02) > share(x) && at(x + 0.02).hz > at(x).hz - 0.3, `rises at ${x.toFixed(2)}`);
  for (let x = 0.52; x < 0.98; x += 0.04) assert.ok(share(x + 0.02) < share(x), `sinks at ${x.toFixed(2)}`);
  for (let i = 0; i < ctx.L.length; i++) if (ctx.L[i] !== ctx.R[i]) assert.fail('without the sway the sides are the same');
});

await test('Flow\'s sway: only around the crest, left then right, a quarter turn apart, never over the peak', () => {
  const { ctx, v } = voice();
  v.setTone(528); v.setPace(6); v.setMode('flow'); run(ctx, v, 31);
  const l = (s) => read(ctx.L, 10.1 + s, 0.06).level, r = (s) => read(ctx.R, 10.1 + s, 0.06).level;
  for (const s of [0.5, 1.5, 2.5, 7.5, 9]) near(l(s), r(s), 1e-3, `same at ${s} s`);
  assert.ok(l(4) > 1.1 * r(4), 'left first'); assert.ok(r(4.9) > 1.8 * l(4.9), 'then right'); assert.ok(l(6) > 1.15 * r(6), 'then left again');
  assert.ok(Math.max(l(4), l(4.1)) > 0.97 * VEST_LEVEL && Math.max(r(4.5), r(4.6)) > 0.97 * VEST_LEVEL, 'each side gets the full crest');
  assert.ok(Math.max(peak(ctx.L, 0, 31), peak(ctx.R, 0, 31)) <= VEST_LEVEL + 1e-6);
});

await test('Flow at 5, 4 and 3 breaths a minute, where it only goes when it follows: the same breath, longer, full at the crest, without a step or a corner', () => {
  for (const pace of [5, 4, 3]) {
    const { ctx, v } = voice(), sec = 60 / pace; v.sway = false; v.setTone(528); v.setPace(pace); v.setMode('flow'); run(ctx, v, 2.2 * sec);
    const share = (x) => read(ctx.L, 0.1 + sec * (1 + x), 0.12).level / VEST_LEVEL;
    near(share(0), 0.2, 0.01, `${pace}: start`); near(share(0.2), 0.447, 0.02, `${pace}: half way in`); near(share(0.45), 1, 0.01, `${pace}: full`); near(share(0.75), 0.447, 0.02, `${pace}: half way out`);
    for (let x = 0.02; x < 0.38; x += 0.02) assert.ok(share(x + 0.02) > share(x), `${pace}: rises at ${x.toFixed(2)}`); for (let x = 0.52; x < 0.96; x += 0.02) assert.ok(share(x + 0.02) < share(x), `${pace}: sinks at ${x.toFixed(2)}`);
    assert.ok(peak(ctx.L, 0, 99) <= VEST_LEVEL + 1e-6); assert.ok(corners(ctx.L, VEST_LEVEL, 101.5) < 1.1); assert.ok(step(ctx.L) < VEST_LEVEL * 2 * Math.PI * 101.5 / RATE * 1.02);
  }
  const { ctx, v } = voice(); v.setTone(528); v.setPace(6.7); v.setMode('flow'); run(ctx, v, 5); // down and up again, a breath at a time, with the sway
  for (const pace of [5.2, 4, 3.1, 4.3, 6]) { v.setPace(pace); run(ctx, v, 60 / pace); }
  for (const x of [ctx.L, ctx.R]) { assert.ok(peak(x, 0, 99) <= VEST_LEVEL + 1e-6); assert.ok(corners(x, VEST_LEVEL, 101.5) < 1.1, `corner ${corners(x, VEST_LEVEL, 101.5).toFixed(2)}`); }
  noGap(ctx.L, 1, ctx.currentTime - 1, 0.15 * VEST_LEVEL);
});

await test('Flow: a new pace and a new tone wait for the turn of the breath, and go on from there', () => {
  const { ctx, v } = voice();
  v.sway = false; v.setTone(528); v.setPace(10); v.setMode('flow'); run(ctx, v, 9.5); // in the second breath, the third is planned
  v.setPace(6); v.setTone(963); run(ctx, v, 0.5); near(v.now.phase, (10 - 6.1) / 6, 0.01, 'this breath keeps its pace'); near(v.now.pitch, 66 * 1.5 ** ((1 + Math.cos(Math.PI * (v.now.phase - 0.5) / 0.5)) / 2), 0.01, 'and its pitch');
  run(ctx, v, 2.3); near(v.now.phase, (12.3 - 12.1) / 10, 0.001, 'the next breath has the new one'); near(read(ctx.L, 12.1, 0.1).hz, 66, 0.5, 'from the old low pitch');
  run(ctx, v, 4.3); near(v.now.pitch, 60.1875 * 1.5, 0.01, 'up to the new high one'); near(read(ctx.L, 16.5, 0.1).hz, 90.3, 0.5, 'heard too');
  run(ctx, v, 5.5); near(v.now.pitch, 60.1875, 0.05, 'down to the new low one');
});

/** Where the strong thumps really are in the sound: the middle of the round hill, less half its length. */
function rendered(x, a, b) {
  const out = [], env = [], w = 1 / 100;
  for (let t = a; t < b; t += w) env.push(rms(x, t - 0.01, t + 0.01));
  const top = Math.max(...env);
  for (let i = 0; i < env.length; i++) {
    if (env[i] < 0.75 * top) continue;
    let s = 0, m = 0; for (; i < env.length && env[i] >= 0.5 * top; i++) { s += env[i]; m += env[i] * (a + i * w); }
    out.push(m / s - 0.125);
  }
  return out;
}

await test('Hug: lub, dub 0.3 s later at 0.6, fully round, a hum 12 dB under it, and thump times that are true', () => {
  for (const [hz, dub] of [[528, 52.8], [417, 45]]) {
    const { ctx, v } = voice();
    v.setTone(hz); v.setMode('hug'); v.setPace(54); run(ctx, v, 12); v.setPace(50); run(ctx, v, 12);
    const said = v.thumps(), heard = rendered(ctx.L, 4, 23.5);
    assert.equal(v.thumps(said.at(-1)).length, 0); assert.equal(v.thumps(said.at(-3)).length, 2);
    for (const t of heard) { const d = Math.min(...said.map((s) => Math.abs(s - t))); assert.ok(d < 0.02, `a thump at ${t.toFixed(3)} is ${(d * 1000).toFixed(0)} ms from the nearest one told`); }
    assert.equal(heard.length, said.filter((t) => t > 4 && t < 23.2).length, 'every thump is told');
    near(said[3] - said[2], 60 / 54, 1e-6, 'pace'); near(said.at(-1) - said.at(-2), 60 / 50, 1e-6, 'new pace');
    const change = said.findIndex((t, i) => i && said[i] - said[i - 1] > 1.19); assert.ok(said[change - 1] < 12 + 60 / 54 && said[change] < 14.5, 'from the next beat');
    const t0 = said.find((t) => t > 6), lub = read(ctx.L, t0 + 0.125, 0.03).level, d = read(ctx.L, t0 + 0.39, 0.03).level, hum = read(ctx.L, t0 + 0.8, 0.1);
    near(lub / VEST_LEVEL, 1, 0.01, 'lub'); near(d / lub, 0.6, 0.02, 'dub'); near(dB(hum.level / lub), -12, 0.3, 'hum');
    near(hum.hz, bodyPitch(hz), 0.3, 'hum pitch'); near(read(ctx.L, t0 + 0.125, 0.1).hz, bodyPitch(hz), 1, 'lub pitch'); near(read(ctx.L, t0 + 0.39, 0.09).hz, dub, 1, 'dub pitch');
    let flat = 0; for (let t = 0; t < 0.25; t += 0.005) flat += rms(ctx.L, t0 + t - 0.01, t0 + t + 0.01) > 0.95 * lub / Math.SQRT2 ? 0.005 : 0; assert.ok(flat < 0.08, `stays near the top for ${flat.toFixed(3)} s`);
  }
});

await test('a page in the background, a stall of four seconds, and ten minutes of it: never a gap', () => {
  for (const mode of ['tone', 'flow', 'hug']) {
    const { ctx, v } = voice();
    v.setMode(mode); v.setPace(6); v.setPace(50); run(ctx, v, 20); ctx.advance(3.9); run(ctx, v, 10);
    noGap(ctx.L, 4, 33, 0.19 * VEST_LEVEL); noGap(ctx.R, 4, 33, 0.19 * VEST_LEVEL);
    if (mode !== 'hug') continue;
    const t = v.thumps(); for (let i = 1; i < t.length; i++) near(t[i] - t[i - 1], 1.2, 1e-6, `thump ${i}`);
    // The plan alone, without the sound: ten minutes, one call a second.
    ctx.nodes = []; ctx.L = []; const jump = ctx.advance; ctx.advance = (s) => { ctx.currentTime += s; ctx.wall += s; }; run(ctx, v, 600); ctx.advance = jump;
    const all = v.thumps(); assert.ok(all.length > 290 && all.length < 620 && v._parts[0].rounds.length < 12, `${all.length} thumps kept`);
    for (let i = 1; i < all.length; i++) near(all[i] - all[i - 1], 1.2, 1e-6, `thump ${i}`);
  }
});

await test('the page stands still for 20 seconds: the vest hums on softly and then takes up its beat, with nothing to catch up', () => {
  const { ctx, v } = voice();
  v.setMode('hug'); v.setPace(60); run(ctx, v, 8); ctx.advance(20); run(ctx, v, 6);
  noGap(ctx.L, 4, 34, 0.24 * VEST_LEVEL);
  const t = v.thumps(); for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] > 0.999, `two thumps ${(t[i] - t[i - 1]).toFixed(2)} s apart`);
  assert.ok(corners(ctx.L, VEST_LEVEL, 101.5) < 1.1);
});

await test('the page is held up in the middle of planning: no error, no round half planned or refused, and the vest goes on', () => {
  for (const mode of ['flow', 'hug']) for (let look = 1; ; look++) {
    const { ctx, v } = voice();
    v.setMode(mode); const add = v._parts[0].add; v._parts[0].add = function (...x) { const ok = add.apply(this, x); assert.ok(ok, `${mode}, look ${look}: a round refused`); return ok; };
    v.setPace(20); v.setPace(60); run(ctx, v, 8); ctx.advance(6);
    // At one of its looks at the clock, a third of a second has gone by since the last.
    let t = ctx.currentTime, looks = 0;
    Object.defineProperty(ctx, 'currentTime', { get: () => (++looks === look ? (t += 0.33) : t), set: (x) => { t = x; }, configurable: true });
    v.pump();
    Object.defineProperty(ctx, 'currentTime', { value: t, writable: true });
    if (looks < look) { assert.ok(looks > 9, `only ${looks} looks`); break; }
    run(ctx, v, 8);
    noGap(ctx.L, 4, t + 7, 0.19 * VEST_LEVEL); noGap(ctx.R, 4, t + 7, 0.19 * VEST_LEVEL);
    assert.ok(peak(ctx.L, t + 1, t + 7) > 0.97 * VEST_LEVEL && v.now.phase < 1, `${mode}, look ${look}: it breathes and beats again`);
    const p = v._parts[0], plan = (x) => x.events.filter((e) => e.type === 'curve').slice(-2).map((e) => e.t.toFixed(6)).join();
    assert.equal(plan(p.sides[0].gain), plan(p.sides[1].gain), 'both sides have the same plan');
    assert.equal(plan(p.sides[0].gain), plan(p.osc.frequency), 'and the pitch too');
  }
});

await test('Hug is switched off: no new thump begins while it fades, whatever comes next', () => {
  for (const next of ['off', 'tone', 'flow']) for (const at of [6.05, 6.3, 6.6, 6.95]) {
    const { ctx, v } = voice();
    v.setMode('hug'); v.setPace(60); run(ctx, v, at); v.setMode(next); const then = v.thumps().length; run(ctx, v, 5);
    const more = v.thumps().length - then;
    assert.ok(more <= (at === 6.05 ? 1 : 0), `${next} at ${at} s: ${more} more thumps`); // 6.1 is too near to take back
    assert.ok(corners(ctx.L, VEST_LEVEL, 101.5) < 1.1);
    if (next === 'off') assert.ok(peak(ctx.L, at + 0.6, at + 3) < 0.3 * VEST_LEVEL && peak(ctx.L, at + 3.1, 99) === 0, 'only the hum fades');
  }
});

await test('the sound stands still: known after two seconds, and no longer when it moves again', () => {
  const real = performance.now, { ctx, v } = voice();
  performance.now = () => ctx.wall * 1000;
  try {
    const w = new VestVoice(ctx, ctx.destination); w.setMode('flow'); run(ctx, w, 4); w.pump(); assert.equal(w.held, false);
    ctx.advance(30); w.pump(); assert.equal(w.held, false, 'a page that was asleep is not a held sound');
    ctx.suspend(); w.pump(); ctx.advance(1); w.pump(); assert.equal(w.held, false); ctx.advance(1.5); w.pump(); assert.equal(w.held, true);
    ctx.resume(); ctx.advance(1); w.pump(); assert.equal(w.held, false);
  } finally { performance.now = real; }
});

await test('a suspended sound is woken by the vest itself, one that is interrupted ends by itself', () => {
  const real = performance.now, { ctx } = voice();
  performance.now = () => ctx.wall * 1000;
  try {
    for (const mode of ['flow', 'hug', 'off']) {
      const w = new VestVoice(ctx, ctx.destination); w.setMode(mode); run(ctx, w, 4);
      ctx.suspend(); w.pump(); ctx.advance(1); w.pump(); assert.equal(ctx.state, 'suspended', 'a moment is no matter'); run(ctx, w, 3); assert.equal(ctx.state, 'running', mode);
      const was = ctx.resume; ctx.resume = () => assert.fail('asked in a phone call'); ctx._state('interrupted'); const { currentTime } = ctx; ctx.advance = (s) => { ctx.wall += s; }; run(ctx, w, 5); assert.equal(ctx.currentTime, currentTime); assert.ok(w.held);
      delete ctx.advance; ctx.resume = was; ctx._state('running'); w.stop(); run(ctx, w, 4);
    }
  } finally { performance.now = real; }
});

await test('sound held up for 30 seconds: no thumps pile up, and the times told stay true on the wall clock', async () => {
  const { ctx, v } = voice();
  v.setMode('hug'); v.setPace(60); run(ctx, v, 6.3); ctx.suspend();
  const before = v.thumps(); run(ctx, v, 30); assert.equal(v.thumps().length, before.length, 'none while it stands still');
  ctx.resume(); run(ctx, v, 6);
  const t = v.thumps(), gaps = t.slice(1).map((x, i) => x - t[i]);
  assert.equal(t.length, before.length + 6);
  assert.equal(gaps.filter((g) => Math.abs(g - 1) < 1e-6).length, gaps.length - 1, 'one second apart before and after');
  near(Math.max(...gaps), 31, 1e-6, 'and the long wait between');
  for (const r of rendered(ctx.L, 4, 12)) { const wall = r > 6.3 ? r + 30 : r; assert.ok(Math.min(...t.map((s) => Math.abs(s - wall))) < 0.02); }
});

await test('in the session: higher carriers the tone apart, no undertone, the vest\'s pitch under it, and back again without a click', async () => {
  const { d, ctx, events } = await make();
  d.playFrequency(tone(1206)); await settle(); ctx.advance(8);
  const beat = 1206 / 2 ** 4;
  near(part(ctx.L, 5, 8, 603), 0.0255, 0.001, 'undertone before');
  d.setVestOn(true); d.vest.setMode('tone'); run(ctx, d.vest, 8);
  assert.ok(part(ctx.L, 12, 16, 603) < 1e-5, 'undertone gone'); near(part(ctx.L, 12, 16, 300), 0.136, 0.002, 'left ear at 300'); assert.ok(part(ctx.L, 12, 16, 200) < 1e-5);
  assert.ok(part(ctx.L, 12, 16, beat) > 0.05 && part(ctx.R, 12, 16, beat) > 0.05, 'the body pitch on both sides');
  const h = events.filter(([n]) => n === 'Aetheria_Haptic').at(-1)[1]; assert.equal(h.transducer_id, 'woojer_vest_4'); assert.equal(h.haptic_frequency_hz, beat);
  d.setVestOn(false); run(ctx, d.vest, 8);
  near(part(ctx.L, 20, 24, 200), 0.17, 0.001, 'left ear back'); near(part(ctx.L, 20, 24, 603), 0.0255, 0.001, 'undertone back'); assert.ok(part(ctx.L, 20, 24, beat) < 1e-5, 'vest gone');
  assert.ok(corners(ctx.L, 1, 300, 5) < (0.17 * 300 ** 2 + 0.0255 * 603 ** 2 + 0.08 * 90 ** 2) / 300 ** 2 * 1.05, 'no corner in the left ear');
  assert.ok(corners(ctx.R, 1, 300, 5) < (0.17 * (300 + beat) ** 2 + 0.0255 * 603 ** 2 + 0.08 * 90 ** 2) / 300 ** 2 * 1.05, 'nor in the right');
});

await test('the ears keep the tone between them all through the glide, also for a tone that starts on the way', async () => {
  const { d, ctx } = await make();
  d.playFrequency(tone(174)); await settle(); ctx.advance(6);
  d.setVestOn(true); ctx.advance(1); d.playFrequency(tone(285)); await settle(); ctx.advance(0.1);
  for (let i = 0; i < 30; i++) { const [l, old, fresh] = ctx._sines.map((n) => n._hz); near(old - l, 174, 0.02, 'old tone'); near(fresh - l, 285, 0.02, 'new tone'); ctx.advance(0.1); }
  near(ctx._sines[0]._hz, 300, 1e-3, 'arrived'); ctx.advance(4);
  near(part(ctx.R, 11, 14, 585), 0.136, 0.002, 'new tone in the right ear'); assert.ok(part(ctx.R, 11, 14, 474) < 1e-5, 'old one gone');
  assert.ok(corners(ctx.R, 1, 300, 5) < 0.17 * (474 ** 2 + 585 ** 2) / 300 ** 2, 'and no corner on the way');
});

await test('"no tone needed" quiets the tone and not the vest; Stop quiets everything within 3 s', async () => {
  const { d, ctx } = await make();
  d.setVestOn(true); d.playFrequency(tone(528)); await settle(); d.vest.setMode('flow'); run(ctx, d.vest, 8);
  d._onPrescription({ action: 'stop' }); await settle(); run(ctx, d.vest, 8);
  assert.ok(part(ctx.L, 12, 16, 300) < 1e-5, 'the tone is gone'); noGap(ctx.L, 11.5, 16, 0.19 * VEST_LEVEL); assert.equal(d.vest.now.mode, 'flow');
  const then = peak(ctx.L, 15, 16); d.stopPlayback(); run(ctx, d.vest, 5);
  assert.ok(peak(ctx.L, 19.01, 21) === 0 && d.vest.now.mode === 'off'); assert.ok(peak(ctx.L, 16, 19) <= Math.max(then, VEST_LEVEL));
});

await test('Ease off, a softer level: down in 3 s, no corner, and never over 1', () => {
  const { ctx, v } = voice();
  v.setMode('hug'); run(ctx, v, 6); v.setLevel(0.5); run(ctx, v, 6);
  near(peak(ctx.L, 9.2, 12), VEST_LEVEL / 2, 5e-4, 'softer'); near(v.now.level, 0.5, 1e-6, 'level told'); assert.ok(corners(ctx.L, VEST_LEVEL, 101.5) < 1.1);
  for (const x of [5, 1.0001]) { v.setLevel(x); run(ctx, v, 4); near(v.now.level, 1, 1e-6, 'never over 1'); }
  for (const x of [-1, NaN, undefined]) { v.setLevel(x); run(ctx, v, 4); assert.equal(v.now.level, 0); }
});

await test('the Heartbeat button: the vest makes room and comes back by itself', async () => {
  const { d, ctx } = await make();
  d.setVestOn(true); d.vest.setMode('tone'); run(ctx, d.vest, 8);
  assert.equal(d.heartbeatPlaying, false); d.playHeartbeat(); await settle(); assert.ok(d.heartbeatPlaying); run(ctx, d.vest, 4); assert.ok(d.heartbeatPlaying); run(ctx, d.vest, 8); assert.equal(d.heartbeatPlaying, false);
  assert.ok(rms(ctx.L, 9.75, 9.85) < 1e-6, 'silent between two thumps'); near(peak(ctx.L, 8.8, 9.2), VEST_LEVEL, 0.002, 'as strong as Hug');
  assert.ok(peak(ctx.L, 17, 20) > 0.6 * VEST_LEVEL, 'the vest is back'); assert.ok(Math.max(peak(ctx.L, 0, 20), peak(ctx.R, 0, 20)) < KNEE);
});

await test('the closing heartbeat after Hug: the vest is silent first, the pulses are round, and it starts at Hug\'s pace', async () => {
  const { d, ctx } = await make();
  d.setVestOn(true); d.playFrequency(tone(528)); await settle(); d.vest.setMode('hug'); d.vest.setPace(50); run(ctx, d.vest, 10);
  d._onPrescription({ action: 'heartbeat' }); await settle(); d.vest.setMode('hug'); run(ctx, d.vest, 9); // even if the loop is a second late
  const hits = [13.05, 14.25, 14.25 + 1.2 * Math.PI / Math.E];
  hits.forEach((t, i) => { near(read(ctx.L, t + 0.125, 0.03).level, VEST_LEVEL / Math.PI ** (i / 2), 0.002, `beat ${i + 1}`); near(read(ctx.L, t + 0.39, 0.03).level / read(ctx.L, t + 0.125, 0.03).level, 0.6, 0.02, 'dub'); });
  assert.ok(rms(ctx.L, 13.7, 14.2) < 1e-6, 'nothing between the beats'); near(read(ctx.L, 13.175, 0.1).hz, 66, 0.7, 'pitch');
  // Eased off in the session: the last heartbeat is no stronger than that.
  const e = await make(); e.d.setVestOn(true); e.d.vest.setMode('hug'); e.d.vest.setLevel(0.6); run(e.ctx, e.d.vest, 6); e.d.playHeartbeat(true); await settle(); run(e.ctx, e.d.vest, 6); near(peak(e.ctx.L, 9, 9.5), 0.6 * VEST_LEVEL, 0.002, 'eased off');
  // With the vest off it is the heartbeat of before: once a second, with its flat top.
  const o = await make(); o.ctx.advance(2); o.d.playHeartbeat(true); await settle(); o.ctx.advance(5); near(peak(o.ctx.L, 3.05, 3.2), 0.17 * 0.5642, 0.002, 'second beat'); near(rms(o.ctx.L, 2.08, 2.16), 0.12, 0.004, 'flat top');
});

console.log(`\n${failures ? '✗' : '✓'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
