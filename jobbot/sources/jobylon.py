"""Jobylon job source: Nordic employers (care homes, retail, hospitality,
cleaning, municipalities) plus some US and EU companies.

Jobylon has no per-company feed, but one public sitemap lists every open job:
  https://emp.jobylon.com/sitemap-jobs.xml  (~9,000 <url>s: /jobs/{id}-{company-and-title-slug}/)
So Jobylon is a single board (token "all", seeded in config/ats_boards.json):
fetch() turns the sitemap into stub jobs whose title is the URL's words (enough
for the free title filter), and describe() reads a job's page (schema.org
JobPosting JSON-LD) for the real title, company, location and description,
only for jobs that pass the filter (screen.describe_pending).

Applying: guest one-page form at emp.jobylon.com/applications/jobs/{id}/create/,
no account: name, email, phone (intl-tel-input), message, CV upload, the
employer's questions (radios, selects, child questions, EEO) and a privacy
checkbox. No CAPTCHA seen (2026-10-10).
"""
import json
import re

import requests

from ..util import UA, strip_html

ATS = "jobylon"
TIMEOUT = 30
HEADERS = {"User-Agent": UA}
SITEMAP = "https://emp.jobylon.com/sitemap-jobs.xml"
_JOB = re.compile(r"<loc>(https://emp\.jobylon\.com/jobs/(\d+)-([a-z0-9-]+)/)</loc>\s*(?:<lastmod>([^<]+)</lastmod>)?", re.I)

APPLY = {
    "container": "form .control-group",
    "submit": r"^\s*(send application|submit application|apply|send|submit|skicka ansökan|skicka|send ansøgning|send søknad|lähetä hakemus)\s*$",
    "success_url": r"/applications/[^/]+/(thank|success|done|complete)|/thank|/success",
    "errors": ".error:visible:not(:empty), .help-inline:visible:not(:empty), .alert-danger:visible, [role=alert]:visible:not(:empty)",
}
NEEDS_ACCOUNT = False
CAPTCHA = "none seen on the apply form (2026-10-10)"


def fetch(token):
    """Stub jobs from the sitemap (description empty: describe() fills them in)."""
    r = requests.get(SITEMAP, headers=HEADERS, timeout=60)
    r.raise_for_status()
    out = []
    for url, job_id, slug, lastmod in _JOB.findall(r.text):
        out.append({
            "ats": ATS, "token": token, "ats_job_id": job_id, "company": "",
            "title": re.sub(r"-\d+$", "", slug).replace("-", " "),
            "location": "", "workplace": "",
            "url": url, "apply_url": f"https://emp.jobylon.com/applications/jobs/{job_id}/create/",
            "description": "", "posted_at": lastmod or "",
        })
    return out


def _posting(html):
    for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S):
        try:
            data = json.loads(block)
        except ValueError:
            continue
        for d in data if isinstance(data, list) else [data]:
            if isinstance(d, dict) and d.get("@type") == "JobPosting":
                return d
    return None


def describe(job):
    """The job's real fields from its page; None when it's gone."""
    r = requests.get(job["url"], headers=HEADERS, timeout=TIMEOUT)
    if r.status_code in (404, 410):
        return None
    r.raise_for_status()
    d = _posting(r.text)
    if not d:
        return None
    org = d.get("hiringOrganization") or {}
    places = d.get("jobLocation") or []
    places = places if isinstance(places, list) else [places]
    locs = []
    for p in places:
        a = (p or {}).get("address") or {}
        if a.get("addressCountry"):
            locs.append(", ".join(x for x in (a.get("addressLocality"), a["addressCountry"]) if x))
        elif a.get("streetAddress"):  # usually the full address: keep its town and country
            locs.append(", ".join(x.strip() for x in a["streetAddress"].split(",")[-2:]))
        elif a.get("addressLocality"):
            locs.append(a["addressLocality"])
    remote = str(d.get("jobLocationType") or "").upper() == "TELECOMMUTE"
    company = org.get("name") or ""
    return {
        "title": d.get("title") or job["title"], "company": company,
        "token": re.sub(r"[^a-z0-9]+", "-", company.lower()).strip("-") or job["token"],
        "location": "; ".join(dict.fromkeys(x for x in locs if x)) + ("; Remote" if remote else ""),
        "workplace": "Remote" if remote else "",
        "description": strip_html(d.get("description") or ""),
        "posted_at": d.get("datePosted") or job.get("posted_at", ""),
    }


def probe(slug):
    return slug == "all"
