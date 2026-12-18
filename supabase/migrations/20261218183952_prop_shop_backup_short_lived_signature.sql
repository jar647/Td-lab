create or replace function public.prop_shop_backup_credential(p_token text)
returns text language plpgsql security definer set search_path = '' as $$
declare expected text; provider_key text; scheduler_secret text; issued text;
begin
  if p_token is null or p_token !~ '^[0-9]{10}[.][0-9a-f]{64}$' then return null; end if;
  issued := split_part(p_token,'.',1);
  if abs(extract(epoch from clock_timestamp())-issued::bigint)>120 then return null; end if;
  select decrypted_secret into scheduler_secret from vault.decrypted_secrets where name='prop_shop_backup_scheduler_token';
  expected := encode(extensions.hmac(issued,scheduler_secret,'sha256'),'hex');
  if expected is null or expected <> split_part(p_token,'.',2) then return null; end if;
  select decrypted_secret into provider_key from vault.decrypted_secrets where name='prop_shop_propline_api_key';
  return provider_key;
end $$;
revoke execute on function public.prop_shop_backup_credential(text) from public,anon,authenticated;
grant execute on function public.prop_shop_backup_credential(text) to service_role;

create or replace function public.prop_shop_request_odds_backup()
returns bigint language plpgsql security definer set search_path = '' as $$
declare token text; issued text; request_id bigint;
begin
  if not exists(select 1 from vault.secrets where name='prop_shop_propline_api_key') then return null; end if;
  if exists(select 1 from public.prop_shop_odds_writer_lease where expires_at>clock_timestamp()) then return null; end if;
  if exists(select 1 from public.prop_shop_odds_refresh_state where status='rate_limited' and next_due_at>clock_timestamp()) then return null; end if;
  if not exists (
    select 1 from (values ('basketball_nba'),('football_nfl')) s(sport)
    left join public.prop_shop_odds_board_manifest b on b.sport=s.sport
    left join public.prop_shop_odds_refresh_state r on r.sport=s.sport
    where (r.status is null or r.status='ok' or r.next_due_at<=clock_timestamp())
      and (b.fetched_at is null or b.fetched_at<=clock_timestamp()-
           case when exists(select 1 from unnest(b.event_starts) as t(start_at) where start_at>clock_timestamp())
           then interval '7 minutes' else interval '60 minutes' end)
  ) then return null; end if;
  select decrypted_secret into token from vault.decrypted_secrets where name='prop_shop_backup_scheduler_token';
  if token is null then return null; end if;
  issued := floor(extract(epoch from clock_timestamp()))::bigint::text;
  token := issued || '.' || encode(extensions.hmac(issued,token,'sha256'),'hex');
  select net.http_post(
    url:='https://sztsnosjypcokgwpquxx.supabase.co/functions/v1/prop-shop-odds-backup',
    headers:=jsonb_build_object('Content-Type','application/json','X-Prop-Shop-Refresh',token),
    body:='{}'::jsonb,
    timeout_milliseconds:=145000
  ) into request_id;
  return request_id;
end $$;
revoke execute on function public.prop_shop_request_odds_backup() from public,anon,authenticated;
grant execute on function public.prop_shop_request_odds_backup() to service_role;
