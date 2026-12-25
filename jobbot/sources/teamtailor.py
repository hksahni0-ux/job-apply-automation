"""Teamtailor job source.

Jobs come from each career site's free public RSS feed (no key):
  https://{slug}.teamtailor.com/jobs.rss?offset=N
RSS is used rather than /jobs.json (a JSON Feed) because only the RSS carries
<remoteStatus> (none/onsite/hybrid/fully) and the structured <tt:locations>. A page
holds at most 60 items; ?offset= pages through the rest (an empty page ends it).

Unknown slug: 404, so fetch() raises requests.HTTPError and fetch_all_boards
switches the board off. Custom domains: a company on its own domain (e.g.
visma.teamtailor.com/jobs 301 -> jobs.visma.com) still serves the feed on the
teamtailor.com host, and item links point at the custom domain; those links are
used as url/apply_url. If a feed request ends anywhere that isn't an RSS document
(a redirect to a marketing page), it is raised as a 404 too.

Applying: guest form at {job url}/applications/new (also opened as an overlay by
"Apply now!"); no account. See APPLY below.
"""
import re
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime

import requests

from ..util import UA, strip_html

ATS = "teamtailor"
TIMEOUT = 20
HEADERS = {"User-Agent": UA, "Accept": "application/rss+xml, application/xml"}
PAGE = 60
MAX_PAGES = 20
TT = "{https://teamtailor.com/locations}"

WORKPLACE = {"fully": "Remote", "remote": "Remote", "temporary": "Remote", "hybrid": "Hybrid", "onsite": "Onsite"}

# Guest form, read and filled by dom_form. Labels end in "*Required" (stripped by
# extract_fields.js); the phone field's country picker is an input[type=search],
# which extract_fields.js skips; dropdown questions are a button menu over hidden
# radios, opened by dom_form._choose. The form carries an invisible proof-of-work
# "bot challenge" (forms--challenge, solved by the page's own JS in ~1 s); no
# visible CAPTCHA. Checked on tibber postings 2026-10-10.
APPLY = {
    "container": ("#job-application-form fieldset, "
                  "#job-application-form [data-controller~='forms--inputs--text'], "
                  "#job-application-form [data-controller='forms--inputs--upload'], "
                  "#job-application-form div:has(> label[for=candidate_phone]), "
                  "#job-application-form div:has(> div > input[type=checkbox][name^='candidate[consent'])"),
    "submit": r"^\s*submit application\s*$",
    "success_url": r"/applications/[^/?#]+/(thank|success|done)|/thank|/applied",
    "errors": "[data-forms--inputs--upload-target=errorMsg]:visible:not(:empty), .error:visible, "
              "[id$=_error]:visible, [role=alert]:visible",
}
NEEDS_ACCOUNT = False
CAPTCHA = ("no visible CAPTCHA; an invisible proof-of-work bot challenge ('Checking your browser', "
           "/bot_challenge.json) is solved by the page's JS")


def _page(slug, offset):
    r = requests.get(f"https://{slug}.teamtailor.com/jobs.rss", params={"offset": offset} if offset else None,
                     headers=HEADERS, timeout=TIMEOUT)
    if r.status_code == 200 and b"<rss" not in r.content[:500]:
        r.status_code = 404  # redirected to something that isn't the feed
    r.raise_for_status()
    return ET.fromstring(r.content).find("channel")


def _iso(rfc822):
    try:
        return parsedate_to_datetime(rfc822).isoformat()
    except (TypeError, ValueError):
        return rfc822 or ""


def fetch(token):
    out, seen = [], set()
    channel = _page(token, 0)
    company = (channel.findtext("title") or "").strip() or token
    for n in range(MAX_PAGES):
        if n:
            channel = _page(token, n * PAGE)
        items = channel.findall("item")
        for it in items:
            link = (it.findtext("link") or "").strip()
            m = re.search(r"/jobs/(\d+)", link)
            jid = m.group(1) if m else (it.findtext("guid") or "").strip()
            if not jid or jid in seen:
                continue
            seen.add(jid)
            locs = []
            for loc in it.findall(f"{TT}locations/{TT}location"):
                city = (loc.findtext(f"{TT}city") or loc.findtext(f"{TT}name") or "").strip()
                country = (loc.findtext(f"{TT}country") or "").strip()
                locs.append(", ".join(x for x in (city, country) if x))
            workplace = WORKPLACE.get((it.findtext("remoteStatus") or "").strip().lower(), "")
            location = "; ".join(dict.fromkeys(x for x in locs if x))
            if workplace == "Remote":
                location = f"{location}; Remote" if location else "Remote"
            dept = (it.findtext(f"{TT}department") or "").strip()
            desc = strip_html(it.findtext("description") or "")
            out.append({
                "ats": ATS, "token": token, "ats_job_id": jid,
                "company": company,
                "title": (it.findtext("title") or "").strip(),
                "location": location,
                "workplace": workplace,
                "url": link, "apply_url": link.rstrip("/") + "/applications/new",
                "description": f"{desc}\n\nDepartment: {dept}" if dept else desc,
                "posted_at": _iso(it.findtext("pubDate")),
            })
        if len(items) < PAGE:
            break
    return out


def probe(slug):
    try:
        return bool(_page(slug, 0).findall("item"))
    except (requests.RequestException, ET.ParseError):
        return False


JOBTECH = "https://jobsearch.api.jobtechdev.se/search"
NOT_SLUGS = {"app", "www", "api", "career", "careers", "jobs"}


def discover(max_pages=20, known=()):
    """Teamtailor slugs from the Common Crawl index (*.teamtailor.com) and from
    Sweden's free public job-ads API (JobTech, no key):
    many ads link straight to {slug}.teamtailor.com. Ads are read newest first,
    paging back in time by publication date (the API stops at offset 2,000), at
    most ``max_pages`` pages of 100 a run (~6 s each, so 20 a day by default); a
    first full pass over all ~40k ads seeds the boards.
    There is no other public directory of Teamtailor customers (keys are per
    tenant and certificate logs only show the wildcard)."""
    import time
    found, before = set(), None
    for _ in range(max_pages):
        params = {"limit": 100, "sort": "pubdate-desc"}
        if before:
            params["published-before"] = before
        try:
            r = requests.get(JOBTECH, params=params, headers={"accept": "application/json", "User-Agent": UA}, timeout=TIMEOUT)
            r.raise_for_status()
            hits = r.json().get("hits", [])
        except (requests.RequestException, ValueError) as e:
            print(f"[teamtailor] JobTech: {e.__class__.__name__}")
            break
        if not hits:
            break
        for h in hits:
            m = re.match(r"https?://([a-z0-9-]+)\.teamtailor\.com", (h.get("application_details") or {}).get("url") or "", re.I)
            if m and m.group(1).lower() not in NOT_SLUGS:
                found.add(m.group(1).lower())
        last = hits[-1].get("publication_date")
        if not last or last == before:
            break
        before = last[:19]
        time.sleep(0.5)
    from ..commoncrawl import subdomains  # *.teamtailor.com career sites the web crawl saw
    try:
        found |= {s for s in subdomains("teamtailor.com") if s not in NOT_SLUGS}
    except Exception as e:  # noqa: BLE001
        print(f"[teamtailor] Common Crawl: {e.__class__.__name__}")
    return {s: s for s in found if s not in set(known)}
