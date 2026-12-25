-- Sources whose listings only carry a stub (Jobylon's sitemap, Paylocity's
-- board) get each job's details fetched later (screen.describe_pending): the
-- real company and its key can then be written through bot.jobs too.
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
        company = coalesce(nullif(new.company, ''), company), token = coalesce(nullif(new.token, ''), token),
        description = coalesce(new.description, description),
        posted_at = coalesce(nullif(new.posted_at, ''), posted_at),
        keywords = coalesce(nullif(new.keywords_json, '')::jsonb, keywords),
        last_seen = greatest(last_seen, coalesce(nullif(new.last_seen, '')::timestamptz, last_seen))
    where id = old.id;
    return new;
end $$;
