"""Job sources.

Applications can only be automated on hiring systems with a stable public form,
so every job the bot applies to comes from a Greenhouse, Lever, Ashby or Workable board,
read through that system's free public JSON API (no key, no scraping).

Remote job boards (Himalayas, Remotive, RemoteOK, Jobicy, We Work Remotely) and
Hacker News "Who is hiring?" threads are used only for *discovery*: the companies they list as hiring remotely get probed
for a Greenhouse/Lever/Ashby board, and any hit joins the boards table so its
jobs are fetched directly on every later run. Their own listing pages sit behind
Cloudflare bot checks, which we don't try to get around.
"""
import concurrent.futures as cf
import html
import re
import threading
import time

import feedparser
import requests

from . import db
from .util import BOARDS_PATH, UA, load_json, now_iso, strip_html

TIMEOUT = 20
HEADERS = {"User-Agent": UA}


# ---------------------------------------------------------------- ATS boards

def fetch_greenhouse(token):
    r = requests.get(f"https://boards-api.greenhouse.io/v1/boards/{token}/jobs", params={"content": "true"},
                     timeout=TIMEOUT)
    r.raise_for_status()
    out = []
    for j in r.json().get("jobs", []):
        offices = ", ".join(o.get("name", "") for o in j.get("offices", []) if o.get("name"))
        loc = (j.get("location") or {}).get("name", "")
        out.append({
            "ats": "greenhouse", "token": token, "ats_job_id": str(j["id"]),
            "company": j.get("company_name") or token,
            "title": j.get("title", ""),
            "location": "; ".join(x for x in [loc, offices] if x),
            "workplace": "",
            "url": j.get("absolute_url", ""), "apply_url": j.get("absolute_url", ""),
            "description": strip_html(j.get("content", "")),
            "posted_at": j.get("first_published") or j.get("updated_at", ""),
        })
    return out


def fetch_lever(token):
    r = requests.get(f"https://api.lever.co/v0/postings/{token}", params={"mode": "json"}, timeout=TIMEOUT)
    r.raise_for_status()
    out = []
    for j in r.json():
        cats = j.get("categories") or {}
        locs = [cats.get("location") or ""] + list(cats.get("allLocations") or [])
        desc = "\n".join([j.get("descriptionPlain", "")]
                         + [f"{l.get('text', '')}\n{strip_html(l.get('content', ''))}" for l in j.get("lists", [])]
                         + [j.get("additionalPlain", "")])
        out.append({
            "ats": "lever", "token": token, "ats_job_id": j["id"],
            "company": token,
            "title": j.get("text", ""),
            "location": "; ".join(dict.fromkeys(x for x in locs if x)) + (f" ({j['country']})" if j.get("country") else ""),
            "workplace": j.get("workplaceType", "") or "",
            "url": j.get("hostedUrl", ""), "apply_url": j.get("applyUrl") or (j.get("hostedUrl", "").rstrip("/") + "/apply"),
            "description": desc.strip(),
            "posted_at": str(j.get("createdAt", "")),
        })
    return out


def fetch_ashby(token):
    r = requests.get(f"https://api.ashbyhq.com/posting-api/job-board/{token}", timeout=TIMEOUT)
    r.raise_for_status()
    out = []
    for j in r.json().get("jobs", []):
        if j.get("isListed") is False:
            continue  # unlisted postings 404 on the public application page
        locs = [j.get("location", "")] + [x.get("location", "") for x in j.get("secondaryLocations", [])]
        country = (((j.get("address") or {}).get("postalAddress") or {}).get("addressCountry")) or ""
        workplace = j.get("workplaceType") or ("Remote" if j.get("isRemote") else "")
        out.append({
            "ats": "ashby", "token": token, "ats_job_id": j["id"],
            "company": token,
            "title": j.get("title", ""),
            "location": "; ".join(dict.fromkeys(x for x in locs if x)) + (f" ({country})" if country else ""),
            "workplace": workplace,
            "url": j.get("jobUrl", ""), "apply_url": j.get("applyUrl") or (j.get("jobUrl", "") + "/application"),
            "description": j.get("descriptionPlain", "") or strip_html(j.get("descriptionHtml", "")),
            "posted_at": j.get("publishedAt", ""),
        })
    return out


_WORKABLE_SLOTS = threading.Semaphore(2)  # Workable answers bursts with 429s


def _workable_get(url, **kw):
    with _WORKABLE_SLOTS:
        for wait in (0, 5, 20):
            time.sleep(wait)
            r = requests.get(url, timeout=TIMEOUT, **kw)
            if r.status_code != 429:
                return r
        return r


def fetch_workable(token):
    r = _workable_get(f"https://apply.workable.com/api/v1/widget/accounts/{token}", params={"details": "true"})
    r.raise_for_status()
    d = r.json()
    out = []
    for j in d.get("jobs", []):
        locs = [", ".join(x for x in (l.get("city"), l.get("region"), l.get("country")) if x) for l in j.get("locations") or []]
        locs = locs or [", ".join(x for x in (j.get("city"), j.get("state"), j.get("country")) if x)]
        remote = str(j.get("telecommuting")).lower() == "true"
        out.append({
            "ats": "workable", "token": token, "ats_job_id": j["shortcode"],
            "company": d.get("name") or token,
            "title": j.get("title", ""),
            "location": "; ".join(dict.fromkeys(x for x in locs if x)) + ("; Remote" if remote else ""),
            "workplace": "Remote" if remote else "",
            "url": j.get("url", ""), "apply_url": j.get("application_url") or (j.get("url", "").rstrip("/") + "/apply"),
            "description": strip_html(j.get("description", "")),
            "posted_at": j.get("published_on") or j.get("created_at", ""),
        })
    return out


FETCHERS = {"greenhouse": fetch_greenhouse, "lever": fetch_lever, "ashby": fetch_ashby, "workable": fetch_workable}


def _extra_sources():
    """The modules in jobbot/sources/ (one per extra applicant tracking system)."""
    import importlib
    import pkgutil
    from . import sources
    found = {}
    for m in pkgutil.iter_modules(sources.__path__):
        try:
            found[m.name] = importlib.import_module(f"{sources.__name__}.{m.name}")
        except Exception as e:  # noqa: BLE001 -- one broken source must not stop the bot
            print(f"[sources] {m.name} not loaded: {e.__class__.__name__}: {e}")
    return found


SOURCES = _extra_sources()
# Only sources whose application form the bot can fill are fetched: a job it
# can't apply to would only use up screening.
APPLYABLE = {m.ATS: m for m in SOURCES.values()
             if getattr(m, "ATS", None) and getattr(m, "APPLY", None) and hasattr(m, "fetch")}
for _ats, _mod in APPLYABLE.items():
    FETCHERS[_ats] = _mod.fetch


def sync_seed_boards(conn):
    for b in load_json(BOARDS_PATH, default={"boards": []})["boards"]:
        db.upsert_board(conn, b["ats"], b["token"], b.get("company"), source="seed")
    conn.commit()


# Parallel requests per ATS (Ashby throttles hardest; Workable has its own semaphore);
# extra sources get 4 unless their module sets WORKERS.
ATS_WORKERS = {"greenhouse": 16, "lever": 12, "ashby": 4, "workable": 2}


def fetch_all_boards(conn, max_boards=None, budget_s=None):
    """Fetch the active boards that were fetched longest ago (never-fetched
    first), at most max_boards of them and stopping new requests after budget_s
    seconds, so thousands of boards rotate through the runs without making any
    run long. A board that no longer exists (404) is switched off.
    Returns (jobs, n_boards_fetched, errors)."""
    boards = [dict(r) for r in conn.execute(
        "SELECT ats, token FROM boards WHERE active ORDER BY last_fetched IS NOT NULL, last_fetched"
        + (f" LIMIT {int(max_boards)}" if max_boards else ""))]
    deadline = time.time() + budget_s if budget_s else None
    workers = dict(ATS_WORKERS, **{a: getattr(m, "WORKERS", 4) for a, m in APPLYABLE.items()})
    locks = {a: threading.Semaphore(n) for a, n in workers.items()}

    def one(b):
        if deadline and time.time() > deadline:
            return b, None, None  # out of time: stays first in line for the next run
        try:
            if b["ats"] not in locks:  # a source that's no longer applyable
                return b, None, None
            with locks[b["ats"]]:
                if deadline and time.time() > deadline:  # waited for a slot past the budget
                    return b, None, None
                jobs = FETCHERS[b["ats"]](b["token"])
            for job in jobs:
                job["id"] = f"{job['ats']}:{job['token']}:{job['ats_job_id']}"
            return b, jobs, None
        except requests.HTTPError as e:
            gone = e.response is not None and e.response.status_code == 404
            return b, ("gone" if gone else None), f"{b['ats']}/{b['token']}: HTTP {getattr(e.response, 'status_code', '?')}"
        except Exception as e:  # noqa: BLE001
            return b, None, f"{b['ats']}/{b['token']}: {e.__class__.__name__}: {str(e)[:100]}"

    all_jobs, errors, fetched = [], [], 0
    with cf.ThreadPoolExecutor(sum(workers.values())) as ex:
        for b, jobs, err in ex.map(one, boards):
            if jobs == "gone":
                conn.execute("UPDATE boards SET active=FALSE, last_fetched=? WHERE ats=? AND token=?", (now_iso(), b["ats"], b["token"]))
                continue
            if err:
                errors.append(err)
            if jobs is None:
                continue
            fetched += 1
            conn.execute("UPDATE boards SET last_fetched=?, last_job_count=? WHERE ats=? AND token=?",
                         (now_iso(), len(jobs), b["ats"], b["token"]))
            all_jobs.extend(jobs)
    conn.commit()
    return all_jobs, fetched, errors


BULK_LISTS = {  # MIT-licensed, updated daily: github.com/Feashliaa/job-board-aggregator
    ats: f"https://raw.githubusercontent.com/Feashliaa/job-board-aggregator/main/data/{ats}_companies.json"
    for ats in ("greenhouse", "lever", "ashby")}


def import_bulk_boards(conn):
    """Add every Greenhouse/Lever/Ashby board slug from the public bulk lists.
    New boards are fetched first by the rotation; dead ones switch off on 404."""
    have = {(r["ats"], r["token"]) for r in conn.execute("SELECT ats, token FROM boards")}
    added = {}
    for ats, url in BULK_LISTS.items():
        try:
            slugs = requests.get(url, timeout=60).json()
        except (requests.RequestException, ValueError) as e:
            print(f"[import-boards] {ats}: {e.__class__.__name__}")
            continue
        new = [s for s in dict.fromkeys(str(x).strip() for x in slugs) if s and (ats, s) not in have]
        for s in new:
            db.upsert_board(conn, ats, s, s, source="bulk")
        added[ats] = len(new)
    conn.commit()
    return added


# ---------------------------------------------------------------- discovery

def _name_slugs(name):
    base = re.sub(r"\b(inc|llc|ltd|gmbh|corp|co|limited|technologies|labs|hq|ai)\b\.?", "", name.lower())
    variants = [re.sub(r"[^a-z0-9]", "", name.lower()), re.sub(r"[^a-z0-9]", "", base),
                re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")]
    return [v for v in dict.fromkeys(variants) if len(v) >= 2]


def _probe_board(slug):
    checks = [
        ("greenhouse", f"https://boards-api.greenhouse.io/v1/boards/{slug}/jobs", lambda d: bool(d.get("jobs"))),
        ("lever", f"https://api.lever.co/v0/postings/{slug}?mode=json", lambda d: isinstance(d, list) and bool(d)),
        ("ashby", f"https://api.ashbyhq.com/posting-api/job-board/{slug}", lambda d: bool(d.get("jobs"))),
    ]
    for ats, url, ok in checks:
        try:
            r = requests.get(url, timeout=10)
            if r.status_code == 200 and ok(r.json()):
                return ats
        except (requests.RequestException, ValueError):
            continue
    if _probe_workable(slug):
        return "workable"
    for ats, mod in APPLYABLE.items():
        try:
            if mod.probe(slug):
                return ats
        except Exception:  # noqa: BLE001
            continue
    return None


_workable_probe = {"left": 60, "blocked": False}
_workable_probe_lock = threading.Lock()


def _probe_workable(slug):
    """One quick request, at most 60 per run, and none after the first 429 --
    Workable throttles hard and discovery must not stall the run."""
    with _workable_probe_lock:
        if _workable_probe["blocked"] or _workable_probe["left"] <= 0:
            return False
        _workable_probe["left"] -= 1
    try:
        with _WORKABLE_SLOTS:
            r = requests.get(f"https://apply.workable.com/api/v1/widget/accounts/{slug}", timeout=10)
        if r.status_code == 429:
            _workable_probe["blocked"] = True
            return False
        return r.status_code == 200 and bool(r.json().get("jobs"))
    except (requests.RequestException, ValueError):
        return False


def _remote_company_names(search_terms):
    names = set()
    for term in search_terms:
        try:
            for j in requests.get("https://himalayas.app/jobs/api/search", params={"keywords": term, "limit": 50},
                                  headers=HEADERS, timeout=TIMEOUT).json().get("jobs", []):
                names.add(j.get("companyName", ""))
        except (requests.RequestException, ValueError) as e:
            print(f"[discover] himalayas '{term}': {e}")
        try:
            for j in requests.get("https://remotive.com/api/remote-jobs", params={"search": term, "limit": 50},
                                  headers=HEADERS, timeout=TIMEOUT).json().get("jobs", []):
                names.add(j.get("company_name", ""))
        except (requests.RequestException, ValueError) as e:
            print(f"[discover] remotive '{term}': {e}")
    try:
        for j in requests.get("https://remoteok.com/api", headers=HEADERS, timeout=TIMEOUT).json():
            if isinstance(j, dict) and j.get("company"):
                names.add(j["company"])
    except (requests.RequestException, ValueError) as e:
        print(f"[discover] remoteok: {e}")
    try:
        for j in requests.get("https://jobicy.com/api/v2/remote-jobs", params={"count": 100},
                              headers=HEADERS, timeout=TIMEOUT).json().get("jobs", []):
            names.add(j.get("companyName", ""))
    except (requests.RequestException, ValueError) as e:
        print(f"[discover] jobicy: {e}")
    for feed in ["https://weworkremotely.com/categories/remote-programming-jobs.rss",
                 "https://weworkremotely.com/categories/remote-devops-sysadmin-jobs.rss",
                 "https://weworkremotely.com/categories/remote-customer-support-jobs.rss",
                 "https://weworkremotely.com/categories/remote-sales-and-marketing-jobs.rss"]:
        for e in feedparser.parse(feed).entries:
            title = e.get("title", "")
            if ":" in title:  # WWR titles are "Company: Job Title"
                names.add(title.split(":", 1)[0].strip())
    return {n.strip() for n in names if n and n.strip()}


HN_BOARD_LINKS = {
    "greenhouse": r"(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io/(?:embed/job_board\?for=)?([A-Za-z0-9_-]+)",
    "lever": r"jobs\.(?:eu\.)?lever\.co/([A-Za-z0-9_.-]+)",
    "ashby": r"jobs\.ashbyhq\.com/([A-Za-z0-9_.%-]+)",
    "workable": r"apply\.workable\.com/([A-Za-z0-9_-]+)",
}


def _hn_who_is_hiring(months=3):
    """Hacker News 'Ask HN: Who is hiring?' threads (free Algolia API): direct
    Greenhouse/Lever/Ashby board links, plus company names (first segment of each
    post, conventionally 'Company | Role | Location | ...') to probe."""
    boards, names = set(), set()
    try:
        hits = requests.get("https://hn.algolia.com/api/v1/search_by_date",
                            params={"tags": "story,author_whoishiring", "query": "Who is hiring", "hitsPerPage": 10},
                            timeout=TIMEOUT).json().get("hits", [])
    except (requests.RequestException, ValueError) as e:
        print(f"[discover] hacker news: {e}")
        return boards, names
    stories = [h["objectID"] for h in hits if "who is hiring" in h.get("title", "").lower()][:months]
    for sid in stories:
        try:
            item = requests.get(f"https://hn.algolia.com/api/v1/items/{sid}", timeout=60).json()
        except (requests.RequestException, ValueError) as e:
            print(f"[discover] hacker news thread {sid}: {e}")
            continue
        for post in item.get("children", []):
            text = html.unescape(post.get("text") or "")
            if not text:
                continue
            for ats, pat in HN_BOARD_LINKS.items():
                for token in re.findall(pat, text):
                    token = token.strip(".").lower()
                    if token and token not in ("embed", "jobs", "j"):
                        boards.add((ats, token))
            first = re.sub(r"<[^>]+>", " ", text.split("<p>")[0]).split("|")[0].strip()
            first = re.sub(r"\(.*?\)|https?://\S+", "", first).strip(" -,:")
            if 1 < len(first) <= 40:
                names.add(first)
    return boards, names


def _board_has_jobs(ats, token):
    try:
        return bool(FETCHERS[ats](token))
    except Exception:  # noqa: BLE001
        return False


def discover_boards(conn, search_terms, max_probes=250, locations=(), wanted_companies=()):
    """Find hiring companies on job sites and add any whose board the bot can
    read. Each name is only probed once; companies users chose to apply to
    (``wanted_companies``) are probed first."""
    names = _remote_company_names(search_terms)
    hn_boards, hn_names = _hn_who_is_hiring()
    names |= hn_names
    have = {(r["ats"], r["token"]) for r in conn.execute("SELECT ats, token FROM boards")}
    direct = [b for b in hn_boards if b not in have]
    added = []
    with cf.ThreadPoolExecutor(10) as ex:
        for (ats, token), ok in zip(direct, ex.map(lambda b: _board_has_jobs(*b), direct)):
            if ok:
                db.upsert_board(conn, ats, token, token, source="hn")
                added.append(f"{token} ({ats}, HN)")
    print(f"[discover] hacker news: {len(hn_boards)} board links ({len(direct)} new), {len(hn_names)} company names")
    # Sources that can list companies themselves (e.g. a cross-company search API).
    for name, mod in SOURCES.items():
        if not hasattr(mod, "discover"):
            continue
        ats = getattr(mod, "DISCOVERS", None) or getattr(mod, "ATS", None)
        if ats not in FETCHERS:
            continue  # nothing to fetch/apply with for that system
        import inspect
        params = inspect.signature(mod.discover).parameters
        kw = {}
        if "known" in params:  # skip companies that are already boards
            kw["known"] = {t for a, t in have if a == ats}
        if "max_requests" in params:  # e.g. Workable search: ~3 s a request, shared rate limit with fetching
            kw["max_requests"] = 80
        if "queries" in params and search_terms:  # the users' job titles
            kw["queries"] = list(search_terms)
        if "locations" in params and locations:  # the countries users live in or want jobs in
            kw["locations"] = list(locations)
        try:
            found = mod.discover(**kw)
        except Exception as e:  # noqa: BLE001
            print(f"[discover] {name}: {e.__class__.__name__}: {str(e)[:100]}")
            continue
        found = found if isinstance(found, dict) else {s: s for s in found}
        new = [(s, n) for s, n in found.items() if (ats, s) not in have]
        for slug, company in new:
            db.upsert_board(conn, ats, slug, company, source=f"{name}")
            added.append(f"{company} ({ats}/{slug})")
        print(f"[discover] {name}: {len(found)} companies, {len(new)} new {ats} boards")
    known = {r["name_slug"] for r in conn.execute("SELECT name_slug FROM probed_companies")}
    wanted = [(n, s) for n in sorted(set(wanted_companies)) for s in [_name_slugs(n)[0]] if s not in known]
    todo = wanted + [(n, s) for n in sorted(names - set(wanted_companies))
                     for s in [_name_slugs(n)[0]] if s not in known][:max(0, max_probes - len(wanted))]

    def probe(item):
        name, _ = item
        for slug in _name_slugs(name):
            ats = _probe_board(slug)
            if ats:
                return item, ats, slug
        return item, None, None

    with cf.ThreadPoolExecutor(10) as ex:
        for (name, key), ats, slug in ex.map(probe, todo):
            conn.execute("INSERT INTO probed_companies (name_slug, name, result, probed_at) VALUES (?,?,?,?) "
                         "ON CONFLICT (name_slug) DO UPDATE SET name=excluded.name, result=excluded.result, "
                         "probed_at=excluded.probed_at", (key, name, f"{ats}:{slug}" if ats else "none", now_iso()))
            if ats:
                db.upsert_board(conn, ats, slug, name, source="discovered")
                added.append(f"{name} ({ats}/{slug})")
    conn.commit()
    return len(names), len(todo), added
