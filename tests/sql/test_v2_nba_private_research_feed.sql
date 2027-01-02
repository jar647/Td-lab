-- Disposable PostgreSQL only; minimal mock of Supabase auth claims.
begin;
create schema auth;
create table auth.users(id uuid primary key);
insert into auth.users values ('10000000-0000-4000-8000-000000000001'),('10000000-0000-4000-8000-000000000002'),('10000000-0000-4000-8000-000000000003');
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt()->>'sub','')::uuid $$;
grant usage on schema auth to authenticated,service_role;
commit;
\i docs/v2_nba_private_research_feed_draft.sql
begin;
do $$
begin
 if not (select relrowsecurity and relforcerowsecurity from pg_class where oid='public.prop_shop_v2_nba_research_feed'::regclass)
  or has_any_column_privilege('anon','public.prop_shop_v2_nba_research_feed','SELECT,INSERT,UPDATE')
  or has_column_privilege('authenticated','public.prop_shop_v2_nba_research_feed','owner_id','SELECT')
  or not has_column_privilege('authenticated','public.prop_shop_v2_nba_research_feed','feed','SELECT')
  or has_any_column_privilege('authenticated','public.prop_shop_v2_nba_research_feed','INSERT,UPDATE')
  or has_table_privilege('authenticated','public.prop_shop_v2_nba_research_feed','DELETE,TRUNCATE')
  or has_function_privilege('authenticated','public.prop_shop_v2_publish_nba_research(uuid,timestamptz,jsonb)','EXECUTE')
  or has_function_privilege('anon','public.prop_shop_v2_publish_nba_research(uuid,timestamptz,jsonb)','EXECUTE') then
   raise exception 'Private research grants invalid';
 end if;
end $$;
set local role service_role;
do $$
declare
 t timestamptz:=clock_timestamp()-interval '2 seconds';
 a uuid:='10000000-0000-4000-8000-000000000001';
 b uuid:='10000000-0000-4000-8000-000000000002';
 c uuid:='10000000-0000-4000-8000-000000000003';
 f jsonb;
 held jsonb;
begin
 f:=jsonb_build_object('schema','nba-v2-private-research-v1','status','RESEARCH_ONLY','reason',null,
   'evaluated_at',t+interval '1 second','expires_at',t+interval '3 minutes',
   'candidates','[]'::jsonb,'tickets','[]'::jsonb,'plays','[]'::jsonb,'promotion',false);
 held:=jsonb_build_object('schema','nba-v2-private-research-v1','status','HELD','reason','SYNTHETIC_HOLD',
   'evaluated_at',null,'expires_at',null,'candidates','[]'::jsonb,'tickets','[]'::jsonb,'plays','[]'::jsonb,'promotion',false);
 if not public.prop_shop_v2_publish_nba_research(a,t,f) or not public.prop_shop_v2_publish_nba_research(b,t,f) then
  raise exception 'Valid private research not published';end if;
 if public.prop_shop_v2_publish_nba_research(a,t,f) or public.prop_shop_v2_publish_nba_research(a,t-interval '1 second',f) then
  raise exception 'Duplicate or older report replaced latest';end if;
 if not public.prop_shop_v2_publish_nba_research(b,t,held) or public.prop_shop_v2_publish_nba_research(b,t,f) then
  raise exception 'Hold did not invalidate previous report';end if;
 begin
  perform public.prop_shop_v2_publish_nba_research(a,t+interval '1 second',f||'{"promotion":true}'::jsonb);
  raise exception 'Promoted report accepted';
 exception when check_violation then null;end;
 begin
  perform public.prop_shop_v2_publish_nba_research(a,t,f||'{"raw_odds":"not a projection"}'::jsonb);
  raise exception 'Unexpected report field accepted';
 exception when raise_exception then
  if sqlerrm<>'Invalid private research publication' then raise;end if;
 end;
 begin
  perform public.prop_shop_v2_publish_nba_research(a,t,f||jsonb_build_object('expires_at',t+interval '10 minutes'));
  raise exception 'Long-lived report accepted';
 exception when raise_exception then
  if sqlerrm<>'Invalid private research chronology' then raise;end if;
 end;
 -- Seed an expired record as if it had been previously published.
 insert into public.prop_shop_v2_nba_research_feed(owner_id,generation,expires_at,feed)
 values(c,t-interval '6 minutes',t-interval '2 minutes',
  f||jsonb_build_object('evaluated_at',t-interval '5 minutes','expires_at',t-interval '2 minutes'));
end $$;
reset role;
set local role authenticated;
do $$
declare n integer;
begin
 perform set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000001","app_metadata":{"prop_shop_capture":true},"is_anonymous":false}',true);
 select count(feed) into n from public.prop_shop_v2_nba_research_feed;
 if n<>1 then raise exception 'Owner visibility mismatch: %',n;end if;
 begin
  perform owner_id from public.prop_shop_v2_nba_research_feed;
  raise exception 'Browser disclosed owner id';
 exception when insufficient_privilege then null;end;
 begin
  update public.prop_shop_v2_nba_research_feed set feed='{}';
  raise exception 'Browser modified report';
 exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000002","app_metadata":{"prop_shop_capture":true},"is_anonymous":false}',true);
 select count(feed) into n from public.prop_shop_v2_nba_research_feed;
 if n<>0 then raise exception 'Held or other owner data visible';end if;
 perform set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000003","app_metadata":{"prop_shop_capture":true},"is_anonymous":false}',true);
 select count(feed) into n from public.prop_shop_v2_nba_research_feed;
 if n<>0 then raise exception 'Expired report visible';end if;
 perform set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000001","user_metadata":{"prop_shop_capture":true},"is_anonymous":false}',true);
 select count(feed) into n from public.prop_shop_v2_nba_research_feed;
 if n<>0 then raise exception 'User-editable metadata authorized';end if;
 perform set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000001","app_metadata":{"prop_shop_capture":true},"is_anonymous":true}',true);
 select count(feed) into n from public.prop_shop_v2_nba_research_feed;
 if n<>0 then raise exception 'Anonymous authenticated role authorized';end if;
end $$;
reset role;
set local role anon;
do $$ begin
 begin
  perform feed from public.prop_shop_v2_nba_research_feed;
  raise exception 'Anon read report';
 exception when insufficient_privilege then null;end;
end $$;
rollback;
select 'PRIVATE_NBA_RESEARCH_SQL_VALIDATED' as status;
