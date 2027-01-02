-- Review-only private service-role metadata RPC. No quote rows or identifiers.
begin;
create function public.prop_shop_v2_nba_expanded_catalog()
returns jsonb language sql stable security invoker
set search_path = pg_catalog, public
as $catalog$
select public.prop_shop_v2_nba_aligned_catalog() ||
 jsonb_build_object('expanded_schema',to_jsonb(check_row))
from (
-- Read-only, aggregate deployment preflight. No receipt data is returned.
-- Run on the private project only after REST recovery; absence is a normal hold.
with objects as (
 select to_regclass('public.prop_shop_v2_nba_expanded_captures') as tbl,
 case when to_regnamespace('prop_shop_v2_expanded_private') is not null then
 to_regprocedure('prop_shop_v2_expanded_private.valid_capture(text,integer,timestamp with time zone,timestamp with time zone)') end as validator
), flags as (
 select tbl is not null as table_present,validator is not null as validator_present,
 case when tbl is not null and validator is not null
  and (select count(*) from pg_attribute where attrelid=tbl and attnum>0 and not attisdropped
       and attname in ('capture_id','captured_at','stored_at','pair_count','payload','object_digest','source_digest'))=7 then
  coalesce((select relrowsecurity from pg_class where oid=tbl),false)
  and not has_any_column_privilege('anon',tbl,'SELECT,INSERT,UPDATE')
  and not has_any_column_privilege('authenticated',tbl,'SELECT,INSERT,UPDATE')
  and not has_table_privilege('anon',tbl,'DELETE,TRUNCATE')
  and not has_table_privilege('authenticated',tbl,'DELETE,TRUNCATE')
  and has_table_privilege('service_role',tbl,'SELECT')
  and has_column_privilege('service_role',tbl,'source_digest','INSERT')
  and has_column_privilege('service_role',tbl,'payload','INSERT')
  and not has_column_privilege('service_role',tbl,'stored_at','INSERT')
  and not has_any_column_privilege('service_role',tbl,'UPDATE')
  and not has_table_privilege('service_role',tbl,'DELETE,TRUNCATE')
  and exists(select 1 from pg_proc where oid=validator and not prosecdef)
  and not has_function_privilege('anon',validator,'EXECUTE')
  and not has_function_privilege('authenticated',validator,'EXECUTE')
  and has_function_privilege('service_role',validator,'EXECUTE')
  and exists(select 1 from pg_constraint where conrelid=tbl and contype='p')
  and exists(select 1 from pg_constraint where conrelid=tbl and contype='c' and pg_get_constraintdef(oid) like '%valid_capture%')
  and exists(select 1 from pg_constraint where conrelid=tbl and contype='c' and pg_get_constraintdef(oid) like '%sha256%')
  else false end as permissions_verified
 from objects
)
select case when table_present and validator_present and permissions_verified
 then 'EXPANDED_SCHEMA_VERIFIED' else 'EXPANDED_SCHEMA_HELD' end as status,
 table_present,validator_present,permissions_verified,false as promotion
from flags
) as check_row;
$catalog$;
revoke all on function public.prop_shop_v2_nba_expanded_catalog() from public, anon, authenticated, service_role;
grant execute on function public.prop_shop_v2_nba_expanded_catalog() to service_role;
commit;
