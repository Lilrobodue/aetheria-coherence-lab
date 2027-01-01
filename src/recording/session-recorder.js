// recording/session-recorder.js
// Records all event bus streams during a session as timestamped JSON.
// Every stream is captured: sensor data, features, coherence, state transitions,
// prescriptions, and audio/haptic events.
//
// The recording is the labeled training data for the eventual v2 ML policy
// and can be replayed through the system for threshold tuning.

import { SCORE_VERSION } from '../coherence/coherence-vector.js';

// What the vest does in this file. Raise it when Flow or Hug starts to behave differently, so old and new are told apart.
export const VEST_VERSION = 3; // 3: Flow follows a clear wave that is slower than the vest (reason: following), 2: seen.withVest is measured against the swell itself (vest/in-step.js), 1: against the breathing rate

export class SessionRecorder {
  constructor(bus, sessionId, userId) {
    this.bus = bus;
    this.sessionId = sessionId || `${new Date().toISOString().slice(0, 10)}_${Date.now()}`;
    this.userId = userId || 'default';
    this._recording = false;
    this._unsubscribers = [];
    this._startTime = null;

    // Recorded data organized by stream
    this._streams = {
      rr: [],
      eeg: [],
      ppg: [],
      fnirs: [],
      imu: [],
      features: [],
      coherence: [],
      state: [],
      prescription: [],
      bcs: [],
      audio: [],
      haptic: []
    };

    // Metadata
    this._metadata = {
      sessionId: this.sessionId,
      userId: this.userId,
      startTime: null,
      endTime: null,
      softwareVersion: '1.0.0',
      // What the scores in this file mean. Files without this field are scale 1: the scale moved at
      // the end of the baseline and chance was not taken off. Never average or graph the two together.
      scoreVersion: SCORE_VERSION,
      endReason: null,
      lengthRange: null, // the range that set how long the session is. null: none did. Absent in older files.
      holds: [],
      sensors: [],
      baseline: null,
    };

    // Current arrival-state phase/classification — written onto coherence
    // samples so downstream tools can render baseline vs prescription windows.
    this._currentPhase = 'idle';
    this._currentClassification = null;

    // Downsampled counters (don't record every single EEG/PPG sample)
    this._eegCounter = 0;
    this._ppgCounter = 0;
  }

  get recording() { return this._recording; }
  get sampleCount() {
    let total = 0;
    for (const arr of Object.values(this._streams)) total += arr.length;
    return total;
  }

  start() {
    if (this._recording) return;
    this._recording = true;
    this._startTime = performance.now() / 1000;
    this._metadata.startTime = new Date().toISOString();

    // A value that was not measured is saved as null, never as 0.
    const round = (v, d) => v == null || !isFinite(v) ? null : +v.toFixed(d);

    // Subscribe to all relevant streams
    this._sub('Aetheria_RR', (p) => {
      this._streams.rr.push({
        t: this._relTime(p.beat_t ?? p.timestamp), // when the beat happened
        hr: p.hr_bpm,
        rr: p.rr_ms
      });
    });

    // EEG: record one snapshot per second (heavily downsampled)
    this._sub('Aetheria_EEG', (p) => {
      this._eegCounter++;
      if (this._eegCounter % 64 !== 0) return; // ~4 Hz from batch events
      if (p.batch) {
        // Record last sample from each channel
        const snapshot = {};
        for (const [ch, vals] of Object.entries(p.batch)) {
          snapshot[ch] = +(vals[vals.length - 1]).toFixed(2);
        }
        this._streams.eeg.push({ t: this._relTime(p.timestamp), ...snapshot });
      }
    });

    // PPG: record downsampled
    this._sub('Aetheria_PPG', (p) => {
      this._ppgCounter++;
      if (this._ppgCounter % 4 !== 0) return;
      const v = p.batch ? p.batch[p.batch.length - 1] : p.value;
      this._streams.ppg.push({
        t: this._relTime(p.timestamp),
        v: round(v, 3),
        hr: p.heartRate
      });
    });

    this._sub('Aetheria_fNIRS', (p) => {
      this._streams.fnirs.push({
        t: this._relTime(p.timestamp),
        hbO: p.hbO,
        hbR: p.hbR
      });
    });

    // Features: 1 Hz, full object
    this._sub('Aetheria_Features', (p) => {
      if (p.type !== 'all_features') return;
      this._streams.features.push({
        t: this._relTime(p.timestamp),
        heart: p.heart ? { ...p.heart } : null,
        gut: p.gut ? { ...p.gut } : null,
        head: p.head ? {
          alphaAbove: p.head.alphaAbove,
          thetaAbove: p.head.thetaAbove,
          betaAbove: p.head.betaAbove,
          alphaPowerNorm: p.head.alphaPowerNorm,
          thetaAlphaRatio: p.head.thetaAlphaRatio,
          frontalAlphaAsymmetry: p.head.frontalAlphaAsymmetry,
          betaPower: p.head.betaPower,
          hbDiff: p.head.hbDiff,
          iaf: p.head.iaf
        } : null,
        resp: p.respiration || null,
        sensors: p.sensors ? { strap: p.sensors.strap, headband: p.sensors.headband, touching: p.sensors.eeg?.count ?? 0 } : null
      });
    });

    // Coherence: 1 Hz
    this._sub('Aetheria_Coherence', (p) => {
      this._streams.coherence.push({
        t: this._relTime(p.timestamp),
        tcs: round(p.tcs, 1),
        parts: p.parts ?? null,
        gut: round(p.gut, 3),
        heart: round(p.heart, 3),
        head: round(p.head, 3),
        plv: round(p.triunePLV, 3),
        harm: round(p.harmonicLock, 3),
        deficit: p.deficit,
        lead: p.lead,
        phase: this._currentPhase,
      });
    });

    // BCS: ~0.1 Hz (proof layer)
    // Calibrated 2026-04-17 after session analysis: preserve null for
    // no-measurement ticks instead of coercing to 0 — downstream consumers
    // must distinguish "no measurement" from "zero measurement."
    this._sub('Aetheria_BCS', (p) => {
      const pt = p.phaseTransition || {};
      this._streams.bcs.push({
        t: this._relTime(p.timestamp),
        bcs: round(p.bcs, 1),
        bcsQuality: p.bcsQuality || null,
        kuramoto: round(p.kuramoto, 3),
        sharedEnergy: round(p.sharedEnergy, 3),
        sharedEnergyQuality: p.sharedEnergyQuality || null,
        mutualInfo: round(p.mutualInfo, 3),
        phaseTransition: pt.detected || false,
        ptWindow: pt.window ?? 0,
        ptDuration: pt.durationTicks ?? 0,
      });
    });

    // State transitions: event-based
    this._sub('Aetheria_State', (p) => {
      if (p.type === 'state_transition') {
        const rec = {
          t: this._relTime(p.timestamp),
          from: p.from,
          to: p.to,
          reason: p.reason,
        };
        // Enriched selection-reason block (targeted-selection spec §3.4)
        if (p.classification != null)           rec.classification = p.classification;
        if (p.target_regime != null)            rec.target_regime = p.target_regime;
        if (p.target_regime_rationale != null)  rec.target_regime_rationale = p.target_regime_rationale;
        if (Array.isArray(p.candidate_pool))    rec.candidate_pool = p.candidate_pool;
        if (p.selected != null)                 rec.selected = p.selected;
        if (p.selection_rationale != null)      rec.selection_rationale = p.selection_rationale;
        this._streams.state.push(rec);
      }
      if (p.type === 'hold' && p.reason) this._metadata.holds.push({ t: this._relTime(p.timestamp), reason: p.reason });
      if (p.type === 'length') this._metadata.lengthRange = p.range;
      if (p.type === 'session_complete') this._metadata.endReason = p.reason;
      if (p.type === 'phase') {
        this._currentPhase = p.phase;
        if (p.classification) this._currentClassification = p.classification;
      }
      if (p.type === 'baseline_classified') {
        this._currentClassification = p.classification;
        this._metadata.baseline = {
          ...p.baseline,
          start_t: 0,
          end_t: p.baseline?.duration_s ?? null,
        };
      }
      if (p.type === 'classification_shift') {
        this._currentClassification = p.to;
      }
    });

    // Prescriptions: event-based
    this._sub('Aetheria_Prescription', (p) => {
      this._streams.prescription.push({
        t: this._relTime(p.timestamp),
        action: p.action,
        freq: p.frequency?.frequency_hz,
        regime: p.frequency?.regime,
        name: p.frequency?.name,
        rationale: p.rationale ?? null,
        classification_at_fire: p.classification_at_fire ?? this._currentClassification,
        baseline_ref: p.baseline_ref ?? null,
      });
    });

    // The vest: one row a second while it is not Off. A session without it has no such stream.
    this._sub('Aetheria_Vest', (p) => {
      if (!p.mode || p.mode === 'off') return;
      this._metadata.vest = { mode: p.mode, device: 'woojer_vest_4', version: VEST_VERSION };
      (this._streams.vest ??= []).push({
        t: this._relTime(p.timestamp),
        mode: p.mode,
        state: p.state ?? null,
        voice: p.voice ?? null,       // what sounded: off, tone, flow or hug
        pace: round(p.pace, 2),       // breaths or beats a minute
        phase: round(p.phase01, 3),   // place in the breath or beat, 0 to 1
        level: round(p.level, 2),
        reason: p.reason ?? null,
        seen: p.seen ? { ...p.seen } : null,
        trusted: p.heartTrusted !== false, // false: the strap may be counting the vest, HEART and GUT are not read
        thumps: (p.thumps ?? []).map((x) => round(x - this._startTime, 3)), // when each LUB was played
      });
    });

    // Audio/Haptic: event-based
    this._sub('Aetheria_Audio', (p) => {
      this._streams.audio.push({ t: this._relTime(p.timestamp), ...p });
    });
    this._sub('Aetheria_Haptic', (p) => {
      this._streams.haptic.push({ t: this._relTime(p.timestamp), ...p });
    });

    console.log('SessionRecorder: recording started');
  }

  stop() {
    if (!this._recording) return;
    this._recording = false;
    this._metadata.endTime = new Date().toISOString();

    for (const unsub of this._unsubscribers) unsub();
    this._unsubscribers = [];

    console.log(`SessionRecorder: stopped (${this.sampleCount} samples recorded)`);
  }

  /** Export the full session as a JSON object. */
  toJSON() {
    return {
      metadata: this._metadata,
      streams: this._streams
    };
  }

  /** Trigger a file download of the session JSON. */
  download() {
    const data = this.toJSON();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aetheria-session-${this.sessionId}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    console.log('SessionRecorder: download triggered');
  }

  _sub(streamName, handler) {
    this._unsubscribers.push(this.bus.subscribe(streamName, handler));
  }

  _relTime(timestamp) {
    return +((timestamp - this._startTime).toFixed(2));
  }
}
