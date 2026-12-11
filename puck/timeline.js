// Two-level timeline of SPC intensity, light/dark aware.
//  - overview (top): the whole archive, with a brush (drag to move, drag its
//    edges to resize, click elsewhere to jump) that sets the detail window.
//  - detail (bottom): stacked bars for the days in the window: one per day, or
//    one per week / month once days get too thin. Segments are the risk levels,
//    lightest at the bottom; each level's area is weighted by severity
//    (SEVERITY x per step) and the bar height is the square root of the total.
// The page passes colour(dn, hazard) and calls setTheme() when the theme flips.
import { dnLabel, dnRank } from '../src/colors.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MIN_WINDOW = 21;
const EDGE = 8;
const SEVERITY = 3;
const DAY_PX = 4;
const WEEK_PX = 3;
const UNITS = ['day', 'week', 'month'];
const FONT = 'ui-rounded, "SF Pro Rounded", system-ui, -apple-system, sans-serif';

export class Timeline {
  constructor(el, { onPick, onHover, color }) {
    this.onPick = onPick;
    this.onHover = onHover;
    this.color = color;
    this.rows = [];
    this.days = [];
    this.hazard = 'torn';
    this.index = 0;
    this.a = 0;
    this.b = 0;
    this.hover = null;
    this.t = null; // playhead position in days (index + fraction) while playing
    this.setTheme(false);

    this.overview = Object.assign(document.createElement('canvas'), { className: 'tl-overview' });
    this.detail = Object.assign(document.createElement('canvas'), { className: 'tl-detail' });
    el.append(this.overview, this.detail);
    const ro = new ResizeObserver(() => this.draw());
    ro.observe(this.detail);
    ro.observe(this.overview);
    this.bindDetail();
    this.bindOverview();
  }

  setTheme(dark) {
    this.ink = dark ? '255,255,255' : '0,0,0';
    this.page = dark ? '28,28,30' : '247,247,249';
    this.dark = dark;
    if (this.detail) this.draw();
  }

  rgba(a) {
    return `rgba(${this.ink},${a})`;
  }

  // ---- data & state ------------------------------------------------------

  setData(rows, hazard) {
    const keepDay = this.days[this.index];
    this.rows = rows;
    this.days = rows.map((r) => r.day);
    this.hazard = hazard;
    this.buildBins();
    const i = keepDay ? this.days.indexOf(keepDay) : -1;
    if (i >= 0) this.index = i;
    if (this.b <= this.a || this.b > this.days.length) this.resetWindow();
    this.draw();
  }

  resetWindow() {
    const n = this.days.length;
    this.b = Math.min(n, this.index + 15);
    this.a = Math.max(0, this.b - 365);
    this.b = Math.min(n, this.a + 365);
  }

  buildBins() {
    const n = this.rows.length;
    const daySegs = this.rows.map((r) => {
      const lv = r.levels ?? [];
      return lv.map((l, k) => {
        const band = l.band ?? Math.max(0, l.km2 - (lv[k + 1]?.km2 ?? 0));
        return { dn: l.dn, v: band * weight(l.dn, this.hazard) };
      });
    });
    const dayV = daySegs.map((ss) => ss.reduce((t, s) => t + s.v, 0));
    const keys = {
      day: (i) => i,
      week: (i) => Math.floor((Date.parse(`${this.days[i]}T00:00:00Z`) / 864e5 + 4) / 7),
      month: (i) => this.days[i].slice(0, 7),
    };
    this.bins = {};
    this.binOf = {};
    this.vmax = {};
    for (const unit of UNITS) {
      const bins = [];
      const of = new Int32Array(n);
      let bin = null;
      let key = null;
      let acc = null;
      for (let i = 0; i < n; i++) {
        const k = keys[unit](i);
        if (!bin || k !== key) {
          key = k;
          acc = new Map();
          bin = { i0: i, i1: i, acc, v: 0, maxDn: 0, sig: false, reports: 0, peak: i };
          bins.push(bin);
        }
        const r = this.rows[i];
        for (const s of daySegs[i]) acc.set(s.dn, (acc.get(s.dn) ?? 0) + s.v);
        if (dayV[i] > dayV[bin.peak]) bin.peak = i;
        bin.v += dayV[i];
        bin.maxDn = Math.max(bin.maxDn, r.max_dn ?? 0);
        bin.sig ||= !!r.sig;
        bin.reports += r.reports ?? 0;
        bin.i1 = i + 1;
        of[i] = bins.length - 1;
      }
      let vmax = 1;
      for (const b of bins) {
        b.segs = [...b.acc].sort((x, y) => x[0] - y[0]).map(([dn, v]) => ({ dn, v }));
        delete b.acc;
        vmax = Math.max(vmax, b.v);
      }
      this.bins[unit] = bins;
      this.binOf[unit] = of;
      this.vmax[unit] = vmax;
    }
  }

  get unit() {
    return unitFor(this.detail.clientWidth / Math.max(1, this.b - this.a));
  }

  binAt(i, unit = this.unit) {
    return this.bins?.[unit]?.[this.binOf[unit][i]];
  }

  snap(i) {
    const bin = this.binAt(i);
    if (!bin || !bin.v || bin === this.bins.day?.[i]) return i;
    return bin.peak >= this.a && bin.peak < this.b ? bin.peak : i;
  }

  setIndex(i) {
    this.index = i;
    const w = this.b - this.a;
    if (i < this.a || i >= this.b) {
      this.a = Math.max(0, Math.min(this.days.length - w, i - Math.round(w * 0.85)));
      this.b = this.a + w;
    }
    this.draw();
  }

  /** Move the playhead to t (days, fractional), or null for the centre of the current day. */
  setTime(t) {
    this.t = t;
    if (t != null) {
      const i = Math.min(this.days.length - 1, Math.floor(t));
      this.index = i;
      const w = this.b - this.a;
      if (t < this.a || t >= this.b) {
        this.a = Math.max(0, Math.min(this.days.length - w, i - Math.round(w * 0.1)));
        this.b = this.a + w;
      }
    }
    this.draw();
  }

  /** Pixels per day in the detail strip: how zoomed in it is. */
  pxPerDay() {
    return this.detail.clientWidth / Math.max(1, this.b - this.a);
  }

  /** Where the playhead sits, in days. */
  get head() {
    return this.t != null && Math.floor(this.t) === this.index ? this.t : this.index + 0.5;
  }

  setWindow(a, b) {
    const n = this.days.length;
    const w = Math.max(MIN_WINDOW, Math.min(n, Math.round(b - a)));
    a = Math.max(0, Math.min(n - w, Math.round(a)));
    this.a = a;
    this.b = a + w;
    this.draw();
  }

  /** The window's first and last day, for the band's heading. */
  range() {
    return [this.days[this.a], this.days[this.b - 1]];
  }

  // ---- interaction ---------------------------------------------------------

  bindDetail() {
    const c = this.detail;
    const at = (e) => {
      const r = c.getBoundingClientRect();
      const f = Math.min(Math.max((e.clientX - r.left) / r.width, 0), 0.9999);
      return this.a + Math.floor(f * (this.b - this.a));
    };
    let dragging = false;
    c.addEventListener('pointerdown', (e) => {
      if (!this.days.length) return;
      dragging = true;
      c.setPointerCapture(e.pointerId);
      this.onPick(this.snap(at(e)));
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.days.length) return;
      const i = at(e);
      if (dragging) this.onPick(this.snap(i));
      this.hover = i;
      this.onHover?.(i, e);
      this.draw();
    });
    const end = () => (dragging = false);
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', () => {
      this.hover = null;
      this.onHover?.(null);
      this.draw();
    });
    c.addEventListener(
      'wheel',
      (e) => {
        if (!this.days.length) return;
        e.preventDefault();
        const r = c.getBoundingClientRect();
        const f = (e.clientX - r.left) / r.width;
        const w = this.b - this.a;
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return this.setWindow(this.a + (e.deltaX / r.width) * w, this.b + (e.deltaX / r.width) * w);
        const nw = w * Math.exp(e.deltaY * 0.003);
        const pivot = this.a + f * w;
        this.setWindow(pivot - f * nw, pivot - f * nw + nw);
      },
      { passive: false },
    );
  }

  bindOverview() {
    const c = this.overview;
    let drag = null;
    const xOf = (e) => e.clientX - c.getBoundingClientRect().left;
    const ix = (x) => (x / c.clientWidth) * this.days.length;
    const px = (i) => (i / this.days.length) * c.clientWidth;
    // Edges grab within `edge` px outside the brush; inside, a narrow brush
    // keeps its middle third for moving. Fingers get a wider edge.
    const mode = (x, edge = EDGE) => {
      const xa = px(this.a);
      const xb = px(this.b);
      const inner = Math.min(edge, (xb - xa) / 3);
      if (x >= xa - edge && x <= xa + inner) return 'a';
      if (x >= xb - inner && x <= xb + edge) return 'b';
      if (x > xa && x < xb) return 'move';
      return null;
    };
    c.addEventListener('pointerdown', (e) => {
      if (!this.days.length) return;
      const x = xOf(e);
      let m = mode(x, e.pointerType === 'touch' ? 16 : EDGE);
      if (!m) {
        const w = this.b - this.a;
        this.setWindow(ix(x) - w / 2, ix(x) + w / 2);
        m = 'move';
      }
      drag = { m, x0: x, a0: this.a, b0: this.b };
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      const x = xOf(e);
      if (!drag) {
        const m = mode(x);
        c.style.cursor = m === 'a' || m === 'b' ? 'ew-resize' : m === 'move' ? 'grab' : 'pointer';
        return;
      }
      const d = ix(x) - ix(drag.x0);
      if (drag.m === 'move') this.setWindow(drag.a0 + d, drag.b0 + d);
      else if (drag.m === 'a') this.setWindow(Math.min(drag.a0 + d, drag.b0 - MIN_WINDOW), drag.b0);
      else this.setWindow(drag.a0, Math.max(drag.b0 + d, drag.a0 + MIN_WINDOW));
    });
    const end = () => (drag = null);
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  // ---- drawing ---------------------------------------------------------------

  draw() {
    this.drawOverview();
    this.drawDetail();
    this.onDraw?.();
  }

  drawDetail() {
    const g = prep(this.detail);
    if (!g) return;
    const { w, h } = g;
    const n = this.b - this.a;
    if (!n || !this.bins) return;
    const top = 10; // room for the current day's head
    const axis = 20;
    const H = h - top - axis;
    const base = top + H;
    const step = w / n;
    const unit = unitFor(step);

    this.drawTicks(g, step, top, base);

    const hb = this.hover != null && this.hover >= this.a && this.hover < this.b ? this.binAt(this.hover, unit) : null;
    if (hb) {
      const x0 = Math.round((hb.i0 - this.a) * step);
      g.fillStyle = this.rgba(this.dark ? 0.08 : 0.05);
      g.beginPath();
      g.roundRect(x0 - 2, top - 4, Math.max(1, Math.round((hb.i1 - this.a) * step) - x0) + 4, base - top + 6, 4);
      g.fill();
    }

    for (const { bin, x, bw, y } of this.drawBars(g, unit, this.a, this.b, step, base, H, true)) {
      if (bin.sig && bin.v) {
        g.fillStyle = this.rgba(0.85);
        g.beginPath();
        g.roundRect(x, y - 3.5, bw, 2, 1);
        g.fill();
      }
    }

    g.fillStyle = this.rgba(this.dark ? 0.18 : 0.14);
    g.fillRect(0, base, w, 1);

    const head = this.head;
    if (head >= this.a && head < this.b) {
      const mx = (head - this.a) * step;
      g.fillStyle = this.rgba(1);
      g.fillRect(mx - 0.75, 4, 1.5, base - 4);
      g.beginPath();
      g.arc(mx, 4, 4, 0, Math.PI * 2);
      g.fill();
    }
  }

  drawBars(g, unit, a, b, step, base, H, round) {
    const bins = this.bins[unit];
    const of = this.binOf[unit];
    const vmax = this.vmax[unit];
    const out = [];
    for (let j = of[a]; j <= of[b - 1]; j++) {
      const bin = bins[j];
      const x0 = Math.round((bin.i0 - a) * step);
      const x1 = Math.round((bin.i1 - a) * step);
      const gap = x1 - x0 > 8 ? 2 : x1 - x0 > 3 ? 1 : 0;
      const bw = Math.max(1, x1 - x0 - gap);
      let y = base;
      if (bin.v > 0) {
        const total = Math.max(1.5, Math.sqrt(bin.v / vmax) * H);
        const r = round && bw >= 3 ? Math.min(3, bw / 2, total / 2) : 0;
        if (r) {
          g.save();
          g.beginPath();
          g.roundRect(x0, base - total, bw, total, [r, r, 0, 0]);
          g.clip();
        }
        for (const s of bin.segs) {
          const sh = (s.v / bin.v) * total;
          if (sh < 0.25) continue;
          g.fillStyle = this.color(s.dn, this.hazard);
          g.fillRect(x0, y - sh - 0.5, bw, sh + 0.5);
          y -= sh;
        }
        if (r) g.restore();
        y = base - total;
      }
      out.push({ bin, x: x0, bw, y });
    }
    return out;
  }

  drawTicks(g, step, top, base) {
    const pxPerMonth = step * 30.4;
    const every = pxPerMonth > 34 ? 1 : pxPerMonth > 12 ? 3 : 12;
    g.font = `600 11px ${FONT}`;
    g.textBaseline = 'top';
    for (let i = this.a; i < this.b; i++) {
      const d = this.days[i];
      if (!d.endsWith('-01')) continue;
      const m = +d.slice(5, 7) - 1;
      if (m % every) continue;
      const x = Math.round((i - this.a) * step);
      const jan = m === 0;
      g.fillStyle = this.rgba(jan ? 0.14 : 0.06);
      g.fillRect(x, top - 2, 1, base - top + 8);
      g.fillStyle = this.rgba(jan ? 0.85 : 0.45);
      g.font = `${jan ? 700 : 600} 11px ${FONT}`;
      g.fillText(jan || every === 12 ? d.slice(0, 4) : MONTHS[m], x + 4, base + 6);
    }
  }

  drawOverview() {
    const g = prep(this.overview);
    if (!g) return;
    const { w, h } = g;
    const n = this.days.length;
    if (!n || !this.bins) return;
    const H = h - 6;
    const step = w / n;
    this.drawBars(g, unitFor(step), 0, n, step, h - 3, H, false);

    g.font = `600 10px ${FONT}`;
    g.textBaseline = 'top';
    this.days.forEach((d, i) => {
      if (!d.endsWith('-01-01')) return;
      const x = Math.round(i * step);
      g.fillStyle = this.rgba(0.12);
      g.fillRect(x, 0, 1, h);
      g.lineWidth = 3;
      g.strokeStyle = `rgba(${this.page},0.9)`;
      g.strokeText(d.slice(0, 4), x + 4, 2);
      g.fillStyle = this.rgba(0.55);
      g.fillText(d.slice(0, 4), x + 4, 2);
    });

    const xa = Math.round(this.a * step);
    const xb = Math.round(this.b * step);
    g.fillStyle = `rgba(${this.page},0.72)`;
    g.fillRect(0, 0, xa, h);
    g.fillRect(xb, 0, w - xb, h);
    g.strokeStyle = this.rgba(0.9);
    g.lineWidth = 1.5;
    g.beginPath();
    g.roundRect(xa + 0.75, 0.75, Math.max(3, xb - xa - 1.5), h - 1.5, 6);
    g.stroke();
    g.fillStyle = this.rgba(0.9);
    for (const x of [xa + 0.75, xb - 0.75]) {
      g.beginPath();
      g.roundRect(x - 2, h / 2 - 7, 4, 14, 2);
      g.fill();
    }
    g.fillStyle = this.rgba(0.9);
    g.fillRect(this.head * step - 0.5, 3, 1, h - 6);
  }

  describe(i) {
    const unit = this.unit;
    const bin = this.binAt(i, unit);
    if (!bin) return { title: '', body: '' };
    const top = bin.maxDn ? dnLabel(bin.maxDn, this.hazard) + (bin.sig ? ' + sig' : '') : 'No risk area';
    const body = `${top} · ${bin.reports.toLocaleString()} reports`;
    if (unit === 'day') return { title: fmt(this.days[i], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }), body };
    const first = this.days[bin.i0];
    const title = unit === 'week' ? `Week of ${fmt(first, { month: 'short', day: 'numeric', year: 'numeric' })}` : fmt(first, { month: 'long', year: 'numeric' });
    const note = bin.v ? `Click for the biggest day, ${fmt(this.days[this.snap(i)], { weekday: 'short', month: 'short', day: 'numeric' })}` : '';
    return { title, body, note };
  }
}

function weight(dn, hazard) {
  const r = Math.max(0, dnRank(dn, hazard));
  return SEVERITY ** (hazard === 'cat' && r === 0 ? -1 : r);
}

const unitFor = (pxPerDay) => (pxPerDay >= DAY_PX ? 'day' : pxPerDay * 7 >= WEEK_PX ? 'week' : 'month');

const fmt = (day, opts) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });

function prep(c) {
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (!w || !h) return null;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.w = w;
  g.h = h;
  return g;
}
