// SPC Outlook Replay: the map, the floating panels and the playback loop.
import { outlookDay, reportsDay, timeline as loadTimeline, live } from './api.js';
import { Timeline } from './timeline.js';
import { LEVELS, HAZARDS, HAZARD_NAME, REPORT_COLOR, dnColor, dnLabel, catName } from './colors.js';

const DEFAULT_DAY = '2024-12-28';
const STEP_MS = 400;
const FADE_MS = 380;
const STYLES = [
  'https://tiles.openfreemap.org/styles/dark',
  'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
];

const $ = (id) => document.getElementById(id);
const state = { day: DEFAULT_DAY, hazard: 'torn', playing: false };
readHash();

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

// ---- map ------------------------------------------------------------------

const map = new maplibregl.Map({
  container: 'map',
  style: STYLES[0],
  center: [-96, 38.5],
  zoom: 3.6,
  minZoom: 2.5,
  maxZoom: 10,
  attributionControl: { compact: true },
  dragRotate: false,
  pitchWithRotate: false,
});
map.touchZoomRotate.disableRotation();
// Fall back to the second basemap if the first one fails to load.
map.once('error', () => !map.isStyleLoaded() && map.setStyle(STYLES[1]));
// The basemap style references a few sprite icons we don't use; give it blanks.
map.on('styleimagemissing', (e) => map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) }));

let slot = 'a'; // the slot on screen; the other one takes the next day and fades in
const SLOTS = ['a', 'b'];
const PARTS = {
  glow: ['line-opacity', 0.45],
  fill: ['fill-opacity', 0.3],
  line: ['line-opacity', 1],
  sig: ['fill-opacity', 0.9],
  sigline: ['line-opacity', 0.95],
};

function hatchImage() {
  const s = 14;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(8,10,18,0.9)';
  g.lineWidth = 2.5;
  g.beginPath();
  for (const o of [-s, 0, s]) {
    g.moveTo(o, s);
    g.lineTo(o + s, 0);
  }
  g.stroke();
  return g.getImageData(0, 0, s, s);
}

// Quieten the basemap: no roads, POIs or road labels; softer place labels.
function muteBasemap() {
  for (const layer of map.getStyle().layers) {
    const id = layer.id;
    if (/poi|housenum|road|highway|transport|rail|aeroway|bridge|tunnel|building|water_name|place_(other|suburb|village|town)/i.test(id)) {
      map.setLayoutProperty(id, 'visibility', 'none');
    } else if (layer.type === 'symbol') {
      map.setPaintProperty(id, 'text-opacity', /state|country/.test(id) ? 0.35 : 0.55);
    }
  }
}

function firstLabelLayer() {
  return map.getStyle().layers.find((l) => l.type === 'symbol' && map.getLayoutProperty(l.id, 'visibility') !== 'none')?.id;
}

function addLayers() {
  muteBasemap();
  map.addImage('hatch', hatchImage(), { pixelRatio: 2 });
  const before = firstLabelLayer();
  const t = { duration: FADE_MS, delay: 0 };
  const notSig = ['!', ['to-boolean', ['get', 'sig']]];
  const isSig = ['to-boolean', ['get', 'sig']];
  const rank = ['to-number', ['get', 'rank']];
  for (const s of SLOTS) {
    const src = `ol-${s}`;
    map.addSource(src, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({
      id: `${src}-glow`, type: 'line', source: src, filter: notSig,
      layout: { 'line-join': 'round', 'line-sort-key': rank },
      paint: { 'line-color': ['get', 'c'], 'line-width': 7, 'line-blur': 6, 'line-opacity': 0, 'line-opacity-transition': t },
    }, before);
    map.addLayer({
      id: `${src}-fill`, type: 'fill', source: src, filter: notSig,
      layout: { 'fill-sort-key': rank },
      paint: { 'fill-color': ['get', 'f'], 'fill-opacity': 0, 'fill-opacity-transition': t },
    }, before);
    map.addLayer({
      id: `${src}-line`, type: 'line', source: src, filter: notSig,
      layout: { 'line-join': 'round', 'line-sort-key': rank },
      paint: { 'line-color': ['get', 'c'], 'line-width': 1.6, 'line-opacity': 0, 'line-opacity-transition': t },
    }, before);
    map.addLayer({
      id: `${src}-sig`, type: 'fill', source: src, filter: isSig,
      paint: { 'fill-pattern': 'hatch', 'fill-opacity': 0, 'fill-opacity-transition': t },
    }, before);
    map.addLayer({
      id: `${src}-sigline`, type: 'line', source: src, filter: isSig,
      layout: { 'line-join': 'round' },
      paint: { 'line-color': '#fff', 'line-width': 1.4, 'line-dasharray': [3, 2], 'line-opacity': 0, 'line-opacity-transition': t },
    }, before);
  }
  map.addSource('reports', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'reports',
    type: 'circle',
    source: 'reports',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 2.8, 8, 6],
      'circle-color': ['match', ['get', 'kind'], 'torn', REPORT_COLOR.torn, 'wind', REPORT_COLOR.wind, REPORT_COLOR.hail],
      'circle-stroke-color': 'rgba(10,12,20,0.9)',
      'circle-stroke-width': 1,
    },
  });
}

function setSlotOpacity(s, on) {
  for (const [part, [prop, v]] of Object.entries(PARTS)) map.setPaintProperty(`ol-${s}-${part}`, prop, on ? v : 0);
}

// Crossfade: load the new day into the hidden slot, then fade it in over the old.
function showOutlook(fc, hazard) {
  const next = slot === 'a' ? 'b' : 'a';
  const features = fc.features
    .map((f) => {
      const c = dnColor(+f.properties.dn, hazard);
      // General thunder covers half the country: keep its fill faint.
      const f2 = hazard === 'cat' && +f.properties.dn === 2 ? `${c}55` : c;
      return { ...f, properties: { ...f.properties, c, f: f2 } };
    })
    .sort((x, y) => (x.properties.rank ?? 0) - (y.properties.rank ?? 0));
  map.getSource(`ol-${next}`).setData({ type: 'FeatureCollection', features });
  const before = map.getLayer('ol-a-glow') ? firstLabelLayer() : undefined;
  for (const part of Object.keys(PARTS)) map.moveLayer(`ol-${next}-${part}`, before);
  requestAnimationFrame(() => {
    setSlotOpacity(next, true);
    setSlotOpacity(slot, false);
    slot = next;
  });
}

// ---- report tooltips --------------------------------------------------------

const tip = $('map-tip');
function fmtCST(ts) {
  const d = new Date(Date.parse(ts) - 6 * 3600e3);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}, ${hh}:${mm} CST`;
}
function fmtMag(kind, mag) {
  if (kind === 'torn') return mag == null || mag < 0 ? 'Tornado EFU' : `Tornado EF${mag}`;
  if (mag == null) return kind === 'hail' ? 'Hail' : 'Wind';
  return kind === 'hail' ? `${Number(mag).toFixed(2)}″ hail` : `${mag} kt wind`;
}

map.on('mousemove', 'reports', (e) => {
  const p = e.features[0]?.properties;
  if (!p) return;
  map.getCanvas().style.cursor = 'default';
  const mag = p.mag === 'null' || p.mag === '' ? null : p.mag;
  const where = state.hazard === 'cat' ? (+p.cat ? `in ${LEVELS.cat[p.cat - 1] ? dnLabel(LEVELS.cat[p.cat - 1], 'cat') : ''}` : 'outside risk') : +p.p ? `in ${p.p}% area` : 'outside risk';
  const extra = [+p.inj ? `${p.inj} injured` : '', +p.fat ? `${p.fat} killed` : ''].filter(Boolean).join(', ');
  tip.innerHTML = `<b>${fmtMag(p.kind, mag)}</b> · ${p.st ?? ''}<br><span class="muted">${fmtCST(p.ts)} · ${where}${extra ? ` · ${extra}` : ''}</span>`;
  tip.style.left = `${e.point.x + 14}px`;
  tip.style.top = `${e.point.y + 14}px`;
  tip.hidden = false;
});
map.on('mouseleave', 'reports', () => {
  tip.hidden = true;
  map.getCanvas().style.cursor = '';
});

// ---- panels -------------------------------------------------------------------

const fmtDate = (day) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

function renderLegend(present = new Set(), hasSig = false) {
  const h = state.hazard;
  const rows = [...LEVELS[h]]
    .reverse()
    .map(
      (l) =>
        `<li class="${present.has(l) ? 'on' : ''}"><i style="--c:${dnColor(l, h)}"></i><span>${dnLabel(l, h)}</span>${
          h === 'cat' ? `<em>${catName(l)}</em>` : ''
        }</li>`,
    )
    .join('');
  const sig = h === 'cat' ? '' : `<li class="${hasSig ? 'on' : ''}"><i class="hatch"></i><span>Sig</span><em>EF2+ / 65 kt / 2″</em></li>`;
  $('legend').innerHTML = `<h2>${h === 'cat' ? 'Risk' : 'Probability'}</h2><ul>${rows}${sig}</ul>`;
}

function renderStats(outlook, reports) {
  const h = state.hazard;
  const probs = outlook.features.filter((f) => !f.properties.sig).map((f) => +f.properties.dn);
  const hasSig = outlook.features.some((f) => f.properties.sig);
  const max = probs.length ? Math.max(...probs) : 0;
  const n = reports.features.length;
  const inside = reports.features.filter((f) => (h === 'cat' ? +f.properties.cat >= 3 : +f.properties.p >= 5)).length;
  $('s-reports').textContent = n.toLocaleString();
  $('s-max').textContent = max ? dnLabel(max, h) + (hasSig ? ' sig' : '') : 'None';
  $('s-max').style.color = max ? dnColor(max, h) : '';
  $('s-inside').textContent = n ? `${Math.round((inside / n) * 100)}%` : '–';
  $('s-inside-label').textContent = h === 'cat' ? 'in SLGT or higher' : 'inside 5%+';
  renderLegend(new Set(probs), hasSig);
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

function notice(msg) {
  $('notice').textContent = msg ?? '';
  $('notice').hidden = !msg;
}

// ---- loading a day -------------------------------------------------------------

let token = 0;
const fetchDay = (day, hazard) => Promise.all([outlookDay(day, hazard), reportsDay(day, hazard)]);

async function show() {
  const my = ++token;
  const { day, hazard } = state;
  const [y] = day.split('-');
  $('date').textContent = fmtDate(day);
  $('year').textContent = y;
  const i = tl.days.indexOf(day);
  if (i >= 0) tl.setIndex(i);
  setHash();
  try {
    const [outlook, reports] = await fetchDay(day, hazard);
    if (my !== token) return;
    await mapReady;
    showOutlook(outlook, hazard);
    map.getSource('reports').setData(reports);
    renderStats(outlook, reports);
    notice(null);
  } catch (err) {
    console.error(err);
    if (my === token) notice(`Could not load ${day}: ${err.message}`);
  }
}

function prefetch(day, n) {
  for (let k = 1; k <= n; k++) fetchDay(addDays(day, k), state.hazard).catch(() => {});
}

function go(day) {
  if (tl.days.length) {
    if (day < tl.days[0]) day = tl.days[0];
    if (day > tl.days.at(-1)) day = tl.days.at(-1);
  }
  if (day === state.day) return;
  state.day = day;
  show();
}

async function setHazard(h) {
  if (!HAZARDS.includes(h)) return;
  state.hazard = h;
  for (const b of $('hazard').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.h === h));
  document.body.dataset.hazard = h;
  renderLegend();
  show();
  try {
    const rows = await loadTimeline(h);
    if (state.hazard !== h) return;
    tl.setData(rows, h);
    const i = tl.days.indexOf(state.day);
    if (i >= 0) tl.setIndex(i);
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
  if (on) tick();
}
async function tick() {
  if (!state.playing) return;
  const started = performance.now();
  const next = addDays(state.day, 1);
  if (tl.days.length && next > tl.days.at(-1)) return setPlaying(false);
  prefetch(state.day, 4);
  await fetchDay(next, state.hazard).catch(() => {});
  if (!state.playing) return;
  timer = setTimeout(() => {
    if (!state.playing) return;
    go(next);
    tick();
  }, Math.max(0, STEP_MS - (performance.now() - started)));
}

// ---- wiring -------------------------------------------------------------------------

const tlTip = $('tl-tip');
const tl = new Timeline($('timeline'), {
  onPick: (i) => {
    if (state.playing) setPlaying(false);
    go(tl.days[i]);
  },
  onHover: (i, e) => {
    if (i == null) return (tlTip.hidden = true);
    const { title, body, note } = tl.describe(i);
    tlTip.innerHTML = `<b>${title}</b><br><span class="muted">${body}${note ? `<br>${note}` : ''}</span>`;
    const box = $('timeline').getBoundingClientRect();
    tlTip.style.left = `${Math.min(Math.max(e.clientX - box.left, 80), box.width - 80)}px`;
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
    go(addDays(state.day, (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 7 : 1)));
  } else if (e.key === ' ') {
    e.preventDefault();
    setPlaying(!state.playing);
  } else if ('twho'.includes(e.key) && e.key.length === 1) {
    setHazard({ t: 'torn', w: 'wind', h: 'hail', o: 'cat' }[e.key]);
  }
});

window.addEventListener('hashchange', () => {
  const { day, hazard } = state;
  readHash();
  if (state.hazard !== hazard) setHazard(state.hazard);
  else if (state.day !== day) show();
});

const mapReady = new Promise((resolve) => map.on('load', () => (addLayers(), resolve())));

if (!live) notice('Sample data: no Supabase project configured');
setHazard(state.hazard);
