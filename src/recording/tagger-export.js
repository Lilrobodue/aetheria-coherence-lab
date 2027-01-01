// recording/tagger-export.js
// Builds a filtered JSON export for the Aetheria Session Tagger.
// Pure function — takes the full session JSON, returns the subset per the data contract.

import { usualParts, vestReport } from './session-report.js';

export const TAGGER_URL = 'https://aetheria-session-tagger.org';

export function buildTaggerExport(fullSessionJSON) {
  const { metadata, streams } = fullSessionJSON;
  const coherence = streams.coherence || [];
  const bcs = streams.bcs || [];
  const state = streams.state || [];
  const prescription = streams.prescription || [];

  // Duration from ISO timestamps
  const startMs = metadata.startTime ? new Date(metadata.startTime).getTime() : 0;
  const endMs = metadata.endTime ? new Date(metadata.endTime).getTime() : startMs;
  const durationSeconds = Math.round((endMs - startMs) / 1000);

  // TCS stats
  // null: no reading. Totals made of another number of parts are another scale, so they are left out.
  const usual = usualParts(coherence);
  const tcsValues = coherence.filter(c => c.tcs != null && isFinite(c.tcs) && (c.parts ?? 0) === usual).map(c => c.tcs);
  const peakTcs = tcsValues.length > 0 ? Math.max(...tcsValues) : null;
  const meanTcs = tcsValues.length > 0
    ? tcsValues.reduce((a, b) => a + b, 0) / tcsValues.length : null;

  // BCS stats (null if no BCS stream — older sessions predate v1.3 Phase 7).
  // Calibrated 2026-04-17: null samples (MEMD could not produce a valid
  // sharedEnergy on that tick) are filtered out — they are "no measurement"
  // gaps, not zeros. This corrects peak/mean aggregates on sessions with
  // exact-zero dropouts at start/end.
  const bcsValues = bcs.map(b => b.bcs).filter(v => v != null && isFinite(v));
  const hasBcs = bcsValues.length > 0;
  const peakBcs = hasBcs ? Math.max(...bcsValues) : null;
  const meanBcs = hasBcs
    ? bcsValues.reduce((a, b) => a + b, 0) / bcsValues.length : null;
  const sampleCount = bcs.length;
  const gapCount = bcs.filter(b => b.sharedEnergy == null).length;

  // Phase transition
  const phaseTransitionEntry = bcs.find(b => b.phaseTransition === true);
  const phaseTransitionDetected = !!phaseTransitionEntry;
  const phaseTransitionTimeSeconds = phaseTransitionEntry
    ? phaseTransitionEntry.t : null;

  // Harm stats
  const harmValues = coherence.map(c => c.harm).filter(v => v != null && isFinite(v));
  const harmOneCount = harmValues.filter(v => v === 1.0).length;
  const harmMean = harmValues.length > 0
    ? harmValues.reduce((a, b) => a + b, 0) / harmValues.length : null;

  // Cascade flips: state transitions with "flipped" in the reason
  const cascadeFlips = state.filter(
    s => s.reason && s.reason.toLowerCase().includes('flipped')
  ).length;

  // Prescriptions with action === 'play'
  const prescriptionsCount = prescription.filter(p => p.action === 'play').length;

  // Closing type: graceful if any state reached CLOSING, else user_stopped
  const closingType = state.some(s => s.to === 'CLOSING')
    ? 'graceful' : 'user_stopped';

  // Interval analysis (shared IntervalAnalysis module). Attached by main.js
  // before export; absent on sessions recorded before this feature, so guard.
  const ia = fullSessionJSON.intervalAnalysis || null;

  // A session with the vest says so, which of Flow and Hug led longest, for how long each did, and for how long the
  // heart's wave went with Flow. Never average it with plain ones.
  const vest = vestReport(fullSessionJSON);

  return {
    aetheria_export_version: '1.0',
    export_type: 'session_summary_for_tagger',
    exported_at: new Date().toISOString(),

    // metadata block for compatibility with the Session Tagger's validation
    metadata: {
      sessionId: metadata.sessionId,
      userId: metadata.userId,
      startTime: metadata.startTime,
      endTime: metadata.endTime,
      softwareVersion: metadata.softwareVersion
    },

    session: {
      sessionId: metadata.sessionId,
      startTime: metadata.startTime,
      endTime: metadata.endTime,
      duration_seconds: durationSeconds,
      softwareVersion: metadata.softwareVersion
    },

    summary: {
      // 1: before chance was taken off and the scale was fixed. 2: 0 is chance, one scale.
      // Never average or graph the two together.
      score_version: metadata.scoreVersion ?? 1,
      peak_tcs: peakTcs === null ? null : +peakTcs.toFixed(1),
      mean_tcs: meanTcs === null ? null : +meanTcs.toFixed(1),
      peak_bcs: hasBcs ? +peakBcs.toFixed(1) : null,
      mean_bcs: hasBcs ? +meanBcs.toFixed(1) : null,
      bcs_sample_count: sampleCount,
      bcs_gap_count: gapCount,
      phase_transition_detected: phaseTransitionDetected,
      phase_transition_time_seconds: phaseTransitionTimeSeconds,
      harm_one_count: harmOneCount,
      harm_mean: harmMean === null ? null : +harmMean.toFixed(3),
      cascade_flips: cascadeFlips,
      prescriptions_count: prescriptionsCount,
      closing_type: closingType,

      // Interval analysis summary (null on pre-feature sessions). The cascade
      // score reflects the harmonic structure of the frequencies actually
      // delivered; the library score is the static 27-position reference.
      interval_coherence_score: ia ? ia.cascade.coherenceScore : null,
      interval_classification: ia ? ia.cascade.classification : null,
      interval_ratio_369: ia ? ia.cascade.ratio369 : null,
      interval_dominant_regime: ia ? ia.cascade.dominantRegime : null,
      interval_library_score: ia ? ia.library.coherenceScore : null,
      duration_minutes: ia ? ia.duration.actualMinutes : null,
      duration_protocol_met: ia ? ia.duration.met : null,
      duration_protocol_status: ia ? ia.duration.status : null
    },

    ...(vest && { vest: { ...metadata.vest, led: vest.ledSec ? vest.mode : null, led_seconds: vest.ledBy, wave_seconds: { with_vest: vest.wave.withSec, compared: vest.wave.comparedSec } } }),

    // Full interval-analysis block (null on pre-feature sessions).
    interval_analysis: ia,

    // Calibrated 2026-04-17 after session analysis: bcs_value and
    // bcs_shared_energy may contain JSON null for ticks where MEMD could
    // not produce a valid measurement. Downstream consumers (Session
    // Tagger, analytics) MUST treat null as a gap, not as zero.
    // bcs_value_quality ∈ 'full' | 'partial' | 'unavailable'
    // bcs_shared_energy_quality ∈ 'ok' | 'low_variance' | 'divide_by_zero' | 'nan_guard'
    time_series: {
      coherence_t: coherence.map(c => c.t),
      coherence_tcs: coherence.map(c => c.tcs),
      coherence_gut: coherence.map(c => c.gut),
      coherence_heart: coherence.map(c => c.heart),
      coherence_head: coherence.map(c => c.head),
      coherence_plv: coherence.map(c => c.plv),
      coherence_harm: coherence.map(c => c.harm),
      bcs_t: bcs.map(b => b.t),
      bcs_value: bcs.map(b => b.bcs ?? null),
      bcs_value_quality: bcs.map(b => b.bcsQuality ?? null),
      bcs_kuramoto: bcs.map(b => b.kuramoto ?? null),
      bcs_shared_energy: bcs.map(b => b.sharedEnergy ?? null),
      bcs_shared_energy_quality: bcs.map(b => b.sharedEnergyQuality ?? null),
      bcs_mutual_info: bcs.map(b => b.mutualInfo ?? null),
      bcs_phase_transition: bcs.map(b => b.phaseTransition)
    },

    state_transitions: state.map(s => ({ ...s })),
    prescriptions: prescription.map(p => ({ ...p }))
  };
}
