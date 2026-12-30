create table public.prop_shop_nba_crossbook_pairs (
 capture_id uuid not null,
 event_id text not null check(event_id ~ '^[0-9]+$'),
 tipoff timestamptz not null,
 book text not null check(book in ('hardrock','draftkings','fanduel','betmgm','pinnacle')),
 market text not null check(market in ('player_points','player_rebounds','player_assists')),
 player_id text not null check(player_id ~ '^nba:[0-9]+$'),
 line numeric not null check(line >= 0 and line < 1000),
 over_price integer not null check(abs(over_price::bigint) between 100 and 100000),
 under_price integer not null check(abs(under_price::bigint) between 100 and 100000),
 over_seen_at timestamptz not null,
 under_seen_at timestamptz not null,
 captured_at timestamptz not null,
 stored_at timestamptz not null default clock_timestamp(),
 primary key(capture_id,event_id,book,market,player_id),
 check(captured_at < tipoff and stored_at < tipoff),
 check(captured_at <= stored_at + interval '5 seconds'),
 check(over_seen_at between captured_at - interval '15 minutes' and captured_at),
 check(under_seen_at between captured_at - interval '15 minutes' and captured_at),
 check(abs(extract(epoch from over_seen_at-under_seen_at)) <= 120)
);
alter table public.prop_shop_nba_crossbook_pairs enable row level security;
revoke all privileges on table public.prop_shop_nba_crossbook_pairs from public, anon, authenticated, service_role;
grant select,insert on table public.prop_shop_nba_crossbook_pairs to service_role;
create index prop_shop_nba_crossbook_pairs_event_capture_idx on public.prop_shop_nba_crossbook_pairs(event_id,captured_at);
comment on table public.prop_shop_nba_crossbook_pairs is 'Private research only: verified current NBA main pairs collected before tipoff. No client role access; never use historical current flags as past main status. Decision availability is at least greatest(captured_at,stored_at).';
