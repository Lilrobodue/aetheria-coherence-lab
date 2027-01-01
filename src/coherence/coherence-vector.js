// coherence/coherence-vector.js
// CoherenceEngine: orchestrates regime scoring, cross-regime togetherness,
// and TCS computation. Publishes the full CoherenceVector to the bus
// at 1 Hz (Doc 2 §6.2).

import { RegimeScorer } from './regime-scoring.js';
import { computeTriunePLV, detectHarmonicLock } from './cross-regime.js';
import { RegimeLines } from './lines.js';
import { VersusStart } from './versus-start.js';
import { computeTCS } from './tcs.js';
import { BEAT_WINDOW_SEC } from '../features/beat-spectrum.js';

// Added 2026-04-24 after 12-session harm audit: `detectHarmonicLock` returns a
// high score whenever cross-regime dominant frequencies hit 3-6-9 ratios, even
// when the regime scores themselves are tiny. Example false positive from the
// April 24 session at t=360.7s: GUT=0.219, HEART=0.222, HEAD=0.631 → harm=1.0
// despite two regimes being near silence. Solution: before accepting a harm
// value, scale it by how far the weakest regime is below this floor. A regime
// at or above the floor contributes no penalty; below the floor the penalty
// grows linearly to 0. A regime at zero nullifies harm entirely.
export const HARM_REGIME_FLOOR = 0.4;

// What the numbers mean. 1: scale changed at the end of the baseline, chance not removed
// (app versions up to cache v33). 2: one fixed scale, 0 = chance. Never average the two.
export const SCORE_VERSION = 2;

const HARM_SMOOTH = 1 / 30; // one ratio test is luck; half a minute of them is not

export class CoherenceEngine {
  constructor(bus, config) {
    this.bus = bus;
    this.config = config || {};
    this._scorer = new RegimeScorer();
    this._lines = new RegimeLines();
    this._versus = new VersusStart();
    this._harm = 0;
    this._interval = null;
    this._unsubscribers = [];

    // Latest features from feature engine
    this._latestFeatures = null;

    // Until when the strap's beats may hold thumps of the vest. HEART and GUT are not read until then.
    this._doubtUntil = -Infinity;

    // Latest coherence vector
    this.latest = null;
  }

  get scorer() { return this._scorer; }

  start() {
    // Subscribe to features from the feature engine
    this._unsubscribers.push(
      this.bus.subscribe('Aetheria_Features', (p) => {
        if (p.type === 'all_features') {
          this._latestFeatures = p;
          this._lines.add(p, p.timestamp);
        }
      }),
      // A reading looks back over the last minute, so it is clean again a minute after the last doubtful beat.
      this.bus.subscribe('Aetheria_Vest', (p) => {
        if (p.heartTrusted === false) this._doubtUntil = p.timestamp + BEAT_WINDOW_SEC;
      })
    );

    // Compute coherence at 1 Hz
    this._interval = setInterval(() => this._compute(), 1000);
    console.log('CoherenceEngine: started at 1 Hz');
  }

  stop() {
    if (this._interval) clearInterval(this._interval);
    this._interval = null;
    for (const unsub of this._unsubscribers) unsub();
    this._unsubscribers = [];
  }

  /** Remember this person's start. It does not change any score. */
  calibrate(featureHistory, tcsHistory = []) {
    this._scorer.calibrate(featureHistory);
    this._versus.setStart(tcsHistory);
    console.log('CoherenceEngine: start remembered');
  }

  /** Forget the previous session's start and lines. */
  reset() {
    this._scorer.reset();
    this._lines.reset();
    this._versus.reset();
    this._harm = 0;
    this._latestFeatures = null;
    this.latest = null;
    console.log('CoherenceEngine: reset for new session');
  }

  _compute() {
    let f = this._latestFeatures;
    if (!f) return;
    const doubt = performance.now() / 1000 < this._doubtUntil;
    if (doubt) f = { ...f, heart: null, gut: null };

    // --- Per-regime scores (null when that part is not measured) ---
    const heart = this._scorer.scoreHeart(f.heart);
    const gut   = this._scorer.scoreGut(f.gut);
    const head  = this._scorer.scoreHead(f.head);

    // --- Do the parts move together? A part that is not measured now has no line. ---
    const lines = this._lines.get();
    if (!f.heart) lines.heart = null;
    if (!f.gut) lines.gut = null;
    if (!f.head) lines.head = null;
    const { triunePLV, plvGH, plvHD, plvGD } = computeTriunePLV(lines);

    let harmonicLock = detectHarmonicLock(lines);
    if (harmonicLock === null) {
      this._harm = 0;
    } else {
      this._harm += (harmonicLock - this._harm) * HARM_SMOOTH;
      harmonicLock = Math.max(0, this._harm);
      // Regime-magnitude floor (see HARM_REGIME_FLOOR docstring). Parts that are not
      // measured aren't considered (they can't vote on harm they're not in).
      const online = [gut, heart, head].filter(Boolean).map((r) => r.sigmoid);
      if (online.length) harmonicLock *= Math.max(0, Math.min(1, Math.min(...online) / HARM_REGIME_FLOOR));
    }

    // --- TCS over the parts that are measured ---
    let { tcs, confidence } = computeTCS({
      gut:   gut?.sigmoid   ?? null,
      heart: heart?.sigmoid ?? null,
      head:  head?.sigmoid  ?? null,
      triunePLV,
      harmonicLock,
    }, this.config.tcs_weights);
    // With two or more parts, how they move together is 40% of the total. Until there is enough
    // to judge that, there is no total: one that skipped it would drop the moment it arrived.
    if ([gut, heart, head].filter(Boolean).length > 1 && triunePLV === null) { tcs = null; confidence = 0; }

    // --- Deficit and lead detection (Doc 2 §6.2) ---
    // Only consider regimes that are actually online.
    const scores = [
      gut   && { name: 'GUT',   value: gut.sigmoid },
      heart && { name: 'HEART', value: heart.sigmoid },
      head  && { name: 'HEAD',  value: head.sigmoid },
    ].filter(Boolean);
    scores.sort((a, b) => a.value - b.value);

    const lead    = scores.length > 0 ? scores[scores.length - 1].name : 'NONE';
    const deficit = (scores.length >= 2 && scores[1].value - scores[0].value > 0.15)
      ? scores[0].name
      : 'NONE';

    // --- Build coherence vector ---
    const vector = {
      tcs,
      confidence,
      parts: scores.length, // how many of GUT, HEART, HEAD the total is made of
      gut:      gut?.sigmoid   ?? null,
      heart:    heart?.sigmoid ?? null,
      head:     head?.sigmoid  ?? null,
      gutRaw:   gut?.raw       ?? null,
      heartRaw: heart?.raw     ?? null,
      headRaw:  head?.raw      ?? null,
      triunePLV,
      plvGH, plvHD, plvGD,
      harmonicLock,
      deficit,
      lead,
      settled: [f.heart, f.gut, f.head].every((x) => !x || x.settled !== false),
      versusStart: this._versus.update({ gut, heart, head, tcs, parts: scores.length }),
      scoreVersion: SCORE_VERSION,
      calibrated: this._scorer.calibrated,
      ...(doubt && { heartTrusted: false }), // HEART and GUT are missing because of the vest, not because of the strap
    };

    this.latest = vector;

    // Publish to bus
    this.bus.publish('Aetheria_Coherence', vector);
  }
}
