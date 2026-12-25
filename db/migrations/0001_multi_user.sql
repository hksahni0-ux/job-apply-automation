-- Multi-user job bot (Neon Postgres). Applied by scripts/migrate.py over the
-- direct (non-pooled) connection, inside one transaction.
--
-- Shared by every user: the job boards, the companies probed for boards, and
-- the job index (postings). Fetching 16k boards once serves all users.
-- Per user: settings (CV profile, facts, preferences, skills), encrypted
-- secrets, saved answers, each user's verdict on each posting (user_jobs),
-- questions waiting for them, applications and runs. Every per-user table
-- carries user_id; the bot always filters by it (row-level security can be
-- added for the web app's direct access later).
--
-- Space (free plan): a posting is only stored once it passes at least one
-- user's free title/location check, and its description is cleared when no
-- user still needs it (jobbot compaction), as the SQLite version did.

create extension if not exists pgcrypto;  -- gen_random_uuid()

-- ------------------------------------------------------------------ users

create table app_users (
    id              uuid primary key default gen_random_uuid(),
    email           text not null unique,          -- the address applications are sent from
    name            text,
    auth_user_id    text unique,                   -- Neon Auth user id, once the web app signs users in
    plan            text not null default 'trial', -- key in config/plans.json
    plan_started_at timestamptz not null default now(),
    status          text not null default 'active' check (status in ('active', 'paused', 'cancelled')),
    created_at      timestamptz not null default now()
);

-- One row per user: what was config/*.json for the single-user bot.
create table user_settings (
    user_id     uuid primary key references app_users on delete cascade,
    profile     jsonb not null default '{}',   -- profile_cv.json (built from the uploaded CV)
    facts       jsonb not null default '{}',   -- answers.json (facts for screening questions)
    preferences jsonb not null default '{}',   -- preferences.json (dashboard: work modes, job types, ...)
    settings    jsonb not null default '{}',   -- per-user parts of jobbot.json (title filters, job_types, mode)
    skills      text[] not null default '{}',  -- skills added on the dashboard (not on the CV)
    portfolio   jsonb not null default '[]',   -- portfolio_projects.json
    updated_at  timestamptz not null default now()
);

-- API keys and OAuth tokens, encrypted by the app (AES-GCM; the key lives
-- outside the database, key_version allows rotation). Never stored in clear.
create table user_secrets (
    user_id     uuid not null references app_users on delete cascade,
    kind        text not null,                 -- nvidia_api_key | groq_api_key | gmail_refresh_token | ...
    ciphertext  bytea not null,
    nonce       bytea not null,
    key_version int not null default 1,
    updated_at  timestamptz not null default now(),
    primary key (user_id, kind)
);

-- Answers the user gave on the dashboard (was config/my_answers.json).
create table saved_answers (
    id            bigint generated always as identity primary key,
    user_id       uuid not null references app_users on delete cascade,
    question      text not null,
    question_norm text not null,               -- lowercased, punctuation squashed (user_answers.norm)
    answer        text not null,
    job_id        text,                        -- null = use on every job
    field_key     text,
    company       text,
    source        text,                        -- job | common | own
    saved_at      timestamptz not null default now()
);
create unique index saved_answers_one_per_scope on saved_answers (user_id, question_norm, coalesce(job_id, ''));

-- ------------------------------------------------------------------ shared job index

create table boards (
    ats            text not null,
    token          text not null,
    company        text,
    source         text,
    added_at       timestamptz not null default now(),
    last_fetched   timestamptz,
    last_job_count int,
    active         boolean not null default true,
    primary key (ats, token)
);
create index boards_rotation on boards (last_fetched nulls first) where active;

create table probed_companies (
    name_slug text primary key,
    name      text,
    result    text,
    probed_at timestamptz not null default now()
);

create table postings (
    id          text primary key,              -- '<ats>:<token>:<ats_job_id>'
    ats         text not null,
    token       text not null,
    ats_job_id  text not null,
    company     text,
    title       text,
    location    text,
    workplace   text,
    url         text,
    apply_url   text,
    description text,                          -- cleared once no user needs it
    posted_at   text,
    keywords    jsonb,                         -- ATS keywords extracted once, reused by every user
    first_seen  timestamptz not null default now(),
    last_seen   timestamptz not null default now(),
    closed_at   timestamptz                    -- gone from its board
);
create index postings_board on postings (ats, token);

-- ------------------------------------------------------------------ per user, per posting

-- Status lifecycle as in jobbot/db.py: new -> filtered | rejected | queued ->
-- applied | needs_manual (questions for the user) | skipped | closed | failed | dry_run.
create table user_jobs (
    user_id          uuid not null references app_users on delete cascade,
    job_id           text not null references postings on delete cascade,
    status           text not null default 'new',
    status_reason    text,
    fit_score        int,
    eligible         text,                     -- was india_eligible
    work_mode        text,
    job_country      text,
    screen_reason    text,
    ats_before       int,
    ats_after        int,
    missing_keywords text,
    attempts         int not null default 0,
    next_try_at      timestamptz,
    first_seen       timestamptz not null default now(),
    updated_at       timestamptz not null default now(),
    primary key (user_id, job_id)
);
create index user_jobs_status on user_jobs (user_id, status);
create index user_jobs_ready on user_jobs (user_id, fit_score desc) where status = 'queued';

create table pending_questions (
    user_id     uuid not null references app_users on delete cascade,
    job_id      text not null,
    qkey        text not null,
    label       text,
    type        text,
    options     jsonb not null default '[]',
    description text,
    created_at  timestamptz not null default now(),
    primary key (user_id, job_id, qkey)
);

-- ------------------------------------------------------------------ runs and applications

create table runs (
    id           bigint generated always as identity primary key,
    user_id      uuid references app_users on delete cascade,  -- null for shared work (board fetch, discovery)
    label        text,                                         -- tick | manual | fetch | discover
    mode         text,
    started_at   timestamptz not null default now(),
    finished_at  timestamptz,
    boards       int, fetched int, new_jobs int, screened int, queued int,
    applied      int, needs_manual int, failed int,
    notes        text,
    tokens_in    int,
    tokens_out   int
);
create index runs_user_started on runs (user_id, started_at desc);

create table applications (
    id                bigint generated always as identity primary key,
    user_id           uuid not null references app_users on delete cascade,
    job_id            text not null,
    run_id            bigint references runs on delete set null,
    mode              text not null,           -- live | dry_run
    outcome           text not null,
    detail            text,
    resume_path       text,                    -- object-storage key of the tailored CV
    cover_letter_path text,
    answers           jsonb,
    screenshot_path   text,
    tokens_in         int,
    tokens_out        int,
    created_at        timestamptz not null default now()
);
create index applications_user_day on applications (user_id, created_at desc);
create index applications_user_job on applications (user_id, job_id);

-- Small key/value state: scope 'global' (last_fetch, last_discover) or a user id.
create table meta (
    scope text not null default 'global',
    key   text not null,
    value text,
    primary key (scope, key)
);
