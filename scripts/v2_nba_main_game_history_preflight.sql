-- Aggregate read-only catalog check for the optional main-game projection.
with f as (
 select to_regprocedure('public.prop_shop_v2_nba_main_game_history(text)') as oid
), flags as (
 select oid is not null as present,
 case when oid is not null then
  coalesce((select not prosecdef and provolatile='s' and
   proconfig @> array['search_path=pg_catalog']::text[]
   from pg_proc where pg_proc.oid=f.oid),false)
  and has_function_privilege('service_role',oid,'EXECUTE')
  and not has_function_privilege('anon',oid,'EXECUTE')
  and not has_function_privilege('authenticated',oid,'EXECUTE')
 else false end as restricted
 from f
)
select case when present and restricted then 'NBA_MAIN_GAME_HISTORY_SCHEMA_VERIFIED'
 else 'NBA_MAIN_GAME_HISTORY_SCHEMA_HELD' end as status,present,restricted,false as promotion from flags;
