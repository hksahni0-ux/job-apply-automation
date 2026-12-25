-- 2026-10-09 (user decision): jobs that could only be applied to by hand are
-- skipped, not listed for the user; only ones waiting on the user's answers stay.
update user_jobs set status = 'skipped'
where status = 'needs_manual' and coalesce(status_reason, '') not like 'required questions%';
