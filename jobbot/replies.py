"""Employers' replies to applications, found in the user's connected Gmail.

Opt-in (user_settings.settings.track_replies, the Email page). Once per run per
user, at most every few hours: list recent inbox emails that aren't from the
user, read only their sender, subject and Gmail's short preview (snippet), match
each to a job applied to (submitted by the bot or marked "I applied") in the
last 90 days by the company's name, and classify it by fixed rules:

    offer      "pleased to offer", "offer letter"
    rejected   "unfortunately", "not moving forward", "other candidates", ...
    interview  "interview", "schedule a call", "your availability", ...
    (an automatic "we received your application" is ignored)

The verdict goes on user_jobs.response (dashboard tabs "Interview or offer" /
"Employer said no", and the weekly summary). Nothing from the email is kept
except its subject line and date; no message is changed.
"""
import re
from datetime import datetime, timedelta, timezone

import requests

from . import context, gmail

CHECK_EVERY_HOURS = 3
LOOKBACK_DAYS = 90

OFFER = re.compile(r"pleased to (extend|offer)|offer letter|job offer|offer of employment|we('d| would) like to offer", re.I)
REJECTED = re.compile(r"unfortunately|not (to )?(move|moving) forward|other candidates|decided to (pursue|proceed with) other|"
                      r"will not be (progressing|proceeding|moving)|not be taking your application|position has been filled|"
                      r"no longer (being )?consider|regret to inform|not selected|unsuccessful", re.I)
INTERVIEW = re.compile(r"\binterview|schedule (a|an|the|some) (call|chat|time|meeting)|your availability|phone screen|"
                       r"calendly\.com|book a (time|slot)|next (step|round)s? (in|of) (the|our) (process|hiring)|"
                       r"assessment|take-?home|coding (challenge|test)", re.I)
RECEIVED = re.compile(r"(received|receipt of) your application|thank(s| you) for (applying|your application|your interest)|"
                      r"application (has been )?(received|submitted)", re.I)
# an email about a job application, not a company's newsletter or product mail
HIRING = re.compile(r"applica(tion|nt)|applied|candida(te|cy)|recruit|hiring|talent|\brole\b|position|vacanc|opportunit|interview", re.I)
RANK = {"reply": 0, "interview": 1, "rejected": 2, "offer": 3}
# words that say nothing about which company wrote
GENERIC = {"inc", "llc", "ltd", "limited", "gmbh", "co", "corp", "corporation", "company", "group", "the", "and", "of",
           "technologies", "technology", "labs", "health", "services", "solutions", "careers", "jobs", "talent", "team",
           "foundation", "global", "international", "systems", "software", "digital", "partners", "consulting", "holdings",
           "network", "media", "energy", "capital", "care", "home", "homes", "center", "centre", "city", "county", "school", "district"}


def classify(subject, snippet):
    text = f"{subject}\n{snippet}"
    if not HIRING.search(text):
        return None
    if OFFER.search(text):
        return "offer"
    if REJECTED.search(text):
        return "rejected"
    if INTERVIEW.search(text):
        return "interview"
    if RECEIVED.search(text):
        return None  # the automatic acknowledgement, not a reply
    return "reply"


def _keys(company):
    """Distinctive name parts to look for in an email: the whole name, and its
    longest word when that word is distinctive enough (not "foundation", "city")."""
    name = " ".join(re.sub(r"[^a-z0-9& ]+", " ", (company or "").lower()).split())
    words = [w for w in name.split() if w not in GENERIC and len(w) >= 4]
    keys = {name} if len(name) >= 4 else set()
    if words:
        keys.add(max(words, key=len))
    return keys


def _enabled():
    from .plans import feature
    ctx = context.CURRENT
    return (bool(ctx) and (ctx.settings or {}).get("track_replies") is True and feature("reply_tracking") != 0
            and gmail.available())


def check(shared, uid):
    """Look for new replies for this user; returns how many jobs got one."""
    if not _enabled():
        return 0
    from .alerts import _get, _put
    last = _get(shared, uid, "replies_checked")
    now = datetime.now(timezone.utc)
    if last and now - datetime.fromisoformat(last) < timedelta(hours=CHECK_EVERY_HOURS):
        return 0
    jobs = shared.execute(
        "SELECT j.job_id, p.company, MIN(a.created_at), j.response FROM public.user_jobs j "
        "JOIN public.postings p ON p.id = j.job_id JOIN public.applications a ON a.user_id = j.user_id AND a.job_id = j.job_id "
        "WHERE j.user_id = ? AND j.status IN ('applied', 'applied_self') AND a.mode = 'live' AND a.outcome IN ('applied', 'applied_self') "
        "AND a.created_at > now() - make_interval(days => ?) GROUP BY j.job_id, p.company, j.response ORDER BY MIN(a.created_at) DESC",
        (str(uid), LOOKBACK_DAYS)).fetchall()
    # the plan watches this many of the most recent applications for replies (config/plans.json)
    from .plans import feature
    limit = feature("reply_tracking")
    if limit is not None:
        jobs = jobs[:int(limit)]
    if not jobs:
        _put(shared, uid, "replies_checked", now.isoformat())
        return 0
    since = min(r[2] for r in jobs)
    days = max(1, min(LOOKBACK_DAYS, (now - since).days + 1))
    if last:  # only what arrived since the last look (with a day's overlap)
        days = min(days, max(1, (now - datetime.fromisoformat(last)).days + 1))
    token = gmail._access_token()
    hdr = {"Authorization": f"Bearer {token}"}
    r = requests.get(f"{gmail.API}/messages", headers=hdr, timeout=20,
                     params={"q": f"in:inbox newer_than:{days}d -from:me -category:promotions -category:social", "maxResults": 100})
    r.raise_for_status()
    found = 0
    for m in r.json().get("messages", []):
        msg = requests.get(f"{gmail.API}/messages/{m['id']}", headers=hdr, timeout=20,
                           params={"format": "metadata", "metadataHeaders": ["From", "Subject"]}).json()
        h = {x["name"].lower(): x["value"] for x in (msg.get("payload") or {}).get("headers", [])}
        sender, subject, snippet = h.get("from", ""), h.get("subject", ""), msg.get("snippet", "")
        when = datetime.fromtimestamp(int(msg.get("internalDate", 0)) / 1000, timezone.utc)
        hay = f"{sender}\n{subject}\n{snippet}".lower()
        for job_id, company, applied_at, response in jobs:
            if when < applied_at or not any(re.search(rf"(?<![a-z0-9]){re.escape(k)}(?![a-z0-9])", hay) for k in _keys(company)):
                continue
            verdict = classify(subject, snippet)
            if not verdict or RANK[verdict] < RANK.get(response or "", -1):
                continue
            shared.execute("UPDATE public.user_jobs SET response=?, response_at=?, response_subject=? WHERE user_id=? AND job_id=?",
                           (verdict, when.isoformat(), subject[:200], str(uid), job_id))
            print(f"[replies] {company}: {verdict} ({subject[:80]})")
            found += 1
            break
    _put(shared, uid, "replies_checked", now.isoformat())
    return found
