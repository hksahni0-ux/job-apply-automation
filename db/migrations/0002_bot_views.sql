-- Compatibility layer: the bot's SQL (written for its single-user SQLite file)
-- runs unchanged against Postgres with search_path = bot, public and the
-- session setting jobbot.user_id naming the user it works for. Each view shows
-- only that user's rows under the old table and column names; timestamps are
-- ISO text as the SQLite file stored them, so the bot's comparisons and
-- LIKE 'YYYY-MM-DD%' filters keep working. Writes the bot makes through plain
-- UPDATE/DELETE on jobs go through the trigger below; inserts go through
-- jobbot/db.py's Postgres functions.

create schema if not exists bot;

create or replace function bot.uid() returns uuid
    language sql stable as $$ select nullif(current_setting('jobbot.user_id', true), '')::uuid $$;

create or replace function bot.iso(t timestamptz) returns text
    language sql immutable as $$ select to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"') $$;

alter table applications      alter column user_id set default bot.uid();
alter table pending_questions alter column user_id set default bot.uid();
alter table runs              alter column user_id set default bot.uid();

-- ------------------------------------------------------------------ jobs = postings + this user's verdict

create view bot.jobs as
select p.id, p.ats, p.token, p.ats_job_id, p.company, p.title, p.location, p.workplace, p.url, p.apply_url,
       p.description, p.posted_at, bot.iso(u.first_seen) as first_seen, bot.iso(p.last_seen) as last_seen,
       u.fit_score, u.eligible as india_eligible, u.screen_reason, u.ats_before, u.ats_after, u.missing_keywords,
       u.status, u.status_reason, u.attempts, bot.iso(u.updated_at) as updated_at,
       p.keywords::text as keywords_json, u.work_mode, u.job_country, bot.iso(u.next_try_at) as next_try_at
from postings p join user_jobs u on u.job_id = p.id
where u.user_id = bot.uid();

create or replace function bot.jobs_write() returns trigger language plpgsql as $$
begin
    if tg_op = 'DELETE' then
        delete from user_jobs where user_id = bot.uid() and job_id = old.id;
        return old;
    end if;
    update user_jobs set
        status = new.status, status_reason = new.status_reason, fit_score = new.fit_score,
        eligible = new.india_eligible, screen_reason = new.screen_reason, ats_before = new.ats_before,
        ats_after = new.ats_after, missing_keywords = new.missing_keywords, attempts = coalesce(new.attempts, 0),
        work_mode = new.work_mode, job_country = new.job_country,
        next_try_at = nullif(new.next_try_at, '')::timestamptz,
        updated_at = coalesce(nullif(new.updated_at, '')::timestamptz, now())
    where user_id = bot.uid() and job_id = old.id;
    -- Posting facts are shared: only fill in what's new, never blank another user's copy.
    update postings set
        title = coalesce(new.title, title), location = coalesce(new.location, location),
        workplace = coalesce(new.workplace, workplace), apply_url = coalesce(new.apply_url, apply_url),
        description = coalesce(new.description, description),
        keywords = coalesce(nullif(new.keywords_json, '')::jsonb, keywords),
        last_seen = greatest(last_seen, coalesce(nullif(new.last_seen, '')::timestamptz, last_seen))
    where id = old.id;
    return new;
end $$;

create trigger jobs_write instead of update or delete on bot.jobs
    for each row execute function bot.jobs_write();

-- ------------------------------------------------------------------ per-user tables under their old names

create view bot.applications as
select id, job_id, run_id, mode, outcome, detail, resume_path, cover_letter_path, answers::text as answers_json,
       screenshot_path, bot.iso(created_at) as created_at, tokens_in, tokens_out
from applications where user_id = bot.uid();

create view bot.runs as
select id, bot.iso(started_at) as started_at, bot.iso(finished_at) as finished_at,
       coalesce(mode, '') || coalesce('/' || label, '') as mode, boards, fetched, new_jobs, screened, queued,
       applied, needs_manual, failed, notes, tokens_in, tokens_out
from runs where user_id = bot.uid();

create view bot.pending_questions as
select job_id, qkey, label, type, options::text as options_json, description, bot.iso(created_at) as created_at
from pending_questions where user_id = bot.uid();

-- The bot's meta keys (last_fetch, last_discover) are shared work: scope 'global'.
create view bot.meta as
select key, value from meta where scope = 'global';
