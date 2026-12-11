# SPC Outlook Replay

Replay every NOAA Storm Prediction Center Day 1 convective outlook (the 13Z issuance) since 2020, day by day, with that day's storm reports on top. Pick **Overall**, **Tornado**, **Wind** or **Hail**; the timeline shows how much area SPC put under each risk level every day, stacked like a radar-intensity strip.

Live: http://spc-replay.wxstudio.com (built for Supabase Builder Day, Austin, Dec 2026)

## How it works

- **Supabase / PostGIS** holds every outlook polygon (`outlooks`) and every storm report (`reports`).
- **pg_net** fetches the data straight from spc.noaa.gov into Postgres; no local scripts. `ingest.process_pending()` turns the responses into rows, computes each risk level's area, and tags every report with the outlook level it fell in (for verification).
- The page calls four RPCs with the publishable key:
  - `outlook_day(p_day, p_hazard)`: the day's polygons as GeoJSON
  - `reports_day(p_day, p_kind)`: the day's reports as GeoJSON
  - `timeline(p_hazard, p_from, p_to)`: per-day risk-level areas for the stacked bars
  - `data_range()`: the loaded date range
- The front end is plain static files (MapLibre GL + supabase-js from a CDN, no build step).

## Run locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. With an empty `src/config.js` it falls back to the sample day in `sample/`.

## Database

Migrations are in `supabase/migrations/`. To load data, queue fetches with `net.http_get` into `ingest.requests` (see `supabase/ingest/load_2024.sql`), then run `select ingest.process_pending();`.

## Data

- Outlooks: `https://www.spc.noaa.gov/products/outlook/archive/YYYY/day1otlk_YYYYMMDD_1300_{cat,torn,wind,hail}.lyr.geojson`
- Reports: `https://www.spc.noaa.gov/wcm/data/YYYY_{torn,hail,wind}.csv` (final data lags; the current year isn't published yet)

The convective day runs 12Z to 12Z; reports are assigned to the convective day they fall in.
