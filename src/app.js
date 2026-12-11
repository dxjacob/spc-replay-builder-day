// SPC Outlook Replay: the map, the floating cards and the playback loop.
import { outlookDay, reportsDay, season, live } from './api.js';
import { Timeline } from './timeline.js';
import { LEVELS, REPORT_COLOR, HAZARD_NAME, dnColor } from './colors.js';

const YEAR = 2024;
const DEFAULT_DAY = '2024-12-28';
const HAZARDS = ['torn', 'wind', 'hail'];
const STEP_MS = 400;
const FADE_MS = 350;
const STYLES = [
  'https://tiles.openfreemap.org/styles/positron',
  'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
];

const DAYS = Array.from({ length: 366 }, (_, i) =>
  new Date(Date.UTC(YEAR, 0, 1) + i * 864e5).toISOString().slice(0, 10),
);

const $ = (id) => document.getElementById(id);
const state = { index: DAYS.indexOf(DEFAULT_DAY), hazard: 'torn', playing: false, seasonRows: [] };
readHash();

// ---- map ------------------------------------------------------------------

async function pickStyle() {
  for (const url of STYLES) {
    try {
      const res = await fetch(url);
      if (res.ok) return url;
    } catch {}
  }
  return STYLES[1];
}

const map = new maplibregl.Map({
  container: 'map',
  style: await pickStyle(),
  center: [-96, 38],
  zoom: 3.6,
  minZoom: 2.5,
  maxZoom: 10,
  attributionControl: { compact: true },
  dragRotate: false,
  pitchWithRotate: false,
});
map.touchZoomRotate.disableRotation();

let slot = 'a'; // the slot currently shown; the other one is loaded and faded in
const SLOTS = ['a', 'b'];
const OPACITY = { fill: 0.55, line: 0.9, sig: 0.85, sigline: 0.9 };

function hatchImage() {
  const s = 16;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(0,0,0,0.85)';
  g.lineWidth = 2;
  g.beginPath();
  for (const o of [-s, 0, s]) {
    g.moveTo(o, s);
    g.lineTo(o + s, 0);
  }
  g.stroke();
  return g.getImageData(0, 0, s, s);
}

function muteBasemap() {
  for (const layer of map.getStyle().layers) {
    if (layer.type === 'symbol') {
      if (/poi|housenum|transport|road|highway/i.test(layer.id)) map.setLayoutProperty(layer.id, 'visibility', 'none');
      else map.setPaintProperty(layer.id, 'text-opacity', 0.75);
    }
    if (layer.type === 'line' && /road|highway|rail|transport/i.test(layer.id)) {
      map.setLayoutProperty(layer.id, 'visibility', 'none');
    }
  }
}

function addLayers() {
  muteBasemap();
  map.addImage('hatch', hatchImage(), { pixelRatio: 2 });
  const beforeId = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  const t = { duration: FADE_MS, delay: 0 };
  const notSig = ['!', ['to-boolean', ['get', 'sig']]];
  const isSig = ['to-boolean', ['get', 'sig']];
  for (const s of SLOTS) {
    map.addSource(`ol-${s}`, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({
      id: `ol-${s}-fill`, type: 'fill', source: `ol-${s}`, filter: notSig,
      layout: { 'fill-sort-key': ['to-number', ['get', 'rank']] },
      paint: { 'fill-color': ['get', 'fill'], 'fill-opacity': 0, 'fill-opacity-transition': t },
    }, beforeId);
    map.addLayer({
      id: `ol-${s}-line`, type: 'line', source: `ol-${s}`, filter: notSig,
      layout: { 'line-join': 'round', 'line-sort-key': ['to-number', ['get', 'rank']] },
      paint: { 'line-color': ['get', 'stroke'], 'line-width': 1.25, 'line-opacity': 0, 'line-opacity-transition': t },
    }, beforeId);
    map.addLayer({
      id: `ol-${s}-sig`, type: 'fill', source: `ol-${s}`, filter: isSig,
      paint: { 'fill-pattern': 'hatch', 'fill-opacity': 0, 'fill-opacity-transition': t },
    }, beforeId);
    map.addLayer({
      id: `ol-${s}-sigline`, type: 'line', source: `ol-${s}`, filter: isSig,
      layout: { 'line-join': 'round' },
      paint: { 'line-color': '#000', 'line-width': 1.5, 'line-dasharray': [3, 2], 'line-opacity': 0, 'line-opacity-transition': t },
    }, beforeId);
  }
  map.addSource('reports', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'reports',
    type: 'circle',
    source: 'reports',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 3, 8, 6],
      'circle-color': ['match', ['get', 'kind'], 'torn', REPORT_COLOR.torn, 'wind', REPORT_COLOR.wind, REPORT_COLOR.hail],
      'circle-stroke-color': '#fff',
      'circle-stroke-width': 1,
      'circle-opacity': 0.95,
      'circle-opacity-transition': { duration: 200, delay: 0 },
    },
  });
}

function setSlotOpacity(s, on) {
  map.setPaintProperty(`ol-${s}-fill`, 'fill-opacity', on ? OPACITY.fill : 0);
  map.setPaintProperty(`ol-${s}-line`, 'line-opacity', on ? OPACITY.line : 0);
  map.setPaintProperty(`ol-${s}-sig`, 'fill-opacity', on ? OPACITY.sig : 0);
  map.setPaintProperty(`ol-${s}-sigline`, 'line-opacity', on ? OPACITY.sigline : 0);
}

// Crossfade: load the new day into the hidden slot, then fade it in over the old.
function showOutlook(fc) {
  const next = slot === 'a' ? 'b' : 'a';
  const sorted = { ...fc, features: [...fc.features].sort((x, y) => (x.properties.rank ?? 0) - (y.properties.rank ?? 0)) };
  map.getSource(`ol-${next}`).setData(sorted);
  // Keep the new slot above the old one so it fades in on top.
  const before = map.getStyle().layers.find((l) => l.type === 'symbol' && !l.id.startsWith('ol-'))?.id;
  for (const k of ['fill', 'line', 'sig', 'sigline']) map.moveLayer(`ol-${next}-${k}`, before);
  map.moveLayer('reports');
  requestAnimationFrame(() => {
    setSlotOpacity(next, true);
    setSlotOpacity(slot, false);
    slot = next;
  });
}

// ---- report tooltips --------------------------------------------------------

const tip = $('map-tip');
function fmtCST(ts) {
  const d = new Date(new Date(ts).getTime() - 6 * 3600e3);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })} ${hh}:${mm} CST`;
}
function fmtMag(kind, mag) {
  if (kind === 'torn') return mag == null || mag < 0 ? 'EFU' : `EF${mag}`;
  if (mag == null) return 'n/a';
  return kind === 'hail' ? `${Number(mag).toFixed(2)}″ hail` : `${mag} kt`;
}

map.on('mousemove', 'reports', (e) => {
  const f = e.features[0];
  if (!f) return;
  const p = f.properties;
  map.getCanvas().style.cursor = 'default';
  const extra = [+p.inj ? `${p.inj} inj` : '', +p.fat ? `${p.fat} fat` : ''].filter(Boolean).join(', ');
  tip.innerHTML = `<b>${fmtMag(p.kind, p.mag === 'null' ? null : p.mag)}</b> · ${p.st ?? ''}<br><span class="muted">${fmtCST(p.ts)}${
    +p.p ? ` · in ${p.p}% area` : ''
  }${extra ? ` · ${extra}` : ''}</span>`;
  tip.style.left = `${e.point.x + 12}px`;
  tip.style.top = `${e.point.y + 12}px`;
  tip.hidden = false;
});
map.on('mouseleave', 'reports', () => {
  tip.hidden = true;
  map.getCanvas().style.cursor = '';
});

// ---- UI -----------------------------------------------------------------------

const fmtDate = (day) =>
  new Date(`${day}T12:00:00Z`)
    .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
    .replace(/, (\d{4})$/, ' $1');

function renderLegend(present = new Set(), hasSig = false) {
  const h = state.hazard;
  const rows = LEVELS[h]
    .map((l) => `<li class="${present.has(l) ? '' : 'off'}"><span class="sw" style="background:${dnColor(l, h)}"></span>${l}%</li>`)
    .join('');
  $('legend').innerHTML = `<h2>${HAZARD_NAME[h]} probability</h2><ul>${rows}
    <li class="${hasSig ? '' : 'off'}"><span class="sw sig"></span>Significant</li>
    <li><span class="sw dot" style="background:${REPORT_COLOR[h]}"></span>Reports</li></ul>`;
}

function renderStats(outlook, reports) {
  const probs = outlook.features.filter((f) => !f.properties.sig).map((f) => +f.properties.dn);
  const hasSig = outlook.features.some((f) => f.properties.sig);
  const max = probs.length ? Math.max(...probs) : 0;
  const n = reports.features.length;
  const inside = reports.features.filter((f) => +f.properties.p >= 5).length;
  $('s-reports').textContent = n.toLocaleString();
  $('s-max').textContent = max ? `${max}%${hasSig ? '+' : ''}` : '–';
  $('s-max').style.color = max ? darken(dnColor(max, state.hazard)) : '';
  $('s-inside').textContent = n ? `${Math.round((inside / n) * 100)}%` : '–';
  renderLegend(new Set(probs), hasSig);
}

// Readable text colour for the light SPC fills (yellow, pink).
function darken(hex) {
  const n = parseInt(hex.slice(1), 16);
  const f = 0.7;
  return `rgb(${((n >> 16) & 255) * f | 0},${((n >> 8) & 255) * f | 0},${(n & 255) * f | 0})`;
}

function setHash() {
  const h = `#${DAYS[state.index]}/${state.hazard}`;
  if (location.hash !== h) history.replaceState(null, '', h);
}

function readHash() {
  const m = location.hash.match(/^#(\d{4}-\d{2}-\d{2})(?:\/(torn|wind|hail))?/);
  if (!m) return;
  const i = DAYS.indexOf(m[1]);
  if (i >= 0) state.index = i;
  if (m[2]) state.hazard = m[2];
}

function notice(msg) {
  $('notice').textContent = msg ?? '';
  $('notice').hidden = !msg;
}

// ---- loading a day -------------------------------------------------------------

let token = 0;
const fetchDay = (day, hazard) => Promise.all([outlookDay(day, hazard), reportsDay(day, hazard)]);

async function show() {
  const my = ++token;
  const day = DAYS[state.index];
  const hazard = state.hazard;
  $('date').textContent = fmtDate(day);
  timeline.setIndex(state.index);
  setHash();
  try {
    const [outlook, reports] = await fetchDay(day, hazard);
    if (my !== token) return;
    await mapReady;
    showOutlook(outlook);
    map.getSource('reports').setData(reports);
    renderStats(outlook, reports);
    notice(null);
  } catch (err) {
    console.error(err);
    if (my === token) notice(`Could not load ${day}: ${err.message}`);
  }
}

function prefetch(from, n = 3) {
  for (let k = 1; k <= n; k++) {
    const i = from + k;
    if (i < DAYS.length) fetchDay(DAYS[i], state.hazard).catch(() => {});
  }
}

function go(i) {
  i = Math.max(0, Math.min(DAYS.length - 1, i));
  if (i === state.index && token) return;
  state.index = i;
  show();
}

async function setHazard(h) {
  if (!HAZARDS.includes(h)) return;
  state.hazard = h;
  for (const b of $('hazard').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.h === h));
  renderLegend();
  show();
  try {
    const rows = await season(h, YEAR);
    if (state.hazard === h) timeline.setSeries(rows, h);
  } catch (err) {
    console.error(err);
  }
}

// ---- playback ---------------------------------------------------------------------

let timer = null;
function setPlaying(on) {
  state.playing = on;
  $('play').classList.toggle('on', on);
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
  clearTimeout(timer);
  if (on) {
    if (state.index >= DAYS.length - 1) go(0);
    tick();
  }
}
async function tick() {
  if (!state.playing) return;
  prefetch(state.index, 4);
  const started = performance.now();
  const next = state.index + 1;
  if (next >= DAYS.length) return setPlaying(false);
  await fetchDay(DAYS[next], state.hazard).catch(() => {});
  if (!state.playing) return;
  const wait = Math.max(0, STEP_MS - (performance.now() - started));
  timer = setTimeout(() => {
    if (!state.playing) return;
    go(next);
    tick();
  }, wait);
}

// ---- wiring -------------------------------------------------------------------------

const tlTip = $('tl-tip');
const timeline = new Timeline($('timeline'), {
  days: DAYS,
  onPick: (i) => {
    if (state.playing) setPlaying(false);
    go(i);
  },
  onHover: (i, e) => {
    if (i == null) return (tlTip.hidden = true);
    const r = timeline.series.get(DAYS[i]);
    tlTip.innerHTML = `<b>${fmtDate(DAYS[i])}</b><br><span class="muted">${r?.reports ?? 0} reports${
      r?.max_dn ? ` · ${r.max_dn}%${r.sig ? ' sig' : ''}` : ''
    }</span>`;
    const band = $('timeline').closest('.band').getBoundingClientRect();
    tlTip.style.left = `${e.clientX - band.left}px`;
    tlTip.hidden = false;
  },
});

$('hazard').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-h]');
  if (b) setHazard(b.dataset.h);
});
$('play').addEventListener('click', () => setPlaying(!state.playing));

window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea')) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault();
    setPlaying(false);
    go(state.index + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 7 : 1));
  } else if (e.key === ' ') {
    e.preventDefault();
    setPlaying(!state.playing);
  } else if (e.key === 't' || e.key === 'w' || e.key === 'h') {
    setHazard({ t: 'torn', w: 'wind', h: 'hail' }[e.key]);
  }
});

window.addEventListener('hashchange', () => {
  const { index, hazard } = state;
  readHash();
  if (state.hazard !== hazard) setHazard(state.hazard);
  else if (state.index !== index) show();
});

const mapReady = new Promise((resolve) => map.on('load', () => (addLayers(), resolve())));

if (!live) notice('Sample data (no Supabase configured): only Dec 28 has an outlook');
setHazard(state.hazard);
