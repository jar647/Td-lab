\set ON_ERROR_STOP on
set timezone='UTC';
-- Disposable test database only. No cloud credentials or real odds.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
\i scripts/v2_nba_expanded_capture_draft.sql

set role service_role;
do $$
declare t timestamptz:=clock_timestamp()-interval '1 second';
 p text; invalid text; m text; receipt uuid:='00000000-0000-4000-8000-000000000001';
 stored timestamptz; digest text; n integer;
begin
 foreach m in array array['player_points_rebounds_assists','player_points_rebounds','player_points_assists',
     'player_rebounds_assists','player_threes','player_steals','player_blocks','player_blocks_steals'] loop
  p:=jsonb_build_array(jsonb_build_object('event_id','111','tipoff',to_char(t+interval '1 hour','YYYY-MM-DD"T"HH24:MI:SS.US')||'+00:00',
   'book','hardrock','market',m,'player_id','nba:10','line',5.5,'over_price',-110,'under_price',-110,
   'over_seen_at',to_char(t-interval '2 seconds','YYYY-MM-DD"T"HH24:MI:SS.US')||'+00:00',
   'under_seen_at',to_char(t-interval '2 seconds','YYYY-MM-DD"T"HH24:MI:SS.US')||'+00:00'))::text;
  if not prop_shop_v2_expanded_private.valid_capture(p,1,t,clock_timestamp()) then
    raise exception 'Expanded market rejected';
  end if;
 end loop;
 digest:=encode(sha256(convert_to(p,'UTF8')),'hex');
 insert into public.prop_shop_v2_nba_expanded_captures(capture_id,captured_at,pair_count,payload,object_digest,source_digest)
 values(receipt,t,1,p,digest,repeat('a',64));
 select stored_at,pair_count into stored,n from public.prop_shop_v2_nba_expanded_captures where capture_id=receipt;
 if stored<t or n<>1 then raise exception 'Storage metadata invalid'; end if;
 if has_column_privilege(current_user,'public.prop_shop_v2_nba_expanded_captures','stored_at','INSERT') then raise exception 'Server timestamp write privilege'; end if;
 if has_table_privilege(current_user,'public.prop_shop_v2_nba_expanded_captures','UPDATE') or
    has_table_privilege(current_user,'public.prop_shop_v2_nba_expanded_captures','DELETE') then raise exception 'Mutable archive'; end if;
 -- Duplicate capture, digest mismatch, stale timestamp, core/invalid market,
 -- duplicate contract, missing fields, invalid line and unknown book fail.
 begin
  insert into public.prop_shop_v2_nba_expanded_captures(capture_id,captured_at,pair_count,payload,object_digest,source_digest) values(receipt,t,1,p,digest,repeat('a',64));
  raise exception 'Duplicate capture accepted';
 exception when unique_violation then null; end;
 begin
  insert into public.prop_shop_v2_nba_expanded_captures(capture_id,captured_at,pair_count,payload,object_digest,source_digest)
   values('00000000-0000-4000-8000-000000000002',t,1,p,repeat('0',64),repeat('a',64));
  raise exception 'Bad digest accepted';
 exception when check_violation then null; end;
 begin
  insert into public.prop_shop_v2_nba_expanded_captures(capture_id,captured_at,pair_count,payload,object_digest,source_digest)
   values('00000000-0000-4000-8000-000000000003',t,1,p,digest,'invalid');
  raise exception 'Bad source fingerprint accepted';
 exception when check_violation then null; end;
 if prop_shop_v2_expanded_private.valid_capture(p,1,t, t+interval '6 minutes') then raise exception 'Stale capture accepted'; end if;
 if prop_shop_v2_expanded_private.valid_capture(p,1,t,t-interval '1 second') then raise exception 'Future capture accepted'; end if;
 foreach invalid in array array[
  replace(p,'player_blocks_steals','player_points'),
  replace(p,'hardrock','unknown'),
  replace(p,'5.5','5.25'),
  (p::jsonb || p::jsonb)::text,
  jsonb_build_array((p::jsonb->0)-'player_id')::text,
  jsonb_build_array((p::jsonb->0)||jsonb_build_object('over_seen_at',null))::text
 ] loop
  if prop_shop_v2_expanded_private.valid_capture(invalid,jsonb_array_length(invalid::jsonb),t,clock_timestamp()) then
   raise exception 'Invalid expanded capture accepted';
  end if;
 end loop;
 if (select count(*) from public.prop_shop_v2_nba_expanded_captures)<>1 then raise exception 'Unexpected archive rows'; end if;
end $$;
reset role;

set role anon;
do $$ begin
 if has_table_privilege(current_user,'public.prop_shop_v2_nba_expanded_captures','SELECT') or
    has_any_column_privilege(current_user,'public.prop_shop_v2_nba_expanded_captures','INSERT') then raise exception 'Anonymous access'; end if;
 begin perform count(*) from public.prop_shop_v2_nba_expanded_captures; raise exception 'Anonymous read accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
set role authenticated;
do $$ begin
 if has_table_privilege(current_user,'public.prop_shop_v2_nba_expanded_captures','SELECT') or
    has_any_column_privilege(current_user,'public.prop_shop_v2_nba_expanded_captures','INSERT') then raise exception 'Authenticated access'; end if;
 begin perform count(*) from public.prop_shop_v2_nba_expanded_captures; raise exception 'Authenticated read accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
select 'EXPANDED_CAPTURE_SQL_SECURITY_VERIFIED' as status;
