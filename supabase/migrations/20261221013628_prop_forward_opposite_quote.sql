alter table public.prop_shop_odds_forward_entries
 add column opposite_american_odds integer,
 add column opposite_observed_at timestamptz,
 add constraint prop_forward_opposite_quote_valid check (
 (opposite_american_odds is null and opposite_observed_at is null)
 or (opposite_american_odds is not null and opposite_observed_at is not null
 and opposite_american_odds between -100000 and 100000 and abs(opposite_american_odds)>=100
 and opposite_observed_at>=forecast_at and opposite_observed_at<=board_fetched_at
 and opposite_observed_at<tipoff));
