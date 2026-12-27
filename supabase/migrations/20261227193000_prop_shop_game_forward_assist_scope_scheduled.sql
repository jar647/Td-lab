-- Allow scheduled_primary NFL game-market rows alongside the existing
-- interactive assisted rows. Old allowed values stay valid.
alter table public.prop_shop_game_forward_markets
  drop constraint if exists game_forward_assist_scope;

alter table public.prop_shop_game_forward_markets
  add constraint game_forward_assist_scope check (
    odds_assisted is null or (
      sport = 'NFL'
      and cohort in ('interactive', 'scheduled_primary')
      and market = 'spreads'
      and jsonb_typeof(odds_assisted) = 'object'
      and odds_assisted->>'source' in (
        'VERIFIED_FORECAST_FORWARD_EXACT_QUOTE',
        'SCHEDULED_FULL_SCALE_FORECAST_FORWARD_EXACT_QUOTE'
      )
      and odds_assisted->>'status' = 'RESEARCH_ONLY'
      and (odds_assisted->>'as_of')::timestamptz >= forecast_at
      and (odds_assisted->>'as_of')::timestamptz < tipoff
    )
  );
