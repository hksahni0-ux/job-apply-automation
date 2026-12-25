-- Sign-in codes are emailed from the owner's Gmail (no sending domain needed),
-- so requests are rate-limited per address, per network (ip) and per day.
alter table login_codes add column ip text;
create index login_codes_ip on login_codes (ip, created_at desc);
create index login_codes_created on login_codes (created_at desc);
