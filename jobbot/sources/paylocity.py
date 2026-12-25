"""Paylocity job source: US small and mid-size employers -- hospitality, retail,
banking, warehouses and logistics, healthcare, nonprofits.

Jobs: each employer's public board, https://recruiting.paylocity.com/Recruiting/
Jobs/All/{board guid}: the page carries its jobs as JSON (window.pageData.Jobs)
with title, location and date, but only a 110-character description, so the
full one comes from the job's page (schema.org JobPosting) in describe(),
before screening.

Discovery: job ids are sequential and each job page names its board, so a
polite daily sample of the newest job pages (one request every ~2 s) finds the
employers hiring right now. No robots.txt on the host and no terms found that
forbid automated access (checked 2026-10-10).

Applying: guest form at /Recruiting/Jobs/Apply/{id}, no account, no CAPTCHA
seen. Uploading the CV makes Paylocity fill the name, email, work history (one
block per past job) and education from it; prepare() does that first. Each
past job then needs a reason for leaving and supervisor details (asked once per
company: the labels name it), and the form uses react-widgets dropdowns
(dom_form.prime_dropdowns).
"""
import json
import re
import time

import requests

from ..util import UA, strip_html

ATS = "paylocity"
TIMEOUT = 30
HEADERS = {"User-Agent": UA}
BASE = "https://recruiting.paylocity.com/Recruiting/Jobs"
_GUID = re.compile(r"Jobs/All/([0-9a-f-]{36})", re.I)

APPLY = {
    "container": ".form-group",
    "next": r"^\s*next step\s*$",
    "submit": r"^\s*submit( application)?\s*$",
    "success_url": r"/Confirmation|/Success|/Thank",
    "errors": ".type-footnote.show:visible:not(:empty), .field-validation-error:visible:not(:empty), .text-danger:visible:not(:empty), .alert-danger:visible",
    "max_steps": 8,
}
NEEDS_ACCOUNT = False
CAPTCHA = "none seen (2026-10-10)"


def _page_data(html):
    m = re.search(r"window\.pageData\s*=\s*(\{.*?\});\s*\n", html, re.S)
    return json.loads(m.group(1)) if m else None


def fetch(token):
    r = requests.get(f"{BASE}/All/{token}", headers=HEADERS, timeout=TIMEOUT)
    d = _page_data(r.text) if r.ok else None
    if d is None:
        r.status_code = 404
        raise requests.HTTPError("not a Paylocity board", response=r)
    company = (re.search(r"<title>([^<]+?)\s*(?:-|\|)\s*Current Openings", r.text) or [None, None])[1] or d.get("ModuleTitle") or token
    out = []
    for j in d.get("Jobs") or []:
        if j.get("IsInternal"):
            continue
        loc = j.get("JobLocation") or {}
        place = ", ".join(x for x in (loc.get("City"), loc.get("State")) if x)
        country = {"USA": "United States"}.get(loc.get("Country") or "", loc.get("Country") or "")
        location = ", ".join(x for x in (place, country) if x) or (j.get("LocationName") or "")
        remote = bool(j.get("IsRemote"))
        out.append({
            "ats": ATS, "token": token, "ats_job_id": str(j["JobId"]), "company": company,
            "title": j.get("JobTitle", ""),
            "location": f"{location}; Remote" if remote else location, "workplace": "Remote" if remote else "Onsite",
            "url": f"{BASE}/Details/{j['JobId']}", "apply_url": f"{BASE}/Apply/{j['JobId']}",
            "description": "",  # describe() fetches the full one before screening
            "posted_at": j.get("PublishedDate") or "",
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
            return {"title": d.get("title") or job["title"], "company": job["company"], "token": job["token"],
                    "location": job["location"], "workplace": job.get("workplace", ""),
                    "description": strip_html(d.get("description") or ""), "posted_at": d.get("datePosted") or job.get("posted_at", "")}
    return None


def probe(token):
    try:
        return bool(fetch(token))
    except (requests.RequestException, ValueError):
        return False


def _board_of(job_id):
    """The board guid named on a job's page, or None (no such job)."""
    try:
        r = requests.get(f"{BASE}/Details/{job_id}", headers=HEADERS, timeout=TIMEOUT)
    except requests.RequestException:
        return None
    m = _GUID.search(r.text) if r.ok else None
    return m.group(1).lower() if m else None


def _exists(job_id):
    """Is there a job at or just above this id? (some ids are closed or internal)"""
    for k in range(0, 40, 8):
        if _board_of(job_id + k):
            return True
        time.sleep(0.5)
    return False


def _latest_id(hint=4_500_000):
    """The newest job id: from an id that exists, step up until none do, then halve back."""
    lo = hint
    while not _exists(lo) and lo > 1_000_000:
        lo -= 100_000
    step = 20_000
    while _exists(lo + step):
        lo += step
    hi = lo + step
    while hi - lo > 50:
        mid = (lo + hi) // 2
        lo, hi = (mid, hi) if _exists(mid) else (lo, mid)
    return lo


def discover(known=(), samples=80, stride=5):
    """Boards hiring now: every `stride`-th of the newest job ids, about one request a second."""
    known, found = set(known), {}
    try:
        top = _latest_id()
    except Exception as e:  # noqa: BLE001
        print(f"[paylocity] latest id: {e.__class__.__name__}")
        return {}
    for k in range(samples):
        guid = _board_of(top - k * stride)
        if guid and guid not in known:
            found[guid] = guid
        time.sleep(1)
    return found


# ---------------------------------------------------------------- applying

def prepare(page, materials=None):
    """Upload the CV (Paylocity reads it into the form) and the cover letter, once;
    then name the company in each past job's own questions, so the user is asked
    once per company and the answer is reused on later Paylocity forms."""
    if materials and not page.evaluate("() => !!window.__jobbotPrepared"):
        page.locator("#btn-resume").first.wait_for(state="attached", timeout=60000)  # the form loads slowly at times
        page.locator("#btn-resume").first.set_input_files(materials["cv_pdf"])
        # The CV is parsed into the work history and education: wait for it, then for the redraw to finish
        try:
            page.locator('[id^="workHistory.companyName."]').first.wait_for(state="attached", timeout=30000)
        except Exception:  # noqa: BLE001 -- a CV it couldn't read: those sections stay for the questions
            pass
        page.wait_for_timeout(4000)
        if materials.get("cover_letter_pdf") and page.locator("#btn-coverLetter").count():
            page.locator("#btn-coverLetter").first.set_input_files(materials["cover_letter_pdf"])
            page.wait_for_timeout(2000)
        page.evaluate("() => { window.__jobbotPrepared = true; }")
    # Questions repeated in every work-history and education block (reason for leaving,
    # supervisor, may we contact; a school's location) name the company or school, so
    # each is asked once per company and reused on later Paylocity forms. Location
    # fields get "Employer"/"School" in front: they're not the applicant's address.
    # GPA is optional and must be a plain number (the CV's "8.0/10", or Paylocity's
    # own misreading of it, is refused): it's cleared and left out.
    page.evaluate(r"""() => document.querySelectorAll('[id^="workHistory."], [id^="educationHistory."]').forEach(el => {
        const parts = el.id.split('.'), block = parts[0], field = parts[1], i = parts[2];
        if (i === undefined || /picker/.test(el.id)) return;
        if (field === 'gpa') return;  // cleared below
        if (['companyName', 'name', 'position', 'responsibilities', 'startDate', 'endDate', 'currentlyWorkingHere',
             'areaOfStudy', 'type', 'didYouGraduate', 'degreeId', 'graduationDate'].includes(field)) {
            // filled from the CV: the CV's own words stay (only gaps are answered)
            if (el.value && /^(INPUT|TEXTAREA)$/.test(el.tagName)) el.setAttribute('data-jobbot-skip', '1');
            return;
        }
        const owner = (document.getElementById(block + (block === 'workHistory' ? '.companyName.' : '.name.') + i) || {}).value || '';
        const label = el.closest('.form-group') && el.closest('.form-group').querySelector('label');
        if (label && owner && label.firstChild && !label.dataset.jobbotLabelled) {
            const where = ['city', 'state', 'country', 'zip', 'address'].includes(field) ? (block === 'workHistory' ? 'Employer ' : 'School ') : '';
            label.firstChild.textContent = where + label.firstChild.textContent.replace(/\s*$/, '') + ' (' + owner + ')';
            label.dataset.jobbotLabelled = '1';
        }
    })""")
    # References (a later step): "Name", "Phone Number" under a "Reference 1" heading are
    # the referee's, never the applicant's -- say so, so they go to the user to answer
    # (once: the same wording is reused on later Paylocity forms).
    page.evaluate(r"""() => {
        // section titles: heading tags, and plain elements reading "Reference 2" (Paylocity's aren't headings)
        const heads = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, div, span, p, strong, legend')]
            .filter(h => /^H\d$/.test(h.tagName) || (!h.children.length && /^reference\s*\d+$/i.test(h.textContent.trim())));
        document.querySelectorAll('label').forEach(label => {
            if (label.dataset.jobbotLabelled || !label.firstChild) return;
            const before = heads.filter(h => h.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
            const ctrl = (label.closest('.form-group') || label.parentElement).querySelector('[id]');
            const byId = ctrl && ctrl.id.match(/^references?\.\w+\.(\d+)$/i);
            const m = byId ? [null, String(+byId[1] + 1)] : before && before.textContent.trim().match(/^reference\s*(\d+)$/i);
            if (!m) return;
            label.firstChild.textContent = 'Reference ' + m[1] + ' ' + label.firstChild.textContent.trim().replace(/^reference\s*/i, '');
            label.dataset.jobbotLabelled = '1';
        });
    }""")
    # GPA: typed clear (React keeps its own copy of the value), then left out
    for gpa in page.locator('input[id^="educationHistory.gpa."]:not([data-jobbot-skip])').all():
        try:
            gpa.fill("")
            gpa.evaluate("e => e.setAttribute('data-jobbot-skip', '1')")
        except Exception:  # noqa: BLE001 -- hidden on this step
            pass
    return {}
