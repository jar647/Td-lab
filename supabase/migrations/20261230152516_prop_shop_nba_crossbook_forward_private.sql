-- Research only. Service-role insert/read access; no app-facing policy.
create table public.prop_shop_nba_crossbook_decisions (
 event_id text not null, market text not null, player_id text not null,
 capture_id uuid not null, book text not null default 'hardrock' check(book='hardrock'),
 tipoff timestamptz not null, line numeric not null, side text not null check(side in ('over','under')),
 price integer not null check(abs(price::bigint) between 100 and 100000),
 peer_count integer not null check(peer_count between 2 and 4),
 peer_probability numeric not null check(peer_probability between 0 and 1),
 estimated_ev numeric not null check(estimated_ev >= .02),
 decided_at timestamptz not null default clock_timestamp(),
 primary key(event_id,market,player_id),
 foreign key(capture_id,event_id,book,market,player_id)
 references public.prop_shop_nba_crossbook_pairs(capture_id,event_id,book,market,player_id),
 check(decided_at < tipoff)
);
create table public.prop_shop_nba_crossbook_results (
 receipt_id uuid not null, event_id text not null, tipoff timestamptz not null,
 market text not null check(market in ('player_points','player_rebounds','player_assists')),
 player_id text not null check(player_id ~ '^nba:[0-9]+$'),
 actual integer not null check(actual between 0 and 1000),
 resolved_at timestamptz not null, stored_at timestamptz not null default clock_timestamp(),
 primary key(receipt_id,event_id,market,player_id),
 check(tipoff<=resolved_at and resolved_at<=stored_at)
);
create table public.prop_shop_nba_crossbook_grade_attempts (
 receipt_id uuid primary key, event_id text not null,
 attempted_at timestamptz not null default clock_timestamp(), result_count integer not null check(result_count>=0)
);
alter table public.prop_shop_nba_crossbook_decisions enable row level security;
alter table public.prop_shop_nba_crossbook_results enable row level security;
alter table public.prop_shop_nba_crossbook_grade_attempts enable row level security;
revoke all on public.prop_shop_nba_crossbook_decisions,public.prop_shop_nba_crossbook_results,public.prop_shop_nba_crossbook_grade_attempts from public,anon,authenticated,service_role;
grant select,insert on public.prop_shop_nba_crossbook_decisions,public.prop_shop_nba_crossbook_results,public.prop_shop_nba_crossbook_grade_attempts to service_role;
create index prop_shop_nba_crossbook_results_event_idx on public.prop_shop_nba_crossbook_results(event_id,market,player_id);
create index prop_shop_nba_crossbook_attempt_event_idx on public.prop_shop_nba_crossbook_grade_attempts(event_id,attempted_at);
create function public.prop_shop_nba_crossbook_freeze() returns integer
language sql security invoker set search_path='' as $$
with eligible as (
 select p.*,case when p.over_price>0 then 100.0/(100+p.over_price) else -p.over_price::numeric/(100-p.over_price) end oi,
 case when p.under_price>0 then 100.0/(100+p.under_price) else -p.under_price::numeric/(100-p.under_price) end ui
 from public.prop_shop_nba_crossbook_pairs p
 where p.stored_at > statement_timestamp()-interval '5 minutes'
 and p.captured_at > statement_timestamp()-interval '5 minutes'
 and least(p.over_seen_at,p.under_seen_at)>statement_timestamp()-interval '15 minutes'
 and p.tipoff>statement_timestamp()+interval '20 minutes'
), priced as (
 select *,oi/(oi+ui) p from eligible where oi+ui>=1
), consensus as (
 select h.capture_id,h.event_id,h.market,h.player_id,h.tipoff,h.line,h.over_price,h.under_price,h.oi,h.ui,h.captured_at,
 count(*) peers,percentile_cont(0.5) within group(order by b.p)::numeric fair
 from priced h join priced b on h.capture_id=b.capture_id and h.event_id=b.event_id and h.market=b.market and h.player_id=b.player_id
 and h.tipoff=b.tipoff and h.line=b.line and b.book<>'hardrock'
 where h.book='hardrock'
 group by h.capture_id,h.event_id,h.market,h.player_id,h.tipoff,h.line,h.over_price,h.under_price,h.oi,h.ui,h.captured_at having count(*)>=2
), signals as (
 select *,case when fair/oi-1 >= (1-fair)/ui-1 then 'over' else 'under' end side,
 greatest(fair/oi-1,(1-fair)/ui-1) ev from consensus
), firsts as (
 select distinct on(event_id,market,player_id) * from signals where ev>=.02
 order by event_id,market,player_id,captured_at,capture_id
), ins as (
 insert into public.prop_shop_nba_crossbook_decisions(event_id,market,player_id,capture_id,tipoff,line,side,price,peer_count,peer_probability,estimated_ev)
 select event_id,market,player_id,capture_id,tipoff,line,side,case when side='over' then over_price else under_price end,peers,
 case when side='over' then fair else 1-fair end,ev from firsts
 on conflict(event_id,market,player_id) do nothing returning 1
) select count(*)::integer from ins;
$$;
revoke all on function public.prop_shop_nba_crossbook_freeze() from public,anon,authenticated;
grant execute on function public.prop_shop_nba_crossbook_freeze() to service_role;
-- Read only scheduling state. Daily limits are checked in the collector.
create function public.prop_shop_nba_crossbook_work() returns jsonb
language sql security invoker set search_path='' as $$
with timebox as (
 select statement_timestamp() n,date_trunc('day',statement_timestamp() at time zone 'UTC') at time zone 'UTC' d
), targets as (
 select p.event_id,max(p.tipoff) tipoff from public.prop_shop_nba_crossbook_pairs p,timebox t
 where p.tipoff<t.n-interval '4 hours' and p.tipoff>t.n-interval '72 hours'
 group by p.event_id having count(distinct p.tipoff)=1
), queue as (
 select e.event_id,e.tipoff from targets e,timebox t
 where not exists(select 1 from public.prop_shop_nba_crossbook_grade_attempts a where a.event_id=e.event_id and a.attempted_at>t.n-interval '4 hours')
 and (select count(*) from public.prop_shop_nba_crossbook_grade_attempts a where a.event_id=e.event_id)<3
 and exists(select 1 from public.prop_shop_nba_crossbook_pairs p where p.event_id=e.event_id
 and not exists(select 1 from public.prop_shop_nba_crossbook_results r where r.event_id=p.event_id and r.market=p.market and r.player_id=p.player_id))
 order by e.tipoff,e.event_id limit 1
)
select jsonb_build_object(
 'capture_count_today',(select count(distinct capture_id) from public.prop_shop_nba_crossbook_pairs,timebox where captured_at>=d),
 'last_capture',(select max(captured_at) from public.prop_shop_nba_crossbook_pairs),
 'grade_attempts_today',(select count(*) from public.prop_shop_nba_crossbook_grade_attempts,timebox where attempted_at>=d),
 'bytes',pg_catalog.pg_total_relation_size('public.prop_shop_nba_crossbook_pairs'::regclass)+pg_catalog.pg_total_relation_size('public.prop_shop_nba_crossbook_decisions'::regclass)+pg_catalog.pg_total_relation_size('public.prop_shop_nba_crossbook_results'::regclass)+pg_catalog.pg_total_relation_size('public.prop_shop_nba_crossbook_grade_attempts'::regclass),
 'grade_target',(select to_jsonb(q) from queue q));
$$;
revoke all on function public.prop_shop_nba_crossbook_work() from public,anon,authenticated;
grant execute on function public.prop_shop_nba_crossbook_work() to service_role;
-- Evaluate only frozen forward decisions, with final actual and an independently
-- captured latest Hard Rock main pair near tipoff. Price CLV only at same line.
create function public.prop_shop_nba_crossbook_report() returns jsonb
language sql security invoker set search_path='' as $$
with actuals as (
 select event_id,market,player_id,min(actual) actual from public.prop_shop_nba_crossbook_results
 group by 1,2,3 having count(distinct actual)=1
), scored as (
 select d.*,a.actual,c.line close_line,
 case when c.over_price>0 then 100.0/(100+c.over_price) else -c.over_price::numeric/(100-c.over_price) end ci,
 case when c.under_price>0 then 100.0/(100+c.under_price) else -c.under_price::numeric/(100-c.under_price) end cu,
 case when d.price>0 then 100.0/(100+d.price) else -d.price::numeric/(100-d.price) end entry_i
 from public.prop_shop_nba_crossbook_decisions d left join actuals a using(event_id,market,player_id)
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
 'exact_line_price_clv_count',count(fair_clv),'mean_fair_price_clv',avg(fair_clv)) from measured;
$$;
revoke all on function public.prop_shop_nba_crossbook_report() from public,anon,authenticated;
grant execute on function public.prop_shop_nba_crossbook_report() to service_role;
