\set ON_ERROR_STOP on
-- Disposable PostgreSQL only; preceding tests established the Supabase roles.
reset role;
create table public.prop_shop_odds_history_events(
 sport text not null,provider_event_id text not null,commence_time timestamptz not null,closing jsonb not null,
 primary key(sport,provider_event_id));
alter table public.prop_shop_odds_history_events enable row level security;
grant select on public.prop_shop_odds_history_events to service_role;
insert into public.prop_shop_odds_history_events values
 ('basketball_nba','1','2026-12-17T02:00:00Z',
 '[{"market":"spreads","line_type":"main","price":-110,"opening_price":-105},{"market":"player_points","line_type":"main","price":-110},{"market":"spreads","line_type":"alternate"},{"market":"h2h","line_type":"main"},{"market":"spreads","line_type":"main","price":-110,"opening_price":-105},{"market":"totals","line_type":"main","is_stale":true}]'),
 ('football_nfl','1','2026-12-17T02:00:00Z','[{"market":"h2h","line_type":"main","price":100}]'),
 ('football_nfl','2','2026-12-17T02:00:00Z','[]'),
 ('basketball_nba','3','2026-12-17T02:00:00Z','{}'),
 ('basketball_nba','4','2026-12-17T02:00:00Z','[null]'),
 ('basketball_nba','5','2026-12-17T02:00:00Z','[{"market":"player_points","line_type":"main"}]');
insert into public.prop_shop_odds_history_events
select 'basketball_nba','6','2026-12-17T02:00:00Z',jsonb_agg(jsonb_build_object('market','h2h','line_type','main'))
from generate_series(1,501);
\i scripts/v2_nba_main_game_history_draft.sql
do $$
begin
 if has_function_privilege('anon','public.prop_shop_v2_nba_main_game_history(text)','EXECUTE') or
 has_function_privilege('authenticated','public.prop_shop_v2_nba_main_game_history(text)','EXECUTE') or
 not has_function_privilege('service_role','public.prop_shop_v2_nba_main_game_history(text)','EXECUTE') or
 (select prosecdef from pg_proc where oid='public.prop_shop_v2_nba_main_game_history(text)'::regprocedure) then
 raise exception 'Unsafe projected history permissions'; end if;
end $$;
set role service_role;
do $$
declare a jsonb; x text;
begin
 select closing into a from public.prop_shop_v2_nba_main_game_history('1');
 if a is distinct from '[{"market":"spreads","line_type":"main","price":-110,"opening_price":-105},{"market":"h2h","line_type":"main"},{"market":"spreads","line_type":"main","price":-110,"opening_price":-105},{"market":"totals","line_type":"main","is_stale":true}]'::jsonb then
 raise exception 'Projection altered original rows'; end if;
 if exists(select 1 from public.prop_shop_v2_nba_main_game_history('2')) then raise exception 'NFL row leaked';end if;
 select closing into a from public.prop_shop_v2_nba_main_game_history('5');
 if a is distinct from '[]'::jsonb then raise exception 'No game quote should be empty';end if;
 foreach x in array array['3','4','6','invalid'] loop
  begin
   perform public.prop_shop_v2_nba_main_game_history(x);
   raise exception 'Expected invalid archive rejection';
  exception when invalid_parameter_value then null; end;
 end loop;
end $$;
reset role;
-- Test SQL invoker permission enforcement, not just catalog flags.
set role authenticated;
do $$ begin
 begin perform public.prop_shop_v2_nba_main_game_history('1'); raise exception 'Authenticated execution permitted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
select 'NBA_MAIN_GAME_HISTORY_SQL_VERIFIED';
