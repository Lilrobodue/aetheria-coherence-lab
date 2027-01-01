// A session with the vest: the lab must not praise what the vest does.
//
// Slow breathing raises HEART and GUT by itself. While Flow or Hug leads, and for 95 seconds after, nothing measured
// may end the session, stop the tones or be called the person's own doing. The session ends at its usual length, and
// its closing is long enough to read the body without the vest. Made-up people only, each in a process of its own.
// The vest here is a plain stand-in that says every second what the real one says.
//
// Run: node tests/vest-session.test.mjs

import assert from 'node:assert/strict';
import { PolicyEngine } from '../src/policy/state-machine.js';
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { makeLab, rng } from './lab-sim.mjs';
import { makePerson, packetBytes } from './person.mjs';
import { PolarH10 } from '../src/sensors/polar-h10.js';
import { SessionRecorder } from '../src/recording/session-recorder.js';
import { generateReport, vestReport, vestSentences } from '../src/recording/session-report.js';
import { buildTaggerExport } from '../src/recording/tagger-export.js';

const AFTER = 95, CHOOSING = ['ASSESS', 'PRESCRIBE', 'ENTRAIN', 'EVALUATE'];
const strongBrain = { alpha: 16 }, calmStart = { ownPace: 6, bestPace: 6, swing: 150, wander: 0.1, paceWander: 0.1, uneven: 0.03, drift: 10 };

const CASES = {
  'flow 1': { seed: 1 }, 'flow 4': { seed: 4, eeg: strongBrain }, 'flow 8': { seed: 8, eeg: strongBrain },
  'strap only': { seed: 2, eeg: false },
  'head low': { seed: 3, person: calmStart, eeg: { alpha: 2, beta: 4 } },
  'calm at the start': { seed: 5, person: calmStart, eeg: strongBrain },
  'switched off after ten minutes': { seed: 8, eeg: strongBrain, on: [0, 600] },
  'calm, switched off after ten minutes': { seed: 5, person: calmStart, eeg: strongBrain, on: [0, 600] },
  'switched on late': { seed: 1, on: [700, 1e9] },
  'does not follow': { seed: 6, person: { follows: 0 } },
  hug: { mode: 'hug', seed: 1 },
  'hug, the strap hears it': { mode: 'hug', seed: 2, doubt: [500, 1e9], eeg: { alpha: 4, beta: 3 } },
  'hug, a moment of doubt': { mode: 'hug', seed: 1, doubt: [500, 504] },
  'hug, the strap hears it, HEAD high': { mode: 'hug', seed: 2, doubt: [500, 1e9], eeg: strongBrain },
  'hug, the strap hears it, no headband': { mode: 'hug', seed: 2, doubt: [500, 1e9], eeg: false },
  'hug, the strap hears it, then it is switched off': { mode: 'hug', seed: 2, doubt: [400, 600], on: [0, 600] },
  'hug, strap gone for good': { mode: 'hug', seed: 2, eeg: false, person: { strap: { gone: [[1020, 1e9]] } } },
  'stopped by hand': { seed: 1, stopAt: 800 },
  'a steady hum': { mode: 'tone', seed: 1 },
  off: { mode: 'off', seed: 1 },
};

if (process.argv[2]) {
  const { mode = 'flow', seed, person = {}, eeg = { alpha: 6 }, on = [0, 1e9], doubt = [1e9, 1e9], stopAt } = CASES[process.argv[2]];
  const lab = await makeLab(), p = makePerson({ seed, ...person }), lines = [], stops = [];
  let h10 = null, rec = null, pace = person.ownPace ?? 14, phase = 0, led = 0, ledAt = null, next = 0, doubted = 0, leaked = 0, unread = 0, clock = 0;
  const s = lab.run({ eeg, seed, secs: 1900, before: 20, on: (t, { bus, pol, ce }) => {
    clock = t;
    if (!h10) {
      h10 = new PolarH10(bus); rec = new SessionRecorder(bus, 'made-up', 'someone'); rec.start();
      bus.subscribe('Aetheria_State', (x) => { if (x.type === 'session_info' && x.line) lines.push([clock, x.line]); });
      bus.subscribe('Aetheria_Prescription', (x) => { if (x.action === 'stop') stops.push(pol?.state); });
    }
    if (stopAt && pol && t >= stopAt && pol.state !== 'COMPLETE') pol.stop();
    const chosen = mode !== 'off' && t >= on[0] && t < on[1], leads = chosen && mode !== 'tone' && CHOOSING.includes(pol?.state);
    const now = performance.now() / 1000, thumps = [], trusted = !(leads && t >= doubt[0] && t < doubt[1]);
    if (leads) { led++; ledAt = t; }
    if (leads && mode === 'flow') { if (led > 30) pace = Math.max(6, pace * (1 - 0.02 * pace / 60)); phase = (phase + pace / 60) % 1; }
    if (leads && mode === 'hug') { next = Math.max(next, p.t); for (; next < p.t + 1; next += 60 / 54) thumps.push(next); }
    const began = p.t, { packets } = p.second({ mode: leads ? mode : 'off', level: leads ? 1 : 0, pace, phase, bpm: 54, thumps });
    if (chosen) bus.publish('Aetheria_Vest', { mode, voice: leads || mode === 'tone' ? mode : 'off', state: leads ? 'leading' : 'silent', pace: mode === 'flow' ? pace : 54, level: 1,
      line: '', reason: 'made up', seen: { quietRate: null, firstQuietRate: null, withVest: leads && mode === 'flow' ? true : null }, heartTrusted: trusted, phase01: phase, thumps: thumps.map((x) => x - began + now) });
    if (mode !== 'off') pol?.setVest({ on: chosen, leads });
    for (const k of packets) h10._parseHR(packetBytes(k));
    if (ce.latest?.heartTrusted === false) unread++;
    if (!trusted) { doubted++; if (ce.latest?.heart != null && t > doubt[0] + 2) leaked++; }
  } });
  const file = rec.toJSON(); rec.stop();
  file.metadata.endTime = new Date(new Date(file.metadata.startTime).getTime() + 1000 * (s.end?.t ?? 1900)).toISOString();
  process.stdout.write('\n#' + JSON.stringify({
    range: s.pol._lengthRange ?? null, lines, stops, ledAt, doubted, leaked, unread, file: process.argv[2] === 'hug' || process.argv[2] === 'off' ? file : null,
    tones: s.tones, holds: s.holds, states: s.states, classes: s.classes, vest: vestReport(file), said: vestSentences(vestReport(file)),
    closing: s.states.find((x) => x.to === 'CLOSING') ?? null, done: s.states.find((x) => x.to === 'COMPLETE') ?? null,
  }) + '\n', () => process.exit(0));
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
const PRAISE = /on your own|steady|[Gg]oal|held|best level|exhausted|destabil|[Hh]olding without/;
const USUAL = { HEAD: 900, HEART: 1200, GUT: 1800, null: 1800 };
const withVest = (r, t) => r.states.some((s) => s.to === 'CLOSING' && s.t < t) ? false : t <= r.ledAt + AFTER;

console.log('\nHow each session went:');
for (const n of names) {
  const r = R[n];
  console.log(`  ${n.padEnd(48)} ${String(r.range).padEnd(6)} closing ${r.closing?.t.toFixed(0) ?? '-'} to ${r.done?.t.toFixed(0) ?? '-'} s: ${(r.closing ?? r.done).reason.replace(/\. Closing.*/, '')}`);
}

console.log('\nFlow and Hug are never praised:');
const leads = names.filter((n) => !['off', 'a steady hum', 'stopped by hand', 'hug, strap gone for good'].includes(n));
for (const n of leads) {
  const r = R[n], whole = !/switched off/.test(n);
  test(`${n}: no "steady", "goal" or "held" while it leads and for 95 s after`, () => {
    const from = r.states.find((s) => s.to === 'ASSESS').t + 3; // what is said at the end of the quiet start is about the quiet start
    const on = CASES[n].on?.[0] ?? 0, said = r.lines.filter(([t, l]) => t > Math.max(from, on + 2) && withVest(r, t) && PRAISE.test(l) && !/^Holding for now/.test(l));
    assert.deepEqual(said.slice(0, 3), []);
    if (whole) assert.match(r.closing.reason, /^Time to close/);
  });
  test(`${n}: the closing lasts at least 95 s, and all of it is over in time`, () => {
    assert.ok(r.done.t - r.closing.t >= AFTER - 0.01, `${(r.done.t - r.closing.t).toFixed(1)} s`);
    assert.ok(r.done.t <= 1792, `${r.done.t.toFixed(0)} s`);
  });
  if (whole) test(`${n}: it ends at the usual length`, () => {
    const usual = USUAL[r.range];
    assert.ok(r.done.t >= usual - 110 && r.done.t <= usual + 90, `${r.done.t.toFixed(0)} s of ${usual}`);
  });
}
test('the log does not praise either: nobody is called calm and steady, and what a tone did is "with the vest"', () => {
  let vetoes = 0;
  for (const n of leads) for (const s of R[n].states.filter((x) => x.from === 'EVALUATE' && x.t > (CASES[n].on?.[0] ?? 0) + 2 && withVest(R[n], x.t))) {
    assert.doesNotMatch(s.reason, /Calm and steady/, n);
    if (/Slope-veto/.test(s.reason)) { vetoes++; assert.match(s.reason, /\(with the vest\)$/, n); }
  }
  assert.ok(vetoes > 3, `only ${vetoes}`);
  // Someone who came calm, in a gentle tone that is left alone for its three minutes.
  const left = (_withVest) => {
    const e = new PolicyEngine({ publish() {}, subscribe: () => () => {} }, {}, []); let said = null;
    Object.assign(e, { _classification: 'regulated_stable', _toneStart: 0, _tcsHistory: new Array(40).fill(80), _tcsAtEntry: 50, _tcsMaxInState: 80, _withVest, _transition: (to, reason) => { said = [to, reason]; } });
    e._tickEvaluate({ tcs: 80 }); return said;
  };
  assert.deepEqual(left(true), ['ENTRAIN', 'This tone is left alone for its three minutes']); assert.deepEqual(left(false), ['ENTRAIN', 'Calm and steady: this tone is left alone']);
});
test('beats that are not clear while the vest plays: it does not blame the pads', () => {
  const line = (leads) => PolicyEngine.prototype._line.call({ _holdReason: 'strap', _latestFeatures: { sensors: { strap: 'unclear' } }, _vestLeads: leads });
  assert.equal(line(true), 'The heartbeat is not clear while the vest plays. Holding until it is.'); assert.match(line(false), /Wet the pads/);
});
test('the tones of someone who needed them go on to the end', () => {
  for (const n of ['flow 1', 'flow 4', 'flow 8', 'strap only', 'hug']) {
    assert.deepEqual(R[n].stops.filter((x) => CHOOSING.includes(x)), [], n);
    assert.ok(R[n].tones.filter((x) => x.action === 'play' && x.t > 600).length >= 2, n);
  }
});
test('someone who came calm: the tone may stop, the vest may not, and it runs its usual length', () => {
  const r = R['calm at the start'];
  assert.match(r.classes[0][1], /regulated/);
  assert.ok(r.lines.some(([, l]) => l === 'No tone for now. The vest goes on.'), JSON.stringify([...new Set(r.lines.map((l) => l[1]))]));
});
test('switched off: from 95 s on it is an ordinary session again, but never "steady for the whole session"', () => {
  const r = R['calm, switched off after ten minutes'];
  assert.doesNotMatch(r.closing.reason, /whole session/);
  assert.ok(r.closing.t >= 900 && r.closing.t < 1000, `${r.closing.t}`);
  assert.ok(r.lines.some(([t, l]) => t > 600 + AFTER && /steady now|high at the last look/.test(l)), 'calm by itself, and never told');
});

console.log('\nThe strap hears the vest:');
test('HEART and GUT are not measured while it may be counting thumps', () => {
  for (const n of names.filter((x) => /hears/.test(x))) { assert.ok(R[n].doubted > 100, n); assert.equal(R[n].leaked, 0, n); }
  assert.ok(R['hug, a moment of doubt'].unread >= 64, 'the doubtful beats stay in the readings for a minute');
});
test('the end card counts every second they were not read, also the minute after', () => {
  for (const n of names.filter((x) => /hears|moment/.test(x))) assert.ok(Math.abs(R[n].vest.doubtSec - R[n].unread) <= 3, `${n}: ${R[n].vest.doubtSec}, really ${R[n].unread}`);
});
test('it holds for two minutes, goes on with the headband, says why, and never calls it a lost signal', () => {
  const r = R['hug, the strap hears it'], said = r.lines.map((l) => l[1]).join(' ');
  assert.ok(r.lines.some(([t, l]) => t < 620 && /may be counting it\. The tone stays as it is/.test(l)));
  assert.equal(r.tones.filter((x) => x.action === 'play' && x.t > 503 && x.t < 619).length, 0);
  assert.ok(/HEART and GUT are not read while the vest beats, because the strap may be counting it\. Carrying on with the headband alone/.test(said));
  for (const n of ['hug, the strap hears it', 'hug, the strap hears it, HEAD high']) assert.ok(!R[n].lines.some(([, l]) => /gone quiet|no clear heartbeat|coming and going|needs no tone/.test(l)), n);
  const later = r.tones.filter((x) => x.action === 'play' && x.t > 510 && x.t < r.closing.t - 1);
  assert.ok(later.length >= 2 && later.every((x) => x.regime === 'HEAD'), JSON.stringify(later));
});
test('without a headband it holds what plays, and closes like any session', () => {
  const r = R['hug, the strap hears it, no headband'];
  assert.equal(r.tones.filter((x) => x.action === 'play' && x.t > 510 && x.t < r.closing.t - 1).length, 0);
  assert.ok(r.lines.some(([, l]) => /may be counting it\. The tone stays as it is/.test(l)));
  assert.doesNotMatch(r.closing.reason, /[Ss]ignal/);
  assert.ok(r.said.join(' ').includes(`For ${Math.round(r.unread / 60)} minutes HEART and GUT were not read`), r.said.join(' '));
  assert.notEqual(r.vest.after.heart, null, 'a minute into the closing it is read again');
});
test('a doubt of a few seconds: a short hold, then everything goes on as it was', () => {
  const r = R['hug, a moment of doubt'], during = r.lines.filter(([t]) => t > 506 && t < 560), target = (from, to) => r.tones.filter((x) => x.action === 'play' && x.t > from && x.t < to).map((x) => x.regime);
  assert.ok(during.length > 50 && during.every(([, l]) => /^HEART and GUT are not read/.test(l)), during[0]?.[1]);
  assert.ok(target(0, 500).includes('HEART') && target(590, r.closing.t - 1).includes('HEART'));
  assert.ok(!r.lines.some(([, l]) => /headband alone/.test(l)));
});
test('switched off: HEART and GUT come back once the strap has had a minute without it', () => {
  const r = R['hug, the strap hears it, then it is switched off'], back = r.holds.find((h) => h.t > 600 && h.reason === null);
  assert.ok(r.tones.some((x) => x.action === 'play' && x.t > 660 && x.regime !== 'HEAD') || back, 'never came back');
  assert.ok(!r.lines.some(([t, l]) => t > 750 && /may be counting/.test(l)), 'still not read');
});
test('a strap that is really gone still ends the session', () => assert.match(R['hug, strap gone for good'].done.reason, /No signal for two minutes/));

console.log('\nWhat is measured, saved and said:');
test('while it led, in the quiet start and after it stopped are three different numbers', () => {
  for (const n of ['flow 1', 'flow 4', 'flow 8']) {
    const { quietStart, whileLed, after, ledSec } = R[n].vest;
    assert.ok(ledSec > 900 && whileLed.heart > quietStart.heart + 0.2 && whileLed.heart > after.heart + 0.2, JSON.stringify(R[n].vest));
    assert.ok([quietStart.hr, whileLed.hr, after.hr].every((h) => h > 45 && h < 90));
    assert.match(R[n].said.join(' '), /^While the vest led: HEART \d+%\. In your quiet start: \d+%\. After the vest stopped: \d+%\. Slow breathing raises HEART and GUT by itself\. Your heart\u2019s wave went with the vest for about \d+ of \d+ minutes\.$/);
  }
});
test('hug: the heart rate before and after, and that it usually falls anyway', () =>
  assert.match(R.hug.said.join(' '), /^Your heart rate (went from \d+ to \d+|stayed at \d+)\. It usually falls when you sit still\.$/));
test('stopped by hand: no number for after the vest, and it says so', () => {
  const r = R['stopped by hand'];
  assert.deepEqual(r.vest.after, { heart: null, gut: null, hr: null });
  assert.match(r.said.join(' '), /While the vest led: HEART \d+%.*After the vest stopped: not measured\./);
});
const part = (heart, hr = null) => ({ heart, gut: heart, hr }), none = part(null);
test('nothing measured: no number, in every mix of gaps', () => {
  const v = { mode: 'flow', ledSec: 500, doubtSec: 4, wave: { withSec: 0, comparedSec: 0 }, quietStart: none, whileLed: none, after: none };
  assert.deepEqual(vestSentences(v), ['HEART was not measured in this session.']);
  assert.match(vestSentences({ ...v, ledSec: 40, quietStart: part(0.3) }).join(' '), /too briefly to measure HEART\. In your quiet start: 30%/);
  assert.match(vestSentences({ ...v, doubtSec: 200, mode: 'hug', quietStart: part(0.3, 70), after: part(0.3, 66) }).join(' '), /from 70 to 66.*For 3 minutes HEART and GUT were not read/);
  assert.match(vestSentences({ ...v, mode: 'hug' })[0], /not measured in the quiet start/);
  assert.match(vestSentences({ ...v, mode: 'hug', quietStart: part(0.3, 70) })[0], /was 70 in your quiet start\. Later it was not measured/);
  assert.match(vestSentences({ ...v, ledSec: 0, mode: 'hug' })[0], /Hug did not play/);
  assert.deepEqual(vestSentences({ ...v, ledSec: 0, mode: 'tone' }), []); assert.deepEqual(vestSentences(null), []);
  for (const mode of ['flow', 'hug']) for (const a of [none, part(0.3, 70)]) for (const b of [none, part(0.6, 64)]) for (const c of [none, part(0.2, 66)]) {
    const said = vestSentences({ ...v, mode, quietStart: a, whileLed: b, after: c }).join(' ');
    assert.doesNotMatch(said, /null|NaN|undefined|entrain|heal|calms|your best|because of the vest/);
  }
});
test('hug, stopped before the vest was ever silent again: the first reading is not shown as the second', () => {
  const row = (t, quietRate, voice = 'hug') => ({ t, mode: 'hug', voice, level: 1, trusted: true, seen: { firstQuietRate: 70, quietRate }, thumps: [] });
  const file = (rows) => ({ metadata: {}, streams: { vest: rows, coherence: [], features: [], state: [] } });
  const once = vestReport(file([row(100, 70), row(101, 70)])), twice = vestReport(file([row(100, 70), row(101, 70), row(400, 66)]));
  assert.equal(once.whileLed.hr, null); assert.match(vestSentences(once)[0], /was 70 in your quiet start\. Later it was not measured/);
  assert.equal(twice.whileLed.hr, 66); assert.match(vestSentences(twice)[0], /from 70 to 66/);
});
test('a file has one row a second, the time of every thump, and which vest it was', () => {
  const { metadata, streams } = R.hug.file, rows = streams.vest, led = rows.filter((r) => r.voice === 'hug');
  assert.equal(metadata.vest.device, 'woojer_vest_4'); assert.equal(metadata.vest.mode, 'hug'); assert.ok(metadata.vest.version >= 1);
  assert.ok(rows.every((r, i) => !i || (r.t - rows[i - 1].t > 0.5 && r.t - rows[i - 1].t < 1.5)));
  const thumps = led.flatMap((r) => r.thumps), gaps = thumps.slice(1).map((x, i) => x - thumps[i]);
  assert.ok(Math.abs(thumps.length - led.length * 54 / 60) < 3 && gaps.every((g) => Math.abs(g - 60 / 54) < 0.01), `${thumps.length} thumps in ${led.length} s`);
  assert.ok(led.every((r) => r.thumps.every((x) => x >= r.t - 0.1 && x < r.t + 1.1)), 'on the same clock as the rows');
});
test('off: the file, the report and the export know of no vest', () => {
  const { file } = R.off;
  assert.ok(!('vest' in file.metadata) && !('vest' in file.streams) && !('vest' in buildTaggerExport(file)));
  assert.equal(generateReport(file).vest, null); assert.deepEqual(R.off.said, []);
});
test('the export for the Tagger says that the vest led, and for how long', () => {
  const t = buildTaggerExport(R.hug.file);
  assert.deepEqual(Object.keys(t.vest), ['mode', 'device', 'version', 'led', 'led_seconds', 'wave_seconds']);
  assert.equal(t.vest.led, 'hug'); assert.ok(t.vest.led_seconds.hug > 900 && t.vest.led_seconds.flow === 0, 'each for itself');
  assert.equal(t.summary.closing_type, 'graceful');
});
test('the end card and the export say of the heart\u2019s wave what stands in the record', () => {
  const rows = (...parts) => parts.flatMap(([sec, withVest, voice = 'flow']) => Array.from({ length: sec }, () => ({ mode: voice, voice, level: 1, trusted: true, seen: { withVest: !!withVest || withVest, withVestClear: withVest === 'clear' } }))).map((r, t) => ({ ...r, t }));
  const of = (...parts) => { const file = { metadata: { vest: { mode: 'flow' } }, streams: { vest: rows(...parts), coherence: Array.from({ length: 900 }, (_, t) => ({ t, heart: 0.5, gut: 0.5, phase: 'guided' })), features: [], state: [] } }; return [vestSentences(vestReport(file)).find((l) => /wave/.test(l)), buildTaggerExport(file).vest.wave_seconds]; };
  assert.deepEqual(of([90, null], [200, false], [240, true], [160, false]), ['Your heart\u2019s wave went with the vest for about 4 of 10 minutes.', { with_vest: 240, compared: 600 }]);
  assert.deepEqual(of([90, null], [600, false], [40, true]), ['Your heart\u2019s wave went with the vest for about 1 of 11 minutes. That can be chance.', { with_vest: 40, compared: 640 }]);
  assert.match(of([90, null], [780, false], [95, true], [45, 'clear'])[0], /about 2 of 15 minutes\.$/, 'short, but too strong for chance'); assert.match(of([90, null], [780, false], [105, true], [35, 'clear'])[0], /about 2 of 15 minutes\. That can be chance\.$/, 'strong for too short a time');
  assert.match(of([90, null], [810, false], [190, true])[0], /about 3 of 17 minutes\. That can be chance\.$/, 'real hearts that never felt a vest got past a tenth in 13 of 160 sessions'); assert.match(of([90, null], [790, false], [210, true])[0], /about 4 of 17 minutes\.$/, 'and past a fifth in 2 of 160');
  assert.deepEqual(of([90, null], [600, false]), ['Your heart\u2019s wave did not show the vest\u2019s pace this time. That is fine.', { with_vest: 0, compared: 600 }]);
  assert.deepEqual(of([90, null], [60, true]), ['There was too little to compare your heart\u2019s wave with the vest.', { with_vest: 60, compared: 60 }]);
  assert.deepEqual(of([90, null], [300, true], [200, true, 'tone']), ['Your heart\u2019s wave went with the vest for about 5 of 5 minutes.', { with_vest: 300, compared: 300 }], 'under a plain hum it is not compared');
});
test('the end card says that the vest followed someone who went slower, how far down, and only when it did so for a while', () => {
  const of = (...parts) => { const rows = parts.flatMap(([sec, pace, reason, level = 1]) => Array.from({ length: sec }, () => ({ mode: 'flow', voice: 'flow', level, pace, reason, trusted: true, seen: { withVest: reason.startsWith('following') ? null : false } }))).map((r, t) => ({ ...r, t }));
    return vestSentences(vestReport({ metadata: { vest: { mode: 'flow' } }, streams: { vest: rows, coherence: rows.map((r) => ({ t: r.t, heart: 0.5, gut: 0.5, phase: 'guided' })), features: [], state: [] } })).find((l) => /followed/.test(l)) ?? null; };
  const down = (x) => `When your heart\u2019s wave was slower than the vest, the vest followed it, down to about ${x} breaths a minute.`, led = [300, 6, 'at the slowest pace'];
  assert.equal(of(led, [15, 4.6, 'following'], [40, 4.1, 'following, with them'], [30, 5, 'following, up with them']), down(4.1));
  assert.equal(of(led, [15, 4.6, 'following'], [10, 3.2, 'following, with them'], [30, 4.6, 'following, with them']), down(4.6), 'ten seconds are not how slow it went');
  assert.equal(of(led, [40, 4.1, 'following'], [60, 5, 'following, back up: no clear wave']), null, 'the way back is not following'); assert.equal(of(led), null);
  assert.equal(of(led, [90, 4, 'following', 0]), null, 'a silent vest followed nobody');
});
test('the minutes it went with the vest are counted out of all that were measured, also while the vest followed someone', () => {
  const rows = [[300, true, false], [200, null, true], [100, null, false]].flatMap(([sec, w, apart]) => Array.from({ length: sec }, () => ({ mode: 'flow', voice: 'flow', level: 1, pace: 4, reason: 'following, with them', trusted: true, seen: { withVest: w, apart } }))).map((r, t) => ({ ...r, t }));
  const { wave } = vestReport({ metadata: { vest: { mode: 'flow' } }, streams: { vest: rows, coherence: [], features: [], state: [] } }); assert.deepEqual([wave.withSec, wave.comparedSec], [300, 500], 'what was not measured is not counted, what was not in step is');
});
test('hug: "it usually falls" stands beside a fall or a steady heart, not beside a rise', () => {
  const of = (b) => vestSentences({ mode: 'hug', ledSec: 500, doubtSec: 0, wave: { withSec: 0, comparedSec: 0 }, quietStart: part(0.3, 67), whileLed: none, after: part(0.3, b) });
  assert.deepEqual(of(81), ['Your heart rate went from 67 to 81.']); for (const b of [60, 67]) assert.equal(of(b)[1], 'It usually falls when you sit still.');
});
test('the seconds of Flow and Hug are seconds, however often something is pressed and however the clock jitters', () => {
  const session = (rows) => ({ metadata: { vest: { mode: 'flow' } }, streams: { vest: rows.map(([t, voice]) => ({ t, voice, level: 1, mode: 'flow', trusted: true })), coherence: [], features: [] } });
  const even = Array.from({ length: 60 }, (_, i) => [i + 0.5, 'flow']), by = (rows) => vestReport(session(rows)).ledBy;
  assert.deepEqual(by(even), { flow: 60, hug: 0 });
  assert.deepEqual(by([...even, ...Array.from({ length: 20 }, (_, i) => [30.55 + i * 0.02, 'flow'])].sort((a, b) => a[0] - b[0])), { flow: 60, hug: 0 }, 'twenty presses');
  assert.deepEqual(by(even.map(([t], i) => [Math.round(t) + (i % 2 ? 0.01 : -0.01), 'flow'])), { flow: 60, hug: 0 }, 'seconds that fall just before and just after');
  assert.deepEqual(by([...even, ...even.map(([t]) => [t + 300, t < 30 ? 'hug' : 'off'])]), { flow: 60, hug: 30 }, 'the break between is not counted');
});
test('a steady hum leads nothing: the session goes its ordinary way', () => {
  const a = R['a steady hum'], b = R.off;
  assert.deepEqual(a.states, b.states); assert.deepEqual(a.tones, b.tones); assert.deepEqual(a.lines, b.lines);
  assert.deepEqual(a.said, []);
});

console.log(`\n${failures ? '✗' : '✓'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
