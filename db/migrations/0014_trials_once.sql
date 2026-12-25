-- One free trial per person: a one-way fingerprint (SHA-256 of the normalised email:
-- lower case, no "+tag", and for Gmail no dots) of every account that started a trial.
-- It survives account deletion, so signing up again doesn't restart the trial.
create table used_trials (
    email_hash text primary key,
    created_at timestamptz not null default now()
);

-- Payment records outlive the account (bookkeeping): the user link is cleared on
-- deletion and the payer's email kept on the payment itself.
alter table payments add column payer_email text;
update payments p set payer_email = u.email from app_users u where u.id = p.user_id and p.payer_email is null;
alter table payments alter column user_id drop not null;
alter table payments drop constraint payments_user_id_fkey;
alter table payments add constraint payments_user_id_fkey foreign key (user_id) references app_users on delete set null;
