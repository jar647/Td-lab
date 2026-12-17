-- Reference of applied private odds schema migrations, in application order.
create table if not exists public.prop_shop_odds_current (
  sport text primary key check (sport in ('basketball_nba','football_nfl')),
  fetched_at timestamptz not null,
  quota jsonb not null default '{}'::jsonb check (jsonb_typeof(quota)='object'),
  quote_count integer not null check (quote_count > 0),
  markets jsonb not null check (jsonb_typeof(markets)='array' and jsonb_array_length(markets)=quote_count)
);
alter table public.prop_shop_odds_current enable row level security;
revoke all on public.prop_shop_odds_current from public, anon, authenticated;
grant select, insert, update on public.prop_shop_odds_current to service_role;
comment on table public.prop_shop_odds_current is 'Server-only latest Hard Rock boards; never publish raw board or reusable archives to the public repository.';

create or replace function public.prop_shop_store_odds(p_sport text, p_fetched_at timestamptz, p_quota jsonb, p_markets jsonb)
returns integer language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  if p_sport not in ('basketball_nba','football_nfl') or p_fetched_at > now() + interval '30 seconds'
     or p_fetched_at < now() - interval '5 minutes' or jsonb_typeof(p_markets) is distinct from 'array' or jsonb_typeof(p_quota) is distinct from 'object'
  then raise exception 'invalid odds batch'; end if;
  n := jsonb_array_length(p_markets);
  if n = 0 or n > 100000 then raise exception 'invalid odds batch count'; end if;
  insert into public.prop_shop_odds_current (sport,fetched_at,quota,quote_count,markets)
  values (p_sport,p_fetched_at,p_quota,n,p_markets)
  on conflict (sport) do update set fetched_at=excluded.fetched_at,quota=excluded.quota,quote_count=excluded.quote_count,markets=excluded.markets
  where public.prop_shop_odds_current.fetched_at < excluded.fetched_at;
  if not found then raise exception 'odds batch is not newer'; end if;
  return n;
end;
$$;
revoke all on function public.prop_shop_store_odds(text,timestamptz,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.prop_shop_store_odds(text,timestamptz,jsonb,jsonb) to service_role;


alter table public.prop_shop_odds_current add column if not exists event_starts timestamptz[] not null default '{}'::timestamptz[];
create or replace function public.prop_shop_store_odds(p_sport text, p_fetched_at timestamptz, p_quota jsonb, p_markets jsonb)
returns integer language plpgsql security invoker set search_path = '' as $$
declare n integer; starts timestamptz[];
begin
  if p_sport not in ('basketball_nba','football_nfl') or p_fetched_at > now() + interval '30 seconds'
     or p_fetched_at < now() - interval '5 minutes' or jsonb_typeof(p_markets) is distinct from 'array' or jsonb_typeof(p_quota) is distinct from 'object'
  then raise exception 'invalid odds batch'; end if;
  n := jsonb_array_length(p_markets);
  if n = 0 or n > 100000 then raise exception 'invalid odds batch count'; end if;
  select array_agg(distinct (r->>'commence_time')::timestamptz order by (r->>'commence_time')::timestamptz)
  into starts from jsonb_array_elements(p_markets) as r
  where (r->>'commence_time')::timestamptz > p_fetched_at;
  if starts is null or cardinality(starts) = 0 then raise exception 'no future event'; end if;
  insert into public.prop_shop_odds_current (sport,fetched_at,quota,quote_count,markets,event_starts)
  values (p_sport,p_fetched_at,p_quota,n,p_markets,starts)
  on conflict (sport) do update set fetched_at=excluded.fetched_at,quota=excluded.quota,quote_count=excluded.quote_count,markets=excluded.markets,event_starts=excluded.event_starts
  where public.prop_shop_odds_current.fetched_at < excluded.fetched_at;
  if not found then raise exception 'odds batch is not newer'; end if;
  return n;
end;
$$;
revoke all on function public.prop_shop_store_odds(text,timestamptz,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.prop_shop_store_odds(text,timestamptz,jsonb,jsonb) to service_role;

create table if not exists public.prop_shop_odds_refresh_state (
  sport text primary key check (sport in ('basketball_nba','football_nfl')),
  attempted_at timestamptz not null,
  next_due_at timestamptz not null check (next_due_at >= attempted_at),
  status text not null check (status in ('ok','unavailable','rate_limited','reserve','storage_unavailable'))
);
alter table public.prop_shop_odds_refresh_state enable row level security;
revoke all on public.prop_shop_odds_refresh_state from public,anon,authenticated;
grant select,insert,update on public.prop_shop_odds_refresh_state to service_role;

create table if not exists public.prop_shop_odds_board_chunks (
 sport text not null check (sport in ('basketball_nba','football_nfl')),
 fetched_at timestamptz not null,
 provider_event_id text not null,
 chunk_index integer not null check (chunk_index>=0),
 quote_count integer not null check (quote_count>0),
 markets jsonb not null check (jsonb_typeof(markets)='array' and jsonb_array_length(markets)=quote_count),
 primary key(sport,fetched_at,provider_event_id,chunk_index)
);
create table if not exists public.prop_shop_odds_board_manifest (
 sport text primary key check (sport in ('basketball_nba','football_nfl')),
 fetched_at timestamptz not null,
 quota jsonb not null check (jsonb_typeof(quota)='object'),
 quote_count integer not null check (quote_count>0),
 event_starts timestamptz[] not null,
 chunk_count integer not null check (chunk_count>0)
);
alter table public.prop_shop_odds_board_chunks enable row level security;
alter table public.prop_shop_odds_board_manifest enable row level security;
revoke all on public.prop_shop_odds_board_chunks,public.prop_shop_odds_board_manifest from public,anon,authenticated;
grant select,insert,update,delete on public.prop_shop_odds_board_chunks to service_role;
grant select,insert,update on public.prop_shop_odds_board_manifest to service_role;
create or replace function public.prop_shop_finalize_board(p_sport text,p_fetched_at timestamptz,p_quota jsonb,p_event_starts timestamptz[],p_expected_chunks integer,p_expected_quotes integer)
returns integer language plpgsql security invoker set search_path='' as $$
declare actual_chunks integer; actual_quotes bigint;
begin
 if p_sport not in ('basketball_nba','football_nfl') or p_fetched_at > now()+interval '30 seconds'
    or p_fetched_at < now()-interval '5 minutes' or p_expected_quotes<=0 or p_expected_quotes>100000
    or p_expected_chunks<=0 or p_expected_chunks>300 or cardinality(p_event_starts)=0 or jsonb_typeof(p_quota) is distinct from 'object'
 then raise exception 'invalid board manifest'; end if;
 select count(*),coalesce(sum(quote_count),0) into actual_chunks,actual_quotes
 from public.prop_shop_odds_board_chunks where sport=p_sport and fetched_at=p_fetched_at;
 if actual_chunks<>p_expected_chunks or actual_quotes<>p_expected_quotes then raise exception 'incomplete board'; end if;
 insert into public.prop_shop_odds_board_manifest(sport,fetched_at,quota,quote_count,event_starts,chunk_count)
 values(p_sport,p_fetched_at,p_quota,p_expected_quotes,p_event_starts,p_expected_chunks)
 on conflict(sport) do update set fetched_at=excluded.fetched_at,quota=excluded.quota,quote_count=excluded.quote_count,event_starts=excluded.event_starts,chunk_count=excluded.chunk_count
 where public.prop_shop_odds_board_manifest.fetched_at < excluded.fetched_at;
 if not found then raise exception 'board not newer'; end if;
 -- Keep earlier generations briefly for readers, without retaining a bulk history.
 delete from public.prop_shop_odds_board_chunks where sport=p_sport and fetched_at<p_fetched_at-interval '2 hours';
 return p_expected_quotes;
end;
$$;
revoke all on function public.prop_shop_finalize_board(text,timestamptz,jsonb,timestamptz[],integer,integer) from public,anon,authenticated;
grant execute on function public.prop_shop_finalize_board(text,timestamptz,jsonb,timestamptz[],integer,integer) to service_role;