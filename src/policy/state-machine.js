// policy/state-machine.js
// Adaptive Prescription State Machine from Doc 3.
// STARTUP → BASELINE → ASSESS → PRESCRIBE → ENTRAIN → EVALUATE → CLOSING → COMPLETE
//
// This is the closed loop. Every transition is logged with a plain-English reason.

import { computeTCS } from '../coherence/tcs.js';
import { ArousalAnchor } from './arousal-anchor.js';
import { CascadeCursor, selectFirstFrequency, selectNextFrequency, onDirectionFlip } from './selection-rules.js';
import { evaluate } from './evaluate-rules.js';
import { mean, std } from '../math/stats.js';
import { classify, CLASSIFICATIONS } from './baseline-classifier.js';
import { summarizeBaseline, spinStrength } from './baseline-stats.js';
import { runProtocol, deficitProtocol, selectCrossRegimeEscalation, selectClosingBridge } from './protocols.js';

const REGIMES = ['GUT', 'HEART', 'HEAD'];
const PARTS_OF = { strap: ['GUT', 'HEART'], headband: ['HEAD'] };
const isCalm = (c) => c === CLASSIFICATIONS.REGULATED_ACTIVE || c === CLASSIFICATIONS.REGULATED_STABLE;
const STATES = ['STARTUP', 'BASELINE', 'ASSESS', 'PRESCRIBE', 'ENTRAIN', 'EVALUATE', 'CLOSING', 'COMPLETE', 'PAUSE', 'ABORT'];

export class PolicyEngine {
  constructor(bus, config, library) {
    this.bus = bus;
    this.config = config || {};
    this.library = library || [];
    this._state = null;
    this._arousal = new ArousalAnchor(config.flip_margin || 0.10);
    this._cursor = new CascadeCursor();
    this._interval = null;
    this._unsubscribers = [];

    // Session state
    this._sessionStart = null;
    this._stateStart = null;
    this._baselineFeatures = [];
    // Calibrated 2026-04-17 after session analysis: absolute peak thresholds (e.g. 65) fail when user peaks top out at 45-72; capture per-session baseline TCS stats so "low peak" becomes relative to THIS user's baseline distribution.
    this._baselineTcsSamples = [];
    this._baselineTcsMean = null;
    this._baselineTcsStd = null;
    // Baseline character scalars (surfaced on state snapshot; available for
    // future prescription-engine classification after N≥10 sessions).
    this._baselineTcsMax = null;
    this._baselineTcsRange = null;
    this._baselineTcsPeakRate = null;
    // Sustaining mode: set true when baseline BCS is already unified (mean and
    // sustain-ratio both clear the BCS threshold). When true, the duration
    // floors on SUSTAINED_PEAK and UNIFIED_COHERENCE are bypassed so the
    // session can close on the first sustained peak.
    this._baselineBcsUnified = null;
    this._baselineBcsMean = null;
    this._currentFrequency = null;
    this._frequencyHistory = [];
    this._tcsHistory = [];
    this._tcsAtEntry = 0;
    this._tcsMaxInState = 0;
    this._entryVector = null;
    // Calibrated 2026-04-17 after session analysis: allow at most one slope-veto extension per prescription.
    this._slopeVetoUsed = false;
    // Calibrated 2026-04-17 after session analysis: adaptive ENTRAIN window — base 30s, 45s on extension or after the first pivot of the session.
    this._inExtension = false;
    this._hasPivotedEver = false;
    // Calibrated 2026-04-17 after session analysis: track session-max TCS and per-prescription peaks for CLOSE_ON_SUSTAINED_PEAK.
    this._sessionMaxTcs = 0;
    this._prescriptionPeaks = [];
    // Rolling buffer of recent BCS samples for CLOSE_ON_UNIFIED_COHERENCE.
    // Stored as { t (session-relative), bcs (number|null), bcsQuality }.
    // Trimmed to ~30 samples (~5 min at 0.1 Hz) to cover any reasonable
    // unified_bcs_window_sec.
    this._bcsSamples = [];
    // Rolling buffer of TCS samples at 1Hz for close-time trajectory logging.
    // Capped at 120 entries (~2 min) — long enough to cover the slope window.
    this._tcsSamples = [];
    this._goalSustainStart = null;
    this._hugPeakTcs = 0;
    this._hugPeakLostSince = null;
    this._latestCoherence = null;
    this._latestFeatures = null;

    // Baseline classifier layer (spec: coherence_lab_baseline_spec.md §3).
    // Raw windowed samples used to build baseline stats + the classifier input.
    this._baselineCoherenceSamples = [];
    this._baselineBcsSamples = [];
    this._baselineExtensionsUsed = 0;
    // Session-relative seconds at which the baseline phase ended and the
    // prescription phase began. Used by maintenance's completion timer.
    this._baselineEndTime = null;
    this._baselineStats = null;         // full summarizeBaseline() output
    this._classification = null;         // current arrival-state label
    this._lastRebaselineAt = 0;          // session-relative seconds
    this._phase = 'idle';                // 'idle' | 'baseline' | 'prescription' | 'quick_rebaseline'
    this._rollingGutSamples = [];        // {t, gut} — trimmed to 30s for foundation gating
    // Spin tracking post-baseline (used by maintenance protocol).
    this._spinCurrent = 0;
    this._spinPeakSinceBaseline = 0;
    this._spinDeclineSince = null;
    // First prescription has not fired yet — UI uses this for banner + chip.
    this._firstPrescriptionFired = false;

    // Regime-targeted selection (targeted-selection spec §3).
    // Target regime is resolved at first prescription (from baseline
    // deficit_majority) and held across prescriptions until the engine
    // determines the regime is exhausted and escalates.
    this._targetRegime = null;
    this._targetRegimeAttempts = 0;   // distinct frequencies tried in current regime
    this._targetRegimePeaks = [];     // TCS peak achieved per target-regime prescription
    this._targetRegimeCoherencePeaks = []; // regime-coherence peak (0-1) per target-regime prescription
    this._targetRegimeCoherenceMeans = []; // regime-coherence mean (0-1) per target-regime prescription
    this._regimeCoherenceMaxInState = 0;   // max target-regime coherence observed in current ENTRAIN
    this._regimeCoherenceSumInState = 0;   // accumulator for mean
    this._regimeCoherenceCountInState = 0;
    this._targetRegimeFreqs = new Set(); // frequency_hz values played while in this regime
    this._regimeHistory = [];         // [{regime, attempts, peaks, escalated:boolean, at:t}]
    // The range that sets how long the session is. null: none of them. undefined: not settled yet.
    this._lengthRange = undefined;
    this._lengthLate = 0;             // seconds its first tone came after its least length
    // Last enriched reason block — attached to the next ASSESS→PRESCRIBE transition.
    this._lastSelectionLog = null;

    // The person chose their own Arrival state. The app never changes it back.
    this._override = null;
    // Baseline clock: runs from its first second, through any extensions.
    this._baselineStart = null;
    this._baselineTotals = [];
    // 30-second look at how things stand now, while a session runs.
    this._rebase = null;
    // Holding: what the person is told while no new tone is chosen.
    this._holdReason = null;
    this._quietSince = null;   // nothing at all is measured since
    this._nothing = 0;         // seconds with nothing measured at all, wearing off at half speed
    this._heardAny = false;    // some part was measured in this session
    this._heardAt = 0;         // when a sensor last sent something, during the start
    this._without = null;      // 'strap' or 'headband': carrying on without it
    this._waited = 0;          // seconds spent holding, wearing off at half speed while all is well
    this._wellFor = 0;         // seconds in a row with every part measured
    this._trustAfter = 30;     // how long a lost part has to stay before it counts again
    this._lost = { strap: { sec: 0, times: 0, now: false }, headband: { sec: 0, times: 0, now: false } };
    this._looks = [];          // what each look at the person said: the start, then every five minutes
    this._lastLook = null;     // the levels of the latest one, when it came after the start
    this._lowFor = 0;          // seconds that a part which was high has now been low
    this._toneStart = 0;
    this._partsKey = null;
    this._lastTickAt = null;
    this._gentleUntil = 0;
    // The vest, as setVest() tells it. With Flow or Hug playing, part of what is measured is the vest's doing.
    this._vestLeads = false;
    this._vestLast = null;     // when Flow or Hug last played, in session seconds. null: not in this session
    this._withVest = false;    // it plays, or what it did is still in the readings
    this._asideFor = 0;        // seconds that HEART and GUT are not read, because the strap may be counting the vest
  }

  get state() { return this._state; }
  get currentFrequency() { return this._currentFrequency; }
  get cascadeDirection() { return this._arousal.direction; }
  get arousalAnchor() { return this._arousal.anchor; }
  get phase() { return this._phase; }
  get classification() { return this._classification; }
  get baselineStats() { return this._baselineStats; }
  get sessionDuration() {
    return this._sessionStart ? (performance.now() / 1000 - this._sessionStart) : 0;
  }
  get stateDuration() {
    return this._stateStart ? (performance.now() / 1000 - this._stateStart) : 0;
  }

  /** Start a new session. */
  start() {
    this._sessionStart = performance.now() / 1000;

    // Subscribe to coherence and feature data
    this._unsubscribers.push(
      this.bus.subscribe('Aetheria_Coherence', (p) => {
        this._latestCoherence = p;
        const t = this.sessionDuration;
        if (p && p.tcs != null && isFinite(p.tcs)) {
          this._tcsSamples.push({ t, tcs: p.tcs });
          if (this._tcsSamples.length > 120) this._tcsSamples.shift();
        }
        if (p && this._phase === 'baseline') {
          // A part counts towards the start once its window is full. Before that its score is still
          // growing into its meaning, which would look like an unsteady person.
          const f = this._latestFeatures || {};
          const full = (part) => (f[part]?.settled === false ? null : p[part]);
          this._baselineCoherenceSamples.push({
            t,
            gut: full('gut'), heart: full('heart'), head: full('head'),
            harm: p.harmonicLock ?? null,
            triunePLV: p.triunePLV ?? null,
            deficit: p.settled === false ? null : p.deficit ?? null, // needed for baseline.deficit_majority vote (targeted-selection spec §3.1)
          });
          if (p.settled !== false && p.tcs != null) this._baselineTotals.push({ t, tcs: p.tcs, parts: p.parts });
        }
        if (p && this._rebase) { const v = this._view(p); this._rebase.samples.push({ t, gut: v.gut, heart: v.heart, head: v.head }); }
        if (p && p.gut != null && isFinite(p.gut)) {
          this._rollingGutSamples.push({ t, gut: p.gut });
          while (this._rollingGutSamples.length && t - this._rollingGutSamples[0].t > 30) {
            this._rollingGutSamples.shift();
          }
        }
      }),
      this.bus.subscribe('Aetheria_Features', (p) => {
        if (p.type === 'all_features') this._latestFeatures = p;
      }),
      // Calibrated 2026-04-17: buffer BCS samples for CLOSE_ON_UNIFIED_COHERENCE.
      this.bus.subscribe('Aetheria_BCS', (p) => {
        const t = this.sessionDuration;
        this._bcsSamples.push({
          t,
          bcs: p.bcs,
          bcsQuality: p.bcsQuality || null
        });
        if (this._bcsSamples.length > 30) this._bcsSamples.shift();
        if (this._phase === 'baseline') {
          this._baselineBcsSamples.push({ t, kuramoto: p.kuramoto ?? null, bcs: p.bcs, bcsQuality: p.bcsQuality });
        }
        // Track spin_strength for post-baseline maintenance protocol.
        if (this._phase !== 'baseline' && this._latestFeatures && this._latestCoherence?.heartTrusted !== false) {
          const f = this._latestFeatures;
          const s = spinStrength({
            hrvCoherence: f.heart?.hrvCoherence,
            rmssd: f.heart?.rmssd,
            kuramoto: f.heart?.rhythm ?? p.kuramoto,
          });
          this._spinCurrent = s;
          if (s >= this._spinPeakSinceBaseline) {
            this._spinPeakSinceBaseline = s;
            this._spinDeclineSince = null;
          } else if (this._spinDeclineSince == null) {
            this._spinDeclineSince = t;
          }
        }
        // The moment the parts become unified triggers an immediate quick re-baseline.
        if (p.phaseTransition?.justFired && this._phase === 'prescription') {
          this._requestQuickRebaseline('phase transition detected');
        }
      })
    );

    // Run the state machine at 1 Hz
    this._interval = setInterval(() => this._tick(), 1000);

    this._transition('STARTUP', 'Session started');
  }

  /** Stop the session. */
  stop() {
    clearTimeout(this._finishTimer); // stopped during the last heartbeats: the app ends it now
    if (this._interval) clearInterval(this._interval);
    this._interval = null;
    for (const unsub of this._unsubscribers) unsub();
    this._unsubscribers = [];

    this.bus.publish('Aetheria_Prescription', { action: 'stop' });
    this._transition('COMPLETE', 'Session stopped by user');
  }

  /**
   * The person says what their arrival state is. It stands for the whole session: no later
   * measurement changes it. Takes effect at once.
   */
  setClassificationOverride(classification) {
    const from = this._classification;
    this._override = classification;
    this._classification = classification;
    this._targetRegime = null; // the chosen protocol picks its own target
    this.bus.publish('Aetheria_State', { type: 'classification_shift', from, to: classification, source: 'user_override' });
    if (this._state === 'ENTRAIN' || this._state === 'EVALUATE') {
      this._transition('ASSESS', `You chose ${classification.replace('_', ' ')}`);
    }
  }

  /**
   * What the vest is doing now. Slow breathing raises HEART and GUT by itself, so while Flow or Hug plays, and until
   * that has left the readings, nothing measured ends the session or counts as the person's own doing.
   * @param {{on:boolean, leads:boolean}} vest - on: not switched off; leads: Flow or Hug is playing right now
   */
  setVest({ on = false, leads = false } = {}) {
    this._vestLeads = on && leads;
  }

  /** Once a second: is the vest in the readings? When that is over, start judging afresh. */
  _noticeVest(V) {
    const now = this.sessionDuration, playing = this._vestLeads && !['STARTUP', 'BASELINE'].includes(this._state);
    if (playing) this._vestLast = now;
    const before = this._withVest;
    this._withVest = playing || (this._vestLast !== null && now - this._vestLast < (this.config.vest_after_sec ?? 95));
    if (this._withVest === before) return;
    if (this._withVest) {
      this._looks.push('with the vest'); // nobody was "steady for the whole session" after this
    } else if (this._state !== 'CLOSING') {
      this._judgeAfresh(V);
      this._bcsSamples = [];
      this._requestQuickRebaseline('the vest has stopped');
    }
  }

  _transition(newState, reason) {
    const prev = this._state;
    this._state = newState;
    this._stateStart = performance.now() / 1000;

    // Reason is either a string or an enriched object (from _applyPick).
    // When an object, the human-readable line is `reason.reason`.
    const isObj = reason && typeof reason === 'object';
    const reasonStr = isObj ? reason.reason : reason;
    const msg = prev ? `${prev} → ${newState}: ${reasonStr}` : `${newState}: ${reasonStr}`;
    console.log('Policy:', msg);

    const payload = {
      type: 'state_transition',
      from: prev,
      to: newState,
      reason: reasonStr,
      message: msg,
    };
    if (isObj) {
      payload.classification = reason.classification ?? null;
      payload.target_regime = reason.target_regime ?? null;
      payload.target_regime_rationale = reason.target_regime_rationale ?? null;
      payload.candidate_pool = reason.candidate_pool ?? [];
      payload.selected = reason.selected ?? null;
      payload.selection_rationale = reason.selection_rationale ?? null;
      payload.source = reason.source ?? null;
    }
    this.bus.publish('Aetheria_State', payload);
  }

  _tick() {
    const F = this._latestFeatures;
    const nowSec = performance.now() / 1000;
    const sinceTick = this._lastTickAt === null ? 1 : nowSec - this._lastTickAt;
    this._lastTickAt = nowSec;

    this._noticeVest(this._view(this._latestCoherence));

    const choosing = ['ASSESS', 'PRESCRIBE', 'ENTRAIN', 'EVALUATE'].includes(this._state);
    if (choosing && this._holdForQuiet(this._latestCoherence, sinceTick)) {
      // Time spent holding is not time spent with the tone being judged.
      this._stateStart += sinceTick;
    } else {
      const V = this._view(this._latestCoherence);
      if (choosing) this._noticeParts(V);
      switch (this._state) {
        case 'STARTUP':
          this._tickStartup(V);
          break;
        case 'BASELINE':
          this._tickBaseline(V, F, sinceTick);
          break;
        case 'ASSESS':
          this._tickAssess(V);
          break;
        case 'PRESCRIBE':
          this._tickPrescribe(V);
          break;
        case 'ENTRAIN':
          this._tickEntrain(V, F, this.stateDuration);
          break;
        case 'EVALUATE':
          this._tickEvaluate(V);
          break;
        case 'CLOSING':
          this._tickClosing(V, this.stateDuration);
          break;
      }
    }

    // Update session info on bus
    this.bus.publish('Aetheria_State', {
      type: 'session_info',
      state: this._state,
      frequency: this._currentFrequency,
      cascade: this._arousal.direction,
      anchor: this._arousal.anchor,
      sessionTime: this.sessionDuration,
      stateTime: this.stateDuration,
      phase: this._phase,
      classification: this._classification,
      line: this._line(),
      baselineLeft: this._state === 'BASELINE' && !this._holdReason
        ? Math.max(0, Math.ceil(this._baselineTarget() - (nowSec - this._baselineStart))) : null,
    });

    if (this._rebase && this.sessionDuration - this._rebase.since >= (this.config.rebaseline_quick_duration_sec ?? 30)) {
      this._finishQuickRebaseline();
    }

    // Periodic quick re-baseline during an active session (spec §3.5).
    if (this._phase === 'prescription' && this._state !== 'CLOSING' && this._state !== 'COMPLETE') {
      const cadence = this.config.rebaseline_interval_sec ?? 300;
      if (this.sessionDuration - this._lastRebaselineAt >= cadence) {
        this._requestQuickRebaseline('periodic cadence');
      }
    }
  }

  _publishPhase() {
    this.bus.publish('Aetheria_State', {
      type: 'phase',
      phase: this._phase,
      classification: this._classification || null,
    });
  }

  // --- What the person is told, and holding ---

  /** Parts that are being measured right now and were measured in the baseline. */
  _measuredParts(V) {
    return REGIMES.filter((r) => V?.[r.toLowerCase()] != null &&
      (!this._baselineStats || this._baselineStats[r]?.mean != null));
  }

  _setHold(reason) {
    if (this._holdReason === reason) return;
    this._holdReason = reason;
    this.bus.publish('Aetheria_State', { type: 'hold', reason, message: this._line() });
  }

  /** Carrying on after a strap or headband stayed quiet. */
  _setWithout(which) {
    if (this._without === which) return;
    this._without = which;
    if (which) this.bus.publish('Aetheria_State', { type: 'hold', reason: `without ${which}`, message: this._line() });
  }

  /** One plain line for the screen, or null when there is nothing to say. */
  _line() {
    const sensors = this._latestFeatures?.sensors, noisy = sensors?.headband === 'noisy';
    switch (this._holdReason) {
      case 'waiting': return noisy && sensors.strap === 'off'
        ? 'Waiting for a signal. The headband hears only noise. Check that it sits on your forehead, and relax your brow and jaw.'
        : 'Waiting for a signal. The strap needs half a minute of heartbeats. The headband needs to touch your forehead.';
      case 'steady': return `${this._without ? `${this._withoutWords().what} ` : ''}${this._steadyWords().line}`;
      case 'strap':
        if (sensors?.strap === 'unclear') return this._vestLeads ? 'The heartbeat is not clear while the vest plays. Holding until it is.'
          : 'The heartbeat signal is not clear. Holding until it is. Wet the pads and check the fit.';
        if (sensors && sensors.strap !== 'off') return 'The chest strap is back. Holding for half a minute while it reads your heartbeat.';
        return 'The chest strap has gone quiet. Holding until it is back. Wet the pads and check the fit.';
      case 'headband': return noisy
        ? 'The headband signal is too noisy to read. Holding until it clears. Relax your forehead and jaw, and check the fit.'
        : 'The headband is not touching. Holding until it is back. Check the fit.';
      case 'both': {
        if (!sensors || (sensors.strap === 'off' && sensors.headband === 'off')) return 'The strap and the headband have gone quiet. Holding until they are back.';
        const strap = sensors.strap === 'off' ? 'The chest strap has gone quiet' : 'The heartbeat is not clear yet';
        const band = noisy ? 'the headband signal is too noisy to read' : sensors.headband === 'off' ? 'the headband has gone quiet' : 'the headband is not touching';
        return `${strap} and ${band}. Holding until both are back.`;
      }
      case 'vest': return `${this._notRead()} ${this._currentFrequency ? 'The tone stays as it is.' : 'No tone for now.'}`;
      case 'listening': return 'Listening again. Holding for a moment.';
    }
    if (this._state === 'CLOSING' || (this._state === 'COMPLETE' && this._vestLast !== null)) return 'Closing. Stay as you are.';
    if (this._without) {
      const { what, next } = this._withoutWords();
      return `${what} ${next}`;
    }
    if (this.sessionDuration < this._gentleUntil) return 'Your start kept changing, so this begins gently. Check that the strap and headband sit well.';
    return null;
  }

  /** Why HEART and GUT are set aside. */
  _notRead() {
    return this._vestLeads ? 'HEART and GUT are not read while the vest beats, because the strap may be counting it.'
      : 'HEART and GUT are not read for a minute, because the strap may have been counting the vest.';
  }

  /** What happened to the strap or headband this session is carrying on without, and what now. */
  _withoutWords() {
    const strap = this._without === 'strap', name = strap ? 'chest strap' : 'headband', lost = this._lost[this._without];
    const next = strap ? 'Carrying on with the headband alone.' : 'Carrying on with the chest strap alone.';
    if (strap && this._asideFor) return { what: this._notRead(), next };
    if (strap && !lost.times && this._vestLast !== null) return { what: 'HEART and GUT are read again.', next: 'They join in again in a moment.' };
    if (lost.times > 1) return { what: `The ${name} keeps coming and going.`, next };
    if (!lost.now) return { what: `The ${name} is back.`, next: 'It joins in again in a moment.' };
    if (strap) return { what: 'Still no clear heartbeat.', next };
    return { what: `The headband ${this._latestFeatures?.sensors?.headband === 'noisy' ? 'signal is still too noisy' : 'is still not touching'}.`, next };
  }

  /** Why no tone is needed: a line for the screen, and the reason if the session ends like this. */
  _steadyWords() {
    const last = this._looks[this._looks.length - 1];
    const done = 'Holding without a tone';
    if (this._override === CLASSIFICATIONS.REGULATED_ACTIVE) {
      return { line: 'Holding, no tone, as you chose.', end: `${done}, as you chose` };
    }
    if (this._vestLeads) return { line: 'No tone for now. The vest goes on.', end: done };
    if (this._without) {
      // Only some of the body is measured now, so say no more than that.
      return { line: 'What is measured now needs no tone. Holding.', end: done };
    }
    if (this._classification === CLASSIFICATIONS.MIXED) {
      return this._lastLook
        ? { line: 'Every part was high at the last look. Holding, no tone needed.', end: done }
        : { line: 'Every part was already high at your start. Holding, no tone needed.', end: 'Every part was already high at the start' };
    }
    if (this._looks.every(isCalm)) {
      return {
        line: 'You are already steady. Holding, no tone needed.',
        end: this._frequencyHistory.length > 1 ? 'Steady on your own by the end' : 'Steady on your own for the whole session',
      };
    }
    if (isCalm(last)) return { line: 'You are steady now. Holding, no tone needed.', end: 'Steady on your own by the end' };
    return { line: 'Holding for now, no tone.', end: done };
  }

  /**
   * The scores as this session uses them: without the parts of a strap or headband it is carrying
   * on without, even while they flicker back for a moment.
   */
  _view(V, without = this._without) {
    if (!V || !without) return V;
    const v = { ...V, triunePLV: null, harmonicLock: null };
    for (const r of PARTS_OF[without]) v[r.toLowerCase()] = null;
    const here = REGIMES.filter((r) => v[r.toLowerCase()] != null);
    if (without === 'headband') {
      v.triunePLV = V.plvGH ?? null;
      v.harmonicLock = V.harmonicLock ?? null;
      if (v.triunePLV === null) return { ...v, tcs: null };
    }
    v.tcs = computeTCS(v, this.config.tcs_weights).tcs;
    v.parts = here.length;
    here.sort((a, b) => v[a.toLowerCase()] - v[b.toLowerCase()]);
    v.lead = here[here.length - 1] ?? 'NONE';
    v.deficit = here.length > 1 && v[here[1].toLowerCase()] - v[here[0].toLowerCase()] > 0.15 ? here[0] : 'NONE';
    return v;
  }

  /**
   * A strap or headband that was there at the start and has gone quiet: make no new choices until
   * it is back. After two minutes of waiting, carry on with the parts that are still measured. The
   * waits add up, so a strap that keeps coming and going cannot hold the whole session still.
   * @param {object} V - scores as measured  @param {number} dt - seconds since the last look
   * @returns {boolean} true while holding
   */
  _holdForQuiet(V, dt) {
    const had = Object.keys(PARTS_OF).filter((s) => PARTS_OF[s].some((r) => this._baselineStats?.[r]?.mean != null));
    const sensors = this._latestFeatures?.sensors;
    // The strap may be counting the vest: HEART and GUT are set aside, not lost. Nothing to wait for, and no reason to end.
    if (V?.heartTrusted === false && had.includes('strap') && sensors?.strap !== 'off') return this._setStrapAside(V, dt);
    this._asideFor = 0;
    const isGone = (s) => PARTS_OF[s].some((r) => this._baselineStats[r]?.mean != null && V?.[r.toLowerCase()] == null);
    const gone = had.filter(isGone), here = had.filter((s) => !gone.includes(s));
    for (const s of had) {
      const l = this._lost[s], now = gone.includes(s);
      if (now) { l.sec += dt; if (!l.now) l.times++; }
      l.now = now;
    }
    // A strap that is back needs half a minute before it is measured again. That is not silence.
    const back = (had.includes('strap') && ['waiting', 'good'].includes(sensors?.strap)) || (had.includes('headband') && sensors?.headband === 'good');
    this._nothing = here.length ? Math.max(0, this._nothing - dt / 2) : this._nothing + (back ? 0 : dt);
    const well = gone.length === 0 && V?.tcs != null;
    this._wellFor = well ? this._wellFor + dt : 0;

    if (this._without) {
      if (this._wellFor >= this._trustAfter) {
        // It has stayed. If it goes again it has to stay twice as long next time.
        this._trustAfter *= 2;
        this._waited = 0;
        this._lost[this._without].times = 0;
        this._setWithout(null);
      } else if (this._view(V)?.tcs != null) {
        return this._carryOn();
      }
    }

    if (well) {
      this._waited = Math.max(0, this._waited - dt / 2);
      return this._carryOn();
    }

    this._waited += dt;
    const patience = this.config.quiet_hold_sec ?? 120, enough = this._waited >= patience;
    if (enough && had.length > 1 && here.length) {
      // Carry on without it. No tone is chosen for a part that is not measured.
      const without = gone[0] ?? (this._lost.strap.sec >= this._lost.headband.sec ? 'strap' : 'headband');
      if (this._view(V, without).tcs != null) {
        this._carryOn();
        this._setWithout(without);
        if (PARTS_OF[without].includes(this._targetRegime)) {
          this._targetRegime = null;
          if (this._state !== 'ASSESS') this._transition('ASSESS', `No steady signal from the ${without} after ${patience}s, carrying on with the rest`);
        }
        return false;
      }
    }

    this._setWithout(null);
    this._setHold(gone.length > 1 ? 'both' : gone[0] ?? 'listening');
    this._quietSince = here.length ? null : this._quietSince ?? this.sessionDuration;
    // Only silence ends a session: two minutes of it in all. Carrying on without one of the two has used up the waiting
    // for that one, the other gets its own two minutes.
    if (!here.length && !back && this._nothing >= patience && this.sessionDuration >= this._earliestClose()) {
      const silent = this._quietSince !== null && this.sessionDuration - this._quietSince >= patience - 2 && sensors?.strap !== 'unclear';
      this._enterClosing(silent ? 'No signal for two minutes' : 'No steady signal');
      return true;
    }
    return !this._endIfDue(V);
  }

  /**
   * HEART and GUT are not read: hold what plays. After two minutes go on with the headband alone, or without one
   * hold on until the usual end.
   * @returns {boolean} true while holding
   */
  _setStrapAside(V, dt) {
    this._wellFor = 0;
    this._asideFor += dt;
    const patient = this._without !== 'strap' && this._asideFor < (this.config.quiet_hold_sec ?? 120);
    if (patient || this._view(V, 'strap').tcs == null) {
      this._quietSince = null;
      this._setWithout(null);
      this._setHold('vest');
      return !this._endIfDue(V);
    }
    this._setWithout('strap');
    if (PARTS_OF.strap.includes(this._targetRegime)) {
      this._targetRegime = null;
      if (this._state !== 'ASSESS') this._transition('ASSESS', 'The strap may be counting the vest, carrying on with the headband');
    }
    return this._carryOn();
  }

  /** Not holding (any more). */
  _carryOn() {
    this._quietSince = null;
    if (['strap', 'headband', 'both', 'listening', 'vest'].includes(this._holdReason)) this._setHold(null);
    return false;
  }

  /**
   * The total is made of the parts that are measured. When that set changes, the old totals are a
   * different thing: judging the new ones against them would call a lost strap a great success.
   * So the tone starts being judged afresh, against the start of these same parts.
   */
  _noticeParts(V) {
    if (V?.tcs == null) return;
    const parts = REGIMES.filter((r) => V[r.toLowerCase()] != null).map((r) => r.toLowerCase());
    const key = parts.join(), before = this._partsKey;
    this._partsKey = key;
    if (!before || before === key) return;
    this._judgeAfresh(V);
    const starts = this._baselineCoherenceSamples
      .filter((s) => parts.every((k) => s[k] != null))
      .map((s) => computeTCS({
        ...Object.fromEntries(parts.map((k) => [k, s[k]])),
        triunePLV: parts.length > 1 ? s.triunePLV : null, harmonicLock: parts.length > 1 ? s.harm : null,
      }, this.config.tcs_weights).tcs);
    const known = starts.length >= 10;
    this._baselineTcsMean = known ? mean(starts) : null;
    this._baselineTcsStd = known ? Math.max(std(starts), this.config.baseline_tcs_std_floor ?? 3.0) : null;
    console.log(`Policy: now judging ${key} (was ${before})`);
  }

  /** Judge the tone, and the session, from here: what was reached before is another thing. */
  _judgeAfresh(V) {
    this._tcsHistory = [];
    this._tcsAtEntry = this._tcsMaxInState = V?.tcs ?? 0;
    this._entryVector = { ...V };
    this._prescriptionPeaks = [];
    this._sessionMaxTcs = 0;
    this._goalSustainStart = null;
    this._tcsSamples = [];
  }

  /** Runs the end-of-session checks from inside a hold. True when the session is closing. */
  _endIfDue(V) { return this._checkTermination(V || { tcs: null }); }

  // Quick re-baseline: samples a 30s window *without* pausing prescription,
  // then re-classifies. Classification may change mid-session (spec §3.5), unless
  // the person has set it.
  _requestQuickRebaseline(reason) {
    if (this._rebase) return;
    this._lastRebaselineAt = this.sessionDuration;
    this._rebase = { since: this.sessionDuration, samples: [], phase: this._phase };
    this._phase = 'quick_rebaseline';
    this._publishPhase();
    console.log(`Policy: quick re-baseline — ${reason}`);
  }

  _finishQuickRebaseline() {
    const { samples, phase } = this._rebase;
    this._rebase = null;
    this._phase = phase;
    this._publishPhase();
    if (!this._baselineStats || samples.length < 20) return;
    // Every part as it stands now, on the same scale as the start.
    const now = summarizeBaseline(samples, [], [], {});
    // A strap or headband put on after the start joins in from here.
    for (const r of REGIMES) if (this._baselineStats[r]?.mean == null && now[r].n >= 20) this._baselineStats[r] = now[r];
    // With the vest only a drop counts. What the vest lifts is not the person's own doing.
    if (this._withVest) {
      const next = classify({ ...now, spin_strength_peak: this._spinCurrent }, this.config.classifier);
      const low = REGIMES.some((r) => now[r].mean !== null && now[r].mean <= 0.7);
      if (!low || isCalm(next) || this._classification === CLASSIFICATIONS.DYSREGULATED) return;
    }
    if (this._override) { this._lastLook = now; return; } // the choice stands, the picture is kept up to date
    now.spin_strength_peak = this._spinCurrent;
    const prev = this._classification, next = classify(now, this.config.classifier);
    if (!this._without) this._looks.push(next); // half a look cannot say someone is steady
    this._lastLook = now;
    // "Unstable" is about the start. Mid-session, moving numbers are what a session is for.
    if (next === prev || next === CLASSIFICATIONS.UNSTABLE) return;
    console.log(`Policy: classification shifted ${prev} → ${next} after quick re-baseline`);
    this._classification = next;
    this.bus.publish('Aetheria_State', { type: 'classification_shift', from: prev, to: next, updated: { GUT: now.GUT, HEART: now.HEART, HEAD: now.HEAD } });
  }

  // --- State handlers ---

  _tickStartup(V) {
    // Wait until at least one part is really measured.
    if (V && REGIMES.some((r) => V[r.toLowerCase()] != null)) {
      const target = this.config.baseline_duration_sec || 90;
      this._phase = 'baseline';
      this._baselineStart = performance.now() / 1000;
      this._heardAny = true;
      this._heardAt = this.sessionDuration;
      this._setHold(null);
      this._publishPhase();
      this._transition('BASELINE', `Sensors active, capturing baseline (${target}s)`);
      return;
    }
    if (this.stateDuration >= 5) this._setHold('waiting');
    this._endWithoutStart();
  }

  /** Fifteen minutes and still no start: stop, and say why. */
  _endWithoutStart() {
    const s = this._latestFeatures?.sensors; // heartbeats or a live headband, also when they are not clear enough to measure
    if (s && (s.strap !== 'off' || ['good', 'noisy'].includes(s.headband))) this._heardAt = this.sessionDuration;
    if (this.sessionDuration < this._earliestClose()) return false;
    const silent = this.sessionDuration - this._heardAt >= (this.config.quiet_hold_sec ?? 120) - 2;
    this._endWithoutSignal(!this._heardAny ? 'No signal from any sensor' : silent ? 'No signal for two minutes' : 'No steady signal');
    return true;
  }

  /** Seconds from the start of the baseline at which it is judged: 90, then 120, then 150. */
  _baselineTarget() {
    const target = Math.min(this.config.baseline_duration_sec || 90, this.config.baseline_max_sec ?? 120);
    return target + this._baselineExtensionsUsed * (this.config.baseline_extension_sec ?? 30);
  }

  _tickBaseline(V, features, dt = 1) {
    const maxExt = this.config.baseline_max_extensions ?? 2;
    const elapsed = performance.now() / 1000 - this._baselineStart;

    // Nothing measured any more: there is no start to learn. Wait and begin again.
    if (!V || !REGIMES.some((r) => V[r.toLowerCase()] != null)) {
      if (this._quietSince === null) this._quietSince = this.sessionDuration;
      this._baselineStart += dt; // the start waits, and keeps what it has heard so far
      if (this._endWithoutStart()) return;
      if (this.sessionDuration - this._quietSince >= 3) this._setHold('waiting');
      if (this.sessionDuration - this._quietSince >= 60) {
        this._quietSince = null;
        this._baselineFeatures = []; this._baselineTcsSamples = []; this._baselineTotals = [];
        this._baselineCoherenceSamples = []; this._baselineBcsSamples = [];
        this._baselineExtensionsUsed = 0;
        this._phase = 'idle';
        this._publishPhase();
        this._transition('STARTUP', 'Signal lost during the baseline');
        this._setHold('waiting');
      }
      return;
    }
    this._quietSince = null;
    this._heardAt = this.sessionDuration;
    this._setHold(null);

    // Collect features during baseline
    if (features) this._baselineFeatures.push(features);
    // Calibrated 2026-04-17 after session analysis: TCS stats drive the relative "low peak" threshold.
    if (V.tcs != null && V.settled !== false) this._baselineTcsSamples.push(V.tcs);

    if (elapsed < this._baselineTarget() || this._baselineFeatures.length < 10) return;

    // Judge the last 90 seconds, so an early wobble that has settled does not count for ever.
    const stats = this._baselineSummary(this.config.baseline_duration_sec || 90);
    const classification = classify(stats, this.config.classifier);
    const listening = REGIMES.some((r) => V[r.toLowerCase()] != null && stats[r].n < 20); // a part that joined late
    if ((classification === CLASSIFICATIONS.UNSTABLE || listening) && this._baselineExtensionsUsed < maxExt) {
      this._baselineExtensionsUsed++;
      this.bus.publish('Aetheria_State', {
        type: 'baseline_extended',
        extension: this._baselineExtensionsUsed,
        reason: listening ? 'still listening' : 'high regime variance',
      });
      return;
    }

    this._calibrateBaseline(stats, classification);
    this._phase = 'prescription';
    this._baselineEndTime = this.sessionDuration;
    this._lastRebaselineAt = this.sessionDuration;
    if (classification === CLASSIFICATIONS.UNSTABLE) this._gentleUntil = this.sessionDuration + 60;
    this._publishPhase();
    this._transition('ASSESS',
      `Baseline captured (${this._baselineFeatures.length} samples, ${elapsed.toFixed(0)}s, ${classification})`);
  }

  _baselineSummary(seconds) {
    const from = this.sessionDuration - seconds;
    const recent = (list) => list.filter((s) => s.t == null || s.t >= from);
    return summarizeBaseline(
      recent(this._baselineCoherenceSamples),
      recent(this._baselineFeatures.map(f => ({
        t: f.timestamp != null ? (f.timestamp - this._sessionStart) : null,
        heart: f.heart, gut: f.gut, head: f.head, resp: f.respiration,
      }))),
      recent(this._baselineBcsSamples),
      { durationSec: +(performance.now() / 1000 - this._baselineStart).toFixed(1) }
    );
  }

  _calibrateBaseline(baselineStats, classification) {
    // The start this person's later scores are compared with. It never changes the scores.
    const history = { rhythm: [], rsaAmplitude: [], alphaAbove: [], thetaAbove: [], betaAbove: [] };
    for (const f of this._baselineFeatures) {
      if (f.heart?.rhythm != null && f.heart.settled !== false) history.rhythm.push(f.heart.rhythm);
      if (f.gut?.rsaAmplitude != null && f.gut.settled !== false) history.rsaAmplitude.push(f.gut.rsaAmplitude);
      if (f.head?.alphaAbove != null && f.head.settled !== false) {
        for (const k of ['alphaAbove', 'thetaAbove', 'betaAbove']) history[k].push(f.head[k]);
      }
    }
    this.bus.publish('Aetheria_State', { type: 'calibrate_baseline', history, totals: this._baselineTotals });

    // Calibrated 2026-04-17 after session analysis: compute per-session TCS baseline stats (std floor prevents hair-trigger on unusually quiet baselines).
    if (this._baselineTcsSamples.length >= 10) {
      const stdFloor = this.config.baseline_tcs_std_floor ?? 3.0;
      this._baselineTcsMean = mean(this._baselineTcsSamples);
      this._baselineTcsStd = Math.max(std(this._baselineTcsSamples), stdFloor);
      this._baselineTcsMax = Math.max(...this._baselineTcsSamples);
      this._baselineTcsRange = this._baselineTcsMax - Math.min(...this._baselineTcsSamples);
      this._baselineTcsPeakRate = this._computeBaselinePeakRate(this._baselineTcsSamples);
      console.log(`Policy: baseline TCS μ=${this._baselineTcsMean.toFixed(1)} σ=${this._baselineTcsStd.toFixed(1)} max=${this._baselineTcsMax.toFixed(1)} range=${this._baselineTcsRange.toFixed(1)} peak_rate=${this._baselineTcsPeakRate.toFixed(1)}/min (n=${this._baselineTcsSamples.length})`);
    }

    this._partsKey = REGIMES.filter((r) => baselineStats[r].mean !== null).map((r) => r.toLowerCase()).join();

    // Sustaining-mode detection: is baseline BCS already unified? Uses the
    // same full-quality filter as CLOSE_ON_UNIFIED_COHERENCE so the two rules
    // agree on what "unified" means.
    const baselineDurationSec = this.config.baseline_duration_sec ?? 90;
    const bcsThreshold = this.config.bcs_significance_threshold ?? 64;
    const unifiedSustainRatio = this.config.baseline_bcs_unified_sustain_ratio ?? 0.70;
    const baselineBcs = this._bcsSamples.filter(s =>
      s.t < baselineDurationSec && s.bcsQuality === 'full' && s.bcs != null && isFinite(s.bcs)
    );
    if (baselineBcs.length >= 3) {
      const bcsMean = baselineBcs.reduce((a, b) => a + b.bcs, 0) / baselineBcs.length;
      const aboveCount = baselineBcs.filter(s => s.bcs >= bcsThreshold).length;
      const ratio = aboveCount / baselineBcs.length;
      this._baselineBcsMean = bcsMean;
      this._baselineBcsUnified = (bcsMean >= bcsThreshold) && (ratio >= unifiedSustainRatio);
      if (this._baselineBcsUnified) {
        console.log(`Policy: baseline already unified (BCS μ=${bcsMean.toFixed(1)}, ${Math.round(ratio * 100)}% ≥${bcsThreshold}) — sustaining mode active, success floor removed`);
      }
    }

    // Set arousal anchor and initialise cascade cursor
    const lastFeatures = this._baselineFeatures[this._baselineFeatures.length - 1];
    const { initialDirection } = this._arousal.setAnchor(lastFeatures);
    this._cursor.reset(initialDirection);

    // Per-regime stats + spin_strength + classification (spec §3.1, §3.2).
    baselineStats.classification = classification;
    this._baselineStats = baselineStats;
    this._classification = this._override ?? classification;
    this._looks = [classification];
    // Seed the post-baseline spin tracker with the baseline peak so the
    // maintenance protocol can observe the natural decline.
    this._spinPeakSinceBaseline = baselineStats.spin_strength_peak || 0;
    this._spinCurrent = this._spinPeakSinceBaseline;
    this._spinDeclineSince = null;

    console.log(
      `Policy: classified '${classification}' — ` +
      `GUT=${baselineStats.GUT.mean}±${baselineStats.GUT.sd}, ` +
      `HEART=${baselineStats.HEART.mean}±${baselineStats.HEART.sd}, ` +
      `HEAD=${baselineStats.HEAD.mean}±${baselineStats.HEAD.sd}, ` +
      `spin_peak=${baselineStats.spin_strength_peak}`
    );

    this.bus.publish('Aetheria_State', {
      type: 'baseline_classified',
      classification,
      baseline: baselineStats,
    });
  }

  _tickAssess(V) {
    if (!V) return;
    if (this._checkTermination(V)) return;

    let pick = null;

    const useBaseline = this.config.use_baseline !== false;
    const useTargeted = this.config.use_targeted_selection !== false;

    // Record the peak from the just-completed prescription (if any) against
    // the target regime so exhaustion can be judged.
    this._recordPriorRegimePeak();

    // Cross-regime escalation check BEFORE we re-enter the protocol:
    // if the target regime has had ≥N attempts and no peak meets the ratio,
    // escalate. For HEAD, a null return from escalation means "go to CLOSING".
    if (useTargeted && useBaseline && this._classification && this._targetRegime && this._shouldEscalateRegime()) {
      const fromRegime = this._targetRegime;
      const ctx = this._buildProtocolCtx(V);
      const escalation = selectCrossRegimeEscalation(fromRegime, ctx);
      this._regimeHistory.push({
        regime: fromRegime,
        attempts: this._targetRegimeAttempts,
        peaks: [...this._targetRegimePeaks],
        escalated: true,
        at: this.sessionDuration,
      });
      if (!escalation) {
        // Exhausted with no viable next step. Before the least length of this session, and while the
        // vest leads, the lowest other part takes over; after that, enter CLOSING directly.
        if (!this._minDoseElapsed() || this._withVest) {
          const others = this._measuredParts(V).filter((r) => r !== fromRegime);
          const next = others.sort((a, b) => V[a.toLowerCase()] - V[b.toLowerCase()])[0] || fromRegime;
          this._switchTargetRegime(next);
          this._restartRegime();
          this._applyPick(deficitProtocol({ ...ctx, targetRegime: next, anyLevel: true }), 'escalation');
          return;
        }
        this._enterClosing(`${fromRegime} exhausted after ${this._targetRegimeAttempts} attempts (peaks: ${this._targetRegimePeaks.map(p => p.toFixed(0)).join(', ')})`);
        return;
      }
      // Advance target to the next regime; bridge tones keep from=target so
      // the bridge itself counts as "finishing" the prior regime.
      if (escalation.next_regime) {
        this._targetRegime = fromRegime; // bridge plays as the last tone of fromRegime
      } else {
        this._switchTargetRegime(escalation.target_regime);
      }
      this._applyPick(escalation, 'escalation');
      return;
    }

    const ctx = useBaseline && this._classification ? this._buildProtocolCtx(V) : null;
    if (ctx && useTargeted) {
      // A start that stayed unsteady still gets a gentle tone for its lowest part, not silence.
      const unsteady = this._classification === CLASSIFICATIONS.UNSTABLE;
      pick = unsteady ? deficitProtocol({ ...ctx, anyLevel: true }) : runProtocol(ctx);
      if (!pick && this._classification === CLASSIFICATIONS.MIXED && this._lastLook) {
        // All was high at the start. If a part has dropped since, that is the one to work on.
        pick = deficitProtocol({ ...ctx, baseline: this._lastLook, targetRegime: undefined });
        if (pick) this._switchTargetRegime(pick.target_regime);
      }
      if (!pick) {
        // Nothing to add: let the person's own regulation continue, say so, and fade out the last
        // tone. Stay in ASSESS; the tick loop asks again every second.
        this._restQuietly(V);
        return;
      }
    } else if (ctx && !useTargeted) {
      // Baseline gating on, targeted selection off — protocol runs but
      // without regime caching (legacy behavior of yesterday's build).
      pick = runProtocol({ ...ctx, targetRegime: undefined });
      if (!pick) { this._restQuietly(V); return; }
    } else if (this._frequencyHistory.length === 0) {
      const freq = selectFirstFrequency(V, this.library, this._cursor);
      pick = {
        freq,
        rationale: 'deficit',
        target_regime: freq.regime,
        target_regime_rationale: 'legacy cascade (use_baseline=false)',
        candidate_pool: [freq.frequency_hz],
        selection_rationale: 'legacy engine first-prescription',
      };
    } else {
      const hint = this._lastHint || 'ADVANCE';
      const freq = selectNextFrequency(
        hint, this._currentFrequency, V,
        this.library, this._frequencyHistory, this._cursor
      );
      pick = {
        freq,
        rationale: hint === 'PIVOT' ? 'deficit' : 'closing',
        target_regime: freq.regime,
        target_regime_rationale: 'legacy cascade',
        candidate_pool: [freq.frequency_hz],
        selection_rationale: `legacy engine ${hint}`,
      };
    }

    // Set target regime on first prescription, or when a protocol indicates it.
    if (useTargeted && !this._targetRegime && pick.target_regime) {
      this._switchTargetRegime(pick.target_regime);
    }
    // Track that this frequency was played in the current target regime.
    if (this._targetRegime && pick.freq.regime === this._targetRegime) {
      this._targetRegimeFreqs.add(pick.freq.frequency_hz);
      this._targetRegimeAttempts = this._targetRegimeFreqs.size;
    }

    this._applyPick(pick, 'protocol');
  }

  /** No tone needed: fade out whatever plays and say so. */
  _restQuietly(V) {
    this._settleLength(null);
    // Someone who was high and has dropped is looked at now, not up to five minutes later.
    const then = this._lastLook ?? this._baselineStats;
    const dropped = this._measuredParts(V).some((r) => then?.[r]?.mean > 0.7 && V[r.toLowerCase()] < 0.5);
    this._lowFor = dropped ? this._lowFor + 1 : 0;
    if (this._lowFor >= 30) {
      this._lowFor = 0;
      this._requestQuickRebaseline('a part that was high has dropped');
    }
    if (this._currentFrequency && this._holdReason !== 'steady') {
      this.bus.publish('Aetheria_Prescription', { action: 'stop' });
      this._currentFrequency = null;
    }
    this._setHold('steady');
  }

  _applyPick(pick, source) {
    this._setHold(null);
    this._currentFrequency = pick.freq;
    this._currentRationale = pick.rationale;
    this._frequencyHistory.push(pick.freq);

    const reasonObj = {
      reason: `Selected ${pick.freq.frequency_hz} Hz (${pick.freq.regime} · ${pick.freq.name} · ⌬${pick.freq.digital_root}) — ${pick.rationale}`,
      classification: this._classification || null,
      target_regime: pick.target_regime || null,
      target_regime_rationale: pick.target_regime_rationale || null,
      candidate_pool: pick.candidate_pool || [],
      selected: pick.freq.frequency_hz,
      selection_rationale: pick.selection_rationale || null,
      source,
    };
    this._lastSelectionLog = reasonObj;

    this._transition('PRESCRIBE', reasonObj);
  }

  /**
   * The range of the first tone sets how long the session is, once: a later change of range does not
   * move the end. No range sets it when the start needed no tone. When the sensors were quiet for so
   * long that the first tone comes after the least length, the end moves along by as much, or the
   * tone would be cut off after a moment.
   */
  _settleLength(range) {
    if (this._lengthRange !== undefined) return;
    this._lengthRange = range;
    this._lengthLate = Math.max(0, this.sessionDuration - (this.config.regime_protocol_sec?.[range]?.min ?? Infinity));
    this.bus.publish('Aetheria_State', { type: 'length', range });
  }

  _switchTargetRegime(newRegime) {
    this._settleLength(newRegime);
    if (this._targetRegime && this._targetRegime !== newRegime) {
      // Close out the prior regime in the history if not already.
      const last = this._regimeHistory[this._regimeHistory.length - 1];
      if (!last || last.regime !== this._targetRegime || !last.escalated) {
        this._regimeHistory.push({
          regime: this._targetRegime,
          attempts: this._targetRegimeAttempts,
          peaks: [...this._targetRegimePeaks],
          escalated: true,
          at: this.sessionDuration,
        });
      }
    }
    this._targetRegime = newRegime;
    this._restartRegime();
  }

  _restartRegime() {
    this._targetRegimeAttempts = 0;
    this._targetRegimePeaks = [];
    this._targetRegimeCoherencePeaks = [];
    this._targetRegimeCoherenceMeans = [];
    this._regimeCoherenceMaxInState = 0;
    this._regimeCoherenceSumInState = 0;
    this._regimeCoherenceCountInState = 0;
    this._targetRegimeFreqs = new Set();
  }

  _recordPriorRegimePeak() {
    if (this._targetRegime && this._currentFrequency &&
        this._currentFrequency.regime === this._targetRegime &&
        isFinite(this._tcsMaxInState) && this._tcsMaxInState > 0) {
      this._targetRegimePeaks.push(this._tcsMaxInState);
      if (isFinite(this._regimeCoherenceMaxInState) && this._regimeCoherenceMaxInState > 0) {
        this._targetRegimeCoherencePeaks.push(this._regimeCoherenceMaxInState);
      }
      if (this._regimeCoherenceCountInState > 0) {
        const m = this._regimeCoherenceSumInState / this._regimeCoherenceCountInState;
        if (isFinite(m)) this._targetRegimeCoherenceMeans.push(m);
      }
    }
  }

  // Cross-regime escalation (targeted-selection spec §3.3, sustain-based
  // tuning applied 2026-04-24 after session Joe-aetheria-session-4):
  //
  // The spec's peaks-only rule proved too lenient in practice — session 4 ran
  // 11 HEART prescriptions over 15 minutes with strong peaks (up to 0.83) but
  // a *post-baseline regime coherence mean* of 0.463 against a baseline of
  // 0.445 (basically no sustain). The peak-based rule would not escalate;
  // the sustain-based rule does.
  //
  // Sustain rule: escalate when, over the last N prescriptions, the mean of
  // per-prescription regime-coherence means fails to climb above
  // baseline_regime_mean + regime_exhaustion_mean_delta.
  _shouldEscalateRegime() {
    const minAttempts = this.config.regime_exhaustion_attempts ?? 3;
    const delta = this.config.regime_exhaustion_mean_delta ?? 0.10;
    if (this._targetRegimeAttempts < minAttempts) return false;
    if (this._targetRegimeCoherenceMeans.length < minAttempts) return false;
    const regimeBaseline = this._baselineStats?.[this._targetRegime]?.mean;
    if (regimeBaseline == null || !isFinite(regimeBaseline)) return false;
    const recent = this._targetRegimeCoherenceMeans.slice(-minAttempts);
    const recentMean = recent.reduce((a, b) => a + b, 0) / recent.length;
    const sustainFloor = regimeBaseline + delta;
    return recentMean < sustainFloor;
  }

  _buildProtocolCtx(V) {
    const rolling = this._rollingGutSamples;
    const gutRollingMean = rolling.length
      ? rolling.reduce((a, s) => a + s.gut, 0) / rolling.length
      : (V.gut || 0);
    return {
      classification: this._classification,
      baseline: this._baselineStats,
      coherence: V,
      history: this._frequencyHistory,
      library: this.library,
      measured: this._measuredParts(V),
      spin: {
        current: this._spinCurrent,
        peakSinceBaseline: this._spinPeakSinceBaseline,
        declining: this._spinDeclineSince != null &&
                   (this.sessionDuration - this._spinDeclineSince) >= 10 &&
                   this._spinCurrent < 0.7 * this._spinPeakSinceBaseline,
      },
      gutRolling: { mean: gutRollingMean, n: rolling.length },
      targetRegime: this._targetRegime,
      targetRegimePeaks: this._targetRegimePeaks,
      timeSinceBaseline: this._baselineEndTime != null
        ? this.sessionDuration - this._baselineEndTime
        : 0,
      maintenanceCompletionTimeoutSec: this.config.maintenance_completion_timeout_sec ?? 180,
    };
  }

  _tickPrescribe(V) {
    // Fire the prescription to the delivery coordinator
    const freq = this._currentFrequency;
    if (freq) {
      const baseline = this._baselineStats;
      this.bus.publish('Aetheria_Prescription', {
        action: 'play',
        frequency: freq,
        crossfade_sec: this.config.crossfade_duration_sec || 4,
        rationale: this._currentRationale || 'deficit',
        classification_at_fire: this._classification || null,
        baseline_ref: baseline ? {
          GUT_mean:   baseline.GUT?.mean   ?? null,
          HEART_mean: baseline.HEART?.mean ?? null,
          HEAD_mean:  baseline.HEAD?.mean  ?? null,
        } : null,
      });
      this._firstPrescriptionFired = true;
      this._toneStart = this.sessionDuration;
    }

    // Initialize ENTRAIN tracking
    this._tcsAtEntry = V ? V.tcs : 0;
    this._tcsMaxInState = V ? V.tcs : 0;
    this._tcsHistory = [];
    this._entryVector = V ? { ...V } : null;
    // Target-regime coherence peak + mean trackers (0-1 scale), reset each prescription.
    const regimeKey = this._targetRegime ? this._targetRegime.toLowerCase() : null;
    this._regimeCoherenceMaxInState = (V && regimeKey && V[regimeKey] != null) ? V[regimeKey] : 0;
    this._regimeCoherenceSumInState = 0;
    this._regimeCoherenceCountInState = 0;
    // Fresh prescription: reset slope-veto budget (at most one veto per prescription).
    this._slopeVetoUsed = false;
    // Fresh prescription: next ENTRAIN is a base window, not an extension.
    this._inExtension = false;

    this._transition('ENTRAIN',
      `Playing ${freq?.frequency_hz || '?'} Hz, entering entrainment`);
  }

  _tickEntrain(V, F, duration) {
    if (!V || V.tcs == null) return;

    // Calibrated 2026-04-17 after session analysis: extend to 45s on HOLD/veto extensions and on all base windows after the first pivot.
    const baseMin = this.config.entrain_min_duration_sec || 30;
    const extMin = this.config.entrain_extended_min_duration_sec ?? 45;
    const minDuration = (this._inExtension || this._hasPivotedEver) ? extMin : baseMin;
    const maxDuration = this.config.entrain_max_duration_sec || 180;

    // Track TCS
    this._tcsHistory.push(V.tcs);
    if (V.tcs > this._tcsMaxInState) this._tcsMaxInState = V.tcs;

    // Track target-regime coherence peak + running mean (for sustain-based escalation).
    if (this._targetRegime) {
      const key = this._targetRegime.toLowerCase();
      const v = V[key];
      if (v != null && isFinite(v)) {
        if (v > this._regimeCoherenceMaxInState) this._regimeCoherenceMaxInState = v;
        this._regimeCoherenceSumInState += v;
        this._regimeCoherenceCountInState++;
      }
    }

    // v1.2: continuous drift monitoring — updateDrift called every second
    if (F) this._arousal.updateDrift(F, performance.now() / 1000);

    // Check termination conditions (Doc 3 §5)
    if (this._checkTermination(V)) return;

    // Transition to EVALUATE when conditions are met
    const slopeThreshold = this.config.plateau_slope_threshold || 0.1;
    const slope = this._tcsHistory.length >= 15
      ? Math.abs(this._tcsHistory.slice(-15).reduce((a, b) => a + b, 0) / 15 - V.tcs)
      : 1;

    const shouldEvaluate = duration >= minDuration && (
      (slope < slopeThreshold && duration >= minDuration + 15) || // plateau
      (V.tcs < this._tcsMaxInState - (this.config.decline_from_peak_threshold || 10)) || // decline
      duration >= maxDuration // max duration reached
    );

    if (shouldEvaluate) {
      this._transition('EVALUATE', `Evaluating after ${duration.toFixed(0)}s (TCS: ${V.tcs.toFixed(0)}, peak: ${this._tcsMaxInState.toFixed(0)})`);
    }
  }

  _tickEvaluate(V) {
    if (!V || V.tcs == null) return;

    // Someone who arrived calm and steady gets gentle tones, each left alone for its full three
    // minutes. Their total is high and flat all the time, which would otherwise move on every time.
    const leaveAlone = this._classification === CLASSIFICATIONS.REGULATED_STABLE &&
      this.sessionDuration - this._toneStart < (this.config.entrain_max_duration_sec || 180);

    // v1.2: check if the arousal anchor has queued a sustained direction flip
    const newDirection = this._arousal.consumePendingFlip();
    if (newDirection) onDirectionFlip(newDirection, this._cursor);
    if (newDirection && !leaveAlone) {
      this._transition('ASSESS', `Cascade flipped to ${newDirection} based on sustained drift`);
      this._lastHint = 'PIVOT';
      return;
    }

    const result = evaluate({
      tcsHistory: this._tcsHistory,
      tcsNow: V.tcs,
      tcsAtEntry: this._tcsAtEntry,
      tcsMaxInState: this._tcsMaxInState,
      coherenceVector: V,
      entryVector: this._entryVector,
      baselineTcsMean: this._baselineTcsMean,
      baselineTcsStd: this._baselineTcsStd,
      baselineTcsMax: this._baselineTcsMax,
      baselineTcsRange: this._baselineTcsRange,
      baselineTcsPeakRate: this._baselineTcsPeakRate,
      baselineBcsMean: this._baselineBcsMean,
      baselineBcsUnified: this._baselineBcsUnified,
      slopeVetoAvailable: !this._slopeVetoUsed
    }, this.config);

    // Someone who arrived calm gets one completion tone, not one that never leaves.
    if (result.decision === 'HOLD' && this._classification === CLASSIFICATIONS.REGULATED_ACTIVE &&
        this.sessionDuration - this._toneStart >= (this.config.entrain_max_duration_sec || 180)) {
      result.decision = 'ADVANCE';
      result.reason = 'Completion tone done, your own steadiness carries on';
    }
    if (leaveAlone && result.decision !== 'HOLD') {
      result.decision = 'HOLD';
      result.reason = this._withVest ? 'This tone is left alone for its three minutes' : 'Calm and steady: this tone is left alone';
    }

    if (this._withVest && (result.decision === 'ADVANCE' || result.appliedSlopeVeto)) result.reason += ' (with the vest)';

    this._lastHint = result.decision;

    // Calibrated 2026-04-17 after session analysis: consume the per-prescription veto budget when applied.
    if (result.appliedSlopeVeto) {
      this._slopeVetoUsed = true;
    }

    // Calibrated 2026-04-17 after session analysis: once any pivot has occurred, all subsequent base ENTRAIN windows extend to 45s.
    if (result.decision === 'PIVOT') {
      this._hasPivotedEver = true;
    }

    // Calibrated 2026-04-17 after session analysis: on prescription end (PIVOT/ADVANCE), record the window peak and run the close checks before dispatching.
    // Evaluation order: unified (preferred) → sustained-peak (TCS only) → stagnation.
    if (result.decision === 'PIVOT' || result.decision === 'ADVANCE') {
      this._prescriptionPeaks.push(this._tcsMaxInState);
      if (this._tcsMaxInState > this._sessionMaxTcs) {
        this._sessionMaxTcs = this._tcsMaxInState;
      }
      // The convergence closers — including the sustaining-mode bypass inside
      // them — may not end the session before its least length.
      // Bookkeeping above still runs so the close evaluates correctly once the
      // floor is met. Nor may they while the vest leads.
      if (this._minDoseElapsed() && !this._withVest) {
        if (this._checkUnifiedCoherence()) return;
        if (this._checkSustainedPeak()) return;
        if (this._checkStagnation()) return;
      }
    }

    if (result.decision === 'HOLD') {
      // Calibrated 2026-04-17 after session analysis: HOLD or slope-veto re-entry is an extension, not a fresh base window.
      this._inExtension = true;
      // Re-enter ENTRAIN with same frequency
      this._transition('ENTRAIN', result.reason);
    } else {
      // ADVANCE or PIVOT → go to ASSESS for new frequency
      this._transition('ASSESS', `${result.decision}: ${result.reason}`);
    }
  }

  /** The least length of the closing: 45 s. With a vest that led, long enough to read the body without it. */
  _hugMin() {
    const hug = this.config.hug_min_duration_sec ?? 45;
    return this._vestLast === null ? hug : Math.max(hug, this.config.vest_after_sec ?? 95);
  }

  _tickClosing(V, duration) {
    const minHug = this._hugMin();
    const maxHug = this.config.hug_max_duration_sec ?? 180;
    const graceSec = this.config.hug_peak_lost_grace_sec || 3;

    // Track peak during closing. No reading counts as the peak being lost.
    if (V?.tcs != null && V.tcs >= this._hugPeakTcs) {
      this._hugPeakTcs = V.tcs;
      this._hugPeakLostSince = null;
    } else if (this._hugPeakLostSince === null) {
      this._hugPeakLostSince = performance.now() / 1000;
    }

    if (this._vestLast !== null && duration < minHug) return;

    // End hug after minimum floor + peak lost for grace period, or after three minutes, or at the most of this range.
    const peakLostDuration = this._hugPeakLostSince
      ? (performance.now() / 1000 - this._hugPeakLostSince)
      : 0;

    if ((duration >= minHug && peakLostDuration >= graceSec) || duration >= maxHug || this.sessionDuration >= this._regimeProtocol().max - 10) {
      // Play the heartbeat end-signature
      this.bus.publish('Aetheria_Prescription', { action: 'heartbeat' });
      this._transition('COMPLETE', `${this._vestLast === null ? 'Hug' : 'Closing'} complete. Peak TCS: ${this._hugPeakTcs.toFixed(0)}, held for ${duration.toFixed(0)}s`);
      this._finish(this._closeReason);
    }
  }

  // Calibrated 2026-04-17 after session analysis: CLOSE_ON_UNIFIED_COHERENCE —
  // the therapeutically ideal outcome. TCS sustained at a significant peak
  // AND BCS sustained at unity-coherence magnitude over the trailing window.
  // Preferred over SUSTAINED_PEAK when both would fire, because it's a
  // strictly stronger claim.
  //
  // Tick handling for BCS samples in the trailing window:
  //   - { quality: 'full',  bcs >= threshold } → counts as valid sustain tick
  //   - { quality: 'full',  bcs <  threshold } → counts as valid, fails gate
  //                                              (correct for Path C "no
  //                                              shared modes" legitimate zeros)
  //   - { quality: 'partial' }    → skip, don't count, don't fail
  //   - { quality: 'unavailable' }→ skip, don't count, don't fail
  _checkUnifiedCoherence() {
    const minDur = this.config.unified_min_duration_sec ?? 360;
    if (this.sessionDuration < minDur && !this._baselineBcsUnified) return false;

    // TCS portion (identical to SUSTAINED_PEAK gate stack)
    const peakK = this.config.peak_significance_k ?? 1.5;
    const significantPeak = (this._baselineTcsMean != null && this._baselineTcsStd != null)
      ? this._baselineTcsMean + peakK * this._baselineTcsStd
      : 65;
    if (this._sessionMaxTcs <= significantPeak) return false;

    const sustainRatio = this.config.sustain_ratio ?? 0.85;
    const sustainWindows = this.config.sustain_windows ?? 2;
    const trailingWindows = this.config.trailing_max_windows ?? 3;
    if (this._prescriptionPeaks.length < sustainWindows) return false;
    const trailing = this._prescriptionPeaks.slice(-trailingWindows);
    const trailingMax = trailing.length >= trailingWindows
      ? Math.max(...trailing)
      : this._sessionMaxTcs;
    if (trailingMax <= significantPeak) return false;
    const recentTcs = this._prescriptionPeaks.slice(-sustainWindows);
    const tcsFloor = sustainRatio * trailingMax;
    if (!recentTcs.every(p => p >= tcsFloor)) return false;

    // BCS portion
    const bcsWindowSec = this.config.unified_bcs_window_sec ?? 120;
    const minValid = this.config.unified_bcs_min_valid_samples ?? 12;
    const bcsSustainRatio = this.config.unified_bcs_sustain_ratio ?? 0.85;
    const bcsThreshold = this.config.bcs_significance_threshold ?? 70;

    const now = this.sessionDuration;
    const inWindow = this._bcsSamples.filter(b => now - b.t <= bcsWindowSec);
    const valid = inWindow.filter(b =>
      b.bcsQuality === 'full' && b.bcs != null && isFinite(b.bcs)
    );
    if (valid.length < minValid) return false;
    const above = valid.filter(b => b.bcs >= bcsThreshold);
    if (above.length / valid.length < bcsSustainRatio) return false;

    const bcsMean = valid.reduce((a, b) => a + b.bcs, 0) / valid.length;
    if (this.sessionDuration < minDur && this._baselineBcsUnified) {
      const saved = minDur - this.sessionDuration;
      console.log(`Policy: sustaining-mode bypass — UNIFIED_COHERENCE fired at ${this.sessionDuration.toFixed(1)}s (normal gate at ${minDur}s, saved ${saved.toFixed(1)}s). Without bypass: would have continued entrainment.`);
    }
    this._enterClosing(
      `unified coherence held — TCS sustained=${recentTcs.length}/${sustainWindows}, BCS valid=${valid.length}, BCS above-threshold=${above.length}/${valid.length} (session_max_tcs=${this._sessionMaxTcs.toFixed(1)}, bcs_mean=${bcsMean.toFixed(1)})`
    );
    return true;
  }

  // Calibrated 2026-04-17 after session analysis: CLOSE_ON_SUSTAINED_PEAK — coherence has settled at a meaningful peak; close gracefully on success.
  //
  // The sustain floor uses a *trailing* max over the last trailing_max_windows
  // prescriptions rather than the all-time session_max_tcs. Rationale:
  // SUSTAIN asks "are we still performing at a high level?" which is naturally
  // a recent question; an exceptional early peak should not permanently raise
  // the bar beyond normal variance. The all-time session_max_tcs is still
  // used as the significance gate ("did we ever reach a real peak?") — only
  // the ratio floor is changed.
  //
  // STAGNATION continues to use session_max_tcs because it asks "did we fall
  // far below our best?" which requires an all-time reference.
  _checkSustainedPeak() {
    const minDur = this.config.success_min_duration_sec ?? 360;
    const ratio = this.config.sustain_ratio ?? 0.85;
    const windows = this.config.sustain_windows ?? 2;
    const trailingWindows = this.config.trailing_max_windows ?? 3;
    if (this.sessionDuration < minDur && !this._baselineBcsUnified) return false;
    if (this._prescriptionPeaks.length < windows) return false;

    const peakK = this.config.peak_significance_k ?? 1.5;
    const significantPeak = (this._baselineTcsMean != null && this._baselineTcsStd != null)
      ? this._baselineTcsMean + peakK * this._baselineTcsStd
      : 65;
    if (this._sessionMaxTcs <= significantPeak) return false;

    // Trailing-max reference: fall back to all-time session_max when fewer
    // than trailing_max_windows prescriptions have completed.
    const trailing = this._prescriptionPeaks.slice(-trailingWindows);
    const trailingMax = trailing.length >= trailingWindows
      ? Math.max(...trailing)
      : this._sessionMaxTcs;

    // Sustained success requires the recent cluster itself to be
    // therapeutically meaningful — not just tightly clustered internally.
    // Without this gate, a session that peaks high then settles into a low
    // plateau (e.g., peaked 86 then holds 54-58) fires SUSTAINED_PEAK
    // because trailing_max follows the decline down and a low floor (~49)
    // is easily cleared. That mislabels stagnation as success. Closing on
    // STAGNATION is the correct label for low-plateau sessions.
    if (trailingMax <= significantPeak) return false;

    const recent = this._prescriptionPeaks.slice(-windows);
    const floor = ratio * trailingMax;
    if (!recent.every(p => p >= floor)) return false;

    // A peak is one second. Held means the last two minutes, as a whole, are above the start as well, and are a real
    // level: plain noise stays near the bottom of the scale.
    const lately = this._tcsSamples.filter((s) => s.t > this.sessionDuration - 120).map((s) => s.tcs);
    if (lately.length >= 60 && mean(lately) <= Math.max(significantPeak, this.config.held_min_tcs ?? 30)) return false;

    const recentStr = recent.map(p => p.toFixed(1)).join(', ');
    if (this.sessionDuration < minDur && this._baselineBcsUnified) {
      const saved = minDur - this.sessionDuration;
      console.log(`Policy: sustaining-mode bypass — SUSTAINED_PEAK fired at ${this.sessionDuration.toFixed(1)}s (normal gate at ${minDur}s, saved ${saved.toFixed(1)}s). Without bypass: would have continued entrainment.`);
    }
    this._enterClosing(`coherence held — closing on peak (session_max=${this._sessionMaxTcs.toFixed(1)}, trailing_max=${trailingMax.toFixed(1)}, recent_peaks=[${recentStr}])`);
    return true;
  }

  // How long this session is: { min, optimal, max } in seconds, the least, usual
  // and most of its range in DURATION_PROTOCOL (GUT stays within the 30 minute
  // cap). A choice of length, not a measured need. Falls back to flat
  // session_min/max when no range sets it.
  _regimeProtocol() {
    const tbl = this.config.regime_protocol_sec || {};
    const most = this.config.session_max_duration_sec ?? 1800;
    const def = { min: this.config.session_min_duration_sec ?? 900, optimal: most, max: most };
    const r = this._lengthRange === undefined ? this._targetRegime : this._lengthRange;
    return r && tbl[r] ? { range: r, ...def, ...tbl[r] } : def;
  }

  // Has the session run its least length? No close on what was reached (goal,
  // sustained-peak, unified, stagnation, exhausted), and none because no tone is
  // needed, may fire before this is true.
  _minDoseElapsed() {
    return this.sessionDuration >= this._regimeProtocol().min;
  }

  /** Without a signal a session may end from here: 15 minutes, or 10 when its range is HEAD. */
  _earliestClose() { return Math.min(this.config.session_min_duration_sec ?? 900, this._regimeProtocol().min); }

  _checkTermination(V) {
    // A non-converging session runs to the usual length of its range.
    const { range, optimal, max } = this._regimeProtocol();
    const goalTcs = this.config.goal_tcs_threshold || 80;
    const goalSustain = this.config.goal_sustain_duration_sec || 60;

    // The closing hug takes 45 seconds to three minutes, and the last heartbeats eight seconds. They
    // belong to the session: closing starts so that a short hug ends at the usual length, and so that
    // a long one still fits in the 30 minutes.
    const hug = this._hugMin(), longHug = this.config.hug_max_duration_sec ?? 180;
    const cap = this.config.session_max_duration_sec ?? 1800;
    if (this.sessionDuration >= Math.min(optimal + this._lengthLate - hug, max - 10 - hug, cap - 10 - longHug)) {
      const minutes = Math.round(optimal / 60);
      this._enterClosing(`Time to close: ${range ? `the usual length for ${range} is ${minutes} minutes${this._lengthLate ? ', and the first tone came late' : ''}` : `a session is at most ${minutes} minutes`}`);
      return true;
    }

    // Goal reached: TCS >= 80 sustained for 60s — but never before the least length.
    // And not while the vest leads: then the level is not the person's own.
    if (this._minDoseElapsed() && !this._withVest && V.tcs >= goalTcs) {
      if (!this._goalSustainStart) this._goalSustainStart = performance.now() / 1000;
      if ((performance.now() / 1000 - this._goalSustainStart) >= goalSustain) {
        this._enterClosing(`Goal reached: TCS ≥ ${goalTcs} sustained for ${goalSustain}s`);
        return true;
      }
    } else {
      this._goalSustainStart = null;
    }

    // No tone needed: the least length is enough, unless the vest leads.
    if (this._holdReason === 'steady' && this._minDoseElapsed() && !this._withVest) {
      this._enterClosing(this._steadyWords().end);
      return true;
    }

    return false;
  }

  // Count local maxima in the baseline TCS series with prominence ≥ 0.5σ on at
  // least one side (filters sensor jitter). Returns peaks per minute.
  _computeBaselinePeakRate(samples) {
    if (samples.length < 3) return 0;
    const sigma = std(samples);
    const threshold = 0.5 * sigma;
    let peaks = 0;
    for (let i = 1; i < samples.length - 1; i++) {
      if (samples[i] > samples[i - 1] && samples[i] > samples[i + 1] &&
          (samples[i] - samples[i - 1] >= threshold || samples[i] - samples[i + 1] >= threshold)) {
        peaks++;
      }
    }
    const durationMin = (this.config.baseline_duration_sec ?? 90) / 60;
    return durationMin > 0 ? peaks / durationMin : 0;
  }

  // Calibrated 2026-04-18 after 3-session analysis: CLOSE_ON_STAGNATION detects
  // destabilization — the trailing prescription peaks sit below
  // baseline_mean − k·baseline_std, meaning the user's post-baseline state is
  // meaningfully worse than their resting state. Replaces the earlier
  // "fell from session_max" rule, which relied on an entrainment peak that
  // often never materialized when entrainment TCS ran below baseline TCS.
  _checkStagnation() {
    const k = this.config.destabilization_k_std ?? 1.0;
    const minRx = this.config.destabilization_min_prescriptions ?? 2;
    const windows = this.config.destabilization_windows ?? 2;

    if (this._baselineTcsMean == null || this._baselineTcsStd == null) return false;
    if (this._frequencyHistory.length < minRx) return false;

    const recent = this._prescriptionPeaks.slice(-windows);
    if (recent.length < windows) return false;

    const floor = this._baselineTcsMean - k * this._baselineTcsStd;
    const meanRecent = recent.reduce((a, b) => a + b, 0) / recent.length;
    if (meanRecent >= floor) return false;

    this._enterClosing(
      `destabilized — trailing peaks mean=${meanRecent.toFixed(1)} < baseline floor=${floor.toFixed(1)} (μ=${this._baselineTcsMean.toFixed(1)} σ=${this._baselineTcsStd.toFixed(1)}, k=${k})`
    );
    return true;
  }

  // Least-squares slope (value per 60s) across `samples` filtered to the last
  // `windowSec` seconds. Returns { slope, n }. slope is null when fewer than
  // 3 samples fall in the window or the time spread is zero.
  _slopePer60s(samples, windowSec, valueKey) {
    const now = this.sessionDuration;
    const recent = samples.filter(s =>
      s.t != null && now - s.t <= windowSec && s[valueKey] != null && isFinite(s[valueKey])
    );
    const n = recent.length;
    if (n < 3) return { slope: null, n };
    const tMean = recent.reduce((a, s) => a + s.t, 0) / n;
    const vMean = recent.reduce((a, s) => a + s[valueKey], 0) / n;
    let num = 0, den = 0;
    for (const s of recent) {
      const dt = s.t - tMean;
      num += dt * (s[valueKey] - vMean);
      den += dt * dt;
    }
    if (den === 0) return { slope: null, n };
    return { slope: (num / den) * 60, n };
  }

  _enterClosing(reason) {
    // Close-time trajectory — retrospective evidence for "was this close
    // premature?" Applies to every close path; not part of the reason string.
    const tcsTraj = this._slopePer60s(this._tcsSamples, 60, 'tcs');
    const bcsFull = this._bcsSamples.filter(s => s.bcsQuality === 'full');
    const bcsTraj = this._slopePer60s(bcsFull, 120, 'bcs');
    const fmt = (x) => x == null ? 'n/a' : (x >= 0 ? '+' : '') + x.toFixed(1);
    let verdict;
    if (tcsTraj.slope != null && bcsTraj.slope != null) {
      if (tcsTraj.slope > 0 && bcsTraj.slope > 0) verdict = 'deepening at close';
      else if (tcsTraj.slope < 0 && bcsTraj.slope < 0) verdict = 'stable or declining';
      else verdict = 'mixed';
    } else {
      verdict = 'insufficient data';
    }
    console.log(`Policy: trajectory at close — TCS slope ${fmt(tcsTraj.slope)}/60s (n=${tcsTraj.n}), BCS slope ${fmt(bcsTraj.slope)}/60s (n=${bcsTraj.n}). Verdict: ${verdict}.`);

    // Closing selection: targeted-selection spec §4.5 chooses by whether the
    // targeted deficit was engaged and improved. Fallback = lead-regime root-9.
    const V = this._view(this._latestCoherence);
    const useTargeted = this.config.use_targeted_selection !== false;
    let closingFreq = null;
    const measured = this._measuredParts(V);
    // Nothing is read because of the vest: keep what plays, and close like any session. The vest is silent from here.
    const setAside = measured.length === 0 && V?.heartTrusted === false && this._latestFeatures?.sensors?.strap !== 'off';
    if (measured.length === 0 && !setAside) {
      // Nothing is measured, so no tone is chosen "for you". Fade out and finish.
      this._closeReason = reason;
      this._setHold(null);
      this.bus.publish('Aetheria_Prescription', { action: 'stop' });
      this._currentFrequency = null;
      this._transition('COMPLETE', `${reason}. No signal, so no closing tone`);
      this._finish(reason);
      return;
    }
    if (useTargeted && measured.includes(this._targetRegime) && this._baselineStats) {
      closingFreq = selectClosingBridge({
        library: this.library,
        baseline: this._baselineStats,
        liveCoherence: V,
        targetRegime: this._targetRegime,
        history: this._frequencyHistory,
      });
    }
    if (setAside) closingFreq = this._currentFrequency;
    else if (!closingFreq) {
      const leadRegime = measured.includes(V.lead) ? V.lead : measured[0];
      const closingFreqs = this.library
        .filter(f => f.regime === leadRegime && f.digital_root === 9)
        .sort((a, b) => a.frequency_hz - b.frequency_hz);
      closingFreq = closingFreqs[0] || this._currentFrequency;
    }
    this._currentFrequency = closingFreq;

    // Play closing frequency
    if (closingFreq) this.bus.publish('Aetheria_Prescription', {
      action: 'play',
      frequency: closingFreq,
      crossfade_sec: 4,
      rationale: 'closing',
      classification_at_fire: this._classification,
      baseline_ref: this._baselineStats ? {
        GUT_mean:   this._baselineStats.GUT?.mean   ?? null,
        HEART_mean: this._baselineStats.HEART?.mean ?? null,
        HEAD_mean:  this._baselineStats.HEAD?.mean  ?? null,
      } : null,
    });

    this._hugPeakTcs = V?.tcs || 0;
    this._hugPeakLostSince = null;
    this._closeReason = reason;
    this._setHold(null);
    if (this._rebase) this._finishQuickRebaseline();

    this._transition('CLOSING', `${reason}. Closing ${closingFreq ? `with ${closingFreq.frequency_hz} Hz (${closingFreq.regime} · ${closingFreq.name})` : 'without a tone'}`);
  }

  /** A session that never got a signal. */
  _endWithoutSignal(reason = 'No signal from any sensor') {
    this._setHold(null);
    this._transition('COMPLETE', reason);
    this._finish(reason);
  }

  _finish(reason) {
    if (this._interval) clearInterval(this._interval);
    this._interval = null;
    for (const unsub of this._unsubscribers) unsub();
    this._unsubscribers = [];

    // Stop audio after heartbeat completes, then tell the app the session has ended.
    this._finishTimer = setTimeout(() => {
      this.bus.publish('Aetheria_Prescription', { action: 'stop' });
      this.bus.publish('Aetheria_State', { type: 'session_complete', reason: reason || 'Session complete', duration: this.sessionDuration });
    }, 8000);
  }
}
