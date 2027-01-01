// The vest on the screen: the control, its words, the ring, the Vest check page and its answer.
//
// Run: node tests/vest-screens.test.mjs

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { makePerson } from './person.mjs';
import { BeatClock } from '../src/features/rr-clean.js';
import { SAFETY, paceText, seenText, Torus, VestPanel } from '../src/viz/vest-panel.js';
import { judge, checkBeat, readPart, falseBeats, PARTS, PART_SEC, CAPTION, ROWS, PLAIN } from '../src/vest/vest-check.js';
import { VEST_LOOP } from '../src/vest/vest-loop.js';

let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failures++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const page = read('src/index.html'), checkPage = read('src/vest-check.html'), main = read('src/main.js');
const between = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); assert.ok(i >= 0 && j > i, `"${a}" ... "${b}"`); return s.slice(i, j); };

console.log('\nThe control:');

await test('Off, Tone, Flow, Hug in that order, Off chosen, as real radio buttons with a name', () => {
  const bar = between(page, '<fieldset class="vest-modes">', '</fieldset>');
  assert.deepEqual([...bar.matchAll(/value="(\w+)"( checked)?>(\w+)</g)].map((m) => [m[1], !!m[2], m[3]]), [['off', true, 'Off'], ['tone', false, 'Tone'], ['flow', false, 'Flow'], ['hug', false, 'Hug']]);
  assert.match(bar, /<legend>Vest<\/legend>/);
});
await test('Ease off stands beside the choice, outside the part that scrolls, and Stop stays where it was', () => {
  const ease = page.indexOf('id="vest-ease"');
  assert.ok(ease > page.indexOf('class="vest-modes"') && ease < page.indexOf('<div class="main-grid">'));
  assert.ok(page.indexOf('id="btn-start"') < page.indexOf('id="volume"'));
});
await test('the control stays hidden until the scripts that answer it are there: a new page with the old scripts shows no dead buttons', () => {
  assert.match(page, /<div id="vest-bar" class="vest-bar hidden">/);
  const init = between(main, 'function initVest()', '\n}'); assert.ok(init.indexOf("getElementById('vest-bar').classList.remove('hidden')") > init.indexOf('new VestPanel('));
});
await test('the page leaves room for the vest on a laptop and in a low window', () => {
  assert.match(page, /\.has-vest \{ grid-template-rows: auto minmax\(460px, 1fr\); overflow-y: auto; \}/, 'the rings keep their height on a laptop');
  assert.match(page, /max-height: 500px\) \{\s+body \{ overflow-y: auto; \}[^@]+\.vest-bar \{ position: sticky[^@]+#btn-stop-over \{ display: block/, 'a low window scrolls, with Ease off and Stop in reach');
});
await test('in a low window Ease off and the words keep out from under the floating Stop', () => {
  const low = between(page, '/* A low window', '/* ===== Links Modal'); assert.match(low, /\.vest-bar \.vest-ease \{ margin-left: 0; \}/); assert.match(low, /\.vest-panel \{ padding-right: 150px; \}/);
  assert.match(low, /max-width: 560px\) \{\s+body\.in-session:not\(:has\(\.modal-overlay:not\(\.hidden\)\)\) #btn-stop-over \{ z-index: 4; \}/, 'where there is no room beside it, the vest row (5) passes over it');
});
await test('the line that comes and goes stands under the vest row, so Ease off stays where it is', () => {
  assert.ok(page.indexOf('id="vest-ease"') < page.indexOf('id="session-line"') && page.indexOf('id="session-line"') < page.indexOf('<div class="main-grid">'));
});
await test('nothing of the vest is smaller than 12 px, and Ease off and the choice are 40 px high with a mouse', () => {
  const css = between(page, '/* The vest: the choice stays in reach', '/* What the session is doing'); for (const [, px] of css.matchAll(/font-size: (\d+)px/g)) assert.ok(+px >= 12, px);
  assert.match(css, /\.vest-modes label \{[^}]*min-height: 40px/); assert.match(css, /\.vest-ease \{[^}]*min-height: 40px/);
});
await test('no way to the Vest check in a session, also not from Getting Started', () => {
  assert.match(page, /body\.in-session \.vest-check-link \{ display: none; \}/);
  for (const [, before] of page.matchAll(/((?:<p|<a)[^<]*(?:<a)?[^<]*)href="vest-check\.html"/g)) assert.match(before, /vest-check-link/);
});
await test('the line under the header does not blink while the vest leads, and is what it was with the vest off', () => {
  const line = { classList: { toggle(k, on) { line.hidden = on; } } }, app = { sessionActive: true }, vestNow = { leads: false }; let t = 0;
  const show = new Function('document', 'app', 'vestNow', 'performance', `${between(main, 'let lineAt', '\n}')}\n} return showSessionLine;`)({ getElementById: () => line }, app, vestNow, { now: () => t * 1000 });
  for (t = 1; t < 5; t++) { show('not clear'); assert.ok(!line.hidden); show(null); assert.ok(line.hidden && line.textContent === ''); }
  vestNow.leads = true; let was = true, changes = 0;
  for (; t < 40; t++) { show(t % 5 < 2 ? 'not clear' : null); if (line.hidden !== was) changes++; was = line.hidden; }
  assert.equal(changes, 1, 'on, and it stays'); for (; t < 60; t++) show(null); assert.ok(line.hidden, 'gone when it has been quiet for ten seconds');
  show('not clear'); app.sessionActive = false; show(null); assert.ok(line.hidden, 'the end of a session clears it at once');
});
await test('the card: Escape closes it wherever the focus is, and the end of a session puts it away', () => {
  assert.match(read('src/viz/vest-panel.js'), /document\.addEventListener\('keydown', \(e\) => \{ if \(e\.key === 'Escape' && !card/);
  assert.match(between(main, 'async function endSession(', 'generateReport'), /app\.vestPanel\.closeCard\(\)/);
});
await test('the old "Hug" slider is called Heartbeat and keeps its saved value', () => {
  assert.match(page, /<span class="hug-label">Heartbeat<\/span>\s*<input type="range" id="hug-strength"/);
  assert.match(read('src/delivery/delivery-coordinator.js'), /'aetheria_heartbeat_strength'/);
});
await test('every part of the page the code asks for is there', () => {
  for (const [html, js] of [[page, read('src/viz/vest-panel.js') + between(main, '// --- The vest ---', '// --- Data Flow Monitor ---')], [checkPage, read('src/vest/vest-check.js')]]) {
    const ids = [...js.matchAll(/(?:el|getElementById|show|connect)\('([\w-]+)'/g)].map((m) => m[1]);
    assert.ok(ids.length > 8);
    assert.deepEqual(ids.filter((id) => !html.includes(`id="${id}"`)), []);
  }
});
await test('a vest that was never read about stays off, whatever was saved', () => assert.match(main, /VEST_MODES\.includes\(saved\) && hasRead\(\) \? saved : 'off'/));

console.log('\nWords:');

const ours = [read('src/viz/vest-panel.js'), read('src/vest/vest-check.js'), checkPage, between(page, '<h2>The Vest</h2>', '<h2>The Closing Heartbeat</h2>'), between(page, '<section id="vest-panel"', '</section>'), between(page, 'id="vest-card-modal"', '<button id="btn-stop-over"')].join('\n');
await test('the card names everyone who should not wear it, or should ask first', () => {
  for (const w of ['pacemaker', 'defibrillator', 'implanted or attached medical device', 'strong magnets', 'pregnancy', 'heart trouble', 'chest pain', 'blood pressure', 'blood clots', 'brittle bones', 'chest wounds', 'back pain', 'panic attacks', 'driving', 'dizziness', 'racing heart', 'gets hot', 'Sensation', 'Start low']) assert.ok(SAFETY.includes(w), w);
});
await test('nothing is promised', () => {
  for (const bad of [/slows? your heart/i, /\bheal/i, /\bcalms?\b(?! picture)/i, /synchroni/i, /entrain/i, /best pace/i, /resonance pace/i, /it is safe/i, /you are breathing/i]) assert.ok(!bad.test(ours), String(bad));
});
await test('the ring is called Aetheria\'s picture, and the vest is not said to move up the body', () => {
  assert.match(ours, /Aetheria pictures the heart's field as a torus, a ring that rises, spills over and returns\. The vest gives an impression of it with swell and pitch\. It cannot move up and down your body\./);
});
await test('Flow and Hug say how to go along, and Ease off is always near', () => {
  for (const w of ['Breathe in as it rises, out as it sinks. Softly, not deeply.', 'Light-headed or short of air? Breathe your own way and press Ease off.', 'It is not your heartbeat.']) assert.ok(ours.includes(w), w);
});
await test('Getting Started and the papers set up a Vest 4: cable, no splitter, its own charger, under the vest, 1 to 250 Hz', () => {
  const start = between(page, '<h1>Getting Started</h1>', 'id="tutorial-close"');
  assert.ok(!/powered (3\.5mm )?splitter/i.test(start)); assert.ok(!/800/.test(start));
  for (const w of [/Woojer Vest 4/, /into the vest's 3\.5 mm input/, /headphones into the vest/, /not Bluetooth/, /only with its own charger, in the port at the back/, /on your skin, under the vest/, /1 to 250 Hz/, /Strap 3 still works/]) assert.match(start, w);
  for (const p of ['docs/01_hardware_dataflow.md', 'docs/04_coherence_lab_build.md']) assert.match(read(p), /Woojer Vest 4/, p);
  assert.ok(!/powered (passive )?splitter/i.test(read('docs/01_hardware_dataflow.md') + read('docs/04_coherence_lab_build.md')));
});
await test('the heart\'s wave is explained where it is named, and the vest is said to need switching on', () => {
  const says = /Your heart beats a little faster and a little slower in turn, mostly with your breath\. That slow up and down is your heart's wave\./;
  assert.match(between(page, '<section id="vest-panel"', '</section>'), says); assert.match(between(page, '<h2>The Vest</h2>', '<h2>The Closing Heartbeat</h2>'), says);
  for (const s of [between(page, '<h2>The Vest</h2>', '<h2>The Closing Heartbeat</h2>'), checkPage]) { assert.match(s, /Turn the vest on\./); assert.match(s, /USB-C adapter/); }
  assert.match(checkPage, /Press Feel Hug\./); assert.match(between(checkPage, '<h2 id="ab-title">', '<div class="row">'), /you do not have to go along/);
  assert.match(between(page, '<section id="vest-panel"', '</section>'), /You may breathe along without it showing\. And now and then it keeps the vest's pace for a while by chance\./);
  assert.ok(!/mirroring the rhythm of the heart/.test(read('docs/03_state_machine.md')), 'the closing heartbeat is the system\'s own');
});
await test('the pace in words, and no pace when nothing leads', () => {
  assert.equal(paceText({ voice: 'off', pace: null, reason: 'closing heartbeat' }), 'The closing heartbeat');
  assert.equal(paceText({ voice: 'flow', pace: 6 }), '6.0 breaths a minute');
  assert.equal(paceText({ voice: 'hug', pace: 54.4 }), '54 beats a minute');
  assert.equal(paceText({ voice: 'off', pace: 54 }), 'The vest is quiet');
  assert.equal(paceText({ voice: 'tone', pace: null }), 'A steady hum');
});
await test('only what was measured is said', () => {
  const none = seenText({ mode: 'hug', seen: { quietRate: null } }, { strap: 'off', headband: 'off' });
  assert.ok(!/\d/.test(none)); assert.ok(!/follows/.test(none), none);
  const strapOnly = seenText({ mode: 'hug', state: 'leading', seen: { quietRate: 67.6 } }, { strap: 'good', headband: 'off' });
  for (const state of ['eased', 'holding', 'listening', 'silent']) assert.ok(!/follows/.test(seenText({ mode: 'flow', state }, { strap: 'good', headband: 'off' })), state);
  assert.match(seenText({ mode: 'flow', seen: { ownPace: 12.8 } }, { strap: 'good' }), /Your heart\u2019s wave at the start: about 13 a minute\./);
  assert.match(strapOnly, /The vest follows your heart only\./); assert.match(seenText({ mode: 'flow', state: 'following' }, { strap: 'good', headband: 'off' }), /The vest follows your heart only\./); assert.match(strapOnly, /vest quiet: 68 a minute/);
  assert.match(seenText({ mode: 'hug', heartTrusted: false }, { strap: 'good', headband: 'good' }), /HEART and GUT are not read while the vest beats, because the strap may be counting it/);
  assert.ok(!/while the vest beats/.test(seenText({ mode: 'hug', voice: 'off', heartTrusted: false }, { strap: 'good', headband: 'good' })), 'not while it is quiet');
  for (const withVest of [true, false, null]) assert.ok(!/with the vest|breath/i.test(seenText({ mode: 'flow', seen: { withVest } }, { strap: 'good' })), 'that stands in the line above, once');
});
await test('what is said of Hug is true at any heart rate, and the instructions stand there only while there is something to follow', () => {
  assert.ok(!/fifth slower/.test(ours + read('README.md'))); assert.match(ours, /set slower than your heart, at most 65 a minute/);
  const was = globalThis.document, els = {}, el = (id) => (els[id] ??= { id, textContent: '', classList: { toggle() {}, remove() {}, contains: () => true }, addEventListener() {}, parentNode: { classList: { toggle() {} } } });
  stage(); globalThis.document = { ...globalThis.document, hidden: false, addEventListener() {}, getElementById: el, querySelectorAll: () => [] };
  let hear; const panel = new VestPanel({ subscribe: (n, f) => { if (n === 'Aetheria_Vest') hear = f; } }, {});
  const words = (plan) => { hear({ line: 'x', level: 1, ...plan }); return [els['vest-how'].textContent, els['vest-care'].textContent]; };
  panel.setMode('flow'); assert.match(els['vest-how'].textContent, /Breathe in as it rises/);
  assert.match(words({ voice: 'off', state: 'silent', reason: 'no session' })[0], /Breathe in/, 'before a session, to read first');
  for (const reason of ['quiet start', 'closing', 'sound paused']) assert.deepEqual(words({ voice: 'off', state: 'silent', reason }), ['', ''], reason);
  assert.match(words({ voice: 'flow', pace: 8, state: 'leading' }).join(' '), /Breathe in as it rises.*Light-headed/); assert.match(words({ voice: 'flow', pace: 4, state: 'following' }).join(' '), /Breathe in as it rises.*Light-headed/);
  assert.ok(!els['vest-ease'].disabled); assert.match(words({ voice: 'tone', state: 'eased', softest: true })[1], /Sensation down, or Off/); assert.ok(els['vest-ease'].disabled, 'nothing left to ease');
  assert.match(words({ voice: 'off', state: 'silent', reason: 'no session', softest: true })[1], /Light-headed/, 'after the session it is there to read for the next one');
  assert.deepEqual(words({ voice: 'off', state: 'silent', reason: 'closing heartbeat' }), ['', '']);
  globalThis.document = was;
});
await test('scores that the vest may have lifted say so', () => {
  assert.match(page, /Biofield Coherence<span id="with-vest" class="hidden"> · with the vest<\/span>/);
  assert.match(main, /Since your start\$\{withVest\(\) \? ', with the vest' : ''\}/);
});

console.log('\nThe ring:');

/** A page with a clock of its own: how many pictures does the ring draw? */
function stage({ still = false } = {}) {
  let id = 0, frames = new Map();
  const s = { ms: 0, drawn: 0, hidden: false, on: {} };
  globalThis.Path2D = class { moveTo() {} lineTo() {} };
  globalThis.ResizeObserver = globalThis.IntersectionObserver = class { constructor(f) { this.f = f; } observe() { if (this.f.length) s.seen = this.f; } };
  globalThis.matchMedia = () => ({ matches: still, addEventListener() {} });
  globalThis.window = { devicePixelRatio: 2 };
  globalThis.document = { get hidden() { return s.hidden; }, addEventListener: (n, f) => { s.on[n] = f; } };
  globalThis.requestAnimationFrame = (f) => { frames.set(++id, f); return id; };
  globalThis.cancelAnimationFrame = (i) => frames.delete(i);
  const g = { setTransform() {}, stroke() {}, clearRect() { s.drawn++; } };
  s.ring = new Torus({ clientWidth: 124, clientHeight: 84, getContext: () => g });
  s.run = (sec, hz = 144) => { const from = s.drawn; for (let i = 0; i < sec * hz; i++) { s.ms += 1000 / hz; const now = [...frames.values()]; frames.clear(); for (const f of now) f(s.ms); } return s.drawn - from; };
  return s;
}
const flow = (s, more = {}) => s.ring.show({ voice: 'flow', pace: 6, level: 1, phase01: 0, timestamp: s.ms / 1000, ...more });
await test('thirty pictures a second at most, none while the page is hidden or the ring is out of sight', () => {
  const s = stage(); flow(s);
  const n = s.run(4); assert.ok(n > 80 && n <= 121, `${n} in 4 s`);
  s.hidden = true; s.run(0.1); assert.equal(s.run(3), 0);
  s.hidden = false; s.on.visibilitychange(); assert.ok(s.run(1) > 20);
  s.seen([{ isIntersecting: false }]); s.run(0.1); assert.equal(s.run(3), 0);
});
await test('it comes to rest when the vest is quiet', () => {
  const s = stage(); flow(s); s.run(3);
  s.ring.show({ voice: 'off', timestamp: s.ms / 1000 }); s.run(12); assert.equal(s.run(3), 0);
});
await test('a device that asks for less motion gets one still picture', () => {
  const s = stage({ still: true }); flow(s);
  const n = s.run(1); assert.ok(n >= 1 && n <= 2, String(n));
  for (let i = 1; i < 5; i++) { flow(s, { phase01: i / 5 }); s.run(1); }
  assert.equal(s.drawn, n);
});
await test('the light keeps to the vest\'s own place in the breath, whatever the pace', () => {
  const s = stage(); let phase = 0, pace = 10;
  for (let sec = 0; sec < 90; sec++) { flow(s, { pace, phase01: phase }); s.run(1, 60); phase = (phase + pace / 60) % 1; pace = Math.max(6, pace - 0.1); }
  const off = Math.abs(s.ring._p - phase); assert.ok(Math.min(off, 1 - off) < 0.03, `${s.ring._p} against ${phase}`);
});

console.log('\nThe Vest check:');

/** Eight minutes of a made-up person. */
function sit(seed, strap = {}) {
  const p = makePerson({ seed, strap, rate: 58 + seed % 25, ownPace: 9 + seed % 9 }), clock = new BeatClock(), beats = [], thumps = [];
  let next = 0, beat = 0;
  for (let t = 0; t < PARTS.length * PART_SEC; t++) {
    const { mode } = PARTS[Math.floor(t / PART_SEC)], mine = [];
    if (t === PART_SEC) { beat = checkBeat(readPart(beats, 56, 120).rate); next = t + 0.3; }
    if (mode === 'hug') for (; next < t + 1; next += 60 / beat) mine.push(next);
    thumps.push(...mine);
    for (const k of p.second({ mode, level: mode === 'off' ? 0 : 1, bpm: beat, pace: 10, phase: t / 6 % 1, thumps: mine }).packets) { const at = clock.add(k.rr, k.at); k.rr.forEach((rr, i) => beats.push({ t: at[i], rr })); }
  }
  return judge(beats, thumps, PARTS.map((q, i) => ({ key: q.key, from: i * PART_SEC, to: (i + 1) * PART_SEC })));
}
const count = (strap, n = 12) => Array.from({ length: n }, (_, i) => sit(i + 1, strap).answer).filter((a) => a === 'maybe').length;
await test('a strap that hears nothing is called clear', () => assert.ok(count({}) <= 1));
await test('a strap that counts half the thumps, all of them, or only them, is found', () => {
  for (const s of [{ countsThumps: 0.5 }, { countsThumps: 1 }, { countsThumps: 1, hidesBeats: 1 }]) assert.equal(count(s), 12, JSON.stringify(s));
});
await test('false beats under Flow are found too', () => assert.ok(count({ rumbleBeats: 0.3 }) >= 11));
await test('a strap that slipped in the quiet, or a check cut short, gives no answer', () => {
  assert.equal(sit(3, { loose: [[20, 100]] }).answer, 'unsure');
  const gone = sit(3, { gone: [[170, 200]] }); assert.equal(gone.answer, 'unsure'); assert.match(gone.why, /too few beats while the vest played/);
  assert.equal(sit(4, { gone: [[121, 240]] }).answer, 'unsure', 'no beat at all with Hug is no counted thump');
  const moving = sit(5, { extra: 0.4, misses: 0.3 }); assert.equal(moving.answer, 'unsure'); assert.match(moving.why, /uneven while the vest was quiet.*sit still/);
  assert.equal(judge([], [], []).answer, 'unsure');
});
await test('the check beats as far under the heart as the Lab\'s Hug, never near it, and plainly when there is no rate', () => {
  for (let rate = 38; rate <= 120; rate++) { const b = checkBeat(rate); assert.ok(b <= 65 && b >= 29 && b / rate < 0.8, `${rate}: ${b}`); }
  assert.equal(checkBeat(70), 70 * VEST_LOOP.share); assert.equal(checkBeat(null), 45);
  assert.ok(!PARTS.some((p) => /your heart\./.test(p.say)));
});
await test('it says no more than it knows, and the changing heart rate is not read out', () => {
  assert.ok(!/did not hear/.test(read('src/vest/vest-check.js'))); assert.match(read('src/vest/vest-check.js'), /clear: 'No sign that your strap hears the vest\.'/); assert.ok(!/finds out/.test(ours));
  assert.match(checkPage, /<span id="sensors" role="status">[^<]*<\/span> <span id="heart"><\/span>/);
  assert.ok(!/beats a minute/.test(between(read('src/vest/vest-check.js'), 'const sensorWords', '};')));
});

await test('the table says that its numbers are about the strap, not about Hug and Flow', () => {
  const js = read('src/vest/vest-check.js'), table = between(js, "el('numbers').innerHTML", "'</tbody>'");
  assert.equal(CAPTION.replace(/<[^>]+>/g, ''), 'How well the strap read. This is not how well the vest worked.'); assert.ok(table.includes('${CAPTION}') || /id="numbers-about"/.test(checkPage));
  for (const name of Object.values(ROWS)) { assert.match(name, /strap/i, name); assert.doesNotMatch(name, /vest|Hug|Flow|worked|score/, name); }
  assert.deepEqual([...table.matchAll(/ROWS\.(\w+)/g)].map((m) => m[1]), Object.keys(ROWS)); assert.match(table, /p\.during/);
  for (const p of PARTS) assert.notEqual(p.during, 'Hug'), assert.notEqual(p.during, 'Flow');
  assert.ok(!/'Beats that fit'|'Time with beats'/.test(js));
});
await test('no false beats are claimed where the beats are too uneven to find them', () => {
  const part = (two) => { const beats = []; let t = 0; for (let i = 0; t < 120; i++) for (const rr of two(i) ? [360, 640] : [1000]) beats.push({ t: t += rr / 1000, rr }); return readPart(beats, 0, 120); };
  assert.equal(falseBeats(part(() => false)), '0'); assert.equal(falseBeats(part((i) => i % 12 === 5)), '10');
  const most = part((i) => i % 3); assert.ok(most.extra === 0 && most.good < 0.8, JSON.stringify(most)); assert.equal(falseBeats(most), '--'); assert.equal(falseBeats(undefined), '--');
  assert.match(read('src/vest/vest-check.js'), /row\(ROWS\.extra, \(k\) => falseBeats\(parts\[k\]\)\)/);
});
await test('when Hug beat at the plain 45 the result says so, and why it can feel different in the Lab', () => {
  const js = read('src/vest/vest-check.js'); assert.match(PLAIN, /^Hug beat at a plain 45 a minute here, because the strap gave no clear heart rate/); assert.match(PLAIN, /In the Lab/);
  assert.match(js, /rate = steady\(q\) \? q\.rate : null;\s+run\.beat = checkBeat\(rate\); run\.plain = !rate;/); assert.match(js, /showResult\(run\.result, run\.plain\)/);
  assert.match(js, /el\('plain-beat'\)\.textContent = plain \? PLAIN : ''/); assert.match(js, /plain: run\.plain/, 'and it stands in the file');
});
await test('the check needs beats to start, says when they stop, and keeps the volume it was done at', () => {
  const js = read('src/vest/vest-check.js');
  assert.match(js, /el\('start'\)\.disabled = !\(ok && busy === null && clear\(\)\)/); assert.match(js, /const clear = \(\) => beating\(\) && lasts\('clear', CLEAR\)/);
  assert.match(js, /> NO_BEATS \? 'The strap gives no beats\. Wet its pads, or press Stop\.'/);
  assert.match(js, /volume: savedVolume\(\), part: -1/); assert.match(js, /volume: run\?\.volume \?\? savedVolume\(\)/);
});
await test('the check waits for a strap that reads clearly, and says early on when it stops doing so', () => {
  const js = read('src/vest/vest-check.js');
  assert.match(js, /good = strap\.isConnected && sensors\.strap === 'good'/); assert.match(js, /The strap is not clear yet\. Wet its pads, close it firmly and sit still\./);
  assert.match(js, /i === 0 && t > UNCLEAR && lasts\('unclear', UNCLEAR\) \? 'The strap is not clear, so this check may not be able to tell\./);
});
await test('the check page opened with the old sound script says that a new version is loading', () => {
  const js = read('src/vest/vest-check.js'), at = js.indexOf('if (!DeliveryCoordinator.prototype.setVestOn)'); assert.ok(at > 0 && at < js.indexOf('new EventBus()'));
  assert.match(js.slice(at), /^[^}]*A new version is loading\.[^}]*controllerchange', \(\) => location\.reload\(\)\);\s+return;/);
});

console.log('\nOffline:');

await test('a new name, and every file fetched past the browser\'s old copies', () => {
  const sw = read('src/service-worker.js');
  assert.match(sw, /CACHE_NAME = 'aetheria-v36'/); assert.match(sw, /new Request\(url, \{ cache: 'reload' \}\)/);
  for (const p of readdirSync(new URL('../src/vest', import.meta.url))) assert.ok(sw.includes(`'./vest/${p}'`), p);
  for (const p of ['vest-check.html', 'vest/vest-check.js', 'viz/vest-panel.js', 'vest/vest-loop.js', 'vest/vest-controller.js', 'delivery/vest-voice.js']) { assert.ok(sw.includes(`'./${p}'`), p); assert.ok(existsSync(new URL('../src/' + p, import.meta.url)), p); }
});

console.log(`\n${failures ? '✗' : '✓'} ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures ? 1 : 0);
