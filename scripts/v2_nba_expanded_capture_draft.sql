-- REVIEW-ONLY DRAFT: do not apply to hosted Supabase until recovery and approval.
-- Separate append-only archive for the eight expanded NBA player markets.
-- No changes to existing core tables, grading, provider schedule or public access.
begin;
create schema prop_shop_v2_expanded_private;
revoke all on schema prop_shop_v2_expanded_private from public, anon, authenticated, service_role;
grant usage on schema prop_shop_v2_expanded_private to service_role;

create function prop_shop_v2_expanded_private.valid_capture(
 p_payload text,p_count integer,p_captured timestamptz,p_stored timestamptz
) returns boolean language plpgsql security invoker set search_path = pg_catalog as $$
declare items jsonb; r jsonb; tip timestamptz; os timestamptz; us timestamptz;
        l numeric; op numeric; up numeric;
begin
 if p_payload is null or p_count is null or p_captured is null or p_stored is null
    or not isfinite(p_captured) or not isfinite(p_stored)
    or p_captured>p_stored or p_stored-p_captured>interval '5 minutes'
    or p_count not between 1 and 2500 or octet_length(p_payload)>800000 then return false; end if;
 items:=p_payload::jsonb;
 if jsonb_typeof(items)<>'array' or jsonb_array_length(items)<>p_count then return false; end if;
 for r in select value from jsonb_array_elements(items) loop
  if jsonb_typeof(r)<>'object' or not (r ?& array['event_id','tipoff','book','market','player_id','line','over_price','under_price','over_seen_at','under_seen_at'])
     or (select count(*) from jsonb_object_keys(r))<>10 then return false; end if;
  if exists(select 1 from jsonb_each(r) kv where jsonb_typeof(kv.value) is distinct from
     case when kv.key in('line','over_price','under_price') then 'number' else 'string' end)
     then return false; end if;
  if r->>'event_id' !~ '^[0-9]+$' or r->>'player_id' !~ '^nba:[0-9]+$'
     or r->>'book' not in('hardrock','draftkings','fanduel','betmgm','pinnacle')
     or r->>'market' not in('player_points_rebounds_assists','player_points_rebounds','player_points_assists',
        'player_rebounds_assists','player_threes','player_steals','player_blocks','player_blocks_steals')
     or r->>'tipoff' !~ '(Z|[+-][0-9]{2}:[0-9]{2})$'
     or r->>'over_seen_at' !~ '(Z|[+-][0-9]{2}:[0-9]{2})$'
     or r->>'under_seen_at' !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then return false; end if;
  tip:=(r->>'tipoff')::timestamptz; os:=(r->>'over_seen_at')::timestamptz; us:=(r->>'under_seen_at')::timestamptz;
  l:=(r->>'line')::numeric; op:=(r->>'over_price')::numeric; up:=(r->>'under_price')::numeric;
  if not isfinite(tip) or not isfinite(os) or not isfinite(us)
     or tip<=p_captured+interval '2 minutes' or tip>p_captured+interval '24 hours' or p_stored>=tip
     or greatest(os,us)>p_captured or p_captured-least(os,us)>interval '5 minutes'
     or greatest(os,us)-least(os,us)>interval '2 minutes'
     or l<0 or l>=1000 or l*2<>trunc(l*2)
     or op<>trunc(op) or up<>trunc(up) or abs(op) not between 100 and 100000
     or abs(up) not between 100 and 100000 then return false; end if;
 end loop;
 if exists(select 1 from jsonb_array_elements(items) x group by x->>'event_id',x->>'book',x->>'market',x->>'player_id' having count(*)>1)
    or exists(select 1 from jsonb_array_elements(items) x group by x->>'event_id' having count(distinct (x->>'tipoff')::timestamptz)>1)
    then return false; end if;
 return true;
exception when data_exception then return false;
end;
$$;
revoke all on function prop_shop_v2_expanded_private.valid_capture(text,integer,timestamptz,timestamptz) from public,anon,authenticated,service_role;
grant execute on function prop_shop_v2_expanded_private.valid_capture(text,integer,timestamptz,timestamptz) to service_role;

create table public.prop_shop_v2_nba_expanded_captures (
 capture_id uuid primary key,
 captured_at timestamptz not null,
 stored_at timestamptz not null default clock_timestamp(),
 pair_count integer not null check(pair_count between 1 and 2500),
 payload text not null check(octet_length(payload) between 1 and 800000),
 object_digest text not null check(object_digest ~ '^[a-f0-9]{64}$'),
 source_digest text not null check(source_digest ~ '^[a-f0-9]{64}$'),
 check(object_digest=encode(sha256(convert_to(payload,'UTF8')),'hex')),
 check(prop_shop_v2_expanded_private.valid_capture(payload,pair_count,captured_at,stored_at))
);
create index prop_shop_v2_nba_expanded_captures_captured_at_idx on public.prop_shop_v2_nba_expanded_captures(captured_at);
alter table public.prop_shop_v2_nba_expanded_captures enable row level security;
revoke all on table public.prop_shop_v2_nba_expanded_captures from public,anon,authenticated,service_role;
grant select on table public.prop_shop_v2_nba_expanded_captures to service_role;
grant insert(capture_id,captured_at,pair_count,payload,object_digest,source_digest) on public.prop_shop_v2_nba_expanded_captures to service_role;
commit;
