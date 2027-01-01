// Tests for how long a session is: the least and the usual length of its range.
// No close before the least length while there is a signal, and a non-converging
// session closes in time to end at the usual one. The range of the first tone
// sets the length, and a later change of range does not move the end.
//
// Run: node tests/duration-floor.test.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

import { PolicyEngine } from '../src/policy/state-machine.js';

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(resolve(here, '../src/config/policy.json'), 'utf8'));

function makeBus() { return { publish() {}, subscribe() { return () => {}; } }; }

function engineAt(sessionDurationSec, targetRegime) {
  const e = new PolicyEngine(makeBus(), config, []);
  e._sessionStart = (performance.now() / 1000) - sessionDurationSec;
  e._targetRegime = targetRegime || null;
  return e;
}

// Capture the close reason without entering the real CLOSING state.
function termination(engine, V) {
  let reason = null;
  const orig = engine._enterClosing.bind(engine);
  engine._enterClosing = (r) => { reason = r; };
  const closed = engine._checkTermination(V || { tcs: 30 });
  engine._enterClosing = orig;
  return { closed, reason };
}

let failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.error(`  ✗ ${name}\n    ${err.message}`); }
}

console.log('duration-floor.test.mjs');

// A session under way whose first tone, at 95 s, was for this range.
function sessionOf(range, sessionDurationSec) {
  const e = engineAt(95, null);
  e._switchTargetRegime(range);
  e._sessionStart = (performance.now() / 1000) - sessionDurationSec;
  return e;
}

// ---------- protocol table ----------
test('regime protocol: HEAD 10/15/20, HEART 15/20/30, GUT 20/30/30 min, in seconds', () => {
  assert.deepEqual(engineAt(0, 'HEAD')._regimeProtocol(), { range: 'HEAD', min: 600, optimal: 900, max: 1200 });
  assert.deepEqual(engineAt(0, 'HEART')._regimeProtocol(), { range: 'HEART', min: 900, optimal: 1200, max: 1800 });
  assert.deepEqual(engineAt(0, 'GUT')._regimeProtocol(), { range: 'GUT', min: 1200, optimal: 1800, max: 1800 });
});

test('the lengths are those of the shared table, within the 30 minute cap', () => {
  const at = resolve(here, '../src/lib/interval-analysis.js');
  const IA = createRequire(import.meta.url)(at);
  for (const [r, p] of Object.entries(config.regime_protocol_sec)) {
    const t = IA.DURATION_PROTOCOL[r];
    assert.deepEqual([p.min, p.optimal, p.max], [t.min * 60, t.optimal * 60, Math.min(t.max * 60, config.session_max_duration_sec)], r);
  }
});

test('no target regime falls back to flat session_min/max', () => {
  const e = engineAt(0, null);
  assert.deepEqual(e._regimeProtocol(), {
    min: config.session_min_duration_sec,
    optimal: config.session_max_duration_sec,
    max: config.session_max_duration_sec,
  });
});

// ---------- least length ----------
test('the least length: 10 min for HEAD, 15 for HEART and no range, 20 for GUT', () => {
  for (const [r, least] of [['HEAD', 600], ['HEART', 900], [null, 900], ['GUT', 1200]]) {
    assert.equal(engineAt(least - 5, r)._minDoseElapsed(), false, `${r} before`);
    assert.equal(engineAt(least + 5, r)._minDoseElapsed(), true, `${r} after`);
  }
});

test('a missing signal ends no session before 15 minutes, or 10 for HEAD', () => {
  assert.equal(engineAt(0, 'HEAD')._earliestClose(), 600);
  for (const r of ['HEART', 'GUT', null]) assert.equal(engineAt(0, r)._earliestClose(), 900, r);
});

// ---------- usual length ----------
// A short hug takes 45 s, so closing starts that long before. A long one takes 3 minutes and the heartbeats 8 s:
// at the 30 minute cap closing starts 190 s before.
test('a non-converging session closes in time to end at the usual length of its range', () => {
  for (const [r, usual, before] of [['HEAD', 900, 45], ['HEART', 1200, 45], ['GUT', 1800, 190], [null, 1800, 190]]) {
    assert.equal(termination(engineAt(usual - before - 5, r)).closed, false, `${r} before`);
    const { closed, reason } = termination(engineAt(usual - before + 5, r));
    assert.equal(closed, true, `${r} after`);
    assert.equal(reason, r ? `Time to close: the usual length for ${r} is ${usual / 60} minutes` : 'Time to close: a session is at most 30 minutes');
  }
});

// ---------- goal closer waits for the least length ----------
test('goal-reached cannot fire before the least length', () => {
  const e = engineAt(1000, 'GUT'); // below 1200
  const { closed } = termination(e, { tcs: 100 });
  assert.equal(closed, false, 'TCS 100 must not close before the least length');
  assert.equal(e._goalSustainStart, null, 'goal sustain timer should not start before it');
});

test('goal-reached timer starts once past the least length', () => {
  const e = engineAt(1300, 'GUT'); // past 1200, before closing starts at 1610
  const { closed } = termination(e, { tcs: 100 });
  assert.equal(closed, false, 'first tick only arms the 60s sustain timer');
  assert.ok(e._goalSustainStart != null, 'goal sustain timer armed');
});

// ---------- a change of range does not move the end ----------
test('GUT to HEART or HEAD late in a session: it goes on, and closes at its own time', () => {
  for (const next of ['HEART', 'HEAD']) { // past the closing time of both
    const e = sessionOf('GUT', 1300);
    e._switchTargetRegime(next);
    assert.equal(e._targetRegime, next);
    assert.equal(termination(e).closed, false, `${next}: no sudden end`);
    assert.equal(e._minDoseElapsed(), true);
    e._sessionStart -= 315;
    assert.match(termination(e).reason, /the usual length for GUT is 30 minutes/);
  }
});

test('HEAD to GUT: the session does not grow either', () => {
  const e = sessionOf('HEAD', 400);
  e._switchTargetRegime('GUT');
  assert.deepEqual(e._regimeProtocol(), { range: 'HEAD', min: 600, optimal: 900, max: 1200 });
});

test('a part that is lost for good, or an arrival chosen by hand, does not move the end', () => {
  const e = sessionOf('GUT', 400);
  e._targetRegime = null; // what both of them do
  assert.equal(e._regimeProtocol().range, 'GUT');
});

test('a start that needed no tone: 15 to 30 minutes, also when a range comes later', () => {
  const e = engineAt(100, null);
  e._restQuietly({ gut: 0.8, heart: 0.8, head: 0.8 });
  e._sessionStart -= 300;
  e._switchTargetRegime('HEAD');
  assert.deepEqual(e._regimeProtocol(), { min: 900, optimal: 1800, max: 1800 });
});

// When closing starts, for a session whose first tone came at this second.
function closesAt(range, first) {
  const e = engineAt(first, null); // the sensors were quiet for long
  e._switchTargetRegime(range);
  for (let sec = first; sec <= 1800; sec++) {
    e._sessionStart = performance.now() / 1000 - sec - 0.5;
    if (termination(e).closed) return sec;
  }
  return null;
}

test('a late first tone is not cut off: the end moves along, without a jump and never past the most', () => {
  for (const [r, most] of [['HEAD', 1200], ['HEART', 1800], ['GUT', 1800]]) {
    let last = closesAt(r, 90);
    for (let first = 120; first <= 1050; first += 30) { // 17.5 minutes: the last moment a start can end
      const at = closesAt(r, first);
      assert.ok(at >= last && at - last <= 30, `${r} first tone at ${first} s: ${last} then ${at}`);
      assert.ok(at + 45 + 10 <= most, `${r} first tone at ${first} s: closes at ${at}`);
      assert.ok(at - first >= 90, `${r} first tone at ${first} s: closes at ${at}`);
      last = at;
    }
  }
  const e = engineAt(700, null);
  e._switchTargetRegime('HEAD');
  e._sessionStart -= 260;
  assert.equal(termination(e).reason, 'Time to close: the usual length for HEAD is 15 minutes, and the first tone came late');
});

test('a long hug ends at the most of the range', () => {
  for (const [sec, ends] of [[1185, false], [1191, true]]) {
    const e = sessionOf('HEAD', sec);
    e._hugPeakTcs = 50;
    let done = false;
    e._transition = () => { done = true; };
    e._finish = () => {};
    e._tickClosing({ tcs: 60 }, 40); // still climbing
    assert.equal(done, ends, `${sec} s`);
  }
});

// ---------- no tone needed: not before the least length, and true words ----------
test('a session that needs no tone ends at its least length, and names no length that is not its own', () => {
  for (const [r, minutes] of [['HEAD', 10], ['HEART', 15], ['GUT', 20], [null, 15]]) {
    const e = r ? sessionOf(r, 0) : engineAt(0, null);
    e._override = 'regulated_active';
    e._holdReason = 'steady';
    e._sessionStart = performance.now() / 1000 - minutes * 60 + 2;
    assert.equal(termination(e).closed, false, `${r} too early`);
    e._sessionStart -= 4;
    assert.equal(termination(e).reason, 'Holding without a tone, as you chose');
  }
});

test('an exhausted HEAD in a GUT session hands over before 20 minutes, and closes after', () => {
  for (const [sec, closes] of [[1000, false], [1250, true]]) {
    const e = sessionOf('GUT', sec);
    const V = { tcs: 30, gut: 0.3, heart: 0.4, head: 0.3 };
    e.library = JSON.parse(readFileSync(resolve(here, '../src/config/frequencies.json'), 'utf8'));
    e._classification = 'mixed';
    e._baselineStats = Object.fromEntries(['GUT', 'HEART', 'HEAD'].map((r) => [r, { mean: 0.3, sd: 0.05 }]));
    e._switchTargetRegime('HEAD');
    e._targetRegimeAttempts = 3;
    e._targetRegimeCoherenceMeans = [0.3, 0.3, 0.3];
    let why = null;
    e._enterClosing = (r) => { why = r; };
    e._tickAssess(V);
    assert.equal(!!why, closes, `${sec} s: ${why}`);
    if (closes) assert.match(why, /HEAD exhausted/); else assert.equal(e._targetRegime, 'GUT');
  }
});

console.log();
if (failed) { console.error(`${failed} assertion(s) failed`); process.exit(1); }
console.log('all duration-floor tests passed');
