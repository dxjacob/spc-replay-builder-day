-- Read API for the viewer, called with supabase.rpc(...).

-- Outlook polygons for one day and hazard, as a GeoJSON FeatureCollection in draw order.
create or replace function public.outlook_day(p_day date, p_hazard text)
returns jsonb
language sql stable
set search_path = public, extensions
as $$
  select jsonb_build_object(
    'type', 'FeatureCollection',
    'features', coalesce(jsonb_agg(jsonb_build_object(
      'type', 'Feature',
      'geometry', st_asgeojson(geom, 4)::jsonb,
      'properties', jsonb_build_object(
        'label', label, 'dn', dn, 'sig', sig, 'rank', rank,
        'fill', fill, 'stroke', stroke, 'issued', issued)
    ) order by rank), '[]'::jsonb))
  from outlooks
  where day = p_day and hazard = p_hazard;
$$;

-- Storm reports for one convective day and kind, as a GeoJSON FeatureCollection.
create or replace function public.reports_day(p_day date, p_kind text)
returns jsonb
language sql stable
set search_path = public, extensions
as $$
  select jsonb_build_object(
    'type', 'FeatureCollection',
    'features', coalesce(jsonb_agg(jsonb_build_object(
      'type', 'Feature',
      'geometry', st_asgeojson(geom, 4)::jsonb,
      'properties', jsonb_build_object(
        'kind', kind, 'ts', ts, 'mag', mag, 'st', st,
        'inj', inj, 'fat', fat, 'p', coalesce(p, 0), 'cat', coalesce(cat, 0))
    ) order by ts), '[]'::jsonb))
  from reports
  where day = p_day and kind = p_kind;
$$;

-- One entry per day of the year: the hazard's max probability, sig flag and report counts.
-- p_hazard = 'cat' gives the max categorical DN and counts all report kinds.
create or replace function public.season(p_hazard text, p_year int default 2024)
returns jsonb
language sql stable
set search_path = public, extensions
as $$
  with days as (
    select d::date as day
    from generate_series(make_date(p_year, 1, 1), make_date(p_year, 12, 31), interval '1 day') d
  ),
  o as (
    select day, max(dn) filter (where not sig) as max_dn, bool_or(sig) as sig
    from outlooks
    where hazard = p_hazard and day between make_date(p_year, 1, 1) and make_date(p_year, 12, 31)
    group by day
  ),
  r as (
    select day, count(*) as n, count(*) filter (where p >= 5) as inside5
    from reports
    where (p_hazard = 'cat' or kind = p_hazard)
      and day between make_date(p_year, 1, 1) and make_date(p_year, 12, 31)
    group by day
  )
  select jsonb_agg(jsonb_build_object(
    'day', days.day,
    'max_dn', coalesce(o.max_dn, 0),
    'sig', coalesce(o.sig, false),
    'reports', coalesce(r.n, 0),
    'inside5', coalesce(r.inside5, 0)
  ) order by days.day)
  from days
  left join o using (day)
  left join r using (day);
$$;

grant execute on function public.outlook_day(date, text) to anon, authenticated;
grant execute on function public.reports_day(date, text) to anon, authenticated;
grant execute on function public.season(text, int) to anon, authenticated;
