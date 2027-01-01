// What is saved, what is drawn and what the app says about itself.
//
// Run: node tests/saved-and-shown.test.mjs

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const { EventBus } = await import('../src/streams/event-bus.js');
const { SessionRecorder } = await import('../src/recording/session-recorder.js');
const { generateReport } = await import('../src/recording/session-report.js');
const { buildTaggerExport } = await import('../src/recording/tagger-export.js');

let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const file = (p) => new URL('../src/' + p, import.meta.url);
const read = (p) => readFileSync(file(p), 'utf8');

// A clock that moves one second at a time.
let now = 0; performance.now = () => now;
function record(vectors) {
  const bus = new EventBus(), r = new SessionRecorder(bus, 'made-up', 'someone');
  now = 1000; r.start();
  for (const v of vectors) { now += 1000; bus.publish('Aetheria_Coherence', v); }
  r.stop();
  return r.toJSON();
}
const none = { tcs: null, gut: null, heart: null, head: null, triunePLV: null, harmonicLock: null, deficit: 'NONE', lead: 'NONE', parts: 0 };
const some = (tcs) => ({ ...none, tcs, gut: 0.5, heart: 0.6, head: null, parts: 2, lead: 'HEART' });

console.log('\nSaved sessions:');

await test('a value that was not measured is saved as nothing, not as 0', () => {
  const c = record([none, some(40)]).streams.coherence;
  assert.equal(c[0].tcs, null); assert.equal(c[0].gut, null); assert.equal(c[1].head, null); assert.equal(c[1].parts, 2);
});
await test('unmeasured seconds do not pull down the average or the final score', () => {
  const s = record([none, none, some(40), some(50), none]);
  s.metadata.endTime = new Date(new Date(s.metadata.startTime).getTime() + 5000).toISOString();
  const t = buildTaggerExport(s).summary, r = generateReport(s);
  assert.equal(t.mean_tcs, 45); assert.equal(r.finalTcs, 50); assert.equal(r.peakTcs, 50);
});
await test('a total made of one part is not compared with totals made of three', () => {
  const one = { ...none, tcs: 100, head: 0.9, parts: 1 }, all = (tcs) => ({ ...some(tcs), head: 0.6, parts: 3 });
  const s = record([one, one, one, ...Array.from({ length: 12 }, () => all(58)), all(65), all(57)]), r = generateReport(s);
  assert.equal(r.peakTcs, 65); assert.equal(r.baselineTcs, 58); assert.equal(r.finalTcs, 57); assert.equal(buildTaggerExport(s).summary.peak_tcs, 65);
});
await test('a sensor lost early for good: the report is about the session, not about its first minutes', () => {
  const all = (tcs) => ({ ...some(tcs), head: 0.3, parts: 3 }), rest = Array.from({ length: 200 }, (_, i) => some(20 + i * 0.3));
  const s = record([...Array.from({ length: 40 }, () => all(9)), all(14), ...rest]), r = generateReport(s);
  assert.equal(r.baselineTcs.toFixed(1), '21.4'); assert.ok(r.finalTcs > 79 && r.peakTcs > 79, `${r.finalTcs}, ${r.peakTcs}`); assert.ok(buildTaggerExport(s).summary.mean_tcs > 45);
});
await test('a file says which scale its scores are on, and an old file still opens as scale 1', () => {
  const s = record([some(40), some(41)]);
  assert.equal(s.metadata.scoreVersion, 2);
  assert.equal(buildTaggerExport(s).summary.score_version, 2);
  delete s.metadata.scoreVersion; delete s.metadata.endReason; delete s.metadata.holds;
  for (const c of s.streams.coherence) { delete c.parts; c.plv = 0.4; }
  assert.equal(buildTaggerExport(s).summary.score_version, 1);
  assert.equal(generateReport(s).scoreVersion, 1);
});
await test('a file says which range set the length of the session, or that none did', () => {
  const bus = new EventBus(), r = new SessionRecorder(bus, 'made-up', 'someone');
  r.start();
  assert.equal(r.toJSON().metadata.lengthRange, null);
  bus.publish('Aetheria_State', { type: 'length', range: 'GUT' });
  r.stop();
  assert.equal(r.toJSON().metadata.lengthRange, 'GUT');
});
await test('a session cut short is put back together with its real length', async () => {
  const { assemble } = await import('../src/recording/session-store.js');
  const start = '2030-01-01T10:00:00.000Z';
  const s = assemble({ sessionId: 'x', startTime: start, endTime: null, scoreVersion: 2 }, [
    { rows: { coherence: [{ t: 1, tcs: 40 }, { t: 2, tcs: 41 }], rr: [{ t: 0.9, rr: 900 }] } },
    { rows: { coherence: [{ t: 3, tcs: null }], rr: [{ t: 125, rr: 905 }] } },
  ]);
  assert.deepEqual(s.streams.coherence.map((c) => c.t), [1, 2, 3]);
  assert.equal(new Date(s.metadata.endTime) - new Date(start), 125000);
  assert.ok(s.metadata.endReason); assert.deepEqual(s.streams.bcs, []);
  assert.ok(generateReport(s).durationSec >= 2);
});
await test('a session still running in another window is left alone, one that was cut short is offered', async () => {
  const { SessionStore } = await import('../src/recording/session-store.js');
  const held = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: {
    request: async (name, run) => { held.push({ name }); await run(); held.splice(held.findIndex((l) => l.name === name), 1); },
    query: async () => ({ held: [...held] }),
  } } });
  const answer = (result) => { const q = { result }; queueMicrotask(() => q.onsuccess()); return q; };
  const list = ['running', 'cut short'].map((id, i) => ({ id, savedAt: 9 - i, metadata: { sessionId: id } }));
  const objects = { sessions: { getAll: () => answer(list) }, rows: { index: () => ({ getAll: () => answer([]) }) } };
  const store = new SessionStore(); store._db = { transaction: () => ({ objectStore: (n) => objects[n] }) };
  const other = new SessionStore(); other._claim('running');
  assert.equal((await store.latest()).metadata.sessionId, 'cut short');
  other._recorder = null; other.save = async () => true; await other.finish(); // its end card is still open
  assert.equal((await store.latest()).metadata.sessionId, 'cut short');
  other._letGo(); await new Promise((r) => setImmediate(r)); // closed or crashed: the browser lets go
  assert.equal((await store.latest()).metadata.sessionId, 'running');
});

console.log('\nPulse and oxygen graphs:');

await test('each new stretch replaces the line: one wave, in order, at its true speed', async () => {
  const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : () => ({ width: 0 })), set: (o, k, v) => { o[k] = v; return true; } });
  const el = () => ({ style: {}, classList: { add() {} }, appendChild() {}, getContext: () => ctx, getBoundingClientRect: () => ({ width: 1e6, height: 100 }) });
  globalThis.document = { createElement: el }; globalThis.window = { devicePixelRatio: 1 }; globalThis.requestAnimationFrame = () => 0;
  const { SignalPanel } = await import('../src/viz/signal-panel.js');
  const { MuseAthena } = await import('../src/sensors/muse-athena.js');
  const bus = new EventBus(), panel = new SignalPanel(bus, el()), muse = new MuseAthena(bus);
  panel.init();
  // The headband hands over the last 30 s, 64 values a second, five times a second.
  const pulse = (t) => Math.sin(2 * Math.PI * 1.2 * t), oxygen = (t) => Math.sin(2 * Math.PI * 0.05 * t);
  const last30 = (f) => Array.from({ length: 1920 }, (_, i) => f(now / 1000 - (1919 - i) / 64));
  for (now = 100000; now <= 110000; now += 200) {
    muse._onPPG({ bvp: last30(pulse), sqi: 1, heartRate: 72 });
    const hbo = last30(oxygen);
    muse._onFNIRS({ LO: { hbo, hbr: hbo.map((v) => -v), hbdiff: hbo.map((v) => 2 * v), sqi: 1, lastHbO: hbo[1919], lastHbR: -hbo[1919], lastHbDiff: 0 } });
  }
  const end = 110;
  for (const [title, f, sec] of [['PPG', pulse, 5], ['fNIRS', oxygen, 25]]) {
    const { plot } = panel._plots.find((p) => p.config.title.startsWith(title));
    const { data, timestamps: t } = plot._getVisibleSamples(plot._series[0], end - sec, end);
    assert.ok(t.length > 0.9 * sec * 64, `${title}: ${t.length} points in ${sec} s`);
    for (let i = 1; i < t.length; i++) assert.ok(t[i] > t[i - 1], `${title}: the line runs back on itself`);
    let off = 0; for (let i = 0; i < t.length; i++) off = Math.max(off, Math.abs(data[i] - f(t[i])));
    assert.ok(off < 0.1, `${title}: up to ${off.toFixed(2)} away from the true wave`);
  }
});

console.log('\nWords and offline use:');

await test('every file of the app is on the offline list, and every file on it exists', () => {
  const sw = read('service-worker.js');
  const listed = [...sw.slice(sw.indexOf('APP_SHELL'), sw.indexOf('];')).matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]);
  const real = readdirSync(file('.'), { recursive: true }).map((p) => String(p).replaceAll('\\', '/')).filter((p) => /\.(js|json|webmanifest)$/.test(p) && p !== 'service-worker.js');
  assert.deepEqual(real.filter((p) => !listed.includes(p)), [], 'not on the list');
  assert.deepEqual(listed.filter((p) => !existsSync(file(p))), [], 'on the list but not there');
});
await test('the page names the right headband, offers to stop, and lists who should not use it', () => {
  const page = read('index.html');
  assert.ok(!/Gen\s*2/i.test(page)); assert.ok(/Muse S Athena/.test(page));
  assert.ok(!/dopamine/i.test(page)); assert.ok(!/don.t stop/i.test(page)); assert.ok(/stop whenever you want/.test(page), 'stop whenever you want');
  assert.ok(!/subtle pulsing/i.test(page));
  const not = page.slice(page.indexOf('Please do not use this tool if you'), page.indexOf('How we handle your data'));
  assert.ok(/concussion or brain injury/.test(not), 'brain injury'); assert.ok(/sensitive to sound/.test(not), 'sound');
});
await test('a device that asks for less motion gets it', () => assert.ok(/prefers-reduced-motion: reduce/.test(read('index.html'))));

await test('the arrival card says what its own numbers say', () => {
  const src = read('main.js'), cut = (from) => { const at = src.indexOf(from); let i = src.indexOf('{', at), n = 0; do { if (src[i] === '{') n++; else if (src[i] === '}') n--; i++; } while (n); return src.slice(at, i); };
  const card = (means, classification) => {
    const els = {}, el = (id) => els[id] ??= { textContent: '', value: '', classList: { remove() {}, add() {} }, parentNode: { classList: { add() {} } } };
    const app = { _baselineStats: Object.fromEntries(Object.entries(means).map(([k, mean]) => [k, { mean }])) };
    new Function('document', 'app', `${cut('const CLASSIFICATION_COPY = {')};\n${cut('function showArrivalSummary(')}\nreturn showArrivalSummary;`)({ getElementById: el }, app)(classification);
    return `${els['as-measured'].textContent} ${els['as-tagline'].textContent} ${els['as-protocol'].textContent}`;
  };
  assert.match(card({ HEAD: 0.76 }, 'mixed'), /HEAD 76%.*already high.*nothing to add/);
  assert.match(card({ HEAD: 0.6 }, 'mixed'), /HEAD 60%.*in the middle.*tones for the part/);
  assert.match(card({ HEAD: 0.2 }, 'dysregulated'), /HEAD 20%.*is low.*tones for the part/);
  assert.match(card({ GUT: 0.8, HEART: 0.9, HEAD: 0.75 }, 'mixed'), /already high/);
  assert.match(card({ HEAD: 0.9 }, 'regulated_stable'), /calm and steady/);
});

console.log(`\n${failures ? '✗' : '✓'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
