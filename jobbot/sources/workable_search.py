"""Workable discovery through the cross-company "Jobs by Workable" search API.

https://jobs.workable.com/api/v1/jobs?query=..[&workplace=remote | &location=<country>]
returns 20 jobs per page (paged with ``pageToken=<nextPageToken>``). Neither a
search result, the job detail API (/api/v1/jobs/<id>), the company API
(/api/v1/companies/<id>), the /view/<id> page nor its .md twin exposes the
apply.workable.com account slug: applications on jobs.workable.com go to
/api/v1/jobs/<id>/apply. Each result does carry ``company.title`` and
``company.website``, so the slug is guessed from those (website label, then
name variants) and accepted only when
https://apply.workable.com/api/v1/widget/accounts/<slug> answers with open jobs
under a matching company name, or lists a job title seen in the search.

This module is discovery only: it defines no ATS/APPLY/fetch, so the source
loader in boards.py never treats it as an applicant tracking system. Verified
slugs are fetched by boards.fetch_workable like any other Workable board.

robots.txt: jobs.workable.com disallows /search (the HTML page) but not /api/;
apply.workable.com disallows nothing.
"""
import concurrent.futures as cf
import re
import threading
import time
from urllib.parse import urlparse

import requests

from ..util import UA

SEARCH_URL = "https://jobs.workable.com/api/v1/jobs"
WIDGET_URL = "https://apply.workable.com/api/v1/widget/accounts/{}"
TIMEOUT = 15

QUERIES = [
    "software engineer", "ai engineer", "machine learning engineer", "automation engineer",
    "solutions engineer", "implementation engineer", "technical project manager",
    "process engineer", "manufacturing engineer", "quality engineer", "data analyst",
    "full stack", "python",
]
# Remote anywhere and worldwide; users' countries are added per call (discover(locations=...)).
FILTERS = [{"workplace": "remote"}, {}]

_SUFFIX = re.compile(
    r"\b(inc|llc|ltd|limited|gmbh|corp|corporation|co|plc|pvt|private|sa|bv|ag|srl|"
    r"technologies|technology|group|holdings|hq)\b\.?")


# Seconds between requests to one host. Measured 2026-10: 1 request / 2 s to
# apply.workable.com ran 45 requests with no 429, while 2 unpaced workers drew
# 429s after ~100 probes and a block that lasted 2-5 minutes (Retry-After: 0).
MIN_INTERVAL = {"apply.workable.com": 2.5, "jobs.workable.com": 1.0}
BACKOFF = (30, 90, 180)  # waits after a 429; the next 429 after these stops the call


class _Client:
    """At most 2 requests in flight, per-host pacing, a hard request cap, back-off on 429."""

    def __init__(self, max_requests):
        self.left = max_requests
        self.used = 0
        self.throttled = 0
        self.blocked = False
        self._lock = threading.Lock()
        self._slots = threading.Semaphore(2)
        self._next_at = {}
        self._session = requests.Session()
        self._session.headers.update({"User-Agent": UA, "Accept": "application/json"})

    def _pace(self, host):
        with self._lock:
            now = time.monotonic()
            at = max(now, self._next_at.get(host, 0))
            self._next_at[host] = at + MIN_INTERVAL.get(host, 1.0)
        time.sleep(at - now)

    def get(self, url, **kw):
        """Response, or None once the budget is spent or Workable keeps refusing."""
        host = urlparse(url).hostname
        with self._slots:
            for attempt, wait in enumerate((0, *BACKOFF)):
                if wait:
                    print(f"[workable-search] 429 from {host}; waiting {wait}s")
                    time.sleep(wait)
                with self._lock:
                    if self.blocked or self.left <= 0:
                        return None
                    self.left -= 1
                    self.used += 1
                self._pace(host)
                try:
                    r = self._session.get(url, timeout=TIMEOUT, **kw)
                except requests.RequestException:
                    return None
                if r.status_code != 429:
                    return r
                with self._lock:
                    self.throttled += 1
                    if attempt < len(BACKOFF):  # hold the other worker back too
                        self._next_at[host] = time.monotonic() + BACKOFF[attempt]
            with self._lock:
                self.blocked = True
            return None



DISCOVERS = "workable"  # boards.discover_boards adds what discover() returns as Workable boards

def _norm(name):
    return re.sub(r"[^a-z0-9]", "", _SUFFIX.sub("", (name or "").lower()))


def _same_company(a, b):
    a, b = _norm(a), _norm(b)
    if not a or not b:
        return False
    return a == b or (min(len(a), len(b)) >= 4 and (a.startswith(b) or b.startswith(a)))


def _candidates(name, website, limit=4):
    """Likely account slugs, best first: website label, then name variants."""
    host = urlparse(website if "//" in (website or "") else f"//{website or ''}").hostname or ""
    host = re.sub(r"^(www\d?|careers|jobs|about)\.", "", host.lower())
    low = (name or "").lower()
    base = _SUFFIX.sub("", low)
    out = [host.split(".")[0] if host else "",
           re.sub(r"[^a-z0-9]", "", low), re.sub(r"[^a-z0-9]", "", base),
           re.sub(r"[^a-z0-9]+", "-", low).strip("-"), re.sub(r"[^a-z0-9]+", "-", base).strip("-"),
           host.replace(".", "")]
    return [c for c in dict.fromkeys(out) if len(c) >= 2][:limit]


def _check(client, slug, name=None, titles=()):
    r = client.get(WIDGET_URL.format(slug))
    if r is None or r.status_code != 200:
        return False
    try:
        d = r.json()
    except ValueError:
        return False
    jobs = d.get("jobs") if isinstance(d, dict) else None
    if not jobs:
        return False
    if name is None:
        return True
    if _same_company(d.get("name"), name):
        return True
    seen = {t.strip().lower() for t in titles}
    return any((j.get("title") or "").strip().lower() in seen for j in jobs)


def verify(slug):
    """True when apply.workable.com/<slug> is a live Workable board with open jobs."""
    return _check(_Client(4), slug)


def _next_page(client, cursor, companies):
    """Read one more page of a search; cursor = {"params", "token", "pages", "done"}."""
    params = dict(cursor["params"])
    if cursor["token"]:
        params["pageToken"] = cursor["token"]
    r = client.get(SEARCH_URL, params=params)
    try:
        d = r.json() if r is not None and r.status_code == 200 else None
    except ValueError:
        d = None
    if not d:
        cursor["done"] = True
        return
    cursor["pages"] += 1
    for j in d.get("jobs") or []:
        c = j.get("company") or {}
        if not c.get("title") or j.get("linkoutUrl"):
            continue  # linkout jobs are applied for on another site
        e = companies.setdefault(c.get("id") or c["title"],
                                 {"name": c["title"], "website": c.get("website") or "", "titles": set()})
        e["titles"].add(j.get("title") or "")
    cursor["token"] = d.get("nextPageToken")
    if not cursor["token"] or not d.get("jobs"):
        cursor["done"] = True


def discover(queries=None, max_pages_per_query=10, max_requests=300, search_share=0.4,
             known=(), locations=()):
    """{account_slug: company_name} of Workable boards hiring for the users' roles.

    Searches each query remote, worldwide and in each of ``locations`` (the
    users' countries), then resolves each new company's slug, spending at most
    ``max_requests`` HTTP requests in total (``search_share`` of them on search
    pages). The searches are shuffled by date, so a small daily budget covers
    every query and country over a few days. ``known`` slugs/names are skipped.
    """
    import datetime
    import random
    client = _Client(max_requests)
    search_cap = int(max_requests * search_share)
    companies = {}
    filters = FILTERS + [{"location": loc} for loc in sorted(set(locations))]
    cursors = [{"params": {"query": q, **f}, "token": None, "pages": 0, "done": False}
               for q in (queries or QUERIES) for f in filters]
    random.Random(datetime.date.today().toordinal()).shuffle(cursors)
    # Round robin: page 1 of every search, then page 2 of those with more, ...
    for _ in range(max_pages_per_query):
        open_ = [c for c in cursors if not c["done"]]
        if not open_:
            break
        for cur in open_:
            if client.used >= search_cap or client.blocked:
                break
            _next_page(client, cur, companies)  # paced by MIN_INTERVAL
    pages = sum(c["pages"] for c in cursors)
    search_requests = client.used
    print(f"[workable-search] {pages} pages, {len(companies)} companies, {search_requests} requests")

    known_norm = {_norm(k) for k in known}
    todo = [c for c in sorted(companies.values(), key=lambda c: -len(c["titles"]))
            if _norm(c["name"]) not in known_norm]
    found, lock = {}, threading.Lock()

    def resolve(c):
        for slug in _candidates(c["name"], c["website"]):
            if client.blocked or client.left <= 0:
                return
            with lock:
                if slug in found or slug in known:
                    return
            if _check(client, slug, c["name"], c["titles"]):
                with lock:
                    found[slug] = c["name"]
                return

    with cf.ThreadPoolExecutor(2) as ex:
        list(ex.map(resolve, todo))
    print(f"[workable-search] verified {len(found)}/{len(todo)} companies; "
          f"{client.used} requests ({client.used - search_requests} probes), "
          f"{client.throttled} throttled{', stopped on 429s' if client.blocked else ''}")
    return found
