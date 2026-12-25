"""Email alerts, delivered into the user's own Gmail inbox (gmail.deliver):
free, no mail server or sending domain, and only for users who connected
Gmail and haven't switched alerts off (user_settings.settings.alerts=false).

Each alert goes once per change, never on every run: what was last sent is
kept in meta under scope 'user:<id>'.
- questions: jobs newly waiting for answers only the user can give
- setup: the bot can't apply until they add something (same note: every 3 days)
- plan: the trial or paid plan ends within 2 days (once per end date)
- weekly: a summary once a week (sent, employers' replies, waiting on the user,
  follow-ups due)
"""
import json
from datetime import datetime, timedelta, timezone

from . import context, gmail
from .util import SETTINGS_PATH, load_json


def _enabled(feature_name=None):
    """Alerts are on for this user (and, for the gated ones, their plan includes them:
    "alerts" / "weekly_summary" in config/plans.json). Setup and plan-ending notices
    are account notices and go to every plan."""
    ctx = context.CURRENT
    if feature_name:
        from .plans import feature
        if not feature(feature_name):
            return False
    return bool(ctx) and (ctx.settings or {}).get("alerts", True) is not False and gmail.available()


def _get(shared, uid, key):
    r = shared.execute("SELECT value FROM public.meta WHERE scope=? AND key=?", (f"user:{uid}", key)).fetchone()
    return json.loads(r[0]) if r and r[0] else None


def _put(shared, uid, key, value):
    shared.execute("INSERT INTO public.meta (scope, key, value) VALUES (?, ?, ?) "
                   "ON CONFLICT (scope, key) DO UPDATE SET value=excluded.value", (f"user:{uid}", key, json.dumps(value)))


def _send(subject, lines, url, button):
    ctx = context.CURRENT
    to = (ctx.settings or {}).get("gmail_address") or (ctx.profile.get("personal") or {}).get("email") or ctx.email
    first = (ctx.profile.get("personal") or {}).get("first_name") or ""
    text = "\n".join([f"Hi {first}," if first else "Hi,", "", *lines, "", f"{button}: {url}", "",
                      "-- JobBot (turn these emails off on the Email page)"])
    items = "".join(f"<li>{_esc(x[2:])}</li>" for x in lines if x.startswith("- "))
    paras = "".join(f"<p>{_esc(x)}</p>" for x in lines if x and not x.startswith("- "))
    body = (f"<div style=\"font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#0b1437\">"
            f"<p>{'Hi ' + _esc(first) + ',' if first else 'Hi,'}</p>{paras}{f'<ul>{items}</ul>' if items else ''}"
            f"<p><a href=\"{url}\" style=\"display:inline-block;background:#3d4ef5;color:#fff;padding:10px 18px;border-radius:10px;"
            f"text-decoration:none;font-weight:600\">{_esc(button)}</a></p>"
            f"<p style=\"color:#5f6673;font-size:13px\">JobBot · turn these emails off on the Email page</p></div>")
    gmail.deliver(to, subject, text, body)


def _esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _app_url():
    return load_json(SETTINGS_PATH)["app_url"].rstrip("/")


def questions_waiting(shared, conn, uid):
    """New jobs stopped on questions only the user can answer."""
    if not _enabled("alerts"):
        return
    rows = conn.execute("SELECT j.id, j.company, j.title, COUNT(q.qkey) FROM jobs j JOIN pending_questions q ON q.job_id=j.id "
                        "WHERE j.status='needs_manual' GROUP BY j.id, j.company, j.title ORDER BY j.company").fetchall()
    told = set(_get(shared, uid, "alert_questions") or [])
    new = [r for r in rows if r[0] not in told]
    if not new:
        return
    n = len(rows)
    lines = [f"{n} job{'s are' if n != 1 else ' is'} waiting for answers only you can give. "
             "Answer them and the bot applies on its next run; your answers are saved and reused on later forms.", ""]
    lines += [f"- {r[1]} — {r[2]} ({r[3]} question{'s' if r[3] != 1 else ''})" for r in new[:15]]
    if len(new) > 15:
        lines.append(f"- and {len(new) - 15} more")
    _send(f"{len(new)} job{'s' if len(new) != 1 else ''} need{'' if len(new) != 1 else 's'} your answers",
          lines, f"{_app_url()}/app/answers", "Answer the questions")
    _put(shared, uid, "alert_questions", sorted(told | {r[0] for r in rows}))


def setup_blocked(shared, uid, note):
    """The bot can't apply until the user adds something (their dashboard says the same)."""
    if not note or not _enabled():
        return
    last = _get(shared, uid, "alert_setup") or {}
    now = datetime.now(timezone.utc)
    if last.get("note") == note and now - datetime.fromisoformat(last["at"]) < timedelta(days=3):
        return
    _send("JobBot can't apply for you yet", [note], f"{_app_url()}/app", "Open your dashboard")
    _put(shared, uid, "alert_setup", {"note": note, "at": now.isoformat()})


def plan_ending(shared, uid):
    """The trial or paid plan ends within 2 days."""
    if not _enabled():
        return
    u = shared.execute("SELECT plan, trial_ends_at, paid_until FROM public.app_users WHERE id=?", (str(uid),)).fetchone()
    if not u or u[0] == "owner":
        return
    end = u[1] if u[0] == "trial" else u[2]
    now = datetime.now(timezone.utc)
    if not end or not now < end <= now + timedelta(days=2):
        return
    key = end.date().isoformat()
    if _get(shared, uid, "alert_plan") == key:
        return
    what = "free trial" if u[0] == "trial" else "plan"
    _send(f"Your JobBot {what} ends on {end.strftime('%d %b')}",
          [f"Your {what} ends on {end.strftime('%d %B %Y')}. After that the bot stops applying for you.",
           "Choose a plan to keep it going -- your CV, answers and job history stay as they are."],
          f"{_app_url()}/app/billing", "Choose a plan")
    _put(shared, uid, "alert_plan", key)


FOLLOW_UP_DAYS = 14


def weekly_summary(shared, uid):
    """Once a week: what went out, what employers said, and what's waiting on the user."""
    if not _enabled("weekly_summary"):
        return
    now = datetime.now(timezone.utc)
    week = now.strftime("%G-W%V")
    if _get(shared, uid, "alert_weekly") == week:
        return
    u = str(uid)
    sent = shared.execute(
        "SELECT p.company, p.title FROM public.applications a JOIN public.postings p ON p.id = a.job_id "
        "WHERE a.user_id = ? AND a.mode = 'live' AND a.outcome IN ('applied', 'applied_self') AND a.created_at > now() - interval '7 days' "
        "ORDER BY a.created_at DESC", (u,)).fetchall()
    replies = shared.execute(
        "SELECT p.company, p.title, j.response FROM public.user_jobs j JOIN public.postings p ON p.id = j.job_id "
        "WHERE j.user_id = ? AND j.response IS NOT NULL AND j.response_at > now() - interval '7 days' ORDER BY j.response_at DESC", (u,)).fetchall()
    waiting = shared.execute(
        "SELECT count(*) FILTER (WHERE j.status = 'needs_manual'), count(*) FILTER (WHERE j.status = 'skipped' AND m.job_id IS NOT NULL) "
        "FROM public.user_jobs j LEFT JOIN public.job_materials m ON m.user_id = j.user_id AND m.job_id = j.job_id WHERE j.user_id = ?",
        (u,)).fetchone()
    follow = shared.execute(
        "SELECT p.company, p.title FROM public.user_jobs j JOIN public.postings p ON p.id = j.job_id "
        "WHERE j.user_id = ? AND j.status IN ('applied', 'applied_self') AND j.response IS NULL "
        "AND j.updated_at BETWEEN now() - make_interval(days => ?) AND now() - make_interval(days => ?) ORDER BY j.updated_at",
        (u, FOLLOW_UP_DAYS + 7, FOLLOW_UP_DAYS)).fetchall()
    if not (sent or replies or waiting[0] or waiting[1] or follow):
        _put(shared, uid, "alert_weekly", week)
        return
    word = {"interview": "interview", "offer": "offer", "rejected": "not moving forward", "reply": "replied"}
    lines = [f"Your week: {len(sent)} application{'s' if len(sent) != 1 else ''} sent"
             + (f", {len(replies)} repl{'ies' if len(replies) != 1 else 'y'} from employers." if replies else ".")]
    if replies:
        lines += ["", "Replies:"] + [f"- {c} — {t}: {word.get(r, r)}" for c, t, r in replies[:10]]
    if sent:
        lines += ["", "Sent this week:"] + [f"- {c} — {t}" for c, t in sent[:10]]
        if len(sent) > 10:
            lines.append(f"- and {len(sent) - 10} more")
    if waiting[0] or waiting[1]:
        lines += ["", "Waiting on you:"]
        if waiting[0]:
            lines.append(f"- {waiting[0]} job{'s' if waiting[0] != 1 else ''} need{'' if waiting[0] != 1 else 's'} your answers")
        if waiting[1]:
            lines.append(f"- {waiting[1]} good match{'es' if waiting[1] != 1 else ''} to apply to yourself (CV and cover letter ready)")
    if follow:
        lines += ["", f"No reply after {FOLLOW_UP_DAYS} days -- a short, polite follow-up can help:"] + [f"- {c} — {t}" for c, t in follow[:8]]
    _send(f"Your week with JobBot: {len(sent)} sent" + (f", {len(replies)} replies" if replies else ""),
          lines, f"{_app_url()}/app", "Open your dashboard")
    _put(shared, uid, "alert_weekly", week)
