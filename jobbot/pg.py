"""Postgres (Neon) backend: the multi-user database behind the same interface
the bot's SQLite code uses (conn.execute with '?' placeholders, rows readable
by name or position, commit/rowcount).

A connection works for one user at a time: search_path = bot, public and the
session setting jobbot.user_id make the bot.* views (db/migrations/0002) show
that user's jobs, applications, runs and pending questions under their old
names. With no user it only sees the shared tables (boards, postings, meta).
Uses the direct (non-pooled) connection: the user setting is session state,
which PgBouncer's transaction pooling would drop.
"""
import decimal
import json
import os

import psycopg
from psycopg.types.json import Jsonb

ENV = "JOBBOT_DATABASE_URL"


def configured():
    return bool(os.environ.get(ENV))


class Row(tuple):
    """sqlite3.Row look-alike: row[0], row["col"], dict(row), unpacking."""
    _keys = ()

    def __getitem__(self, k):
        if isinstance(k, str):
            return tuple.__getitem__(self, self._keys.index(k))
        return tuple.__getitem__(self, k)

    def keys(self):
        return list(self._keys)


def _row_factory(cursor):
    names = [d.name for d in cursor.description] if cursor.description else []

    def make(values):
        r = Row(float(v) if isinstance(v, decimal.Decimal) else v for v in values)
        r._keys = names
        return r
    return make


def _sql(sql, params):
    # psycopg's placeholder is %s; with parameters, a literal % must be doubled.
    return sql if params is None else sql.replace("%", "%%").replace("?", "%s")


class Cursor:
    def __init__(self, cur):
        self._cur = cur
        self.rowcount = cur.rowcount
        self.lastrowid = None  # use RETURNING in Postgres

    def fetchone(self):
        return self._cur.fetchone() if self._cur.description else None

    def fetchall(self):
        return self._cur.fetchall() if self._cur.description else []

    def __iter__(self):
        return iter(self.fetchall())


class Conn:
    is_pg = True
    row_factory = None  # accepted and ignored (rows are always Row)

    def __init__(self, raw, user_id):
        self.raw, self.user_id = raw, user_id

    def _run(self, fn):
        """Run fn(cursor); if the connection died (an idle one is dropped while a
        form takes minutes to fill), reconnect once and run it again. Only a
        statement that never reached the database is retried."""
        try:
            return fn(self.raw.cursor(row_factory=_row_factory))
        except psycopg.OperationalError:
            if not (self.raw.closed or self.raw.broken or self.raw.pgconn.status != psycopg.pq.ConnStatus.OK):
                raise
            self.raw = _open(self.user_id)
            return fn(self.raw.cursor(row_factory=_row_factory))

    def execute(self, sql, params=None):
        def go(cur):
            cur.execute(_sql(sql, params), params)
            return Cursor(cur)
        return self._run(go)

    def executemany(self, sql, seq):
        rows = list(seq)

        def go(cur):
            cur.executemany(_sql(sql, ()), rows)
            return Cursor(cur)
        return self._run(go)

    def commit(self):
        self.raw.commit()

    def rollback(self):
        self.raw.rollback()

    def close(self):
        self.raw.close()


def _open(user_id):
    # Keepalives stop routers and the Neon proxy from dropping the connection
    # while it sits idle during a long form fill.
    # Autocommit: every statement stands alone, so no transaction sits open while a
    # form is being filled (Neon ends sessions left idle in a transaction).
    raw = psycopg.connect(os.environ[ENV], connect_timeout=30, autocommit=True, keepalives=1, keepalives_idle=30,
                          keepalives_interval=10, keepalives_count=5)
    raw.execute("set search_path = bot, public")
    raw.execute("select set_config('jobbot.user_id', %s, false)", (str(user_id) if user_id else "",))
    return raw


def connect(user_id=None):
    return Conn(_open(user_id), user_id)


def use_user(conn, user_id):
    conn.raw.execute("select set_config('jobbot.user_id', %s, false)", (str(user_id) if user_id else "",))
    conn.user_id = user_id


# ------------------------------------------------------------------ the writes db.py routes here

def upsert_job(conn, job):
    """Refresh the shared posting and give this user a 'new' row for it.
    True if the job is new for this user."""
    conn.execute(
        "INSERT INTO public.postings (id, ats, token, ats_job_id, company, title, location, workplace, url, apply_url, "
        "description, posted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET last_seen=now(), "
        # A stub listing (no description: details are fetched later) never overwrites fetched details.
        "title=CASE WHEN excluded.description='' THEN public.postings.title ELSE excluded.title END, "
        "location=CASE WHEN excluded.description='' THEN public.postings.location ELSE excluded.location END, "
        "workplace=CASE WHEN excluded.description='' THEN public.postings.workplace ELSE excluded.workplace END, "
        "apply_url=excluded.apply_url, "
        "description=COALESCE(NULLIF(excluded.description, ''), public.postings.description), closed_at=NULL",
        (job["id"], job["ats"], job["token"], job["ats_job_id"], job["company"], job["title"], job["location"],
         job.get("workplace", ""), job["url"], job["apply_url"], job.get("description", ""), job.get("posted_at", "")))
    if not conn.user_id:
        return False
    return conn.execute("INSERT INTO public.user_jobs (user_id, job_id) VALUES (bot.uid(), ?) ON CONFLICT DO NOTHING",
                        (job["id"],)).rowcount == 1


def upsert_jobs(conn, jobs, known):
    """upsert_job for many postings in two pipelined batches (one round trip each
    instead of two per posting: the database is ~10 ms from GitHub's runners but
    ~300 ms from a laptop in India). Returns how many are new for this user."""
    if not jobs:
        return 0
    conn.executemany(
        "INSERT INTO public.postings (id, ats, token, ats_job_id, company, title, location, workplace, url, apply_url, "
        "description, posted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET last_seen=now(), "
        # A stub listing (no description: details are fetched later) never overwrites fetched details.
        "title=CASE WHEN excluded.description='' THEN public.postings.title ELSE excluded.title END, "
        "location=CASE WHEN excluded.description='' THEN public.postings.location ELSE excluded.location END, "
        "workplace=CASE WHEN excluded.description='' THEN public.postings.workplace ELSE excluded.workplace END, "
        "apply_url=excluded.apply_url, "
        "description=COALESCE(NULLIF(excluded.description, ''), public.postings.description), closed_at=NULL",
        [(j["id"], j["ats"], j["token"], j["ats_job_id"], j["company"], j["title"], j["location"], j.get("workplace", ""),
          j["url"], j["apply_url"], j.get("description", ""), j.get("posted_at", "")) for j in jobs])
    new = [j["id"] for j in jobs if j["id"] not in known]
    if conn.user_id and new:
        conn.executemany("INSERT INTO public.user_jobs (user_id, job_id) VALUES (bot.uid(), ?) ON CONFLICT DO NOTHING",
                         [(i,) for i in new])
    conn.commit()
    return len(new)


def log_application(conn, job_id, run_id, mode, outcome, detail, resume_path, cover_letter_path, answers,
                    screenshot_path, tokens):
    conn.execute(
        "INSERT INTO public.applications (job_id, run_id, mode, outcome, detail, resume_path, cover_letter_path, "
        "answers, screenshot_path, tokens_in, tokens_out) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (job_id, run_id, mode, outcome, detail, resume_path, cover_letter_path, Jsonb(answers or {}),
         screenshot_path, tokens[0], tokens[1]))
    conn.commit()


def start_run(conn, mode, label):
    run_id = conn.execute("INSERT INTO public.runs (mode, label) VALUES (?, ?) RETURNING id", (mode, label)).fetchone()[0]
    conn.commit()
    return run_id


def finish_run(conn, run_id, stats, notes, tokens):
    conn.execute("UPDATE public.runs SET finished_at=now(), boards=?, fetched=?, new_jobs=?, screened=?, queued=?, "
                 "applied=?, needs_manual=?, failed=?, notes=?, tokens_in=?, tokens_out=? WHERE id=?",
                 (stats["boards"], stats["fetched"], stats["new_jobs"], stats["screened"], stats["queued"],
                  stats["applied"], stats["needs_manual"], stats["failed"], notes, tokens[0], tokens[1], run_id))
    conn.commit()


def set_meta(conn, key, value):
    conn.execute("INSERT INTO public.meta (scope, key, value) VALUES ('global', ?, ?) "
                 "ON CONFLICT (scope, key) DO UPDATE SET value=excluded.value", (key, value))
    conn.commit()


def set_activity(conn, value):
    """What the bot is doing for this user right now (JSON text; None clears it): the
    dashboard shows "Applying now" while it's set."""
    if value is None:
        conn.execute("DELETE FROM public.meta WHERE scope=bot.uid()::text AND key='now_applying'")
    else:
        conn.execute("INSERT INTO public.meta (scope, key, value) VALUES (bot.uid()::text, 'now_applying', ?) "
                     "ON CONFLICT (scope, key) DO UPDATE SET value=excluded.value", (value,))
    conn.commit()


def set_pending(conn, job_id, questions):
    conn.execute("DELETE FROM public.pending_questions WHERE user_id=bot.uid() AND job_id=?", (job_id,))
    conn.executemany(
        "INSERT INTO public.pending_questions (job_id, qkey, label, type, options, description) VALUES (?,?,?,?,?,?) "
        "ON CONFLICT DO NOTHING",
        [(job_id, q["key"], q["label"], q["type"], Jsonb(q.get("options") or []), (q.get("description") or "")[:300])
         for q in questions])
    conn.commit()


def compact(conn):
    """This user's filtered rows go (re-checked for free on every fetch), and
    verdicts older than 60 days on jobs never applied to; shared
    postings no user still needs lose their description, and ones nobody has
    any row for are dropped, keeping the free-plan database small."""
    n = conn.execute("DELETE FROM public.user_jobs WHERE user_id=bot.uid() AND status='filtered' "
                     "AND updated_at < now() - interval '1 day'").rowcount
    # Old "no" and closed verdicts: such postings are almost never re-listed (if one
    # is, it's simply screened again). Jobs with an application stay for history.
    n += conn.execute("DELETE FROM public.user_jobs u WHERE u.user_id=bot.uid() AND u.status IN "
                      "('rejected','closed','skipped') AND u.updated_at < now() - interval '60 days' AND NOT EXISTS "
                      "(SELECT 1 FROM public.applications a WHERE a.user_id=u.user_id AND a.job_id=u.job_id)").rowcount
    conn.execute("UPDATE public.postings p SET description=NULL WHERE description IS NOT NULL AND NOT EXISTS "
                 "(SELECT 1 FROM public.user_jobs u WHERE u.job_id=p.id AND u.status IN "
                 "('new','queued','needs_manual','failed','rejected','dry_run'))")
    # "Apply yourself" documents last 30 days; the ones a sent application used, 180 (interviews come later)
    conn.execute("DELETE FROM public.job_materials m WHERE m.user_id=bot.uid() AND (m.created_at < now() - interval '180 days' "
                 "OR (m.created_at < now() - interval '30 days' AND NOT EXISTS (SELECT 1 FROM public.user_jobs u WHERE "
                 "u.user_id=m.user_id AND u.job_id=m.job_id AND u.status IN ('applied','applied_self'))))")
    # usage log: chat counts matter for a day, Apply yourself counts for a trial / month
    conn.execute("DELETE FROM public.usage_events WHERE kind='chat' AND created_at < now() - interval '3 days'")
    conn.execute("DELETE FROM public.usage_events WHERE user_id=bot.uid() AND created_at < now() - interval '400 days'")
    conn.execute("DELETE FROM public.postings p WHERE NOT EXISTS (SELECT 1 FROM public.user_jobs u WHERE u.job_id=p.id) "
                 "AND first_seen < now() - interval '1 day'")
    conn.commit()
    return n


# ------------------------------------------------------------------ users

def active_users(conn):
    """Users the bot works for now: not paused, and the owner, a trial still
    running, or a paid plan not yet expired. Plans with the "priority" feature
    (Max) go first; within each group the one whose last application is oldest
    goes first (fair turns)."""
    from .plans import feature
    users = [dict(r) for r in conn.execute(
        "SELECT u.id, u.email, u.plan FROM public.app_users u WHERE u.status='active' AND (u.plan='owner' "
        "OR (u.plan='trial' AND u.trial_ends_at > now()) OR (u.plan<>'trial' AND u.paid_until > now())) ORDER BY "
        "(SELECT max(created_at) FROM public.applications a WHERE a.user_id=u.id) NULLS FIRST, u.created_at")]
    return sorted(users, key=lambda u: 0 if feature("priority", u["plan"]) and u["plan"] != "owner" else 1)


def inactive_users(conn):
    """(email, why) for each account active_users leaves out, so a run log says
    why someone got no turn instead of skipping them silently."""
    return [tuple(r) for r in conn.execute(
        "SELECT u.email, CASE WHEN u.status<>'active' THEN u.status "
        "WHEN u.plan='trial' THEN 'trial ended' ELSE 'plan expired' END FROM public.app_users u "
        "WHERE u.plan<>'owner' AND NOT (u.status='active' AND ((u.plan='trial' AND u.trial_ends_at > now()) "
        "OR (u.plan<>'trial' AND u.paid_until > now()))) OR (u.plan='owner' AND u.status<>'active') ORDER BY u.email")]


def save_materials(conn, job_id, cv_path, letter_path, reason, for_self=True):
    """Keep a job's tailored CV and letter so the dashboard can show what was sent; for a
    skipped job (for_self) they make its "Apply yourself" entry, which the plan caps."""
    read = lambda p: open(p, "rb").read() if p and os.path.exists(p) else None
    cv, letter = read(cv_path), read(letter_path)
    if not cv:
        return
    if not for_self:
        conn.execute("INSERT INTO public.job_materials (user_id, job_id, cv_pdf, letter_pdf) VALUES (bot.uid(), ?, ?, ?) "
                     "ON CONFLICT (user_id, job_id) DO UPDATE SET cv_pdf=excluded.cv_pdf, letter_pdf=excluded.letter_pdf, "
                     "reason=NULL, created_at=now()", (job_id, cv, letter))
        return
    # The plan caps how many jobs are prepared for the list in a period (config/plans.json
    # apply_yourself): the whole trial, or the calendar month on paid plans. Counted from
    # usage_events, which isn't touched when the user clears the list, so clearing earns nothing.
    from .plans import all_plans, current_plan_id, feature
    cap = feature("apply_yourself")
    already = conn.execute("SELECT 1 FROM public.usage_events WHERE user_id=bot.uid() AND kind='apply_yourself' AND ref=?",
                           (job_id,)).fetchone()
    if cap is not None and not already:
        trial = bool((all_plans().get(current_plan_id()) or {}).get("applications_total"))
        used = conn.execute("SELECT count(*) FROM public.usage_events WHERE user_id=bot.uid() AND kind='apply_yourself'"
                            + ("" if trial else " AND created_at >= date_trunc('month', now())")).fetchone()[0]
        if used >= int(cap):
            print(f"   (Apply yourself: {used}/{cap} used {'in the trial' if trial else 'this month'}; not kept)")
            return
    conn.execute("INSERT INTO public.usage_events (user_id, kind, ref) VALUES (bot.uid(), 'apply_yourself', ?) "
                 "ON CONFLICT DO NOTHING", (job_id,))
    conn.execute("INSERT INTO public.job_materials (user_id, job_id, cv_pdf, letter_pdf, reason) VALUES (bot.uid(), ?, ?, ?, ?) "
                 "ON CONFLICT (user_id, job_id) DO UPDATE SET cv_pdf=excluded.cv_pdf, letter_pdf=excluded.letter_pdf, "
                 "reason=excluded.reason, created_at=now()", (job_id, cv, letter, (reason or "")[:300]))


def set_bot_note(conn, user_id, note):
    """What the bot needs from this user (shown on their dashboard); None clears it."""
    conn.execute("UPDATE public.app_users SET bot_note=?, bot_note_at=now() WHERE id=?", (note, str(user_id)))


def pending_cv(conn, user_id):
    """(filename, bytes) of an uploaded CV not imported yet, else None."""
    r = conn.execute("SELECT filename, data FROM public.user_files WHERE user_id=? AND kind='cv' "
                     "AND (processed_at IS NULL OR processed_at < uploaded_at)", (str(user_id),)).fetchone()
    return (r[0], bytes(r[1])) if r else None


def set_job_titles(conn, user_id, titles):
    """Fill Preferences -> Job titles (only if the user hasn't set any)."""
    conn.execute("UPDATE public.user_settings SET preferences = jsonb_set(preferences, '{include_keywords}', ?::jsonb) "
                 "WHERE user_id=? AND coalesce(jsonb_array_length(preferences->'include_keywords'), 0) = 0",
                 (json.dumps(titles), str(user_id)))


def cv_done(conn, user_id, profile, error=None):
    """Record the CV import: the new profile on success, the reason otherwise."""
    if profile is not None:
        conn.execute("UPDATE public.user_settings SET profile=?, updated_at=now() WHERE user_id=?",
                     (Jsonb(profile), str(user_id)))
    conn.execute("UPDATE public.user_files SET processed_at=now(), error=? WHERE user_id=? AND kind='cv'",
                 (error, str(user_id)))


def user_bundle(conn, user_id):
    """Everything per-user the bot reads: settings row, saved answers, encrypted secrets."""
    s = conn.execute("SELECT u.email, u.plan, s.profile, s.facts, s.preferences, s.settings, s.skills, s.portfolio "
                     "FROM public.app_users u JOIN public.user_settings s ON s.user_id=u.id WHERE u.id=?",
                     (str(user_id),)).fetchone()
    answers = [dict(r) for r in conn.execute(
        "SELECT question, answer, job_id, field_key AS key, company, source, "
        "to_char(saved_at, 'YYYY-MM-DD\"T\"HH24:MI:SS') AS saved_at FROM public.saved_answers WHERE user_id=?",
        (str(user_id),))]
    secrets = {r["kind"]: (bytes(r["ciphertext"]), bytes(r["nonce"]), r["key_version"]) for r in conn.execute(
        "SELECT kind, ciphertext, nonce, key_version FROM public.user_secrets WHERE user_id=?", (str(user_id),))}
    return dict(s) if s else None, answers, secrets



def dumps(v):
    return json.dumps(v, ensure_ascii=False)
