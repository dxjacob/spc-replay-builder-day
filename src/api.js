// Data layer: Supabase RPCs, with a local sample-data fallback when no
// project is configured. Results are cached by (rpc, args); empty results are
// not cached, since the database may still be filling.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { LEVELS } from './colors.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const RANGE = { from: '2020-01-01', to: '2026-12-10' };
const cache = new Map();
let clientPromise = null;

export const live = Boolean(SUPABASE_URL && SUPABASE_KEY);

function client() {
  clientPromise ??= import('https://esm.sh/@supabase/supabase-js@2').then(({ createClient }) =>
    createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } }),
  );
  return clientPromise;
}

async function rpc(name, args) {
  const sb = await client();
  const { data, error } = await sb.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data;
}

const isEmpty = (v) => !v || (Array.isArray(v) ? v.length === 0 : (v.features ?? []).length === 0);

function cached(key, load) {
  if (!cache.has(key)) {
    const p = load();
    cache.set(key, p);
    p.then(
      (v) => isEmpty(v) && cache.get(key) === p && cache.delete(key),
      () => cache.get(key) === p && cache.delete(key),
    );
  }
  return cache.get(key);
}

const asFC = (d) => (d && d.type === 'FeatureCollection' ? { ...d, features: d.features ?? [] } : EMPTY);

// ---- public API -----------------------------------------------------------

export function outlookDay(day, hazard) {
  return cached(`o:${day}:${hazard}`, async () =>
    live ? asFC(await rpc('outlook_day', { p_day: day, p_hazard: hazard })) : sampleOutlook(day, hazard),
  );
}

/** Reports for a day; 'cat' merges all three kinds. */
export function reportsDay(day, kind) {
  if (kind === 'cat') {
    return Promise.all(['torn', 'wind', 'hail'].map((k) => reportsDay(day, k))).then((fcs) => ({
      type: 'FeatureCollection',
      features: fcs.flatMap((fc) => fc.features),
    }));
  }
  return cached(`r:${day}:${kind}`, async () =>
    live ? asFC(await rpc('reports_day', { p_day: day, p_kind: kind })) : EMPTY,
  );
}

/**
 * One row per day for the whole archive:
 * { day, max_dn, sig, reports, inside5, levels: [{dn, km2}] (nested, ascending), sig_km2 }.
 * Falls back to `season` (2024 only, no areas) until the `timeline` RPC exists.
 */
export function timeline(hazard) {
  return cached(`t:${hazard}`, async () => {
    if (!live) return fakeSeason(hazard, 2024).map(withFakeLevels(hazard));
    try {
      return (await rpc('timeline', { p_hazard: hazard, p_from: RANGE.from, p_to: RANGE.to })) ?? [];
    } catch (err) {
      console.warn('timeline RPC unavailable, using season:', err.message);
      const rows = (await rpc('season', { p_hazard: hazard, p_year: 2024 })) ?? [];
      return rows.map(withFakeLevels(hazard));
    }
  });
}

// Placeholder areas so `season` rows can be drawn as stacks: each level
// covers half the area of the one below it.
const withFakeLevels = (hazard) => (r) => ({
  ...r,
  levels: r.levels ?? LEVELS[hazard].filter((l) => l <= r.max_dn).map((dn, i) => ({ dn, km2: 400000 / 2 ** i })),
});

// ---- sample fallback ------------------------------------------------------

async function sampleOutlook(day, hazard) {
  if (day !== '2024-12-28') return EMPTY;
  const res = await fetch(`sample/day1otlk_20241228_1300_${hazard}.lyr.geojson`);
  if (!res.ok) return EMPTY;
  const raw = await res.json();
  return {
    type: 'FeatureCollection',
    features: raw.features.map((f) => {
      const p = f.properties;
      const sig = p.LABEL === 'SIGN';
      return {
        type: 'Feature',
        geometry: f.geometry,
        properties: { label: p.LABEL, dn: p.DN, sig, rank: sig ? 100 : p.DN, fill: p.fill, stroke: p.stroke },
      };
    }),
  };
}

function fakeSeason(hazard, year) {
  // Deterministic pseudo-random series shaped like a severe season.
  let s = 12345 + hazard.length * 999;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const levels = LEVELS[hazard];
  const out = [];
  for (let i = 0; i < 366; i++) {
    const day = new Date(Date.UTC(year, 0, 1) + i * 864e5).toISOString().slice(0, 10);
    const peak = Math.exp(-(((i - 140) / 55) ** 2));
    const r = rnd();
    const reports = Math.round(r * r * 120 * (0.15 + peak));
    const k = Math.floor(rnd() * levels.length * (0.3 + peak));
    const max_dn = reports ? levels[Math.min(levels.length - 1, k)] : 0;
    out.push({ day, max_dn, sig: max_dn >= 15 && rnd() > 0.5, reports, inside5: 0 });
  }
  return out;
}
