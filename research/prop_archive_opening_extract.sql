-- Read-only private extraction. Use psql -X -qAt -v sport=basketball_nba -v start=2026-11-16T00:00:00Z -v end=2026-11-23T00:00:00Z -v as_of=2026-12-30T00:00:00Z -f research/prop_archive_opening_extract.sql
-- Append each sport/week to a PRIVATE archive.jsonl. Never commit export or credentials.
-- Closing classification is not proof of opening-main status. This is a retrospective diagnostic.
select jsonb_build_array(sport,provider_event_id,extract(epoch from commence_time)::bigint,market,player,actual,extract(epoch from resolved_at)::bigint,line,over_price,under_price,extract(epoch from captured_at)::bigint,extract(epoch from forecast_at)::bigint)
from (with events as (
 select sport,provider_event_id,commence_time,closing,grades from public.prop_shop_odds_history_events
 where sport = :'sport' and commence_time >= :'start'::timestamptz and commence_time < :'end'::timestamptz and commence_time < :'as_of'::timestamptz
), actuals as (
 select e.sport,e.provider_event_id,e.commence_time, g->>'market' market, lower(btrim(g->>'player')) player,
 min((g->>'actual')::numeric) actual,max((g->>'resolved_at')::timestamptz) resolved_at
 from events e cross join lateral jsonb_array_elements(e.grades) g
 where g->>'market' in ('player_points','player_assists','player_rebounds','player_points_rebounds_assists','player_points_assists','player_points_rebounds','player_rebounds_assists','player_threes','player_steals','player_blocks','player_blocks_steals','player_pass_tds','player_pass_yds','player_reception_yds','player_receptions','player_rush_yds')
 and nullif(btrim(g->>'player'),'') is not null and g->>'grade' in ('won','lost','push') and g->>'actual' ~ '^[0-9]+(\.[0-9]+)?$' and (g->>'resolved_at')::timestamptz >= e.commence_time and (g->>'resolved_at')::timestamptz < :'as_of'::timestamptz
 group by 1,2,3,4,5 having min((g->>'actual')::numeric)=max((g->>'actual')::numeric)
), quotes as (
 select e.sport,e.provider_event_id,e.commence_time,q->>'market' market,lower(btrim(q->>'player')) player,
 lower(q->>'side') side,(q->>'opening_line')::numeric line,(q->>'opening_price')::int price,
 (q->>'opening_at')::timestamptz seen
 from events e cross join lateral jsonb_array_elements(e.closing) q
 where q->>'line_type'='main' and q->>'is_stale'='false' and lower(q->>'side') in ('over','under') and q->>'opening_line' ~ '^[0-9]+(\.[0-9]+)?$'
 and q->>'opening_price' ~ '^-?[0-9]+$' and abs((q->>'opening_price')::numeric) between 100 and 100000 
 and (q->>'opening_at')::timestamptz <= (q->>'closing_at')::timestamptz
 and (q->>'opening_at')::timestamptz < e.commence_time
), unique_quotes as (
 select sport,provider_event_id,commence_time,market,player,side,line,min(price) price,max(seen) seen
 from quotes group by 1,2,3,4,5,6,7 having count(distinct price)=1
), pairs as (
 select a.sport,a.provider_event_id,a.market,a.player,a.line,a.price over_price,b.price under_price,greatest(a.seen,b.seen) captured_at,least(a.seen,b.seen) forecast_at
 from unique_quotes a join unique_quotes b using(sport,provider_event_id,commence_time,market,player,line)
 where a.side='over' and b.side='under' and abs(extract(epoch from a.seen-b.seen))<=120
), unique_pairs as (
 select sport,provider_event_id,market,player,min(line) line,min(over_price) over_price,min(under_price) under_price,max(captured_at) captured_at,max(forecast_at) forecast_at
 from pairs group by 1,2,3,4 having count(*)=1
)
select a.sport,a.provider_event_id,a.commence_time,a.market,a.player,a.actual,a.resolved_at,p.line,p.over_price,p.under_price,p.captured_at,p.forecast_at
from actuals a left join unique_pairs p using(sport,provider_event_id,market,player)
order by a.commence_time,a.provider_event_id,a.market,a.player) x;
