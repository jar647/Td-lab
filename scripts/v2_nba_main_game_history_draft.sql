-- REVIEW-ONLY: NBA game benchmark projection. No hosted apply until recovery
-- and explicit authorization. No extra provider request or table mutation.
begin;
create function public.prop_shop_v2_nba_main_game_history(p_event_id text)
returns table(sport text,provider_event_id text,commence_time timestamptz,closing jsonb)
language plpgsql stable security invoker set search_path=pg_catalog
as $$
declare h record; selected jsonb; n bigint;
begin
 if p_event_id is null or p_event_id !~ '^[0-9]{1,32}$' then
  raise exception 'Invalid NBA archive event ID' using errcode='22023';
 end if;
 begin
  select x.sport,x.provider_event_id,x.commence_time,x.closing into strict h
  from public.prop_shop_odds_history_events x
  where x.sport='basketball_nba' and x.provider_event_id=p_event_id;
 exception when no_data_found then return;
 end;
 if jsonb_typeof(h.closing) is distinct from 'array' or
    exists(select 1 from jsonb_array_elements(h.closing) q where jsonb_typeof(q) is distinct from 'object') then
  raise exception 'Invalid NBA archive' using errcode='22023';
 end if;
 -- Both benchmark modes only admit these three markets with explicit main
 -- flags. Keep complete objects, ordinality and duplicate/conflicting legs.
 select count(*),coalesce(jsonb_agg(q order by ord),'[]'::jsonb)
 into n,selected
 from jsonb_array_elements(h.closing) with ordinality as a(q,ord)
 where q->>'market' in ('h2h','spreads','totals') and q->>'line_type'='main';
 if n>500 or octet_length(selected::text)>250000 then
  raise exception 'NBA projected archive exceeds bound' using errcode='22023';
 end if;
 return query select h.sport,h.provider_event_id,h.commence_time,selected;
end;
$$;
revoke all on function public.prop_shop_v2_nba_main_game_history(text) from public,anon,authenticated;
grant execute on function public.prop_shop_v2_nba_main_game_history(text) to service_role;
commit;
