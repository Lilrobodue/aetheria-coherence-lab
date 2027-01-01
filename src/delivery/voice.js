// delivery/voice.js
// One sound source whose level always moves in a smooth curve, and the numbers that keep the
// whole session even. Everything is timed on the audio clock, so a tab in the background or a
// locked phone still fades and stops on time.

/** Peak of one tone in one ear at full volume: about -15 dBFS, so two tones crossing stay under -10. */
export const TONE_LEVEL = 0.17;
/** The heartbeat may be at most this much louder than the tone: 3 dB. */
export const HUG_MAX = Math.SQRT2;
/** Nothing leaves the app above this: about -10.2 dBFS. */
export const CEILING = 0.31;
const KNEE = 0.28; // below this the limiter does nothing at all

/** The limiter's curve: exact up to the knee, then bends towards the ceiling. */
export function limit(x) {
  const a = Math.abs(x);
  if (a <= KNEE) return x;
  const room = CEILING - KNEE;
  return Math.sign(x) * (KNEE + room * Math.tanh((a - KNEE) / room));
}

/** The last thing before the speakers. */
export function makeLimiter(ctx) {
  const node = ctx.createWaveShaper(), n = 8193, curve = new Float32Array(n);
  for (let i = 0; i < n; i++) curve[i] = limit((i / (n - 1)) * 2 - 1);
  node.curve = curve;
  return node;
}

/** Points in a fine curve. Chrome now and then plays one sample one point too early; in steps this small nobody can hear it. */
export const FINE = 4096;

/** A gain that glides. When one glides down while another glides up, their power adds up to steady. */
export class Glide {
  constructor(param, level = 0) {
    this.param = param;
    this._from = this._to = level;
    this._start = this._len = 0;
    param.value = level;
  }

  /** Where the glide is at time t. Worked out here, not read back: a param's value can be old. */
  at(t) {
    if (t >= this._start + this._len) return this._to;
    if (t <= this._start) return this._from;
    const s = Math.sin((Math.PI / 2) * (t - this._start) / this._len) ** 2;
    return Math.sqrt(this._from ** 2 + (this._to ** 2 - this._from ** 2) * s);
  }

  get end() { return this._start + this._len; }
  get points() { return 128; }

  to(level, sec, now) {
    this._from = this.at(now); this._to = level; this._start = now; this._len = Math.max(0.02, sec);
    this.draw(this.param, now, this._len);
  }

  /** Write the next `sec` seconds of the glide onto a param, `plus` higher. */
  draw(param, now, sec, plus = 0) {
    const n = this.points, curve = new Float32Array(n);
    for (let i = 0; i < n; i++) curve[i] = this.at(now + (i / (n - 1)) * sec) + plus;
    param.cancelScheduledValues(now);
    param.setValueCurveAtTime(curve, now, sec);
  }
}

/** The same with the plain value moving evenly: for pitches, and for two sounds whose peaks may never add up to more than one. */
export class Ramp extends Glide {
  get points() { return FINE; }
  at(t) {
    const x = this._len ? Math.min(1, Math.max(0, (t - this._start) / this._len)) : 1;
    return this._from + (this._to - this._from) * (1 - Math.cos(Math.PI * x)) / 2;
  }
}

/** A sine with its own glide. */
export class Voice {
  constructor(ctx, freqHz, destination, output = 0, input = 0) {
    this.ctx = ctx;
    this.osc = ctx.createOscillator();
    this.osc.type = 'sine';
    this.osc.frequency.value = freqHz;
    this.gain = ctx.createGain();
    this.glide = new Glide(this.gain.gain);
    this.osc.connect(this.gain);
    this.gain.connect(destination, output, input);
    this.until = Infinity; // when it falls silent for good
    this.osc.start(ctx.currentTime);
  }

  fadeTo(level, sec) { this.glide.to(level, sec, this.ctx.currentTime); }

  /** Fade out, then stop for good. */
  end(sec) {
    this.fadeTo(0, sec);
    this.until = this.ctx.currentTime + sec;
    this.osc.onended = () => { this.osc.disconnect(); this.gain.disconnect(); };
    this.osc.stop(this.ctx.currentTime + sec + 0.05);
  }
}
