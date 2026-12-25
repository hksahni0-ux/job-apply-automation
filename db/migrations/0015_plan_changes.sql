-- Changing plan while one is running: an upgrade starts at once (leftover days
-- converted by price); a downgrade waits until the current plan ends. The queued
-- plan and when it starts; the hourly scheduler switches it over (web/src/scheduler.js).
alter table app_users add column next_plan text, add column plan_switch_at timestamptz;
