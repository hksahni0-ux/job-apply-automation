"""Answers the user typed into the dashboard for questions the bot couldn't
answer truthfully on its own.

With the database they're the user's saved_answers rows (written by the web
app's Questions page); in the single-user file mode, config/my_answers.json:

    {"answers": [{"question": "...", "answer": "...", "job_id": null | "<job id>",
                  "key": "<form field key>", "saved_at": "..."}]}

job_id null means "use for this question on any job"; otherwise the answer is
only used on that job. A saved answer always wins over the rules and the LLM,
and the reusable ones are also handed to the LLM as facts, so it can answer
reworded versions of the same question.
"""
import os
import re

from .util import CONFIG_DIR, load_json

PATH = os.path.join(CONFIG_DIR, "my_answers.json")
COMMON_PATH = os.path.join(CONFIG_DIR, "common_questions.json")


def load():
    from . import context
    mine = context.saved_answers()  # the active user's answers, when the database is in use
    if mine is not None:
        return [a for a in mine if str(a.get("answer", "")).strip() and a.get("question")]
    try:
        return [a for a in load_json(PATH, default={"answers": []}).get("answers", [])
                if str(a.get("answer", "")).strip() and a.get("question")]
    except ValueError:  # a broken file must not stop the run
        return []


def skills():
    """Skills the user added on the dashboard (not on the CV): they count as
    verified for screening, CV tailoring, cover letters and answers."""
    from . import context
    if context.skills() is not None:
        return [str(s).strip() for s in context.skills() if str(s).strip()]
    try:
        return [str(s).strip() for s in load_json(PATH, default={}).get("skills", []) if str(s).strip()]
    except ValueError:
        return []


def norm(label):
    return re.sub(r"[^a-z0-9]+", " ", (label or "").lower()).strip()


def _find(q, saved, job_id):
    n = norm(q["label"])
    for a in saved:  # this job's own answer first ...
        if a.get("job_id") == job_id and (a.get("key") == q["key"] or norm(a["question"]) == n):
            return a["answer"]
    for a in saved:  # ... then one saved for every job
        if not a.get("job_id") and norm(a["question"]) == n:
            return a["answer"]
    # ... then the same question answered for another job, newest first (asked once,
    # reused on later forms; questions about a particular job name it, so don't match).
    for a in sorted(saved, key=lambda a: a.get("saved_at") or "", reverse=True):
        if a.get("job_id") and a.get("job_id") != job_id and norm(a["question"]) == n:
            return a["answer"]
    return None


def lookup(q, saved, job_id, match_option):
    """The saved answer to question q, converted to the form's field type, or None."""
    raw = _find(q, saved, job_id)
    if raw is None:
        return None
    t, opts = q["type"], q.get("options") or []
    if t == "select" and opts:
        return match_option(opts, raw)
    if t == "multiselect" and opts:
        vals = raw if isinstance(raw, list) else re.split(r"\s*;\s*", str(raw))
        picked = [m for m in (match_option(opts, v) for v in vals) if m]
        return picked or None
    if t == "checkbox" and not opts:
        return raw if isinstance(raw, bool) else str(raw).strip().lower() in ("yes", "true", "y", "1")
    return str(raw).strip()


STOP = set("a an and any are as at be by can do does for from have how i if in is it of on or our please the this "
           "to us what when where which who why will with you your".split())


def _words(text):
    return {w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if w not in STOP and len(w) > 2}


def as_facts(saved, questions=None, limit=12):
    """The reusable answers as 'Q -> A' lines for the LLM's facts: the ones whose
    question shares the most words with this form's questions (newest first on
    ties), so the prompt stays inside the free LLM tiers' request limit."""
    rows = sorted((a for a in saved if not a.get("job_id")), key=lambda a: a.get("saved_at") or "", reverse=True)
    if questions:
        want = _words(" ".join(q["label"] for q in questions))
        rows = [a for a in sorted(rows, key=lambda a: -len(_words(a["question"]) & want)) if _words(a["question"]) & want]
    return [f"Asked '{a['question'][:200]}' the candidate answered: {str(a['answer'])[:400]}" for a in rows[:limit]]


def address(saved):
    """{street1, street2, city, state, zip} from the starter questions' Address section."""
    keys = {norm(q["question"]): q["key"][len("address_"):] for q in load_json(COMMON_PATH, default={"questions": []})["questions"]
            if q.get("key", "").startswith("address_")}
    return {keys[norm(a["question"])]: str(a["answer"]).strip() for a in saved or []
            if not a.get("job_id") and norm(a.get("question")) in keys and str(a.get("answer", "")).strip()}


def resolves_all(pending, saved, job_id, match_option):
    """True when every pending question of a job now has a usable saved answer."""
    return bool(pending) and all(lookup(q, saved, job_id, match_option) not in (None, "", []) for q in pending)
