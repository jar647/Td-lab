-- NBA-only research. Read-only; returns aggregates, never raw odds.
-- Fixed cutoff for reproducibility; not an execution or promotion test.
with eligible as (
 select provider_event_id event, lower(btrim(player_name)) player, provider_market market, line, tipoff,
 greatest(recorded_at,forecast_at,observed_at,opposite_observed_at,board_fetched_at) decision,
 greatest(observed_at,opposite_observed_at) observed,
 case when side='over' then american_odds else opposite_american_odds end op,
 case when side='under' then american_odds else opposite_american_odds end up
 from public.prop_shop_odds_forward_entries
 where sport='NBA' and quote_line_type='main' and side in ('over','under')
 and lower(quote_side)=side and provider_event_id is not null and nullif(btrim(player_name),'') is not null
 and provider_market in ('player_points','player_rebounds','player_assists','player_points_rebounds_assists','player_points_rebounds','player_points_assists','player_rebounds_assists','player_threes','player_blocks','player_steals','player_blocks_steals')
 and line>=0 and abs(american_odds) between 100 and 100000 and abs(opposite_american_odds) between 100 and 100000
 and recorded_at is not null and forecast_at is not null and observed_at is not null and opposite_observed_at is not null and board_fetched_at is not null
 and greatest(recorded_at,forecast_at,observed_at,opposite_observed_at,board_fetched_at)<least(tipoff,'2026-12-30T00:00:00Z'::timestamptz)
 and greatest(recorded_at,forecast_at,observed_at,opposite_observed_at,board_fetched_at)-least(observed_at,opposite_observed_at)<=interval '15 minutes'
 and abs(extract(epoch from observed_at-opposite_observed_at))<=120
), first_recorded as (
 select *,min(decision) over(partition by event,player,market,observed) first_decision from eligible
), unique_snapshots as (
 select event,player,market,observed,min(decision) decision,min(tipoff) tipoff,min(line) line,min(op) op,min(up) up
 from first_recorded where decision=first_decision group by 1,2,3,4
 having count(distinct (line,op,up,tipoff))=1
), priced as (
 select *,case when op>0 then 100.0/(100+op) else -op::numeric/(100-op) end oi,
 case when up>0 then 100.0/(100+up) else -up::numeric/(100-up) end ui
 from unique_snapshots
), snapshots as (
 select *,oi/(oi+ui) p from priced where oi+ui>=1
), movement as (
 select c.*, b.line prior_line,b.p prior_p
 from snapshots c join lateral (
 select b.line,b.p from snapshots b
 where b.event=c.event and b.player=c.player and b.market=c.market and b.tipoff=c.tipoff
 and b.observed<c.observed and b.decision<c.decision
 order by b.observed desc,b.decision desc limit 1
 ) b on true
), signals as (
 select *,case when line-prior_line>=0.5 then 'over' when prior_line-line>=0.5 then 'under'
 when line=prior_line and p-prior_p>=0.03 then 'over'
 when line=prior_line and prior_p-p>=0.03 then 'under' end direction
 from movement
), decisions as (
 -- Choose the FIRST qualifying signal without consulting grades or closing data.
 select distinct on(event,player,market) *,case when line<>prior_line then 'line' else 'price' end signal
 from signals where direction is not null
 order by event,player,market,decision,observed
), actuals as (
 select e.provider_event_id event,lower(btrim(g->>'player')) player,g->>'market' market,min((g->>'actual')::numeric) actual
 from public.prop_shop_odds_history_events e cross join lateral jsonb_array_elements(e.grades) g
 where e.sport='basketball_nba' and e.commence_time<'2026-12-30T00:00:00Z' and g->>'grade' in ('won','lost','push')
 and g->>'actual' ~ '^[0-9]+(\.[0-9]+)?$' and (g->>'resolved_at')::timestamptz>=e.commence_time
 and (g->>'resolved_at')::timestamptz<'2026-12-30T00:00:00Z'
 group by 1,2,3 having count(distinct (g->>'actual')::numeric)=1
), closing_quotes as (
 select e.provider_event_id event,lower(btrim(q->>'player')) player,q->>'market' market,lower(q->>'side') side,
 (q->>'line')::numeric line,(q->>'price')::integer price,(q->>'closing_at')::timestamptz observed,
 (q->>'closing_last_seen_at')::timestamptz last_seen,e.commence_time tipoff
 from public.prop_shop_odds_history_events e cross join lateral jsonb_array_elements(e.closing) q
 where e.sport='basketball_nba' and e.commence_time<'2026-12-30T00:00:00Z' and q->>'line_type'='main' and q->>'is_stale'='false'
 and lower(q->>'side') in ('over','under') and q->>'line' ~ '^[0-9]+(\.[0-9]+)?$'
 and q->>'price' ~ '^-?[0-9]+$' and abs((q->>'price')::numeric) between 100 and 100000
 and (q->>'closing_at')::timestamptz <= (q->>'closing_last_seen_at')::timestamptz
 and (q->>'closing_last_seen_at')::timestamptz<e.commence_time
 and (q->>'closing_last_seen_at')::timestamptz>=e.commence_time-interval '15 minutes'
), closing_sides as (
 select event,player,market,line,side,min(price) price,max(last_seen) last_seen,min(tipoff) tipoff
 from closing_quotes group by 1,2,3,4,5 having count(distinct price)=1
), closing_pairs as (
 select a.event,a.player,a.market,a.line,a.price op,b.price up,least(a.last_seen,b.last_seen) last_seen
 from closing_sides a join closing_sides b using(event,player,market,line,tipoff)
 where a.side='over' and b.side='under' and abs(extract(epoch from a.last_seen-b.last_seen))<=120
), closing_unique as (
 select event,player,market,min(line) line,min(op) op,min(up) up,min(last_seen) last_seen
 from closing_pairs group by 1,2,3 having count(*)=1
), evaluated as (
 select d.*,a.actual,c.line close_line,case when c.op>0 then 100.0/(100+c.op) else -c.op::numeric/(100-c.op) end ci,
 case when c.up>0 then 100.0/(100+c.up) else -c.up::numeric/(100-c.up) end cu,
 case when direction='over' then d.op else d.up end chosen_price
 from decisions d left join actuals a using(event,player,market)
 left join closing_unique c on c.event=d.event and c.player=d.player and c.market=d.market and c.last_seen>d.decision
), scored as (
 select *,case when actual is null then null when actual=line then 0
 when (direction='over' and actual>line) or (direction='under' and actual<line)
 then case when chosen_price>0 then chosen_price/100.0 else -100.0/chosen_price end else -1 end net,
 case when actual is null then null when actual=line then 0 when (direction='over' and actual>line) or (direction='under' and actual<line) then 1/(case when direction='over' then p else 1-p end)-1 else -1 end no_vig_net,
 case when direction='over' then close_line-line else line-close_line end line_clv,
 case when close_line=line and ci+cu>=1 then
 (case when direction='over' then ci/(ci+cu)-oi else cu/(ci+cu)-ui end) end fair_price_clv
 from evaluated
)
select jsonb_build_object(
 'eligible_rows',(select count(*) from eligible),'unique_snapshots',(select count(*) from snapshots),
 'repeated_snapshots',(select count(*) from movement),'decisions',count(*),
 'games',count(distinct event),'settled',count(net),'wins',count(*) filter(where net>0),'losses',count(*) filter(where net<0),'pushes',count(*) filter(where net=0),
 'return_per_unit',avg(net),'no_vig_counterfactual_return_per_unit',avg(no_vig_net),'line_clv_count',count(line_clv),'mean_line_clv',avg(line_clv),
 'exact_line_price_clv_count',count(fair_price_clv),'mean_fair_price_clv',avg(fair_price_clv),
 'promo',false) result from scored;
