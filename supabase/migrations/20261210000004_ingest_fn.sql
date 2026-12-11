-- Turn fetched pg_net responses into rows. Safe to run repeatedly: each request is processed once.
-- Queue fetches with net.http_get into ingest.requests (see supabase/ingest/), then call
--   select ingest.process_pending();
-- net._http_response has no index on id (and expires after 6 hours), so responses are first
-- copied into ingest.responses, keyed by request id, and parsed from there.

create table if not exists ingest.responses (
  request_id  bigint primary key,
  status_code int,
  content     text
);

drop function if exists ingest.process_pending(date, boolean, boolean);

create or replace function ingest.process_pending(p_from date default '2020-01-01', p_outlooks boolean default true, p_reports boolean default true,
                                                  p_to date default '2100-01-01')
returns jsonb
language plpgsql
set search_path = public, extensions
as $$
declare
  n_outlooks int := 0;
  n_reports int := 0;
begin
  insert into ingest.responses (request_id, status_code, content)
  select r.id, r.status_code, r.content
  from net._http_response r
  where r.id in (select request_id from ingest.requests where processed_at is null)
  on conflict (request_id) do nothing;

  -- Outlook polygons. Placeholder features (blank LABEL) and empty geometries are skipped.
  if p_outlooks then
  with ready as (
    select q.source, q.hazard, q.url, q.day, r.content
    from ingest.requests q
    join ingest.responses r on r.request_id = q.request_id
    where q.source = 'outlook' and q.processed_at is null and r.status_code = 200
      and q.day between p_from and p_to and left(ltrim(r.content), 1) = '{'
  ),
  ins as (
    insert into outlooks (day, hazard, label, dn, sig, rank, fill, stroke, issued, valid, expires, geom)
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
    from ready q
    cross join lateral jsonb_array_elements(q.content::jsonb -> 'features') f
    cross join lateral (select f -> 'properties' as p) props
    cross join lateral (
      select st_multi(st_collectionextract(st_makevalid(st_setsrid(st_geomfromgeojson(f -> 'geometry'), 4326)), 3)) as g
    ) geo
    where coalesce(p ->> 'LABEL', '') <> '' and not st_isempty(g)
      and (q.hazard <> 'cat' or array_position(array['TSTM', 'MRGL', 'SLGT', 'ENH', 'MDT', 'HIGH'], p ->> 'LABEL') is not null)
    returning 1
  )
  select count(*) into n_outlooks from ins;

  update ingest.requests q set processed_at = now()
  from ingest.responses r
  where r.request_id = q.request_id and q.source = 'outlook' and q.processed_at is null
    and r.status_code in (200, 404) and (q.day between p_from and p_to or r.status_code = 404);
  end if;

  -- Storm reports from SPC's yearly CSVs. Columns are looked up by each file's own header.
  if p_reports then
  with src as (
    select q.url, q.hazard as kind, r.content
    from ingest.requests q join ingest.responses r on r.request_id = q.request_id
    where q.source = 'reports' and q.processed_at is null and r.status_code = 200
  ),
  lines as (
    select s.url, s.kind, t.line, t.n
    from src s, regexp_split_to_table(s.content, E'\r?\n') with ordinality t(line, n)
  ),
  hdr as (select url, string_to_array(line, ',') h from lines where n = 1),
  rows as (
    select l.kind, h.h, string_to_array(l.line, ',') v
    from lines l join hdr h using (url)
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
  ),
  ins as (
    insert into reports (om, kind, ts, day, mag, st, inj, fat, geom)
    select om, kind, ts, ((ts at time zone 'UTC') - interval '12 hours')::date,
           case when mag < 0 then null else mag end, st, inj, fat,
           st_setsrid(st_makepoint(lon, lat), 4326)
    from g
    where ((ts at time zone 'UTC') - interval '12 hours')::date >= p_from
    returning 1
  )
  select count(*) into n_reports from ins;

  update ingest.requests q set processed_at = now()
  from ingest.responses r
  where r.request_id = q.request_id and q.source = 'reports' and q.processed_at is null and r.status_code in (200, 404);
  end if;

  perform ingest.compute_areas();

  -- Verification columns for reports whose day now has outlooks.
  update reports r
  set p = coalesce((select max(o.dn) from outlooks o
                    where o.day = r.day and o.hazard = r.kind and not o.sig and st_intersects(o.geom, r.geom)), 0),
      cat = coalesce((select max(o.rank) from outlooks o
                      where o.day = r.day and o.hazard = 'cat' and st_intersects(o.geom, r.geom)), 0)
  where r.p is null and exists (select 1 from outlooks o where o.day = r.day);

  return jsonb_build_object('outlooks', n_outlooks, 'reports', n_reports);
end;
$$;
