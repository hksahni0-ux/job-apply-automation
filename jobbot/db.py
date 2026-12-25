"""SQLite store for every job seen, its screening verdict and application outcome.

Job status lifecycle:
    new          -> fetched, not screened yet
    filtered     -> dropped by the cheap title/location prefilter (status_reason says why)
    rejected     -> LLM screening said poor fit or not open to candidates where they live
    queued       -> passed screening, waiting for an application slot
    applied      -> submitted and a confirmation was detected
    dry_run      -> form fully filled but not submitted (dry-run mode); re-queued when mode goes live
    needs_manual -> required questions only the user can answer; kept in pending_questions for the
                    dashboard, and the job goes back to queued once they're all answered
    skipped      -> can't be finished automatically (spam flag, CAPTCHA, a form the bot can't
                    complete): left alone, not handed to the user (jobbot/retry.py)
    failed       -> unexpected error; retried on later runs up to settings.max_attempts
    closed       -> posting disappeared from its board before we applied
"""
import json
import os
import sqlite3

from .util import DB_PATH, now_iso

SCHEMA = """
CREATE TABLE IF NOT EXISTS boards (
    ats TEXT NOT NULL, token TEXT NOT NULL, company TEXT,
    source TEXT, added_at TEXT, last_fetched TEXT, last_job_count INTEGER, active INTEGER DEFAULT 1,
    PRIMARY KEY (ats, token)
);
CREATE TABLE IF NOT EXISTS probed_companies (
    name_slug TEXT PRIMARY KEY, name TEXT, result TEXT, probed_at TEXT
);
CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, ats TEXT, token TEXT, ats_job_id TEXT,
    company TEXT, title TEXT, location TEXT, workplace TEXT,
    url TEXT, apply_url TEXT, description TEXT, posted_at TEXT,
    first_seen TEXT, last_seen TEXT,
    fit_score INTEGER, india_eligible TEXT, screen_reason TEXT,
    ats_before INTEGER, ats_after INTEGER, missing_keywords TEXT,
    status TEXT DEFAULT 'new', status_reason TEXT, attempts INTEGER DEFAULT 0,
    updated_at TEXT
);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status);
CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT, run_id INTEGER, mode TEXT,
    outcome TEXT, detail TEXT, resume_path TEXT, cover_letter_path TEXT,
    answers_json TEXT, screenshot_path TEXT, created_at TEXT
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS pending_questions (
    job_id TEXT NOT NULL, qkey TEXT NOT NULL, label TEXT, type TEXT, options_json TEXT, description TEXT,
    created_at TEXT, PRIMARY KEY (job_id, qkey)
);
CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT, finished_at TEXT, mode TEXT,
    boards INTEGER, fetched INTEGER, new_jobs INTEGER, screened INTEGER, queued INTEGER,
    applied INTEGER, needs_manual INTEGER, failed INTEGER, notes TEXT
);
"""


def is_pg(conn):
    return getattr(conn, "is_pg", False)


def connect(user_id=None):
    """The multi-user Postgres database when JOBBOT_DATABASE_URL is set (working
    for user_id), else the single-user SQLite file."""
    from . import context, pg
    if pg.configured():
        return pg.connect(user_id or (context.CURRENT.uid if context.CURRENT else None))
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    cols = {r[1] for r in conn.execute("PRAGMA table_info(jobs)")}
    if "keywords_json" not in cols:  # added 2026-10-07: keywords extracted at screening, reused for the CV
        conn.execute("ALTER TABLE jobs ADD COLUMN keywords_json TEXT")
    # 2026-10-09: jobs that could only be applied to by hand are skipped, not shown to the user.
    conn.execute("UPDATE jobs SET status='skipped' WHERE status='needs_manual' "
                 "AND COALESCE(status_reason, '') NOT LIKE 'required questions%'")
    for col in ("work_mode", "job_country"):  # added 2026-10-09: jobs beyond remote-only (screening verdict)
        if col not in cols:
            conn.execute(f"ALTER TABLE jobs ADD COLUMN {col} TEXT")
    if "next_try_at" not in cols:  # added 2026-10-09: when a job that hit a passing problem may be retried
        conn.execute("ALTER TABLE jobs ADD COLUMN next_try_at TEXT")
    # added 2026-10-09: AI tokens per application and per run, to price the plans on real usage
    for table in ("applications", "runs"):
        have = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
        for col in ("tokens_in", "tokens_out"):
            if col not in have:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} INTEGER")
    return conn


def upsert_board(conn, ats, token, company=None, source="seed"):  # same SQL on both backends
    conn.execute(
        "INSERT INTO boards (ats, token, company, source, added_at) VALUES (?,?,?,?,?) "
        "ON CONFLICT(ats, token) DO UPDATE SET company=COALESCE(excluded.company, boards.company)",
        (ats, token, company, source, now_iso()))


def upsert_job(conn, job):
    """Insert a newly seen job, or refresh last_seen/description on a known one.
    Returns True if the job is new."""
    if is_pg(conn):
        from . import pg
        return pg.upsert_job(conn, job)
    ts = now_iso()
    row = conn.execute("SELECT id FROM jobs WHERE id=?", (job["id"],)).fetchone()
    if row:
        # Descriptions are only kept for jobs still in play -- the ~95% filtered out
        # by title/location would otherwise make the database (synced to git) huge.
        if not job.get("description"):  # a stub listing never overwrites details fetched later
            conn.execute("UPDATE jobs SET last_seen=?, apply_url=? WHERE id=?", (ts, job["apply_url"], job["id"]))
            return False
        conn.execute("UPDATE jobs SET last_seen=?, title=?, location=?, workplace=?, apply_url=?, "
                     "description=CASE WHEN status IN ('filtered','closed') THEN NULL ELSE ? END WHERE id=?",
                     (ts, job["title"], job["location"], job.get("workplace", ""), job["apply_url"],
                      job.get("description", ""), job["id"]))
        return False
    conn.execute(
        "INSERT INTO jobs (id, ats, token, ats_job_id, company, title, location, workplace, url, apply_url, "
        "description, posted_at, first_seen, last_seen, status, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'new',?)",
        (job["id"], job["ats"], job["token"], job["ats_job_id"], job["company"], job["title"], job["location"],
         job.get("workplace", ""), job["url"], job["apply_url"], job.get("description", ""), job.get("posted_at", ""),
         ts, ts, ts))
    return True


def set_status(conn, job_id, status, reason=None, **fields):
    sets = ["status=?", "status_reason=?", "updated_at=?"]
    vals = [status, reason, now_iso()]
    if status in ("filtered", "closed"):
        sets.append("description=NULL")
    for k, v in fields.items():
        sets.append(f"{k}=?")
        vals.append(v)
    vals.append(job_id)
    conn.execute(f"UPDATE jobs SET {', '.join(sets)} WHERE id=?", vals)
    conn.commit()


def set_statuses(conn, items, status):
    """set_status for many jobs in one batch: items are (job_id, reason) pairs."""
    if not items:
        return
    desc = ", description=NULL" if status in ("filtered", "closed") else ""
    conn.executemany(f"UPDATE jobs SET status=?, status_reason=?, updated_at=?{desc} WHERE id=?",
                     [(status, reason, now_iso(), job_id) for job_id, reason in items])
    conn.commit()


def log_application(conn, job_id, run_id, mode, outcome, detail, resume_path=None, cover_letter_path=None,
                    answers=None, screenshot_path=None, tokens=(None, None)):
    if is_pg(conn):
        from . import pg
        return pg.log_application(conn, job_id, run_id, mode, outcome, detail, resume_path, cover_letter_path,
                                  answers, screenshot_path, tokens)
    conn.execute(
        "INSERT INTO applications (job_id, run_id, mode, outcome, detail, resume_path, cover_letter_path, "
        "answers_json, screenshot_path, created_at, tokens_in, tokens_out) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        (job_id, run_id, mode, outcome, detail, resume_path, cover_letter_path,
         json.dumps(answers or {}, ensure_ascii=False), screenshot_path, now_iso(), tokens[0], tokens[1]))
    conn.commit()


def compact(conn):
    """Filtered postings aren't kept any more (they're re-checked for free on
    every fetch); drop the old rows and give the space back, so the database
    synced to git stays small as the board list grows."""
    if is_pg(conn):
        from . import pg
        return pg.compact(conn)
    n = conn.execute("DELETE FROM jobs WHERE status='filtered' AND updated_at < datetime('now', '-1 day')").rowcount
    conn.commit()
    free = conn.execute("PRAGMA freelist_count").fetchone()[0]
    if n or free > 2000:
        conn.execute("VACUUM")
    return n


def start_run(conn, mode, label):
    """A runs row for this cycle; returns its id."""
    if is_pg(conn):
        from . import pg
        return pg.start_run(conn, mode, label)
    run_id = conn.execute("INSERT INTO runs (started_at, mode) VALUES (?,?)", (now_iso(), f"{mode}/{label}")).lastrowid
    conn.commit()
    return run_id


def set_activity(conn, value):
    """The job being applied to right now, for the web dashboard (multi-user database only)."""
    if is_pg(conn):
        from . import pg
        pg.set_activity(conn, value)


def finish_run(conn, run_id, stats, notes, tokens):
    if is_pg(conn):
        from . import pg
        return pg.finish_run(conn, run_id, stats, notes, tokens)
    conn.execute("UPDATE runs SET finished_at=?, boards=?, fetched=?, new_jobs=?, screened=?, queued=?, applied=?, "
                 "needs_manual=?, failed=?, notes=?, tokens_in=?, tokens_out=? WHERE id=?",
                 (now_iso(), stats["boards"], stats["fetched"], stats["new_jobs"], stats["screened"], stats["queued"],
                  stats["applied"], stats["needs_manual"], stats["failed"], notes, tokens[0], tokens[1], run_id))
    conn.commit()


def get_meta(conn, key, default=None):
    row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row[0] if row else default


def set_meta(conn, key, value):
    if is_pg(conn):
        from . import pg
        return pg.set_meta(conn, key, value)
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?,?)", (key, value))
    conn.commit()


def set_pending(conn, job_id, questions):
    """Replace a job's unanswered questions (an empty list clears them)."""
    if is_pg(conn):
        from . import pg
        return pg.set_pending(conn, job_id, questions)
    conn.execute("DELETE FROM pending_questions WHERE job_id=?", (job_id,))
    conn.executemany(
        "INSERT OR REPLACE INTO pending_questions (job_id, qkey, label, type, options_json, description, created_at) "
        "VALUES (?,?,?,?,?,?,?)",
        [(job_id, q["key"], q["label"], q["type"], json.dumps(q.get("options") or [], ensure_ascii=False),
          (q.get("description") or "")[:300], now_iso()) for q in questions])
    conn.commit()


def get_pending(conn, job_id=None):
    """{job_id: [question dicts]} of unanswered questions, for one job or all."""
    order = " ORDER BY created_at, qkey" if is_pg(conn) else " ORDER BY rowid"
    rows = conn.execute("SELECT * FROM pending_questions" + (" WHERE job_id=?" if job_id else "") + order,
                        (job_id,) if job_id else ())
    out = {}
    for r in rows:
        out.setdefault(r["job_id"], []).append({"key": r["qkey"], "label": r["label"], "type": r["type"],
                                                "options": json.loads(r["options_json"] or "[]"),
                                                "description": r["description"] or ""})
    return out
