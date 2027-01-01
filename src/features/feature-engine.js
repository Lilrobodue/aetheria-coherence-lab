// features/feature-engine.js
// Orchestrates all feature extraction at 1 Hz.
// Subscribes to raw sensor streams via the event bus, maintains rolling
// buffers, computes features from Doc 2, and publishes to Aetheria_Features.
//
// A part that is not measured right now is null. It is published every second either way, so a
// strap or headband that goes quiet clears its numbers instead of leaving the last ones up.

import { readBeats, BEAT_WINDOW_SEC } from './beat-spectrum.js';
import { BeatClock } from './rr-clean.js';
import { computeHeartFeatures } from './heart-features.js';
import { computeGutFeatures } from './gut-features.js';
import { EegContact, EEG_CHANNELS } from './eeg-contact.js';
import { computeHeadFeatures } from './head-features.js';
import { breathingFromBeats } from './respiration.js';

const UPDATE_HZ = 1;       // feature update rate
const KEEP_SEC = BEAT_WINDOW_SEC + 6;
const QUIET_BEAT_SEC = 7;  // no heartbeat for this long: the strap has gone quiet
const QUIET_EEG_SEC = 5;   // no brain signal for this long: the headband has gone quiet

export class FeatureEngine {
  /** @param {EventBus} bus */
  constructor(bus) {
    this.bus = bus;
    this._interval = null;
    this._unsubscribers = [];
    this._clearBuffers();
    this._fnirsLatest = null;
    this._iaf = null;
    this.latestFeatures = null;
  }

  _clearBuffers() {
    this._rr = { values: [], timestamps: [] };
    this._beatClock = new BeatClock();
    this._lastBeatAt = -Infinity;
    this._contact = new EegContact();
    this._lastEegAt = -Infinity;
  }

  start() {
    this._unsubscribers.push(
      this.bus.subscribe('Aetheria_RR', (p) => {
        if (!(p.rr_ms > 0)) return;
        const t = p.beat_t ?? this._beatClock.add([p.rr_ms], p.timestamp)[0];
        this._rr.values.push(p.rr_ms);
        this._rr.timestamps.push(t);
        this._lastBeatAt = p.timestamp;
        while (this._rr.timestamps[0] < t - KEEP_SEC) { this._rr.values.shift(); this._rr.timestamps.shift(); }
      }),

      this.bus.subscribe('Aetheria_EEG', (p) => {
        this._lastEegAt = p.timestamp;
        if (p.batch) {
          for (const ch of EEG_CHANNELS) if (p.batch[ch]) this._contact.push(ch, p.batch[ch]);
        } else if (p.channel) {
          this._contact.push(p.channel, [p.value]); // single-sample format
        }
      }),

      this.bus.subscribe('Aetheria_fNIRS', (p) => {
        const last = (v) => Array.isArray(v) || ArrayBuffer.isView(v) ? v[v.length - 1] : v;
        this._fnirsLatest = { hbO: last(p.hbO), hbR: last(p.hbR), at: p.timestamp };
      })
    );

    // Run feature extraction at 1 Hz
    this._interval = setInterval(() => this._compute(), 1000 / UPDATE_HZ);
    console.log('FeatureEngine: started at 1 Hz');
  }

  stop() {
    if (this._interval) clearInterval(this._interval);
    this._interval = null;
    for (const unsub of this._unsubscribers) unsub();
    this._unsubscribers = [];
  }

  /**
   * Start a new session. The last minute of heartbeat and brain signal is kept: it is a
   * measurement of now, and throwing it away would leave the first half minute blank.
   */
  reset() {
    this._iaf = null;
    this.latestFeatures = null;
    console.log('FeatureEngine: reset for new session');
  }

  _compute() {
    const now = performance.now() / 1000;

    if (now - this._lastEegAt > QUIET_EEG_SEC && this._lastEegAt > -Infinity) {
      this._contact.reset();
      this._lastEegAt = -Infinity;
    }
    if (this._fnirsLatest && now - this._fnirsLatest.at > QUIET_EEG_SEC) this._fnirsLatest = null;

    const strapOn = now - this._lastBeatAt <= QUIET_BEAT_SEC;
    const beats = strapOn ? readBeats(this._rr.values, this._rr.timestamps) : null;
    const heart = computeHeartFeatures(beats);
    const gut = computeGutFeatures(beats, heart);
    const head = computeHeadFeatures(this._contact, this._fnirsLatest, this._iaf);
    if (head && head.iaf && !this._iaf) this._iaf = head.iaf;

    const features = { heart, gut, head, respiration: breathingFromBeats(beats) };
    this.latestFeatures = features;
    this.bus.publish('Aetheria_Features', {
      ...features,
      sensors: {
        strap: !strapOn ? 'off' : beats ? 'good' : this._rr.values.length < 12 ? 'waiting' : 'unclear',
        headband: this._lastEegAt === -Infinity ? 'off' : this._contact.onHead ? 'good' : this._contact.noisy ? 'noisy' : 'not touching',
        eeg: this._contact.summary(),
      },
      type: 'all_features',
    });
  }
}
