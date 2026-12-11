-- Load a year of SPC data entirely inside Postgres, using pg_net to fetch from spc.noaa.gov.
-- Run step 1, wait until every request has a response (step 2), then run step 3.

-- 1. Queue the fetches: Day 1 13Z outlooks for 4 hazards, plus the 3 storm-report CSVs.
insert into ingest.requests (source, day, hazard, url, request_id)
select 'outlook', d::date, h, u, net.http_get(url := u, timeout_milliseconds := 60000)
from generate_series('2024-01-01'::date, '2024-12-31'::date, interval '1 day') d
cross join unnest(array['cat', 'torn', 'wind', 'hail']) h
cross join lateral (select format('https://www.spc.noaa.gov/products/outlook/archive/%s/day1otlk_%s_1300_%s.lyr.geojson',
                                  extract(year from d)::int, to_char(d, 'YYYYMMDD'), h) as u) x;

insert into ingest.requests (source, day, hazard, url, request_id)
select 'reports', null, k, u, net.http_get(url := u, timeout_milliseconds := 120000)
from unnest(array['torn', 'hail', 'wind']) k
cross join lateral (select format('https://www.spc.noaa.gov/wcm/data/2024_%s.csv', k) as u) x;

-- 2. Progress: rows with a null status are still pending.
select q.source, r.status_code, count(*)
from ingest.requests q left join net._http_response r on r.id = q.request_id
group by 1, 2 order by 1, 2;

-- 3a. Outlook polygons. Empty placeholder features (blank LABEL) are skipped.
insert into public.outlooks (day, hazard, label, dn, sig, rank, fill, stroke, issued, valid, expires, geom)
select q.day, q.hazard, p ->> 'LABEL', (p ->> 'DN')::smallint, (p ->> 'LABEL') = 'SIGN',
       case
         when q.hazard = 'cat' then array_position(array['TSTM', 'MRGL', 'SLGT', 'ENH', 'MDT', 'HIGH'], p ->> 'LABEL')
         when p ->> 'LABEL' = 'SIGN' then 100
         else (p ->> 'DN')::smallint
       end,
       nullif(p ->> 'fill', ''), nullif(p ->> 'stroke', ''),
       to_timestamp(p ->> 'ISSUE', 'YYYYMMDDHH24MI')::timestamp at time zone 'UTC',
       to_timestamp(p ->> 'VALID', 'YYYYMMDDHH24MI')::timestamp at time zone 'UTC',
       to_timestamp(p ->> 'EXPIRE', 'YYYYMMDDHH24MI')::timestamp at time zone 'UTC',
       g
from ingest.requests q
join net._http_response r on r.id = q.request_id
cross join lateral jsonb_array_elements(r.content::jsonb -> 'features') f
cross join lateral (select f -> 'properties' as p) props
cross join lateral (
  select extensions.st_multi(extensions.st_collectionextract(
           extensions.st_makevalid(extensions.st_setsrid(extensions.st_geomfromgeojson(f -> 'geometry'), 4326)), 3)) as g
) geo
where q.source = 'outlook'
  and r.status_code = 200
  and left(ltrim(r.content), 1) = '{'
  and coalesce(p ->> 'LABEL', '') <> ''
  and not extensions.st_isempty(g);

-- 3b. Storm reports. Columns are looked up by header name (the wind CSV has an extra column).
-- tz 3 = CST (UTC-6). Convective day = UTC time minus 12 hours.
with src as (
  select q.hazard as kind, r.content
  from ingest.requests q join net._http_response r on r.id = q.request_id
  where q.source = 'reports' and r.status_code = 200
),
lines as (
  select s.kind, t.line, t.n
  from src s, regexp_split_to_table(s.content, E'\r?\n') with ordinality t(line, n)
),
hdr as (select kind, string_to_array(line, ',') h from lines where n = 1),
rows as (
  select l.kind, h.h, string_to_array(l.line, ',') v
  from lines l join hdr h using (kind)
  where l.n > 1 and l.line <> ''
),
f as (
  select kind,
         v[array_position(h, 'om')] om,
         v[array_position(h, 'date')] d,
         v[array_position(h, 'time')] t,
         v[array_position(h, 'tz')] tz,
         v[array_position(h, 'st')] st,
         nullif(v[array_position(h, 'mag')], '')::numeric mag,
         nullif(v[array_position(h, 'inj')], '')::int inj,
         nullif(v[array_position(h, 'fat')], '')::int fat,
         nullif(v[array_position(h, 'slat')], '')::float8 lat,
         nullif(v[array_position(h, 'slon')], '')::float8 lon
  from rows
),
g as (
  select *,
         ((d || ' ' || t)::timestamp + case when tz = '9' then interval '0' else interval '6 hours' end) at time zone 'UTC' as ts
  from f
  where lat is not null and lat <> 0 and lon <> 0
)
insert into public.reports (om, kind, ts, day, mag, st, inj, fat, geom)
select om, kind, ts, ((ts at time zone 'UTC') - interval '12 hours')::date,
       case when mag < 0 then null else mag end, st, inj, fat,
       extensions.st_setsrid(extensions.st_makepoint(lon, lat), 4326)
from g;

-- 3c. Verification columns: the outlook level at each report's location.
update public.reports r
set p = coalesce((select max(o.dn) from public.outlooks o
                  where o.day = r.day and o.hazard = r.kind and not o.sig
                    and extensions.st_intersects(o.geom, r.geom)), 0),
    cat = coalesce((select max(o.rank) from public.outlooks o
                    where o.day = r.day and o.hazard = 'cat'
                      and extensions.st_intersects(o.geom, r.geom)), 0);
