"""Breezy HR (breezy.hr) job source.

Jobs come from each company's free public feed (no key):
  https://{slug}.breezy.hr/json   -> [position, ...]
The list has title, location(s) with is_remote / remote_details ("remote",
"hybrid"), type, department, salary and published_date, but no description.
The description comes from each posting page (https://{slug}.breezy.hr/p/{id}):
its schema.org JobPosting JSON-LD block (fallback: div.description), one
request per posting, capped at 100 postings per company (the rest are dropped:
a job without a description can't be screened).

An unknown slug answers 404 (an HTML "Career portal not found" page), so
fetch() raises requests.HTTPError and fetch_all_boards switches the board off.
Redirects are not followed, and a 200 that isn't JSON is raised as a 404 too.
Note: many famous-name slugs (algolia, databricks, aircall, ...) are empty
squatted/trial portals that answer 200 [] -- probe() needs at least one job.

Applying: {posting url}/apply, one page, guest apply (no account), Angular 1.
Resume upload (hidden input#main-attachment behind an "Upload Resume" button;
Breezy parses it), name, email, phone (+ optional SMS-consent checkbox),
optional/required "Work History" and "Education" (repeatable sub-forms behind
"Add Position"/"Add Education" links -- not fillable by dom_form), "Experience
Summary" textarea, cover letter textarea, then the company's questionnaire
(li.question: text, paragraph, multiplechoice radios, checkboxes, dropdown,
date, file, video...). An off-screen honeypot input (hp_*) must stay empty.

The standard fields aren't wrapped per question (h3 + input are siblings) and
questions are labelled by <h3>, not <label>, so call prepare(page) after
dom_form.open_form() and before dom_form.read_questions(): it wraps each
question in div.jobbot-q and points the controls' aria-labelledby at their
heading, which extract_fields.js then reads as the label.
"""
import concurrent.futures as cf
import html
import json
import re

import requests

from ..util import UA, strip_html

ATS = "breezy"
TIMEOUT = 20
HEADERS = {"User-Agent": UA, "Accept": "application/json"}
MAX_DETAILS = 100

APPLY = {
    # div.jobbot-q blocks are created by prepare(page). Until then the selector matches the
    # bare form, only so dom_form.open_form's wait_for_selector sees the form load.
    "container": "form[name=form] .jobbot-q, form[name=form]:not(:has(.jobbot-q))",
    "submit": r"^\s*submit application\s*$",
    # Unverified (nothing was submitted); common.submit_and_confirm's confirmation-text
    # check is the fallback. Never matches the form's own .../apply URL.
    "success_url": r"/thank|/success|/applied|/confirmation|/apply/(done|complete)",
    "errors": "form[name=form] .error-container:visible .error:visible",
}
NEEDS_ACCOUNT = False  # guest apply; Indeed / LinkedIn buttons are optional prefills
CAPTCHA = ("none seen: no reCAPTCHA/hCaptcha/Turnstile frame on the apply pages checked; "
           "spam defence is an off-screen honeypot input (hp_*) plus a hidden form_token")

# Wrap every question in div.jobbot-q (one per question) and label its controls
# via aria-labelledby. Returns the headings of required parts dom_form can't fill
# (Work History / Education sub-forms), so the caller can stop early.
PREPARE_JS = r"""
() => {
  const form = document.querySelector('form[name=form]');
  if (!form) return {error: 'no form'};
  let n = 0;
  const ident = el => el.id || (el.id = 'jobbot-l' + (n++));
  const label = (ctrls, el) => { const id = ident(el); ctrls.forEach(c => c.setAttribute('aria-labelledby', id)); };
  const lca = (a, b) => { let p = a; while (p && !p.contains(b)) p = p.parentElement; return p; };
  const wrap = (first, last) => {          // move first..last (same parent) into a new wrapper
    const w = document.createElement('div'); w.className = 'jobbot-q';
    first.parentElement.insertBefore(w, first);
    let el = first; const stop = last.nextSibling;
    while (el && el !== stop) { const next = el.nextSibling; w.appendChild(el); el = next; }
    return w;
  };
  const wrapRange = (anchor, ctrls) => {
    const all = [anchor, ...ctrls];
    let p = all.reduce((acc, el) => lca(acc, el));
    const top = el => { while (el.parentElement !== p) el = el.parentElement; return el; };
    const tops = all.map(top);
    const kids = Array.from(p.children);
    tops.sort((a, b) => kids.indexOf(a) - kids.indexOf(b));
    return wrap(tops[0], tops[tops.length - 1]);
  };
  // extract_fields treats any [class*=required] in a block as "required", but Breezy puts a hidden
  // "*" span (span.required.ng-hide) on optional fields and Angular's ng-valid-required /
  // ng-invalid-required on every validated control. Drop those class tokens (styling only);
  // required-ness then comes from the controls' own `required` attribute.
  form.querySelectorAll('span.required').forEach(s => { if (s.offsetParent !== null) s.setAttribute('data-jobbot-star', '1'); });
  form.querySelectorAll('[class*=required]').forEach(e => {
    Array.from(e.classList).filter(c => /required/.test(c)).forEach(c => e.classList.remove(c));
  });
  const isCtrl = e => e.matches('input, textarea, select') && e.type !== 'hidden' && e.type !== 'submit'
    && !e.closest('.apply-field-extra') && !/^hp_/.test(e.name || e.id || '');
  // 1. Questionnaire: each li.question already is one block.
  form.querySelectorAll('li.question').forEach(q => {
    const ctrls = Array.from(q.querySelectorAll('input, textarea, select')).filter(isCtrl);
    const h = q.querySelector('h3 > span, h3');
    if (h && ctrls.length) label(ctrls, h);
    q.classList.add('jobbot-q');
  });
  // 2. Resume: hidden file input + "Upload Resume" button at the top.
  const cv = form.querySelector('#main-attachment');
  const cvBtn = form.querySelector('.apply-buttons .resume') || form.querySelector('.apply-container');
  if (cv && cvBtn) {
    const t = cvBtn.querySelector('.polygot') || cvBtn;
    label([cv], t);
    wrapRange(cvBtn.closest('.apply-container') || cvBtn, [cv]);
  }
  // 3. SMS consent checkbox: its own block, labelled by its text.
  form.querySelectorAll('li.option.consent-form').forEach(li => {
    const box = li.querySelector('input[type=checkbox]'); const t = li.querySelector('span');
    if (box && t) label([box], t);
    li.classList.add('jobbot-q');
  });
  // 4. Standard fields: each h3 outside the questionnaire owns the controls up to the next h3.
  const heads = Array.from(form.querySelectorAll('h3')).filter(h => !h.closest('li.question, .jobbot-q'));
  const unsupported = [];
  heads.forEach((h, i) => {
    const next = heads[i + 1];
    const ctrls = Array.from(form.querySelectorAll('input, textarea, select')).filter(e => isCtrl(e)
      && !e.closest('.jobbot-q') && (h.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)
      && (!next || (next.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_PRECEDING)));
    const title = (h.querySelector('.polygot') || h).innerText.trim();
    const req = !!h.querySelector('[data-jobbot-star]');
    if (!ctrls.length) { if (req) unsupported.push(title); return; }   // Work History / Education
    label(ctrls, h.querySelector('.polygot') || h);
    wrapRange(h, ctrls);
  });
  return {blocks: form.querySelectorAll('.jobbot-q').length, unsupported_required: unsupported};
}
"""


def prepare(page):
    """Run after dom_form.open_form(): makes the Breezy form readable by
    dom_form.read_questions. Returns {"blocks": n, "unsupported_required": [...]};
    a non-empty unsupported_required (e.g. ["Work History"]) means the form
    has a required repeatable sub-form, so the application should go to
    needs_manual instead of being submitted."""
    return page.evaluate(PREPARE_JS)


# ---------------------------------------------------------------- jobs

def _get(slug):
    r = requests.get(f"https://{slug}.breezy.hr/json", headers=HEADERS, timeout=TIMEOUT, allow_redirects=False)
    if r.is_redirect or (r.ok and "json" not in r.headers.get("content-type", "")):
        r.status_code = 404  # not a careers portal: answer like an unknown company
    r.raise_for_status()
    try:
        d = r.json()
    except ValueError:
        r.status_code = 404
        raise requests.HTTPError("not a Breezy feed", response=r)
    return d if isinstance(d, list) else []


_LD = re.compile(r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', re.S | re.I)
_DESC_DIV = re.compile(r'<div class="description">(.*?)</div><div class="', re.S)


def _description(url):
    """Plain-text description and datePosted from the posting page."""
    try:
        r = requests.get(url, headers={"User-Agent": UA}, timeout=TIMEOUT)
        r.raise_for_status()
    except requests.RequestException:
        return "", ""
    for block in _LD.findall(r.text):
        try:
            d = json.loads(block)
        except ValueError:
            continue
        if isinstance(d, dict) and d.get("@type") == "JobPosting" and d.get("description"):
            return strip_html(html.unescape(d["description"])), d.get("datePosted", "")
    m = _DESC_DIV.search(r.text)
    return (strip_html(m.group(1)) if m else ""), ""


def _workplace(locs):
    vals = {((l.get("remote_details") or {}).get("value") or "").lower() for l in locs}
    if "remote" in vals or any(l.get("is_remote") and not (l.get("remote_details") or {}).get("value") for l in locs):
        return "Remote"
    if "hybrid" in vals:
        return "Hybrid"
    if locs and all(l.get("is_remote") is False for l in locs):
        return "Onsite"
    return ""


def fetch(token):
    positions = _get(token)[:MAX_DETAILS]
    with cf.ThreadPoolExecutor(4) as ex:
        details = list(ex.map(lambda p: _description(p.get("url", "")), positions))
    out = []
    for j, (desc, posted) in zip(positions, details):
        if not desc:
            continue
        locs = list(j.get("locations") or []) or ([j["location"]] if j.get("location") else [])
        workplace = _workplace(locs)
        names = [l.get("name") or ", ".join(x for x in (l.get("city"), (l.get("state") or {}).get("name"),
                                                         (l.get("country") or {}).get("name")) if x) for l in locs]
        url = j.get("url") or f"https://{token}.breezy.hr/p/{j.get('friendly_id', j['id'])}"
        out.append({
            "ats": ATS, "token": token, "ats_job_id": str(j["id"]),
            "company": (j.get("company") or {}).get("name") or token,
            "title": j.get("name", ""),
            "location": "; ".join(dict.fromkeys(x for x in names if x)) + ("; Remote" if workplace == "Remote" else ""),
            "workplace": workplace,
            "url": url, "apply_url": url.rstrip("/") + "/apply",
            "description": desc,
            "posted_at": j.get("published_date") or posted or "",
        })
    return out


def probe(slug):
    """True if {slug}.breezy.hr is a Breezy portal with at least one open job."""
    try:
        return bool(_get(slug))
    except (requests.RequestException, ValueError):
        return False


# ---------------------------------------------------------------- discovery

_LINK = re.compile(r"(?<![a-z0-9-])([a-z0-9][a-z0-9-]*)\.breezy\.hr", re.I)
_NOT_COMPANIES = {"www", "app", "api", "help", "support", "blog", "developer", "assets-cdn", "attachments", "marketing"}


def _slugs(name):
    base = re.sub(r"\b(gmbh|ag|se|sa|sas|bv|b\.v|nv|inc|ltd|llc|limited|corp|co|kg|ug|oy|ab|as|aps|"
                  r"haftungsbeschränkt|group|holding|technologies|labs|hq)\b\.?", "", name.lower())
    return [v for v in dict.fromkeys([re.sub(r"[^a-z0-9]", "", base), re.sub(r"[^a-z0-9]+", "-", base).strip("-"),
                                      re.sub(r"[^a-z0-9]", "", name.lower())]) if len(v) >= 2]


def _links_in(text):
    return {s.lower() for s in _LINK.findall(text or "") if s.lower() not in _NOT_COMPANIES}


def discover(names=None, max_probes=400):
    """Slugs of Breezy portals with open jobs, found from public sources:
    - direct *.breezy.hr links in the last 3 Hacker News "Who is hiring?" threads;
    - Arbeitnow's free job API: direct links in descriptions, plus every company
      name probed as a slug (~1% real hits; famous names are mostly empty portals);
    - any extra company names passed in (e.g. from boards._remote_company_names).
    Breezy publishes no customer directory, and breezy.hr's sitemap/robots are
    behind a CloudFront block."""
    found, cand_names = set(), set(names or ())
    try:
        hits = requests.get("https://hn.algolia.com/api/v1/search_by_date",
                            params={"tags": "story,author_whoishiring", "query": "Who is hiring", "hitsPerPage": 10},
                            timeout=TIMEOUT).json().get("hits", [])
        for sid in [h["objectID"] for h in hits if "who is hiring" in h.get("title", "").lower()][:3]:
            found |= _links_in(html.unescape(requests.get(f"https://hn.algolia.com/api/v1/items/{sid}", timeout=60).text))
    except (requests.RequestException, ValueError) as e:
        print(f"[discover] breezy/hacker news: {e.__class__.__name__}")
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
    found = sorted(found)
    with cf.ThreadPoolExecutor(12) as ex:
        live_found = {s for s, ok in zip(found, ex.map(probe, found)) if ok}
        live_names = {s for s, ok in zip(cands, ex.map(probe, cands)) if ok}
    return live_found | live_names
