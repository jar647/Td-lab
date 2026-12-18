-- This migration creates a private invocation credential, but does not schedule a request.
do $$
begin
  if not exists (select 1 from vault.secrets where name='prop_shop_backup_scheduler_token') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),
       'prop_shop_backup_scheduler_token','Authentication for private odds backup scheduler');
  end if;
end $$;
create function public.prop_shop_backup_credential(p_token text)
returns text language plpgsql security definer set search_path = '' as $$
declare expected text; provider_key text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select decrypted_secret into expected from vault.decrypted_secrets where name='prop_shop_backup_scheduler_token';
  if expected is null or expected <> p_token then return null; end if;
  select decrypted_secret into provider_key from vault.decrypted_secrets where name='prop_shop_propline_api_key';
  return provider_key;
end $$;
revoke execute on function public.prop_shop_backup_credential(text) from public,anon,authenticated;
grant execute on function public.prop_shop_backup_credential(text) to service_role;
