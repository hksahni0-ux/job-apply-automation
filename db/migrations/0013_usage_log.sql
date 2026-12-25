-- A permanent record of metered use, counted for plan limits so that clearing a
-- list or deleting items can never earn more: 'apply_yourself' (a job prepared
-- for the user to send; counted per trial / per calendar month), 'chat' (an
-- assistant message; counted per day). Website visitors' chat messages have no
-- user_id and a hashed network address in ref. pg.compact prunes old rows.
create table usage_events (
    id         bigint generated always as identity primary key,
    user_id    uuid references app_users on delete cascade,
    kind       text not null,
    ref        text,
    created_at timestamptz not null default now()
);
create index usage_events_user on usage_events (user_id, kind, created_at desc);
create index usage_events_kind on usage_events (kind, created_at desc);
create unique index usage_events_once on usage_events (user_id, kind, ref) where kind = 'apply_yourself';
