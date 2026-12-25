"""Hireology job source: US car dealerships, home health and care agencies,
clinics, franchises and other small employers.

Jobs come from each company's free public JSON (no key):
  https://api.hireology.com/v2/public/careers/{slug}?page=N&sort=jobs.created_at&sort_dir=desc
  -> {"data": [job, ...], "count", "page", "page_size": 10}
An unknown slug answers 404 (HTML), so fetch() raises requests.HTTPError and
fetch_all_boards switches the board off.

Discovery: careers.hireology.com/sitemap.xml (robots.txt allows everything)
lists every career site, careers.hireology.com/{slug}, ~13,000 of them.

Applying: guest form on the job's own page, careers.hireology.com/{slug}/{id}/
description, no account: first/last name, email, phone, an SMS opt-in, an
optional address, "were you referred?" and a resume upload, plus employer
questions on jobs that aren't application_basic. No CAPTCHA seen (2026-10-10).
"""
import re

import requests

from ..util import UA, strip_html

ATS = "hireology"
TIMEOUT = 20
HEADERS = {"User-Agent": UA, "Accept": "application/json"}
API = "https://api.hireology.com/v2/public/careers/{}"
MAX_PAGES = 30

_F = ".careers-apply-form__row"
APPLY = {
    "container": (".careers-text-input__outer-container, .careers-checkbox__container, "
                  ".careers-dropdown__outer-container, .careers-textarea__outer-container, "
                  f"{_F} > .careers-apply-form__full-width-input:has(.careers-radiobutton__option-label), "
                  ".careers-apply-form__full-width-input:has(input[type=file]), "
                  ".careers-question, [class*=careers-question__container]"),
    "submit": r"^\s*submit your application\s*$",
    "success_url": r"/thank|/success|/applied|/confirmation",
    "errors": "[class*=error]:visible:not(:empty), [role=alert]:visible:not(:empty)",
}
NEEDS_ACCOUNT = False
CAPTCHA = "none seen on the apply form (2026-10-10)"


def _jobs(slug):
    out, page = [], 1
    while page <= MAX_PAGES:
        r = requests.get(API.format(slug), params={"page": page, "sort": "jobs.created_at", "sort_dir": "desc"},
                         headers=HEADERS, timeout=TIMEOUT)
        if r.ok and "json" not in r.headers.get("content-type", ""):
            r.status_code = 404
        r.raise_for_status()
        d = r.json()
        out += d.get("data") or []
        if len(out) >= (d.get("count") or 0) or not d.get("data"):
            break
        page += 1
    return out


def _location(j):
    locs = j.get("locations") or []
    if isinstance(locs, dict):
        locs = [locs]
    names = [", ".join(x for x in (l.get("city"), l.get("state")) if x) for l in locs if isinstance(l, dict)]
    names = [n for n in names if n]
    return "; ".join(dict.fromkeys(names))


def fetch(token):
    out = []
    for j in _jobs(token):
        if (j.get("status") or "Open") != "Open" or j.get("blind_posted"):
            continue
        org = (j.get("organization") or {}).get("name") if isinstance(j.get("organization"), dict) else None
        remote = str(j.get("remote")).lower() == "true"
        url = j.get("career_site_url") or f"https://careers.hireology.com/{token}/{j['id']}/description"
        loc = _location(j)
        comp = j.get("compensation") if isinstance(j.get("compensation"), dict) else {}
        pay = ""
        if comp.get("comp_range_min") and comp.get("comp_range_max"):
            pay = f"\nPay: {comp['comp_range_min']}-{comp['comp_range_max']} {comp.get('comp_period') or ''}".rstrip()
        out.append({
            "ats": ATS, "token": token, "ats_job_id": str(j["id"]),
            "company": org or token,
            "title": j.get("name", ""),
            # US employers: name the country, so screening can tell who can be hired.
            "location": "Remote - United States" if remote else (f"{loc}, United States" if loc else "United States"),
            "workplace": "Remote" if remote else "Onsite",
            "url": url, "apply_url": url,
            "description": strip_html(j.get("job_description") or "") + (f"\nEmployment: {j['employment_status']}" if j.get("employment_status") else "") + pay,
            "posted_at": j.get("created_at") or "",
        })
    return out


def probe(slug):
    try:
        return bool(_jobs(slug))
    except (requests.RequestException, ValueError):
        return False


SITEMAP = "https://careers.hireology.com/sitemap.xml"
_NOT_SLUGS = {"sitemaps", "privacy", "terms", "any"}


def discover(known=()):
    """{slug: slug} for every career site in Hireology's public sitemaps."""
    found = set()
    try:
        index = requests.get(SITEMAP, headers={"User-Agent": UA}, timeout=60).text
        for sm in re.findall(r"<loc>([^<]+)</loc>", index):
            body = requests.get(sm.strip(), headers={"User-Agent": UA}, timeout=120).text
            for slug in re.findall(r"<loc>https://careers\.hireology\.com/([a-z0-9_-]+)(?:/|</loc>)", body, re.I):
                if slug.lower() not in _NOT_SLUGS:
                    found.add(slug.lower())
    except requests.RequestException as e:
        print(f"[hireology] sitemap: {e.__class__.__name__}")
    known = set(known)
    return {s: s for s in found if s not in known}
