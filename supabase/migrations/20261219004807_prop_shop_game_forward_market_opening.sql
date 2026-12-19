-- The first forecast may precede market opening by days. Preserve the
-- 15-minute price freshness and all pregame/append-only constraints.
alter table public.prop_shop_game_forward_markets
  drop constraint prop_shop_game_forward_markets_check2,
  drop constraint prop_shop_game_forward_markets_check3,
  add constraint prop_shop_game_forward_market_freshness
    check (recorded_at - observed_at <= interval '15 minutes'
       and recorded_at - forecast_at <= interval '7 days'),
  add constraint prop_shop_game_forward_market_observation_order
    check (observed_at >= forecast_at - interval '15 minutes');
