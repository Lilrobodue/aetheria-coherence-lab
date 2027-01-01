// recording/session-report.js
// Generates the post-session summary report from Doc 3 §6.
// This is the post-session reflection material and the labeled
// training data for the eventual v2 ML policy.

/** How many parts the total was made of for most of the session (0 in files from before this was written down). */
export function usualParts(coherence) {
  const n = {};
  for (const c of coherence) if (c.tcs != null) n[c.parts ?? 0] = (n[c.parts ?? 0] ?? 0) + 1;
  return +(Object.keys(n).sort((a, b) => n[b] - n[a] || b - a)[0] ?? 0);
}

/**
 * Generate a session report from recorded session data.
 *
 * @param {object} sessionJson - from SessionRecorder.toJSON()
 * @returns {object} structured report
 */
export function generateReport(sessionJson) {
  const { metadata, streams } = sessionJson;
  const coherence = streams.coherence || [];
  const state = streams.state || [];
  const prescriptions = streams.prescription || [];

  // Duration
  const duration = coherence.length > 0
    ? coherence[coherence.length - 1].t - coherence[0].t
    : 0;

  // TCS statistics
  // Totals made of fewer parts are another scale: a headband alone can read 100 where all three read 60.
  const usual = usualParts(coherence);
  const whole = (c) => c.tcs != null && isFinite(c.tcs) && (c.parts ?? 0) === usual;
  const tcsValues = coherence.filter(whole).map(c => c.tcs);
  const baselineTcs = tcsValues.length > 10 ? tcsValues.slice(0, 10).reduce((a, b) => a + b, 0) / 10 : null;
  const finalTcs = tcsValues.length > 0 ? tcsValues[tcsValues.length - 1] : null;
  const peakTcs = tcsValues.length > 0 ? Math.max(...tcsValues) : null;
  const peakTcsTime = coherence.find(c => whole(c) && c.tcs === peakTcs)?.t || 0;
  const round = (v, d) => v == null ? null : +v.toFixed(d);

  // Frequencies played
  const played = prescriptions
    .filter(p => p.action === 'play' && p.freq)
    .map(p => ({ freq: p.freq, regime: p.regime, name: p.name, time: p.t }));

  // Compute per-frequency stats from coherence data
  const frequenciesPlayed = [];
  for (let i = 0; i < played.length; i++) {
    const startTime = played[i].time;
    const endTime = played[i + 1]?.time || (coherence.length > 0 ? coherence[coherence.length - 1].t : startTime);

    const coherenceDuring = coherence.filter(c => c.t >= startTime && c.t < endTime && c.tcs != null);
    const tcsStart = coherenceDuring[0]?.tcs ?? null;
    const tcsEnd = coherenceDuring[coherenceDuring.length - 1]?.tcs ?? null;

    // Find the decision that ended this frequency
    const nextTransition = state.find(s => s.t >= endTime - 1 && s.from === 'EVALUATE');
    const decision = nextTransition?.reason?.split(':')[0] || 'END';

    frequenciesPlayed.push({
      freq: played[i].freq,
      regime: played[i].regime,
      name: played[i].name,
      duration: +(endTime - startTime).toFixed(0),
      tcsDelta: tcsStart === null ? null : +(tcsEnd - tcsStart).toFixed(1),
      decision
    });
  }

  // Count decisions
  const decisions = state.filter(s => s.from === 'EVALUATE');
  const pivots = decisions.filter(d => d.reason?.includes('PIVOT')).length;
  const holds = decisions.filter(d => d.reason?.includes('HOLD') || d.reason?.includes('Giving')).length;
  const advances = decisions.filter(d => d.reason?.includes('ADVANCE') || d.reason?.includes('Strong') || d.reason?.includes('Peak was') || d.reason?.includes('plateau')).length;

  // Deficit at start/end
  const deficitAtStart = coherence.length > 10 ? coherence[10].deficit : 'NONE';
  const deficitAtEnd = coherence.length > 0 ? coherence[coherence.length - 1].deficit : 'NONE';

  // PLV at start/end
  const plvs = coherence.map(c => c.plv).filter(v => v != null);
  const plvAtStart = plvs[0];
  const plvAtEnd = plvs[plvs.length - 1];

  return {
    sessionId: metadata.sessionId,
    userId: metadata.userId,
    startTime: metadata.startTime,
    endTime: metadata.endTime,
    durationSec: +duration.toFixed(0),
    // Interval analysis (shared module) — present when attached before report.
    intervalAnalysis: sessionJson.intervalAnalysis || null,
    scoreVersion: metadata.scoreVersion ?? 1,
    endReason: metadata.endReason ?? null,
    baselineTcs: round(baselineTcs, 1),
    finalTcs: round(finalTcs, 1),
    peakTcs: round(peakTcs, 1),
    peakTcsTime: +peakTcsTime.toFixed(0),
    frequenciesPlayed,
    pivots,
    holds,
    advances,
    deficitAtStart,
    deficitAtEnd,
    triunePlvAtStart: round(plvAtStart, 2),
    triunePlvAtEnd: round(plvAtEnd, 2),
    totalCoherenceSamples: coherence.length,
    totalRRSamples: (streams.rr || []).length
  };
}
