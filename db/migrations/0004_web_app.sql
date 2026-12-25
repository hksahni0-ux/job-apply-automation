-- The customer web app (web/, a Cloudflare Worker): sign-in (Google or an
-- emailed code), sessions, the uploaded CV, bank-transfer payments approved by
-- the admin, and what the bot last had to say to each user. Same pattern as
-- the CompanyLens licensing worker.

alter table app_users
    add column google_sub    text unique,
    add column trial_ends_at timestamptz,               -- trial: free until then (plans.json trial.days)
    add column paid_until    timestamptz,               -- paid plans: active until then (approved payments extend it)
    add column bot_note      text,                       -- why the bot skipped this user, shown on the dashboard
    add column bot_note_at   timestamptz;

-- Existing users (the owner) keep running; new sign-ups start a 14-day trial.
update app_users set trial_ends_at = created_at + interval '14 days' where trial_ends_at is null;
alter table app_users alter column trial_ends_at set default now() + interval '14 days';

-- Web sessions: the cookie holds a random token, only its hash is stored.
create table web_sessions (
    token_hash  text primary key,
    user_id     uuid not null references app_users on delete cascade,
    user_agent  text,
    created_at  timestamptz not null default now(),
    expires_at  timestamptz not null,
    revoked_at  timestamptz
);
create index web_sessions_user on web_sessions (user_id);

-- One-time 6-digit sign-in codes: hashed, 10-minute life, single use, few tries.
create table login_codes (
    id          bigint generated always as identity primary key,
    email       text not null,
    code_hash   text not null,
    attempts    int not null default 0,
    created_at  timestamptz not null default now(),
    expires_at  timestamptz not null,
    consumed_at timestamptz
);
create index login_codes_email on login_codes (email, created_at desc);

-- Files a user uploads (the CV). The bot imports a CV newer than processed_at
-- into user_settings.profile with the user's own AI key.
create table user_files (
    user_id      uuid not null references app_users on delete cascade,
    kind         text not null,                     -- cv
    filename     text not null,
    content_type text not null,
    data         bytea not null,
    uploaded_at  timestamptz not null default now(),
    processed_at timestamptz,
    error        text,
    primary key (user_id, kind)
);

-- Bank-transfer payments: the customer submits the reference and a screenshot,
-- the admin checks the bank statement and approves (extends paid_until) or rejects.
create table payments (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references app_users on delete cascade,
    plan        text not null,
    term        text not null check (term in ('monthly', 'quarterly')),
    amount      numeric(10, 2) not null,
    currency    text not null,
    reference   text,
    note        text,
    proof       bytea,
    proof_type  text,
    status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
    created_at  timestamptz not null default now(),
    decided_at  timestamptz,
    period_end  timestamptz
);
create index payments_status on payments (status, created_at);
create index payments_user on payments (user_id, created_at desc);
