// Two-level timeline of SPC intensity.
//  - detail: stacked bars for the days in the window: one per day, or one per
//    week (Sun-Sat) / month once days get too thin to read. Segments are the
//    risk levels, lightest at the bottom. Each level's area is weighted by its
//    severity (SEVERITY x per step up the ladder) and the bar height is the
//    square root of the weighted total, so a small 30% area outweighs a large
//    2% one and quiet days stay visible. A faint tick above each bar marks reports.
//  - overview: the whole archive, with a brush (drag to move, drag its edges
//    to resize, click elsewhere to jump) that sets the detail window.
// Click or drag on the detail strip calls onPick(index); on a week or month
// bar that is the bar's biggest day.
import { dnColor, dnLabel, dnRank } from './colors.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MIN_WINDOW = 21;
const EDGE = 7; // px grab zone of a brush edge
const INK = 'rgba(235,240,255,';
const SEVERITY = 3; // weight of one level relative to the level below it
const DAY_PX = 4; // days narrower than this draw as weeks...
const WEEK_PX = 3; // ...and weeks narrower than this as months
const UNITS = ['day', 'week', 'month'];

export class Timeline {
  constructor(el, { onPick, onHover }) {
    this.onPick = onPick;
    this.onHover = onHover;
    this.rows = [];
    this.days = [];
    this.hazard = 'torn';
    this.index = 0;
    this.a = 0; // window start (inclusive index)
    this.b = 0; // window end (exclusive index)
    this.hover = null;

    this.detail = Object.assign(document.createElement('canvas'), { className: 'tl-detail' });
    this.overview = Object.assign(document.createElement('canvas'), { className: 'tl-overview' });
    el.append(this.detail, this.overview);
    const ro = new ResizeObserver(() => this.draw());
    ro.observe(this.detail);
    ro.observe(this.overview);
    this.bindDetail();
    this.bindOverview();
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

  /** Default window: the ~12 months up to the current day. */
  resetWindow() {
    const n = this.days.length;
    this.b = Math.min(n, this.index + 15);
    this.a = Math.max(0, this.b - 365);
    this.b = Math.min(n, this.a + 365);
  }

  /**
   * Bars for each unit: { i0, i1 (exclusive), segs: [{dn, v}] ascending, v (weighted
   * total), maxDn, sig, reports, peak (index of the biggest day) }. binOf[unit][i]
   * is the bar holding day i; vmax[unit] the tallest bar, which sets the scale.
   */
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
      week: (i) => Math.floor((Date.parse(`${this.days[i]}T00:00:00Z`) / 864e5 + 4) / 7), // 1970-01-01 was a Thursday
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

  /** The unit the detail strip draws at its current zoom. */
  get unit() {
    return unitFor(this.detail.clientWidth / Math.max(1, this.b - this.a));
  }

  binAt(i, unit = this.unit) {
    return this.bins?.[unit]?.[this.binOf[unit][i]];
  }

  /** The day a click on day i opens: itself, or the biggest day of its week or month bar. */
  snap(i) {
    const bin = this.binAt(i);
    if (!bin || !bin.v || bin === this.bins.day?.[i]) return i;
    return bin.peak >= this.a && bin.peak < this.b ? bin.peak : i;
  }

  setIndex(i) {
    this.index = i;
    // Keep the current day in view; when playing past the edge the window follows.
    const w = this.b - this.a;
    if (i < this.a || i >= this.b) {
      this.a = Math.max(0, Math.min(this.days.length - w, i - Math.round(w * 0.85)));
      this.b = this.a + w;
    }
    this.draw();
  }

  setWindow(a, b) {
    const n = this.days.length;
    let w = Math.max(MIN_WINDOW, Math.min(n, Math.round(b - a)));
    a = Math.max(0, Math.min(n - w, Math.round(a)));
    this.a = a;
    this.b = a + w;
    this.draw();
  }

  // ---- interaction -----------------------------------------------------------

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
    // Wheel / trackpad pinch zooms the window around the pointer.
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
    const mode = (x) => {
      const xa = px(this.a);
      const xb = px(this.b);
      if (Math.abs(x - xa) <= EDGE) return 'a';
      if (Math.abs(x - xb) <= EDGE) return 'b';
      if (x > xa && x < xb) return 'move';
      return null;
    };
    c.addEventListener('pointerdown', (e) => {
      if (!this.days.length) return;
      const x = xOf(e);
      let m = mode(x);
      if (!m) {
        // Jump: centre the window on the click, then keep dragging it.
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

  // ---- drawing -------------------------------------------------------------------

  draw() {
    this.drawDetail();
    this.drawOverview();
  }

  drawDetail() {
    const g = prep(this.detail);
    if (!g) return;
    const { w, h } = g;
    const n = this.b - this.a;
    if (!n || !this.bins) return;
    const top = 12; // report lane
    const axis = 18;
    const H = h - top - axis;
    const base = top + H;
    const step = w / n;
    const unit = unitFor(step);

    // Baseline and month/year grid.
    g.fillStyle = INK + '0.08)';
    g.fillRect(0, base, w, 1);
    this.drawTicks(g, step, base, axis);

    // Hover: the whole bar under the pointer.
    const hb = this.hover != null && this.hover >= this.a && this.hover < this.b ? this.binAt(this.hover, unit) : null;
    if (hb) {
      const x0 = Math.round((hb.i0 - this.a) * step);
      g.fillStyle = INK + '0.07)';
      g.fillRect(x0, 0, Math.max(1, Math.round((hb.i1 - this.a) * step) - x0), base);
    }

    for (const { bin, x, bw, y } of this.drawBars(g, unit, this.a, this.b, step, base, H)) {
      if (bin.sig && bin.v) {
        g.fillStyle = '#fff';
        g.fillRect(x, y - 2, bw, 1.5);
      }
      if (bin.reports > 0) {
        const r = bin.reports;
        g.fillStyle = INK + Math.min(0.9, 0.2 + Math.log10(r + 1) / 3).toFixed(2) + ')';
        const th = 2 + Math.min(6, Math.log10(r + 1) * 2.5);
        const tw = Math.min(bw, bw > 6 ? 2 : 1.5);
        g.fillRect(x + (bw - tw) / 2, top - th - 2, tw, th);
      }
    }

    // Current day.
    if (this.index >= this.a && this.index < this.b) {
      const mx = (this.index - this.a + 0.5) * step;
      g.fillStyle = '#fff';
      g.shadowColor = 'rgba(255,255,255,0.7)';
      g.shadowBlur = 6;
      g.fillRect(Math.round(mx) - 1, 0, 2, base);
      g.shadowBlur = 0;
    }
  }

  /**
   * Stacked bars for days [a, b) at `step` px per day, standing on `base`, the
   * tallest bar of the archive `H` px high. Returns each bar's geometry.
   */
  drawBars(g, unit, a, b, step, base, H) {
    const bins = this.bins[unit];
    const of = this.binOf[unit];
    const vmax = this.vmax[unit];
    const out = [];
    for (let j = of[a]; j <= of[b - 1]; j++) {
      const bin = bins[j];
      const x0 = Math.round((bin.i0 - a) * step);
      const x1 = Math.round((bin.i1 - a) * step);
      const gap = x1 - x0 > 10 ? 2 : x1 - x0 > 4 ? 1 : 0;
      const bw = Math.max(1, x1 - x0 - gap);
      let y = base;
      if (bin.v > 0) {
        const total = Math.max(1, Math.sqrt(bin.v / vmax) * H);
        for (const s of bin.segs) {
          const sh = (s.v / bin.v) * total;
          if (sh < 0.25) continue;
          g.fillStyle = dnColor(s.dn, this.hazard);
          g.fillRect(x0, y - sh, bw, sh);
          y -= sh;
        }
      }
      out.push({ bin, x: x0, bw, y });
    }
    return out;
  }

  drawTicks(g, step, y, axis) {
    const pxPerMonth = step * 30.4;
    const every = pxPerMonth > 34 ? 1 : pxPerMonth > 12 ? 3 : 12;
    g.font = '600 10px ui-sans-serif, system-ui, -apple-system, sans-serif';
    g.textBaseline = 'top';
    for (let i = this.a; i < this.b; i++) {
      const d = this.days[i];
      if (!d.endsWith('-01')) continue;
      const m = +d.slice(5, 7) - 1;
      if (m % every) continue;
      const x = (i - this.a) * step;
      const jan = m === 0;
      g.fillStyle = INK + (jan ? '0.16)' : '0.06)');
      g.fillRect(Math.round(x), 0, 1, y);
      g.fillStyle = INK + (jan ? '0.85)' : '0.5)');
      g.fillText(jan || every === 12 ? d.slice(0, 4) : MONTHS[m], x + 4, y + 5);
    }
  }

  drawOverview() {
    const g = prep(this.overview);
    if (!g) return;
    const { w, h } = g;
    const n = this.days.length;
    if (!n) return;
    const axis = 13;
    const H = h - axis - 2;
    const step = w / n;
    g.globalAlpha = 0.85;
    this.drawBars(g, unitFor(step), 0, n, step, 2 + H, H);
    g.globalAlpha = 1;

    // Year ticks.
    g.font = '600 9.5px ui-sans-serif, system-ui, -apple-system, sans-serif';
    g.textBaseline = 'top';
    this.days.forEach((d, i) => {
      if (!d.endsWith('-01-01')) return;
      const x = i * step;
      g.fillStyle = INK + '0.14)';
      g.fillRect(Math.round(x), 0, 1, h);
      g.fillStyle = INK + '0.55)';
      g.fillText(d.slice(0, 4), x + 4, H + 4);
    });

    // Brush: dim outside, outline inside.
    const xa = this.a * step;
    const xb = this.b * step;
    g.fillStyle = 'rgba(8,10,16,0.55)';
    g.fillRect(0, 0, xa, h);
    g.fillRect(xb, 0, w - xb, h);
    g.strokeStyle = INK + '0.9)';
    g.lineWidth = 1.25;
    roundRect(g, xa + 0.5, 0.5, Math.max(2, xb - xa - 1), h - 1, 4);
    g.stroke();
    g.fillStyle = '#fff';
    for (const x of [xa, xb]) roundRect(g, x - 2, h / 2 - 6, 4, 12, 2), g.fill();
    // Current day.
    g.fillStyle = '#fff';
    g.fillRect(Math.round(this.index * step), 0, 1, h);
  }

  /** Tooltip text for the bar holding day i: { title, body, note }. */
  describe(i) {
    const unit = this.unit;
    const bin = this.binAt(i, unit);
    if (!bin) return { title: '', body: '' };
    const top = bin.maxDn ? dnLabel(bin.maxDn, this.hazard) + (bin.sig ? ' + sig' : '') : 'no risk area';
    const body = `${top} · ${bin.reports.toLocaleString()} reports`;
    if (unit === 'day') return { title: fmt(this.days[i], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }), body };
    const first = this.days[bin.i0];
    const title = unit === 'week' ? `Week of ${fmt(first, { month: 'short', day: 'numeric', year: 'numeric' })}` : fmt(first, { month: 'long', year: 'numeric' });
    const note = bin.v ? `Click for the biggest day, ${fmt(this.days[this.snap(i)], { weekday: 'short', month: 'short', day: 'numeric' })}` : '';
    return { title, body, note };
  }
}

// ---- helpers -------------------------------------------------------------------

/**
 * Weight of a level's area: SEVERITY times the level below it. General thunder
 * (Overall TSTM) is not a severe risk, so it counts one step less again.
 */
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

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}
