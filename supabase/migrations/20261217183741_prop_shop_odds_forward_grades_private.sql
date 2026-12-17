create table public.prop_shop_odds_forward_grades (
 entry_key text primary key references public.prop_shop_odds_forward_entries(entry_key),
 grade text not null check (grade in ('won','lost','push')),
 resolved_at timestamptz not null,
 recorded_at timestamptz not null default statement_timestamp(),
 check (resolved_at <= recorded_at)
);
alter table public.prop_shop_odds_forward_grades enable row level security;
revoke all on table public.prop_shop_odds_forward_grades from public, anon, authenticated, service_role;
grant select, insert on table public.prop_shop_odds_forward_grades to service_role;
comment on table public.prop_shop_odds_forward_grades is 'Private append-only grade receipts: provider settlement and app final result must agree. No actual wagers.';
