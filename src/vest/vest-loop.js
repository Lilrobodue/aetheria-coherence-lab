// vest/vest-loop.js
// What the vest should do next, asked once a second. Readings go in, a plan comes out. No sound, no
// clock and no sensors in here, so a whole session can be tried in a moment (tests/vest-loop.test.mjs).
//
// Flow leads the breath: it starts at the pace of the heart's wave, makes every breath a little longer down
// to 6 a minute and stays there. Where the heart's wave does not show its pace it stops slowing down, tries once
// more, and then goes on only with that wave. By itself it never leads under 6. But when the person's own wave is clear
// and slower than the vest, the vest follows it, down to 3, and comes back up when it does, or when it is clear no more.
// What it says of that wave is always what is measured now (in-step.js).
// Hug is the vest's own slow beat, well under the heart rate and 65 at most. That rate is
// read only while the vest is silent, because the strap may count thumps as heartbeats. The beat
// follows down, never up. Both are silent in the quiet start and in the closing. Nothing in here makes
// the vest stronger than the person had it: every level is 1 or less.

import { EchoCheck } from './echo-check.js';
import { InStep, readOwn } from './in-step.js';
import { mendBeats, cleanBeats } from '../features/rr-clean.js';

export const VEST_LOOP = {
  // Flow, in breaths a minute
  start: [8, 14],            // the own pace, kept between these
  startUnknown: 10,
  ownReadings: 10,           // seconds of breathing readings in the quiet start that make an own pace
  settleSec: 30,             // the start pace is held this long
  goal: 6,
  longer: 0.02, longerShort: 0.03, // every breath this much longer; the second one in a short session
  noSec: 90, tryAgainSec: 120, // its pace has not shown in the heart's wave for this long: it holds, and tries again after this long
  // Flow follows a clear wave of the person's own that is slower, also under its goal
  slower: 0.86,              // at this share of the vest's pace or less it is slower
  lowest: 3,
  middleOf: 10, sure: 4,     // of the last so many seconds the wave was slower in this many: it begins. Then the middle of them counts, one reading jumps about
  same: 0.92,                // while it follows, a wave this near is the same one. Once they go together it takes `slower` to go lower still
  stretch: 1.3, shrink: 1.4, // one breath is at most this much longer than the last on the way down, or shorter on the way back up
  knownSec: 15, knownFor: 180, // the wave went strongly with the vest for this long: for this long after, a short look is enough
  keepShare: 0.6,            // and it need not be as clear as at first
  goneSec: 15,               // no clear wave any more for this long: back up it goes
  slowSaySec: 20,            // what is said of it stays this long
  easeUp: 2, easeMost: 16,
  // Hug, in beats a minute
  share: 0.785, most: 65, least: 40, // not 0.8: with 5 heartbeats to 4 thumps an even heart looks like counted thumps
  leastShare: 0.7,           // never under this much of the first quiet rate
  tooFast: 100,              // over this it waits
  tooNear: 0.86,             // closer to the heart than this: go quiet and listen,
  againBelow: 0.83,          // and begin again at this or lower
  nearSec: 20, nearFor: 3,   // seen over this long a stretch, for this many seconds
  perMinute: 3,              // comes down by at most this much a minute
  playSec: 300, quietSec: 60, // beats for five minutes, then listens for one
  playDoubt: 0.6,            // for this share of it once the strap has seemed to hear the vest
  playFixed: 90,             // and no longer than this after the second alarm: then only a silence tells how the heart is
  skipSec: 4,                // the first seconds of a silence do not count
  oldSec: 120,               // a quiet rate older than this is read again before Hug starts
  // Softer
  lostSec: 60,               // the strap is not clear for this long: Flow is softer, Hug is silent
  lostHugSec: 30,            // no beat at all for this long: Hug is silent
  lostSaySec: 5,             // Flow and Hug say so from here: a strap that hears the vest comes and goes every few seconds
  lostKeepSec: 10,           // and in a silence until it has read this long without a break
  soft: 0.7,
  driftDb: 2.5, driftSec: 60, driftBaseSec: 180,
  ease: 0.6, easeLeast: 0.2, // Ease off: to this share each time it is pressed
  // The strap's pulse and the headband's
  pulseApart: 8, pulseApartSec: 30,
  overPulse: 1.05, overPulseSec: 10, // Hug beats faster than the headband's pulse for this long: go quiet and listen
};

const LED = ['baseline', 'active', 'closing'];
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const median = (a) => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const plan = (state, voice, pace, reason, line) => ({ state, voice, pace, reason, line });
/** 3.72 -> "about 3.7 breaths a minute, 16 seconds each" */
const about = (pace) => `about ${+pace.toFixed(1)} breaths a minute, ${Math.round(60 / pace)} seconds each`;

const WITH = 'Your heart\u2019s wave goes with the vest. ';
const NOT_SEEN = 'Your heart\u2019s wave does not show the vest\u2019s pace just now. That is fine. ';
const SLOWER = 'Your heart\u2019s wave is slower than the vest now. That is fine. ';
const CANNOT_TELL = 'Your heart\u2019s wave is not clear enough to compare with the vest. That is fine. ';

/**
 * The share of these gaps that lie within a quarter of the middle one. Resting hearts: 0.93 and more in 99 minutes of
 * 100, however deep the breath. A strap that counts a second wave of most beats (the T wave) gives short and long
 * gaps in turn, and their middle is nobody's heart rate.
 */
export const evenShare = (rr) => { const mid = median(rr); return rr.filter((x) => Math.abs(x - mid) <= mid / 4).length / rr.length; };
export const EVEN = 0.75; // from here it is a heart rate

export class VestLoop {
  constructor(config = {}) {
    this.cfg = { ...VEST_LOOP, ...config };
    this._mode = 'off';
    this._phase = 'idle';
    this._t = null;
    this._voice = 'off';
    this._rr = []; this._beatT = [];   // the last two minutes of heartbeats
    this._soundAt = -Infinity;         // when the vest last made a sound
    this._newSession();
  }

  get mode() { return this._mode; }

  _newSession() {
    this._activeAt = null;
    this._own = []; this._ownPace = null; // breathing readings of the quiet start
    this._flow = null; this._hug = null;
    this._first = null; this._quiet = null; this._quietAt = -Infinity; // heart rate with the vest silent
    this._beat = null; this._beatAt = null; this._beatFor = null; // Hug's beat, when it last beat, and the heart rate it was set for. Kept for the session: it never goes up
    this._echo = new EchoCheck(); this._alarms = 0; this._cleared = true; this._doubtUntil = -Infinity; // cleared: no doubt since the last alarm
    this._lostAt = null; this._apartAt = null; this._light = null; this._unclear = null; this._fasterFor = 0; this._shaken = false; // shaken: the headband hears the vest
    this._theta = []; this._driftFor = 0; this._drifting = false;
    this._presses = 0; this._ease = 1; this._auto = 1;
  }

  /** 'off', 'tone', 'flow' or 'hug'. Each starts afresh, only Hug's beat is kept, and how soft the person made it. */
  setMode(mode, t) {
    if (mode === this._mode) return;
    this._mode = mode;
    this._flow = this._hug = null;
    this._presses = 0;
  }

  /** Flow: an easier pace for good, and it follows no more, then no pace at all. Hug and Tone: softer, each time. */
  easeOff(t) {
    if (this._mode === 'off' || (this._phase !== 'active' && this._voice === 'off')) return;
    this._presses++;
    const f = this._mode === 'flow' && this._presses === 1 && this._flow;
    if (f) { f.easeTo = Math.min(this.cfg.easeMost, Math.max(f.pace + this.cfg.easeUp, f.home ?? 0)); Object.assign(f, { pace: Math.min(f.easeTo, f.pace * this.cfg.shrink), stepAt: t, home: null }); } // from a very slow pace it takes more than one breath
    else this._ease = Math.max(this.cfg.easeLeast, this._ease * this.cfg.ease);
  }

  /** @returns the plan, see plan() and the end of this function */
  step(input) {
    const { t, phase = 'idle' } = input, c = this.cfg;
    const dt = this._t === null ? 1 : clamp(t - this._t, 0, 5);
    this._t = t;
    if (LED.includes(phase) && !LED.includes(this._phase)) this._newSession();
    this._phase = phase;
    if (!LED.includes(phase)) this._flow = this._hug = null;
    this._hear(input, dt);
    if (phase === 'active' && this._activeAt === null) this._endQuietStart(t);

    const p = this._mode === 'off' ? plan('off', 'off', null, 'off', '')
      : input.held && (phase === 'active' || input.playing) ? this._heldStep(t, dt)
        : phase === 'active' ? this[`_${this._mode}Step`](input, dt)
          : phase === 'idle' || phase === 'done' ? (input.playing ? this._toneStep()
            : input.heartbeat ? plan('silent', 'off', null, 'closing heartbeat', 'Three beats, each slower and softer.')
              : plan('silent', 'off', null, 'no session', 'It starts when a session or a tone plays. The quiet start stays quiet.'))
            : phase === 'baseline' ? plan('silent', 'off', null, 'quiet start', 'The quiet start. The vest is silent while the Lab listens to you.')
              : plan('silent', 'off', null, 'closing', 'The session is closing, so the vest is quiet. Stay as you are.');

    // It sounds until the fade is over, so the second in which it stops still counts as sound.
    if (p.voice !== 'off' || this._voice !== 'off') this._soundAt = t;
    this._voice = p.voice;

    const softer = (this._mode === 'flow' && this._lostFor(t) >= c.lostSec) || this._drifting ? c.soft : 1;
    this._auto = this._auto > softer ? Math.max(softer, this._auto - 0.02 * dt) : Math.min(softer, this._auto + 0.005 * dt);
    if (this._drifting && ['leading', 'holding', 'following'].includes(p.state)) p.line = 'You may be drifting off. The vest is softer.';
    else if (this._ease < 1 && this._mode !== 'off' && (p.voice !== 'off' || phase === 'active')) {
      const least = this._ease <= c.easeLeast, share = `${Math.round(100 * this._ease)}%`; // short: these words come on top of the longest lines
      p.line += p.voice === 'off' ? (least ? ' It will be as soft as it goes.' : ` It will be softer: ${share}.`)
        : LED.includes(phase) ? (least ? ' As soft as it goes, for this session.' : ` Eased off to ${share} this session.`)
          : `${least ? ' As soft as it goes' : ` Eased off to ${share}`}. A session starts at full strength.`;
    }
    if (p.voice === 'flow') p.line = this._waveWords() + p.line;

    return {
      mode: this._mode, ...p,
      level: clamp(this._ease * this._auto, 0, 1),
      softest: this._ease <= c.easeLeast && (!this._flow || this._presses > 1), // Ease off can do no more
      seen: {
        ownPace: this._ownPace, withVest: p.voice === 'flow' ? this._flow.with : null, withVestClear: p.voice === 'flow' && !!this._flow.with && this._flow.step.clear,
        quietRate: this._quiet, firstQuietRate: this._first,
        strapHearsVest: this._alarms > 1, drifting: this._drifting, headPulse: input.headPulse ?? null,
        ...(p.voice === 'flow' && { ownWave: this._flow.own, apart: p.state === 'following' && !this._flow.back && !this._flow.with && this._flow.apart }),
      },
      // The readings look back a minute, so whoever reads this keeps the doubt for a minute longer.
      // After an alarm the strap is trusted again only when a check of a minute of beats has found nothing.
      heartTrusted: !(t < this._doubtUntil || (!this._cleared && p.voice === 'hug')),
    };
  }

  // --- What is heard, in every mode, so that a change of mode finds it ready ---

  _hear({ t, phase, strap, headband, beats, breathRate, hr, thetaAbove, headPulse, thumps }, dt) {
    const c = this.cfg;
    if (beats) { this._rr.push(...beats.rr); this._beatT.push(...beats.t); }
    while (this._beatT[0] < t - 2 * c.quietSec) { this._beatT.shift(); this._rr.shift(); }
    if (thumps?.length) this._soundAt = Math.max(this._soundAt, thumps[thumps.length - 1] - c.skipSec + 1.5); // the last of a fade
    this._lostAt = strap === 'good' ? null : this._lostAt ?? t;
    if (phase === 'baseline' && strap === 'good' && breathRate > 0) this._own.push(breathRate);

    // The headband: drifting off, against the first three minutes with the vest on
    const theta = this._voice !== 'off' && headband === 'good' && Number.isFinite(thetaAbove) ? thetaAbove : null;
    if (theta !== null && this._theta.length < c.driftBaseSec) this._theta.push(theta);
    const over = theta !== null && this._theta.length >= c.driftBaseSec && theta >= median(this._theta) + c.driftDb;
    this._driftFor = clamp(this._driftFor + (over ? dt : -dt), 0, c.driftSec);
    this._drifting = this._driftFor >= c.driftSec || (this._drifting && this._driftFor > c.driftSec / 2);

    // Strap and headband hear different hearts
    const apart = !this._shaken && this._voice === 'hug' && strap === 'good' && hr > 0 && headPulse?.clear && Math.abs(hr - headPulse.bpm) >= c.pulseApart;
    this._apartAt = apart ? this._apartAt ?? t : null;
    this._light = headPulse?.clear ? headPulse.bpm : null;
  }

  /** The sound stands still (a phone call), so the vest does too. Flow goes on from here. For Hug this is a silence to listen in. */
  _heldStep(t, dt) {
    const f = this._flow, h = this._hug;
    if (f) { f.since += dt; f.step.reset(); if (f.holdAt !== null) f.holdAt += dt; f.pace = f.home ?? f.easeTo ?? f.pace; f.home = null; f.knownUntil = -Infinity; }
    if (h?.since) Object.assign(h, { since: null, from: t, why: 'time' });
    return plan('waiting', 'off', null, 'sound paused', `The sound is paused, and the vest with it. ${h && !h.none ? 'It beats again when the sound is back and it has listened to your heart.' : 'It goes on when the sound is back.'}`);
  }

  _lostFor(t) { return this._lostAt === null || this._activeAt === null ? 0 : t - Math.max(this._lostAt, this._activeAt); }

  _endQuietStart(t) {
    this._activeAt = t;
    if (this._own.length >= this.cfg.ownReadings) this._ownPace = median(this._own.slice(-60));
    this._first = this._quiet = this._readQuiet(t);
    if (this._quiet !== null) this._quietAt = t;
  }

  /**
   * The middle heart rate of the last minute of silence. null: not silent long enough, or not clear. Not clear is also
   * a middle that few beats are near, and a clear pulse from the headband that is well slower.
   */
  _readQuiet(t) {
    this._unclear = null;
    const from = Math.max(t - this.cfg.quietSec, this._soundAt + this.cfg.skipSec);
    if (this._lostAt !== null || t - from < this.cfg.quietSec - 10) return null;
    const at = this._beatT.findIndex((x, i) => x - this._rr[i] / 1000 >= from);
    if (at < 0) return null;
    const m = mendBeats(this._rr.slice(at), this._beatT.slice(at)), good = cleanBeats(m.rr, m.t).rr, time = (rr) => rr.reduce((a, b) => a + b, 0);
    if (time(m.rr) < 40000) return null;
    const rate = 60000 / median(m.rr);
    if (time(good) < 40000 || evenShare(m.rr) < EVEN) this._unclear = 'uneven';
    else if (this._light !== null && rate - this._light >= this.cfg.pulseApart) this._unclear = 'two pulses';
    return this._unclear ? null : 60000 / median(good);
  }

  // --- Tone ---

  _toneStep() {
    return plan(this._presses ? 'eased' : 'holding', 'tone', null, this._presses ? 'eased' : 'tone',
      this._mode === 'tone' ? 'It follows the tone, not your body.' : 'Only for now. It leads in a session, after the quiet start.');
  }

  // --- Flow ---

  _flowStep({ t, shortSession, vestPhase }, dt) {
    const c = this.cfg, own = this._ownPace;
    const f = this._flow ??= { since: t, from: own === null ? c.startUnknown : clamp(own, ...c.start), pace: null, breaths: 0, phase: null, step: new InStep(), with: null, without: 0, unclear: 0, no: 0, holdAt: null,
      own: null, strong: 0, knownUntil: -Infinity, slowAt: -Infinity, home: null, to: null, waves: [], seenAt: null, back: null, stepAt: -Infinity, easeTo: null, breath: null, slow: false, slowFrom: -Infinity, apart: false, noStrap: this._lostAt !== null }; // home: the pace to go back to, while it follows
    f.pace ??= f.from;
    if (this._presses > 1) { f.with = null; return plan('eased', 'tone', null, 'eased, no pace', 'No pace now. Breathe your own way. For a pace again, choose Off and then Flow.'); }

    if (vestPhase < f.phase) f.breath = f.pace; // the breath that is playing now
    const turned = vestPhase < f.phase && t - f.stepAt >= 2; f.phase = vestPhase ?? null; // a new breath has begun. A pace from just before may have come too late for it
    if (Number.isFinite(vestPhase)) f.step.add(t, vestPhase, f.pace);
    const says = f.step.says(t, this._rr, this._beatT), lost = this._lostFor(t) >= c.lostSaySec;
    f.strong = f.step.clear ? f.strong + dt : 0;
    if (f.strong >= c.knownSec) f.knownUntil = t + c.knownFor;
    f.own = lost ? null : readOwn(t, this._rr, this._beatT, t < f.knownUntil || (f.home !== null && !f.back));
    const stays = f.own && f.home !== null && !f.back && f.own.share >= c.keepShare && f.own.pace >= c.slower * f.to && f.own.pace <= f.to / c.slower;
    const wave = f.own?.clear || stays ? f.own.pace : null;
    f.waves = f.waves.filter((w) => w.t > t - c.middleOf); if (wave !== null) f.waves.push({ t, dt, pace: wave });
    const sure = (a) => wave !== null && a.reduce((s, w) => s + w.dt, 0) >= c.sure - 0.5, slow = f.waves.filter((w) => w.pace <= c.slower * f.pace);
    const begins = f.home === null && wave <= c.slower * f.pace && sure(slow), settled = t - f.since >= c.settleSec; if (begins && settled) f.waves = slow;
    const mid = sure(f.waves) ? median(f.waves.map((w) => w.pace)) : null;
    if (begins || (f.home !== null && mid !== null && mid <= c.slower * f.pace)) f.slowAt = t;
    else if (mid !== null && f.breath !== null && mid >= 0.95 * f.breath && t - f.slowFrom >= c.slowSaySec / 2) f.slowAt = -Infinity; // the vest is there. Not sooner, or the words would blink
    const was = f.slow; f.slow = !lost && t - f.slowAt < c.slowSaySec; if (f.slow && !was) f.slowFrom = t;
    f.with = lost ? null : f.home !== null ? (says && !f.slow) || null : f.slow ? false : says; // while it follows, it is the vest that comes along
    f.apart = !lost && (f.slow || says === false); // measured, and not in step: for the record while it follows, where `with` stays null
    if (f.with) f.without = f.unclear = 0;
    else if (f.with === false) { f.without += dt; f.unclear = 0; }
    else f.unclear = !lost && f.step.full(t) ? f.unclear + dt : 0;

    const hold = (reason, line) => plan('holding', 'flow', f.pace, reason, line);
    if (this._presses) {
      f.easeTo ??= Math.min(c.easeMost, f.pace + c.easeUp); // pressed while the sound was paused, before its first breath
      if (turned && f.pace < f.easeTo) f.pace = Math.min(f.easeTo, f.pace * c.shrink);
      return plan('eased', 'flow', f.pace, 'eased', 'An easier pace, and it stays there.');
    }
    if (settled && (f.home !== null || begins)) { const p = this._follow(f, t, wave, mid, turned, lost); if (p) return p; }
    if (lost) return hold('strap not reading', `The strap is not reading, so it stays at this pace${this._lostFor(t) >= c.lostSec ? ', softer' : ''}.`);

    if (f.holdAt === null && Math.max(f.without, f.unclear) >= c.noSec) { f.no++; f.holdAt = t; }
    if (f.holdAt !== null) {
      // It goes on when the wave comes along after all, or to try once more. After a second no it goes on only with the wave.
      if (!f.with && (f.no > 1 || t - f.holdAt < c.tryAgainSec)) return hold(f.with === false ? 'not with the vest' : 'cannot tell', 'It stays at this pace.');
      f.holdAt = null; f.without = f.unclear = 0;
    }
    if (t - f.since < c.settleSec) {
      return hold('start', own === null && f.noStrap ? `The strap was not reading, so it starts at ${c.startUnknown} breaths a minute.`
        : own === null ? `Your heart showed no clear pace in the quiet start, so it starts at ${c.startUnknown} breaths a minute.`
        : own === f.from ? 'It starts at the pace of your heart\u2019s wave in the quiet start.'
          : `It starts at ${f.from} breaths a minute, ${own > f.from ? 'slower' : 'quicker'} than your heart\u2019s wave in the quiet start.`);
    }
    f.breaths += f.pace / 60 * dt;
    for (; f.breaths >= 1; f.breaths--) f.pace = Math.max(c.goal, f.pace / (1 + (shortSession ? c.longerShort : c.longer)));
    return f.pace > c.goal ? plan('leading', 'flow', f.pace, 'longer breaths', `Each breath is a little longer than the last, down to ${c.goal} a minute.`)
      : plan('leading', 'flow', f.pace, 'at the slowest pace', `It stays at ${c.goal} breaths a minute.`);
  }

  /**
   * The person's own wave is clear and slower: the vest comes to it, breath by breath, and stays with it. When it gets
   * quicker, or nothing clear shows any more, the vest goes back up to where it was. null: that is done.
   */
  _follow(f, t, wave, mid, turned, lost) {
    const c = this.cfg, began = f.home === null, same = (w) => w >= (f.with ? c.slower : c.same) * f.to && w <= f.to / c.same;
    if (began) Object.assign(f, { home: f.pace, to: f.pace, seenAt: t, back: null, with: null });
    if (f.back ? mid !== null && mid <= Math.min(f.pace, c.slower * f.home) : wave !== null) { // on its way back up, only when it has come past them
      if (mid !== null && !same(mid)) f.to = clamp(mid, c.lowest, f.home);
      f.seenAt = t; f.back = null;
    } else if (!f.back && t - f.seenAt >= c.goneSec) {
      Object.assign(f, { to: f.home, back: lost ? 'lost' : 'gone', slowAt: -Infinity, slow: false });
      f.step.reset(); // up to now the vest went with them. Whether they go with the vest shows from here on
    }

    if (began) f.stepAt = t;
    if (began || (turned && (!lost || f.back))) f.pace = f.to < f.pace ? Math.max(f.to, f.pace / c.stretch) : Math.min(f.to, f.pace * c.shrink); // the next breath
    if (f.pace >= f.home || (f.with && f.pace >= c.goal)) { f.home = null; f.without = f.unclear = 0; if (f.with) f.holdAt = null; return null; }

    const go = (why, line) => plan('following', 'flow', f.pace, `following${why}`, line), home = `${+f.home.toFixed(1)} breaths a minute`;
    if (f.back) f.with = null;
    if (f.back === 'lost' && !lost) f.back = 'gone';
    if (f.back) return f.back === 'lost' ? go(', back up: strap not reading', `The strap is not reading, so it goes back to ${home}.`) : go(', back up: no clear wave', `Your heart\u2019s wave is not clear now, so it goes back to ${home}.`);
    if (lost) return go(', strap not reading', 'The strap is not reading, so it stays at this pace for a moment.');
    return go(f.pace > f.to ? '' : f.pace < f.to ? ', up with them' : ', with them', `The vest follows you, at ${about(f.pace)}.`);
  }

  /** What is measured of the heart's wave now. It stands before the rest of the line. It is the heart's wave, not the breath. */
  _waveWords() {
    const f = this._flow;
    if (f.home !== null && (f.back || this._lostFor(this._t) >= this.cfg.lostSaySec)) return '';
    return f.with ? WITH : f.slow ? SLOWER : f.home !== null ? '' : f.with === false ? NOT_SEEN : f.unclear >= this.cfg.noSec ? CANNOT_TELL : '';
  }

  // --- Hug ---

  _hugStep(input, dt) {
    const c = this.cfg, { t } = input, h = this._hug ??= { since: null, from: t, why: 'start', want: null, nearFor: 0, early: false, wait: false, news: null, faster: false, none: null };
    if (h.none) return plan('holding', 'tone', null, ...h.none);
    if (h.since === null) return this._listen(h, t);

    const fixed = this._alarms > 1;
    const apart = this._apartAt !== null && t - this._apartAt >= c.pulseApartSec;
    const quiet = (why) => { h.since = null; h.from = t; h.why = why; return this._listen(h, t); };
    this._echo.add(input.beats?.t ?? [], input.thumps ?? []);
    const echo = fixed ? null : this._echo.read(t, apart);
    if (echo?.alarm) {
      this._alarms++; this._cleared = false; this._doubtUntil = t + c.skipSec;
      if (this._alarms === 1) return quiet('echo');
      h.want = this._least(); // no more following: the slowest beat is the one that stays under a heart that slows
      h.playSec = Math.min(h.playSec, t - h.since + c.playFixed);
    }
    if (echo && !echo.alarm) this._cleared = true;
    const none = t - (this._beatT[this._beatT.length - 1] ?? -Infinity) > 5; // not one beat, or beats that are not clear
    if (this._lostFor(t) >= Math.min(none ? c.lostHugSec : c.lostSec, h.playSec / 5)) return quiet('strap');
    if (t - h.since >= h.playSec) return quiet('time');
    h.nearFor = !fixed && (echo || t - h.since > (h.wait ? 80 : 10)) && this._tooNear(t) ? h.nearFor + dt : 0;
    if (h.nearFor >= c.nearFor) { h.early = !echo; return quiet('near'); }
    // A headband pulse well under the beat is not the vest's thumps, so the heart is slower than the strap says.
    this._fasterFor = !this._shaken && this._light !== null && this._beat > c.overPulse * this._light ? this._fasterFor + dt : 0;
    if (this._fasterFor >= c.overPulseSec) { this._fasterFor = 0; return quiet('pulse'); }

    if (!apart) this._beat = Math.max(h.want, this._beat - c.perMinute * dt / 60);
    return this._beating(h, t, apart);
  }

  _beating(h, t, apart = false) {
    const c = this.cfg, hold = (reason, line) => plan('holding', 'hug', this._beat, reason, line);
    this._beatAt = t;
    if (this._alarms > 1) return hold('the strap may count the vest', `The strap may be counting the vest, so it no longer follows your heart. It ${this._beat > h.want + 0.05 ? 'goes to' : 'stays at'} its slowest beat.`);
    if (this._lostFor(t) >= c.lostSaySec) return hold('strap not reading', 'The strap is not reading, so the beat stays as it is.');
    if (apart) return hold('two different pulses', 'The strap and the headband hear different pulses, so the beat stays as it is.');
    if (h.faster) return hold('heart faster', 'Your heart is faster than before. The beat stays as it is.');
    const news = h.news && t - h.since < 60 ? h.news : null;
    if (this._presses && !news) return plan('eased', 'hug', this._beat, 'eased', 'A steady beat, slower than your heart.');
    return plan('leading', 'hug', this._beat, ...(news ?? ['beating', 'A steady beat, slower than your heart. Now and then the vest goes quiet to listen.']));
  }

  /** Silent: wait for a quiet heart rate, then set the beat from it. */
  _listen(h, t) {
    const c = this.cfg, atStart = h.why === 'start';
    const still = plan('listening', 'off', null, 'quiet minute', 'Listening to your heart. The vest is quiet for a minute.');
    const fresh = atStart && t - this._quietAt <= c.oldSec && this._quiet <= c.tooFast;
    const rate = (atStart || t - h.from >= c.quietSec ? this._readQuiet(t) : null) ?? (fresh ? this._quiet : null);
    if (rate === null) {
      if (this._unclear === 'two pulses') return plan('waiting', 'off', null, 'two different pulses', 'The strap and the headband hear different pulses. The vest is quiet until they agree. Wet the pads and check the fit, or take the headband off.');
      const long = t - h.from > c.quietSec; // after an echo alarm the strap needs the silence to clear
      if (this._lostAt !== null && (atStart || h.why === 'strap' || long || t - h.lostAt < c.lostKeepSec || (h.why !== 'echo' && this._lostFor(t) >= c.lostSaySec))) h.lostAt = t;
      if (t - h.lostAt < c.lostKeepSec) return plan('waiting', 'off', null, 'strap not reading', 'Hug needs your heart rate, and the strap does not give it now. The vest is quiet until it does.');
      if (h.why === 'echo' && !long) return plan('listening', 'off', null, 'the strap may count the vest', 'The strap may be picking up the vest. Listening in silence.');
      if (h.why === 'pulse' && !long) return plan('listening', 'off', null, 'headband pulse slower', 'The headband hears a slower pulse than the vest\u2019s beat. Listening in silence.');
      return long && this._unclear ? plan('waiting', 'off', null, 'heart rate not clear', 'Hug needs a clear heart rate, and the strap does not give one. The vest is quiet until it does. Wet the pads and check the fit.') : still;
    }
    const now = this._beat, least = this._least(rate);
    this._quiet = rate;
    // The two agree in the silence, so the slow pulse was the headband's fault: from now on it counts no more while the vest beats.
    if (h.why === 'pulse' && this._light !== null && Math.abs(rate - this._light) < c.pulseApart) this._shaken = true;
    if (rate > c.tooFast) return plan('waiting', 'off', null, 'heart over 100', `Your heart beats more than ${c.tooFast} times a minute. Hug waits in silence until it is lower.`);
    this._quietAt = t;
    this._first ??= rate;
    if (now === null && rate * c.share < c.least) h.none = ['heart already slow', `Your heart is already slow. Hug would have to beat less than ${c.least} times a minute, so there is no Hug. The vest plays a steady hum.`];
    if (least > rate * (this._alarms > 1 ? c.againBelow : c.tooNear)) h.none ??= ['too near the heart', 'Your heart has slowed so much that Hug would come too close to it. The vest plays a steady hum.'];
    if (h.none) return plan('holding', 'tone', null, ...h.none);

    const want = clamp(rate * c.share, least, c.most);
    // In the silence it may come down by as much as it would have while beating, and more when it was too near.
    const beat = now === null ? want : Math.max(least, Math.min(c.againBelow * rate, now, Math.max(want, now - c.perMinute * (t - this._beatAt) / 60)));
    if (this._tooNear(t, beat)) return still; // the heart slows at this very moment

    // A slow heart while the vest beat, and not in the silence: perhaps the strap read the vest. Next time the echo check speaks first.
    h.wait = h.early && now < c.againBelow * rate; h.early = false;
    h.want = now === null ? want : Math.min(now, this._alarms > 1 ? least : want);
    h.faster = now !== null && rate > this._beatFor + 1;
    h.news = now === null ? ['start', 'Its beat is set from your heart rate while the vest was quiet.']
      : h.want < now - 0.5 ? ['follows down', 'Your heart is slower than before, so the beat follows it down.'] : null;
    this._beat = beat; this._beatFor = rate; h.since = t; h.nearFor = 0;
    // The nearer to the heart, the sooner it listens again, and sooner when the strap is in doubt.
    h.playSec = Math.min(this._alarms > 1 ? c.playFixed : Infinity, c.playSec * clamp((0.9 - beat / rate) / (0.9 - c.share), 0.3, 1) * (this._alarms || h.wait ? c.playDoubt : 1));
    this._echo.reset();
    return this._beating(h, t);
  }

  /** The slowest beat of this session. */
  _least(first = this._first) { const c = this.cfg; return Math.min(c.most, Math.max(c.least, c.leastShare * (this._first ?? first))); }

  /** Is this beat close to the last seconds of the heart? While it beats the strap is never believed for the rate, only for this. */
  _tooNear(t, beat = this._beat) {
    if (this._lostAt !== null) return false;
    const at = this._beatT.findIndex((x) => x > t - this.cfg.nearSec);
    if (at < 0 || this._beatT.length - at < 10) return false;
    const m = mendBeats(this._rr.slice(at), this._beatT.slice(at)), good = cleanBeats(m.rr, m.t).rr;
    return good.length >= 10 && beat > this.cfg.tooNear * 60000 / median(good);
  }
}
