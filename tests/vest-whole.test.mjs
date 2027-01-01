// The whole chain at once, on the made-up clock: strap bytes -> beats -> features -> scores -> engine, the vest
// controller and its loop, the sound planned by the real delivery, and back into the made-up person, who feels what the
// sound really does. Nothing in between is a stand-in but the sound card: it keeps the time and plays nothing.
//
// Run: node tests/vest-whole.test.mjs            all sessions, each in a process of its own
//      node tests/vest-whole.test.mjs "hug" say  one session, with everything it said

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { makeLab } from './lab-sim.mjs';
import { FakeAudio } from './fake-audio.mjs';
import { makePerson, packetBytes } from './person.mjs';
import { PolarH10 } from '../src/sensors/polar-h10.js';
import { DeliveryCoordinator } from '../src/delivery/delivery-coordinator.js';
import { VestController } from '../src/vest/vest-controller.js';
import { SessionRecorder } from '../src/recording/session-recorder.js';
import { vestReport, vestSentences } from '../src/recording/session-report.js';
import { buildTaggerExport } from '../src/recording/tagger-export.js';

const NEVER = 1e9;
// vest: [from which second of the session, mode]
const CASES = {
  flow: { vest: [[-10, 'flow']] },
  hug: { vest: [[-10, 'hug']] },
  'hug, the strap counts every thump': { vest: [[-10, 'hug']], person: { strap: { countsThumps: 1 } } },
  'hug, the strap counts half the thumps and misses beats': { vest: [[-10, 'hug']], seed: 4, person: { strap: { countsThumps: 0.5, hidesBeats: 0.3 } } },
  'flow, the strap drops out': { vest: [[-10, 'flow']], person: { strap: { gone: [[420, 560]] } } },
  'hug, the strap drops out': { vest: [[-10, 'hug']], person: { strap: { gone: [[420, 560]], loose: [[800, 900]] } } },
  'flow, headband only': { vest: [[-10, 'flow']], strapOn: false },
  'hug, headband only': { vest: [[-10, 'hug']], strapOn: false },
  'flow, strap only': { vest: [[-10, 'flow']], eeg: false },
  'flow, then hug': { vest: [[-10, 'flow'], [600, 'hug']] },
  'hug, then flow': { vest: [[-10, 'hug'], [600, 'flow']] },
  'flow, then off': { vest: [[-10, 'flow'], [500, 'off']] },
  'off, then hug, then tone': { vest: [[400, 'hug'], [800, 'tone']] },
  'flow, eased off twice': { vest: [[-10, 'flow']], ease: [500, 700] },
  'hug, eased off, stopped by hand': { vest: [[-10, 'hug']], ease: [400], stopAt: 800 },
  'flow, does not follow': { vest: [[-10, 'flow']], seed: 6, person: { follows: 0 } },
  'flow, goes along three times': { vest: [[-10, 'flow']], seed: 6, person: { stretches: [[420, 510], [680, 770], [940, 1030]] } },
  'flow, goes slower by themselves for two minutes': { vest: [[-10, 'flow']], seed: 2, person: { swing: 200, slower: [[720, 840, 4]] } },
  tone: { vest: [[-10, 'tone']] },
  off: { vest: [] },
};

/** The sound card: the clock of the sound runs with the made-up clock, and nothing is worked out. */
class SoundCard extends FakeAudio {
  get currentTime() { return performance.now() / 1000 - (this._from ??= performance.now() / 1000); }
  set currentTime(_) {}
  get wall() { return performance.now() / 1000; }
  set wall(_) {}
  /** Voices that have come to their end go away. */
  sweep() { for (const n of this.nodes) if (n._to <= this.currentTime && !n._done) { n._done = true; n.onended?.(); } this.nodes = this.nodes.filter((n) => !(n._done && !n.in.length)); }
}

if (process.argv[2]) {
  const { vest, seed = 1, person = {}, eeg = { alpha: 7 }, strapOn = true, ease = [], stopAt = NEVER } = CASES[process.argv[2]];
  globalThis.window = { AudioContext: SoundCard };
  const lab = await makeLab(), p = makePerson({ seed, ...person, strap: { ...person.strap } });
  const plan = [...vest], presses = [...ease], log = [], told = [], rows = [];
  let T0 = null, h10, rec, delivery, ctl, pol = null, clock = 0, last = null, spoke = '';
  const s = await lab.run({ slowly: true, eeg, seed, secs: 1900, before: 20, on: (t, ctx) => {
    clock = t; pol = ctx.pol;
    if (T0 === null) {
      T0 = performance.now() / 1000;
      h10 = new PolarH10(ctx.bus); rec = new SessionRecorder(ctx.bus, 'made-up', 'someone'); rec.start();
      delivery = new DeliveryCoordinator(ctx.bus, lab.config); delivery.start();
      ctl = new VestController({ bus: ctx.bus, delivery });
      delivery.init();
      ctx.bus.subscribe('Aetheria_Vest', (v) => { // as main.js does
        pol?.setVest({ on: ctl.mode !== 'off', leads: v.voice === 'flow' || v.voice === 'hug' });
        last = v;
        if (v.line !== spoke) { spoke = v.line; told.push([+clock.toFixed(0), v.state, v.pace && +v.pace.toFixed(1), v.line]); }
      });
      ctx.bus.subscribe('Aetheria_State', (x) => { if (x.type === 'session_info' && x.line && x.line !== log.at(-1)?.[1]) log.push([+clock.toFixed(0), x.line]); });
      ctx.bus.subscribe('Aetheria_State', (x) => { if (x.type === 'session_complete') delivery.stopPlayback(); });
    }
    while (plan.length && t >= plan[0][0]) { const m = plan.shift()[1]; ctl.setMode(m); pol?.setVest({ on: m !== 'off', leads: last?.voice === m && m !== 'tone' }); }
    while (presses.length && t >= presses[0]) { presses.shift(); ctl.easeOff(); }
    if (t >= stopAt && pol && pol.state !== 'COMPLETE') { pol.stop(); delivery.stopPlayback(); }

    // The person has lived the second that has just gone by, with what the vest did in it.
    delivery._audioCtx.sweep();
    const v = delivery.vest, n = v.now, from = T0 - 1 + p.t, round = v._parts.at(-1)?.rounds.findLast((r) => r.start <= delivery._audioCtx.currentTime), pace = n.mode === 'flow' && round ? 60 / round.sec : 0;
    const thumps = v.thumps(from - 1e-6).filter((x) => x < from + 1);
    const lived = p.second({ mode: n.mode === 'tone' ? 'off' : n.mode, level: n.level, pace, phase: ((n.phase - pace / 60) % 1 + 1) % 1, thumps: thumps.map((x) => x - from + p.t) });
    if (strapOn) for (const k of lived.packets) h10._parseHR(packetBytes(k));
    if (ctl.mode === 'off') last = null;
    const c = ctx.ce.latest, heard = lived.packets.reduce((k, x) => k + x.rr.length, 0);
    rows.push({ t: Math.round(t), state: pol?.state ?? '-', plan: last?.voice ?? 'off', why: last?.reason ?? null, voice: n.mode, sounding: v.sounding, level: n.level, pace: last?.pace ?? null, breath: pace, thumps: thumps.map((x) => +(x - T0).toFixed(3)),
      heart: lived.truth.rate, going: lived.truth.going, extra: heard - lived.truth.beats.length, withVest: last?.seen.withVest ?? null, apart: !!last?.seen.apart, HEART: c?.heart ?? null, GUT: c?.gut ?? null, trusted: last?.heartTrusted !== false, strapHears: last?.seen.strapHearsVest ?? false });
  } });
  ctl.stop(); rec.stop();
  const file = rec.toJSON();
  const out = { told, log, rows, range: s.pol._lengthRange ?? null, states: s.states, tones: s.tones, bcs: s.bcs.map((b) => [+b.t.toFixed(0), b.bcs]),
    saved: file.streams.vest ? { rows: file.streams.vest.length, thumps: file.streams.vest.flatMap((r) => r.thumps).length, first: file.streams.vest[0] } : null,
    devices: [...new Set(file.streams.haptic.filter((h) => h.action === 'play').map((h) => h.transducer_id))], carriers: [...new Set(file.streams.audio.filter((a) => a.action === 'play').map((a) => a.carrier_base_hz))],
    meta: file.metadata.vest ?? null, report: vestReport(file), wave: buildTaggerExport(file).vest?.wave_seconds ?? null, said: vestSentences(vestReport(file)) };
  if (process.argv[3]) {
    for (const [t, ...x] of [...told.map(([t, ...x]) => [t, 'VEST', ...x]), ...log.map(([t, l]) => [t, 'LAB ', l]), ...s.states.map((x) => [x.t, 'STATE', x.to, x.reason])].sort((a, b) => a[0] - b[0])) console.log(String(Math.round(t)).padStart(5), ...x);
    console.log('END ', out.said.join(' ')); process.exit(0);
  }
  process.stdout.write('\n#' + JSON.stringify(out) + '\n', () => process.exit(0));
  await new Promise(() => {});
}

const names = Object.keys(CASES), R = {}, queue = [...names];
await Promise.all(Array.from({ length: Math.max(2, Math.min(8, availableParallelism() - 2)) }, async () => {
  for (let name; (name = queue.shift());) {
    R[name] = await new Promise((resolve) => {
      let out = '';
      const c = spawn(process.execPath, [fileURLToPath(import.meta.url), name], { stdio: ['ignore', 'pipe', 'inherit'] });
      c.stdout.on('data', (d) => { out += d; });
      c.on('close', () => { const at = out.lastIndexOf('\n#'); resolve(at < 0 ? null : JSON.parse(out.slice(at + 2))); });
    });
  }
}));

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const WINDOW = 64, AFTER = 95, CHOOSING = ['ASSESS', 'PRESCRIBE', 'ENTRAIN', 'EVALUATE'];
const LED = ['flow', 'hug'], leads = (x) => LED.includes(x.voice);
const at = (r, state) => r.states.find((s) => s.to === state)?.t ?? null;
const lasted = (rows, of) => rows.filter(of).length; // one row a second
const say = (r) => r.told.map((x) => x.at(-1));
/** Seconds in which HEART was shown while more than a tenth of the last minute's beats were thumps. */
const shownWrong = (r) => r.rows.filter((x, i) => x.HEART !== null && r.rows.slice(Math.max(0, i - WINDOW), i + 1).reduce((s, y) => s + Math.max(0, y.extra), 0) > 7).length;

console.log('\nHow each session went:');
for (const n of names) {
  const r = R[n], up = r.rows.filter((x) => x.voice === 'hug').map((x) => x.pace / x.heart);
  console.log(`  ${n.padEnd(56)} Flow ${String(lasted(r.rows, (x) => x.voice === 'flow')).padStart(4)} s, Hug ${String(up.length).padStart(4)} s${up.length ? ` at ${Math.min(...up).toFixed(2)} to ${Math.max(...up).toFixed(2)} of the heart` : ''}; HEART shown wrong for ${shownWrong(r)} s; ends ${Math.round(at(r, 'COMPLETE'))}`);
}

console.log('\nEvery session:');
const withVest = names.filter((n) => n !== 'off');
test('the quiet start and the closing are silent, and after the end nothing sounds', () => {
  for (const n of withVest) {
    const r = R[n], close = at(r, 'CLOSING') ?? at(r, 'COMPLETE');
    for (const x of r.rows) {
      if (x.t < 0 || ['STARTUP', 'BASELINE'].includes(x.state)) assert.ok(!x.sounding, `${n}: sounds at ${x.t}`);
      if (x.t > close + 5) assert.ok(!x.sounding && !x.thumps.length, `${n}: sounds at ${x.t}, closing began at ${close}`);
    }
  }
});
test('what the loop says is what the vest plays', () => {
  for (const n of withVest) {
    const wrong = R[n].rows.filter((x) => x.plan !== x.voice);
    assert.ok(wrong.length <= 4, `${n}: ${JSON.stringify(wrong.slice(0, 2))}`); // where a second of one meets a second of the other
  }
});
test('Hug thumps at its own pace, without a gap or a double, and is silent while it listens', () => {
  for (const n of names.filter((k) => R[k].rows.some((x) => x.voice === 'hug'))) {
    const r = R[n], all = r.rows.flatMap((x) => x.thumps.map((t) => ({ t, x })));
    for (let i = 1; i < all.length; i++) {
      const gap = all[i].t - all[i - 1].t;
      if (gap < 5 && all[i].x.plan === 'hug') assert.ok(Math.abs(60 / gap - all[i].x.pace) < 0.6, `${n}: ${(60 / gap).toFixed(1)} a minute at ${all[i].x.t}, should be ${all[i].x.pace}`);
    }
    for (let i = 6; i < r.rows.length; i++) if (r.rows.slice(i - 6, i + 1).every((x) => x.plan !== 'hug')) assert.equal(r.rows[i].thumps.length, 0, `${n}: a thump at ${r.rows[i].t}`);
  }
});
test('Hug is never faster than it was, never under 40, and stays well under the heart', () => {
  for (const n of names) {
    const hug = R[n].rows.filter((x) => x.plan === 'hug');
    hug.forEach((x, i) => assert.ok(!i || x.pace <= hug[i - 1].pace + 0.001, `${n}: up at ${x.t}`));
    assert.ok(hug.every((x) => x.pace >= 40), n);
    assert.ok(lasted(hug, (x) => x.pace > 0.9 * x.heart) <= 3, `${n}: ${lasted(hug, (x) => x.pace > 0.9 * x.heart)} s over 0.9`);
  }
});
test('the sound never goes over what the person had', () => { for (const n of names) assert.ok(R[n].rows.every((x) => x.level <= 1 + 1e-9), n); });
test('the recording has one row a second, every thump and the vest\'s name', () => {
  for (const n of withVest) {
    const r = R[n], thumps = r.rows.flatMap((x) => x.thumps).length;
    assert.ok(Math.abs(r.saved.thumps - thumps) <= 1, `${n}: ${r.saved.thumps} saved of ${thumps}`);
    assert.equal(r.meta.device, 'woojer_vest_4'); assert.ok(r.devices.includes('woojer_vest_4') && r.carriers.includes(300), n);
  }
});
test('a vest that led is never praised, and the session closes at its usual length with 95 s without the vest', () => {
  for (const n of withVest) {
    const r = R[n], led = r.rows.filter((x) => leads(x) && CHOOSING.includes(x.state)).map((x) => x.t), close = r.states.find((s) => s.to === 'CLOSING');
    for (const [t, line] of r.log) if (led.some((x) => t >= x + 1 && t - x < AFTER)) assert.doesNotMatch(line, /on your own|You are (steady|already)|[Gg]oal|held|best level/, `${n} at ${t}`);
    if (!close || close.t - Math.max(-NEVER, ...led) > AFTER) continue;
    assert.match(close.reason, /^Time to close/, n); assert.ok(at(r, 'COMPLETE') - close.t >= AFTER - 0.01, n);
  }
});
test('nothing is said that the Lab cannot know', () => {
  for (const n of names) for (const line of [...say(R[n]), ...R[n].said, ...R[n].log.map((l) => l[1])]) {
    assert.doesNotMatch(line, /slows? your heart|heal|synchroni|entrain|best pace|resonance|you are breathing|it is safe|undefined|null|NaN/i, `${n}: ${line}`);
  }
});

console.log('\nFlow:');
test('it comes down to 6 a minute and stays, the person goes along, and HEART rises while it leads', () => {
  for (const n of ['flow', 'flow, strap only']) {
    const r = R[n], rep = r.report;
    assert.equal(r.rows.filter((x) => x.plan === 'flow').at(-1).pace, 6); assert.ok(r.rows.filter((x) => x.plan === 'flow').every((x) => x.pace >= 6));
    assert.ok(lasted(r.rows, (x) => x.going) > 800, n);
    assert.ok(rep.whileLed.heart > rep.quietStart.heart + 0.3 && rep.after.heart !== null, JSON.stringify(rep));
    assert.match(r.said.join(' '), /^While the vest led: HEART \d+%\. In your quiet start: \d+%\. After the vest stopped: \d+%\. Slow breathing raises HEART and GUT by itself\. Your heart\u2019s wave went with the vest for about \d+ of \d+ minutes\.$/);
  }
});
test('the voice breathes at the pace the loop gives it, from the next breath on', () => {
  for (const x of R.flow.rows.filter((y, i, a) => y.plan === 'flow' && a[i - 20]?.plan === 'flow')) assert.ok(Math.abs(x.breath - x.pace) < 0.35, `${x.breath.toFixed(2)} at ${x.t}, should be ${x.pace.toFixed(2)}`);
});
test('someone whose heart does not show the vest\u2019s pace is told so in kind words, and it stops slowing down', () => {
  const r = R['flow, does not follow'];
  assert.ok(say(r).includes('Your heart\u2019s wave does not show the vest\u2019s pace just now. That is fine. It stays at this pace.'), say(r).join(' | '));
  assert.ok(!r.rows.some((x) => x.going)); assert.ok(r.rows.filter((x) => x.plan === 'flow').at(-1).pace > 6);
});
test('the heart goes with the vest: panel, record, end card and export say the same, for the same seconds', () => {
  for (const n of names.filter((k) => R[k].rows.some((x) => x.withVest !== null))) {
    const r = R[n], secs = (w) => lasted(r.rows, (x) => x.plan === 'flow' && x.withVest === w), apart = lasted(r.rows, (x) => x.plan === 'flow' && x.apart);
    assert.ok(Math.abs(r.report.wave.withSec - secs(true)) <= 3 && Math.abs(r.report.wave.comparedSec - secs(true) - secs(false) - apart) <= 3, `${n}: ${JSON.stringify(r.report.wave)}, rows ${secs(true)}, ${secs(false)} and ${apart}`);
    assert.deepEqual(r.wave, { with_vest: r.report.wave.withSec, compared: r.report.wave.comparedSec }, n);
    assert.equal(say(r).some((l) => l.startsWith('Your heart\u2019s wave goes with the vest.')), secs(true) > 0, n); assert.equal(say(r).some((l) => /^Your heart\u2019s wave (does not show|is slower than the vest)/.test(l) && !l.includes('The vest follows you')), secs(false) > 0, n);
  }
  const all = (n) => R[n].report.wave; assert.ok(all('flow').withSec > 0.9 * all('flow').comparedSec && all('flow').comparedSec > 800); assert.ok(all('flow, does not follow').withSec < 0.1 * all('flow, does not follow').comparedSec);
});
test('someone who goes along for a minute and more, three times, is told so each time, also after the vest has stopped slowing down', () => {
  const r = R['flow, goes along three times'], told = r.told.filter((x) => x[3].startsWith('Your heart\u2019s wave goes with the vest.')).map((x) => x[0]);
  for (const [a, b] of CASES['flow, goes along three times'].person.stretches) assert.ok(told.some((t) => t > a - 20 && t < b + 40), `${a}: ${told}`); // the person's clock runs 20 s ahead
  assert.ok(r.rows.filter((x) => x.withVest).length < 500); assert.match(r.said.join(' '), /wave went with the vest for about [4-8] of 1\d minutes\.$/);
});
test('someone who goes slower by themselves: the vest follows, then comes back up and leads on, and the end card says so', () => {
  const r = R['flow, goes slower by themselves for two minutes'], flow = r.rows.filter((x) => x.plan === 'flow'), F = flow.filter((x) => x.why.startsWith('following')); // the person's clock runs 20 s ahead
  assert.ok(F.length > 80 && F.length < 200, `${F.length} s`); assert.ok(F[0].t > 705 && F[0].t < 760, `${F[0].t}`); assert.ok(Math.min(...flow.map((x) => x.pace)) > 3.4); assert.ok(flow.filter((x) => x.pace < 6).every((x) => x.why.startsWith('following')), 'under 6 only while it follows');
  const mid = flow.filter((x) => x.t > 775 && x.t < 815); assert.ok(mid.every((x) => Math.abs(x.breath - 4) < 0.5), `the vest itself: ${mid.map((x) => x.breath.toFixed(1))}`); assert.equal(flow.at(-1).pace, 6); assert.ok(flow.filter((x) => x.t > 900).every((x) => x.pace >= 6));
  assert.ok(say(r).some((l) => /^Your heart\u2019s wave (is slower than the vest now\. That is fine|goes with the vest)\. The vest follows you, at about (3\.[6-9]|4|4\.[0-4]) breaths a minute, 1[4-7] seconds each\.$/.test(l)), say(r).join(' | '));
  assert.match(r.said.join(' '), / When your heart\u2019s wave was slower than the vest, the vest followed it, down to about (3\.[4-9]|4|4\.[0-3]) breaths a minute\./); for (const n of names.filter((k) => k !== 'flow, goes slower by themselves for two minutes')) assert.doesNotMatch(R[n].said.join(' '), /the vest followed/, n);
});
test('the strap drops out: the pace stays, softer after a minute, and the session goes on', () => {
  const r = R['flow, the strap drops out'], gone = r.rows.filter((x) => x.why === 'strap not reading');
  assert.ok(gone.length > 100); assert.equal(new Set(gone.map((x) => x.pace)).size, 1);
  assert.ok(gone[20].level > 0.95 && Math.abs(gone.at(-1).level - 0.7) < 0.01, `${gone.at(-1).level}`);
  assert.ok(r.rows.filter((x) => x.plan === 'flow').at(-1).level > 0.95, 'back to full');
  assert.match(at(r, 'COMPLETE') ? r.states.find((s) => s.to === 'CLOSING').reason : '', /^Time to close/);
});
test('a headband only: it keeps its first pace, and no HEART is made up', () => {
  const r = R['flow, headband only'];
  assert.deepEqual([...new Set(r.rows.filter((x) => x.plan === 'flow').map((x) => x.pace))], [10]);
  assert.ok(r.rows.every((x) => x.HEART === null)); assert.deepEqual(r.said, ['HEART was not measured in this session.']);
});
test('Ease off: 2 a minute easier for good, then no pace, and softer', () => {
  const rows = R['flow, eased off twice'].rows, mid = rows.filter((x) => x.t > 510 && x.t < 695), late = rows.filter((x) => x.t > 710 && CHOOSING.includes(x.state));
  assert.ok(mid.every((x) => x.plan === 'flow' && x.pace === 8)); assert.ok(late.every((x) => x.voice === 'tone' && x.level < 0.61));
});

console.log('\nHug:');
test('a clean strap: no alarm, and it listens in silence about every five minutes', () => {
  const r = R.hug;
  assert.ok(r.rows.every((x) => x.trusted && !x.strapHears)); assert.ok(r.told.filter((x) => x[1] === 'listening').length >= 2);
  assert.match(r.said.join(' '), /^Your heart rate went from \d+ to \d+\. It usually falls when you sit still\.$/);
});
for (const n of ['hug, the strap counts every thump', 'hug, the strap counts half the thumps and misses beats']) test(`${n}: silent, then no more following, and HEART and GUT are set aside`, () => {
  const r = R[n], lines = say(r).join(' | ');
  assert.ok(lines.includes('The strap may be picking up the vest. Listening in silence.')); assert.ok(lines.includes('The strap may be counting the vest, so it no longer follows your heart.'));
  assert.ok(shownWrong(r) <= 60, `HEART was shown from counted thumps for ${shownWrong(r)} s`);
  const first = r.rows.find((x) => !x.trusted).t, hug = r.rows.filter((x) => x.t > first + 3 && x.voice === 'hug');
  assert.ok(hug.length > 200 && hug.every((x) => x.HEART === null && x.GUT === null), 'HEART while the vest beats, after the alarm');
  assert.ok(r.log.some(([, l]) => l.startsWith('HEART and GUT are not read while the vest beats, because the strap may be counting it.')));
  assert.ok(r.bcs.filter(([t]) => hug.some((x) => x.t === t)).every(([, v]) => v === null), 'a BCS made of thumps');
  assert.match(r.said.join(' '), /HEART and GUT were not read, because the strap may have been counting the vest\.$/);
  // What it says at the end about the heart is the heart's own.
  const [, a, b] = r.said[0].match(/(\d+)(?: to (\d+))?/).map(Number), truth = (t) => r.rows.find((x) => x.t === Math.round(t)).heart;
  assert.ok(Math.abs(a - truth(60)) < 5 && Math.abs((b || a) - truth(at(r, 'COMPLETE') - 30)) < 5, r.said[0]);
});
test('the strap drops out: silent after half a minute, and it beats again when the strap reads', () => {
  const r = R['hug, the strap drops out'], quiet = r.rows.filter((x) => x.why === 'strap not reading' && x.plan === 'off');
  assert.ok(quiet.length > 100); assert.ok(r.rows.some((x) => x.t > quiet.at(-1).t + 30 && x.voice === 'hug'));
});
test('a headband only: it waits in silence, says why, and nothing is claimed', () => {
  const r = R['hug, headband only'];
  assert.ok(r.rows.every((x) => !x.sounding)); assert.ok(say(r).some((l) => l.startsWith('Hug needs your heart rate, and the strap does not give it now.')));
  assert.deepEqual(r.said, ['Hug did not play in this session, so there is nothing to compare.']);
});
test('eased off: softer and it says so, and Stop ends it', () => {
  const r = R['hug, eased off, stopped by hand'];
  assert.ok(r.rows.filter((x) => x.t > 410 && x.t < 795 && x.voice === 'hug').every((x) => x.level < 0.61)); assert.ok(say(r).filter((l) => /softer/.test(l)).length >= 2);
  assert.ok(r.rows.filter((x) => x.t > 805).every((x) => !x.sounding));
});

console.log('\nA change in the middle:');
test('Flow, then Hug: first a quiet minute for the heart rate, then the beat', () => {
  const r = R['flow, then hug'], after = r.rows.filter((x) => x.t > 604), first = after.find((x) => x.voice === 'hug');
  assert.ok(first.t >= 650 && first.t <= 670, `${first.t}`); assert.ok(after.filter((x) => x.t < first.t).every((x) => !x.sounding)); assert.ok(Math.abs(first.pace / first.heart - 0.8) < 0.07);
});
test('Hug, then Flow: it swells at once, from a pace it names', () => {
  const r = R['hug, then flow'], flow = r.rows.filter((x) => x.plan === 'flow');
  assert.ok(flow[0].t <= 602 && flow[0].pace >= 8); assert.equal(flow.at(-1).pace, 6); assert.ok(r.rows.filter((x) => x.t > 605).every((x) => !x.thumps.length));
});
test('switched off: silent at once, nothing more is recorded, and 95 s later the session judges as always', () => {
  const r = R['flow, then off'];
  assert.ok(r.rows.filter((x) => x.t > 504).every((x) => !x.sounding)); assert.ok(r.saved.rows > 480 && r.saved.rows < 520);
});
test('switched on late, and from Hug to Tone', () => {
  const r = R['off, then hug, then tone'];
  assert.ok(r.rows.filter((x) => x.t < 400).every((x) => !x.sounding)); assert.equal(r.rows.find((x) => x.t === 402).voice, 'hug'); assert.equal(r.rows.find((x) => x.t === 810).voice, 'tone');
});

console.log('\nOff and Tone:');
test('Off: silent, nothing published or recorded, the old carriers and undertone', () => {
  const r = R.off;
  assert.ok(r.rows.every((x) => !x.sounding && !x.thumps.length)); assert.deepEqual([r.told, r.saved, r.meta, r.report, r.said], [[], null, null, null, []]);
  assert.deepEqual([r.devices, r.carriers], [['woojer_strap_3'], [200]]);
});
test('Tone: the engine does exactly what it does with the vest off', () => {
  assert.deepEqual(R.tone.states, R.off.states); assert.deepEqual(R.tone.tones, R.off.tones); assert.deepEqual(R.tone.log, R.off.log); assert.deepEqual(R.tone.bcs, R.off.bcs);
});

console.log(`\n${failures ? '✗' : '✓'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
