-- SPC Day 1 convective outlooks (13Z issuance) and SPC storm reports, in PostGIS.

create extension if not exists postgis with schema extensions;
create extension if not exists pg_net with schema extensions;

-- One row per outlook polygon level. Source: day1otlk_YYYYMMDD_1300_{cat,torn,wind,hail}.lyr.geojson
create table public.outlooks (
  id       bigint generated always as identity primary key,
  day      date not null,                -- convective day (12Z to 12Z), = date in the file name
  hazard   text not null check (hazard in ('cat', 'torn', 'wind', 'hail')),
  label    text not null,                -- 'TSTM'..'HIGH' for cat; '0.02'..'0.60' or 'SIGN' otherwise
  dn       smallint not null,            -- SPC DN: cat 2..8, probabilistic = percent, SIGN = 10
  sig      boolean not null default false, -- hatched significant-severe area
  rank     smallint not null,            -- draw order within a hazard (cat 1..6, prob = percent, SIGN = 100)
  fill     text,
  stroke   text,
  issued   timestamptz,
  valid    timestamptz,
  expires  timestamptz,
  geom     extensions.geometry(MultiPolygon, 4326) not null
);
create index outlooks_geom_idx on public.outlooks using gist (geom);
create index outlooks_day_hazard_idx on public.outlooks (day, hazard);

-- One row per storm report. Source: https://www.spc.noaa.gov/wcm/data/YYYY_{torn,hail,wind}.csv
create table public.reports (
  id    bigint generated always as identity primary key,
  om    text,
  kind  text not null check (kind in ('torn', 'hail', 'wind')),
  ts    timestamptz not null,
  day   date not null,                   -- convective day: (ts at UTC - 12h)::date
  mag   numeric,                         -- hail inches, wind knots, tornado EF (null if unknown)
  st    text,
  inj   int,
  fat   int,
  p     smallint,                        -- highest probability (percent) of this hazard's outlook at the report, 0 if none
  cat   smallint,                        -- highest categorical rank at the report (1 TSTM .. 6 HIGH), 0 if none
  geom  extensions.geometry(Point, 4326) not null
);
create index reports_geom_idx on public.reports using gist (geom);
create index reports_geog_idx on public.reports using gist ((geom::extensions.geography));
create index reports_day_kind_idx on public.reports (day, kind);
create index reports_ts_brin on public.reports using brin (ts);

alter table public.outlooks enable row level security;
alter table public.reports enable row level security;
create policy "public read" on public.outlooks for select to anon, authenticated using (true);
create policy "public read" on public.reports for select to anon, authenticated using (true);

-- Private staging for pg_net fetches (not exposed through the API).
create schema if not exists ingest;
create table ingest.requests (
  source     text not null,              -- 'outlook' or 'reports'
  day        date,
  hazard     text not null,
  url        text not null,
  request_id bigint not null,
  primary key (source, hazard, url)
);
