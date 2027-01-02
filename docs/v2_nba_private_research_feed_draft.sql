-- NBA V2 REVIEW-ONLY draft. No hosted changes while REST quota is restricted.
-- One bounded, short-lived projection per approved account, never full odds.
begin;
create table public.prop_shop_v2_nba_research_feed (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  generation timestamptz not null,
  expires_at timestamptz,
  feed jsonb not null,
  check (octet_length(feed::text) between 1 and 65536),
  check ((jsonb_typeof(feed)='object'
     and feed->>'schema'='nba-v2-private-research-v1'
     and feed->'promotion'='false'::jsonb
     and feed->'plays'='[]'::jsonb
     and jsonb_typeof(feed->'candidates')='array'
     and jsonb_typeof(feed->'tickets')='array'
     and jsonb_array_length(feed->'candidates')<=40
     and jsonb_array_length(feed->'tickets')<=20) is true),
  check (((feed->>'status'='RESEARCH_ONLY' and expires_at is not null
    and feed->'reason'='null'::jsonb
    and (feed->>'evaluated_at')::timestamptz>=generation
    and (feed->>'evaluated_at')::timestamptz<expires_at
    and (feed->>'expires_at')::timestamptz=expires_at
    and expires_at<=generation+interval '5 minutes')
   or (feed->>'status'='HELD' and expires_at is null
    and jsonb_typeof(feed->'reason')='string'
    and feed->'evaluated_at'='null'::jsonb and feed->'expires_at'='null'::jsonb
    and feed->'candidates'='[]'::jsonb and feed->'tickets'='[]'::jsonb)) is true)
);
alter table public.prop_shop_v2_nba_research_feed enable row level security;
alter table public.prop_shop_v2_nba_research_feed force row level security;
revoke all on table public.prop_shop_v2_nba_research_feed from public, anon, authenticated, service_role;
grant select(feed) on public.prop_shop_v2_nba_research_feed to authenticated;
grant select, insert, update on public.prop_shop_v2_nba_research_feed to service_role;
create policy private_nba_research_owner on public.prop_shop_v2_nba_research_feed
for select to authenticated using (
  owner_id=(select auth.uid())
  and (select auth.jwt()->'app_metadata'->'prop_shop_capture')='true'::jsonb
  and (select auth.jwt()->'is_anonymous')='false'::jsonb
  and generation<=statement_timestamp()
  and expires_at>statement_timestamp()
  and feed->>'status'='RESEARCH_ONLY'
);

-- Service-only, invoker publication. Supplied generation is the authenticated
-- capture time, not upload time. A held result clears same/older evidence;
-- a late older capture or same-generation retry cannot restore it.
create function public.prop_shop_v2_publish_nba_research(p_owner uuid,p_generation timestamptz,p_feed jsonb)
returns boolean language plpgsql security invoker
set search_path=pg_catalog,public as $$
declare
  t timestamptz:=clock_timestamp();
  expiry timestamptz;
  evaluated timestamptz;
  n integer;
begin
  if p_owner is null or p_generation is null or p_generation>t or p_generation<=t-interval '5 minutes'
      or jsonb_typeof(p_feed) is distinct from 'object'
      or octet_length(p_feed::text)>65536
      or not (p_feed ?& array['schema','status','reason','evaluated_at','expires_at','candidates','tickets','promotion','plays'])
      or (select count(*) from jsonb_object_keys(p_feed))<>9 then
    raise exception 'Invalid private research publication';
  end if;
  if p_feed->>'status'='RESEARCH_ONLY' then
    evaluated:=(p_feed->>'evaluated_at')::timestamptz;
    expiry:=(p_feed->>'expires_at')::timestamptz;
    if evaluated is null or expiry is null or evaluated<p_generation or evaluated>t or expiry<=t
      or expiry>p_generation+interval '5 minutes' then
      raise exception 'Invalid private research chronology';
    end if;
  elsif p_feed->>'status' is distinct from 'HELD' then
    raise exception 'Invalid private research status';
  end if;
  insert into public.prop_shop_v2_nba_research_feed as current_feed(owner_id,generation,expires_at,feed)
    values(p_owner,p_generation,expiry,p_feed)
  on conflict(owner_id) do update set generation=excluded.generation,expires_at=excluded.expires_at,feed=excluded.feed
  where excluded.generation>current_feed.generation
     or (excluded.generation=current_feed.generation and excluded.feed->>'status'='HELD'
         and current_feed.feed->>'status'='RESEARCH_ONLY');
  get diagnostics n=row_count;
  return n=1;
end;
$$;
revoke all on function public.prop_shop_v2_publish_nba_research(uuid,timestamptz,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.prop_shop_v2_publish_nba_research(uuid,timestamptz,jsonb) to service_role;
commit;
