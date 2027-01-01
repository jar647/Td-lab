-- Run only against disposable PostgreSQL, never a hosted project.
begin;
do $$
begin
  if not (select relrowsecurity and relforcerowsecurity from pg_class where oid='public.prop_shop_v2_nba_prop_receipts'::regclass) then
    raise exception 'RLS not forced';
  end if;
  if has_any_column_privilege('anon','public.prop_shop_v2_nba_prop_receipts','SELECT,INSERT,UPDATE')
     or has_any_column_privilege('authenticated','public.prop_shop_v2_nba_prop_receipts','SELECT,INSERT,UPDATE')
     or has_table_privilege('service_role','public.prop_shop_v2_nba_prop_receipts','UPDATE,DELETE,TRUNCATE')
     or has_any_column_privilege('service_role','public.prop_shop_v2_nba_prop_receipts','UPDATE')
     or has_column_privilege('service_role','public.prop_shop_v2_nba_prop_receipts','published_at','INSERT')
     or has_function_privilege('authenticated','public.prop_shop_v2_nba_stamp_prop_receipt()','EXECUTE') then
    raise exception 'Unexpected private receipt privileges';
  end if;
end $$;
set local role service_role;
do $$
declare
  t timestamptz := clock_timestamp();
  tip timestamptz := t + interval '3 hours';
  d text := repeat('a',64);
  p text;
  stored record;
begin
  p := jsonb_build_object('schema','nba-aligned-prop-evidence-v2','status','RESEARCH_ONLY','promotion',false,
    'draws',100000,'digest',d,'fixture',jsonb_build_object('game_id','999','starts_at',tip),
    'completed_at',t,'players',jsonb_build_array(jsonb_build_object('test',true)))::text;
  insert into public.prop_shop_v2_nba_prop_receipts(receipt_digest,game_id,tipoff,completed_at,payload)
  values(d,'999',tip,t,p)
  returning receipt_digest, published_at, object_digest, payload_bytes,capture_slot into stored;
  if stored.published_at<t or stored.published_at>=tip or
     stored.object_digest<>encode(sha256(convert_to(p,'UTF8')),'hex') or
     stored.payload_bytes<>octet_length(p) or stored.capture_slot<>1 then
    raise exception 'Invalid server publication';
  end if;
  -- Duplicate receipt: no rewrite, no new timestamp.
  insert into public.prop_shop_v2_nba_prop_receipts(receipt_digest,game_id,tipoff,completed_at,payload)
    values(d,'999',tip,t,p) on conflict(receipt_digest) do nothing;
  if found then raise exception 'Duplicate receipt was inserted';end if;
  begin
    insert into public.prop_shop_v2_nba_prop_receipts(receipt_digest,game_id,tipoff,completed_at,payload)
      values(repeat('b',64),'999',tip,t,replace(p,d,repeat('b',64)));
    raise exception 'Duplicate game capture slot was inserted';
  exception when unique_violation then null;end;
  begin
    update public.prop_shop_v2_nba_prop_receipts set payload='tampered' where receipt_digest=d;
    raise exception 'Service could mutate receipt';
  exception when insufficient_privilege then null;end;
  begin
    delete from public.prop_shop_v2_nba_prop_receipts where receipt_digest=d;
    raise exception 'Service could delete receipt';
  exception when insufficient_privilege then null;end;
  begin
    insert into public.prop_shop_v2_nba_prop_receipts(receipt_digest,game_id,tipoff,completed_at,payload,published_at)
      values(d,'999',tip,t,p,t-interval '1 day');
    raise exception 'Caller could set timestamp';
  exception when insufficient_privilege then null;end;
  begin
    insert into public.prop_shop_v2_nba_prop_receipts(receipt_digest,game_id,tipoff,completed_at,payload)
      values(repeat('c',64),'998',tip,t-interval '3 minutes',p);
    raise exception 'Stale capture accepted';
  exception when raise_exception then
    if sqlerrm<>'Invalid pregame receipt publication window' then raise;end if;
  end;
  begin
    insert into public.prop_shop_v2_nba_prop_receipts(receipt_digest,game_id,tipoff,completed_at,payload)
      values(repeat('d',64),'998',tip,t,repeat('x',1500001));
    raise exception 'Oversize receipt accepted';
  exception when raise_exception then
    if sqlerrm<>'Invalid pregame receipt publication window' then raise;end if;
  end;
  begin
    insert into public.prop_shop_v2_nba_prop_receipts(receipt_digest,game_id,tipoff,completed_at,payload)
      values(repeat('e',64),'998',tip,t,p);
    raise exception 'Unbound fixture accepted';
  exception when raise_exception then
    if sqlerrm<>'Invalid private receipt provenance' then raise;end if;
  end;
end $$;
reset role;
set local role authenticated;
do $$ begin
  begin
    perform payload from public.prop_shop_v2_nba_prop_receipts;
    raise exception 'Authenticated browser could read receipts';
  exception when insufficient_privilege then null;end;
end $$;
reset role;
set local role anon;
do $$ begin
  begin
    perform payload from public.prop_shop_v2_nba_prop_receipts;
    raise exception 'Anonymous browser could read receipts';
  exception when insufficient_privilege then null;end;
end $$;
rollback;
select 'PRIVATE_RECEIPT_SQL_VALIDATED' as status;
