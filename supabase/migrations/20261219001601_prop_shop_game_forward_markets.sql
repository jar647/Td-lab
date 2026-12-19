-- Append-only server evidence; no raw paid quotes exposed through client roles.
create table public.prop_shop_game_forward_markets (
 entry_key text primary key check (entry_key ~ '^[0-9a-f]{64}$'),
 sport text not null check (sport in ('NBA','NFL')),
 cohort text not null check (cohort in ('scheduled_primary','scheduled_candidate','interactive')),
 game_id text not null,
 forecast_ref text not null,
 model_version text not null,
 provider_event_id text not null,
 market text not null check (market in ('spreads','totals','h2h')),
 forecast_at timestamptz not null,
 forecast_start timestamptz not null,
 tipoff timestamptz not null,
 board_fetched_at timestamptz not null,
 observed_at timestamptz not null,
 last_observed_at timestamptz not null,
 recorded_at timestamptz not null default statement_timestamp(),
 model_value double precision not null,
 market_value double precision not null,
 first_price integer not null check (first_price <= -100 or first_price >= 100),
 second_price integer not null check (second_price <= -100 or second_price >= 100),
 first_line double precision,
 second_line double precision,
 check (forecast_at <= recorded_at and recorded_at < tipoff and tipoff <= forecast_start),
 check (observed_at <= last_observed_at and last_observed_at <= board_fetched_at and board_fetched_at <= recorded_at),
 check (recorded_at - observed_at <= interval '15 minutes' and recorded_at - forecast_at <= interval '15 minutes'),
 check (observed_at >= forecast_at - interval '15 minutes' and board_fetched_at <= forecast_at + interval '15 minutes'),
 check (
   (market = 'h2h' and first_line is null and second_line is null and model_value between 0 and 1 and market_value between 0 and 1)
   or (market = 'spreads' and first_line is not null and second_line is not null and second_line = -first_line and market_value = -first_line and model_value between -300 and 300 and market_value between -300 and 300)
   or (market = 'totals' and first_line is not null and second_line is not null and second_line = first_line and market_value = first_line and model_value between 0 and 600 and market_value between 0.5 and 600)
 )
);
alter table public.prop_shop_game_forward_markets enable row level security;
revoke all on table public.prop_shop_game_forward_markets from public, anon, authenticated, service_role;
grant select, insert on table public.prop_shop_game_forward_markets to service_role;
create index prop_shop_game_forward_markets_tipoff_idx on public.prop_shop_game_forward_markets(tipoff);
