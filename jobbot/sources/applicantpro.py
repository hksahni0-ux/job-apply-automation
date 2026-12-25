"""ApplicantPro (isolved Talent Acquisition) job source: US local government,
school districts, public safety, clinics and small employers.

Jobs: each employer's public JSON (no key), keyed by the site's domain id
(read from its /jobs/ page):
  https://{sub}.applicantpro.com/core/jobs/{domain_id}?getParams={"isInternal":0}
The list has title, location, work type and pay; the description comes from the
job page's schema.org JobPosting (describe(), before screening).

Discovery: *.applicantpro.com subdomains from the Common Crawl index.

Applying (user-approved 2026-10-10): the applicant verifies their email with a
6-digit code -- the site then looks up or creates their (passwordless) account.
The bot requests the code, reads it from the user's connected Gmail and types it
(open_form); users without Gmail connected to their application address are
skipped. The application is a sequence of saved sections (contact and address,
job questions, resume and certifications, employment history, education,
additional questions, voluntary disclosure, source, applicant statement, submit),
walked step by step by apply._apply_steps. No CAPTCHA seen (2026-10-10).
"""
import json
import re
import time

import requests

from ..util import UA, strip_html

ATS = "applicantpro"
TIMEOUT = 30
HEADERS = {"User-Agent": UA}

APPLY = {
    # One question per .form-group, except groups that put two fields side by side
    # (first/last name, city/ZIP): there each column is its own question.
    "container": "form .form-group:not(:has(> [class*=col-xs-])), form .form-group > [class*=col-xs-]",
    "save": r"^\s*(save|save this information)\s*$",  # each section is saved before moving on
    "next": r"^\s*(proceed to next step|save (and|&) (continue|proceed)|continue to next step|next step|save and next)\s*$",
    "submit": r"^\s*submit( my)? application\s*$",
    "success_url": r"thank|confirmation|complete|submitted",
    "errors": ".alert-danger:visible, .has-error .help-block:visible:not(:empty), .error-message:visible:not(:empty)",
    "max_steps": 16,
}
NEEDS_ACCOUNT = "passwordless account created by an emailed 6-digit code (read from the user's Gmail)"
CAPTCHA = "none seen (2026-10-10)"


def _domain_id(sub):
    r = requests.get(f"https://{sub}.applicantpro.com/jobs/", headers=HEADERS, timeout=TIMEOUT, allow_redirects=False)
    if r.status_code != 200:
        r.status_code = 404
        raise requests.HTTPError("not an ApplicantPro site", response=r)
    m = re.search(r"domain_id\s*=\s*'(\d+)'", r.text) or re.search(r'domain_id":"(\d+)"', r.text)
    if not m:
        r.status_code = 404
        raise requests.HTTPError("no ApplicantPro job list", response=r)
    return m.group(1)


def _jobs(sub):
    r = requests.get(f"https://{sub}.applicantpro.com/core/jobs/{_domain_id(sub)}",
                     params={"getParams": json.dumps({"isInternal": 0})}, headers=HEADERS, timeout=TIMEOUT)
    r.raise_for_status()
    return (r.json().get("data") or {}).get("jobs") or []


def fetch(token):
    out = []
    for j in _jobs(token):
        kind = re.sub(r"[^a-z]", "", (j.get("workplaceType") or "").lower())
        workplace = {"remote": "Remote", "hybrid": "Hybrid", "onsite": "Onsite"}.get(kind, "")
        loc = j.get("jobLocation") or ", ".join(x for x in (j.get("city"), j.get("abbreviation"), j.get("iso3")) if x)
        loc = re.sub(r",\s*\d{5}(-\d{4})?$", "", loc).replace(", USA", ", United States")
        out.append({
            "ats": ATS, "token": token, "ats_job_id": str(j["id"]),
            "company": token, "title": j.get("title", ""),
            "location": f"{loc}; Remote" if workplace == "Remote" else loc, "workplace": workplace,
            "url": j.get("jobUrl") or f"https://{token}.applicantpro.com/jobs/{j['id']}",
            "apply_url": j.get("jobUrl") or f"https://{token}.applicantpro.com/jobs/{j['id']}",
            "description": "",  # describe() reads it from the job page before screening
            "posted_at": "",
        })
    return out


def describe(job):
    r = requests.get(job["url"], headers=HEADERS, timeout=TIMEOUT)
    if r.status_code in (404, 410):
        return None
    r.raise_for_status()
    for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', r.text, re.S):
        try:
            d = json.loads(block)
        except ValueError:
            continue
        if isinstance(d, dict) and d.get("@type") == "JobPosting":
            org = (d.get("hiringOrganization") or {}).get("name") or job["company"]
            return {"title": d.get("title") or job["title"], "company": org, "token": job["token"],
                    "location": job["location"], "workplace": job.get("workplace", ""),
                    "description": strip_html(d.get("description") or ""),
                    "posted_at": (d.get("datePosted") or "").replace(" ", "T")}
    return None


def probe(sub):
    try:
        return bool(_jobs(sub))
    except (requests.RequestException, ValueError):
        return False


def discover(known=()):
    from ..commoncrawl import subdomains
    known = set(known)
    return {s: s for s in subdomains("applicantpro.com") if s not in known and not s.startswith("2f")}


# ---------------------------------------------------------------- applying: email code sign-in

def open_form(page, job):
    """Verify the applicant's email with the code the site sends, read from their
    Gmail; ends on the application's first section."""
    from .. import context, gmail
    from ..apply.common import Outcome
    personal = (context.profile() or {}).get("personal") or {}
    email = (personal.get("email") or "").lower()
    inbox = ((context.CURRENT.settings if context.CURRENT else {}) or {}).get("gmail_address", "").lower()
    if not gmail.available() or (inbox and inbox != email):
        raise Outcome("needs_manual", "Gmail access not set up for the application email: ApplicantPro emails a "
                                      "code before you can apply")
    page.goto(job["apply_url"], wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(4000)
    start = page.get_by_text("Continue with email")
    if not start.count():
        body = page.inner_text("body")[:400]
        if re.search(r"no longer|closed|not found|expired", body, re.I):
            raise Outcome("closed", "posting no longer accepting applications")
        raise Outcome("failed", "ApplicantPro apply panel not found")
    start.first.click()
    page.wait_for_timeout(2000)
    page.locator("input[type=email]").first.fill(email)
    page.get_by_role("button", name=re.compile(r"^\s*continue\s*$", re.I)).first.click()
    page.wait_for_timeout(3000)
    since = time.time()
    send = page.get_by_role("button", name=re.compile(r"send (verification )?code", re.I))
    if send.count():
        send.first.click()
    boxes = page.locator("input[inputmode=numeric][maxlength='1']")
    boxes.first.wait_for(timeout=30000)
    code, msg_id = gmail.wait_for_code(since, query="from:applicantemails.com newer_than:1h", timeout_s=180,
                                       poll_s=8, length=6, digits=True)
    if not code:
        raise Outcome("failed", "ApplicantPro verification code didn't arrive in Gmail")
    boxes.first.click()
    page.keyboard.type(code, delay=80)
    page.wait_for_timeout(800)
    verify = page.get_by_role("button", name=re.compile(r"^\s*verify\s*$", re.I))
    if verify.count() and verify.first.is_visible():
        verify.first.click()
    page.wait_for_url(re.compile(r"/apply/"), timeout=30000)
    if msg_id:
        try:
            gmail.trash(msg_id)
        except Exception:  # noqa: BLE001 -- only tidying up
            pass
