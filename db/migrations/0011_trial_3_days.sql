-- The free trial is now 5 applications within 3 days (config/plans.json trial).
-- Existing trials keep the end date they were given.
alter table app_users alter column trial_ends_at set default now() + interval '3 days';
