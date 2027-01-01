// viz/vest-panel.js
// The vest on the screen: the Off/Tone/Flow/Hug choice, what the vest is doing and why, what was
// measured, and a calm picture of a ring that rises, spills over and returns.
// The numbers are measured. The ring is Aetheria's picture, and it says so.

const READ_KEY = 'aetheria_vest_read';
const LED = ['flow', 'hug'];

// --- Words ---

/** Who should not wear it. Shown once before the first time, in the Lab and on the Vest check page. */
export const SAFETY = `
  <p><strong>Do not use the vest</strong> with a pacemaker, a defibrillator or any other implanted or attached medical device. The vest holds strong magnets.</p>
  <p><strong>Ask a doctor first</strong> with any of these: pregnancy, heart trouble, chest pain, medicine for the heart or for blood pressure, blood clots, broken or brittle bones, chest wounds, back pain.</p>
  <p><strong>Hug</strong> is not a good idea with panic attacks or strong worry about your heart.</p>
  <p><strong>Not while driving.</strong></p>
  <p><strong>Stop</strong> with pain, dizziness or a racing heart, or if the vest gets hot.</p>
  <p>Set Volume for your ears first. Then use only Sensation on the vest for the feeling. Start low.</p>`;

const HOW = {
  tone: 'You feel it on the chest. When a tone plays, it is that tone some octaves lower.',
  flow: 'Breathe in as it rises, out as it sinks. Softly, not deeply.',
  hug: 'This is the vest\u2019s beat, set slower than your heart, at most 65 a minute. It is not your heartbeat.',
};
const CARE = {
  tone: 'Too strong? Press Ease off.',
  flow: 'Light-headed or short of air? Breathe your own way and press Ease off.',
  hug: 'Too much? Press Ease off.',
  softest: 'Still too much? Sensation down, or Off.',
};
const STRAP = { good: 'reading', waiting: 'getting ready', unclear: 'not clear', off: 'no signal' };
const HEADBAND = { good: 'reading', noisy: 'too noisy to read', 'not touching': 'not on the head', off: 'no signal' };

/** The pace in words. */
export function paceText({ voice, pace, reason }) {
  if (reason === 'closing heartbeat') return 'The closing heartbeat';
  if (voice === 'off' || !voice) return 'The vest is quiet';
  if (voice === 'flow' && pace) return `${pace.toFixed(1)} breaths a minute`;
  if (voice === 'hug' && pace) return `${Math.round(pace)} beats a minute`;
  return 'A steady hum';
}

/** What was measured, and nothing that was not. Whether the heart's wave goes with Flow stands in the line above it (vest-loop.js). */
export function seenText({ mode, state, voice, seen = {}, heartTrusted = true }, { strap = 'off', headband = 'off' } = {}) {
  const out = [`Strap: ${STRAP[strap] ?? strap}.`, `Headband: ${HEADBAND[headband] ?? headband}.`];
  if (LED.includes(mode) && ['leading', 'following'].includes(state) && strap === 'good' && headband !== 'good') out.push('The vest follows your heart only.');
  if (mode === 'flow' && seen.ownPace) out.push(`Your heart\u2019s wave at the start: about ${Math.round(seen.ownPace)} a minute.`);
  if (mode === 'hug' && seen.quietRate) out.push(`Your heart with the vest quiet: ${Math.round(seen.quietRate)} a minute.`);
  if (!heartTrusted) out.push(voice === 'off' ? 'HEART and GUT are not read for a moment, because the strap may have been counting the vest.'
    : 'HEART and GUT are not read while the vest beats, because the strap may be counting it.');
  return out.join(' ');
}

// --- The ring ---

const TAU = 2 * Math.PI;
const LINES = 44, STEPS = 40, TWIST = 5 * TAU / LINES; // every line ends where another begins
const RING = 1, TUBE = 0.6, TILT = 0.5;               // seen from a little above
const SHADES = 7;
const ease = (x) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, x)));
/** Strength of the swell through one breath: in 40%, full 10%, out 50%. */
const swell = (p) => p < 0.4 ? ease(p / 0.4) : p < 0.5 ? 1 : ease((1 - p) / 0.5);
/** A beat as the ring shows it: one soft rise and fall, over before the next. */
const beat = (p) => p < 0.15 ? ease(p / 0.15) : ease((0.75 - p) / 0.6);

/** A tilted ring of flowing lines: up through the middle, over, down the outside, back underneath. */
export class Torus {
  constructor(canvas) {
    this.canvas = canvas;
    this.still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') ?? { matches: false };
    this._p = 0.4; this._life = 0; this._rate = 0; this._at = 0; this._from = null; this._voice = 'off'; this._level = 0;
    this._inView = true; this._last = 0;
    this._loop = this._loop.bind(this);
    const again = () => { this._last = 0; this._wake(); };
    this.still.addEventListener?.('change', again);
    document.addEventListener('visibilitychange', again);
    new ResizeObserver(again).observe(canvas);
    new IntersectionObserver(([e]) => { this._inView = e.isIntersecting; again(); }).observe(canvas);
  }

  /** What the vest said this second. */
  show({ voice = 'off', pace = null, level = 0, phase01 = 0, timestamp }) {
    const changed = voice !== this._voice;
    Object.assign(this, { _voice: voice, _level: level, _rate: voice === 'off' ? 0 : (pace || 0) / 60, _from: phase01, _at: timestamp ?? performance.now() / 1000 });
    if (changed) this._p = phase01 || 0;
    if (this.still.matches && !changed) return;
    this._wake();
  }

  _wake() { if (!this._id) this._id = requestAnimationFrame(this._loop); }

  _loop(ms) {
    this._id = null;
    if (document.hidden || !this._inView) return;
    if (this.still.matches) { this._life = this._voice === 'off' ? 0 : 1; this._draw(0.42, 0.9, 1); return; }
    this._id = requestAnimationFrame(this._loop);
    if (ms - this._last < 32) return; // thirty pictures a second are plenty
    const dt = Math.min(0.1, (ms - this._last) / 1000);
    this._last = ms;
    const alive = this._voice === 'off' ? 0 : 0.4 + 0.6 * this._level;
    this._life += (alive - this._life) * Math.min(1, dt / 1.2);
    if (this._rate) {
      // Goes on at the vest's pace and leans towards where the vest says it is.
      const off = (this._from + this._rate * (ms / 1000 - this._at) - this._p) % 1;
      this._p += this._rate * dt + (off > 0.5 ? off - 1 : off < -0.5 ? off + 1 : off) * Math.min(1, dt * 3);
    }
    this._p = (this._p % 1 + 1) % 1;
    const led = this._voice === 'flow' && this._rate;
    // Led by a breath, the light goes round once with it. Otherwise it goes round slowly by itself.
    this._turn = ((led ? this._p : (this._turn ?? 0) + dt / 14 * this._life) % 1 + 1) % 1;
    const size = this._voice === 'hug' && this._rate ? beat(this._p) : led ? swell(this._p) : 0.3;
    this._draw(this._turn, this._life, size);
    if (this._voice === 'off' && this._life < 0.01) { cancelAnimationFrame(this._id); this._id = null; } // at rest
  }

  /** @param {number} turn - where the light is, 0 at the bottom of the middle  @param {number} life - 0 to 1  @param {number} size - 0 to 1 */
  _draw(turn, life, size) {
    const c = this.canvas, dpr = Math.min(2, window.devicePixelRatio || 1), w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const reach = RING + TUBE, tall = RING * Math.sin(TILT) + TUBE, scale = Math.min(w / 2 / reach, h / 2 / tall) * (0.9 + 0.08 * size * Math.min(1, life + 0.2));
    const head = turn < 0.4 ? Math.PI * turn / 0.4 : Math.PI + Math.PI * (turn - 0.4) / 0.6; // half the way round on the in-breath
    const paths = Array.from({ length: SHADES }, () => new Path2D()), ct = Math.cos(TILT), st = Math.sin(TILT);
    for (let i = 0; i < LINES; i++) {
      let px = 0, py = 0;
      const own = 0.3 * Math.sin(TAU * i / LINES * 3); // not all in one rank
      for (let j = 0; j <= STEPS; j++) {
        const a = TAU * j / STEPS, v = 1.5 * Math.PI - a, u = TAU * i / LINES + TWIST * j / STEPS;
        const r = RING + TUBE * Math.cos(v), z = r * Math.sin(u);
        const x = w / 2 + scale * r * Math.cos(u), y = h / 2 - scale * (TUBE * Math.sin(v) * ct - z * st);
        if (j) {
          let d = (a - head - own) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU;
          const glow = d < 0 ? Math.exp(d / 1.3) : Math.exp(-d / 0.5);
          const light = (0.16 + 0.84 * life * glow) * (0.62 + 0.38 * z / reach);
          const k = Math.max(0, Math.min(SHADES - 1, Math.round(light * SHADES)));
          paths[k].moveTo(px, py); paths[k].lineTo(x, y);
        }
        px = x; py = y;
      }
    }
    g.lineCap = 'round';
    for (let k = 0; k < SHADES; k++) {
      const s = k / (SHADES - 1); // from a dim violet to a warm light
      g.strokeStyle = `rgba(${Math.round(124 + 131 * s)},${Math.round(77 + 133 * s)},${Math.round(255 - 80 * s)},${(0.13 + 0.62 * s).toFixed(2)})`;
      g.lineWidth = 0.9 + 0.8 * s;
      g.stroke(paths[k]);
    }
  }
}

// --- The panel ---

export class VestPanel {
  /**
   * @param {object} bus
   * @param {{choose: function(string), easeOff: function()}} on - what to do when the person presses something
   */
  constructor(bus, { choose, easeOff }) {
    const el = (id) => document.getElementById(id);
    this._el = { panel: el('vest-panel'), grid: el('vest-panel').parentNode, pace: el('vest-pace'), line: el('vest-line'), how: el('vest-how'), care: el('vest-care'), seen: el('vest-seen'), ease: el('vest-ease') };
    this._choose = choose;
    this._mode = 'off'; this._plan = null; this._sensors = {};
    this._ring = new Torus(el('vest-torus'));
    this._radios = [...document.querySelectorAll('input[name="vest-mode"]')];
    for (const r of this._radios) r.addEventListener('change', () => this._asked(r.value));
    this._el.ease.addEventListener('click', easeOff);
    el('vest-safety-again').addEventListener('click', () => this._card(null));
    this._cardSetup();

    bus.subscribe('Aetheria_Features', (p) => { if (p.sensors) { this._sensors = p.sensors; if (this._mode !== 'off') this._words(); } });
    bus.subscribe('Aetheria_Vest', (p) => {
      if (this._mode === 'off') return;
      this._plan = p;
      this._ring.show(p);
      this._words();
    });
  }

  /** Show this mode as the chosen one. It does not ask or tell anyone. */
  setMode(mode) {
    this._mode = mode; this._plan = null;
    for (const r of this._radios) r.checked = r.value === mode;
    const on = mode !== 'off';
    this._el.panel.classList.toggle('hidden', !on);
    this._el.ease.classList.toggle('hidden', !on);
    this._el.grid.classList.toggle('has-vest', on);
    if (!on) return;
    this._ring.show({});
    this._words();
  }

  _asked(mode) {
    if (mode === 'off' || hasRead()) this._choose(mode);
    else { this.setMode(this._mode); this._card(mode); } // the card first, then the vest
  }

  _words() {
    const put = (k, text) => { if (this._el[k].textContent !== text) this._el[k].textContent = text; }; // a screen reader hears only what changed
    const plan = this._plan ?? { voice: 'off' };
    put('pace', paceText(plan));
    put('line', plan.line || 'It starts when a session or a tone plays. The quiet start stays quiet.');
    const kind = plan.voice === 'tone' ? 'tone' : this._mode; // Hug and Flow can come down to a plain hum
    // How to go along stands there while it plays, and before a session, to read first. Not in a silence.
    const now = plan.voice !== 'off' || !this._plan || plan.reason === 'no session';
    put('how', now ? HOW[kind] : '');
    put('care', now ? CARE[plan.softest && plan.voice !== 'off' ? 'softest' : kind] : '');
    this._el.ease.disabled = plan.softest || (plan.voice === 'off' && !['waiting', 'listening'].includes(plan.state)); // nothing plays, or nothing left to ease
    put('seen', seenText({ ...plan, mode: this._mode }, this._sensors));
  }

  // The card before the first time
  _cardSetup() {
    const card = this._cardEl = document.getElementById('vest-card-modal');
    document.getElementById('vest-card-words').innerHTML = SAFETY;
    const close = (yes) => {
      this.closeCard();
      if (yes) { keepRead(); if (this._wanted) this._choose(this._wanted); }
      (this._back ?? this._radios.find((r) => r.checked)).focus();
    };
    document.getElementById('vest-card-yes').addEventListener('click', () => close(true));
    document.getElementById('vest-card-no').addEventListener('click', () => close(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !card.classList.contains('hidden')) close(false); });
  }

  /** Put the card away. The end of a session does it too: its own card comes next. */
  closeCard() {
    this._cardEl.classList.add('hidden');
    document.querySelector('.app').inert = false;
  }

  /** @param {string|null} wanted - the mode to switch on once it is read; null when it is only read again */
  _card(wanted) {
    this._wanted = wanted;
    this._back = wanted ? null : document.activeElement; // back to the choice, or to the button that opened it
    document.getElementById('vest-card-no').classList.toggle('hidden', !wanted);
    this._cardEl.classList.remove('hidden');
    this._cardEl.scrollTop = 0;
    document.querySelector('.app').inert = true;
    this._cardEl.querySelector('h1').focus();
  }
}

export const hasRead = () => { try { return localStorage.getItem(READ_KEY) === '1'; } catch { return false; } };
export const keepRead = () => { try { localStorage.setItem(READ_KEY, '1'); } catch {} };
