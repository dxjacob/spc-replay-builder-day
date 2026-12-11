# SPC Outlook Replay

Replay every NOAA Storm Prediction Center severe weather outlook since 2020, day by day, with the tornado, hail and wind reports that followed.

**Live: http://spc-replay.wxstudio.com**

Every morning the Storm Prediction Center (SPC), part of the US National Weather Service, publishes a map of where severe thunderstorms (tornadoes, damaging wind, large hail) are likely that day. This site plays those maps back day by day with the storms that were actually reported on top, so you can see how each forecast turned out.

Pick **Overall**, **Tornado**, **Wind** or **Hail**, then press play or click the timeline. The map is the morning (13Z) Day 1 outlook. The timeline under it stacks how much area SPC put under each risk level, with the more severe levels counting more, as one bar per day, week or month depending on how far you zoom out.

Built for Supabase Builder Day, Austin, Dec 2026.

## How it works

- **Supabase / PostGIS** holds every outlook polygon (`outlooks`) and every storm report (`reports`).
- **pg_net** fetches the data straight from spc.noaa.gov into Postgres; no local scripts. `ingest.process_pending()` turns the responses into rows, computes each risk level's area, and tags every report with the outlook level it fell in (for verification).
- The page calls four RPCs with the publishable key:
  - `outlook_day(p_day, p_hazard)`: the day's polygons as GeoJSON
  - `reports_day(p_day, p_kind)`: the day's reports as GeoJSON
  - `timeline(p_hazard, p_from, p_to)`: per-day risk-level areas for the stacked bars
  - `data_range()`: the loaded date range
- The front end is plain static files (d3-geo + supabase-js from a CDN, no build step): the lower 48 drawn on a canvas, tilted back with CSS perspective, over a hillshade made from public elevation tiles. The previous MapLibre page is at `classic.html`.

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
