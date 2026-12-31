-- Private aggregate evidence: no individual quotes, fixture identifiers, or selections.
-- The model and recorded two-sided main line were frozen before kickoff.
-- Retrospective direction checks are NOT a pre-registered betting strategy or proof of execution.
with paired as (
 select f.sport,f.cohort,f.model_version,h.engine_signature,f.market,
        f.forecast_at, f.last_observed_at, f.board_fetched_at, f.recorded_at, f.tipoff,
        f.model_value,f.market_value,f.first_price,f.second_price,
        h.actual_home-h.actual_away as actual_margin,h.actual_home+h.actual_away as actual_total,
        h.model_margin,h.model_total,h.model_home_probability,
        f.odds_assisted
 from public.prop_shop_game_forward_markets f
 join public.prop_shop_historical_game_references h
   on (f.sport,f.game_id,f.forecast_ref,f.model_version,f.provider_event_id) =
      (h.sport,h.game_id,h.forecast_ref,h.model_version,h.provider_event_id)
 where f.cohort='scheduled_primary'
   and f.forecast_at=h.forecast_at and f.forecast_start=h.forecast_start
   and f.forecast_at<=f.recorded_at and f.observed_at<=f.last_observed_at
   and f.last_observed_at<=f.board_fetched_at and f.board_fetched_at<=f.recorded_at
   and f.recorded_at<least(f.tipoff,h.tipoff)
   and f.recorded_at-f.observed_at<=interval '15 minutes'
   and h.tipoff<=h.graded_at and h.graded_at<=h.retrieved_at
   and (case f.market when 'spreads' then f.model_value=h.model_margin and f.first_line=-f.second_line and f.market_value=-f.first_line
                     when 'totals' then f.model_value=h.model_total and f.first_line=f.second_line and f.market_value=f.first_line
                     when 'h2h' then abs(f.model_value-h.model_home_probability)<1e-9 and f.first_line is null and f.second_line is null
       else false end)
), evaluated as (
 select *,
   case when last_observed_at<=forecast_at and board_fetched_at<=forecast_at then 'as_of_original_forecast' else 'later_pregame_decision' end as timing,
   case market when 'spreads' then actual_margin when 'totals' then actual_total when 'h2h' then (actual_margin>0)::int end as actual,
   case when market='h2h' then sign(model_value-0.5) else sign(model_value-market_value) end as direction,
   case when market='h2h' then sign(actual_margin) when market='spreads' then sign(actual_margin-market_value) when market='totals' then sign(actual_total-market_value) end as settled
 from paired
), graded as (
 select *,case when direction>0 then first_price when direction<0 then second_price end as selected_price,
   case when market='h2h' then power(model_value-actual,2) else abs(model_value-actual) end as model_error,
   case when market='h2h' then power(market_value-actual,2) else abs(market_value-actual) end as benchmark_error
 from evaluated where market<>'h2h' or actual_margin<>0
)
select sport,model_version,engine_signature,market,timing,count(*) as games,
    count(distinct (tipoff at time zone 'UTC')::date) as game_days,
    count(*) filter (where direction<>0) as directions,
    count(*) filter (where direction=0) as neutral,
    count(*) filter (where direction<>0 and settled=direction) as wins,
    count(*) filter (where direction<>0 and settled=-direction) as losses,
    count(*) filter (where direction<>0 and settled=0) as pushes,
    count(*) filter (where market='spreads' and direction*market_value<0) as underdog_directions,
    count(*) filter (where market='spreads' and direction*market_value>0) as favorite_directions,
    count(*) filter (where market='spreads' and direction*market_value<0 and settled=direction) as underdog_wins,
    count(*) filter (where market='spreads' and direction*market_value>0 and settled=direction) as favorite_wins,
    count(*) filter (where market='spreads' and market_value=0 and direction<>0) as pickem_directions,
    round(avg(sign(market_value)*(model_value-actual)) filter(where market='spreads' and market_value<>0)::numeric,4) as model_favorite_margin_bias,
    round(avg(sign(market_value)*(market_value-actual)) filter(where market='spreads' and market_value<>0)::numeric,4) as market_favorite_margin_bias,
    round(avg(model_error)::numeric,4) as model_error,
    round(avg(benchmark_error)::numeric,4) as benchmark_error,
    round(avg(case when direction=0 then null when settled=0 then 0 when settled=-direction then -1 when selected_price>0 then selected_price/100.0 else 100.0/abs(selected_price) end)::numeric,4) as retrospective_direction_roi,
    count(*) filter(where odds_assisted is not null) as assisted_receipts,
    false as promotion_approved
from graded
group by sport,model_version,engine_signature,market,timing
order by sport,model_version,engine_signature,market,timing;