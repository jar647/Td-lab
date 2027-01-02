-- Read-only aggregate preflight. No odds, account IDs, feed, or credentials.
-- A missing or changed deployment is a hold; live owner/anon acceptance
-- remains separately required. Only run after authenticated REST recovery.
with objects as (
 select to_regclass('public.prop_shop_v2_nba_research_feed') as tbl,
 to_regprocedure('public.prop_shop_v2_publish_nba_research(uuid,timestamp with time zone,jsonb)') as publisher
), flags as (
 select tbl is not null as table_present,publisher is not null as publisher_present,
 case when tbl is not null and publisher is not null then
 coalesce((select relrowsecurity and relforcerowsecurity from pg_class where oid=tbl),false)
 and (select count(*) from pg_attribute where attrelid=tbl and attnum>0 and not attisdropped)=4
 and (select count(*) from pg_attribute where attrelid=tbl and attnum>0 and not attisdropped and attname in ('owner_id','generation','expires_at','feed'))=4
 and exists(select 1 from pg_constraint where conrelid=tbl and contype='p')
 and exists(select 1 from pg_constraint where conrelid=tbl and contype='f')
 and (select count(*) from pg_constraint where conrelid=tbl and contype='c')>=3
 and not has_any_column_privilege('anon',tbl,'SELECT,INSERT,UPDATE')
 and not has_table_privilege('anon',tbl,'DELETE,TRUNCATE')
 and has_column_privilege('authenticated',tbl,'feed','SELECT')
 and not has_column_privilege('authenticated',tbl,'owner_id','SELECT')
 and not has_column_privilege('authenticated',tbl,'generation','SELECT')
 and not has_column_privilege('authenticated',tbl,'expires_at','SELECT')
 and not has_any_column_privilege('authenticated',tbl,'INSERT,UPDATE')
 and not has_table_privilege('authenticated',tbl,'DELETE,TRUNCATE')
 and has_table_privilege('service_role',tbl,'SELECT')
 and has_table_privilege('service_role',tbl,'INSERT')
 and has_table_privilege('service_role',tbl,'UPDATE')
 and not has_table_privilege('service_role',tbl,'DELETE,TRUNCATE')
 and (select count(*) from pg_policy where polrelid=tbl)=1
 and exists(select 1 from pg_policy where polrelid=tbl and polname='private_nba_research_owner'
  and polcmd='r' and polpermissive and polwithcheck is null
  and polroles=array[(select oid from pg_roles where rolname='authenticated')]::oid[]
  and replace(replace(regexp_replace(lower(pg_get_expr(polqual,polrelid)),'[[:space:]()]','','g'),'as"?column?"',''),'asuid','')
   = 'owner_id=selectauth.uidandselectauth.jwt->''app_metadata''::text->''prop_shop_capture''::text=''true''::jsonbandselectauth.jwt->''is_anonymous''::text=''false''::jsonbandgeneration<=statement_timestampandexpires_at>statement_timestampandfeed->>''status''::text=''research_only''::text')
 and exists(select 1 from pg_proc where oid=publisher and not prosecdef and prorettype='boolean'::regtype
  and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='44ecf9e89a49a0d2bfefede3f5c3198df005fbb38e5f74f40c18ad16fea51e4a')
 and not has_function_privilege('anon',publisher,'EXECUTE')
 and not has_function_privilege('authenticated',publisher,'EXECUTE')
 and has_function_privilege('service_role',publisher,'EXECUTE')
 else false end as permissions_verified
 from objects
)
select case when table_present and publisher_present and permissions_verified then 'PRIVATE_RESEARCH_SCHEMA_VERIFIED'
 else 'PRIVATE_RESEARCH_SCHEMA_HELD' end as status,
 table_present,publisher_present,permissions_verified,false as promotion
from flags;
