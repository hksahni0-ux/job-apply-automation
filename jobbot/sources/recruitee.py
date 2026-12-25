"""Recruitee (recruitee.com) job source.

Jobs come from each company's free public feed (no key):
  https://{slug}.recruitee.com/api/offers/   -> {"offers": [offer, ...]}
The list already carries the full description/requirements HTML, the location,
remote/hybrid/on_site flags and the custom questions, so there is one request
per company. An unknown slug answers 404 (JSON {"error": "Not Found"}), so
fetch() raises requests.HTTPError and fetch_all_boards switches the board off.
A known company with nothing open answers 200 {"offers": []}. Redirects are not
followed: a slug that 3xx-redirects, or a 200 that isn't JSON, is treated as
unknown and raised as a 404.

Applying: the posting's careers_apply_url ({careers_url}/c/new) is a one-page
React form, guest apply (no account): name, email, phone (country-code picker
+ tel input, prefilled with a dial code), optional photo, CV upload, cover
letter (file, or "Write it here instead"), the custom "open questions" (text,
textarea, Yes/No radios, single-choice radios, multi-choice checkboxes, file,
number, date, video) and legal-agreement checkboxes. Many companies put the
board on their own domain (jobs.channable.com, careers.hostaway.com, ...) --
same form, served there. A few (e.g. bunq) redirect the posting to a custom
careers site with no Recruitee form: open_form then reports "form did not load".
"""
import re

import requests

from ..util import UA, strip_html

ATS = "recruitee"
TIMEOUT = 20
HEADERS = {"User-Agent": UA, "Accept": "application/json"}

# One element per question block. Class names are styled-components hashes, so
# the selector is structural: a div/section with its own <label> child (text,
# textarea, file, phone, CV) that isn't a radio/checkbox option row; a div holding
# a question <fieldset> (radio / checkbox groups -- the page-level fieldsets sit
# directly in <section>, so they don't match); and each legal-agreement row (a
# checkbox labelled via aria-labelledby). Video-recording questions (Ziggeo widget) are left
# out: nothing can be recorded, and the widget's hidden file inputs would read as a CV upload.
_F = "#offer-application-form"
APPLY = {
    "container": (f"{_F} :is(div, section):has(> label)"
                  ":not(:has(> input[type=radio], > input[type=checkbox], [data-selector=video-recorder-container])), "
                  f"{_F} div:has(> fieldset > legend), "
                  f"{_F} div:has(> input[name$='.agreementId'])"),
    # The submit button reads "Send" (English boards); other wordings kept for localized boards.
    "submit": r"^\s*(send|submit|submit application|apply|verzenden|senden|bewerbung absenden|envoyer)\s*$",
    # Unverified (nothing was submitted); common.submit_and_confirm's confirmation-text
    # check is the fallback. Never matches the form's own .../c/new URL.
    "success_url": r"/thank|/success|/applied|/confirmation|/c/[^/?#]+/(done|complete)",
    "errors": f"{_F} [role=alert]:not(:empty):visible, [id$='-error']:not(:empty):visible",
}
NEEDS_ACCOUNT = False  # guest apply; "Apply with LinkedIn"/Indeed are optional prefills
CAPTCHA = ("hCaptcha served from captcha-assets.recruiteecdn.com (self-hosted enclave iframe, "
           "#input-captchaToken-*) on every form seen; passive/invisible on page load. If it ever "
           "escalates to a puzzle, common.visible_challenge won't notice: its regex only knows "
           "hcaptcha.com / recaptcha / cloudflare frames, not recruiteecdn.com.")


def _workplace(j):
    if j.get("remote"):
        return "Remote"
    if j.get("hybrid"):
        return "Hybrid"
    if j.get("on_site"):
        return "Onsite"
    return ""


def _get(slug):
    r = requests.get(f"https://{slug}.recruitee.com/api/offers/", headers=HEADERS, timeout=TIMEOUT,
                     allow_redirects=False)
    if r.is_redirect or (r.ok and "json" not in r.headers.get("content-type", "")):
        r.status_code = 404  # not a careers site: answer like an unknown company
    r.raise_for_status()
    try:
        return r.json().get("offers", [])
    except ValueError:
        r.status_code = 404
        raise requests.HTTPError("not a Recruitee feed", response=r)


def fetch(token):
    out = []
    for j in _get(token):
        if j.get("status", "published") != "published":
            continue
        locs = [l.get("name") or ", ".join(x for x in (l.get("city"), l.get("state"), l.get("country")) if x)
                for l in j.get("locations") or []]
        locs = locs or [j.get("location") or ""]
        workplace = _workplace(j)
        url = j.get("careers_url") or f"https://{token}.recruitee.com/o/{j.get('slug', '')}"
        desc = "\n".join(x for x in (strip_html(j.get("description", "")), strip_html(j.get("requirements", ""))) if x)
        out.append({
            "ats": ATS, "token": token, "ats_job_id": str(j["id"]),
            "company": j.get("company_name") or token,
            "title": j.get("title", ""),
            "location": "; ".join(dict.fromkeys(x for x in locs if x)) + ("; Remote" if workplace == "Remote" else ""),
            "workplace": workplace,
            "url": url, "apply_url": j.get("careers_apply_url") or url.rstrip("/") + "/c/new",
            "description": desc,
            "posted_at": _iso(j.get("published_at") or j.get("created_at") or ""),
        })
    return out


def _iso(s):
    """'2026-10-05 16:05:18 UTC' -> '2026-10-05T16:05:18Z'."""
    m = re.match(r"(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?: UTC)?$", s or "")
    return f"{m.group(1)}T{m.group(2)}Z" if m else (s or "")


def probe(slug):
    """True if {slug}.recruitee.com is a Recruitee board with at least one open job."""
    try:
        return bool(_get(slug))
    except (requests.RequestException, ValueError):
        return False


# ---------------------------------------------------------------- discovery

_LINK = re.compile(r"(?<![a-z0-9-])([a-z0-9][a-z0-9-]*)\.recruitee\.com", re.I)
_NOT_COMPANIES = {"www", "app", "api", "careers", "jobs", "blog", "support", "help", "docs", "status",
                  "careers-analytics", "cdn", "assets", "static", "mailbox"}


def _slugs(name):
    base = re.sub(r"\b(gmbh|ag|se|sa|sas|bv|b\.v|nv|inc|ltd|llc|limited|corp|co|kg|ug|oy|ab|as|aps|"
                  r"haftungsbeschränkt|group|holding|technologies|labs|hq)\b\.?", "", name.lower())
    return [v for v in dict.fromkeys([re.sub(r"[^a-z0-9]", "", base), re.sub(r"[^a-z0-9]+", "-", base).strip("-"),
                                      re.sub(r"[^a-z0-9]", "", name.lower())]) if len(v) >= 2]


def _links_in(text):
    return {s.lower() for s in _LINK.findall(text or "") if s.lower() not in _NOT_COMPANIES}


def discover(names=None, max_probes=400):
    """Slugs of Recruitee boards with open jobs, found from public sources:
    - direct *.recruitee.com links in the last 3 Hacker News "Who is hiring?" threads;
    - Arbeitnow's free job API (EU/German boards, heavy Recruitee use): direct links in
      descriptions, plus every company name probed as a slug (~2% hit rate);
    - any extra company names passed in (e.g. from boards._remote_company_names).
    Recruitee publishes no directory of customers; there's no sitemap or bulk list."""
    from concurrent.futures import ThreadPoolExecutor
    import html

    found, cand_names = set(), set(names or ())
    try:
        hits = requests.get("https://hn.algolia.com/api/v1/search_by_date",
                            params={"tags": "story,author_whoishiring", "query": "Who is hiring", "hitsPerPage": 10},
                            timeout=TIMEOUT).json().get("hits", [])
        for sid in [h["objectID"] for h in hits if "who is hiring" in h.get("title", "").lower()][:3]:
            found |= _links_in(html.unescape(requests.get(f"https://hn.algolia.com/api/v1/items/{sid}", timeout=60).text))
    except (requests.RequestException, ValueError) as e:
        print(f"[discover] recruitee/hacker news: {e.__class__.__name__}")
    for page in range(1, 11):
        try:
            r = requests.get("https://www.arbeitnow.com/api/job-board-api", params={"page": page},
                             headers={"User-Agent": UA}, timeout=TIMEOUT)
            data = r.json().get("data", []) if r.ok else []
        except (requests.RequestException, ValueError):
            break
        if not data:
            break
        for j in data:
            cand_names.add(j.get("company_name") or "")
            found |= _links_in(f"{j.get('description', '')} {j.get('url', '')}")
    cands = list(dict.fromkeys(s for n in sorted(cand_names) if n for s in _slugs(n)[:2] if s not in found))[:max_probes]
    with ThreadPoolExecutor(12) as ex:
        found = sorted(found)
        live_found = {s for s, ok in zip(found, ex.map(probe, found)) if ok}
        live_names = {s for s, ok in zip(cands, ex.map(probe, cands)) if ok}
    return live_found | live_names
