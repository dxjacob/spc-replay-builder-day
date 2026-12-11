/* global d3 */
// SPC Outlook Replay, puck direction. The map is one canvas (relief, outlook,
// reports) on a plane tilted back with CSS perspective; labels and report
// hit-testing use the same projection, so they stay crisp and upright.
import { outlookDay, reportsDay, timeline as loadTimeline, live } from '../src/api.js';
import { LEVELS, HAZARDS, dnLabel } from '../src/colors.js';
import { Timeline } from './timeline.js';

// Open zoomed in to about six weeks (far enough to play hour by hour) and
// playing. With no #day/hazard in the link: spring 2025, Overall.
const DEFAULT_DAY = '2025-03-12';
const DEFAULT_HAZARD = 'cat';
const DEFAULT_WINDOW = ['2025-03-04', '2025-04-15'];
// Playback speed by how zoomed in the detail strip is (px per day there).
const INTRA_PX = 26; // from here up, playback runs through each day, 12Z to 12Z
const SEC_PER_DAY = 1; // ...at this pace
const MID_PX = 10; // between the two: MID_DAYS_PER_SEC
const MID_DAYS_PER_SEC = 15;
const FAST_PX_PER_SEC = 107; // zoomed out, the playhead crosses the strip at this screen speed
const SW = 1000, SH = 620; // plane size, CSS px before scaling
const TILT = 36; // degrees back
const PERSPECTIVE = 1800;
const MAX_ZOOM = 3;

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const mq = matchMedia('(prefers-color-scheme: dark)');
const state = { day: DEFAULT_DAY, hazard: DEFAULT_HAZARD, playing: false, theme: 'auto', t: null, frac: 1 };
try { state.theme = localStorage.getItem('spc-theme') || 'auto'; } catch {}
let opening = true;
readHash();
const isDark = () => root.dataset.mode === 'dark';

// ---- colours ---------------------------------------------------------------

const RAMP = {
  light: ['#53b464', '#b27b4a', '#f4cc3c', '#ee5452', '#de5cde', '#9a5ee4', '#3f7fe2'],
  dark: ['#34e07a', '#e0873a', '#ffe14d', '#ff4757', '#ff4fd8', '#a55cff', '#4da3ff'],
};
const CATC = {
  light: { 2: '#c4e8c9', 3: '#72c17f', 4: '#f6d65c', 5: '#f6a24f', 6: '#eb5a5a', 8: '#e07ee0' },
  dark: { 2: '#2f6a49', 3: '#24b863', 4: '#ffe14d', 5: '#ff9a3d', 6: '#ff4757', 8: '#ff4fd8' },
};
const OFF = { torn: 0, wind: 1, hail: 1 };
const REP = { light: { torn: '#ff3b30', wind: '#007aff', hail: '#1f9e45' }, dark: { torn: '#ff453a', wind: '#409cff', hail: '#30d158' } };
const NONE = { light: 'rgba(120,120,128,.3)', dark: 'rgba(120,120,128,.4)' };
const CAT_NAME = { 2: 'Thunder', 3: 'Marginal', 4: 'Slight', 5: 'Enhanced', 6: 'Moderate', 8: 'High' };
function color(dn, hz, m = root.dataset.mode) {
  const levels = LEVELS[hz];
  let i = -1;
  levels.forEach((l, k) => dn >= l && (i = k));
  if (i < 0) return NONE[m];
  return hz === 'cat' ? CATC[m][levels[i]] : RAMP[m][i + OFF[hz]];
}

// ---- geometry: projection, relief --------------------------------------------

const [conus, reliefImg] = await Promise.all([
  fetch(new URL('geo/conus.json', import.meta.url)).then((r) => r.json()),
  new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = new URL('geo/relief.jpg', import.meta.url).href; }),
]);
const proj = d3.geoConicEqualArea().parallels([29.5, 45.5]).rotate([96, 0])
  .fitExtent([[6, 6], [SW - 6, SH - 6]], { type: 'Feature', geometry: conus.outline });

// Hillshade resampled into the projection, built in slices after first paint.
const LW = 2000, LH = 1240;
const shade = new Uint8ClampedArray(LW * LH).fill(128);
let shadeReady = false;
const landCache = {};
function buildShade() {
  const c = document.createElement('canvas');
  c.width = reliefImg.width; c.height = reliefImg.height;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(reliefImg, 0, 0);
  const src = g.getImageData(0, 0, c.width, c.height).data, RW = c.width, RH = c.height;
  let y = 0;
  const slice = () => {
    const end = Math.min(LH, y + 120);
    for (; y < end; y++) for (let x = 0; x < LW; x++) {
      const ll = proj.invert([(x + 0.5) * SW / LW, (y + 0.5) * SH / LH]);
      if (!ll) continue;
      const rx = (ll[0] + 126) / 0.02, ry = (50 - ll[1]) / 0.02;
      if (rx < 0 || ry < 0 || rx >= RW - 1 || ry >= RH - 1) continue;
      shade[y * LW + x] = src[((ry | 0) * RW + (rx | 0)) * 4];
    }
    if (y < LH) setTimeout(slice, 0);
    else { shadeReady = true; for (const k in landCache) delete landCache[k]; paint(); }
  };
  slice();
}
function land(m) {
  if (landCache[m]) return landCache[m];
  const c = document.createElement('canvas'); c.width = LW; c.height = LH;
  const g = c.getContext('2d'), id = g.createImageData(LW, LH), px = id.data;
  const base = m === 'dark' ? [52, 52, 56] : [229, 227, 222], amt = m === 'dark' ? 0.5 : 0.72;
  for (let i = 0; i < LW * LH; i++) {
    const d = (shade[i] - 128) * amt;
    px[i * 4] = base[0] + d; px[i * 4 + 1] = base[1] + d; px[i * 4 + 2] = base[2] + d * 1.05; px[i * 4 + 3] = 255;
  }
  g.putImageData(id, 0, 0);
  landCache[m] = c;
  return c;
}
const hatchCache = {};
function hatch(g, m) {
  if (!hatchCache[m]) {
    const c = document.createElement('canvas'); c.width = c.height = 12;
    const h = c.getContext('2d'); h.strokeStyle = m === 'dark' ? 'rgba(255,255,255,.65)' : 'rgba(0,0,0,.55)'; h.lineWidth = 1.6;
    h.beginPath(); h.moveTo(-3, 15); h.lineTo(15, -3); h.moveTo(-3, 3); h.lineTo(3, -3); h.moveTo(9, 15); h.lineTo(15, 9); h.stroke();
    hatchCache[m] = c;
  }
  return g.createPattern(hatchCache[m], 'repeat');
}

// ---- view: tilt, zoom, pan ---------------------------------------------------------

const stage = $('stage'), plane = $('plane'), cv = $('map'), rcv = $('reports'), labelsEl = $('labels');
const view = { W: 0, H: 0, fit: 1, zoom: 1, px: 0, py: 0, ox: 0, oy: 0 };
const T = (TILT * Math.PI) / 180;
// A phone on its side: the title and controls make a column on the left (see
// puck.css) and the map is fitted to the space right of it.
const sideways = matchMedia('(max-height: 500px) and (orientation: landscape)');

function layout() {
  view.W = stage.clientWidth; view.H = stage.clientHeight;
  if (!view.W) return;
  const side = sideways.matches ? document.querySelector('.title').getBoundingClientRect().right - stage.getBoundingClientRect().left + 8 : 0;
  const w = view.W - side;
  view.ox = side / 2;
  // On a narrow screen the map takes nearly the full width; elsewhere it keeps a margin.
  view.fit = Math.min((w * (w < 640 ? 0.98 : 0.94)) / SW, (view.H * 0.8) / (SH * Math.cos(T)));
  view.oy = view.H * 0.05;
  measureLabels();
  apply();
  resizeCanvas();
}
function apply() {
  clampPan();
  plane.style.transform = `translate(${view.px + view.ox}px,${view.py + view.oy}px) scale(${view.fit * view.zoom}) rotateX(${TILT}deg)`;
  stage.classList.toggle('zoomed', view.zoom > 1.01);
  placeLabels();
}
function clampPan() {
  const mx = (view.W * (view.zoom - 1)) / 2, my = (view.H * (view.zoom - 1)) / 2;
  view.px = Math.max(-mx, Math.min(mx, view.px));
  view.py = Math.max(-my, Math.min(my, view.py));
}
/** Plane coordinates (0..SW, 0..SH) to stage pixels, through the tilt and perspective. */
function toScreen(x, y) {
  const s = view.fit * view.zoom, u = x - SW / 2, v = y - SH / 2;
  const X = view.W / 2 + view.px + view.ox + s * u;
  const Y = view.H / 2 + view.py + view.oy + s * v * Math.cos(T);
  const f = PERSPECTIVE / (PERSPECTIVE - s * v * Math.sin(T));
  return [view.W / 2 + (X - view.W / 2) * f, view.H / 2 + (Y - view.H / 2) * f];
}
function zoomBy(f, cx = 0, cy = 0) {
  const z0 = view.zoom;
  view.zoom = Math.max(1, Math.min(MAX_ZOOM, z0 * f));
  const r = view.zoom / z0;
  view.px = cx - (cx - view.px - view.ox) * r - view.ox;
  view.py = cy - (cy - view.py - view.oy) * r - view.oy;
  apply();
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(resizeCanvas, 140);
}
let zoomTimer;

// Canvas resolution follows the zoom so the map stays sharp.
function resizeCanvas() {
  const dpr = devicePixelRatio || 1;
  const k = Math.min(4096 / SW, Math.max(1.5, view.fit * view.zoom * dpr * 1.1));
  const w = Math.round(SW * k), h = Math.round(SH * k);
  if (cv.width !== w || cv.height !== h) { cv.width = rcv.width = w; cv.height = rcv.height = h; paint(); }
}

// Mouse: hover a report for its details, wheel or the buttons to zoom, drag to
// pan once zoomed in. Touch: tap a report, pinch to zoom, one finger to pan.
{
  const down = new Map(); // pointers pressed on the map
  let drag = null, pinch = null, tap = null;
  const fromCentre = (x, y) => { const r = stage.getBoundingClientRect(); return [x - r.left - r.width / 2, y - r.top - r.height / 2]; };
  const two = () => {
    const [a, b] = [...down.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const startDrag = (x, y) => { drag = view.zoom > 1.01 ? { x, y } : null; stage.classList.toggle('drag', !!drag); };
  stage.addEventListener('pointerdown', (e) => {
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    stage.setPointerCapture(e.pointerId);
    tap = down.size === 1 && e.pointerType !== 'mouse' ? { x: e.clientX, y: e.clientY, t: e.timeStamp } : null;
    if (down.size === 2) { pinch = two(); drag = null; tap = null; tip.hidden = true; }
    else if (down.size === 1) startDrag(e.clientX, e.clientY);
  });
  stage.addEventListener('pointermove', (e) => {
    const p = down.get(e.pointerId);
    if (!p) return hoverReport(e); // a mouse or pen hovering
    p.x = e.clientX; p.y = e.clientY;
    if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10) tap = null;
    if (pinch && down.size >= 2) {
      const n = two();
      view.px += n.x - pinch.x; view.py += n.y - pinch.y;
      zoomBy(n.d / pinch.d, ...fromCentre(n.x, n.y));
      pinch = n;
    } else if (drag) {
      view.px += e.clientX - drag.x; view.py += e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      apply(); tip.hidden = true;
    } else if (e.pointerType === 'mouse') hoverReport(e);
  });
  const up = (e) => {
    if (!down.delete(e.pointerId)) return;
    if (e.type === 'pointerup' && tap && e.timeStamp - tap.t < 500) hoverReport(e, true); // a tap: that report's details, or none
    tap = null;
    if (down.size < 2) pinch = null;
    if (down.size === 1) { const [p] = down.values(); startDrag(p.x, p.y); } // the finger still down keeps panning
    else if (!down.size) { drag = null; stage.classList.remove('drag'); }
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  stage.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && (tip.hidden = true)); // a lifted finger "leaves" too
  stage.addEventListener('gesturestart', (e) => e.preventDefault()); // Safari: a pinch on the map is not a page zoom
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.003)), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
  }, { passive: false });
  stage.addEventListener('dblclick', () => { view.zoom = 1; view.px = view.py = 0; apply(); resizeCanvas(); });
  $('zoom-in').onclick = () => zoomBy(1.35);
  $('zoom-out').onclick = () => zoomBy(1 / 1.35);
  new ResizeObserver(layout).observe(stage);
}

// ---- painting ----------------------------------------------------------------------

let day = { outlook: { features: [] }, reports: { features: [] } };

function paint() {
  paintBase();
  paintReports();
}

function paintBase() {
  const m = root.dataset.mode, hz = state.hazard, g = cv.getContext('2d'), k = cv.width / SW;
  g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height); g.setTransform(k, 0, 0, k, 0, 0);
  const p = d3.geoPath(proj, g);
  g.save(); g.beginPath(); p(conus.outline); g.clip();
  g.drawImage(land(m), 0, 0, SW, SH);

  const feats = day.outlook.features.filter((f) => !f.properties.sig).sort((a, b) => (a.properties.rank ?? a.properties.dn) - (b.properties.rank ?? b.properties.dn));
  if (feats.length) {
    // Levels drawn opaque on their own canvas (higher over lower), then laid
    // on the relief: multiplied in light, translucent in dark.
    const off = document.createElement('canvas'); off.width = cv.width; off.height = cv.height;
    const og = off.getContext('2d'); og.setTransform(k, 0, 0, k, 0, 0);
    const op = d3.geoPath(proj, og);
    for (const f of feats) {
      og.beginPath(); op(f.geometry);
      og.fillStyle = color(+f.properties.dn, hz, m);
      og.globalAlpha = hz === 'cat' && +f.properties.dn === 2 ? 0.55 : 1;
      og.fill();
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (m === 'light') { g.globalCompositeOperation = 'multiply'; g.globalAlpha = 0.85; } else g.globalAlpha = 0.62;
    g.drawImage(off, 0, 0);
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.setTransform(k, 0, 0, k, 0, 0);
    g.lineJoin = 'round';
    for (const f of feats) {
      g.beginPath(); p(f.geometry);
      g.lineWidth = 1.4 / Math.sqrt(view.zoom);
      g.strokeStyle = color(+f.properties.dn, hz, m);
      g.stroke();
    }
  }
  for (const f of day.outlook.features.filter((x) => x.properties.sig)) {
    g.beginPath(); p(f.geometry);
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = hatch(g, m); g.fill(); g.restore();
    g.setLineDash([5, 4]); g.lineWidth = 1.2; g.strokeStyle = m === 'dark' ? 'rgba(255,255,255,.85)' : 'rgba(0,0,0,.7)'; g.stroke(); g.setLineDash([]);
  }
  g.beginPath(); p(conus.borders);
  g.lineWidth = 0.7 / Math.sqrt(view.zoom);
  g.strokeStyle = m === 'dark' ? 'rgba(235,235,245,.2)' : 'rgba(60,60,67,.3)'; g.stroke();
  g.restore();
  g.beginPath(); p(conus.outline); g.lineWidth = 0.9 / Math.sqrt(view.zoom);
  g.strokeStyle = m === 'dark' ? 'rgba(235,235,245,.2)' : 'rgba(60,60,67,.3)'; g.stroke();

}

// Reports on their own canvas, so the day can play out without repainting the
// map. With state.frac < 1 only reports up to that point of the day show, and
// the newest ones flash.
const ORDER = { wind: 0, hail: 1, torn: 2 };
// A whole day's reports arrive in time order over INTRO_SPREAD ms, each with a ring.
const INTRO_SPREAD = 450, INTRO_RING = 520;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let intro = 0, introRaf = 0;
function startIntro() {
  cancelAnimationFrame(introRaf);
  if (reduceMotion || state.frac < 1) { intro = 0; return; }
  intro = performance.now();
  const step = () => {
    if (performance.now() - intro >= INTRO_SPREAD + INTRO_RING) { intro = 0; paintReports(); return; }
    paintReports();
    introRaf = requestAnimationFrame(step);
  };
  introRaf = requestAnimationFrame(step);
}
function ring(g, pt, r0, c, u) { // u: 0..1 through the ring's life
  g.beginPath(); g.arc(pt[0], pt[1], r0 * (1.6 + u * 7), 0, 7);
  g.globalAlpha = 1 - u; g.lineWidth = 1.4 / Math.sqrt(view.zoom); g.strokeStyle = c; g.stroke(); g.globalAlpha = 1;
}
function paintReports() {
  const m = root.dataset.mode, g = rcv.getContext('2d'), k = rcv.width / SW;
  g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, rcv.width, rcv.height); g.setTransform(k, 0, 0, k, 0, 0);
  const r0 = 2.9 / Math.sqrt(view.zoom), now = state.frac * 1440, partial = state.frac < 1;
  const clock = performance.now(), arriving = intro && !partial;
  screenReports = [];
  for (const f of day.sorted ?? []) {
    const pr = f.properties;
    if (partial && pr._m > now) continue;
    const pt = f._pt; if (!pt) continue;
    const big = pr.kind === 'torn' && +pr.mag >= 2, c = REP[m][pr.kind];
    if (arriving) {
      const age = clock - (intro + (Math.min(1440, Math.max(0, pr._m)) / 1440) * INTRO_SPREAD);
      if (age < 0) continue;
      if (age < INTRO_RING) ring(g, pt, r0, c, age / INTRO_RING);
    }
    const age = now - pr._m;
    const life = (1440 * INTRO_RING) / 1000 / SEC_PER_DAY; // the ring's life in minutes of the day
    if (partial && state.playing && age < life) ring(g, pt, r0, c, age / life);
    g.beginPath(); g.arc(pt[0], pt[1], big ? r0 * 1.5 : r0, 0, 7);
    g.fillStyle = c; g.fill();
    g.lineWidth = 0.9 / Math.sqrt(view.zoom); g.strokeStyle = m === 'dark' ? 'rgba(0,0,0,.6)' : 'rgba(255,255,255,.95)'; g.stroke();
    screenReports.push({ pt, f });
  }
}

// ---- labels and report tooltips -------------------------------------------------------

const CITIES = [['Dallas', -96.8, 32.78], ['Houston', -95.37, 29.76], ['New Orleans', -90.07, 29.95], ['Jackson', -90.18, 32.3], ['Memphis', -90.05, 35.15],
  ['Oklahoma City', -97.52, 35.47], ['Kansas City', -94.58, 39.1], ['Chicago', -87.63, 41.88], ['Atlanta', -84.39, 33.75], ['Denver', -104.99, 39.74],
  ['Minneapolis', -93.27, 44.98], ['Nashville', -86.78, 36.16], ['Omaha', -95.94, 41.26], ['New York', -74.0, 40.71], ['Washington', -77.04, 38.9],
  ['Birmingham', -86.8, 33.52], ['Little Rock', -92.29, 34.75], ['St. Louis', -90.2, 38.63], ['San Antonio', -98.49, 29.42], ['Phoenix', -112.07, 33.45],
  ['Los Angeles', -118.24, 34.05], ['Seattle', -122.33, 47.61], ['Salt Lake City', -111.89, 40.76], ['Charlotte', -80.84, 35.23], ['Miami', -80.19, 25.76]];
const SMALL = new Set(['Birmingham', 'Little Rock', 'St. Louis', 'San Antonio', 'Charlotte', 'Jackson', 'Omaha']);
labelsEl.innerHTML = CITIES.map(([n]) => `<span class="label">${n}</span>`).join('');
const cityPts = CITIES.map(([, lon, lat]) => proj([lon, lat]));
let labelW = [];
/** Label widths, measured on each layout (phones use a smaller size). */
function measureLabels() {
  labelW = [...labelsEl.children].map((el) => { el.style.display = ''; return el.offsetWidth; });
}
/** In list order, each name goes right of its dot, else left of it, else is left
    out: never over another name or off the edge, which on a phone hides a few. */
function placeLabels() {
  const els = labelsEl.children, placed = [];
  const free = (b) => b[0] >= 2 && b[2] <= view.W - 2 && b[1] >= 0 && b[3] <= view.H
    && !placed.some((p) => b[0] < p[2] + 4 && p[0] < b[2] + 4 && b[1] < p[3] && p[1] < b[3]);
  cityPts.forEach(([x, y], i) => {
    const el = els[i], w = labelW[i];
    const [sx, sy] = toScreen(x, y);
    const right = [sx - 2.5, sy - 8, sx - 2.5 + w, sy + 6];
    const left = [sx + 2.5 - w, sy - 8, sx + 2.5, sy + 6];
    const box = !SMALL.has(CITIES[i][0]) || view.zoom > 1.6 ? [right, left].find(free) : null;
    el.style.display = box ? '' : 'none';
    if (!box) return;
    placed.push(box);
    el.classList.toggle('left', box === left);
    el.style.transform = `translate(${box[0].toFixed(1)}px,${(sy - 9).toFixed(1)}px)`;
  });
}

let screenReports = [];
const tip = $('map-tip');
const fmtMag = (kind, mag) => {
  if (kind === 'torn') return mag == null || mag < 0 ? 'Tornado EFU' : `Tornado EF${mag}`;
  if (mag == null) return kind === 'hail' ? 'Hail' : 'Wind';
  return kind === 'hail' ? `${Number(mag).toFixed(2)}″ hail` : `${mag} kt wind`;
};
const fmtLocal = (ts) => new Date(ts).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
function hoverReport(e, tapped = false) {
  const r = stage.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
  let best = null, bd = tapped ? 24 ** 2 : 100; // a fingertip gets a wider reach
  for (const s of screenReports) {
    const [sx, sy] = toScreen(s.pt[0], s.pt[1]);
    const d = (sx - mx) ** 2 + (sy - my) ** 2;
    if (d < bd) { bd = d; best = s; }
  }
  if (!best) { tip.hidden = true; return; }
  const p = best.f.properties, hz = state.hazard;
  const mag = p.mag === '' || p.mag == null ? null : p.mag;
  const lvl = hz === 'cat' ? +p.cat : +p.p;
  const where = lvl ? `in ${hz === 'cat' ? CAT_NAME[lvl] ?? lvl : `${lvl}%`} area` : 'outside risk';
  const hurt = [+p.inj ? `${p.inj} injured` : '', +p.fat ? `${p.fat} killed` : ''].filter(Boolean).join(', ');
  tip.innerHTML = `<b>${fmtMag(p.kind, mag)}</b> · ${p.st ?? ''}<br><span class="muted">${p.ts ? fmtLocal(p.ts) : ''} · ${where}${hurt ? ` · ${hurt}` : ''}</span>`;
  tip.hidden = false;
  // Beside a pointer, above a finger (so the finger doesn't cover it); always on screen.
  const w = tip.offsetWidth, h = tip.offsetHeight;
  const x = tapped ? mx - w / 2 : mx + 14;
  const y = tapped ? (my - h - 22 >= 8 ? my - h - 22 : my + 26) : my + 14;
  tip.style.left = `${Math.max(8, Math.min(x, r.width - w - 8))}px`;
  tip.style.top = `${Math.max(8, Math.min(y, r.height - h - 8))}px`;
}

// ---- panels ---------------------------------------------------------------------------

const fmtDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const NOUN = { torn: 'tornado reports', wind: 'wind reports', hail: 'hail reports', cat: 'storm reports' };

function renderPanels() {
  const hz = state.hazard, m = root.dataset.mode;
  const feats = day.outlook.features;
  const probs = feats.filter((f) => !f.properties.sig).map((f) => +f.properties.dn);
  const hasSig = feats.some((f) => f.properties.sig);
  const max = probs.length ? Math.max(...probs) : 0;
  const reps = day.reports.features, n = reps.length;
  const inside = reps.filter((f) => (hz === 'cat' ? +f.properties.cat >= 3 : +f.properties.p >= 5)).length;
  const lbl = (dn) => (hz === 'cat' ? CAT_NAME[dn] : dnLabel(dn, hz));
  const pct = n ? Math.round((inside / n) * 100) : 0;
  $('sub').innerHTML = `${max ? `<b>${lbl(max)}${hasSig ? ' sig' : ''}</b> highest` : 'No risk area'} · <b>${n.toLocaleString()}</b> ${NOUN[hz]}${n ? ` · <b>${pct}%</b> inside ${hz === 'cat' ? 'Marginal+' : '5%+'}` : ''}`;
  const present = new Set(probs);
  const kinds = hz === 'cat' ? ['torn', 'wind', 'hail'] : [hz];
  const has = new Set(reps.map((f) => f.properties.kind));
  $('legend').innerHTML = '<strong>Forecast</strong>'
    + LEVELS[hz].map((l) => `<span class="${present.has(l) ? 'on' : ''}"><i style="--c:${color(l, hz, m)}"></i>${hz === 'cat' ? dnLabel(l, hz) : `${l}%`}</span>`).join('')
    + (hz === 'cat' ? '' : `<span class="${hasSig ? 'on' : ''}"><i class="hatch"></i>Sig</span>`)
    + '<em class="sep"></em><strong>Reports</strong>'
    + kinds.map((k) => `<span class="${has.has(k) ? 'on' : ''}"><b class="dot" style="--c:${REP[m][k]}"></b>${KIND[k]}</span>`).join('');
}
const KIND = { torn: 'Tornado', wind: 'Wind', hail: 'Hail' };
// On a phone the clock sits above the legend, whose height varies with the day.
new ResizeObserver(() => root.style.setProperty('--legend-h', `${$('legend').offsetHeight}px`)).observe($('legend'));


function renderRange() {
  const [a, b] = tl.range?.() ?? [];
  if (!a) return;
  const f = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  $('range').textContent = f(a) === f(b) ? f(a) : `${f(a)} – ${f(b)}`;
  $('pace').textContent = pace() === 'intra' ? 'Plays hour by hour' : '';
}

function notice(msg) { $('notice').textContent = msg ?? ''; $('notice').hidden = !msg; }

// ---- loading days ------------------------------------------------------------------------

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const fetchDay = (d, hz) => Promise.all([outlookDay(d, hz), reportsDay(d, hz)]);
let token = 0;

async function show() {
  const my = ++token;
  const { day: d, hazard } = state;
  $('date').textContent = fmtDate(d);
  $('year').textContent = d.slice(0, 4);
  const i = tl.days.indexOf(d);
  if (i >= 0) tl.setIndex(i);
  setHash();
  try {
    const [outlook, reports] = await fetchDay(d, hazard);
    if (my !== token) return;
    const t12 = Date.parse(`${d}T12:00:00Z`);
    for (const f of reports.features) {
      f.properties._m = f.properties.ts ? (Date.parse(f.properties.ts) - t12) / 60000 : 0;
      f._pt ??= proj(f.geometry.coordinates);
    }
    const sorted = [...reports.features].sort((a, b) => ORDER[a.properties.kind] - ORDER[b.properties.kind] || a.properties._m - b.properties._m);
    day = { outlook, reports, sorted };
    if (state.frac >= 1 && !reduceMotion) intro = performance.now(); // hide the dots until the intro draws them
    paint();
    startIntro();
    updateClock();
    renderPanels();
    notice(null);
  } catch (err) {
    console.error(err);
    if (my === token) notice(`Could not load ${d}: ${err.message}`);
  }
}

function go(d) {
  if (tl.days.length) {
    if (d < tl.days[0]) d = tl.days[0];
    if (d > tl.days.at(-1)) d = tl.days.at(-1);
  }
  if (d === state.day) return;
  state.day = d;
  show();
}

async function setHazard(h) {
  if (!HAZARDS.includes(h)) return;
  state.hazard = h;
  for (const b of $('hazard').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.h === h));
  show();
  try {
    const rows = await loadTimeline(h);
    if (state.hazard !== h) return;
    tl.setData(rows, h);
    const i = tl.days.indexOf(state.day);
    if (opening) {
      opening = false;
      let [a, b] = DEFAULT_WINDOW.map((d) => tl.days.indexOf(d));
      if (i >= 0 && (i < a || i > b)) { const w = b - a; a = Math.max(0, i - 8); b = a + w; } // a linked day: the same span around it
      if (a >= 0 && b > a) tl.setWindow(a, b + 1);
      if (i >= 0) tl.setIndex(i);
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) setPlaying(true);
    } else if (i >= 0) tl.setIndex(i);
  } catch (err) {
    console.error(err);
  }
}

function setHash() {
  const h = `#${state.day}/${state.hazard}`;
  if (location.hash !== h) history.replaceState(null, '', h);
}
function readHash() {
  const m = location.hash.match(/^#(\d{4}-\d{2}-\d{2})(?:\/(torn|wind|hail|cat))?/);
  if (!m) return;
  state.day = m[1];
  if (m[2]) state.hazard = m[2];
}

// ---- playback -----------------------------------------------------------------------------

// Time runs continuously: state.t is a position in days along the timeline
// (day index + fraction), so the playhead glides at any zoom. Zoomed in far
// enough, the fraction is the time of day and reports appear as they happened.
const pace = () => (tl.pxPerDay() >= INTRA_PX ? 'intra' : tl.pxPerDay() >= MID_PX ? 'mid' : 'fast');
const loaded = new Set();
function ready(d) {
  const key = `${d}/${state.hazard}`;
  if (loaded.has(key)) return true;
  fetchDay(d, state.hazard).then(() => loaded.add(key), () => {});
  return false;
}
let raf = 0, last = 0, inflight = false;
function setPlaying(on) {
  state.playing = on;
  $('play').classList.toggle('on', on);
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
  cancelAnimationFrame(raf);
  if (on) {
    const i = tl.days.indexOf(state.day);
    if (i < 0) return setPlaying(false);
    loaded.add(`${state.day}/${state.hazard}`);
    const resume = state.t != null && Math.floor(state.t) === i && state.frac < 1;
    if (!resume) state.t = i < tl.a || i >= tl.b ? tl.a : i + (pace() === 'intra' ? 0 : 0.5); // off-screen: start the loop at the window's start
    last = performance.now();
    raf = requestAnimationFrame(frame);
  } else {
    paintReports();
  }
}
function frame(now) {
  if (!state.playing) return;
  const dt = Math.max(0, Math.min(0.1, (now - last) / 1000)); // a frame can be stamped before play was pressed
  last = now;
  const p = pace();
  let t = state.t + dt * (p === 'intra' ? 1 / SEC_PER_DAY : p === 'mid' ? MID_DAYS_PER_SEC : Math.max(MID_DAYS_PER_SEC, FAST_PX_PER_SEC / tl.pxPerDay()));
  // Loop inside the window on screen: past its end, start again at its start.
  if (t >= tl.b || t < tl.a || t >= tl.days.length) t = tl.a;
  let i = Math.floor(t);
  if (tl.days[i] !== state.day && p !== 'intra') {
    // Too fast to load every day: the map follows the playhead one load at a time.
    if (!inflight) { inflight = true; state.day = tl.days[i]; show().finally(() => (inflight = false)); }
    if (p === 'mid') for (let k = 1; k <= 6 && tl.days[i + k]; k++) ready(tl.days[i + k]);
  } else if (tl.days[i] !== state.day) {
    if (ready(tl.days[i])) { state.day = tl.days[i]; show(); }
    else { t = state.t; i = Math.floor(t); } // hold until the next day loads
    for (let k = 1; k <= 4 && tl.days[i + k]; k++) ready(tl.days[i + k]);
    ready(tl.days[tl.a]); // the loop comes back here
  }
  const was = state.frac;
  state.t = t;
  state.frac = p === 'intra' ? t - i : 1;
  tl.setTime(t);
  if (state.frac < 1 || was < 1) { paintReports(); updateClock(); }
  raf = requestAnimationFrame(frame);
}
/** Back to whole days: a pick or a key shows the full day. */
function wholeDay() {
  state.t = null;
  state.frac = 1;
  tl.setTime(null);
  paintReports();
  updateClock();
}
function updateClock() {
  const c = $('clock');
  if (state.frac >= 1) { c.hidden = true; return; }
  const at = new Date(Date.parse(`${state.day}T12:00:00Z`) + state.frac * 864e5);
  const tz = { timeZone: 'America/Chicago' };
  c.firstElementChild.textContent = at.toLocaleTimeString('en-US', { ...tz, hour: 'numeric', minute: '2-digit' });
  const shown = screenReports.length, n = day.reports.features.length;
  c.lastElementChild.textContent = `${at.toLocaleTimeString('en-US', { ...tz, timeZoneName: 'short' }).split(' ').pop()} · ${shown} of ${n} reports so far`;
  c.hidden = false;
}

// ---- theme ------------------------------------------------------------------------------------

const ICON = {
  auto: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/></svg>',
  light: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="currentColor"/><g stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/></g></svg>',
  dark: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 10.2A6 6 0 0 1 5.8 2.5a6 6 0 1 0 7.7 7.7z" fill="currentColor"/></svg>',
};
function applyTheme() {
  root.dataset.mode = state.theme === 'dark' || (state.theme === 'auto' && mq.matches) ? 'dark' : 'light';
  $('theme').innerHTML = ICON[state.theme];
  $('theme').setAttribute('aria-label', `Theme: ${state.theme}`);
  document.querySelector('meta[name="color-scheme"]').content = root.dataset.mode;
  tl.setTheme(isDark());
  paint();
  renderPanels();
}
$('theme').onclick = () => {
  state.theme = { auto: 'light', light: 'dark', dark: 'auto' }[state.theme];
  try { localStorage.setItem('spc-theme', state.theme); } catch {}
  applyTheme();
};
mq.addEventListener('change', () => state.theme === 'auto' && applyTheme());

// ---- wiring ---------------------------------------------------------------------------------

const tlTip = $('tl-tip');
const tl = new Timeline($('timeline'), {
  color: (dn, hz) => color(dn, hz),
  onPick: (i) => { if (state.playing) setPlaying(false); wholeDay(); go(tl.days[i]); },
  onHover: (i, e) => {
    if (i == null) return (tlTip.hidden = true);
    const { title, body, note } = tl.describe(i);
    tlTip.innerHTML = `<b>${title}</b><br><span class="muted">${body}${note ? `<br>${note}` : ''}</span>`;
    const box = $('timeline').getBoundingClientRect();
    tlTip.hidden = false;
    const half = Math.min(tlTip.offsetWidth / 2 + 4, box.width / 2); // centred on the pointer, kept on screen
    tlTip.style.left = `${Math.min(Math.max(e.clientX - box.left, half), box.width - half)}px`;
  },
});
tl.onDraw = renderRange;

$('hazard').addEventListener('click', (e) => { const b = e.target.closest('button[data-h]'); if (b) setHazard(b.dataset.h); });
$('play').addEventListener('click', () => setPlaying(!state.playing));
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea')) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault(); setPlaying(false); wholeDay();
    go(addDays(state.day, (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 7 : 1)));
  } else if (e.key === ' ') { e.preventDefault(); setPlaying(!state.playing); }
  else if (e.key.length === 1 && 'twho'.includes(e.key)) setHazard({ t: 'torn', w: 'wind', h: 'hail', o: 'cat' }[e.key]);
  else if (e.key === '+' || e.key === '=') zoomBy(1.35);
  else if (e.key === '-') zoomBy(1 / 1.35);
});
window.addEventListener('hashchange', () => {
  const { day: d, hazard } = state;
  setPlaying(false); wholeDay();
  readHash();
  if (state.hazard !== hazard) setHazard(state.hazard);
  else if (state.day !== d) show();
});

applyTheme();
layout();
if (!live) notice('Sample data: no Supabase project configured');
setHazard(state.hazard);
requestAnimationFrame(() => setTimeout(buildShade, 50));
