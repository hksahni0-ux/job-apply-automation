"""Copy the single-user bot into the multi-user Postgres database as one user.

    python3 scripts/import_sqlite.py output/jobbot.db            # DATABASE_URL_UNPOOLED from env / .env.local
    python3 scripts/import_sqlite.py state/jobbot.db --replace   # re-import: drop this user's rows first

What goes where:
  config/profile_cv.json, answers.json, preferences.json,
  portfolio_projects.json, the per-user parts of jobbot.json   -> user_settings
  config/my_answers.json (answers, skills)                       -> saved_answers, user_settings.skills
  boards, probed_companies                                       -> shared tables (merged, never deleted)
  jobs                                                           -> postings (shared) + user_jobs (this user)
  pending_questions, runs, applications, meta                    -> this user's rows (meta last_* -> global)
API keys are not imported here: they're stored encrypted once the bot reads
them from the database (user_secrets).
"""
import argparse
import json
import os
import sqlite3
import sys

import psycopg
from psycopg.types.json import Jsonb

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from scripts.migrate import direct_url  # noqa: E402
from jobbot.user_answers import norm  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CONFIG = os.path.join(ROOT, "config")
# jobbot.json keys that describe this user's search rather than how the bot runs.
USER_SETTING_KEYS = ("mode", "plan", "min_fit_score", "min_ats_score", "min_skill_hits", "min_skill_hits_abroad",
                     "allow_unclear_eligibility", "job_types", "title_include_regex", "title_exclude_regex",
                     "discovery_search_terms", "max_per_company_per_30_days")


def cfg(name, default=None):
    path = os.path.join(CONFIG, name)
    return json.load(open(path)) if os.path.exists(path) else default


def ts(v):
    """SQLite stored ISO strings (or ''); Postgres wants a timestamp or null."""
    return v or None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("sqlite_db")
    ap.add_argument("--replace", action="store_true", help="delete this user's existing rows first")
    args = ap.parse_args()

    src = sqlite3.connect(args.sqlite_db)
    src.row_factory = sqlite3.Row
    rows = lambda q: [dict(r) for r in src.execute(q)]
    profile, facts = cfg("profile_cv.json"), cfg("answers.json")
    settings = cfg("jobbot.json")
    mine = cfg("my_answers.json", {"answers": [], "skills": []})
    email = profile["personal"]["email"]

    with psycopg.connect(direct_url()) as pg:
        with pg.transaction():
            old = pg.execute("select id from app_users where email=%s", (email,)).fetchone()
            if old and not args.replace:
                sys.exit(f"{email} is already imported (user {old[0]}); use --replace to re-import.")
            if old:
                pg.execute("delete from app_users where id=%s", (old[0],))  # cascades to every per-user table
            uid = pg.execute("insert into app_users (email, name, plan) values (%s, %s, %s) returning id",
                             (email, profile["personal"].get("full_name"), settings.get("plan", "owner"))).fetchone()[0]
            pg.execute("insert into user_settings (user_id, profile, facts, preferences, settings, skills, portfolio) "
                       "values (%s, %s, %s, %s, %s, %s, %s)",
                       (uid, Jsonb(profile), Jsonb(facts), Jsonb(cfg("preferences.json", {})),
                        Jsonb({k: settings[k] for k in USER_SETTING_KEYS if k in settings}),
                        mine.get("skills", []), Jsonb(cfg("portfolio_projects.json", []))))
            seen = set()
            for a in mine.get("answers", []):
                key = (norm(a["question"]), a.get("job_id") or "")
                if key in seen:
                    continue
                seen.add(key)
                pg.execute("insert into saved_answers (user_id, question, question_norm, answer, job_id, field_key, "
                           "company, source, saved_at) values (%s,%s,%s,%s,%s,%s,%s,%s,coalesce(%s::timestamptz, now()))",
                           (uid, a["question"], key[0], str(a["answer"]), a.get("job_id"), a.get("key"),
                            a.get("company"), a.get("source"), ts(a.get("saved_at"))))

            with pg.cursor() as cur:
                cur.executemany(
                    "insert into boards (ats, token, company, source, added_at, last_fetched, last_job_count, active) "
                    "values (%s,%s,%s,%s,coalesce(%s::timestamptz, now()),%s,%s,%s) on conflict (ats, token) do nothing",
                    [(b["ats"], b["token"], b["company"], b["source"], ts(b["added_at"]), ts(b["last_fetched"]),
                      b["last_job_count"], bool(b["active"])) for b in rows("select * from boards")])
                cur.executemany(
                    "insert into probed_companies values (%s,%s,%s,coalesce(%s::timestamptz, now())) on conflict do nothing",
                    [(p["name_slug"], p["name"], p["result"], ts(p["probed_at"])) for p in rows("select * from probed_companies")])
                # Filtered postings aren't kept any more (re-checked for free on every fetch).
                jobs = rows("select * from jobs where status != 'filtered'")
                cur.executemany(
                    "insert into postings (id, ats, token, ats_job_id, company, title, location, workplace, url, apply_url, "
                    "description, posted_at, keywords, first_seen, last_seen, closed_at) values "
                    "(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,coalesce(%s::timestamptz, now()),coalesce(%s::timestamptz, now()),%s) "
                    "on conflict (id) do update set description=coalesce(excluded.description, postings.description), "
                    "keywords=coalesce(excluded.keywords, postings.keywords), last_seen=greatest(excluded.last_seen, postings.last_seen)",
                    [(j["id"], j["ats"], j["token"], j["ats_job_id"], j["company"], j["title"], j["location"], j["workplace"],
                      j["url"], j["apply_url"], j["description"], j["posted_at"],
                      Jsonb(json.loads(j["keywords_json"])) if j.get("keywords_json") else None,
                      ts(j["first_seen"]), ts(j["last_seen"]),
                      ts(j["updated_at"]) if j["status"] == "closed" else None) for j in jobs])
                cur.executemany(
                    "insert into user_jobs (user_id, job_id, status, status_reason, fit_score, eligible, work_mode, job_country, "
                    "screen_reason, ats_before, ats_after, missing_keywords, attempts, next_try_at, first_seen, updated_at) values "
                    "(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,coalesce(%s::timestamptz, now()),coalesce(%s::timestamptz, now()))",
                    [(uid, j["id"], j["status"], j["status_reason"], j["fit_score"], j["india_eligible"], j.get("work_mode"),
                      j.get("job_country"), j["screen_reason"], j["ats_before"], j["ats_after"], j["missing_keywords"],
                      j["attempts"] or 0, ts(j.get("next_try_at")), ts(j["first_seen"]), ts(j["updated_at"])) for j in jobs])
                cur.executemany(
                    "insert into pending_questions (user_id, job_id, qkey, label, type, options, description, created_at) "
                    "values (%s,%s,%s,%s,%s,%s,%s,coalesce(%s::timestamptz, now()))",
                    [(uid, q["job_id"], q["qkey"], q["label"], q["type"], Jsonb(json.loads(q["options_json"] or "[]")),
                      q["description"], ts(q["created_at"])) for q in rows("select * from pending_questions")])

            run_ids = {}
            for r in rows("select * from runs order by id"):
                label = (r["mode"] or "").split("/")[-1] or None
                run_ids[r["id"]] = pg.execute(
                    "insert into runs (user_id, label, mode, started_at, finished_at, boards, fetched, new_jobs, screened, "
                    "queued, applied, needs_manual, failed, notes, tokens_in, tokens_out) values "
                    "(%s,%s,%s,coalesce(%s::timestamptz, now()),%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) returning id",
                    (uid, label, (r["mode"] or "").split("/")[0] or None, ts(r["started_at"]), ts(r["finished_at"]),
                     r["boards"], r["fetched"], r["new_jobs"], r["screened"], r["queued"], r["applied"],
                     r["needs_manual"], r["failed"], r["notes"], r.get("tokens_in"), r.get("tokens_out"))).fetchone()[0]
            with pg.cursor() as cur:
                cur.executemany(
                    "insert into applications (user_id, job_id, run_id, mode, outcome, detail, resume_path, cover_letter_path, "
                    "answers, screenshot_path, tokens_in, tokens_out, created_at) values "
                    "(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,coalesce(%s::timestamptz, now()))",
                    [(uid, a["job_id"], run_ids.get(a["run_id"]), a["mode"] or "live", a["outcome"] or "unknown", a["detail"],
                      a["resume_path"], a["cover_letter_path"], Jsonb(json.loads(a["answers_json"] or "{}")),
                      a["screenshot_path"], a.get("tokens_in"), a.get("tokens_out"), ts(a["created_at"]))
                     for a in rows("select * from applications order by id")])
                cur.executemany("insert into meta (scope, key, value) values ('global', %s, %s) "
                                "on conflict (scope, key) do update set value=excluded.value",
                                [(m["key"], m["value"]) for m in rows("select * from meta")])

            counts = {t: pg.execute(f"select count(*) from {t}" + (" where user_id=%s" if t not in
                                    ("boards", "probed_companies", "postings", "meta") else ""),
                                    (uid,) if t not in ("boards", "probed_companies", "postings", "meta") else ()).fetchone()[0]
                      for t in ("boards", "probed_companies", "postings", "user_jobs", "pending_questions", "runs",
                                "applications", "saved_answers", "meta")}
    print(f"imported {email} as user {uid}: {counts}")


if __name__ == "__main__":
    main()
