"""Pinpoint (pinpointhq.com) job source.

Jobs come from each company's free public feed (no key):
  https://{slug}.pinpointhq.com/postings.json   -> {"data": [posting, ...]}
An unknown slug answers 404 (JSON), so fetch() raises requests.HTTPError and
fetch_all_boards switches the board off. A known company with nothing open
answers 200 {"data": []}. Redirects are not followed: a slug that 3xx-redirects
(e.g. to pinpointhq.com marketing pages) is treated as unknown and raised as 404.

The feed carries no posting date (only deadline_at), and no company display
name, so posted_at is "" and company is the slug. (Each posting page has a
JSON-LD datePosted, but one extra page load per job isn't worth it.)

Applying: a server-rendered Rails form at {posting url}/applications/new, guest
apply (no account), no CAPTCHA seen. Personal details, CV upload, optional
summary, custom questions (Yes/No radios etc.), optional equality-monitoring
dropdowns (react-select with a hidden native <select> twin) and a required
"Allow us to process your personal information" checkbox.
"""
import requests

from ..util import UA, strip_html

ATS = "pinpoint"
TIMEOUT = 20
HEADERS = {"User-Agent": UA, "Accept": "application/json"}

# One element per question block: every div whose own label is an .external-form__label
# (the consent checkbox's label sits in div.state, beside the input, so its div.pretty
# wrapper is listed instead). The optional, anonymous "Diversity and Inclusion" dropdowns are
# left out: they are react-selects whose native <select> twin is hidden on desktop, so
# dom_form's select_option can't reach them.
APPLY = {
    "container": ("form.external-form fieldset:not(#diversity-and-inclusion-form) div:not(.state):has("
                  "> label.external-form__label, > div.external-form__label, > label > .external-form__label), "
                  "form.external-form div.pretty"),
    "submit": r"^\s*submit application\s*$",
    # Unverified (nothing was submitted); the confirmation-text check in common.submit_and_confirm
    # is the fallback. Never matches .../applications/new or the re-rendered .../applications.
    "success_url": r"/applications/[^/?#]+/(success|thank|complete)|/thank",
    "errors": ".external-form__error:visible, .field_with_errors:visible, .error:visible, "
              "[class*=error-message]:visible, [role=alert]:visible",
}
NEEDS_ACCOUNT = False  # guest apply; "Apply with LinkedIn" is an optional prefill
CAPTCHA = "none seen on the application form (server-rendered Rails form with a CSRF token)"

WORKPLACE = {"remote": "Remote", "hybrid": "Hybrid", "onsite": "Onsite", "on_site": "Onsite"}


def _get(slug):
    r = requests.get(f"https://{slug}.pinpointhq.com/postings.json", headers=HEADERS, timeout=TIMEOUT,
                     allow_redirects=False)
    if r.is_redirect:  # not a careers site: answer like an unknown company
        r.status_code = 404
    r.raise_for_status()
    return r.json().get("data", [])


def fetch(token):
    out = []
    for j in _get(token):
        loc = j.get("location") or {}
        city = loc.get("city") or ""
        name = loc.get("name") or ""
        parts = [p for p in dict.fromkeys([name, city, loc.get("province") or ""]) if p and p.lower() != "remote"]
        workplace = WORKPLACE.get((j.get("workplace_type") or "").lower(), "")
        location = ", ".join(parts)
        if workplace == "Remote" or name.lower() == "remote":
            workplace = "Remote"
            location = f"{location}; Remote" if location else "Remote"
        sections = [("", j.get("description"))] + [
            (j.get(f"{k}_header") or "", j.get(k)) for k in ("key_responsibilities", "skills_knowledge_expertise", "benefits")]
        desc = "\n\n".join(f"{h}\n{strip_html(v)}".strip() for h, v in sections if v)
        url = j.get("url") or f"https://{token}.pinpointhq.com{j.get('path', '')}"
        out.append({
            "ats": ATS, "token": token, "ats_job_id": str(j["id"]),
            "company": token,
            "title": j.get("title", ""),
            "location": location,
            "workplace": workplace,
            "url": url, "apply_url": url.rstrip("/") + "/applications/new",
            "description": desc,
            "posted_at": "",
        })
    return out


def probe(slug):
    try:
        return bool(_get(slug))
    except (requests.RequestException, ValueError):
        return False


def discover():
    """No public directory of Pinpoint customers exists: certificate logs only show a
    *.pinpointhq.com wildcard, Pinpoint publishes no customer list and the Common Crawl
    index API timed out on *.pinpointhq.com. Slugs have to come from probing company
    names (probe()) or from links found elsewhere (e.g. HN 'Who is hiring')."""
    return set()
