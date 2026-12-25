"""
Remote-job application bot.

    python3 run_daily.py tick                # what GitHub Actions runs every 30 min (see below)
    python3 run_daily.py plan                # will a tick right now apply to anything? (CI uses it)
    python3 run_daily.py run                 # one full cycle now, ignoring pacing/working hours
    python3 run_daily.py run --dry-run       # fill forms + screenshot, never submit
    python3 run_daily.py run --max 3         # cap applications this run
    python3 run_daily.py run --no-apply      # discover + fetch + screen only
    python3 run_daily.py run --job <job id>  # (re)process one specific job
    python3 run_daily.py refilter            # re-check filtered jobs after widening the title/location filters
    python3 run_daily.py rescreen            # re-judge queued jobs with the current fit + keyword-match rules
    python3 run_daily.py requeue             # retry jobs stuck on a form question or an emailed code
    python3 run_daily.py gmailcheck          # check the bot can read Greenhouse's code emails
    python3 run_daily.py import-cv [file]    # rebuild the profile from an uploaded Word CV
    python3 run_daily.py retry <job_id> ...  # re-queue jobs (fresh attempts) after fixing what failed them
    python3 run_daily.py mark <job_id> queued --last-outcome failed --note "..."   # correct a record
    python3 run_daily.py status              # pipeline counts + recent applications
    python3 run_daily.py export              # write output/jobbot_applications.csv

A tick does only what's due: discovery (every discover_every_hours), board fetch
(every fetch_every_hours), screening of up to screen_per_tick new jobs, and as
many applications as pacing allows right now -- the daily cap spread across the
day, each job applied to inside its own region's working hours (jobbot/pacing.py).

Pipeline: discover boards -> fetch Greenhouse/Lever/Ashby jobs -> prefilter ->
LLM screen (remote + open to where the user lives, or a country they can work in + CV fit) -> per job: answer form questions,
ATS-score + tailor CV, cover letter, fill, submit, verify -> SQLite + reports.
"""
import argparse
import csv
import fcntl
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone

from jobbot import alerts, boards, context, db, pacing, pg, replies, retry, screen, user_answers
from jobbot.util import (CONFIG_DIR, LLM, OUTPUT_DIR, PROJECT_ROOT, REPORTS_DIR, SETTINGS_PATH, load_json, load_settings,
                         now_iso)

LOCK_PATH = os.path.join(OUTPUT_DIR, "jobbot.lock")
ATTEMPT_OUTCOMES = ("applied", "failed", "dry_run")


def notify(title, text):
    if sys.platform != "darwin":
        return
    try:
        subprocess.run(["osascript", "-e", f'display notification {json.dumps(text)} with title {json.dumps(title)}'],
                       timeout=10, check=False)
    except Exception:  # noqa: BLE001
        pass


def rel(path):
    return os.path.relpath(path, PROJECT_ROOT) if path else path


def hours_since(conn, key):
    ts = db.get_meta(conn, key)
    if not ts:
        return float("inf")
    return (datetime.now(timezone.utc) - datetime.fromisoformat(ts)).total_seconds() / 3600


def submitted_today(conn, mode="live"):
    """Applications that went through today (UTC): what the daily cap counts
    (user: "10 a day" means 10 submitted). Dry-run rehearsals count in dry-run mode only."""
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    outcome = "dry_run" if mode == "dry_run" else "applied"
    return conn.execute("SELECT COUNT(*) FROM applications WHERE created_at LIKE ? AND mode=? AND outcome=?",
                        (day + "%", mode, outcome)).fetchone()[0]


def attempted_today(conn, mode="live"):
    """Every application attempt today (UTC), whatever its outcome: a safety cap so
    a day of failures can't loop on and on (settings.max_attempts_per_day)."""
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    q = (f"SELECT COUNT(*) FROM applications WHERE created_at LIKE ? AND mode=? "
         f"AND outcome IN ({','.join('?' * len(ATTEMPT_OUTCOMES))})")
    return conn.execute(q, (day + "%", mode) + ATTEMPT_OUTCOMES).fetchone()[0]


def plan_limits(conn, settings):
    """The active plan (config/plans.json, picked by jobbot.json "plan"), how many
    applications it has submitted this calendar month (UTC), and how many are left.
    The trial counts everything since sign-up instead (applications_total)."""
    plans = load_json(os.path.join(CONFIG_DIR, "plans.json"), default={"plans": {}})["plans"]
    plan = plans.get(settings.get("plan", "owner")) or {"name": "Unlimited", "applications_per_month": 10 ** 6,
                                                         "applications_per_day": 10 ** 6}
    if plan.get("applications_total"):
        # the trial's applications sent automatically (its Apply yourself list has its own cap)
        used = conn.execute("SELECT COUNT(*) FROM applications WHERE outcome='applied' AND mode='live'").fetchone()[0]
        return dict(plan, applications_per_month=plan["applications_total"]), used, max(0, plan["applications_total"] - used)
    month = datetime.now(timezone.utc).strftime("%Y-%m")
    used = conn.execute("SELECT COUNT(*) FROM applications WHERE outcome='applied' AND mode='live' AND created_at LIKE ?",
                        (month + "%",)).fetchone()[0]
    return plan, used, max(0, plan["applications_per_month"] - used)


def paced_quota(conn, settings, dry_run):
    """Applications this tick may start: the day's pacing, capped by the plan's
    daily and (live mode) monthly allowance."""
    plan, used, left = plan_limits(conn, settings)
    sched = dict(settings["schedule"])
    sched["applications_per_day"] = min(sched["applications_per_day"], plan["applications_per_day"])
    mode = "dry_run" if dry_run else "live"
    done = submitted_today(conn, mode)
    quota = pacing.tick_quota(sched, done)
    if attempted_today(conn, mode) >= settings.get("max_attempts_per_day", 30):
        quota = 0
    if not dry_run:
        quota = min(quota, left)
    return quota, done, sched["applications_per_day"], f"{plan['name']} plan: {used}/{plan['applications_per_month']} this month"


def company_applied_recently(conn, token):
    since = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    return conn.execute(
        "SELECT COUNT(*) FROM applications a JOIN jobs j ON j.id=a.job_id "
        "WHERE j.token=? AND a.outcome='applied' AND a.created_at>=?", (token, since)).fetchone()[0]


def pick_jobs(conn, settings, limit, job_id=None, regions=None):
    """Best-fit queued (or retryable failed) jobs, respecting the per-company cap
    and, when regions is given, only jobs whose region is in working hours now."""
    if job_id:
        return [dict(r) for r in conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,))]
    # Hiring systems that mostly block the bot (e.g. Ashby's spam check / CAPTCHA on cloud
    # runners) go last, so the one application a run makes isn't spent on a likely failure.
    last = list(settings.get("last_resort_ats") or [])
    rows = [dict(r) for r in conn.execute(
        "SELECT * FROM jobs WHERE (status='queued' OR (status='failed' AND attempts<?)) "
        "AND (next_try_at IS NULL OR next_try_at<=?) ORDER BY "
        + (f"CASE WHEN ats IN ({','.join('?' * len(last))}) THEN 1 ELSE 0 END, " if last else "")
        + "fit_score DESC, first_seen",
        (settings["max_attempts"], now_iso(), *last))]
    picked, per_company = [], {}
    for j in rows:
        # filters may have tightened since the job was queued; its posting age doesn't count
        # any more (a closed posting is caught by mark_closed when its board is fetched)
        reason = screen.prefilter(j, settings, queued=True)
        if reason:
            db.set_status(conn, j["id"], "filtered", reason)
            continue
        if regions is not None and not (pacing.job_regions(j) & regions):
            continue
        n = per_company.get(j["token"], company_applied_recently(conn, j["token"]))
        if n >= settings["max_per_company_per_30_days"]:
            continue
        per_company[j["token"]] = n + 1
        picked.append(j)
        if len(picked) >= limit:
            break
    return picked


def mark_closed(conn, fetched_jobs):
    """Queued jobs whose board was fetched but no longer lists them are closed."""
    seen = {j["id"] for j in fetched_jobs}
    tokens = {(j["ats"], j["token"]) for j in fetched_jobs}
    gone = [(r["id"], "removed from board")
            for r in conn.execute("SELECT id, ats, token FROM jobs WHERE status IN ('queued','new','failed')").fetchall()
            if (r["ats"], r["token"]) in tokens and r["id"] not in seen]
    db.set_statuses(conn, gone, "closed")
    return len(gone)


def capture_missing_questions(conn):
    """Jobs that stopped on questions before pending_questions existed only have
    the (truncated) labels in status_reason; for Greenhouse ones, recover the full
    questions from the public API so the dashboard can ask them."""
    from jobbot.apply import greenhouse
    have = db.get_pending(conn)
    rows = [dict(r) for r in conn.execute("SELECT * FROM jobs WHERE status='needs_manual' AND ats='greenhouse' "
                                          "AND status_reason LIKE 'required questions without a safe answer:%'")]
    for job in rows:
        if job["id"] in have:
            continue
        stuck = [x.strip() for x in job["status_reason"].split(":", 1)[1].split(" | ") if x.strip()]
        try:
            qs, _ = greenhouse.questions_for(job)
        except Exception as e:  # noqa: BLE001 -- closed posting, network: try again next run
            print(f"[answers] {job['company']}: could not read its questions ({e.__class__.__name__})")
            continue
        found = [q for q in qs if q["required"] and any(q["label"].strip().startswith(x[:80]) for x in stuck)]
        if found:
            db.set_pending(conn, job["id"], found)
            print(f"[answers] {job['company']} / {job['title']}: {len(found)} question(s) for you")


def requeue_answered(conn):
    """Jobs that stopped on questions the user has since answered in the
    dashboard go back in the queue."""
    from jobbot.answers import _match_option
    saved = user_answers.load()
    if not saved:
        return []
    back = []
    for job_id, pending in db.get_pending(conn).items():
        row = conn.execute("SELECT status, company, title FROM jobs WHERE id=?", (job_id,)).fetchone()
        if row and row["status"] == "needs_manual" and user_answers.resolves_all(pending, saved, job_id, _match_option):
            db.set_status(conn, job_id, "queued", "re-queued: you answered its questions")
            db.set_pending(conn, job_id, [])
            back.append(f"{row['company']} / {row['title']}")
    if back:
        print(f"[answers] {len(back)} job(s) re-queued after your answers: {'; '.join(back)}")
    return back


def store_fetched(conn, settings, jobs):
    """Keep the fetched postings this user may want: known ones are refreshed, a
    new one that fails the free title/location/preference check isn't stored
    (it's checked again for free on every fetch, so wider filters apply at once).
    Returns (new, skipped, closed)."""
    known = {r[0] for r in conn.execute("SELECT id FROM jobs")}
    keep = [j for j in jobs if j["id"] in known or not screen.prefilter(j, settings)]
    skipped = len(jobs) - len(keep)
    if db.is_pg(conn):
        new = pg.upsert_jobs(conn, keep, known)
    else:
        new = sum(db.upsert_job(conn, j) for j in keep)
        conn.commit()
    return new, skipped, mark_closed(conn, jobs)


def run_cycle(conn, settings, *, dry_run, discover, fetch, screen_limit, todo_fn, label):
    """One pass of the pipeline; each stage is switched on by the caller."""
    profile = context.profile()
    facts = context.facts()
    mode = "dry_run" if dry_run else "live"
    if not dry_run:  # jobs rehearsed in dry-run mode get applied to for real once live
        conn.execute("UPDATE jobs SET status='queued' WHERE status='dry_run'")
        conn.commit()
    llm = LLM()
    run_id = db.start_run(conn, mode, label)
    stats = {"boards": 0, "fetched": 0, "new_jobs": 0, "screened": 0, "queued": 0,
             "applied": 0, "needs_manual": 0, "failed": 0, "dry_run": 0, "closed": 0}
    notes, results = [], []
    print(f"=== job bot run #{run_id} ({mode}, {label}) {now_iso()} ===")
    capture_missing_questions(conn)
    back = requeue_answered(conn)
    if back:
        notes.append("Re-queued after your answers: " + "; ".join(back))

    if discover:
        boards.sync_seed_boards(conn)
        try:
            n_names, n_probed, added = boards.discover_boards(conn, settings["discovery_search_terms"])
            print(f"[discover] {n_names} remote-hiring companies, {n_probed} newly probed, {len(added)} boards added")
            if added:
                notes.append("New boards: " + ", ".join(added))
            db.set_meta(conn, "last_discover", now_iso())
        except Exception as e:  # noqa: BLE001
            notes.append(f"discovery failed: {e}")

    if fetch:
        boards.sync_seed_boards(conn)
        sched = settings["schedule"]
        jobs, stats["boards"], errors = boards.fetch_all_boards(
            conn, max_boards=None if label == "manual" else sched.get("fetch_boards_per_tick"),
            budget_s=None if label == "manual" else sched.get("fetch_budget_s"))
        stats["fetched"] = len(jobs)
        stats["new_jobs"], skipped, stats["closed"] = store_fetched(conn, settings, jobs)
        db.set_meta(conn, "last_fetch", now_iso())
        left = conn.execute("SELECT COUNT(*) FROM boards WHERE active AND last_fetched IS NULL").fetchone()[0]
        print(f"[fetch] {stats['boards']} boards, {len(jobs)} open jobs, {stats['new_jobs']} new to screen, "
              f"{skipped} not wanted (title/location), {len(errors)} board errors"
              + (f", {left} boards not fetched yet" if left else ""))
        if errors:
            notes.append(f"{len(errors)} boards failed to fetch (e.g. {errors[0]})")

    if screen_limit:
        c = screen.screen_new_jobs(conn, llm, profile, settings, limit=screen_limit)
        stats["screened"] = c["rejected"] + c["queued"]
        stats["queued"] = c["queued"]

    todo = todo_fn()
    if todo:
        print(f"[apply] {len(todo)} jobs to process ({mode})")
        from playwright.sync_api import sync_playwright
        from jobbot.apply import apply_one
        from jobbot.apply.common import open_context
        with sync_playwright() as pw:
            ctx = open_context(pw, headless=settings.get("headless", False) or bool(os.environ.get("JOBBOT_HEADLESS")))
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            for i, job in enumerate(todo):
                print(f"\n[apply {i + 1}/{len(todo)}] {job['company']} / {job['title']}  (fit {job['fit_score']})")
                used = dict(llm.usage)
                db.set_activity(conn, json.dumps({"job_id": job["id"], "company": job["company"], "title": job["title"],
                                                  "started_at": now_iso()}))
                try:
                    r = apply_one(page, llm, job, profile, facts, dry_run)
                finally:
                    db.set_activity(conn, None)
                m = r["materials"] or {}
                tokens = (llm.usage["input"] - used["input"], llm.usage["output"] - used["output"])
                print(f"   -> {r['status']}: {r['detail'][:200]}  [AI tokens {tokens[0]:,} in / {tokens[1]:,} out]")
                db.log_application(conn, job["id"], run_id, mode, r["status"], r["detail"],
                                   rel(m.get("cv_pdf")), rel(m.get("cover_letter_pdf")), r["answers"], rel(r["screenshot"]),
                                   tokens)
                if r["status"] == "llm_down":
                    # An AI outage says nothing about the job: keep it queued, don't burn an attempt,
                    # and stop rather than waiting out timeouts on every remaining job.
                    status, why, next_try = retry.decide("llm_down", r["detail"], 0)
                    db.set_status(conn, job["id"], status, why, next_try_at=next_try)
                    notes.append(f"AI models unavailable -- stopped after {i} of {len(todo)} jobs; the rest stay queued.")
                    break
                tries = (job["attempts"] or 0) + (0 if r["status"] == "dry_run" else 1)
                extra = {"attempts": tries}
                if m:
                    extra.update(ats_before=m["ats_before"], ats_after=m["ats_after"],
                                 missing_keywords=", ".join(m["missing_keywords"][:15]))
                # Passing problems go back in the queue after a pause; ones a retry can't fix stop (retry.py).
                new_status, why, next_try = retry.decide(r["status"], r["detail"], tries)
                if new_status != r["status"]:
                    print(f"   -> {retry.classify(r['status'], r['detail'])}: job is now {new_status}")
                db.set_status(conn, job["id"], new_status, why[:500], next_try_at=next_try, **extra)
                if m and db.is_pg(conn) and not dry_run:  # skipped: "Apply yourself"; otherwise what was sent
                    pg.save_materials(conn, job["id"], m.get("cv_pdf"), m.get("cover_letter_pdf"), r["detail"],
                                      for_self=new_status == "skipped")
                if new_status == "skipped" and re.search(r"spam", r["detail"] or "", re.I):
                    # That company's site flags this bot's submissions: its other jobs would go the same way.
                    n = conn.execute("UPDATE jobs SET status='skipped', status_reason=? WHERE ats=? AND token=? "
                                     "AND status='queued'", (f"skipped: {job['company']}'s site flagged an earlier "
                                                             "submission as spam", job["ats"], job["token"])).rowcount
                    conn.commit()
                    if n:
                        print(f"   -> skipped {n} more queued job(s) at {job['company']}")
                db.set_pending(conn, job["id"], r.get("pending") or [])
                stats[r["status"]] = stats.get(r["status"], 0) + 1
                results.append((job, r))
                if i < len(todo) - 1:
                    time.sleep(settings.get("pause_between_applications_s", 30))
            ctx.close()

    db.finish_run(conn, run_id, stats, "\n".join(notes), (llm.usage["input"], llm.usage["output"]))
    db.compact(conn)
    if results or stats["queued"] or notes or label == "manual":
        path = write_report(conn, run_id, mode, stats, notes, results)
        print(f"\nReport: {path}")
    if results:
        notify("Job bot", f"{stats['applied']} applied, {stats['needs_manual']} need you, {stats['failed']} failed")
    return stats


def acquire_lock():
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    lock = open(LOCK_PATH, "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print("Another run is in progress -- exiting.")
        return None
    return lock


def cmd_run(args):
    lock = acquire_lock()
    if not lock:
        return
    settings = load_settings()
    conn = db.connect()
    dry_run = args.dry_run or settings.get("mode") != "live"
    limit = args.max if args.max is not None else settings["max_applications_per_run"]
    if not dry_run:
        plan, used, left = plan_limits(conn, settings)
        if left < limit:
            print(f"[run] {plan['name']} plan: {used}/{plan['applications_per_month']} submitted this month -- capping at {left}")
        limit = min(limit, left)
    full = not args.job
    run_cycle(conn, settings, dry_run=dry_run, discover=full and settings.get("discover_new_boards") and not args.no_discover,
              fetch=full, screen_limit=settings.get("max_llm_screens_per_run") if full else 0,
              todo_fn=lambda: [] if args.no_apply else pick_jobs(conn, settings, limit, args.job), label="manual")


def cmd_tick(args):
    lock = acquire_lock()
    if not lock:
        return
    if pg.configured():
        return multi_tick(args)
    settings = load_settings()
    sched = settings["schedule"]
    conn = db.connect()
    dry_run = args.dry_run or settings.get("mode") != "live"

    discover = settings.get("discover_new_boards") and hours_since(conn, "last_discover") >= sched["discover_every_hours"]
    # Boards rotate: a fetching tick takes the ones fetched longest ago, within a time
    # budget; only every fetch_every_hours, so the other ticks stay ~1 billed minute.
    fetch = hours_since(conn, "last_fetch") >= sched["fetch_every_hours"]
    regions = pacing.open_regions(sched)
    quota, done, per_day, plan_note = paced_quota(conn, settings, dry_run)
    print(f"[tick] open regions: {sorted(regions) or 'none'} | attempted today: {done}/{per_day} "
          f"| quota now: {quota} | {plan_note} | discover: {bool(discover)} | fetch: {fetch} | mode: {'dry_run' if dry_run else 'live'}")
    run_cycle(conn, settings, dry_run=dry_run, discover=discover, fetch=fetch, screen_limit=sched["screen_per_tick"],
              todo_fn=lambda: pick_jobs(conn, settings, quota, regions=regions) if quota else [], label="tick")


def customer_setup(shared, u):
    """Import a newly uploaded CV, then say what's still missing before the bot
    can apply for this user (None = ready). The answer is kept as their
    bot_note, which their dashboard shows. The owner only gets the CV import
    (their keys come from GitHub secrets, their titles from jobbot.json)."""
    from jobbot import cv_import
    ctx = context.CURRENT
    keys = context.api_keys()
    has_ai = bool(keys.get("nvidia_api_key") or keys.get("groq_api_key"))
    cv = pg.pending_cv(shared, u["id"])
    if cv and has_ai:
        try:
            llm = LLM()
            profile = cv_import.profile_from_bytes(llm, cv[0], cv[1], ctx.profile)
            pg.cv_done(shared, u["id"], profile)
            print(f"[{u['email']}] CV imported: {len(profile['work_experience'])} roles")
            if u["plan"] != "owner" and not (ctx.preferences.get("include_keywords") or []):
                try:
                    titles = cv_import.suggest_titles(llm, profile)
                    from jobbot.plans import feature
                    cap = feature("job_titles")
                    pg.set_job_titles(shared, u["id"], titles if cap is None else titles[:int(cap)])
                    print(f"[{u['email']}] job titles from the CV: {', '.join(titles)}")
                except Exception as e:  # noqa: BLE001 -- they can add titles in Preferences
                    print(f"[{u['email']}] no job titles suggested: {e.__class__.__name__}")
            ctx = context.load(shared, u["id"])
            context.activate(ctx)
        except Exception as e:  # noqa: BLE001 -- shown to the user; they can upload again
            pg.cv_done(shared, u["id"], None, f"{e.__class__.__name__}: {str(e)[:300]}")
    if u["plan"] == "owner":
        return None
    personal = ctx.profile.get("personal") or {}
    if not has_ai:
        missing = "Add your NVIDIA API key (Settings -> API keys) so the bot can read jobs and fill forms."
    elif not ctx.profile.get("work_experience"):
        err = shared.execute("SELECT error FROM public.user_files WHERE user_id=? AND kind='cv'", (str(u["id"]),)).fetchone()
        missing = (f"Your CV couldn't be read ({err[0][:150]}) -- upload it again as Word or PDF." if err and err[0]
                   else "Upload your CV (Profile) so the bot knows what to apply for.")
    elif not all(personal.get(k) for k in ("full_name", "email", "phone", "country")):
        missing = "Fill in your name, email, phone and country (Profile) -- application forms require them."
    elif not (ctx.preferences.get("include_keywords") or []):
        missing = "Add the job titles you want (Preferences -> Job titles)."
    else:
        missing = None
    pg.set_bot_note(shared, u["id"], missing)
    _alert(alerts.setup_blocked, shared, u["id"], missing)
    return missing


def _alert(fn, *args):
    """Send one email alert; a failed alert never stops a run."""
    try:
        fn(*args)
    except Exception as e:  # noqa: BLE001
        print(f"[alerts] {fn.__name__}: {e.__class__.__name__}: {str(e)[:150]}")


def user_turns(shared):
    """(user, connection, settings) for each active user in fair turn order (the
    one whose last application is oldest first), with their context active. A
    user whose context can't be loaded or who hasn't finished setup is skipped."""
    for email, why in pg.inactive_users(shared):
        print(f"[{email}] skipped: {why}")
    for u in pg.active_users(shared):
        try:
            context.activate(context.load(shared, u["id"]))
            missing = customer_setup(shared, u)
        except Exception as e:  # noqa: BLE001
            print(f"[user {u['email']}] skipped: {e.__class__.__name__}: {e}")
            context.activate(None)
            continue
        if missing:
            print(f"[{u['email']}] waiting for setup: {missing}")
            context.activate(None)
            continue
        conn = db.connect(u["id"])
        try:
            yield u, conn, load_settings()
        finally:
            conn.close()
            context.activate(None)


def multi_tick(args):
    """The multi-user tick: shared work once (board discovery and fetch), then a
    turn per user -- their new postings, screening with their own AI keys, and as
    many applications as their plan and pacing allow (one per run by default)."""
    base = load_json(SETTINGS_PATH)
    sched = base["schedule"]
    shared = db.connect(None)
    discover = base.get("discover_new_boards") and hours_since(shared, "last_discover") >= sched["discover_every_hours"]
    fetch = hours_since(shared, "last_fetch") >= sched["fetch_every_hours"]
    print(f"=== multi-user tick {now_iso()} | discover: {bool(discover)} | fetch: {fetch} ===")
    users = pg.active_users(shared) if discover else []
    if discover:
        # Every active user's search: their titles and the countries they live in or want jobs in.
        rows = shared.execute("SELECT s.settings, s.preferences, s.profile->'personal'->>'country' FROM public.user_settings s "
                              "WHERE s.user_id IN (" + ",".join("?" * len(users)) + ")", [str(u["id"]) for u in users]).fetchall() if users else []
        terms = sorted({t.strip().lower() for st, pr, _ in rows
                        for t in ((st or {}).get("discovery_search_terms") or []) + ((pr or {}).get("include_keywords") or [])
                        if t and t.strip()}) or base["discovery_search_terms"]
        locations = sorted({c for _, pr, home in rows for c in [home] + ((pr or {}).get("abroad_countries") or []) if c})
        companies = sorted({c for _, pr, _ in rows for c in (pr or {}).get("only_companies") or [] if c})
        if len(terms) > 40:  # each term is a few requests to each job site: rotate a daily 40
            import random
            random.Random(datetime.now(timezone.utc).date().toordinal()).shuffle(terms)
            terms = sorted(terms[:40])
        boards.sync_seed_boards(shared)
        try:
            n_names, n_probed, added = boards.discover_boards(shared, terms, locations=locations, wanted_companies=companies)
            print(f"[discover] {n_names} companies, {n_probed} newly probed, {len(added)} boards added")
            db.set_meta(shared, "last_discover", now_iso())
        except Exception as e:  # noqa: BLE001
            print(f"[discover] failed: {e}")
    jobs = []
    if fetch:
        boards.sync_seed_boards(shared)
        jobs, n_boards, errors = boards.fetch_all_boards(shared, max_boards=sched.get("fetch_boards_per_tick"),
                                                         budget_s=sched.get("fetch_budget_s"))
        db.set_meta(shared, "last_fetch", now_iso())
        print(f"[fetch] {n_boards} boards, {len(jobs)} open jobs, {len(errors)} board errors")
    for u, conn, settings in user_turns(shared):
        try:
            if jobs:
                new, skipped, closed = store_fetched(conn, settings, jobs)
                print(f"[{u['email']}] {new} new to screen, {skipped} not wanted, {closed} closed")
            dry_run = args.dry_run or settings.get("mode") != "live"
            regions = pacing.open_regions(settings["schedule"])
            quota, done, per_day, plan_note = paced_quota(conn, settings, dry_run)
            print(f"[{u['email']}] applied today {done}/{per_day} | quota now {quota} | {plan_note}")
            run_cycle(conn, settings, dry_run=dry_run, discover=False, fetch=False,
                      screen_limit=settings["schedule"]["screen_per_tick"],
                      todo_fn=lambda: pick_jobs(conn, settings, quota, regions=regions) if quota else [], label="tick")
            _alert(alerts.questions_waiting, shared, conn, u["id"])
            _alert(alerts.plan_ending, shared, u["id"])
            _alert(replies.check, shared, u["id"])
            _alert(alerts.weekly_summary, shared, u["id"])
        except Exception as e:  # noqa: BLE001 -- one user's failure must not stop the others
            import traceback
            traceback.print_exc()
            print(f"[{u['email']}] run failed: {e.__class__.__name__}: {str(e)[:200]}")
    shared.close()


def cmd_plan(_args):
    """Cheap pre-check for CI: will this tick apply to anything? (decides whether
    to spend a minute installing Chrome). Writes apply=true/false to $GITHUB_OUTPUT."""
    if pg.configured():
        shared, ready = db.connect(None), 0
        for u, conn, settings in user_turns(shared):
            requeue_answered(conn)
            quota, _, _, plan_note = paced_quota(conn, settings, settings.get("mode") != "live")
            n = len(pick_jobs(conn, settings, quota, regions=pacing.open_regions(settings["schedule"]))) if quota else 0
            print(f"[plan] {u['email']}: quota {quota} | {plan_note} | jobs ready: {n}")
            ready += n
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a") as f:
                f.write(f"apply={'true' if ready else 'false'}\n")
        return
    settings = load_settings()
    sched = settings["schedule"]
    conn = db.connect()
    requeue_answered(conn)
    regions = pacing.open_regions(sched)
    quota, _, _, plan_note = paced_quota(conn, settings, settings.get("mode") != "live")
    n = len(pick_jobs(conn, settings, quota, regions=regions)) if quota else 0
    print(f"[plan] open regions: {sorted(regions) or 'none'} | quota: {quota} | {plan_note} | jobs ready: {n}")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"apply={'true' if n else 'false'}\n")


def write_report(conn, run_id, mode, stats, notes, results):
    os.makedirs(REPORTS_DIR, exist_ok=True)
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    path = os.path.join(REPORTS_DIR, f"{day}_run{run_id}.md")
    totals = dict(conn.execute("SELECT status, COUNT(*) FROM jobs GROUP BY status").fetchall())
    lines = [f"# Job bot report -- {day} (run #{run_id}, {mode})", "",
             f"Boards: {stats['boards']} | open jobs: {stats['fetched']} | new: {stats['new_jobs']} | "
             f"screened: {stats['screened']} | newly queued: {stats['queued']} | closed: {stats['closed']}", "",
             f"**Applied: {stats['applied']} | needs you: {stats['needs_manual']} | failed: {stats['failed']}"
             + (f" | dry-run: {stats['dry_run']}" if stats.get("dry_run") else "") + "**", "",
             "All-time pipeline: " + ", ".join(f"{k} {v}" for k, v in sorted(totals.items())), ""]
    if results:
        lines += ["| Outcome | Company | Role | Fit | ATS before > after | Detail |", "|---|---|---|---|---|---|"]
        for job, r in results:
            m = r["materials"] or {}
            ats = f"{m['ats_before']} > {m['ats_after']}" if m else ""
            lines.append(f"| {r['status']} | {job['company']} | [{job['title']}]({job['url']}) | {job['fit_score']} | {ats} | "
                         f"{r['detail'][:140].replace('|', '/')} |")
        lines.append("")
    manual = [(j, r) for j, r in results if r["status"] == "needs_manual"]
    if manual:
        lines += ["## Needs you", "Apply by hand (the tailored CV/cover letter is in the folder if one was made), or add the missing "
                  "fact to config/answers.json so the next run can do it:", ""]
        for j, r in manual:
            folder = rel((r["materials"] or {}).get("dir", ""))
            lines.append(f"- [{j['company']} -- {j['title']}]({j['url']}): {r['detail'][:300]}" + (f" (`{folder}`)" if folder else ""))
        lines.append("")
    if notes:
        lines += ["## Notes"] + [f"- {n}" for n in notes] + [""]
    text = "\n".join(lines)
    with open(path, "w") as f:
        f.write(text)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            f.write(text + "\n")
    return path


def cmd_refilter(_args):
    """Re-run the title/location prefilter on filtered jobs after widening the
    filters in config/jobbot.json; jobs that now pass go back to 'new' and the
    next tick re-fetches boards to restore their descriptions."""
    settings = load_settings()
    conn = db.connect()
    rows = [dict(r) for r in conn.execute("SELECT * FROM jobs WHERE status='filtered'")]
    reopened = [r["id"] for r in rows if screen.prefilter(r, settings) is None]
    conn.executemany("UPDATE jobs SET status='new', status_reason='re-opened by refilter' WHERE id=?",
                     [(i,) for i in reopened])
    conn.execute("DELETE FROM meta WHERE key='last_fetch'")
    conn.commit()
    print(f"{len(reopened)} of {len(rows)} filtered jobs re-opened; boards will be re-fetched on the next tick")


def cmd_import_boards(_args):
    """Add the public bulk lists of Greenhouse/Lever/Ashby boards (boards.py BULK_LISTS)."""
    conn = db.connect()
    added = boards.import_bulk_boards(conn)
    total = conn.execute("SELECT COUNT(*) FROM boards WHERE active").fetchone()[0]
    print(f"[import-boards] added {added}; {total} active boards now (fetched in rotation)")


def cmd_reopen(args):
    """Send rejected/filtered jobs whose reason matches a SQL LIKE pattern back to
    screening, e.g. after widening which jobs are wanted:
    reopen "not clearly remote%" "not remote%" """
    conn = db.connect()
    total = 0
    for pat in args.patterns:
        n = conn.execute("UPDATE jobs SET status='new', status_reason='re-opened: ' || status_reason "
                         "WHERE status IN ('rejected','filtered') AND status_reason LIKE ?", (pat,)).rowcount
        print(f"{n:5} re-opened  ({pat})")
        total += n
    conn.execute("DELETE FROM meta WHERE key='last_fetch'")  # filtered ones get their descriptions back on the next fetch
    conn.commit()
    print(f"{total} jobs go back through screening")


def cmd_rescreen(_args):
    """Re-judge every queued job with the current screening rules (fit prompt +
    keyword-match gate), e.g. after changing them."""
    settings = load_settings()
    profile = context.profile()
    conn = db.connect()
    llm = LLM()
    rows = [dict(r) for r in conn.execute("SELECT * FROM jobs WHERE status='queued'")]
    for job in rows:
        _, v, err = screen.screen_one(llm, job, profile, settings)
        if err:
            print(f"[rescreen] {job['company']} / {job['title']}: {err}")
            continue
        status, why = screen.verdict_status(v, settings)
        extra = {}
        if status == "queued" and settings.get("min_ats_score"):
            ok, ats, kws = screen.keyword_gate(llm, job, profile, settings)
            extra = {"keywords_json": json.dumps(kws)} if kws else {}
            if not ok:
                status, why = "rejected", f"fit {v.get('fit_score')} but keyword match {ats}% < {settings['min_ats_score']}%"
            elif ats is not None:
                why += f", keyword match {ats}%"
        db.set_status(conn, job["id"], status, why, fit_score=int(v.get("fit_score") or 0), **extra)
        print(f"[rescreen] {status:8} {job['company']} / {job['title']} -- {why}")


def cmd_requeue(_args):
    """Retry jobs that stopped on a form question -- run after improving
    config/answers.json or the answer rules."""
    conn = db.connect()
    n = conn.execute("UPDATE jobs SET status='queued' WHERE status='needs_manual' "
                     "AND (status_reason LIKE 'required questions%' "
                     "OR status_reason LIKE 'site asked for an email verification code%')").rowcount
    conn.commit()
    print(f"{n} jobs re-queued")


def cmd_mark(args):
    """Correct a job's record, e.g. a false 'applied':
    mark <job_id> queued --last-outcome failed --note "not actually submitted" """
    conn = db.connect()
    db.set_status(conn, args.job_id, args.status, args.note or "set manually")
    if args.last_outcome:
        conn.execute("UPDATE applications SET outcome=?, detail=detail || ' | corrected: ' || ? "
                     "WHERE id=(SELECT MAX(id) FROM applications WHERE job_id=?)",
                     (args.last_outcome, args.note or "manual correction", args.job_id))
        conn.commit()
    print(dict(conn.execute("SELECT id, status, status_reason FROM jobs WHERE id=?", (args.job_id,)).fetchone() or {}))


def cmd_import_cv(args):
    """Rebuild config/profile_cv.json from an uploaded Word CV (default
    config/cv/uploaded_cv.docx). Web-app users (the owner too) upload theirs on the website."""
    from jobbot import cv_import
    res = cv_import.import_cv(LLM(), args.path or cv_import.UPLOAD_PATH)
    print(f"[import-cv] profile updated: {res['roles']} roles, {res['skills']} skills, {res['education']} degrees")


def cmd_retry(args):
    """Put specific jobs back in the queue with a fresh attempt count, e.g. after
    fixing the bug that made them fail: retry <job_id> [<job_id> ...]"""
    conn = db.connect()
    for jid in args.job_ids:
        n = conn.execute("UPDATE jobs SET status='queued', attempts=0, status_reason='retry after fix' WHERE id=?", (jid,)).rowcount
        print(f"{jid}: {'queued' if n else 'not found'}")
    conn.commit()


def cmd_status(_args):
    conn = db.connect()
    print("Jobs by status:")
    for s, n in conn.execute("SELECT status, COUNT(*) FROM jobs GROUP BY status ORDER BY 2 DESC"):
        print(f"  {s:13} {n}")
    print(f"Boards: {conn.execute('SELECT COUNT(*) FROM boards WHERE active').fetchone()[0]}")
    print(f"Attempted today (UTC): {attempted_today(conn)} live, {attempted_today(conn, 'dry_run')} dry-run")
    print("\nTop queued:")
    for r in conn.execute("SELECT company, title, fit_score, screen_reason FROM jobs WHERE status='queued' "
                          "ORDER BY fit_score DESC LIMIT 15"):
        print(f"  {r['fit_score']:>3}  {r['company']} / {r['title']}  -- {(r['screen_reason'] or '')[:90]}")
    print("\nRecent applications:")
    for r in conn.execute("SELECT a.created_at, a.mode, a.outcome, j.company, j.title, a.detail FROM applications a "
                          "JOIN jobs j ON j.id=a.job_id ORDER BY a.id DESC LIMIT 15"):
        print(f"  {r['created_at'][:16]} {r['mode']:7} {r['outcome']:12} {r['company']} / {r['title']}  -- {r['detail'][:80]}")


def cmd_export(_args):
    conn = db.connect()
    path = os.path.join(OUTPUT_DIR, "jobbot_applications.csv")
    rows = conn.execute(
        "SELECT a.created_at, a.mode, a.outcome, j.company, j.title, j.location, j.url, j.fit_score, j.ats_before, "
        "j.ats_after, j.missing_keywords, a.detail, a.resume_path, a.cover_letter_path FROM applications a "
        "JOIN jobs j ON j.id=a.job_id ORDER BY a.id").fetchall()
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(rows[0].keys() if rows else ["created_at"])
        w.writerows([tuple(r) for r in rows])
    print(f"{len(rows)} rows -> {path}")


def cmd_gmailcheck(args):
    """Check the Gmail access: find the newest Greenhouse code email from the
    last day (optionally naming --company) and show its code masked."""
    from jobbot import gmail
    if not gmail.available():
        print("Gmail credentials missing (GMAIL_* secrets)")
        return
    q = f'greenhouse "{args.company}" newer_than:1d' if args.company else "greenhouse newer_than:1d"
    code, _ = gmail.wait_for_code(since=time.time() - 86400, query=q, timeout_s=1)
    print(f"Gmail OK; newest Greenhouse code: {code[:3] + '*' * (len(code) - 3) if code else 'none in the last day'}")
    for sender, subject in gmail.recent("greenhouse newer_than:2d in:anywhere"):
        print(f"  {sender[:60]} | {subject[:90]}")





def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    r = sub.add_parser("run")
    r.add_argument("--dry-run", action="store_true")
    r.add_argument("--max", type=int)
    r.add_argument("--no-apply", action="store_true")
    r.add_argument("--no-discover", action="store_true")
    r.add_argument("--job")
    t = sub.add_parser("tick")
    t.add_argument("--dry-run", action="store_true")
    sub.add_parser("plan")
    sub.add_parser("requeue")
    sub.add_parser("rescreen")
    sub.add_parser("refilter")
    sub.add_parser("import-boards")
    ro = sub.add_parser("reopen")
    ro.add_argument("patterns", nargs="+")
    mk = sub.add_parser("mark")
    mk.add_argument("job_id")
    mk.add_argument("status")
    mk.add_argument("--last-outcome")
    mk.add_argument("--note")
    sub.add_parser("status")
    sub.add_parser("export")
    ic = sub.add_parser("import-cv")
    ic.add_argument("path", nargs="?")
    rt = sub.add_parser("retry")
    rt.add_argument("job_ids", nargs="+")
    gc = sub.add_parser("gmailcheck")
    gc.add_argument("--company")
    args = ap.parse_args()
    if pg.configured() and args.cmd not in ("tick", "plan", "import-boards"):
        # Commands other than the tick act for the owner.
        shared = db.connect(None)
        owner = next((u for u in pg.active_users(shared) if u["plan"] == "owner"), None)
        if not owner:
            sys.exit("No owner account in the database (import one with scripts/import_sqlite.py).")
        context.activate(context.load(shared, owner["id"]))
        shared.close()
    {"run": cmd_run, "tick": cmd_tick, "plan": cmd_plan, "requeue": cmd_requeue, "rescreen": cmd_rescreen, "refilter": cmd_refilter, "reopen": cmd_reopen, "import-boards": cmd_import_boards, "mark": cmd_mark, "status": cmd_status, "export": cmd_export, "gmailcheck": cmd_gmailcheck, "retry": cmd_retry, "import-cv": cmd_import_cv}.get(args.cmd, lambda a: ap.print_help())(args)


if __name__ == "__main__":
    sys.exit(main())
