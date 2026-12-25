"""SmartRecruiters job source.

Jobs come from the free public Posting API (no key):
  https://api.smartrecruiters.com/v1/companies/{id}/postings          (list, paginated)
  https://api.smartrecruiters.com/v1/companies/{id}/postings/{pid}    (detail: description, applyUrl)
Company ids are discovered from the public job search used by jobs.smartrecruiters.com.

The posting API answers an unknown company with 200 and an empty list, not a 404.
When a company has no postings, fetch() asks careers.smartrecruiters.com/{id}:
a real company page answers 200, an unknown id redirects to the site root, and
that is raised as a 404 HTTPError so fetch_all_boards switches the board off.

Applying: the form lives in an Angular app at jobs.smartrecruiters.com/oneclick-ui/...
whose config API (/oneclick-ui/api/company/{cid}/publication/{uuid}/config) is guarded
by DataDome. From a residential IP, headless Chromium, headless Chrome and headed
Chrome were all shown a DataDome "Verification Required" slider (geo.captcha-delivery.com)
and the config call returned 403, so the form never rendered. APPLY below is taken
from the app's JS bundle (component names, i18n button labels, routes), not checked
against a rendered form.
"""
import concurrent.futures as cf
import re
import time

import requests

from ..util import UA, strip_html

ATS = "smartrecruiters"
TIMEOUT = 20
MAX_POSTINGS = 100  # per company and fetch: one list page + at most this many detail calls
DETAIL_WORKERS = 4
API = "https://api.smartrecruiters.com/v1/companies/{cid}/postings"
SEARCH = "https://jobs.smartrecruiters.com/sr-jobs/search"
HEADERS = {"User-Agent": UA, "Accept": "application/json"}

DISCOVER_KEYWORDS = ("software engineer", "developer", "machine learning", "AI engineer", "automation",
                     "python", "data engineer", "devops", "project manager", "remote", "full stack",
                     "backend", "frontend", "cloud", "data scientist", "QA engineer", "solutions engineer",
                     "product manager", "program manager", "LLM", "javascript", "java", "salesforce",
                     "integration", "technical project", "scrum", "platform engineer", "SRE", "security engineer",
                     "analytics")

# UNVERIFIED (see module docstring): the form uses <spl-form-field> wrappers around Spotlight
# design-system inputs (spl-input, spl-autocomplete, spl-checkbox, spl-upload) on a first page
# (resume / personal info / experience / education), then a "Next" button to a screening-questions
# page, then "Submit". Success route is .../success; the app may ask for an emailed
# "authentication code" before submitting.
# Off: the form sits behind DataDome's slider CAPTCHA (see CAPTCHA), which the bot
# doesn't try to get past, and it's a two-page form dom_form can't do yet. These
# untested settings stay for when that changes; APPLY = None keeps its jobs unfetched.
APPLY_UNTESTED = {
    "container": "oc-oneclick-form spl-form-field, oc-screening-questions-form spl-form-field",
    "submit": r"^\s*submit\s*$",
    "success_url": r"/success\b",
    "errors": "oc-validation-summary:visible, spl-form-field [class*=error]:visible, [role=alert]:visible",
}
APPLY = None
NEEDS_ACCOUNT = False  # guest apply; "apply with SmartrProfile/LinkedIn/Indeed" are optional prefills
CAPTCHA = ("DataDome bot protection on the oneclick-ui form: a slider CAPTCHA ('Verification Required', "
           "geo.captcha-delivery.com) appears on page load and the form config API returns 403, in "
           "headless and headed Chrome alike. The posting pages and the public API are not guarded. "
           "Submission may also need an emailed authentication code (OTP).")


def _session():
    s = requests.Session()
    s.headers.update(HEADERS)
    return s


def _not_found(url):
    r = requests.Response()
    r.status_code, r.url, r.reason = 404, url, "Not Found"
    return requests.HTTPError(f"404 Client Error: unknown SmartRecruiters company for url: {url}", response=r)


def _company_exists(s, cid):
    r = s.get(f"https://careers.smartrecruiters.com/{cid}", timeout=TIMEOUT, allow_redirects=False,
              headers={"Accept": "text/html"})
    if r.status_code == 404:
        return False
    if r.is_redirect:  # unknown ids redirect to jobs.smartrecruiters.com/
        return f"/{cid.lower()}" in (r.headers.get("Location") or "").lower()
    return True


def _workplace(loc):
    if loc.get("remote"):
        return "Remote"
    if loc.get("hybrid"):
        return "Hybrid"
    return "Onsite" if loc else ""


def _description(d):
    secs = ((d.get("jobAd") or {}).get("sections") or {})
    parts = []
    for key in ("companyDescription", "jobDescription", "qualifications", "additionalInformation"):
        sec = secs.get(key) or {}
        text = strip_html(sec.get("text", ""))
        if text:
            parts.append(f"{sec.get('title', '')}\n{text}".strip())
    return "\n\n".join(parts)


def fetch(token):
    s = _session()
    url = API.format(cid=token)
    postings, offset = [], 0
    while len(postings) < MAX_POSTINGS:
        r = s.get(url, params={"limit": 100, "offset": offset}, timeout=TIMEOUT)
        r.raise_for_status()
        d = r.json()
        page = d.get("content") or []
        postings.extend(page)
        offset += len(page)
        if not page or offset >= d.get("totalFound", 0):
            break
    postings = postings[:MAX_POSTINGS]
    if not postings:
        if not _company_exists(s, token):
            raise _not_found(url)
        return []

    def detail(p):
        try:
            dr = s.get(f"{url}/{p['id']}", timeout=TIMEOUT)
            dr.raise_for_status()
            return p, dr.json()
        except (requests.RequestException, ValueError):
            return p, None  # a posting closed between list and detail: skip it, keep the rest

    out = []
    with cf.ThreadPoolExecutor(DETAIL_WORKERS) as ex:
        for p, det in ex.map(detail, postings):
            if det is None:
                continue
            loc = det.get("location") or p.get("location") or {}
            workplace = _workplace(loc)
            place = loc.get("fullLocation") or ", ".join(
                x for x in (loc.get("city"), loc.get("region"), (loc.get("country") or "").upper()) if x)
            place = re.sub(r"(,\s*)+", ", ", place).strip(" ,")
            company = (det.get("company") or p.get("company") or {}).get("name") or token
            posting_url = det.get("postingUrl") or f"https://jobs.smartrecruiters.com/{token}/{p['id']}"
            out.append({
                "ats": ATS, "token": token, "ats_job_id": str(p["id"]),
                "company": company,
                "title": det.get("name") or p.get("name", ""),
                "location": place + ("; Remote" if workplace == "Remote" else ""),
                "workplace": workplace,
                "url": posting_url,
                "apply_url": det.get("applyUrl") or posting_url + "?oga=true",
                "description": _description(det),
                "posted_at": det.get("releasedDate") or p.get("releasedDate", ""),
            })
    return out


def probe(slug):
    try:
        r = requests.get(API.format(cid=slug), params={"limit": 1}, headers=HEADERS, timeout=TIMEOUT)
        return r.ok and r.json().get("totalFound", 0) > 0
    except (requests.RequestException, ValueError):
        return False


def discover(max_pages=20):
    """Company ids from the public job search. The search returns only its newest
    ~100 matches per query (offset/page parameters are ignored, and the site's own
    UI never pages), so breadth comes from many queries: each DISCOVER_KEYWORDS
    entry once with locationType=remote and once without, max_pages requests in all."""
    s = _session()
    queries = [(kw, lt) for kw in DISCOVER_KEYWORDS for lt in ("remote", None)]
    found = set()
    for n, (kw, lt) in enumerate(queries[:max_pages]):
        if n:
            time.sleep(0.5)
        params = {"keyword": kw, "limit": 100}
        if lt:
            params["locationType"] = lt
        try:
            r = s.get(SEARCH, params=params, timeout=TIMEOUT)
            r.raise_for_status()
            content = r.json().get("content") or []
        except (requests.RequestException, ValueError):
            continue
        found.update(c["company"]["identifier"] for c in content if (c.get("company") or {}).get("identifier"))
    return found
