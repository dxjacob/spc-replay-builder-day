// Data layer: Supabase RPCs, with a local sample-data fallback when no
// project is configured. Every result is cached by (rpc, args).
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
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

function cached(key, load) {
  if (!cache.has(key)) {
    const p = load().catch((err) => {
      cache.delete(key);
      throw err;
    });
    cache.set(key, p);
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

export function reportsDay(day, kind) {
  const key = `r:${day}:${kind}`;
  const p = cached(key, async () => (live ? asFC(await rpc('reports_day', { p_day: day, p_kind: kind })) : EMPTY));
  // Don't keep empty days: the database may still be loading them.
  p.then((fc) => fc.features.length || cache.delete(key));
  return p;
}

// Not cached: one small call per hazard switch, and it picks up newly loaded data.
export async function season(hazard, year = 2024) {
  return live ? (await rpc('season', { p_hazard: hazard, p_year: year })) ?? [] : fakeSeason(hazard, year);
}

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
  const seed = { torn: 1, wind: 2, hail: 3 }[hazard] ?? 0;
  let s = 12345 + seed * 999;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out = [];
  const start = Date.UTC(year, 0, 1);
  const levels = hazard === 'torn' ? [0, 2, 2, 5, 5, 10, 15, 30] : [0, 5, 5, 15, 15, 30, 45];
  for (let i = 0; i < 366; i++) {
    const day = new Date(start + i * 864e5).toISOString().slice(0, 10);
    const peak = Math.exp(-(((i - 140) / 55) ** 2));
    const r = rnd();
    const reports = Math.round(r * r * (hazard === 'torn' ? 30 : 160) * (0.15 + peak));
    const max_dn = reports ? levels[Math.min(levels.length - 1, Math.floor(rnd() * levels.length * (0.4 + peak)))] : 0;
    out.push({ day, max_dn, sig: max_dn >= 15 && rnd() > 0.5, reports });
  }
  return out;
}
