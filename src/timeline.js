// The "storm curve": one bar per day of the year, height = report count
// (sqrt scale), colour = that day's max outlook probability. Click or drag to
// scrub; onPick(index) is called with the day index under the pointer.
import { dnColor } from './colors.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export class Timeline {
  constructor(el, { days, onPick, onHover }) {
    this.el = el;
    this.days = days; // ['2024-01-01', ...]
    this.onPick = onPick;
    this.onHover = onHover;
    this.series = new Map(); // day -> {max_dn, sig, reports}
    this.index = 0;
    this.hazard = 'torn';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'curve';
    this.ticks = document.createElement('div');
    this.ticks.className = 'ticks';
    el.append(this.canvas, this.ticks);
    this.buildTicks();

    new ResizeObserver(() => this.draw()).observe(this.canvas);

    let dragging = false;
    const at = (e) => {
      const r = this.canvas.getBoundingClientRect();
      const x = Math.min(Math.max(e.clientX - r.left, 0), r.width - 1);
      return Math.floor((x / r.width) * this.days.length);
    };
    this.canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      this.onPick(at(e));
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const i = at(e);
      if (dragging) this.onPick(i);
      this.hover = i;
      this.onHover?.(i, e);
      this.draw();
    });
    const end = () => (dragging = false);
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
    this.canvas.addEventListener('pointerleave', () => {
      this.hover = null;
      this.onHover?.(null);
      this.draw();
    });
  }

  buildTicks() {
    const n = this.days.length;
    this.ticks.innerHTML = '';
    this.days.forEach((d, i) => {
      if (d.endsWith('-01')) {
        const t = document.createElement('span');
        t.textContent = MONTHS[+d.slice(5, 7) - 1];
        t.style.left = `${(i / n) * 100}%`;
        this.ticks.append(t);
      }
    });
  }

  setSeries(rows, hazard) {
    this.hazard = hazard;
    this.series = new Map(rows.map((r) => [r.day, r]));
    this.draw();
  }

  setIndex(i) {
    this.index = i;
    this.draw();
  }

  draw() {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const n = this.days.length;
    const step = w / n;
    const bw = Math.max(1, step - (step > 3 ? 1 : 0.4));
    let max = 1;
    for (const r of this.series.values()) max = Math.max(max, r.reports || 0);
    const scale = (v) => (Math.sqrt(v) / Math.sqrt(max)) * (h - 6);

    // Month grid lines.
    g.fillStyle = 'rgba(60,60,67,0.08)';
    this.days.forEach((d, i) => d.endsWith('-01') && i && g.fillRect(Math.round(i * step), 0, 1, h));

    for (let i = 0; i < n; i++) {
      const r = this.series.get(this.days[i]);
      const x = i * step;
      const v = r?.reports || 0;
      const bh = v ? Math.max(3, scale(v)) : r?.max_dn ? 3 : 1.5;
      g.globalAlpha = this.hover === i ? 1 : 0.9;
      g.fillStyle = r && r.max_dn ? dnColor(r.max_dn, this.hazard) : 'rgba(60,60,67,0.22)';
      g.fillRect(x, h - bh, bw, bh);
    }
    g.globalAlpha = 1;

    // Current-day marker.
    const mx = this.index * step + bw / 2;
    g.fillStyle = '#1c1c1e';
    g.fillRect(Math.round(mx) - 1, 0, 2, h);
    g.beginPath();
    g.arc(mx, 3, 3.5, 0, Math.PI * 2);
    g.fill();
  }
}
