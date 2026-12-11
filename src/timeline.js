// Two-level timeline of SPC intensity.
//  - detail: one stacked bar per day for the days in the window. Segments are
//    the risk levels (lowest at the bottom); heights use sqrt(area) so small
//    high-end areas stay visible. A faint tick above each bar marks reports.
//  - overview: the whole archive, with a brush (drag to move, drag its edges
//    to resize, click elsewhere to jump) that sets the detail window.
// Click or drag on the detail strip calls onPick(index).
import { dnColor, dnLabel } from './colors.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MIN_WINDOW = 21;
const EDGE = 7; // px grab zone of a brush edge
const INK = 'rgba(235,240,255,';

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
    this.max = 1;
    for (const r of rows) this.max = Math.max(this.max, total(r));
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
      this.onPick(at(e));
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.days.length) return;
      const i = at(e);
      if (dragging) this.onPick(i);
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
    if (!n) return;
    const top = 12; // report lane
    const axis = 18;
    const H = h - top - axis;
    const step = w / n;
    const scale = (km2) => (Math.sqrt(km2) / Math.sqrt(this.max)) * H;

    // Baseline and month/year grid.
    g.fillStyle = INK + '0.08)';
    g.fillRect(0, top + H, w, 1);
    this.drawTicks(g, step, top + H, axis);

    // One bar per day; when days are thinner than a pixel, keep the day with
    // the most risk area in each column.
    const gap = step > 4 ? 1 : 0;
    for (const [i, x, bw] of columns(this.a, this.b, step, (i) => total(this.rows[i]))) {
      const r = this.rows[i];
      const lv = r.levels ?? [];
      const hs = lv.map((l) => scale(l.km2));
      const base = top + H;
      for (let k = 0; k < lv.length; k++) {
        const y0 = hs[0] - hs[k];
        const y1 = hs[0] - (hs[k + 1] ?? 0);
        if (y1 - y0 < 0.25) continue;
        g.fillStyle = dnColor(lv[k].dn, this.hazard);
        g.fillRect(x, base - y1, Math.max(1, bw - gap), y1 - y0);
      }
      if (r.sig && hs.length) {
        g.fillStyle = '#fff';
        g.fillRect(x, base - hs[0] - 2, Math.max(1, bw - gap), 1.5);
      }
      if (r.reports > 0) {
        g.fillStyle = INK + Math.min(0.9, 0.2 + Math.log10(r.reports + 1) / 3).toFixed(2) + ')';
        const th = 2 + Math.min(6, Math.log10(r.reports + 1) * 2.5);
        g.fillRect(x + Math.max(0, bw - gap - 1.5) / 2, top - th - 2, Math.min(1.5, Math.max(1, bw - gap)), th);
      }
    }

    // Hover and current-day markers.
    if (this.hover != null && this.hover >= this.a && this.hover < this.b) {
      g.fillStyle = INK + '0.07)';
      g.fillRect((this.hover - this.a) * step, 0, Math.max(1, step), top + H);
    }
    if (this.index >= this.a && this.index < this.b) {
      const mx = (this.index - this.a + 0.5) * step;
      g.fillStyle = '#fff';
      g.shadowColor = 'rgba(255,255,255,0.7)';
      g.shadowBlur = 6;
      g.fillRect(Math.round(mx) - 1, 0, 2, top + H);
      g.shadowBlur = 0;
    }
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
    for (const [i, x, bw] of columns(0, n, step, (i) => total(this.rows[i]))) {
      const r = this.rows[i];
      const t = total(r);
      if (!t) continue;
      const bh = Math.max(1, (Math.sqrt(t) / Math.sqrt(this.max)) * H);
      g.fillStyle = dnColor(r.max_dn, this.hazard);
      g.globalAlpha = 0.85;
      g.fillRect(x, 2 + H - bh, Math.max(1, bw), bh);
    }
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

  /** Text for a hover tooltip. */
  describe(i) {
    const r = this.rows[i];
    if (!r) return '';
    const top = r.max_dn ? dnLabel(r.max_dn, this.hazard) + (r.sig ? ' + sig' : '') : 'no risk area';
    return `${top} · ${r.reports ?? 0} reports`;
  }
}

// ---- helpers -------------------------------------------------------------------

const total = (r) => (r?.levels?.[0]?.km2 ?? 0);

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

/** [index, x, width] per drawn column: every day, or the top day per pixel. */
function* columns(a, b, step, weight) {
  if (step >= 1) {
    for (let i = a; i < b; i++) yield [i, (i - a) * step, step];
    return;
  }
  let col = -1;
  let best = -1;
  let bestW = -1;
  for (let i = a; i < b; i++) {
    const c = Math.floor((i - a) * step);
    if (c !== col) {
      if (best >= 0) yield [best, col, 1];
      col = c;
      best = -1;
      bestW = -1;
    }
    const wt = weight(i);
    if (wt > bestW) (bestW = wt), (best = i);
  }
  if (best >= 0) yield [best, col, 1];
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}
