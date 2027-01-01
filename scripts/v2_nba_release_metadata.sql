-- Operator-only aggregate metadata; no quote payloads, IDs or odds.
select jsonb_build_object(
 'observed_at',clock_timestamp(),
 'manifests',coalesce((select jsonb_agg(jsonb_build_object('sport',sport,'fetched_at',fetched_at,
 'quote_count',quote_count,'quota',quota)) from public.prop_shop_odds_board_manifest
 where sport in('basketball_nba','football_nfl')),'[]'::jsonb),
 'refresh_states',coalesce((select jsonb_agg(jsonb_build_object('sport',sport,'status',status,
 'next_due_at',next_due_at,'attempted_at',attempted_at)) from public.prop_shop_odds_refresh_state
 where sport in('basketball_nba','football_nfl')),'[]'::jsonb)
) as metadata;
