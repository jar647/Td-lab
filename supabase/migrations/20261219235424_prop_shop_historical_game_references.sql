-- Private retrospective references. NOT a live or reusable raw odds feed.
create table public.prop_shop_historical_game_references (
 entry_key text primary key check (entry_key ~ '^[0-9a-f]{64}$'),
 reference_version text not null check (reference_version = 'synchronized-balanced-v1'),
 sport text not null check (sport in ('NBA','NFL')),
 game_id text not null,
 forecast_ref text not null,
 model_version text not null,
 engine_signature text not null,
 provider_event_id text not null,
 forecast_at timestamptz not null,
 forecast_start timestamptz not null,
 tipoff timestamptz not null,
 graded_at timestamptz not null,
 retrieved_at timestamptz not null default statement_timestamp(),
 actual_home integer not null check (actual_home between 0 and 300),
 actual_away integer not null check (actual_away between 0 and 300),
 model_margin double precision not null check (model_margin between -300 and 300),
 model_total double precision not null check (model_total between 0 and 600),
 model_home_probability double precision check (model_home_probability between 0 and 1),
 spread_ref double precision,
 spread_at timestamptz,
 total_ref double precision,
 total_at timestamptz,
 ml_ref double precision,
 ml_at timestamptz,
 unique (reference_version,sport,provider_event_id),
 unique (reference_version,sport,game_id,forecast_start),
 check (forecast_at < tipoff and tipoff <= forecast_start
        and forecast_start-tipoff <= interval '30 minutes'
        and forecast_start <= graded_at and graded_at <= retrieved_at),
 check ((spread_ref is null and spread_at is null) or
        (spread_ref is not null and spread_at is not null and spread_ref between -300 and 300
         and spread_at between forecast_at-interval '15 minutes' and least(tipoff-interval '2 minutes',forecast_at+interval '7 days'))),
 check ((total_ref is null and total_at is null) or
        (total_ref is not null and total_at is not null and total_ref between 0.5 and 600
         and total_at between forecast_at-interval '15 minutes' and least(tipoff-interval '2 minutes',forecast_at+interval '7 days'))),
 check ((ml_ref is null and ml_at is null) or
        (ml_ref is not null and ml_at is not null and ml_ref > 0 and ml_ref < 1
         and ml_at between forecast_at-interval '15 minutes' and least(tipoff-interval '2 minutes',forecast_at+interval '7 days')))
);
alter table public.prop_shop_historical_game_references enable row level security;
revoke all on table public.prop_shop_historical_game_references from public, anon, authenticated, service_role;
grant select, insert on table public.prop_shop_historical_game_references to service_role;
create index prop_shop_historical_game_references_sport_engine_idx
 on public.prop_shop_historical_game_references (sport,engine_signature,forecast_start);
