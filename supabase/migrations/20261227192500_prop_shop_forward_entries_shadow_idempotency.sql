-- One shadow row per event/market/player/line/model; overlapping slots and
-- concurrent runs cannot insert a duplicate natural identity.
create unique index if not exists prop_shop_odds_forward_entries_shadow_natural_uidx
  on public.prop_shop_odds_forward_entries (
    sport,
    provider_event_id,
    provider_market,
    player_id,
    line,
    model_version
  )
  where model_version like 'shadow-mainline-%';
