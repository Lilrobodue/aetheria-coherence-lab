// vest/vest-check.js
// The Vest check page: does my strap hear my vest? Two minutes quiet, two of Hug, two quiet, two of
// Flow, then a plain answer with its numbers and a file with the heartbeats behind it.
// It works on its own and uses the same sound path, sensors and echo checks as the Lab.

import { EventBus } from '../streams/event-bus.js';
import { PolarH10 } from '../sensors/polar-h10.js';
import { MuseAthena } from '../sensors/muse-athena.js';
import { FeatureEngine } from '../features/feature-engine.js';
import { cleanBeats } from '../features/rr-clean.js';
import { DeliveryCoordinator, savedVolume } from '../delivery/delivery-coordinator.js';
import { SAFETY, hasRead, keepRead } from '../viz/vest-panel.js';
import { EchoCheck } from './echo-check.js';
import { VEST_LOOP, evenShare } from './vest-loop.js';
import { swayChosen } from './vest-controller.js';

const CHECK_KEY = 'aetheria_vest_check';
const FLOW_PACE = 10;   // an easy pace: nobody has to go along here
const PLAIN_BEAT = 45;  // when the quiet minutes gave no clear heart rate: under nearly every heart
const SKIP = 4;         // the first seconds of each part are still changing over
const RATE_OFF = 0.1;   // the heart's own rate strays less than this from one part to the next, nearly always
const EXTRA = 4;        // this many more false beats than in the quiet, and it is not chance
const NO_BEATS = 10;    // so many seconds without one are said while the check runs
const CLEAR = 10;       // the strap reads clearly for this long before the check can start
const UNCLEAR = 20;     // not clear for this long in the first quiet, and the check will hardly be able to tell
const HEARD = 0.7, HEARD_VEST = 0.8; // beats in this much of the time, or there is nothing to judge
const STEADY = 0.8;     // in the quiet this share of the beats fits. Real resting hearts: 0.92 and more. Moving all the time: 0.67 at most

export const PARTS = [
  { key: 'quiet1', mode: 'off', name: 'Quiet', during: 'Vest quiet', say: 'The vest is silent. Sit still and breathe your own way.' },
  { key: 'hug', mode: 'hug', name: 'Hug', during: 'While Hug played', say: 'The vest beats by itself. It is not your heartbeat. Sit still and breathe your own way.' },
  { key: 'quiet2', mode: 'off', name: 'Quiet again', during: 'Quiet again', say: 'The vest is silent. Sit still and breathe your own way.' },
  { key: 'flow', mode: 'flow', name: 'Flow', during: 'While Flow played', say: 'The vest swells and sinks. Sit still and breathe your own way.' },
];
export const PART_SEC = 120;

const median = (a) => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length ? (s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2) : null; };

/** Hug's beat for a heart rate: as far under it as in the Lab, between 30 and 65. */
export const checkBeat = (rate) => rate ? Math.min(VEST_LOOP.most, Math.max(30, VEST_LOOP.share * rate)) : PLAIN_BEAT;

/** False beats: two short gaps in a row that add up to one usual gap have one between them. */
function extraBeats(rr) {
  let n = 0;
  for (let i = 0; i + 1 < rr.length; i++) {
    const usual = median(rr.slice(Math.max(0, i - 6), i + 8));
    if (Math.max(rr[i], rr[i + 1]) < 0.8 * usual && Math.abs(rr[i] + rr[i + 1] - usual) < 0.2 * usual) { n++; i++; }
  }
  return n;
}

/** What the strap gave in one part: how much of the time, the heart rate, false beats, the share that looks like a heart, and the share near the middle one. */
export function readPart(beats, from, to) {
  const b = beats.filter((x) => x.t >= from + SKIP && x.t <= to), rr = b.map((x) => x.rr), mid = median(rr);
  return {
    beats: b.length,
    heard: Math.min(1, rr.reduce((s, x) => s + x, 0) / 1000 / (to - from - SKIP)),
    rate: mid ? 60000 / mid : null,
    extra: extraBeats(rr),
    good: b.length > 10 ? cleanBeats(rr, b.map((x) => x.t)).rr.length / b.length : null,
    even: b.length > 10 ? evenShare(rr) : null,
  };
}

const steady = (p) => Math.min(p.good, p.even) >= STEADY;
/** False beats, for the table. They are found between even beats: among uneven ones, none found does not mean none. */
export const falseBeats = (p) => (p && (p.extra || steady(p)) ? String(p.extra) : '--');

/** The Lab's own echo check, asked every few seconds while Hug beats, as the Lab does. The worst it found. */
function echoOf(beats, thumps, from, to) {
  const check = new EchoCheck(), worst = { alarm: false, share: null, extra: 0 };
  for (let t = from + 3; t <= to; t += 3) {
    const fresh = (x) => x > t - 3 && x <= t;
    check.add(beats.map((b) => b.t).filter(fresh), thumps.filter(fresh));
    const now = check.read(t);
    if (now) Object.assign(worst, { alarm: worst.alarm || now.alarm, share: Math.max(worst.share ?? 0, now.share), extra: Math.max(worst.extra, now.extra) });
  }
  return worst.share === null ? null : worst;
}

/**
 * The answer.
 * @param {Array<{t:number, rr:number}>} beats - as the strap gave them
 * @param {number[]} thumps - when each LUB was played, on the same clock
 * @param {Array<{key:string, from:number, to:number}>} parts - only those that ran to their end
 * @returns {{answer:'clear'|'maybe'|'unsure', why:string, parts:object, echo:object|null}}
 */
export function judge(beats, thumps, parts) {
  const read = Object.fromEntries(parts.map((p) => [p.key, readPart(beats, p.from, p.to)]));
  const hug = parts.find((p) => p.key === 'hug');
  const echo = hug ? echoOf(beats, thumps, hug.from + SKIP, hug.to) : null;
  const out = (answer, why) => ({ answer, why, parts: read, echo });
  if (PARTS.some((p) => !read[p.key])) return out('unsure', 'The check was stopped before its end.');
  const { quiet1, hug: h, quiet2, flow } = read;
  if (Math.min(quiet1.heard, quiet2.heard) < HEARD) return out('unsure', 'The strap gave too few beats while the vest was quiet, so there is nothing to compare with. Wet its pads, close it firmly and check again.');
  if (!steady(quiet1) || !steady(quiet2)) return out('unsure', 'The beats were uneven while the vest was quiet, so there is nothing to compare with. Wet the strap\u2019s pads, sit still and check again.');
  const quiet = (quiet1.rate + quiet2.rate) / 2;
  const few = (p) => p.heard < HEARD_VEST; // beats that are missing are no counted thumps
  const off = (p) => !few(p) && (Math.abs(p.rate / quiet - 1) > RATE_OFF + Math.abs(quiet1.rate - quiet2.rate) / quiet / 2
    || p.good < Math.min(quiet1.good, quiet2.good) - 0.1 || p.extra >= Math.max(quiet1.extra, quiet2.extra) + EXTRA);
  const during = [(echo?.alarm || off(h)) && 'Hug', off(flow) && 'Flow'].filter(Boolean);
  if (during.length) return out('maybe', `With ${during.join(' and ')} on, its beats did not look like they did in the quiet. Turn Sensation down, wet the strap, move it clear of the front of the vest, sit still and check again.`);
  if (few(h) || few(flow)) return out('unsure', 'The strap gave too few beats while the vest played, so this check has no answer. Wet its pads, close it firmly and check again.');
  if (!echo) return out('unsure', 'The thumps could not be compared with the beats, so this check has no answer.');
  return out('clear', 'With the vest on, its beats looked like they did in the quiet, and they did not keep time with the thumps. This holds for the strength you used: with more Sensation, check again. A strap that counts only a thump now and then can slip through here. The Lab keeps listening for that while Hug beats.');
}

/** The numbers are about the strap. Without these words they read like marks for Hug and Flow. */
export const CAPTION = '<strong>How well the strap read.</strong> This is not how well the vest worked.';
export const ROWS = {
  rate: 'Heart rate the strap gave', heard: 'Time the strap gave beats', good: 'Beats the strap read cleanly',
  extra: 'False beats the strap gave', step: 'Strap beats in step with the thumps (chance: 10 to 20%)',
};
export const PLAIN = `Hug beat at a plain ${PLAIN_BEAT} a minute here, because the strap gave no clear heart rate in the quiet. In the Lab its beat is set from your heart rate, so it can feel different there.`;

const ANSWERS = { clear: 'No sign that your strap hears the vest.', maybe: 'Your strap may be counting the vest.', unsure: 'This check could not tell.' };

const load = () => { try { return JSON.parse(localStorage.getItem(CHECK_KEY)) ?? {}; } catch { return {}; } };
const keep = (more) => { try { localStorage.setItem(CHECK_KEY, JSON.stringify({ ...load(), ...more })); } catch {} };

// --- The page ---

function boot() {
  // Right after an update the browser may still hand out the old sound script. The new one is on its way.
  if (!DeliveryCoordinator.prototype.setVestOn) {
    document.querySelector('main').innerHTML = '<p role="status">A new version is loading. Open this page again in a moment.</p>';
    navigator.serviceWorker?.addEventListener('controllerchange', () => location.reload());
    return;
  }
  const el = (id) => document.getElementById(id), show = (id, on) => el(id).classList.toggle('hidden', !on);
  const bus = new EventBus(), strap = new PolarH10(bus), band = new MuseAthena(bus), sound = new DeliveryCoordinator(bus);
  const seconds = () => performance.now() / 1000;
  new FeatureEngine(bus).start();

  let busy = null;      // 'feel', 'A', 'B' or 'check': one sound at a time
  let endsAt = 0, run = null, sensors = {}, heart = null;
  const felt = new Set();
  // Which one has the sway is drawn once, and stays so on this device.
  if (!load().sway) keep({ sway: Math.random() < 0.5 ? 'A' : 'B' });

  // --- Safety ---
  el('safety-words').innerHTML = SAFETY;
  const readIt = () => {
    if (!hasRead()) return;
    const box = document.createElement('details');
    box.innerHTML = `<summary>Who should not wear the vest</summary>${SAFETY}`;
    el('safety').replaceChildren(box);
    el('safety').removeAttribute('aria-labelledby');
  };
  el('safety-yes').addEventListener('click', () => { keepRead(); readIt(); refresh(); el('connect-strap').focus(); });
  readIt();

  // --- Sensors ---
  const connect = (id, sensor, name) => el(id).addEventListener('click', async () => {
    try { await (sensor.isConnected ? sensor.disconnect() : sensor.connect()); }
    catch (e) { el('sensors').textContent = `${name} did not connect. ${/cancelled|chosen/i.test(e.message) ? '' : e.message}`; }
  });
  connect('connect-strap', strap, 'The strap'); connect('connect-band', band, 'The headband');
  if (!navigator.bluetooth) {
    el('connect-strap').disabled = el('connect-band').disabled = true;
    el('sensors').textContent = 'This browser cannot connect to the strap. Use Chrome or Edge.';
  }
  const beating = () => !!(strap.isConnected && sensors.strap !== 'off' && heart);
  let since = { clear: null, unclear: null }; // from when on the strap has read clearly, or not
  const lasts = (k, sec) => since[k] !== null && seconds() - since[k] >= sec;
  const clear = () => beating() && lasts('clear', CLEAR);
  let knew = ''; // what the Start button last knew
  const sensorWords = () => {
    if (!strap.isConnected && !band.isConnected) return 'Nothing connected yet.';
    const s = !strap.isConnected ? 'Strap: not connected.' : !beating() ? 'Strap: connected, no beats yet. Wet its pads.' : clear() ? 'Strap: reading.' : 'Strap: not clear yet.';
    return band.isConnected ? `${s} Headband: ${{ good: 'reading', noisy: 'too noisy to read', 'not touching': 'not on the head' }[sensors.headband] ?? 'no signal yet'}.` : s;
  };
  bus.subscribe('Aetheria_State', (p) => {
    if (p.type !== 'sensor_status') return;
    el('connect-strap').textContent = strap.status === 'connecting' ? 'Connecting\u2026' : strap.isConnected ? 'H10 connected' : 'Connect H10';
    el('connect-band').textContent = band.status === 'connecting' ? 'Connecting\u2026' : band.isConnected ? 'Muse connected' : 'Connect Muse';
    if (p.status !== 'error') el('sensors').textContent = sensorWords();
    refresh();
  });

  // --- What is measured goes into the file, from the start of the check on ---
  const at = (t) => +(t - run.start).toFixed(3);
  bus.subscribe('Aetheria_RR', (p) => {
    if (p.hr_bpm) heart = p.hr_bpm;
    if (run?.open && p.rr_ms) run.beats.push({ t: at(p.beat_t ?? p.timestamp), rr: +p.rr_ms.toFixed(1), hr: p.hr_bpm });
  });
  bus.subscribe('Aetheria_IMU', (p) => { if (run?.open) run.head.push([at(p.timestamp), p.x, p.y, p.z, p.gx, p.gy, p.gz].map((v) => +(+v).toFixed(3))); });
  bus.subscribe('Aetheria_PPG', (p) => {
    const last = run?.light[run.light.length - 1];
    if (run?.open && p.batch && !(last && at(p.timestamp) - last.t < 1)) run.light.push({ t: at(p.timestamp), hr: p.heartRate ?? null, rate: p.rate, v: Array.from(p.batch.slice(-p.rate), (v) => +v.toFixed(3)) });
  });
  bus.subscribe('Aetheria_Features', (p) => {
    if (!p.sensors) return;
    sensors = p.sensors;
    const good = strap.isConnected && sensors.strap === 'good';
    since = { clear: good ? since.clear ?? seconds() : null, unclear: good ? null : since.unclear ?? seconds() };
    if (knew !== `${beating()} ${clear()}`) { knew = `${beating()} ${clear()}`; refresh(); }
    if ((strap.isConnected || band.isConnected) && el('sensors').textContent !== sensorWords()) el('sensors').textContent = sensorWords();
    el('heart').textContent = beating() ? `${heart} beats a minute.` : ''; // not read out: it changes all the time
    if (run?.open) run.seconds.push({ t: at(p.timestamp), strap: p.sensors.strap, headband: p.sensors.headband, rate: p.heart?.meanHR ?? null, wave: p.respiration?.breathRate ?? null });
  });

  // --- Sound ---
  async function play(mode, pace, sway = swayChosen()) {
    await sound.init();
    sound.setVestOn(true);
    sound.vest.sway = sway;
    sound.vest.setPace(pace);
    sound.vest.setMode(mode, 3);
  }
  const hush = () => sound.vest?.stop(3);
  setInterval(() => {
    sound.vest?.pump();
    if (busy && busy !== 'check' && seconds() >= endsAt) finishTry();
    if (busy === 'check') tick();
  }, 250);

  function refresh() {
    const ok = hasRead(), free = (who) => !(ok && (busy === null || busy === who));
    el('feel').disabled = free('feel'); el('feel-a').disabled = free('A'); el('feel-b').disabled = free('B');
    el('feel').textContent = busy === 'feel' ? 'Stop' : 'Feel Hug for 10 s';
    el('feel-a').textContent = busy === 'A' ? 'Stop A' : 'Feel A'; el('feel-b').textContent = busy === 'B' ? 'Stop B' : 'Feel B';
    el('start').disabled = !(ok && busy === null && clear());
    el('why-not').textContent = busy === 'check' ? '' : !ok ? 'Read the card at the top first.' : !strap.isConnected ? 'Connect the strap first.' : !beating() ? 'The strap gives no beats yet. Wet its pads.' : !clear() ? 'The strap is not clear yet. Wet its pads, close it firmly and sit still. This can take a minute or more. The check can start when the strap reads clearly.' : '';
    show('run', busy === 'check'); show('ab-ask', felt.size === 2);
  }

  // --- Ten seconds of Hug, half a minute of A or B ---
  async function tryOut(who, sec, mode, pace, sway) {
    if (busy === who) return finishTry();
    busy = who; endsAt = seconds() + sec;
    refresh();
    await play(mode, pace, sway);
    if (who !== 'feel') el('ab-now').textContent = `${who} is playing for half a minute.`;
  }
  function finishTry() {
    if (busy === 'A' || busy === 'B') {
      if (seconds() >= endsAt - 15) felt.add(busy); // half of it is enough to have felt it
      el('ab-now').textContent = felt.size === 2 ? 'Now choose.' : felt.size ? 'Now the other one.' : '';
    }
    busy = null; hush(); refresh();
  }
  el('feel').addEventListener('click', () => tryOut('feel', 10, 'hug', Math.min(PLAIN_BEAT, checkBeat(heart))));
  for (const who of ['A', 'B']) el(`feel-${who.toLowerCase()}`).addEventListener('click', () => tryOut(who, 30, 'flow', 6, load().sway === who));
  const said = () => {
    const { pick, sway } = load();
    if (!pick) return;
    for (const b of document.querySelectorAll('[data-pick]')) b.setAttribute('aria-pressed', String(b.dataset.pick === pick));
    el('ab-said').textContent = `You chose: ${pick === 'same' ? 'no difference' : pick}. ${sway} goes round from side to side at the top of the breath, the other one only swells. Flow in the Lab now ${pick === sway ? 'goes round too' : 'only swells'}.`;
    show('ab-ask', true); show('save-ab', true);
  };
  for (const b of document.querySelectorAll('[data-pick]')) b.addEventListener('click', () => { keep({ pick: b.dataset.pick, pickedAt: new Date().toISOString() }); said(); });

  // --- The check ---
  let awake = null;
  const stayAwake = async () => { try { awake = await navigator.wakeLock?.request('screen'); } catch {} };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && busy === 'check') stayAwake(); });

  el('start').addEventListener('click', async () => {
    busy = 'check';
    await sound.init(); // the press of the button lets the sound start
    sound.setVestOn(true);
    run = { open: true, start: seconds(), made: new Date().toISOString(), volume: savedVolume(), part: -1, parts: [], beats: [], thumps: [], seconds: [], head: [], light: [], beat: null };
    show('result', false);
    refresh(); stayAwake(); tick();
    el('run').scrollIntoView({ block: 'center' }); el('stop').focus({ preventScroll: true });
  });
  el('stop').addEventListener('click', () => finish());

  function tick() {
    const t = seconds() - run.start, i = Math.floor(t / PART_SEC);
    if (i >= PARTS.length) return finish();
    if (i !== run.part) {
      closePart(i * PART_SEC);
      run.part = i;
      const p = PARTS[i];
      if (p.mode === 'hug') {
        const q = readPart(run.beats, PART_SEC / 2 - SKIP, PART_SEC), rate = steady(q) ? q.rate : null;
        run.beat = checkBeat(rate); run.plain = !rate;
        play('hug', run.beat);
      }
      else if (p.mode === 'flow') play('flow', FLOW_PACE);
      else hush();
      el('run-part').textContent = p.name;
    }
    const say = t - (run.beats.at(-1)?.t ?? 0) > NO_BEATS ? 'The strap gives no beats. Wet its pads, or press Stop.'
      : i === 0 && t > UNCLEAR && lasts('unclear', UNCLEAR) ? 'The strap is not clear, so this check may not be able to tell. Press Stop, wet its pads and start again.' : PARTS[i].say;
    if (el('run-say').textContent !== say) el('run-say').textContent = say;
    const left = Math.ceil((i + 1) * PART_SEC - t);
    el('run-left').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    document.querySelectorAll('.parts i').forEach((bar, k) => { bar.style.width = `${100 * Math.max(0, Math.min(1, t / PART_SEC - k))}%`; });
  }
  /** Write down the part that has just run to its end. */
  function closePart(to) {
    if (run.part < 0) return;
    const p = PARTS[run.part];
    run.parts.push({ key: p.key, from: run.part * PART_SEC, to, pace: p.mode === 'hug' ? run.beat : p.mode === 'flow' ? FLOW_PACE : null, ...(p.mode === 'hug' && { plain: run.plain }) });
  }

  function finish() {
    if (busy !== 'check') return;
    const t = seconds() - run.start, whole = t >= PARTS.length * PART_SEC;
    if (whole) closePart(PARTS.length * PART_SEC);
    run.thumps = (sound.vest?.thumps(run.start) ?? []).map(at);
    run.open = false; run.sec = +t.toFixed(1);
    busy = null; hush(); awake?.release().catch(() => {}); awake = null;
    run.result = judge(run.beats, run.thumps, run.parts);
    keep({ at: run.made, answer: run.result.answer });
    showResult(run.result, run.plain);
    refresh();
    el('result').scrollIntoView({ block: 'start' }); el('answer').focus({ preventScroll: true });
  }

  function showResult({ answer, why, parts, echo }, plain) {
    el('answer').textContent = ANSWERS[answer]; el('answer-why').textContent = why;
    el('plain-beat').textContent = plain ? PLAIN : ''; show('plain-beat', !!plain);
    const cell = (v, f) => (v == null ? '--' : f(v)), pct = (v) => `${Math.round(v * 100)}%`, get = (k, n, f) => cell(parts[k]?.[n], f);
    const row = (name, f) => `<tr><th scope="row">${name}</th>${PARTS.map((p) => `<td>${f(p.key)}</td>`).join('')}</tr>`;
    el('numbers').innerHTML = `<caption>${CAPTION}</caption><thead><tr><td></td>${PARTS.map((p) => `<th scope="col">${p.during}</th>`).join('')}</tr></thead><tbody>`
      + row(ROWS.rate, (k) => get(k, 'rate', (v) => v.toFixed(0))) + row(ROWS.heard, (k) => get(k, 'heard', pct)) + row(ROWS.good, (k) => get(k, 'good', pct))
      + row(ROWS.extra, (k) => falseBeats(parts[k])) + row(ROWS.step, (k) => (k === 'hug' ? cell(echo?.share, pct) : '')) + '</tbody>';
    show('numbers', Object.keys(parts).length > 0); show('result', true);
  }

  // --- The file ---
  const save = () => {
    const { sway, pick, pickedAt } = load();
    const data = { kind: 'aetheria-vest-check', version: 1, device: 'woojer_vest_4', volume: run?.volume ?? savedVolume(), channels: countChannels(),
      feel: { sway, pick: pick ?? null, pickedAt: pickedAt ?? null },
      ...(run && { made: run.made, seconds: run.sec, parts: run.parts, result: run.result, beats: run.beats, thumps: run.thumps, each_second: run.seconds, head_movement: run.head, light: run.light }) };
    const a = document.createElement('a'), url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.href = url; a.download = `aetheria-vest-check_${new Date(run?.made ?? Date.now()).toLocaleString('sv').slice(0, 16).replace(/[: ]/g, '-')}.json`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  el('save').addEventListener('click', save); el('save-ab').addEventListener('click', save);

  // --- Channels ---
  function countChannels() {
    try { const c = new AudioContext(), n = c.destination.maxChannelCount; c.close(); return n; } catch { return null; }
  }
  const channels = () => {
    const n = countChannels();
    el('channels').textContent = n === null ? 'This browser does not say.' : n > 2
      ? `Your sound output reports ${n} channels. That is more than two: please tell us, at Aetheria432@pm.me.`
      : `Your sound output reports ${n} channel${n === 1 ? '. Flow needs 2 (stereo) for its sway.' : 's: stereo, left and right.'}`;
  };
  navigator.mediaDevices?.addEventListener('devicechange', channels);
  channels();

  // --- Volume ---
  const volume = el('volume'), word = () => { el('volume-value').textContent = `${volume.value}%`; };
  volume.value = Math.round(savedVolume() * 100);
  volume.addEventListener('input', () => { sound.setVolume(volume.value / 100); word(); });
  word();

  window.addEventListener('beforeunload', (e) => { if (busy === 'check') { e.preventDefault(); e.returnValue = ''; } });
  said(); refresh();
}

if (globalThis.document?.getElementById('run-left')) boot();
