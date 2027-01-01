// main.js
// Bootstrap module — wires together all Phase 1 modules.
// Creates the event bus, sensors, signal panel, and dashboard.

import { bus } from './streams/event-bus.js';
import { SensorHealthMonitor } from './streams/sensor-health.js';
import { StreamRegistry } from './streams/stream-registry.js';
import { PolarH10 } from './sensors/polar-h10.js';
import { MuseAthena } from './sensors/muse-athena.js';
import { SignalPanel } from './viz/signal-panel.js';
import { LiveDashboard } from './viz/live-dashboard.js';
import { CoherencePanel } from './viz/coherence-panel.js';
import { FeatureEngine } from './features/feature-engine.js';
import { CoherenceEngine } from './coherence/coherence-vector.js';
import { DeliveryCoordinator } from './delivery/delivery-coordinator.js';
import { PolicyEngine } from './policy/state-machine.js';
import { BCSEngine } from './bcs/bcs-engine.js';
import { SessionRecorder } from './recording/session-recorder.js';
import { generateReport, vestReport, vestSentences } from './recording/session-report.js';
import { SessionStore } from './recording/session-store.js';
import { savedVolume, savedHeartbeat, saveHeartbeat } from './delivery/delivery-coordinator.js';
import { buildTaggerExport, TAGGER_URL } from './recording/tagger-export.js';
import { IntervalLab } from './viz/interval-lab.js';
import { analyzeSession, buildIntervalExport } from './coherence/interval-session.js';
import { VestController } from './vest/vest-controller.js';
import { VestPanel, hasRead } from './viz/vest-panel.js';

// Global app state
const health = new SensorHealthMonitor(bus);

const app = {
  bus,
  health,
  registry: new StreamRegistry(bus),
  polarH10: new PolarH10(bus),
  museAthena: new MuseAthena(bus),
  signalPanel: null,
  featureEngine: null,
  coherenceEngine: null,
  bcsEngine: null,
  delivery: null,
  policy: null,
  policyConfig: null,
  recorder: null,
  frequencies: null,
  coherencePanel: null,
  dashboard: null,
  intervalLab: null,
  vest: null,
  vestPanel: null,
  lastSession: null,
  sessionActive: false
};

let wakeLockSentinel = null;
let pendingSessionData = null;
let pendingSaved = false;   // has a file of it been downloaded?
let changing = false;       // a start or stop is under way
const store = new SessionStore();

// Expose app for console debugging
window.aetheria = app;

// --- Initialization ---

async function init() {
  // The bar says what to do first, from the first moment
  showNow('idle');
  updateStartButton();

  // Check Web Bluetooth support
  if (!navigator.bluetooth) {
    document.getElementById('ble-warning').classList.add('visible');
    document.getElementById('btn-connect-h10').disabled = true;
    document.getElementById('btn-connect-muse').disabled = true;
    console.warn('Web Bluetooth not supported in this browser');
  }

  // Register all known streams for buffering
  app.registry.registerAll();

  // Start sensor health monitor (detects stale streams)
  app.health.start();

  // Surface staleness in the dashboard
  bus.subscribe('sensor_stale', ({ stream, regimes, ageSec }) => {
    console.warn(`SENSOR STALE: ${stream} (${ageSec.toFixed(1)}s) — affects ${regimes.join(', ')}`);
    if (app.dashboard) {
      app.dashboard.addLogEntry(
        `Sensor stale: ${stream} (${ageSec.toFixed(1)}s) — ${regimes.join(', ')} offline`,
        'error'
      );
    }
  });

  bus.subscribe('sensor_recovered', ({ stream, regimes }) => {
    console.info(`SENSOR RECOVERED: ${stream} — regimes back online: ${regimes.join(', ')}`);
    if (app.dashboard) {
      app.dashboard.addLogEntry(
        `Sensor recovered: ${stream} — ${regimes.join(', ')} back online`,
        'sensor'
      );
    }
  });

  // Initialize visualization
  const signalContainer = document.getElementById('signal-container');
  app.signalPanel = new SignalPanel(bus, signalContainer);
  app.signalPanel.init();
  app.signalPanel.start();

  // Initialize feature engine (Phase 2: runs at 1 Hz)
  app.featureEngine = new FeatureEngine(bus);
  app.featureEngine.start();

  // Initialize coherence engine (Phase 3: TCS at 1 Hz)
  app.coherenceEngine = new CoherenceEngine(bus);
  app.coherenceEngine.start();

  // Initialize BCS engine (Phase 7: proof layer, ~0.1 Hz)
  app.bcsEngine = new BCSEngine(bus, app.policyConfig);
  app.bcsEngine.start();

  // Initialize delivery (Phase 4: audio + haptic)
  app.delivery = new DeliveryCoordinator(bus);
  app.delivery.start();
  initVest();

  // Load frequency library + policy config
  try {
    const [freqResp, configResp] = await Promise.all([
      fetch('config/frequencies.json'),
      fetch('config/policy.json')
    ]);
    app.frequencies = await freqResp.json();
    app.policyConfig = await configResp.json();
    app.delivery.config = app.policyConfig;
    initFrequencySelector();
  } catch (e) {
    console.warn('Could not load config:', e);
  }

  // Listen for baseline calibration from state machine
  bus.subscribe('Aetheria_State', (p) => {
    if (p.type === 'calibrate_baseline' && p.history) {
      app.coherenceEngine.calibrate(p.history, p.totals);
    }
    if (p.type === 'state_transition') {
      app.dashboard.addLogEntry(p.message, 'decision');
    }
    if (p.type === 'sensor_status' && p.previousStatus === 'streaming' && p.status === 'disconnected') {
      // Gone by itself or by hand: the button offers to connect again, and does not go on saying Connected.
      const h10 = p.sensor === 'Polar H10', btn = document.getElementById(h10 ? 'btn-connect-h10' : 'btn-connect-muse');
      btn.textContent = h10 ? 'Connect H10' : 'Connect Muse';
      btn.classList.remove('connected');
      updateStartButton();
    }
    if (p.type === 'session_info') {
      const s = p;
      document.getElementById('current-state').textContent = s.state || 'IDLE';
      document.getElementById('session-time').textContent = formatTime(s.sessionTime);
      document.getElementById('state-time').textContent = formatTime(s.stateTime);
      const tone = document.getElementById('current-frequency');
      if (s.frequency) tone.textContent = `${s.frequency.frequency_hz} Hz · ${s.frequency.name}`;
      tone.style.display = s.frequency ? '' : 'none';
      if (app.sessionActive) showNow(s.phase === 'baseline' ? 'start' : s.frequency ? 'tone' : 'hold');
      showSessionLine(s.line);
      document.getElementById('now-bar').classList.toggle('brief', document.getElementById('session-line').textContent.length < 80);
      if (s.cascade) {
        document.getElementById('cascade-info').textContent =
          `${s.cascade} (${(s.anchor || 0).toFixed(2)})`;
        document.getElementById('cascade-info').style.display = '';
      }
      updateBaselineBanner(s);
    }
    if (p.type === 'phase') {
      app._currentPhase = p.phase;
      updateBaselineBannerPhase(p.phase);
    }
    if (p.type === 'baseline_classified') {
      app._baselineStats = p.baseline;
      app._classification = p.classification;
      showArrivalChip(p.classification);
      const page = document.body, at = barsAt(), before = page.scrollHeight, nearBars = Math.abs(page.scrollTop - at) < 90;
      showArrivalSummary(p.classification);
      if (nearBars) scrollPage(true); // the card asks something: let it come into view under the bars. No further: with the vest on, its words have to stay there
      else if (page.scrollTop > at) page.scrollTop += page.scrollHeight - before; // further down: what is being looked at stays where it is
      app.dashboard.addLogEntry(`Arrival state classified: ${p.classification}`, 'system');
    }
    if (p.type === 'classification_shift') {
      app._classification = p.to;
      showArrivalChip(p.to);
      app.dashboard.addLogEntry(`Classification shifted: ${p.from} → ${p.to}`, 'decision');
    }
    if (p.type === 'baseline_extended') {
      app.dashboard.addLogEntry(`Baseline extended (${p.extension}) — ${p.reason}`, 'system');
    }
    if (p.type === 'hold' && p.message) app.dashboard.addLogEntry(p.message, 'system');
    if (p.type === 'session_complete') endSession(p.reason);
  });

  // How things stand compared with this person's start (spec §5). The scores themselves never move.
  bus.subscribe('Aetheria_Coherence', (p) => {
    updateSinceStart(p.versusStart);
  });

  // A tone tried out by hand, outside a session: its name stands where the session's tone stands.
  bus.subscribe('Aetheria_Audio', (p) => {
    if (app.sessionActive) return;
    const tone = document.getElementById('current-frequency'), on = p.action === 'play';
    if (on) tone.textContent = `${p.frequency_hz} Hz · ${p.name}`;
    tone.style.display = on ? '' : 'none';
    document.body.classList.toggle('trying', on);
    showNow(on ? 'trying' : 'idle');
  });

  // Initialize coherence panel
  const coherenceContainer = document.getElementById('coherence-container');
  app.coherencePanel = new CoherencePanel(bus);
  app.coherencePanel.init(coherenceContainer);
  app.coherencePanel.start();

  // Initialize dashboard (log, status, session info)
  app.dashboard = new LiveDashboard(bus);
  app.dashboard.init();

  // Initialize the Interval Analysis Lab (shared IntervalAnalysis module).
  // The lib is loaded as a classic <script> before this module, so it lives on
  // window. Validate both shared engines on boot via their self-tests.
  initIntervalLab();

  // Wire up live metrics from bus
  initLiveMetrics();

  // Wire up data flow monitor
  initDataFlowMonitor();

  // Arrival-state summary modal wiring
  initArrivalSummaryButtons();

  // Wire up buttons
  document.getElementById('btn-connect-h10').addEventListener('click', connectH10);
  document.getElementById('btn-connect-muse').addEventListener('click', connectMuse);
  document.getElementById('btn-start').addEventListener('click', toggleSession);

  // Session complete modal buttons
  document.getElementById('btn-download-full').addEventListener('click', () => {
    if (!pendingSessionData) return;
    const blob = new Blob([JSON.stringify(pendingSessionData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aetheria-session-${pendingSessionData.metadata.sessionId}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    pendingSaved = true;
    askBeforeClearing(false);
  });
  document.getElementById('btn-export-tagger').addEventListener('click', () => {
    if (!pendingSessionData) return;
    downloadTaggerExport(pendingSessionData);
    document.getElementById('tagger-export-confirm').classList.remove('hidden');
  });
  document.getElementById('btn-new-session').addEventListener('click', () => {
    if (pendingSaved) dismissSessionComplete();
    else askBeforeClearing(true);
  });
  document.getElementById('btn-clear-yes').addEventListener('click', dismissSessionComplete);
  document.getElementById('btn-clear-no').addEventListener('click', () => askBeforeClearing(false));
  document.getElementById('btn-stop-over').addEventListener('click', () => endSession()); // the one in the bar presses this one (index.html)
  document.getElementById('btn-stop-tone').addEventListener('click', stopTone);
  initSoundSliders();

  // Set tagger URLs from constant (not hardcoded in HTML)
  document.getElementById('tagger-link-text').href = TAGGER_URL;
  document.getElementById('tagger-link-text').textContent = TAGGER_URL.replace('https://', '');
  document.getElementById('tagger-link-btn').href = TAGGER_URL;
  document.getElementById('tutorial-tagger-link').href = TAGGER_URL;

  // Re-acquire wake lock when tab becomes visible again
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && app.sessionActive) {
      await acquireWakeLock();
    }
  });

  // Leaving in the middle of a session: the browser asks first. What was recorded is saved either way.
  window.addEventListener('beforeunload', (e) => {
    if (app.sessionActive || (pendingSessionData && !pendingSaved && !store.ok)) { e.preventDefault(); e.returnValue = ''; }
  });
  window.addEventListener('pagehide', () => { store.save(); });

  // A session that was still open when the page last closed
  await store.open();
  const left = await store.latest().catch(() => null);
  if (left && left.streams.coherence.length) {
    const minutes = Math.round(left.streams.coherence[left.streams.coherence.length - 1].t / 60);
    attachIntervalAnalysis(left);
    store._claim(left.metadata.sessionId); // another window leaves it alone while it is shown here
    showSessionComplete(left, `This session from ${new Date(left.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} (${minutes} min) was still open when the page closed. It is saved in this browser.`);
  } else if (left) {
    store.remove(left.metadata.sessionId);
  }

  // Handle window resize
  window.addEventListener('resize', () => {
    app.signalPanel.resize();
  });

  console.log('Aetheria Coherence Lab initialized (Phase 1)');
  app.dashboard.addLogEntry('Lab initialized. Connect sensors to begin.', 'system');
}

// --- Sensor Connection ---

async function connectH10() {
  const btn = document.getElementById('btn-connect-h10');

  if (app.polarH10.isConnected) {
    await app.polarH10.disconnect();
    btn.textContent = 'Connect H10';
    btn.classList.remove('connected');
    updateStartButton();
    return;
  }

  btn.textContent = 'Connecting...';
  btn.disabled = true;

  try {
    await app.polarH10.connect();
    btn.textContent = 'H10 Connected';
    btn.classList.add('connected');
    btn.disabled = false;
    app.dashboard.addLogEntry('Polar H10 connected — HR + R-R', 'sensor');
  } catch (err) {
    btn.textContent = 'Connect H10';
    btn.disabled = false;
    app.dashboard.addLogEntry(`H10 connection failed: ${err.message}`, 'error');
  }

  updateStartButton();
}

async function connectMuse() {
  const btn = document.getElementById('btn-connect-muse');

  if (app.museAthena.isConnected) {
    await app.museAthena.disconnect();
    btn.textContent = 'Connect Muse';
    btn.classList.remove('connected');
    updateStartButton();
    return;
  }

  btn.textContent = 'Connecting...';
  btn.disabled = true;

  try {
    await app.museAthena.connect();
    btn.textContent = 'Muse Connected';
    btn.classList.add('connected');
    btn.disabled = false;
    app.dashboard.addLogEntry('Muse S Athena connected — EEG + fNIRS + PPG + IMU', 'sensor');
  } catch (err) {
    btn.textContent = 'Connect Muse';
    btn.disabled = false;
    app.dashboard.addLogEntry(`Muse connection failed: ${err.message}`, 'error');
  }

  updateStartButton();
}

function updateStartButton() {
  const btn = document.getElementById('btn-start');
  // Stop is never locked, not even when both sensors have dropped.
  btn.disabled = !app.sessionActive && !(app.polarH10.isConnected || app.museAthena.isConnected);
  // And what to do first, in words. Without Web Bluetooth the note under the header says it.
  document.getElementById('now-next').textContent = !btn.disabled ? 'Ready. Press Start Session.'
    : navigator.bluetooth ? 'First connect the H10 strap or the Muse headband.' : '';
}

/** What the bar above the panels shows: 'idle', 'trying', 'start', 'tone' or 'hold' (see .now-bar in index.html). */
function showNow(what) {
  const bar = document.getElementById('now-bar');
  if (bar.dataset.now !== what) bar.dataset.now = what;
}

/** On a phone the page scrolls: at the start of a session to the time, the line and Stop, at its end back to the top. */
const scrollPage = (toBars) => { document.body.scrollTop = toBars ? barsAt() : 0; };
function barsAt() {
  const above = document.querySelector('.info-bar');
  return above.offsetTop + above.offsetHeight;
}

// --- Screen Wake Lock (prevents sleep during active sessions) ---

async function acquireWakeLock() {
  if (!('wakeLock' in navigator)) {
    console.warn('[WakeLock] API not supported — screen may sleep during session');
    return;
  }
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    console.log('[WakeLock] Screen wake lock acquired');
    wakeLockSentinel.addEventListener('release', () => {
      console.log('[WakeLock] Screen wake lock released');
    });
  } catch (err) {
    console.warn('[WakeLock] Could not acquire:', err.message);
  }
}

async function releaseWakeLock() {
  if (wakeLockSentinel) {
    await wakeLockSentinel.release();
    wakeLockSentinel = null;
  }
}

// --- Session Control ---

async function toggleSession() {
  if (app.sessionActive) return endSession();
  if (changing) return;
  changing = true;
  const btn = document.getElementById('btn-start');
  try {
    // Initialize audio on user gesture (required by Chrome)
    await app.delivery.init();

    // Reset per-session state on shared singleton engines. The CoherenceEngine
    // and FeatureEngine are created once at init(); without reset, z-scorer
    // calibration from the previous session's baseline persists and distorts
    // the new session's pre-calibration scores (symptom: GUT coherence stuck
    // at ~0.05 with sd≈0.003 in one recorded session).
    app.coherenceEngine.reset();
    app.featureEngine.reset();
    app.bcsEngine.reset();

    // Start recording, and save it in the browser as it goes
    const sessionId = new Date().toISOString().slice(0, 10) + '_' + Date.now();
    app.recorder = new SessionRecorder(bus, sessionId);
    app.recorder.start();
    store.follow(app.recorder);
    hideArrivalSummary();
    document.getElementById('arrival-chip').classList.remove('visible');

    // Create and start the policy engine
    app.policy = new PolicyEngine(bus, app.policyConfig || {}, app.frequencies || []);
    app.policy.start();
    tellPolicy();

    app.sessionActive = true;
    document.body.classList.remove('trying');
    document.body.classList.add('in-session');
    showNow('start');
    scrollPage(true);
    app.dashboard.startSession();
    btn.textContent = 'Stop Session';
    btn.style.borderColor = 'var(--error)';
    btn.style.color = 'var(--error)';
  } finally {
    changing = false;
  }
  await acquireWakeLock();
}

/**
 * End the session: the person pressed Stop, or it came to its own end.
 * @param {string} [reason] why it ended by itself; empty when the person stopped it
 */
async function endSession(reason) {
  if (!app.sessionActive) return;
  app.sessionActive = false;
  document.body.classList.remove('in-session');
  document.getElementById('current-frequency').style.display = 'none';
  showNow('idle');
  scrollPage(false);
  const btn = document.getElementById('btn-start');
  btn.textContent = 'Start Session';
  btn.style.borderColor = '';
  btn.style.color = '';
  updateStartButton();
  showSessionLine(null);
  app.vestPanel.closeCard();
  for (const id of ['tutorial-modal', 'links-modal', 'interval-lab-modal']) document.getElementById(id)?.classList.add('hidden'); // what lies open would cover the end card
  document.querySelector('.app').inert = false;
  updateBaselineBannerPhase('idle');
  hideArrivalSummary();

  if (!reason && app.policy) app.policy.stop();
  app.policy = null;
  app.delivery.stopPlayback();

  // Stop recording and generate report
  const recorder = app.recorder;
  recorder.stop();
  const ended = reason || 'You stopped the session';
  recorder.toJSON().metadata.endReason = ended;
  store.finish();
  const sessionData = recorder.toJSON();

  // Interval analysis (shared module): score the delivered cascade and the
  // full 27-frequency library, then attach to the session so it rides along
  // in both the full export and the tagger export.
  attachIntervalAnalysis(sessionData);
  app.lastSession = sessionData;

  const report = generateReport(sessionData);
  const n = (v) => v ?? '--';

  app.dashboard.addLogEntry(
    `Session report: TCS ${n(report.baselineTcs)}→${n(report.finalTcs)} (peak ${n(report.peakTcs)}), ` +
    `${report.frequenciesPlayed.length} frequencies, ` +
    `${report.advances} advances, ${report.pivots} pivots`,
    'system'
  );

  const ia = sessionData.intervalAnalysis;
  if (ia) {
    app.dashboard.addLogEntry(
      `Interval coherence: cascade ${ia.cascade.coherenceScore} (${ia.cascade.classification}), ` +
      `3-6-9 ${(ia.cascade.ratio369 * 100).toFixed(0)}% · library ${ia.library.coherenceScore} · ` +
      `duration ${ia.duration.actualMinutes} min` +
      (ia.duration.protocol ? ` (usual for ${ia.duration.regime}: ${ia.duration.protocol.min} to ${ia.duration.protocol.max})` : ''),
      'system'
    );
  }

  console.log('Session report:', report);
  app.dashboard.addLogEntry(reason ? `Session ended: ${reason}` : 'Session stopped by user', 'system');
  const minutes = Math.floor(report.durationSec / 60);
  showSessionComplete(sessionData, reason
    ? `Your session has come to its end after ${minutes} minutes. ${plainReason(reason)}`
    : `You stopped after ${minutes === 1 ? '1 minute' : `${minutes} minutes`}.`);

  await releaseWakeLock();
}

/** Why a session ended, in words anyone can follow. */
function plainReason(reason) {
  if (/Time to close/.test(reason)) return 'The time for this session was up.';
  if (/Goal reached|coherence held/.test(reason)) return 'You held your best level.';
  if (/as you chose/.test(reason)) return 'You chose to hold, with no tone playing.';
  if (/Holding without a tone/.test(reason)) return 'It was holding, with no tone playing.';
  if (/already high at the start/.test(reason)) return 'Every part was already high at your start.';
  if (/on your own by the end/.test(reason)) return 'By the end you were steady on your own.';
  if (/Steady on your own/.test(reason)) return 'You were steady on your own the whole way.';
  if (/No steady signal/.test(reason)) return 'There was no steady signal any more, so it stopped here.';
  if (/No signal/.test(reason)) return 'No signal was coming in from the strap or the headband.';
  if (/stagnat|exhausted|destabil/i.test(reason)) return 'More tones were no longer changing anything.';
  return '';
}

// --- Interval analysis attach (shared module) ---

function attachIntervalAnalysis(sessionData) {
  const IA = window.IntervalAnalysis;
  if (!IA) return;
  try {
    const analysis = analyzeSession(sessionData, IA, app.frequencies || []);
    sessionData.intervalAnalysis = buildIntervalExport(analysis);
  } catch (e) {
    console.warn('[IntervalAnalysis] failed to attach:', e);
  }
}

// --- Session Complete ---

function showSessionComplete(sessionData, message) {
  pendingSessionData = sessionData;
  pendingSaved = false;
  askBeforeClearing(false);
  document.getElementById('session-complete-message').textContent = message;
  const vest = vestSentences(vestReport(sessionData)).join('\n'); // one thing a line
  document.getElementById('session-complete-vest').textContent = vest;
  document.getElementById('session-complete-vest').classList.toggle('hidden', !vest);
  document.getElementById('tagger-export-confirm').classList.add('hidden');
  const modal = document.getElementById('session-complete-modal');
  modal.classList.remove('hidden');
  modal.scrollTop = 0;
  document.querySelector('.app').inert = true; // the keyboard stays with the card
  modal.querySelector('h1').focus();
}

/** "Start New Session" with nothing downloaded: ask first. */
function askBeforeClearing(on) {
  document.getElementById('clear-confirm').classList.toggle('hidden', !on);
  if (on) document.getElementById('clear-confirm').scrollIntoView({ block: 'nearest' });
}

function downloadTaggerExport(fullSession) {
  const exportObj = buildTaggerExport(fullSession);
  const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const date = fullSession.metadata.startTime.split('T')[0];
  a.download = `aetheria-tagger-export_${fullSession.metadata.sessionId}_${date}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function dismissSessionComplete() {
  if (pendingSessionData) store.remove(pendingSessionData.metadata.sessionId);
  pendingSessionData = null;
  app.recorder = null;
  document.getElementById('session-complete-modal').classList.add('hidden');
  document.querySelector('.app').inert = !!document.querySelector('.modal-overlay:not(.hidden)'); // the guide may still be open
  document.getElementById('btn-start').focus({ preventScroll: true });
}

function formatTime(sec) {
  if (!sec || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

// --- Live Metrics Display ---

function initLiveMetrics() {
  const show = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  let headbandOn = false, strapOn = false;

  // HR and RR from the Polar H10
  bus.subscribe('Aetheria_RR', (payload) => {
    // A strap without contact can go on repeating its last heart rate, with no beats in it.
    if (countsThumps()) return;
    if (payload.hr_bpm && (payload.rr_ms || strapOn)) show('metric-hr', Math.round(payload.hr_bpm));
    if (payload.rr_ms) show('metric-rr', Math.round(payload.rr_ms));
  });

  // Every second: what is really being measured. A number whose sensor has gone quiet comes down.
  bus.subscribe('Aetheria_Features', (p) => {
    if (p.type !== 'all_features') return;
    strapOn = p.sensors.strap !== 'off';
    if (!strapOn || countsThumps()) { show('metric-hr', '--'); show('metric-rr', '--'); }
    show('metric-breath', !countsThumps() && p.respiration?.breathRate ? p.respiration.breathRate.toFixed(0) : '--');
    headbandOn = p.sensors.headband === 'good';
    show('metric-eeg-quality', p.sensors.headband === 'off' ? '--' : `${p.sensors.eeg.count} of 4`);
    show('metric-eeg-unit', { noisy: 'too noisy to read', 'not touching': 'not on the head' }[p.sensors.headband] ?? 'touching');
    if (!headbandOn) show('metric-ppg', '--');
  });

  // Pulse from the headband's light sensor
  bus.subscribe('Aetheria_PPG', (payload) => {
    show('metric-ppg', headbandOn && payload.heartRate ? payload.heartRate : '--');
  });
}

// --- The vest ---

const VEST_MODE_KEY = 'aetheria_vest_mode';
const VEST_MODES = ['off', 'tone', 'flow', 'hug'];
const VEST_CLEARS_SEC = 95; // this long after Flow or Hug has stopped, nothing of it is left in the readings
const vestNow = { on: false, leads: false, trusted: true, ledAt: -Infinity };

/** The strap may be counting the vest's own thumps as heartbeats. */
const countsThumps = () => vestNow.leads && !vestNow.trusted;
/** Is what is measured now, or was up to a moment ago, measured under Flow or Hug? */
const withVest = () => vestNow.leads || performance.now() / 1000 - vestNow.ledAt < VEST_CLEARS_SEC;
const tellPolicy = () => app.policy?.setVest({ on: vestNow.on, leads: vestNow.leads });

/** Choose what the vest does. Only what the person chose is remembered. */
function setVestMode(mode) {
  Object.assign(vestNow, { on: mode !== 'off', leads: false, trusted: true });
  app.vestPanel.setMode(mode);
  app.vest.setMode(mode); // says at once what it will do
  tellPolicy();
}

function initVest() {
  app.vest = new VestController({ bus, delivery: app.delivery });
  const choose = (mode) => {
    try { localStorage.setItem(VEST_MODE_KEY, mode); } catch {}
    setVestMode(mode);
    app.dashboard.addLogEntry(`Vest: ${mode[0].toUpperCase()}${mode.slice(1)}`, 'system');
  };
  app.vestPanel = new VestPanel(bus, { choose, easeOff: () => app.vest.easeOff() });
  document.getElementById('vest-bar').classList.remove('hidden'); // hidden until something answers it
  bus.subscribe('Aetheria_Vest', (p) => {
    vestNow.leads = p.voice === 'flow' || p.voice === 'hug';
    vestNow.trusted = p.heartTrusted !== false;
    if (vestNow.leads) vestNow.ledAt = p.timestamp;
    tellPolicy();
  });
  bus.subscribe('Aetheria_Coherence', () => document.getElementById('with-vest').classList.toggle('hidden', !withVest()));

  let saved = null;
  try { saved = localStorage.getItem(VEST_MODE_KEY); } catch {}
  setVestMode(VEST_MODES.includes(saved) && hasRead() ? saved : 'off');
}

// --- Data Flow Monitor ---
// Shows live sample counts per stream so you can see what's actually arriving

function initDataFlowMonitor() {
  const flowEl = document.getElementById('data-flow');
  if (!flowEl) return;

  const counters = {};
  const streams = ['Aetheria_ECG', 'Aetheria_RR', 'Aetheria_EEG', 'Aetheria_PPG', 'Aetheria_fNIRS', 'Aetheria_IMU'];

  for (const stream of streams) {
    counters[stream] = 0;
    bus.subscribe(stream, () => { counters[stream]++; });
  }

  setInterval(() => {
    const parts = [];
    for (const stream of streams) {
      const shortName = stream.replace('Aetheria_', '');
      const count = counters[stream];
      parts.push(`<span${count > 0 ? ' class="on"' : ''}>${shortName}:${count}</span>`);
    }
    flowEl.innerHTML = parts.join(' ');
  }, 1000);
}

// --- Interval Analysis Lab (shared IntervalAnalysis module) ---

function initIntervalLab() {
  const IA = window.IntervalAnalysis;
  const btn = document.getElementById('btn-intervals');

  if (!IA) {
    // Shared lib failed to load — hide the entry point rather than 500 on click.
    if (btn) btn.style.display = 'none';
    console.warn('[IntervalLab] window.IntervalAnalysis not found — lab disabled');
    return;
  }

  // Validate both shared engines (spec Phase 1 / cross-app consistency).
  try {
    const ia = IA.selfTest();
    const msg = `Interval module self-test: ${ia.passed}/${ia.total} passed`;
    app.dashboard.addLogEntry(msg, ia.failed ? 'error' : 'system');
    if (window.PrescriptionEngine) {
      const pe = window.PrescriptionEngine.selfTest();
      app.dashboard.addLogEntry(
        `Prescription engine self-test: ${pe.passed}/${pe.total} passed`,
        pe.failed ? 'error' : 'system'
      );
    }
  } catch (e) {
    console.warn('[IntervalLab] self-test error:', e);
  }

  app.intervalLab = new IntervalLab({
    IA,
    PE: window.PrescriptionEngine,
    getFrequencies: () => app.frequencies || [],
    getLastSession: () => app.lastSession,
  });
  app.intervalLab.mount();

  if (btn) btn.addEventListener('click', () => app.intervalLab.open());
}

// --- Frequency Selector (Phase 4: manual delivery test) ---

async function stopTone() {
  // In a session the vest would begin again by itself. Stop means stop: it stays off until it is chosen again.
  if (app.sessionActive && vestNow.on) { setVestMode('off'); app.dashboard.addLogEntry('Vest: Off', 'system'); }
  await app.delivery.stopPlayback();
  app.dashboard.addLogEntry('Playback stopped', 'system');
}

function initFrequencySelector() {
  const container = document.getElementById('freq-selector');
  if (!container || !app.frequencies) return;

  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Tone to try');

  const opt0 = document.createElement('option');
  opt0.value = '';
  opt0.textContent = 'Try a tone…';
  select.appendChild(opt0);

  // Group by regime with Seed/Bloom labels
  const groups = [
    { label: 'GUT — Seed (174-963 Hz)', filter: f => f.regime === 'GUT' },
    { label: 'HEART — Bloom +243 (1206-3150 Hz)', filter: f => f.regime === 'HEART' },
    { label: 'HEAD — Bloom +354 (3504-6336 Hz)', filter: f => f.regime === 'HEAD' },
  ];
  for (const g of groups) {
    const group = document.createElement('optgroup');
    group.label = g.label;
    for (const f of app.frequencies.filter(g.filter)) {
      const opt = document.createElement('option');
      opt.value = JSON.stringify(f);
      opt.textContent = `${f.frequency_hz} Hz · ⌬${f.digital_root} · ${f.name}`;
      group.appendChild(opt);
    }
    select.appendChild(group);
  }

  const playBtn = document.createElement('button');
  playBtn.className = 'btn btn-play';
  playBtn.textContent = 'Play';

  const stopBtn = document.createElement('button');
  stopBtn.className = 'btn';
  stopBtn.textContent = 'Stop';
  stopBtn.title = 'Stop the tone';

  const hbBtn = document.createElement('button');
  hbBtn.className = 'btn btn-beat';
  hbBtn.textContent = 'Heartbeat';
  hbBtn.title = 'Play the closing heartbeat';

  playBtn.onclick = async () => {
    if (!select.value) { select.focus(); try { select.showPicker(); } catch {} return; } // no tone chosen yet: show them
    const freq = JSON.parse(select.value);
    await app.delivery.playFrequency(freq);
    app.dashboard.addLogEntry(`Playing ${freq.frequency_hz} Hz (${freq.regime} · ${freq.name})`, 'decision');
  };

  stopBtn.onclick = stopTone;

  hbBtn.onclick = async () => {
    await app.delivery.playHeartbeat();
    app.dashboard.addLogEntry('Heartbeat signature played', 'system');
  };

  container.appendChild(select);
  container.appendChild(playBtn);
  container.appendChild(stopBtn);
  container.appendChild(hbBtn);
}

// --- Baseline UI (spec §5) ---

const CLASSIFICATION_COPY = {
  regulated_active: {
    tagline: 'Your body is already regulating itself effectively.',
    protocol: 'Protocol: Maintenance — minimal intervention.',
  },
  regulated_stable: {
    tagline: 'You arrived calm and steady.',
    protocol: 'Protocol: Reinforcement — gentle closing tones.',
  },
  mixed: {
    tagline: 'Some regimes are regulated, one is lagging.',
    protocol: 'Protocol: Targeted deficit work.',
  },
  dysregulated: {
    tagline: 'Arriving with widespread low coherence — we\'ll start from the ground up.',
    protocol: 'Protocol: Foundation — GUT grounding first.',
  },
  unstable: {
    tagline: 'Your numbers kept changing during the start.',
    protocol: 'Protocol: a gentle tone for your lowest part. Check that the strap and headband sit well.',
  },
};

function updateBaselineBannerPhase(phase) {
  const banner = document.getElementById('baseline-banner');
  if (!banner) return;
  banner.classList.toggle('visible', phase === 'baseline');
}

function updateBaselineBanner(sessionInfo) {
  if (sessionInfo.phase !== 'baseline') {
    updateBaselineBannerPhase(sessionInfo.phase);
    return;
  }
  const el = document.getElementById('bb-countdown-value');
  if (el) el.textContent = sessionInfo.baselineLeft ?? '--';
  updateBaselineBannerPhase('baseline');
  // Signal quality pips: coarse assessment — green/amber/red per regime based
  // on whether the coherence engine has a live sample and it's finite.
  const coh = app.coherenceEngine?.latest;
  const pipFor = (key) => {
    const v = coh && coh[key];
    if (v == null || !isFinite(v)) return 'sq-poor';
    return 'sq-good';
  };
  const setPip = (id, cls) => {
    const el2 = document.getElementById(id);
    if (!el2) return;
    el2.classList.remove('sq-good', 'sq-fair', 'sq-poor');
    el2.classList.add(cls);
  };
  setPip('sq-pip-gut', pipFor('gut'));
  setPip('sq-pip-heart', pipFor('heart'));
  setPip('sq-pip-head', pipFor('head'));
}

function showArrivalChip(classification) {
  const chip = document.getElementById('arrival-chip');
  const val = document.getElementById('arrival-chip-value');
  if (!chip || !val) return;
  chip.className = 'arrival-chip visible c-' + classification;
  val.textContent = classification.replace('_', ' ');
}

function showArrivalSummary(classification) {
  const modal = document.getElementById('arrival-summary-modal');
  const tag = document.getElementById('as-tagline');
  const proto = document.getElementById('as-protocol');
  if (!modal || !tag || !proto) return;
  let copy = CLASSIFICATION_COPY[classification] || CLASSIFICATION_COPY.mixed;
  const means = ['GUT', 'HEART', 'HEAD'].map((r) => app._baselineStats?.[r]?.mean).filter((m) => m != null);
  if (classification === 'mixed' && Math.min(...means) > 0.70) {
    copy = { tagline: 'Every part is already high, none is lagging.', protocol: 'Protocol: nothing to add for now.' };
  } else if (means.length === 1 && ['mixed', 'dysregulated'].includes(classification)) {
    copy = { tagline: classification === 'mixed' ? 'The part that is measured is in the middle, not high and not low.' : 'The part that is measured is low.', protocol: 'Protocol: tones for the part that is measured.' };
  }
  // What was measured first, then what Aetheria calls it.
  const b = app._baselineStats || {};
  document.getElementById('as-measured').textContent = 'Measured: ' + ['GUT', 'HEART', 'HEAD']
    .map((r) => `${r} ${b[r]?.mean == null ? 'no reading' : Math.round(b[r].mean * 100) + '%'}`).join(', ') + '.';
  tag.textContent = `Aetheria: ${classification.replace('_', ' ')}. ${copy.tagline}`;
  proto.textContent = copy.protocol;
  document.getElementById('override-select').value = '';
  modal.classList.remove('hidden');
  modal.parentNode.classList.add('has-arrival');
}

function hideArrivalSummary() {
  const modal = document.getElementById('arrival-summary-modal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.parentNode.classList.remove('has-arrival');
}

/** "Since your start: HEART higher, HEAD lower". Only parts that were measured then and now. */
function updateSinceStart(versus) {
  const ind = document.getElementById('cvb-indicator');
  const words = ['gut', 'heart', 'head'].filter((r) => versus?.[r]).map((r) => [r.toUpperCase(), versus[r].word]);
  const on = app.sessionActive && words.length > 0;
  ind.classList.toggle('visible', on);
  if (!on) return;
  const moved = words.filter(([, w]) => w !== 'close');
  ind.classList.remove('cvb-green', 'cvb-amber');
  ind.classList.add(moved.some(([, w]) => w === 'lower') ? 'cvb-amber' : 'cvb-green');
  document.getElementById('cvb-label').textContent = `Since your start${withVest() ? ', with the vest' : ''}: ` +
    (moved.length ? moved.map(([r, w]) => `${r} ${w}`).join(', ') : 'close to where you were');
}

/** One plain line under the header: why nothing is playing, or what to check. */
let lineAt = -Infinity; // when there was last something to say
function showSessionLine(text) {
  const el = document.getElementById('session-line'), now = performance.now() / 1000;
  if (text) lineAt = now;
  else if (app.sessionActive && vestNow.leads && now - lineAt < 10) return; // a strap that hears the vest comes and goes: the line does not blink with it
  el.textContent = text || '';
  el.classList.toggle('hidden', !text);
}

/** Volume and heartbeat strength: remembered, and heard at once. */
function initSoundSliders() {
  const volume = document.getElementById('volume'), volumeValue = document.getElementById('volume-value');
  const hug = document.getElementById('hug-strength'), hugValue = document.getElementById('hug-value');
  const show = () => {
    volumeValue.textContent = `${volume.value}%`;
    hugValue.textContent = `${parseFloat(hug.value).toFixed(1)}\u00d7`;
  };
  volume.value = Math.round(savedVolume() * 100);
  hug.value = savedHeartbeat();
  show();
  volume.addEventListener('input', () => { app.delivery.setVolume(volume.value / 100); show(); });
  hug.addEventListener('input', () => { saveHeartbeat(hug.value); show(); });
}

function initArrivalSummaryButtons() {
  const acceptBtn = document.getElementById('btn-arrival-accept');
  const overrideSel = document.getElementById('override-select');
  if (acceptBtn) acceptBtn.addEventListener('click', hideArrivalSummary);
  if (overrideSel) {
    overrideSel.addEventListener('change', (e) => {
      const v = e.target.value;
      if (!v || !app.policy) return;
      app.policy.setClassificationOverride(v); // stands for the whole session
      hideArrivalSummary();
    });
  }
}

// --- Boot ---
// Gated on disclaimer acknowledgment — nothing initializes until the user
// taps "I understand, let me begin" on the disclaimer modal.

document.addEventListener('aetheria:disclaimer-acknowledged', init);
