-- Area of each outlook polygon, and a multi-year timeline index for the stacked-bar strip.

-- km2:      full area of the polygon for this level (levels nest: 2% contains 5%, MRGL contains SLGT, ...)
-- km2_band: area exclusive to this level (km2 minus the next level up), i.e. the stacked-bar segment.
--           SIGN rows are not part of the nesting, so their band is their full area.
alter table public.outlooks add column if not exists km2 real;
alter table public.outlooks add column if not exists km2_band real;

create or replace function ingest.compute_areas()
returns void
language sql
set search_path = public, extensions
as $$
  update outlooks set km2 = st_area(geom::geography) / 1e6 where km2 is null;
  update outlooks o
  set km2_band = case when o.sig then o.km2 else greatest(o.km2 - coalesce(n.next_km2, 0), 0) end
  from (
    select id, lead(km2) over (partition by day, hazard, sig order by dn) as next_km2
    from outlooks
  ) n
  where n.id = o.id and o.km2_band is null;
$$;

select ingest.compute_areas();

-- One entry per day in [p_from, p_to] for a hazard ('torn' | 'wind' | 'hail' | 'cat'):
--   max_dn   highest non-SIGN level (percent; for cat the SPC DN 2..8), 0 if none
--   levels   [{dn, km2, band}] non-SIGN levels ascending; band = area exclusive to that level (stack these)
--   sig      whether a hatched significant area was drawn, sig_km2 its area
--   reports  report count for the hazard (all kinds for cat)
--   inside5  reports inside a 5%+ area (for cat: inside Slight or higher)
create or replace function public.timeline(p_hazard text, p_from date, p_to date)
returns jsonb
language sql stable
set search_path = public, extensions
as $$
  with days as (
    select d::date as day from generate_series(p_from, p_to, interval '1 day') d
  ),
  o as (
    select day,
           max(dn) filter (where not sig) as max_dn,
           bool_or(sig) as sig,
           coalesce(sum(km2) filter (where sig), 0) as sig_km2,
           jsonb_agg(jsonb_build_object('dn', dn, 'km2', round(km2::numeric), 'band', round(km2_band::numeric)) order by dn) filter (where not sig) as levels
    from outlooks
    where hazard = p_hazard and day between p_from and p_to
    group by day
  ),
  r as (
    select day, count(*) as n,
           count(*) filter (where case when p_hazard = 'cat' then cat >= 3 else p >= 5 end) as inside5
    from reports
    where (p_hazard = 'cat' or kind = p_hazard) and day between p_from and p_to
    group by day
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'day', days.day,
    'max_dn', coalesce(o.max_dn, 0),
    'sig', coalesce(o.sig, false),
    'sig_km2', round(coalesce(o.sig_km2, 0)::numeric),
    'levels', coalesce(o.levels, '[]'::jsonb),
    'reports', coalesce(r.n, 0),
    'inside5', coalesce(r.inside5, 0)
  ) order by days.day), '[]'::jsonb)
  from days
  left join o using (day)
  left join r using (day);
$$;

grant execute on function public.timeline(text, date, date) to anon, authenticated;

-- The date range that has outlooks loaded, so the page knows its bounds.
create or replace function public.data_range()
returns jsonb
language sql stable
set search_path = public, extensions
as $$
  select jsonb_build_object('first', min(day), 'last', max(day), 'days', count(distinct day))
  from outlooks;
$$;

grant execute on function public.data_range() to anon, authenticated;
