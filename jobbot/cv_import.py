"""Turn an uploaded CV (Word or PDF) into the structured profile the bot works from.

Web-app users (the owner too): the file uploaded on the website ->
user_settings.profile (profile_from_bytes), on the bot's next run.
Command line: a local Word CV -> config/profile_cv.json (`run_daily.py import-cv`,
the single-user file mode; the previous version is kept as profile_cv.prev.json).

The LLM only restructures what the document says; contact details and the
application email are kept from the current profile."""
import json
import os
import re
import shutil

import docx

from .util import CONFIG_DIR, PROFILE_PATH, load_json

UPLOAD_PATH = os.path.join(CONFIG_DIR, "cv", "uploaded_cv.docx")

SYSTEM = ("You convert a CV into structured JSON, faithfully. Use only what the document says: no new skills, "
          "employers, dates, numbers or claims, and no polishing of facts. Keep the candidate's own wording for bullets.")


def docx_text(path):
    d = docx.Document(path)
    parts = [p.text for p in d.paragraphs if p.text.strip()]
    for table in d.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells if c.text.strip()]
            if cells:
                parts.append(" | ".join(dict.fromkeys(cells)))
    return "\n".join(parts)


KEYS = ("headline", "summary", "skill_groups", "work_experience", "education", "portfolio", "languages_spoken")
TEMPLATE_PATH = os.path.join(CONFIG_DIR, "profile_template.json")


def pdf_text(path):
    from pypdf import PdfReader
    return "\n".join((page.extract_text() or "") for page in PdfReader(path).pages)


def file_text(path):
    return pdf_text(path) if path.lower().endswith(".pdf") else docx_text(path)


def profile_from_bytes(llm, filename, data, current):
    """A web-app user's uploaded CV (.docx or .pdf bytes) -> their new profile.
    `current` is their profile so far (contact details are kept from it)."""
    import tempfile
    ext = ".pdf" if filename.lower().endswith(".pdf") else ".docx"
    with tempfile.NamedTemporaryFile(suffix=ext) as f:
        f.write(data)
        f.flush()
        text = file_text(f.name)
    # A neutral example gives the structure, so no other person's CV goes into the prompt.
    out, _ = extract(llm, text, {k: v for k, v in load_json(TEMPLATE_PATH).items() if k in KEYS})
    profile = dict(current or {})
    profile.update({k: out[k] for k in KEYS})
    profile.setdefault("personal", {})
    return profile


def extract(llm, text, shape):
    """The LLM's faithful structuring of the CV text, in the shape of `shape`."""
    if len(text) < 300:
        raise ValueError(f"the document has only {len(text)} characters of text -- is it the CV?")
    out = llm.chat_json(SYSTEM, f"""CV TEXT
{text[:12000]}

Return a JSON object with exactly these keys, in the same shape as this example (use it only for the structure, take every value from the CV TEXT above):
{json.dumps(shape, separators=(',', ':'))[:6000]}

Rules: dates as "YYYY-MM" (or "present"); one entry per role, most recent first; bullets copied faithfully; skill_groups grouped as the CV groups them; "portfolio" = the CV's portfolio/website line if any, else "".""",
        max_tokens=6000)
    problems = [k for k in shape if k not in out]
    roles = out.get("work_experience") or []
    if problems or not roles or not all(r.get("title") and r.get("company") and r.get("highlights") for r in roles):
        raise ValueError(f"extraction incomplete (missing {problems or 'role details'}); profile left unchanged")
    return out, roles


def import_cv(llm, path=UPLOAD_PATH):
    current = load_json(PROFILE_PATH)
    out, roles = extract(llm, file_text(path), {k: current[k] for k in KEYS})
    profile = dict(current)
    profile.update({k: out[k] for k in KEYS})
    # Contact details stay as configured (the application email is a user decision).
    profile["personal"] = current["personal"]
    shutil.copy(PROFILE_PATH, PROFILE_PATH.replace(".json", ".prev.json"))
    with open(PROFILE_PATH, "w") as f:
        json.dump(profile, f, indent=2, ensure_ascii=False)
    return {"roles": len(roles), "skills": sum(len(g.get("items", [])) for g in out["skill_groups"]),
            "education": len(out.get("education") or [])}


def suggest_titles(llm, profile):
    """6-10 job titles this person should apply for, from their CV (a customer's
    starting list for Preferences -> Job titles; they can edit it)."""
    out = llm.chat_json(
        "You are a careers adviser. Suggest job titles that recruiters would actually post for this person.",
        f"""CV
Headline: {profile.get('headline')}
Summary: {profile.get('summary')}
Roles: {json.dumps([{k: r.get(k) for k in ('title', 'company', 'start', 'end')} for r in profile.get('work_experience') or []])}
Skills: {json.dumps(profile.get('skill_groups'))[:1500]}
Education: {json.dumps(profile.get('education'))[:600]}

Return JSON {{"titles": [...]}}: 6 to 10 short job titles (2-3 words each, no seniority words like Senior/Junior/Lead) that match this person's experience and the next realistic step, most likely first.""",
        max_tokens=800)
    titles = out.get("titles") if isinstance(out, dict) else None
    clean = []
    for t in titles or []:
        t = re.sub(r"\b(senior|sr\.?|junior|jr\.?|lead|principal|staff)\b", "", str(t), flags=re.I).strip(" -,")
        if 2 <= len(t) <= 50 and t.lower() not in {c.lower() for c in clean}:
            clean.append(t)
    return clean[:10]
