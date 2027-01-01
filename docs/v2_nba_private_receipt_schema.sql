-- REVIEW-ONLY SQL. Do not apply until the known REST quota restriction is
-- cleared and an authorized schema verification is performed. NBA V2 only.
begin;
create table public.prop_shop_v2_nba_prop_receipts (
  receipt_digest text primary key check (receipt_digest ~ '^[a-f0-9]{64}$'),
  game_id text not null check (game_id ~ '^[0-9]+$'),
  tipoff timestamptz not null,
  completed_at timestamptz not null,
  payload text not null,
  published_at timestamptz not null,
  object_digest text not null check (object_digest ~ '^[a-f0-9]{64}$'),
  payload_bytes integer not null check (payload_bytes between 1 and 1500000),
  capture_slot smallint not null check (capture_slot between 0 and 2),
  unique(game_id, tipoff, capture_slot),
  check (completed_at <= published_at and published_at < tipoff),
  check (octet_length(payload) = payload_bytes)
);
create index prop_shop_v2_nba_prop_receipts_tipoff
  on public.prop_shop_v2_nba_prop_receipts(tipoff);

-- No definer, no browser policy. The trigger sets the actual server clock,
-- object hash and slot; none of those may be supplied by the service caller.
create function public.prop_shop_v2_nba_stamp_prop_receipt()
returns trigger language plpgsql security invoker
set search_path = pg_catalog, public as $$
declare p jsonb;
begin
  new.published_at := clock_timestamp();
  new.payload_bytes := octet_length(new.payload);
  if new.payload_bytes is null or new.payload_bytes not between 1 and 1500000
     or new.completed_at is null or new.tipoff is null
     or new.completed_at > new.published_at
     or new.published_at - new.completed_at > interval '120 seconds'
     or new.tipoff <= new.published_at + interval '2 seconds'
     or new.tipoff - new.published_at >= interval '6 hours' then
    raise exception 'Invalid pregame receipt publication window';
  end if;
  p := new.payload::jsonb;
  if jsonb_typeof(p) is distinct from 'object'
     or p->>'schema' is distinct from 'nba-aligned-prop-evidence-v2'
     or p->>'status' is distinct from 'RESEARCH_ONLY'
     or p->'promotion' is distinct from 'false'::jsonb
     or p->'draws' is distinct from '100000'::jsonb
     or p->>'digest' is distinct from new.receipt_digest
     or p#>>'{fixture,game_id}' is distinct from new.game_id
     or ((p#>>'{fixture,starts_at}')::timestamptz) is distinct from new.tipoff
     or ((p->>'completed_at')::timestamptz) is distinct from new.completed_at
     or jsonb_typeof(p->'players') is distinct from 'array'
     or jsonb_array_length(p->'players') not between 1 and 50 then
    raise exception 'Invalid private receipt provenance';
  end if;
  new.object_digest := encode(sha256(convert_to(new.payload,'UTF8')),'hex');
  new.capture_slot := floor(extract(epoch from (new.tipoff-new.published_at))/7200)::smallint;
  return new;
end;
$$;
create trigger prop_shop_v2_nba_prop_receipt_stamp
before insert on public.prop_shop_v2_nba_prop_receipts
for each row execute function public.prop_shop_v2_nba_stamp_prop_receipt();

alter table public.prop_shop_v2_nba_prop_receipts enable row level security;
alter table public.prop_shop_v2_nba_prop_receipts force row level security;
revoke all on table public.prop_shop_v2_nba_prop_receipts from public, anon, authenticated, service_role;
revoke all on function public.prop_shop_v2_nba_stamp_prop_receipt() from public, anon, authenticated, service_role;
grant insert(receipt_digest,game_id,tipoff,completed_at,payload)
  on public.prop_shop_v2_nba_prop_receipts to service_role;
grant select(receipt_digest,game_id,tipoff,completed_at,payload,published_at,object_digest,payload_bytes,capture_slot)
  on public.prop_shop_v2_nba_prop_receipts to service_role;
-- No UPDATE, DELETE, TRUNCATE or browser grants. Operator-only bounded
-- retention after the research window, separately reviewed; no cron enabled.
commit;
