// sensors/muse-athena.js
// Event bus wrapper around the AthenaDevice (athena-core.js) library.
// AthenaDevice handles all BLE protocol, decoding, and DSP.
// This module bridges its callbacks into the Aetheria event bus.
//
// AthenaDevice is loaded as a global (window.AthenaDevice) via <script> tag
// because athena-core.js uses IIFE export pattern, not ES modules.

const EEG_LABELS = ['TP9', 'AF7', 'AF8', 'TP10'];
const OPTICS_RATE = 64;

export class MuseAthena {
  constructor(bus) {
    this.bus = bus;
    this._status = 'disconnected';
    this._device = null; // AthenaDevice instance
    this._battery = null;
    this._eegSampleCount = 0;
  }

  get status() { return this._status; }
  get isConnected() { return this._status === 'streaming'; }
  get battery() { return this._battery; }

  async connect() {
    if (this._status === 'streaming' || this._status === 'connecting') return;

    if (typeof AthenaDevice === 'undefined') {
      throw new Error('AthenaDevice not loaded. Include athena-core.js before this module.');
    }

    this._setStatus('connecting');

    this._device = new AthenaDevice({
      preset: 'p1041', // Full: EEG8 + Optics16 (recommended for Athena)

      onEEG: (data) => this._onEEG(data),
      onPPG: (data) => this._onPPG(data),
      onFNIRS: (data) => this._onFNIRS(data),
      onAccGyro: (data) => this._onAccGyro(data),
      onBandPowers: (bp) => this._onBandPowers(bp),
      onBattery: (pct) => {
        this._battery = pct;
        this.bus.publish('Aetheria_State', {
          type: 'battery',
          sensor: 'Muse S Athena',
          percent: pct
        });
      },
      onStatus: (s) => {
        if (s === 'streaming') this._setStatus('streaming');
        else if (s === 'disconnected') this._setStatus('disconnected');
      },
      onLog: (type, msg) => {
        console.log(`[Muse ${type}] ${msg}`);
      }
    });

    try {
      await this._device.connect();
      await this._device.startStream();
      this._setStatus('streaming');
    } catch (err) {
      this._setStatus('error');
      throw err;
    }
  }

  async disconnect() {
    if (this._device) {
      await this._device.disconnect();
    }
    this._setStatus('disconnected');
    this._device = null;
  }

  _setStatus(status) {
    const prev = this._status;
    this._status = status;
    this.bus.publish('Aetheria_State', {
      type: 'sensor_status',
      sensor: 'Muse S Athena',
      status,
      previousStatus: prev
    });
  }

  // --- AthenaDevice callback handlers → event bus ---

  _onEEG(data) {
    // Batch publish: one event per notification with all samples,
    // instead of one event per sample per channel (was 1024 events/s).
    const nSamples = data.samples.length;
    const nCh = Math.min(data.samples[0]?.length || 0, 4);
    if (nCh === 0 || nSamples === 0) return;

    // Build batch arrays per channel
    const batch = {};
    for (let c = 0; c < nCh; c++) {
      const channelName = EEG_LABELS[c];
      const values = new Float32Array(nSamples);
      for (let s = 0; s < nSamples; s++) {
        values[s] = data.samples[s][c];
      }
      batch[channelName] = values;
    }

    this.bus.publish('Aetheria_EEG', {
      batch,
      sampleCount: nSamples,
      startIndex: this._eegSampleCount,
      source: 'muse_athena'
    });

    this._eegSampleCount += nSamples;
  }

  _onPPG(data) {
    if (!data || !data.bvp) return;

    // One event with the last half minute of pulse wave, newest sample last. Every event covers the
    // same stretch again, so a graph must replace its line with this, not add to it.
    this.bus.publish('Aetheria_PPG', {
      batch: data.bvp,
      rate: OPTICS_RATE,
      sqi: data.sqi,
      heartRate: data.heartRate,
      source: 'muse_athena'
    });
  }

  _onFNIRS(data) {
    // data = { LO: {hbo:[], hbr:[], hbdiff:[], sqi, lastHbO, lastHbR, lastHbDiff}, ... }
    if (!data) return;

    const positions = Object.keys(data);
    if (positions.length === 0) return;

    // Average the hbo/hbr waveforms across positions. Like the pulse wave above, each event is the
    // last half minute over again (0.01-0.1 Hz), newest sample last.
    const len = data[positions[0]].hbo.length;
    if (len === 0) return;
    const average = (key) => Array.from({ length: len }, (_, i) =>
      positions.reduce((sum, pos) => sum + data[pos][key][i], 0) / positions.length);
    const hbO = average('hbo'), hbR = average('hbr');

    this.bus.publish('Aetheria_fNIRS', {
      hbO: hbO[len - 1],
      hbR: hbR[len - 1],
      hbDiff: hbO[len - 1] - hbR[len - 1],
      series: { hbO, hbR },
      rate: OPTICS_RATE,
      sqi: data[positions[0]].sqi,
      source: 'muse_athena'
    });
  }

  _onAccGyro(data) {
    if (!data) return;

    for (const row of data.samples) {
      this.bus.publish('Aetheria_IMU', {
        type: 'accgyro',
        x: row[0], y: row[1], z: row[2],
        gx: row[3], gy: row[4], gz: row[5],
        source: 'muse_athena'
      });
    }
  }

  _onBandPowers(bp) {
    this.bus.publish('Aetheria_Features', {
      type: 'band_powers',
      delta: bp.delta,
      theta: bp.theta,
      alpha: bp.alpha,
      beta: bp.beta,
      gamma: bp.gamma,
      source: 'muse_athena'
    });
  }
}
