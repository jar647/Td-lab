-- Enable the backup only after authenticated, real NBA and NFL refreshes succeeded.
-- The request function checks due time, a shared lease, cooldowns and private credentials.
select cron.schedule('prop-shop-odds-backup','* * * * *','select public.prop_shop_request_odds_backup()');