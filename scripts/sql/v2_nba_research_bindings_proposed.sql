-- Proposed V2-only schema. Tested in an isolated PostgreSQL database.
-- Do not apply to the connected database until the live migration is reviewed.
begin;
create table public.prop_shop_v2_nba_research_bindings (
  forecast_id text primary key check (forecast_id ~ '^[a-f0-9]{64}$'),
  entry_key text not null unique check (entry_key ~ '^[a-f0-9]{64}$'),
  binding_digest text not null check (binding_digest ~ '^[a-f0-9]{64}$'),
  receipt_digest text not null check (receipt_digest ~ '^[a-f0-9]{64}$'),
  forecast_digest text not null check (forecast_digest ~ '^[a-f0-9]{64}$'),
  engine_version text not null check (length(engine_version) between 1 and 200),
  forecast_ref text not null check (length(forecast_ref) between 1 and 2000),
  model_version text not null check (length(model_version) between 1 and 200),
  game_id text not null check (length(game_id) between 1 and 100),
  provider_event_id text not null check (length(provider_event_id) between 1 and 200),
  sport text not null check (sport='NBA'),
  cohort text not null check (cohort='scheduled_primary'),
  source text not null check (source='finalized_private_board_v1'),
  book text not null check (book='hardrockbet'),
  market text not null check (market='spreads'),
  forecast_at timestamptz not null,
  forecast_start timestamptz not null,
  tipoff timestamptz not null,
  board_fetched_at timestamptz not null,
  observed_at timestamptz not null,
  last_observed_at timestamptz not null,
  recorded_at timestamptz not null,
  stored_at timestamptz not null default clock_timestamp(),
  model_value numeric not null check (model_value between -100 and 100),
  market_value numeric not null,
  first_line numeric not null check (first_line between -60 and 60 and first_line*2=trunc(first_line*2)),
  second_line numeric not null check (second_line=-first_line),
  first_price integer not null check (first_price between -100000 and -100 or first_price between 100 and 100000),
  second_price integer not null check (second_price between -100000 and -100 or second_price between 100 and 100000),
  settlement_verified boolean not null default false check (not settlement_verified),
  promotion boolean not null default false check (not promotion),
  check (market_value=-first_line),
  check (forecast_start=tipoff and forecast_at<=observed_at and observed_at<=last_observed_at
    and last_observed_at<=board_fetched_at and board_fetched_at<=recorded_at and recorded_at<tipoff),
  check (last_observed_at-observed_at<=interval '2 minutes' and recorded_at-observed_at<=interval '5 minutes'
    and recorded_at-forecast_at<=interval '7 days')
);
alter table public.prop_shop_v2_nba_research_bindings enable row level security;
alter table public.prop_shop_v2_nba_research_bindings force row level security;
-- Supabase may auto-grant default privileges on exposed public tables.
revoke all on table public.prop_shop_v2_nba_research_bindings from public, anon, authenticated, service_role;
grant select, insert on table public.prop_shop_v2_nba_research_bindings to service_role;
create policy v2_bindings_server_select on public.prop_shop_v2_nba_research_bindings for select to service_role using (true);
create policy v2_bindings_server_insert on public.prop_shop_v2_nba_research_bindings for insert to service_role with check (true);
-- A client's recorded_at alone must never authorize a late write.
create function public.prop_shop_v2_nba_binding_pregame_guard()
returns trigger language plpgsql security invoker set search_path=pg_catalog as $$
begin
  new.stored_at := clock_timestamp();
  if new.stored_at>=new.tipoff
    or new.recorded_at>new.stored_at+interval '5 seconds'
    or new.stored_at-new.recorded_at>interval '60 seconds'
    or new.stored_at-new.observed_at>interval '5 minutes'
  then raise exception 'V2 binding outside live pregame write window' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function public.prop_shop_v2_nba_binding_pregame_guard() from public, anon, authenticated, service_role;
create trigger v2_binding_pregame_guard before insert on public.prop_shop_v2_nba_research_bindings
for each row execute function public.prop_shop_v2_nba_binding_pregame_guard();
commit;
