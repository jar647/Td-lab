-- Run against a disposable PostgreSQL database only.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
-- Mimic legacy Supabase default grants to prove the explicit revokes.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
