-- Profile photo (Settings > Account): the image is a user_files row (kind
-- 'photo'); photo_at says one exists and versions its URL, so every page can
-- show it without another query.
alter table app_users add column photo_at timestamptz;
