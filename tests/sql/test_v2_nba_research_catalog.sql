-- Disposable database only: IDs are synthetic fixtures from private feed tests.
begin;
do $$ begin
 if has_any_column_privilege('anon','public.prop_shop_v2_nba_research_owner','SELECT,INSERT,UPDATE')
 or has_any_column_privilege('authenticated','public.prop_shop_v2_nba_research_owner','SELECT,INSERT,UPDATE')
 or has_any_column_privilege('service_role','public.prop_shop_v2_nba_research_owner','INSERT,UPDATE')
 or has_table_privilege('service_role','public.prop_shop_v2_nba_research_owner','DELETE,TRUNCATE')
 or has_function_privilege('anon','public.prop_shop_v2_nba_research_catalog()','EXECUTE')
 or has_function_privilege('authenticated','public.prop_shop_v2_nba_research_catalog()','EXECUTE')
 or not has_function_privilege('service_role','public.prop_shop_v2_nba_research_catalog()','EXECUTE')
 or not exists(select 1 from pg_proc where oid='public.prop_shop_v2_nba_research_catalog()'::regprocedure and not prosecdef and provolatile='s')
 then raise exception 'Research owner permissions invalid'; end if;
end $$;
set local role service_role;
do $$ declare c jsonb; begin
 c:=public.prop_shop_v2_nba_research_catalog();
 if c->'owner_id' is distinct from 'null'::jsonb
 or c#>>'{research_schema,status}' is distinct from 'PRIVATE_RESEARCH_SCHEMA_VERIFIED'
 or (select count(*) from jsonb_object_keys(c))<>5 then raise exception 'Unexpected unbound catalog'; end if;
end $$;
reset role;
insert into public.prop_shop_v2_nba_research_owner(owner_id) values('10000000-0000-4000-8000-000000000001');
do $$ begin
 begin
 insert into public.prop_shop_v2_nba_research_owner(owner_id) values('10000000-0000-4000-8000-000000000002');
 raise exception 'Multiple owners accepted';
 exception when unique_violation then null; end;
end $$;
set local role service_role;
do $$ declare c jsonb; begin
 c:=public.prop_shop_v2_nba_research_catalog();
 if c->>'owner_id' is distinct from '10000000-0000-4000-8000-000000000001'
 or c#>>'{research_schema,status}' is distinct from 'PRIVATE_RESEARCH_SCHEMA_VERIFIED'
 or c#>>'{expanded_schema,status}' is distinct from 'EXPANDED_SCHEMA_VERIFIED'
 or c#>>'{aligned_schema,status}' is distinct from 'ALIGNED_SCHEMA_VERIFIED'
 then raise exception 'Bound catalog invalid'; end if;
end $$;
reset role;
grant select(owner_id) on public.prop_shop_v2_nba_research_owner to authenticated;
set local role service_role;
do $$ begin
 if public.prop_shop_v2_nba_research_catalog()->'owner_id' is distinct from 'null'::jsonb
 then raise exception 'Changed owner ACL not held'; end if;
end $$;
reset role;
revoke select(owner_id) on public.prop_shop_v2_nba_research_owner from authenticated;
set local role authenticated;
do $$ begin
 begin perform public.prop_shop_v2_nba_research_catalog(); raise exception 'Authenticated RPC permitted'; exception when insufficient_privilege then null; end;
 begin perform owner_id from public.prop_shop_v2_nba_research_owner; raise exception 'Authenticated owner read permitted'; exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role anon;
do $$ begin
 begin perform public.prop_shop_v2_nba_research_catalog(); raise exception 'Anonymous RPC permitted'; exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;
select 'PRIVATE_RESEARCH_CATALOG_SQL_VALIDATED' as status;
