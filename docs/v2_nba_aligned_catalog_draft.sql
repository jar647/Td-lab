-- REVIEW-ONLY: bounded read-only service-role catalog check. No receipt rows,
-- player data, quotes, identifiers or user data are selected.
begin;
create function public.prop_shop_v2_nba_aligned_catalog()
returns jsonb
language sql stable security invoker
set search_path = pg_catalog, public
as $catalog$
select jsonb_build_object('aligned_schema',to_jsonb(check_row),'observed_at',statement_timestamp())
from (
-- Read-only aligned receipt schema check; never select receipt contents.
with objects as (
 select to_regclass('public.prop_shop_v2_nba_prop_receipts') as tbl,
 to_regprocedure('public.prop_shop_v2_nba_stamp_prop_receipt()') as stamp_function
), flags as (
 select tbl is not null as table_present,stamp_function is not null as stamp_present,
 case when tbl is not null and stamp_function is not null
 and (select count(*) from pg_attribute where attrelid=tbl and attnum>0 and not attisdropped and
 attname in ('receipt_digest','game_id','tipoff','completed_at','payload','published_at','object_digest','payload_bytes','capture_slot'))=9 then
 coalesce((select relrowsecurity and relforcerowsecurity from pg_class where oid=tbl),false)
 and not has_any_column_privilege('anon',tbl,'SELECT,INSERT,UPDATE')
 and not has_any_column_privilege('authenticated',tbl,'SELECT,INSERT,UPDATE')
 and not has_table_privilege('anon',tbl,'DELETE,TRUNCATE')
 and not has_table_privilege('authenticated',tbl,'DELETE,TRUNCATE')
 and has_column_privilege('service_role',tbl,'receipt_digest','SELECT')
 and has_column_privilege('service_role',tbl,'receipt_digest','INSERT')
 and has_column_privilege('service_role',tbl,'payload','INSERT')
 and not has_column_privilege('service_role',tbl,'published_at','INSERT')
 and not has_column_privilege('service_role',tbl,'object_digest','INSERT')
 and not has_column_privilege('service_role',tbl,'payload_bytes','INSERT')
 and not has_column_privilege('service_role',tbl,'capture_slot','INSERT')
 and not has_any_column_privilege('service_role',tbl,'UPDATE')
 and not has_table_privilege('service_role',tbl,'DELETE,TRUNCATE')
 and exists(select 1 from pg_proc where oid=stamp_function and not prosecdef)
 and not has_function_privilege('anon',stamp_function,'EXECUTE')
 and not has_function_privilege('authenticated',stamp_function,'EXECUTE')
 and not has_function_privilege('service_role',stamp_function,'EXECUTE')
 and exists(select 1 from pg_trigger where tgrelid=tbl and tgfoid=stamp_function and not tgisinternal
     and tgenabled in ('O','A') and (tgtype::integer & 7)=7)
 and exists(select 1 from pg_constraint where conrelid=tbl and contype='p')
 and exists(select 1 from pg_constraint where conrelid=tbl and contype='u' and pg_get_constraintdef(oid) like '%capture_slot%')
 else false end as permissions_verified
 from objects
)
select case when table_present and stamp_present and permissions_verified then
 'ALIGNED_SCHEMA_VERIFIED' else 'ALIGNED_SCHEMA_HELD' end as status,
 table_present,stamp_present,permissions_verified,false as promotion from flags
) as check_row;
$catalog$;
revoke all on function public.prop_shop_v2_nba_aligned_catalog() from public, anon, authenticated, service_role;
grant execute on function public.prop_shop_v2_nba_aligned_catalog() to service_role;
commit;
