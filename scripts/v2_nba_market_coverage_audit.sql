-- Aggregate-only NBA market audit. No odds, names or provider IDs in output.
-- Historical matching is evaluated at capture time, not today's clock.
-- Agreement in time and line is not settlement approval or model validation.
with registry(market) as (values
 ('player_points'),('player_rebounds'),('player_assists'),
 ('player_points_rebounds_assists'),('player_points_rebounds'),
 ('player_points_assists'),('player_rebounds_assists'),('player_threes'),
 ('player_steals'),('player_blocks'),('player_blocks_steals')
), manifests as (
 select m.fetched_at,m.quote_count,m.chunk_count,
  count(c.*) stored_chunks,coalesce(sum(c.quote_count),0) stored_quotes,
  coalesce(sum(case when jsonb_typeof(c.markets)='array' then jsonb_array_length(c.markets) else 0 end),0) actual_quotes
 from public.prop_shop_odds_board_manifest m
 left join public.prop_shop_odds_board_chunks c using(sport,fetched_at)
 where m.sport='basketball_nba' group by m.fetched_at,m.quote_count,m.chunk_count
), complete as (
 select fetched_at from manifests where stored_chunks=chunk_count and stored_quotes=quote_count and actual_quotes=quote_count
), board as (
 select a.q from public.prop_shop_odds_board_chunks c join complete m using(fetched_at)
 cross join lateral jsonb_array_elements(c.markets) a(q)
 where c.sport='basketball_nba'
), named_main as (
 select q->>'provider_market' market,q->>'provider_event_id' event_id,
 q->>'player_name' player,q->>'line' line,lower(q->>'side') side
 from board where q->>'line_type'='main' and nullif(q->>'player_name','') is not null
 and nullif(q->>'provider_event_id','') is not null and nullif(q->>'line','') is not null
), named_counts as (
 select market,count(*) filter(where side in ('over','under')) main_sides
 from named_main group by market
), named_pairs as (
 select market,event_id,player,line from named_main group by market,event_id,player,line
 having count(*)=2 and count(*) filter(where side='over')=1 and count(*) filter(where side='under')=1
), target_counts as (
 select market,count(*) named_pairs from named_pairs group by market
), archive as (
 select capture_id,event_id,tipoff,market,player_id,line,book,captured_at,
 least(over_seen_at,under_seen_at) seen_first,greatest(over_seen_at,under_seen_at) seen_last
 from public.prop_shop_nba_crossbook_pairs
 where captured_at<tipoff and stored_at<tipoff and captured_at<=stored_at+interval '5 seconds'
 and greatest(over_seen_at,under_seen_at)<=captured_at
 and captured_at-least(over_seen_at,under_seen_at)<=interval '5 minutes'
 and greatest(over_seen_at,under_seen_at)-least(over_seen_at,under_seen_at)<=interval '2 minutes'
 and abs(over_price::bigint) between 100 and 100000 and abs(under_price::bigint) between 100 and 100000
), target as (
 select * from archive where book='hardrock'
), peers as (
 select t.capture_id,t.event_id,t.tipoff,t.market,t.player_id,t.line,t.captured_at,
 t.seen_first as target_first,t.seen_last as target_last,p.book,p.seen_first,p.seen_last
 from target t join archive p using(capture_id,event_id,tipoff,market,player_id,line,captured_at)
 where p.book in ('draftkings','fanduel','betmgm','pinnacle')
 and greatest(t.seen_last,p.seen_last)-least(t.seen_first,p.seen_first)<=interval '2 minutes'
), triples as (
 select a.capture_id,a.event_id,a.tipoff,a.market,a.player_id,a.line,a.captured_at,count(*) compatible_triples
 from peers a join peers b using(capture_id,event_id,tipoff,market,player_id,line,captured_at)
 join peers c using(capture_id,event_id,tipoff,market,player_id,line,captured_at)
 where a.book<b.book and b.book<c.book
 and greatest(a.target_last,a.seen_last,b.seen_last,c.seen_last)
 -least(a.target_first,a.seen_first,b.seen_first,c.seen_first)<=interval '2 minutes'
 group by a.capture_id,a.event_id,a.tipoff,a.market,a.player_id,a.line,a.captured_at
), archived_counts as (
 select t.market,count(*) archived_target_contracts,
 count(*) filter(where x.compatible_triples in(1,4)) synchronized_contracts,
 count(*) filter(where x.compatible_triples in(2,3)) ambiguous_contracts
 from target t left join triples x using(capture_id,event_id,tipoff,market,player_id,line,captured_at)
 group by t.market
)
select r.market,(select max(fetched_at) from complete) board_fetched_at,
 coalesce(n.main_sides,0) cached_main_sides,coalesce(p.named_pairs,0) cached_named_pairs,
 coalesce(a.archived_target_contracts,0) archived_target_contracts,
 coalesce(a.synchronized_contracts,0) archived_synchronized_contracts,
 coalesce(a.ambiguous_contracts,0) archived_ambiguous_contracts
from registry r left join named_counts n using(market) left join target_counts p using(market)
left join archived_counts a using(market) order by r.market;
