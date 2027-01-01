// viz/coherence-panel.js
// Biofield Coherence Score alignment visualization.
// Shows the three regimes (GUT/HEART/HEAD) as concentric arcs with a
// central TCS gauge. Updates from Aetheria_Coherence events (Phase 3)
// and shows live HR data from Aetheria_RR in the meantime.

export class CoherencePanel {
  constructor(bus) {
    this.bus = bus;
    this._canvas = null;
    this._ctx = null;
    this._animId = null;
    this._unsubscribers = [];

    // Live values
    // null means not measured. It is drawn as a dash, never as zero.
    this._tcs = null;
    this._parts = 0;
    this._gut = null;
    this._heart = null;
    this._head = null;
    this._plv = null;
    this._hr = null;
    this._deficit = 'NONE';
    this._lead = 'NONE';
    // Calibrated 2026-04-17 after session analysis: BCS may be null on
    // ticks where sharedEnergy could not be measured. Track the quality
    // flags alongside the value so the gap can be shown explicitly.
    this._bcs = null;
    this._bcsQuality = null;
    this._phaseTransition = false;
    this._state = 'IDLE';
  }

  init(container) {
    this._canvas = document.createElement('canvas');
    this._canvas.className = 'coherence-canvas';
    // The box sets the size of the drawing, never the other way round.
    container.style.position = 'relative';
    this._canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    container.appendChild(this._canvas);

    this._setupHiDPI();

    // Subscribe to coherence vector (Phase 3 — real TCS + regime scores)
    const fin = (v) => v != null && isFinite(v) ? v : null;
    this._unsubscribers.push(
      this.bus.subscribe('Aetheria_Coherence', (p) => {
        this._tcs = fin(p.tcs);
        this._parts = p.parts ?? [p.gut, p.heart, p.head].filter((v) => fin(v) !== null).length;
        this._gut = fin(p.gut);
        this._heart = fin(p.heart);
        this._head = fin(p.head);
        this._plv = fin(p.triunePLV);
        if (this._parts < 3) this._bcs = null; // it needs all three; do not leave the last one up
        if (p.deficit) this._deficit = p.deficit;
        if (p.lead) this._lead = p.lead;
      })
    );

    // Subscribe to HR for center display
    this._unsubscribers.push(
      this.bus.subscribe('Aetheria_RR', (p) => {
        if (p.hr_bpm && (p.rr_ms || this._strapOn) && !(p.timestamp - this._doubtAt < 3)) this._hr = p.hr_bpm;
      }),
      this.bus.subscribe('Aetheria_Vest', (p) => {
        if (p.heartTrusted !== false || p.voice === 'off') return;
        this._doubtAt = p.timestamp; // the strap may be counting the vest's thumps
        this._hr = null;
      }),
      this.bus.subscribe('Aetheria_Features', (p) => {
        if (!p.sensors) return;
        this._strapOn = p.sensors.strap !== 'off';
        if (!this._strapOn) this._hr = null; // the strap has gone quiet
      })
    );

    // Subscribe to BCS (Phase 7: proof layer).
    // Preserve null for no-measurement ticks so the display shows a gap
    // rather than zero-dipping.
    this._unsubscribers.push(
      this.bus.subscribe('Aetheria_BCS', (p) => {
        this._bcs = (p.bcs != null && isFinite(p.bcs)) ? p.bcs : null;
        this._bcsQuality = p.bcsQuality || null;
        this._phaseTransition = p.phaseTransition?.detected || false;
      })
    );
  }

  _setupHiDPI() {
    const dpr = window.devicePixelRatio || 1;
    const rect = this._canvas.getBoundingClientRect();
    this._canvas.width = rect.width * dpr;
    this._canvas.height = rect.height * dpr;
    this._ctx = this._canvas.getContext('2d');
    this._ctx.scale(dpr, dpr);
    this._w = rect.width;
    this._h = rect.height;
  }

  resize() { this._setupHiDPI(); }

  start() {
    const loop = () => {
      this._draw();
      this._animId = requestAnimationFrame(loop);
    };
    loop();
  }

  stop() {
    if (this._animId) cancelAnimationFrame(this._animId);
    this._animId = null;
  }

  _draw() {
    // Keep the drawing the same shape as its box. It used to be measured once, before the page had
    // settled, and was then stretched.
    const rect = this._canvas.getBoundingClientRect();
    if (Math.abs(rect.width - this._w) > 1 || Math.abs(rect.height - this._h) > 1) this._setupHiDPI();
    const { _ctx: ctx, _w: w, _h: h } = this;
    if (!ctx || w === 0) return;

    const cx = w / 2;
    const below = 30; // room for the lines under the rings
    const cy = (h - below) / 2 + 2;
    // Room for the thickness of the outer ring
    const maxR = Math.max(10, Math.min(cx - 6, cy - 4) / 1.08);
    const small = Math.round(Math.max(12, Math.min(16, maxR * 0.078))); // the names and numbers beside the rings
    // How far over (names) or under (numbers) the middle each one stands: beside its ring, and never one on the other
    const middle = Math.sin(0.15 * Math.PI) * maxR * 0.72, apart = Math.max(Math.sin(0.15 * Math.PI) * maxR * 0.28, small + 2);
    const beside = [middle + apart, middle, middle - apart];

    // Background
    ctx.fillStyle = '#0a0a14';
    ctx.fillRect(0, 0, w, h);

    // Three concentric regime arcs
    const regimes = [
      { name: 'HEAD',  value: this._head,  color: '#42a5f5', radius: maxR },
      { name: 'HEART', value: this._heart, color: '#4caf50', radius: maxR * 0.72 },
      { name: 'GUT',   value: this._gut,   color: '#ff9800', radius: maxR * 0.44 },
    ];

    for (const [i, r] of regimes.entries()) {
      // Background arc (dim)
      ctx.beginPath();
      ctx.arc(cx, cy, r.radius, -Math.PI * 0.75, Math.PI * 0.75);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = maxR * 0.15;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Value arc
      const sweep = Math.PI * 1.5; // total arc span
      const startAngle = -Math.PI * 0.75;
      if (r.value !== null) {
        const endAngle = startAngle + sweep * Math.max(0.01, r.value);
        ctx.beginPath();
        ctx.arc(cx, cy, r.radius, startAngle, endAngle);
        ctx.strokeStyle = r.color;
        ctx.lineWidth = maxR * 0.13;
        ctx.lineCap = 'round';
        ctx.globalAlpha = 0.3 + r.value * 0.7;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Label
      const labelAngle = -Math.PI * 0.75 - 0.3;
      const lx = cx + Math.cos(labelAngle) * r.radius;
      const ly = cy - beside[i];
      ctx.fillStyle = r.color;
      ctx.font = `bold ${small}px monospace`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(r.name, lx - 5, ly + 4);

      // Percentage
      const pctAngle = Math.PI * 0.75 + 0.3;
      const px = cx + Math.cos(pctAngle) * r.radius;
      const py = cy + beside[i];
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.font = `${small}px monospace`;
      // In very small rings the words in the middle reach as far as the innermost number: keep it clear of them
      const clear = i === 2 && this._tcs === null && !(this._hr > 0) ? cx - small * 3 - 8 : px;
      ctx.fillText(r.value === null ? '--' : `${(r.value * 100).toFixed(0)}%`, Math.min(px - 5, clear), py + 4);
    }

    // Center: TCS or HR
    const tcsValue = this._tcs, some = tcsValue !== null && this._parts < 3;
    const centerValue = tcsValue !== null ? tcsValue.toFixed(0) : this._hr > 0 ? this._hr.toFixed(0) : '--';
    const centerLabel = tcsValue !== null ? 'TCS' : this._hr > 0 ? 'BPM' : 'No reading';

    // TCS color: red < 40, yellow 40-70, green > 70
    let centerColor = '#ffffff';
    if (some) {
      // A total of one or two parts is not graded like a whole one.
      centerColor = 'rgba(255,255,255,0.8)';
    } else if (tcsValue !== null) {
      if (tcsValue >= 70) centerColor = '#00e676';
      else if (tcsValue >= 40) centerColor = '#ffc107';
      else centerColor = '#ff5252';
    } else if (this._hr > 0) {
      centerColor = '#4caf50';
    }

    ctx.fillStyle = centerColor;
    ctx.font = `bold ${maxR * 0.35}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(centerValue, cx, cy - (some ? maxR * 0.09 : 5)); // with a third line under it, all of it stands a little higher

    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    const under = Math.max(12, maxR * (centerLabel.length > 5 ? 0.08 : 0.12));
    ctx.font = `${under}px monospace`;
    ctx.fillText(centerLabel, cx, cy + maxR * (some ? 0.12 : 0.2));
    if (some) {
      // Inside the inner ring, and not on it: in small rings there is room for the numbers only
      ctx.font = `${Math.max(12, maxR * 0.07)}px monospace`;
      ctx.fillText(maxR < 145 ? `${this._parts} of 3` : `${this._parts} of 3 parts`, cx, cy + maxR * 0.12 + Math.max(13, maxR * 0.1));
    }

    // Bottom info: BCS + PLV + deficit/lead (the panel's own title stands above)
    ctx.font = '13px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const infoY = h - 5, aside = Math.min(118, w * 0.28);

    // BCS (the truth score). Null means the last tick had no valid
    // measurement (e.g., MEMD could not produce a shared-energy value).
    // Render as "BCS --" so the user sees a gap rather than a zero dip.
    if (this._bcs != null) {
      const bcsColor = this._bcs >= 70 ? '#00e676' : this._bcs >= 40 ? '#ffc107' : '#ff7070';
      ctx.fillStyle = bcsColor;
      const partialMark = this._bcsQuality === 'partial' ? '*' : '';
      ctx.fillText(`BCS ${this._bcs.toFixed(0)}${partialMark}`, cx - aside, infoY);
      if (this._phaseTransition) {
        ctx.fillStyle = '#e040fb';
        ctx.fillText('UNIFIED', cx - aside, infoY - 14);
      }
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.fillText('BCS --', cx - aside, infoY);
    }

    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.fillText(this._plv === null ? 'PLV --' : `PLV ${Math.max(0, this._plv).toFixed(2)}`, cx, infoY);

    if (this._lead !== 'NONE') {
      const leadColor = this._lead === 'GUT' ? '#ff9800' : this._lead === 'HEART' ? '#4caf50' : '#42a5f5';
      ctx.fillStyle = leadColor;
      ctx.fillText(`Lead: ${this._lead}`, cx + aside, infoY);
    }
  }

  dispose() {
    this.stop();
    for (const unsub of this._unsubscribers) unsub();
    this._unsubscribers = [];
  }
}
