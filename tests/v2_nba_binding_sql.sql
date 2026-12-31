\set ON_ERROR_STOP on
do $$
declare role_name text;privilege_name text;
begin
  foreach role_name in array array['anon','authenticated'] loop
    foreach privilege_name in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
      if has_table_privilege(role_name,'public.prop_shop_v2_nba_research_bindings',privilege_name) then
        raise exception 'Unintended client table grant';
      end if;
    end loop;
    if has_function_privilege(role_name,'public.prop_shop_v2_nba_binding_pregame_guard()','EXECUTE') then
      raise exception 'Unintended client function grant';
    end if;
  end loop;
  if not exists(select 1 from pg_class where oid='public.prop_shop_v2_nba_research_bindings'::regclass and relrowsecurity and relforcerowsecurity) then
    raise exception 'RLS not forced';
  end if;
  if not has_table_privilege('service_role','public.prop_shop_v2_nba_research_bindings','SELECT')
    or not has_table_privilege('service_role','public.prop_shop_v2_nba_research_bindings','INSERT') then
    raise exception 'Server grants missing';
  end if;
  foreach privilege_name in array array['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
    if has_table_privilege('service_role','public.prop_shop_v2_nba_research_bindings',privilege_name) then
      raise exception 'Unexpected server mutation grant';
    end if;
  end loop;
end $$;
set role service_role;
do $$
declare r public.prop_shop_v2_nba_research_bindings%rowtype;
        good public.prop_shop_v2_nba_research_bindings%rowtype;
        n integer; t timestamptz:=clock_timestamp();
begin
  r.forecast_id:=repeat('a',64);r.entry_key:=repeat('b',64);r.binding_digest:=repeat('c',64);
  r.receipt_digest:=repeat('d',64);r.forecast_digest:=repeat('e',64);r.engine_version:='synthetic';
  r.forecast_ref:='frozen';r.model_version:='synthetic';r.game_id:='fixture';r.provider_event_id:='provider';
  r.sport:='NBA';r.cohort:='scheduled_primary';r.source:='finalized_private_board_v1';r.book:='hardrockbet';r.market:='spreads';
  r.forecast_at:=t-interval '2 minutes';r.forecast_start:=t+interval '1 hour';r.tipoff:=r.forecast_start;
  r.observed_at:=t-interval '10 seconds';r.last_observed_at:=t-interval '9 seconds';r.board_fetched_at:=t-interval '5 seconds';
  r.recorded_at:=t;r.stored_at:=t-interval '1 day';r.model_value:=3;r.market_value:=4.5;r.first_line:=-4.5;r.second_line:=4.5;
  r.first_price:=-110;r.second_price:=-110;r.settlement_verified:=false;r.promotion:=false;
  good:=r;
  insert into public.prop_shop_v2_nba_research_bindings select (r).*;
  if (select stored_at from public.prop_shop_v2_nba_research_bindings where forecast_id=r.forecast_id)<t then raise exception 'Client storage clock accepted';end if;
  r.first_price:=-120;
  insert into public.prop_shop_v2_nba_research_bindings select (r).* on conflict(forecast_id) do nothing;
  get diagnostics n=row_count;
  if n<>0 or (select first_price from public.prop_shop_v2_nba_research_bindings where forecast_id=r.forecast_id)<>-110 then raise exception 'First quote overwritten';end if;
  begin
    update public.prop_shop_v2_nba_research_bindings set first_price=-120;
    raise exception 'Server update accepted';
  exception when insufficient_privilege then null;end;
  begin
    delete from public.prop_shop_v2_nba_research_bindings;
    raise exception 'Server delete accepted';
  exception when insufficient_privilege then null;end;
  r:=good;r.forecast_id:=repeat('1',64);r.entry_key:=repeat('2',64);
  r.tipoff:=t-interval '1 second';r.forecast_start:=r.tipoff;r.recorded_at:=t-interval '2 seconds';
  begin
    insert into public.prop_shop_v2_nba_research_bindings select (r).*;
    raise exception 'Post-tip write accepted';
  exception when check_violation then
    if sqlerrm not like 'V2 binding outside live pregame write window%' then raise;end if;
  end;
  r:=good;r.forecast_id:=repeat('1',64);r.entry_key:=repeat('2',64);r.second_line:=5;
  begin
    insert into public.prop_shop_v2_nba_research_bindings select (r).*;
    raise exception 'Invalid spread pair accepted';
  exception when check_violation then null;end;
  r:=good;r.forecast_id:=repeat('1',64);r.entry_key:=repeat('2',64);r.settlement_verified:=true;
  begin
    insert into public.prop_shop_v2_nba_research_bindings select (r).*;
    raise exception 'Unverified settlement promotion accepted';
  exception when check_violation then null;end;
  if (select count(*) from public.prop_shop_v2_nba_research_bindings)<>1 then raise exception 'Unexpected stored rows';end if;
end $$;
reset role;
set role anon;
do $$ begin
  begin
    perform count(*) from public.prop_shop_v2_nba_research_bindings;
    raise exception 'Anon read accepted';
  exception when insufficient_privilege then null;end;
end $$;
reset role;
set role authenticated;
do $$ begin
  begin
    perform count(*) from public.prop_shop_v2_nba_research_bindings;
    raise exception 'Authenticated read accepted';
  exception when insufficient_privilege then null;end;
end $$;
reset role;
select 'V2_PRIVATE_BINDING_SQL_PRIVACY_IMMUTABILITY_PREGAME_GUARD_PASS' as result;
