-- Read-only catalog verification. No market rows, writes, or schema changes.
-- The reference is generated from the isolated, reviewed PostgreSQL schema.
with expected as (select '46fda3cad9bbd3c6957264c07cfe723fbab1ed1e239f372b0883d313830a56e5'::text as fingerprint), -- verified PostgreSQL 17 reference
target as (
 select c.oid,c.relowner,c.relacl,c.relkind,c.relrowsecurity,c.relforcerowsecurity
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relname='prop_shop_v2_nba_research_bindings'
), guard as (
 select p.oid,p.proowner,p.proacl,p.prosrc,p.prosecdef,p.proconfig,p.prorettype,p.prolang
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='prop_shop_v2_nba_binding_pregame_guard' and p.pronargs=0
), roles as (
 select (select oid from pg_roles where rolname='anon') as anon,
        (select oid from pg_roles where rolname='authenticated') as authenticated,
        (select oid from pg_roles where rolname='service_role') as service_role
), structure as (
 select jsonb_build_object(
  'columns',(select jsonb_agg(jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid),a.attidentity,a.attgenerated) order by a.attnum)
    from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum where a.attrelid=t.oid and a.attnum>0 and not a.attisdropped),
  'constraints',(select jsonb_agg(jsonb_build_array(c.conname,c.contype,c.convalidated,c.condeferrable,pg_get_constraintdef(c.oid,false)) order by c.conname)
    from pg_constraint c where c.conrelid=t.oid),
  'policies',(select jsonb_agg(jsonb_build_array(p.polname,p.polcmd,p.polpermissive,
     (select jsonb_agg(case when x=0 then 'public' else (select rolname from pg_roles where oid=x) end order by x) from unnest(p.polroles) x),
     pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid)) order by p.polname) from pg_policy p where p.polrelid=t.oid),
  'triggers',(select jsonb_agg(jsonb_build_array(tr.tgname,tr.tgenabled,pg_get_triggerdef(tr.oid,false)) order by tr.tgname)
    from pg_trigger tr where tr.tgrelid=t.oid and not tr.tgisinternal),
  'indexes',(select jsonb_agg(jsonb_build_array(i.indisvalid,i.indisready,i.indisunique,pg_get_indexdef(i.indexrelid)) order by pg_get_indexdef(i.indexrelid))
    from pg_index i where i.indrelid=t.oid),
  'guard',(select jsonb_build_array(g.prosrc,g.prosecdef,g.proconfig,format_type(g.prorettype,null),(select lanname from pg_language where oid=g.prolang)) from guard g)
 ) as definition from target t
), checks as (
 select
  exists(select 1 from target where relkind='r') as table_present,
  exists(select 1 from guard) as guard_present,
  coalesce((select relrowsecurity and relforcerowsecurity from target),false) as forced_rls,
  coalesce((select r.anon is not null and r.authenticated is not null and r.service_role is not null and
    not exists(select 1 from unnest(array[r.anon,r.authenticated]) as role_id cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] || case when current_setting('server_version_num')::int>=170000 then array['MAINTAIN']::text[] else array[]::text[] end) as p where has_table_privilege(role_id,t.oid,p))
    and not exists(select 1 from aclexplode(coalesce(t.relacl,acldefault('r',t.relowner))) a where a.grantee not in (t.relowner,r.service_role))
    and t.relowner not in (r.anon,r.authenticated,r.service_role)
    from target t cross join roles r),false) as clients_blocked,
  coalesce((select has_table_privilege(r.service_role,t.oid,'SELECT') and has_table_privilege(r.service_role,t.oid,'INSERT')
    and not exists(select 1 from unnest(array['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] || case when current_setting('server_version_num')::int>=170000 then array['MAINTAIN']::text[] else array[]::text[] end) as p where has_table_privilege(r.service_role,t.oid,p))
    and not exists(select 1 from aclexplode(coalesce(t.relacl,acldefault('r',t.relowner))) a where a.grantee=r.service_role and (a.privilege_type not in ('SELECT','INSERT') or a.is_grantable))
    from target t cross join roles r),false) as server_insert_select_only,
  coalesce((select not g.prosecdef and g.proowner not in (r.anon,r.authenticated,r.service_role)
    and not exists(select 1 from unnest(array[r.anon,r.authenticated,r.service_role]) as role_id where has_function_privilege(role_id,g.oid,'EXECUTE'))
    and not exists(select 1 from aclexplode(coalesce(g.proacl,acldefault('f',g.proowner))) a where a.grantee<>g.proowner)
    from guard g cross join roles r),false) as guard_private_invoker,
  (select encode(sha256(convert_to(definition::text,'UTF8')),'hex') from structure) as schema_fingerprint
)
select case
 when not table_present then 'SCHEMA_MISSING'
 when not (guard_present and forced_rls and clients_blocked and server_insert_select_only and guard_private_invoker) then 'SECURITY_CHECK_FAILED'
 when expected.fingerprint is null then 'REFERENCE_NOT_PINNED'
 when schema_fingerprint is distinct from expected.fingerprint then 'STRUCTURE_MISMATCH'
 else 'READY_FOR_PRIVATE_REST_PROBE'
 end as status,
 table_present,guard_present,forced_rls,clients_blocked,server_insert_select_only,guard_private_invoker,schema_fingerprint
from checks cross join expected;
