-- Disposable PostgreSQL only. No writes to hosted receipt tables.
begin;
do $$ begin
 if has_function_privilege('anon','public.prop_shop_v2_nba_aligned_catalog()','EXECUTE')
 or has_function_privilege('authenticated','public.prop_shop_v2_nba_aligned_catalog()','EXECUTE')
 or not has_function_privilege('service_role','public.prop_shop_v2_nba_aligned_catalog()','EXECUTE')
 or not exists(select 1 from pg_proc where oid='public.prop_shop_v2_nba_aligned_catalog()'::regprocedure and not prosecdef and provolatile='s')
 then raise exception 'Unexpected aligned catalog RPC privileges'; end if;
end $$;
set local role service_role;
do $$ declare c jsonb; begin
 c:=public.prop_shop_v2_nba_aligned_catalog();
 if c->'aligned_schema' is distinct from '{"status":"ALIGNED_SCHEMA_VERIFIED","table_present":true,"stamp_present":true,"permissions_verified":true,"promotion":false}'::jsonb
 or c->>'observed_at' is null
 or abs(extract(epoch from (statement_timestamp()-(c->>'observed_at')::timestamptz)))>1
 or (select count(*) from jsonb_object_keys(c))<>2 then raise exception 'Unexpected aligned catalog RPC response'; end if;
end $$;
reset role;
revoke insert(payload) on public.prop_shop_v2_nba_prop_receipts from service_role;
set local role service_role;
do $$ begin
 if public.prop_shop_v2_nba_aligned_catalog()#>>'{aligned_schema,status}' is distinct from 'ALIGNED_SCHEMA_HELD'
 then raise exception 'Catalog RPC accepted changed permissions'; end if;
end $$;
reset role;
set local role authenticated;
do $$ begin
 begin perform public.prop_shop_v2_nba_aligned_catalog(); raise exception 'Authenticated RPC access'; exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role anon;
do $$ begin
 begin perform public.prop_shop_v2_nba_aligned_catalog(); raise exception 'Anonymous RPC access'; exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;
select 'PRIVATE_ALIGNED_CATALOG_SQL_VALIDATED' as status;
