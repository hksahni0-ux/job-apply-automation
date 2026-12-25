"""Personio job source.

Jobs come from each company's free public XML feed (no key), the one Personio
gives job boards:
  https://{slug}.jobs.personio.de/xml      (also served on .jobs.personio.com)
  <workzag-jobs><position><id/><subcompany/><office/><additionalOffices/><name/>
    <jobDescriptions><jobDescription><name/><value>CDATA html</value>...</jobDescriptions>
    <employmentType/><schedule/><createdAt/>...</position>...</workzag-jobs>
An unknown slug answers 404 on both domains, so fetch() raises requests.HTTPError and
fetch_all_boards switches the board off; a known company with nothing open answers
200 with an empty <workzag-jobs/>. Redirects are followed only while they stay on a
*.jobs.personio.de/.com host; one that leaves (to a marketing or custom page) is
raised as a 404 too. (?language=en is not used: it drops the descriptions of postings
that have no English version.)

The feed has no remote flag: an office named "Remote"/"Home office"/"... (Remote)"
marks a remote job. Hybrid can't be told apart, so workplace is "Remote" or "".

Applying: guest form at /job/{id}/apply (Next.js, CSS-module class names such as
DynamicForm_fieldWrapper__bb5uT, hence the [class*=...] selectors). Name is one
group of two inputs (First/Last), each listed as its own question. Files go into
hidden <input type=file> behind "Add file" buttons (set_input_files works on them).
Submit stays disabled until the required fields are filled.
Known gaps with the shared extract_fields.js: labels come out as "Email* (required)"
(a screen-reader "(required)" span follows the "*"), so required=False everywhere;
file blocks are labelled by input name ("documents.cv", "documents.cover-letter");
<input type=date> fields (e.g. Birthday) are type "unknown" and skipped.
"""
import re
import xml.etree.ElementTree as ET
from urllib.parse import urlparse

import requests

from ..util import UA, strip_html

ATS = "personio"
TIMEOUT = 20
HEADERS = {"User-Agent": UA, "Accept": "application/xml"}
DOMAINS = ("jobs.personio.de", "jobs.personio.com")

APPLY = {
    "container": "form [class*=DynamicForm_fieldWrapper], form .name-group-inputs > div, form .document-field-wrapper",
    "submit": r"^\s*(submit application|bewerbung (absenden|abschicken)|absenden)\s*$",
    # Unverified (nothing was submitted); common.submit_and_confirm's thank-you text check is the fallback.
    "success_url": r"/apply/(success|thank)|/success|/thank|[?&]success",
    "errors": "[class*=DynamicForm_fieldFeedback]:visible:not(:empty), [class*=error]:visible, [role=alert]:visible",
}
NEEDS_ACCOUNT = False
CAPTCHA = "none seen on the form (no reCAPTCHA/hCaptcha frame when the apply page loads)"

REMOTE = re.compile(r"\bremote\b|home ?office|mobiles arbeiten|work from home|anywhere", re.I)


def _get(slug):
    last = None
    for dom in DOMAINS:
        r = requests.get(f"https://{slug}.{dom}/xml", headers=HEADERS, timeout=TIMEOUT)
        host = urlparse(r.url).hostname or ""
        if r.history and not any(host.endswith(d) for d in DOMAINS):
            r.status_code = 404  # redirected off Personio: not a careers feed
        if r.status_code == 200 and r.content.lstrip().startswith(b"<?xml"):
            return dom, ET.fromstring(r.content)
        if r.status_code == 200:
            r.status_code = 404  # an HTML page instead of the feed
        last = r
    last.raise_for_status()
    raise requests.HTTPError("404 not a Personio feed", response=last)


def fetch(token):
    dom, root = _get(token)
    out = []
    for p in root.findall("position"):
        jid = (p.findtext("id") or "").strip()
        if not jid:
            continue
        offices = [(p.findtext("office") or "").strip()] + [(o.text or "").strip() for o in p.findall("additionalOffices/office")]
        offices = [o for o in dict.fromkeys(offices) if o]
        remote = any(REMOTE.search(o) for o in offices)
        places = [o for o in offices if o.lower() != "remote"]
        location = ", ".join(places)
        if remote:
            location = f"{location}; Remote" if location else "Remote"
        parts = []
        for d in p.findall("jobDescriptions/jobDescription"):
            head, body = (d.findtext("name") or "").strip(), strip_html(d.findtext("value") or "")
            if body:
                parts.append(f"{head}\n{body}".strip())
        meta = ", ".join(x for x in ((p.findtext("employmentType") or "").strip(), (p.findtext("schedule") or "").strip()) if x)
        desc = "\n\n".join(parts + ([meta] if meta else []))
        base = f"https://{token}.{dom}/job/{jid}"
        out.append({
            "ats": ATS, "token": token, "ats_job_id": jid,
            "company": (p.findtext("subcompany") or "").strip() or token,
            "title": (p.findtext("name") or "").strip(),
            "location": location,
            "workplace": "Remote" if remote else "",
            "url": f"{base}?display=en", "apply_url": f"{base}/apply?display=en",
            "description": desc,
            "posted_at": (p.findtext("createdAt") or "").strip(),
        })
    return out


def probe(slug):
    try:
        return bool(_get(slug)[1].findall("position"))
    except (requests.RequestException, ET.ParseError):
        return False


def discover():
    """No public directory of Personio customers: the feeds are per company and
    certificate logs only show the *.jobs.personio.de/.com wildcards. Slugs have to
    come from probing company names (probe()) or links found elsewhere."""
    return set()
