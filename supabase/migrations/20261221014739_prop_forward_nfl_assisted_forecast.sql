alter table public.prop_shop_game_forward_markets add column odds_assisted jsonb;
alter table public.prop_shop_game_forward_markets add constraint game_forward_assist_scope check (
 odds_assisted is null or (sport='NFL' and cohort='interactive' and market='spreads'
 and jsonb_typeof(odds_assisted)='object' and odds_assisted->>'source'='VERIFIED_FORECAST_FORWARD_EXACT_QUOTE'
 and odds_assisted->>'status'='RESEARCH_ONLY' and (odds_assisted->>'as_of')::timestamptz >= forecast_at
 and (odds_assisted->>'as_of')::timestamptz < tipoff));
