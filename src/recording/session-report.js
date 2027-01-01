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

const WINDOW = 64; // seconds: HEART, GUT and the heart rate look back this far
const average = (list, key) => {
  const v = list.map((x) => x[key]).filter((x) => x != null && isFinite(x));
  return v.length >= 10 ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(3) : null; // a few seconds are not a reading
};

/**
 * What was measured before, with and after a vest that led (Flow or Hug). null where nothing was measured: that is
 * never 0. A reading looks back a minute, so one counts as "while it led" when that whole minute was led, and as
 * "after" when the whole minute was without the vest.
 *
 * @param {object} sessionJson - from SessionRecorder.toJSON()
 * @returns {{mode:string, ledSec:number, ledBy:object, doubtSec:number, wave:object, quietStart:object, whileLed:object, after:object}|null}
 *   mode, ledSec: the one that led longest, and for how long. ledBy: seconds of each, { flow, hug }. doubtSec: how long HEART and GUT were not read because of the vest. wave: under Flow, for how long the heart's wave was compared with the swell and for how long it went with it. Each part: { heart, gut: 0..1, hr: beats a minute }.
 *   null when the vest was off all the time.
 */
export function vestReport({ metadata, streams }) {
  const rows = streams.vest ?? [];
  if (!rows.length) return null;
  const sounding = rows.filter((r) => ['flow', 'hug'].includes(r.voice) && r.level > 0);
  // A row holds until the next one. Not each a second: a press makes one of its own in between.
  const holds = rows.map((r, i) => { const d = (rows[i + 1]?.t ?? Infinity) - r.t; return d <= 3 ? d : 1; });
  const time = (fits) => Math.round(rows.reduce((s, r, i) => s + (fits(r) && r.level > 0 ? holds[i] : 0), 0));
  const sec = (m) => time((r) => r.voice === m), compared = (r) => r.voice === 'flow' && (typeof r.seen?.withVest === 'boolean' || r.seen?.apart === true); // apart: while it followed, and not in step
  const wave = { withSec: time((r) => compared(r) && r.seen.withVest), clearSec: time((r) => compared(r) && r.seen.withVest && r.seen.withVestClear), comparedSec: time(compared) };
  // How long the vest followed a slower wave of the person's own, and the slowest pace it kept for 20 seconds in all.
  const went = (r) => r.voice === 'flow' && r.reason?.startsWith('following') && !r.reason.includes('back up'), paces = rows.map((r, i) => ({ pace: r.pace, sec: went(r) && r.level > 0 ? holds[i] : 0 })).filter((r) => r.sec).sort((a, b) => a.pace - b.pace);
  let kept = 0; const followed = { sec: time(went), pace: paces.find((r) => (kept += r.sec) >= 20)?.pace ?? null };
  // The card speaks of one of them: the one that led longest.
  const mode = sounding.length ? (sec('flow') >= sec('hug') ? 'flow' : 'hug') : metadata.vest?.mode ?? rows[rows.length - 1].mode;
  const led = sounding.filter((r) => r.voice === mode);

  const coherence = streams.coherence ?? [], features = streams.features ?? [];
  const hrs = features.map((f) => ({ t: f.t, hr: f.heart?.meanHR ?? null }));
  const read = (fits) => {
    const c = coherence.filter((x) => fits(x.t));
    return { heart: average(c, 'heart'), gut: average(c, 'gut'), hr: average(hrs.filter((x) => fits(x.t)), 'hr') };
  };

  const start = coherence.filter((c) => c.phase === 'baseline').pop()?.t ?? -Infinity; // the end of the quiet start
  const quietStart = read((t) => t > start - 30 && t <= start);
  const base = metadata.baseline;
  if (base) { quietStart.heart = base.HEART?.mean ?? null; quietStart.gut = base.GUT?.mean ?? null; }

  const runs = []; // stretches in which it led without a break
  for (const { t } of led) {
    const last = runs[runs.length - 1];
    if (last && t - last[1] <= 3) last[1] = t; else runs.push([t, t]);
  }
  const whileLed = read((t) => runs.some(([a, b]) => t - WINDOW >= a && t <= b + 1));
  // Under Hug the strap may count thumps, so the rate comes from the vest's own silences.
  if (mode === 'hug') {
    const quiet = rows.filter((r) => r.mode === 'hug' && r.seen);
    quietStart.hr ??= quiet.find((r) => r.seen.firstQuietRate)?.seen.firstQuietRate ?? null;
    const rates = quiet.map((r) => r.seen.quietRate).filter(Boolean), last = rates.pop();
    whileLed.hr = rates.some((r) => r !== last) ? last : null; // the first one again is not a second reading
  }

  // The last 30 seconds of the closing, when the vest has been silent for over a minute.
  const shut = (streams.state ?? []).find((s) => s.to === 'CLOSING'), lastLed = sounding[sounding.length - 1]?.t;
  const end = (streams.state ?? []).find((s) => s.to === 'COMPLETE')?.t ?? coherence[coherence.length - 1]?.t;
  const after = shut && lastLed !== undefined ? read((t) => t > end - 30 && t <= end && t >= shut.t && t - WINDOW >= lastLed)
    : { heart: null, gut: null, hr: null };

  // Also the minute after the last doubtful second: a reading looks back that far.
  const unsure = rows.filter((r) => r.trusted === false).map((r) => r.t);
  const doubtSec = coherence.filter((c) => c.heart == null && unsure.some((t) => c.t > t - 1 && c.t < t + WINDOW)).length;

  const ledSec = Math.round(runs.reduce((s, [a, b]) => s + b - a + 1, 0));
  return { mode, ledSec, ledBy: { flow: sec('flow'), hug: sec('hug') }, doubtSec, wave, followed, quietStart, whileLed, after };
}

/**
 * The lines of the end card about the vest. Measured numbers only, and it says so where there are none.
 * @param {object|null} vest - from vestReport()
 * @returns {string[]} nothing when neither Flow nor Hug was chosen
 */
export function vestSentences(vest) {
  if (!vest || !['flow', 'hug'].includes(vest.mode)) return [];
  const { mode, quietStart, whileLed, after } = vest, name = mode === 'flow' ? 'Flow' : 'Hug';
  if (!vest.ledSec) return [`${name} did not play in this session, so there is nothing to compare.`];
  const minutes = Math.round(vest.doubtSec / 60);
  const notRead = minutes ? [`For ${minutes === 1 ? 'a minute' : `${minutes} minutes`} HEART and GUT were not read, because the strap may have been counting the vest.`] : [];
  if (mode === 'hug') {
    const a = quietStart.hr, b = after.hr ?? whileLed.hr, n = Math.round;
    if (a === null || b === null) {
      return [a === null ? 'Your heart rate was not measured in the quiet start, so there is nothing to compare.'
        : `Your heart rate was ${n(a)} in your quiet start. Later it was not measured with the vest silent.`, ...notRead];
    }
    return [n(a) === n(b) ? `Your heart rate stayed at ${n(a)}.` : `Your heart rate went from ${n(a)} to ${n(b)}.`,
      ...(n(b) > n(a) ? [] : ['It usually falls when you sit still.']), ...notRead];
  }
  const say = (v) => (v === null ? 'not measured' : `${Math.round(v * 100)}%`);
  const { withSec, clearSec = 0, comparedSec } = vest.wave, chance = withSec < comparedSec / 5 && clearSec < 40; // docs/03, 5.2
  const wave = comparedSec < 120 ? 'There was too little to compare your heart\u2019s wave with the vest.'
    : withSec < 30 ? 'Your heart\u2019s wave did not show the vest\u2019s pace this time. That is fine.'
      : `Your heart\u2019s wave went with the vest for about ${Math.round(withSec / 60) || 1} of ${Math.round(comparedSec / 60)} minutes.${chance ? ' That can be chance.' : ''}`;
  if (quietStart.heart === null && whileLed.heart === null && after.heart === null) return ['HEART was not measured in this session.', ...notRead];
  return [
    whileLed.heart === null && vest.ledSec < 2 * WINDOW ? 'The vest led too briefly to measure HEART.' : `While the vest led: HEART ${say(whileLed.heart)}.`,
    `In your quiet start: ${say(quietStart.heart)}.`,
    `After the vest stopped: ${say(after.heart)}.`,
    ...(whileLed.heart === null ? [] : ['Slow breathing raises HEART and GUT by itself.']), wave,
    ...(vest.followed?.sec >= 45 && vest.followed.pace ? [`When your heart\u2019s wave was slower than the vest, the vest followed it, down to about ${+vest.followed.pace.toFixed(1)} breaths a minute.`] : []), ...notRead,
  ];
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
    vest: vestReport(sessionJson), // null: the vest was off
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
