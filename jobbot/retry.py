"""What to do with a job after an attempt that didn't submit.

    retry      -- a passing problem (AI outage, timeout, network, code email late):
                  back in the queue after a pause. AI outages retry without limit
                  (they say nothing about the job); the rest up to TRANSIENT_TRIES.
    bot_issue  -- the bot couldn't fill or read this form (a selector, an option it
                  couldn't pick): one more try, since pages vary, then skipped.
    answers    -- required questions only the user can answer: waits for the
                  dashboard's answers, then re-queued (run_daily.requeue_answered).
    stop       -- retrying can't help (spam flag after resubmits, CAPTCHA, required
                  demographic question, posting closed): skipped.
A skipped job's tailored CV and cover letter are kept for 30 days and it shows
on the dashboard as "Apply yourself", tagged with this reason (CAPTCHA, account
needed, ...), so the user can apply by hand.
"""
import re
from datetime import datetime, timedelta, timezone

TRANSIENT_TRIES = 5
BOT_ISSUE_TRIES = 2
RETRY_PAUSE_HOURS = {"llm_down": 0.5, "retry": 2, "bot_issue": 6}

STOP = re.compile(r"flagged (the submission )?as possible spam|spam filter blocked|CAPTCHA|required demographic question|"
                  r"no longer (on the board|accepting)|Gmail access not set up", re.I)
# A timeout waiting for one particular field is the bot's selector, not the network.
BOT_ISSUE = re.compile(r"Locator\.(click|fill|check|select_option|set_input_files)|not found for|Element is not an", re.I)
ANSWERS = re.compile(r"required questions without a safe answer", re.I)
TRANSIENT = re.compile(r"Timeout|timed out|ConnectionError|ConnectTimeout|RemoteDisconnected|HTTPError: 5\d\d|"
                       r"\b50[234]\b|form did not load|no confirmation detected|still uploading|upload.{0,20}in progress|"
                       r"verification code|net::ERR_|Target (page|closed)|"
                       r"browser has been closed", re.I)


def classify(status, detail):
    """'done' | 'retry' | 'llm_down' | 'bot_issue' | 'answers' | 'stop'."""
    detail = detail or ""
    if status in ("applied", "dry_run"):
        return "done"
    if status == "closed":
        return "stop"
    if status == "llm_down":
        return "llm_down"
    if ANSWERS.search(detail):
        return "answers"
    if STOP.search(detail):
        return "stop"
    if BOT_ISSUE.search(detail):
        return "bot_issue"
    if TRANSIENT.search(detail):
        return "retry"
    if status == "needs_manual":
        return "stop"
    return "bot_issue"


def decide(status, detail, tries):
    """(new job status, status_reason, next_try_at or None) after an attempt.
    tries counts earlier attempts of the same kind, this one included."""
    kind = classify(status, detail)
    detail = (detail or "")[:400]
    later = lambda h: (datetime.now(timezone.utc) + timedelta(hours=h)).isoformat(timespec="seconds")
    if kind == "done":
        return status, detail, None
    if kind == "llm_down":
        return "queued", "AI models unavailable; retrying", later(RETRY_PAUSE_HOURS["llm_down"])
    if kind == "answers":
        return "needs_manual", detail, None
    if kind == "stop":
        return ("closed" if status == "closed" else "skipped"), detail, None
    if kind == "retry":
        if tries < TRANSIENT_TRIES:
            return "queued", f"retry {tries}/{TRANSIENT_TRIES} after a passing problem: {detail}", later(RETRY_PAUSE_HOURS["retry"] * tries)
        return "skipped", f"gave up after {tries} tries ({detail})", None
    if tries < BOT_ISSUE_TRIES:
        return "queued", f"retry {tries}/{BOT_ISSUE_TRIES} after a form problem: {detail}", later(RETRY_PAUSE_HOURS["bot_issue"])
    return "skipped", f"the bot couldn't complete this form ({detail}); reported as a bot issue", None
