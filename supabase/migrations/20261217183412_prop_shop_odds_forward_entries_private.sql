create table public.prop_shop_odds_forward_entries (
 entry_key text primary key check (entry_key ~ '^[0-9a-f]{64}$'),
 sport text not null check (sport in ('NBA','NFL')),
 game_id text not null,
 model_version text not null,
 player_id text not null,
 player_name text not null,
 market text not null,
 side text not null check (side in ('over','under')),
 line numeric not null check (line > 0 and line*2 = trunc(line*2)),
 matchup_score numeric not null check (matchup_score between 0 and 100),
 win_probability numeric not null check (win_probability between 0 and 1),
 push_probability numeric not null check (push_probability between 0 and 1),
 provider_event_id text not null,
 provider_market text not null,
 quote_side text not null,
 quote_line_type text not null check (quote_line_type in ('main','alternate','milestone')),
 american_odds integer not null check (abs(american_odds::bigint) between 100 and 100000),
 forecast_at timestamptz not null,
 observed_at timestamptz not null,
 board_fetched_at timestamptz not null,
 tipoff timestamptz not null,
 recorded_at timestamptz not null default statement_timestamp(),
 check (win_probability + push_probability <= 1),
 check (forecast_at <= observed_at and observed_at <= board_fetched_at and board_fetched_at <= recorded_at),
 check (recorded_at < tipoff and recorded_at - observed_at <= interval '15 minutes'),
 unique (sport, game_id, model_version, player_id, market, side, line)
);
alter table public.prop_shop_odds_forward_entries enable row level security;
revoke all on table public.prop_shop_odds_forward_entries from public, anon, authenticated, service_role;
grant select, insert on table public.prop_shop_odds_forward_entries to service_role;
create index prop_shop_forward_tipoff_idx on public.prop_shop_odds_forward_entries (tipoff, sport);
comment on table public.prop_shop_odds_forward_entries is 'Service-only immutable research entries, not placed bets. No browser access or public quote export.';
