// vest/vest-controller.js
// Connects the vest loop to the Lab: readings from the bus go into the loop once a second, its plan
// goes to the vest voice and out on the bus as Aetheria_Vest.
//
// With the vest Off it only listens, so that the quiet start is known when the vest is switched on in
// the middle of a session. It then plays nothing, changes nothing and publishes nothing.

import { VestLoop } from './vest-loop.js';
import { headPulse } from './head-pulse.js';

const PHASE = { STARTUP: 'baseline', BASELINE: 'baseline', CLOSING: 'closing', COMPLETE: 'done', ABORT: 'done' }; // all others: active
const PULSE_EVERY_SEC = 5;  // how often the light sensor's half minute is looked at
const STALE_SEC = 5;        // readings older than this are not now

/** Flow also goes round from side to side only for someone who chose that in the Vest check (Feel A, Feel B). */
export const swayChosen = () => { try { const c = JSON.parse(localStorage.getItem('aetheria_vest_check')); return !!c.pick && c.pick === c.sway; } catch { return false; } };

export class VestController {
  /** delivery: the DeliveryCoordinator. Its `vest` is the voice, null until the sound has been started. */
  constructor({ bus, delivery }) {
    this.bus = bus;
    this.delivery = delivery;
    this.loop = new VestLoop();
    this._phase = 'idle';
    this._short = false;       // the usual length of this session is 15 minutes
    this._features = null;
    this._beats = { rr: [], t: [] };
    this._light = null; this._pulse = null; this._pulseAt = -Infinity;
    this._thumpAt = -Infinity; // the last thump told to the loop
    this._sway = false;
    this._off = [
      bus.subscribe('Aetheria_Features', (p) => { if (p.type === 'all_features') this._features = p; }),
      bus.subscribe('Aetheria_RR', (p) => { if (p.rr_ms > 0) { this._beats.rr.push(p.rr_ms); this._beats.t.push(p.beat_t ?? p.timestamp); } }),
      bus.subscribe('Aetheria_PPG', (p) => { this._light = p; }),
      bus.subscribe('Aetheria_State', (p) => this._onState(p)),
    ];
    this._timer = setInterval(() => this._tick(), 1000);
  }

  get mode() { return this.loop.mode; }

  /** 'off', 'tone', 'flow' or 'hug'. Heard at once. */
  setMode(mode) {
    if (mode === this.mode) return;
    this._sway = swayChosen();
    this.loop.setMode(mode, performance.now() / 1000);
    this.delivery.setVestOn(mode !== 'off');
    this._tick();
  }

  easeOff() {
    this.loop.easeOff(performance.now() / 1000);
    this._tick();
  }

  stop() {
    clearInterval(this._timer);
    for (const off of this._off) off();
    this._off = [];
    this.delivery.vest?.stop();
  }

  _onState(p) {
    if (p.type === 'length') this._short = p.range === 'HEAD'; // the one range with 15 minutes as its usual length
    const state = p.type === 'state_transition' ? p.to : p.type === 'session_info' ? p.state : null;
    if (!state) return;
    const phase = PHASE[state] ?? 'active';
    if (phase === this._phase) return;
    if (phase === 'baseline') this._short = false;
    this._phase = phase;
    this._tick(); // the closing and the end do not wait for the next second
  }

  _tick() {
    const t = performance.now() / 1000, voice = this.mode === 'off' ? null : this.delivery.vest;
    voice?.pump();
    const now = voice?.now, thumps = voice ? voice.thumps(this._thumpAt) : [];
    if (thumps.length) this._thumpAt = thumps[thumps.length - 1];
    const f = this._features && t - this._features.timestamp < STALE_SEC ? this._features : null;

    const plan = this.loop.step({
      t, phase: this._phase, shortSession: this._short,
      playing: this.delivery.playing, // a tone tried by hand, without a session
      heartbeat: this.delivery.heartbeatPlaying, // at the end, or by hand
      held: voice?.held ?? false,
      strap: f?.sensors.strap ?? 'off', headband: f?.sensors.headband ?? 'off',
      beats: this._beats, breathRate: f?.respiration?.breathRate ?? null, hr: f?.heart?.meanHR ?? null,
      thetaAbove: f?.head?.thetaAbove ?? null, headPulse: voice ? this._readPulse(t) : null, thumps,
      vestPhase: now?.mode === 'flow' ? now.phase : null, // where Flow stands in its breath
    });
    this._beats = { rr: [], t: [] };
    if (this.mode === 'off') return;

    if (voice) {
      voice.sway = this._sway;
      if (plan.pace !== null) voice.setPace(Math.round(plan.pace * 100) / 100);
      voice.setLevel(plan.level);
      if (now.mode !== plan.voice) voice.setMode(plan.voice);
    }
    this.bus.publish('Aetheria_Vest', { ...plan, phase01: now?.phase ?? 0, thumps });
  }

  _readPulse(t) {
    if (!this._light || t - this._light.timestamp > STALE_SEC) this._pulse = null;
    else if (t - this._pulseAt >= PULSE_EVERY_SEC) { this._pulseAt = t; this._pulse = headPulse(this._light.batch, this._light.rate); }
    return this._pulse;
  }
}
