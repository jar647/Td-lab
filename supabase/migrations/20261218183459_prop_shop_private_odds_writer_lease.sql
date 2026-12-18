create table public.prop_shop_odds_writer_lease (
  id integer primary key check (id = 1),
  owner uuid not null,
  expires_at timestamptz not null
);
alter table public.prop_shop_odds_writer_lease enable row level security;
revoke all on public.prop_shop_odds_writer_lease from public, anon, authenticated;
grant select,insert,update,delete on public.prop_shop_odds_writer_lease to service_role;
create function public.prop_shop_claim_odds_writer(p_owner uuid, p_seconds integer)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare claimed uuid;
begin
  if p_owner is null or p_seconds not between 30 and 3600 then
    raise exception 'Invalid lease request';
  end if;
  insert into public.prop_shop_odds_writer_lease as l(id,owner,expires_at)
    values (1,p_owner,clock_timestamp()+make_interval(secs=>p_seconds))
    on conflict(id) do update set owner=excluded.owner,expires_at=excluded.expires_at
    where l.expires_at<=clock_timestamp() or l.owner=p_owner
    returning owner into claimed;
  return claimed is not null;
end $$;
create function public.prop_shop_release_odds_writer(p_owner uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.prop_shop_odds_writer_lease where id=1 and owner=p_owner;
  return found;
end $$;
create function public.prop_shop_provision_propline_key(p_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare key_id uuid;
begin
  if p_key is null or length(btrim(p_key)) < 8 or length(p_key) > 4096 then
    raise exception 'Invalid credential';
  end if;
  perform pg_advisory_xact_lock(72818461);
  select id into key_id from vault.secrets where name='prop_shop_propline_api_key';
  if key_id is null then
    perform vault.create_secret(btrim(p_key),'prop_shop_propline_api_key','Private odds refresh only');
  else
    perform vault.update_secret(key_id,btrim(p_key));
  end if;
  return true;
end $$;
revoke execute on function public.prop_shop_claim_odds_writer(uuid,integer),public.prop_shop_release_odds_writer(uuid),public.prop_shop_provision_propline_key(text) from public,anon,authenticated;
grant execute on function public.prop_shop_claim_odds_writer(uuid,integer),public.prop_shop_release_odds_writer(uuid),public.prop_shop_provision_propline_key(text) to service_role;
