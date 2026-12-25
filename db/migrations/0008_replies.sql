-- Replies from employers, found in the user's connected Gmail (opt-in on the
-- Email page) after an application: an interview invitation, a rejection, an
-- offer or another reply. Shown on the dashboard and in the weekly summary.
alter table user_jobs
    add column response         text check (response in ('interview', 'rejected', 'offer', 'reply')),
    add column response_at      timestamptz,
    add column response_subject text;
