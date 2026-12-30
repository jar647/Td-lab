create function public.prop_shop_nba_crossbook_coverage() returns jsonb
language sql security invoker set search_path='' as $$
with event_times as (
 select event_id,count(distinct tipoff) starts from public.prop_shop_nba_crossbook_pairs group by event_id
), priced as (
 select p.*,case when over_price>0 then 100.0/(100+over_price) else -over_price::numeric/(100-over_price) end oi,
 case when under_price>0 then 100.0/(100+under_price) else -under_price::numeric/(100-under_price) end ui
 from public.prop_shop_nba_crossbook_pairs p join event_times e using(event_id)
 where e.starts=1 and stored_at<tipoff and captured_at<tipoff
), eligible as (
 select h.event_id,h.tipoff,h.market,h.player_id,h.line,h.capture_id,h.captured_at
 from priced h join priced b on h.capture_id=b.capture_id and h.event_id=b.event_id and h.market=b.market and h.player_id=b.player_id and h.line=b.line and h.tipoff=b.tipoff
 where h.book='hardrock' and b.book<>'hardrock' and h.oi+h.ui>=1 and b.oi+b.ui>=1
 and greatest(h.stored_at,b.stored_at)<h.tipoff-interval '20 minutes'
 group by 1,2,3,4,5,6,7 having count(distinct b.book)>=2
), entries as (
 select distinct on(event_id,tipoff,market,player_id) * from eligible
 order by event_id,tipoff,market,player_id,captured_at,capture_id
), closes as (
 select distinct on(event_id,tipoff,market,player_id) event_id,tipoff,market,player_id,line
 from priced where book='hardrock' and captured_at>=tipoff-interval '15 minutes'
 and least(over_seen_at,under_seen_at)>=tipoff-interval '15 minutes' and oi+ui>=1
 order by event_id,tipoff,market,player_id,captured_at desc,capture_id
), actuals as (
 select event_id,market,player_id,tipoff,min(actual) actual from public.prop_shop_nba_crossbook_results
 group by 1,2,3,4 having count(distinct actual)=1
), measured as (
 select e.*,c.line close_line,a.actual
 from entries e left join closes c using(event_id,tipoff,market,player_id)
 left join actuals a using(event_id,market,player_id,tipoff)
)
select jsonb_build_object(
 'comparable_contracts',count(*),'comparable_games',count(distinct event_id),
 'closing_due',count(*) filter(where tipoff<=statement_timestamp()),
 'closing_covered',count(*) filter(where tipoff<=statement_timestamp() and close_line is not null),
 'same_line_closing_covered',count(*) filter(where tipoff<=statement_timestamp() and close_line=line),
 'closing_missing',count(*) filter(where tipoff<=statement_timestamp() and close_line is null),
 'grading_due',count(*) filter(where tipoff<=statement_timestamp()-interval '4 hours'),
 'grading_covered',count(*) filter(where tipoff<=statement_timestamp()-interval '4 hours' and actual is not null),
 'grading_missing',count(*) filter(where tipoff<=statement_timestamp()-interval '4 hours' and actual is null),
 'tipoff_conflict_games',(select count(*) from event_times where starts>1),
 'capture_receipts',(select count(distinct capture_id) from priced),
 'latest_capture',(select max(captured_at) from priced)
) from measured;
$$;
revoke all on function public.prop_shop_nba_crossbook_coverage() from public,anon,authenticated;
grant execute on function public.prop_shop_nba_crossbook_coverage() to service_role;

CREATE OR REPLACE FUNCTION public.prop_shop_nba_crossbook_report()
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
with actuals as (
 select event_id,market,player_id,tipoff,min(actual) actual from public.prop_shop_nba_crossbook_results
 group by 1,2,3,4 having count(distinct actual)=1
), scored as (
 select d.*,a.actual,c.line close_line,
 case when c.over_price>0 then 100.0/(100+c.over_price) else -c.over_price::numeric/(100-c.over_price) end ci,
 case when c.under_price>0 then 100.0/(100+c.under_price) else -c.under_price::numeric/(100-c.under_price) end cu,
 case when d.price>0 then 100.0/(100+d.price) else -d.price::numeric/(100-d.price) end entry_i
 from public.prop_shop_nba_crossbook_decisions d left join actuals a using(event_id,market,player_id,tipoff)
 left join lateral (select p.line,p.over_price,p.under_price from public.prop_shop_nba_crossbook_pairs p
 where p.event_id=d.event_id and p.market=d.market and p.player_id=d.player_id and p.book='hardrock'
 and p.tipoff=d.tipoff and p.captured_at>d.decided_at and p.stored_at<d.tipoff
 and p.captured_at>=d.tipoff-interval '15 minutes' and least(p.over_seen_at,p.under_seen_at)>=d.tipoff-interval '15 minutes'
 order by p.captured_at desc,p.capture_id limit 1) c on true
), measured as (
 select *,case when actual is null then null when actual=line then 0
 when (side='over' and actual>line) or (side='under' and actual<line) then 1/entry_i-1 else -1 end net,
 case when side='over' then close_line-line else line-close_line end line_clv,
 case when close_line=line and ci+cu>=1 then (case when side='over' then ci else cu end)/(ci+cu)-entry_i end fair_clv
 from scored
)
select jsonb_build_object('research_only',true,'promote',false,'decisions',count(*),'games',count(distinct event_id),
 'settled',count(net),'wins',count(*) filter(where net>0),'losses',count(*) filter(where net<0),'pushes',count(*) filter(where net=0),
 'return_per_unit',avg(net),'line_clv_count',count(line_clv),'mean_line_clv',avg(line_clv),
 'exact_line_price_clv_count',count(fair_clv),'mean_fair_price_clv',avg(fair_clv),'coverage',public.prop_shop_nba_crossbook_coverage()) from measured;
$function$
;
revoke all on function public.prop_shop_nba_crossbook_report() from public,anon,authenticated;
grant execute on function public.prop_shop_nba_crossbook_report() to service_role;
