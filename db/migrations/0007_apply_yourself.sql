-- "Apply yourself": jobs the bot had to skip (a CAPTCHA, a site that flags
-- automated submissions, a form it couldn't finish) keep the CV and cover letter
-- it tailored, so the user can apply by hand from the dashboard. Kept 30 days
-- (pg.compact).
create table job_materials (
    user_id     uuid not null references app_users on delete cascade,
    job_id      text not null references postings on delete cascade,
    cv_pdf      bytea,
    letter_pdf  bytea,
    reason      text,
    created_at  timestamptz not null default now(),
    primary key (user_id, job_id)
);
