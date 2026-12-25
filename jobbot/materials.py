"""Per-job application materials: ATS keyword score, tailored CV PDF, cover letter.

ATS score = share of the job's important keywords (hard skills, tools, methods,
domain terms, extracted by the LLM and weighted) that literally appear in the
CV text -- the same thing an ATS keyword search or a recruiter's skim tests.
It's computed deterministically by string matching, before and after tailoring.

Tailoring may rephrase CV content in the job's own vocabulary and may draw on
the candidate's portfolio (jobbot/portfolio.py: every skill on the website is
underpinned by a listed project, the user's decision 2026-10-07): the skills
section is rebuilt from that verified skill pool and a "Selected projects"
section shows the most relevant portfolio projects. Nothing outside the CV +
portfolio + stated facts may be added: every rewritten line is checked so that
its numbers and technical terms already exist in those sources, and anything
that fails falls back to the original. Missing keywords the candidate
genuinely lacks are reported, never inserted.
"""
import json
import os
import re
import unicodedata

from fpdf import FPDF

from . import portfolio
from .util import APPS_DIR, slugify

TRUTH_RULES = (
    "You are a careful career-application writer. You may ONLY use facts, skills, tools, employers, "
    "dates, metrics and experiences explicitly present in the candidate profile. Never invent, "
    "exaggerate, or imply anything that isn't there, even if the job asks for it. Rephrasing existing "
    "facts in the job's vocabulary is fine; adding new facts is not."
)


# ---------------------------------------------------------------- ATS score

def profile_text(profile):
    parts = [profile["headline"], profile["summary"], profile.get("portfolio", "")]
    for g in profile["skill_groups"]:
        parts.append(f"{g['name']}: {', '.join(g['items'])}")
    for r in profile["work_experience"]:
        parts += [r["title"], r["company"]] + r["highlights"]
    for e in profile["education"]:
        parts += [e["degree"], e["institution"]]
    return "\n".join(parts)


def extract_keywords(llm, job):
    v = llm.chat_json(
        "You extract the keywords an applicant tracking system and a recruiter would search a CV for.",
        f"""Job title: {job['title']}
Company: {job['company']}
Description: {job['description'][:7000]}

Return a JSON array of 15-30 objects {{"kw": "<keyword as it would appear in a CV>", "weight": 3|2|1, "alts": ["<synonym or spelling variant>", ...]}}.
weight 3 = explicitly required hard skill/tool/qualification, 2 = preferred or repeated, 1 = nice-to-have/domain term.
Only concrete, matchable terms (languages, frameworks, tools, methods, certifications, domain nouns) -- no soft skills like "communication" or "team player", no company name.""",
        max_tokens=4000)
    out = []
    for k in v if isinstance(v, list) else []:
        if isinstance(k, dict) and k.get("kw"):
            out.append({"kw": str(k["kw"]), "weight": int(k.get("weight") or 1),
                        "alts": [str(a) for a in k.get("alts") or []]})
    return out


def _variants(term):
    """'LLMs' / 'LLM' / 'data pipeline' / 'data-pipeline' are the same keyword to a recruiter."""
    t = term.lower().strip()
    out = {t, t.replace("-", " "), t.replace(" ", "-")}
    for v in list(out):
        if v.endswith("es") and len(v) > 4:
            out.add(v[:-2])
        if v.endswith("s") and len(v) > 3:
            out.add(v[:-1])
        else:
            out.add(v + "s")
    return {v for v in out if v}


def _has(text_lc, term):
    for v in _variants(term):
        if re.search(r"(?<![a-z0-9])" + re.escape(v) + r"(?![a-z0-9])", text_lc):
            return True
    return False


# A recruiter (and most ATS synonym tables) treats these as the same thing; the
# right-hand terms are added to the text when the left-hand pattern is in it.
EQUIVALENTS = [
    (r"\bb\.?tech\b|\bbachelor", "bachelor's degree, bachelors degree, bachelor degree, undergraduate degree, BSc, BE"),
    (r"\bm\.?eng\b|\bmaster", "master's degree, masters degree, postgraduate degree, MSc"),
    (r"\bproject manager\b", "project management"),
    (r"website development|\breact\b|next\.js", "web development, web applications, frontend development"),
    (r"node\.js|\bexpress\b|nestjs|\bphp\b|postgresql", "backend development, server-side development, APIs"),
    (r"github", "git, version control"),
    (r"rest api", "REST APIs, API integration"),
    (r"postgresql|mysql", "SQL, relational databases"),
    (r"llm integration|ai agents", "generative AI, LLMs"),
    (r"mechanical engineering", "engineering degree"),
]


def expand_equivalents(text):
    lc = text.lower()
    return text + "\n" + ", ".join(eq for pat, eq in EQUIVALENTS if re.search(pat, lc))


def ats_score(text, keywords):
    """Weighted % of keywords present in text (with equivalents), plus the missing ones."""
    lc = expand_equivalents(text).lower()
    total = sum(k["weight"] for k in keywords) or 1
    got, missing = 0, []
    for k in keywords:
        if any(_has(lc, t) for t in [k["kw"]] + k["alts"]):
            got += k["weight"]
        else:
            missing.append(k)
    return round(100 * got / total), missing


# ---------------------------------------------------------------- tailoring

def _tech_terms(text):
    """Tokens that look like named technologies or products (TypeScript, F5-TTS,
    Node.js, C++, LoRA, Kubernetes, Postman...) -- a rewrite may not introduce
    ones the CV doesn't have. Hyphenated compounds are judged per part, so
    'AI-driven' passes when 'AI' does."""
    terms = set()
    for sentence in re.split(r"(?<=[.!?;:])\s+|\n", text):
        for i, tok in enumerate(re.findall(r"[A-Za-z0-9][A-Za-z0-9.+#/&-]*", sentence)):
            tok = tok.strip(".,;:/&-")
            for part in (re.split(r"[-/]", tok) if re.search(r"[-/]", tok) else [tok]):
                if len(part) < 2:
                    continue
                if (any(c.isupper() for c in part[1:]) or (part.isupper() and part.isalpha())
                        or re.search(r"[A-Za-z][0-9]|[0-9][A-Za-z]|[+#]|\.[a-z]", part)
                        or (i > 0 and part[0].isupper())):  # capitalised mid-sentence: a name
                    terms.add(part.lower())
    return terms


def _vocab(profile):
    """Every word already in the CV, so capitalising one of them isn't 'new'."""
    return {w.lower() for w in re.findall(r"[A-Za-z0-9][A-Za-z0-9.+#&]*", profile_text(profile))}


def _numbers(text):
    text = re.sub(r"(?<=\d),(?=\d{3}\b)", "", text)  # 9,000 == 9000
    return set(re.findall(r"\d+(?:[.,]\d+)?", text))


def tailor(llm, profile, job, keywords, missing):
    """Two smaller AI calls -- headline/summary/skills/projects, then the roles' bullets -- so each
    fits the free models' request limits and neither reply runs out of room."""
    present = [k["kw"] for k in keywords if k not in missing]
    absent = [k["kw"] for k in missing]
    top, roles = _tailor_top(llm, profile, job, present, absent), _tailor_roles(llm, profile, job, present, absent)
    v = dict(top) if isinstance(top, dict) else {}
    v["work_experience"] = roles.get("work_experience") if isinstance(roles, dict) else None
    return _validate(v, profile, job, missing)


def _job_brief(job, present, absent, chars):
    return f"""JOB: {job['title']} at {job['company']}
Description: {(job['description'] or '')[:chars]}

KEYWORDS THE CANDIDATE GENUINELY HAS (use the job's exact wording for these where natural): {json.dumps(present)}
KEYWORDS THE CANDIDATE LACKS (do NOT claim or insert these): {json.dumps(absent)}"""


def _tailor_top(llm, profile, job, present, absent):
    pool = portfolio.skill_pool(profile)
    picks = portfolio.relevant_projects(job, limit=3)
    roles = [{k: r.get(k) for k in ("title", "company", "start", "end")} for r in profile["work_experience"]]
    return llm.chat_json(TRUTH_RULES, f"""Tailor the top of this CV for the job below so that it scores well in an ATS keyword match and reads as a strong, specific fit -- WITHOUT adding any fact not in the profile.

{_job_brief(job, present, absent, 3500)}

CANDIDATE PROFILE
{json.dumps(dict({k: profile[k] for k in ('headline', 'summary', 'skill_groups', 'education')}, work_experience=roles), separators=(',', ':'))}

VERIFIED SKILL POOL (every one is underpinned by a portfolio project or stated by the candidate; the skills section may use ONLY these, spelled exactly as here):
{json.dumps(pool)}

PORTFOLIO PROJECTS (the candidate's own work, most relevant to this job first)
{chr(10).join(portfolio.project_line(p, cap=300) for p in picks)}

Return a JSON object:
- "headline": a short headline (<= 12 words) aligned to the job title, true to the profile and portfolio.
- "summary": 3-4 sentences tailored to this job, only facts from the profile and portfolio, using the job's terminology for skills the candidate has. Concrete, no filler ("empowerment", "passionate", "synergy", "data-driven insights").
- "skill_groups": 4-6 groups (short names you choose, e.g. "Languages", "Backend & APIs", "AI & LLMs", "Data", "Quality & Process") of items taken ONLY from the verified skill pool, the ones most relevant to this job first, 4-10 items per group.
- "projects": the 2-3 portfolio projects above that best match this job, each {{"title": "<exact project title>", "line": "<one sentence, max 35 words: what was built (with its real stack) and the outcome exactly as the project's Outcome states it -- no vague impact claims like 'significant efficiency gains' unless the project says so>"}}.""",
        temperature=0.2, max_tokens=2500)


def _tailor_roles(llm, profile, job, present, absent):
    bullets = "\n".join(f"{r['company']} ({r['title']}):" + "".join(f"\n  [{i}] {b}" for i, b in enumerate(r["highlights"]))
                        for r in profile["work_experience"])
    return llm.chat_json(TRUTH_RULES, f"""Reword this candidate's work-experience bullets for the job below so they mirror its vocabulary for an ATS keyword match -- WITHOUT adding any fact.

{_job_brief(job, present, absent, 3000)}

ROLES AND THEIR NUMBERED BULLETS
{bullets}

Return a JSON object {{"work_experience": [...]}} with EVERY role above, one entry each: {{"company": "<exact company>", "bullets": [{{"i": <the bullet's number>, "text": "<the bullet lightly reworded to mirror the job's vocabulary>"}}, ...]}} with ALL of that role's bullets, most relevant to this job first. Keep every number, metric, tool and claim exactly as in the original; do not merge, add or drop bullets.""",
        temperature=0.2, max_tokens=3000)



def _validate(v, profile, job, missing=None):
    """Enforce the no-new-facts rule; anything that fails reverts to the original.
    Naming the hiring company or the role's title isn't a new fact."""
    job_words = {w.lower() for w in re.findall(r"[A-Za-z0-9][A-Za-z0-9.+#&]*", f"{job['company']} {job['title']}")}
    # A capitalised word is only a "name" if it is one: words the job ad writes in lower case
    # ("operations", "specialist") are ordinary vocabulary in a Title Case headline. Keywords the
    # candidate lacks stay banned, whatever their case.
    job_words |= {"expertise", "expert", "specialist", "experienced", "focused", "builder", "background", "hands-on",
                  "proven", "skilled", "professional", "practitioner", "track", "record", "delivery", "solutions"}
    lacking = {w.lower() for k in (missing or []) for t in [k["kw"]] + k["alts"] for w in re.findall(r"[A-Za-z0-9]+", t)}
    job_words |= {w for w in re.findall(r"(?<![A-Za-z0-9])[a-z][a-z-]{2,}", job.get("description") or "")} - lacking
    allowed_terms = (_tech_terms(portfolio.candidate_text(profile, profile_text(profile))) | _vocab(profile) | job_words
                     | {s.lower() for s in portfolio.skill_pool(profile)}) | {"ai", "ml", "llm", "llms", "api", "apis", "ui", "ux", "r&d", "sop",
                                                          "sops", "crm", "crms", "it", "uk", "us", "gbp", "kpi", "kpis"}
    notes = []
    out = {"headline": profile["headline"], "summary": profile["summary"],
           "skill_groups": profile["skill_groups"], "work_experience": profile["work_experience"], "projects": []}

    known_numbers = _numbers(portfolio.candidate_text(profile, profile_text(profile)))
    for field in ("headline", "summary"):
        text = str(v.get(field) or "")
        bad = (_tech_terms(text) - allowed_terms) | (_numbers(text) - known_numbers)
        if text and not bad:
            out[field] = text
        elif text:
            notes.append(f"{field} kept original (introduced: {sorted(bad)[:5]})")

    pool = {s.lower(): s for s in portfolio.skill_pool(profile)}
    groups, kept = [], 0
    for g in v.get("skill_groups") or []:
        if not isinstance(g, dict) or not g.get("name"):
            continue
        items = [pool[str(i).lower()] for i in g.get("items") or [] if str(i).lower() in pool]
        kept += len(items)
        if items and not (_tech_terms(str(g["name"])) - allowed_terms):
            groups.append({"name": str(g["name"])[:40], "items": items[:10]})
    if groups and kept >= 8:
        out["skill_groups"] = groups[:6]
    else:
        notes.append("skill groups kept original")

    by_title = {p["title"].lower(): p for p in portfolio.projects()}
    out["projects"] = []
    for pr in v.get("projects") or []:
        src = by_title.get(str((pr or {}).get("title", "")).strip().lower()) if isinstance(pr, dict) else None
        line = str((pr or {}).get("line") or "") if isinstance(pr, dict) else ""
        if not src or not line:
            continue
        src_text = portfolio.project_line(src)
        bad = (_numbers(line) - _numbers(src_text)) | (_tech_terms(line) - allowed_terms - _tech_terms(src_text))
        out["projects"].append({"title": src["title"], "years": src["years"], "repo": src.get("repo"),
                                "line": line if not bad else src.get("oneLiner", "")})
        if bad:
            notes.append(f"project '{src['title']}' line used the site's one-liner (introduced: {sorted(bad)[:4]})")
    out["projects"] = out["projects"][:3]

    by_company = {str(r.get("company", "")).strip().lower(): r for r in v.get("work_experience") or [] if isinstance(r, dict)}
    fixed = []
    for orig in profile["work_experience"]:
        hl, n = orig["highlights"], len(orig["highlights"])
        new, used, bad = [], set(), 0
        for b in (by_company.get(orig["company"].strip().lower()) or {}).get("bullets") or []:
            i = b.get("i") if isinstance(b, dict) else None
            if not isinstance(i, int) or not 0 <= i < n or i in used:
                continue
            text = str(b.get("text") or "").strip()
            used.add(i)
            if text and not ((_numbers(text) - _numbers(hl[i])) | (_tech_terms(text) - allowed_terms)):
                new.append(text)
            else:
                new.append(hl[i])  # this bullet keeps its own wording; the others still change
                bad += 1
        if not used:
            fixed.append(orig)
            notes.append(f"{orig['company']}: kept original bullets")
            continue
        new += [hl[i] for i in range(n) if i not in used]  # any the reply left out, in their original order
        if bad:
            notes.append(f"{orig['company']}: {bad} bullet(s) kept original wording")
        fixed.append(dict(orig, highlights=new))
    out["work_experience"] = fixed
    return out, notes


def add_verified_skills(profile, t, keywords):
    """Job keywords the candidate verifiably has (CV skills, portfolio skill tags, skills they
    added on the dashboard) but the tailored CV doesn't show yet go into its skills section,
    spelled as in the verified pool. Keywords outside the pool are never added."""
    _, missing = ats_score(tailored_text(profile, t), keywords)
    shown = {i.lower() for g in t["skill_groups"] for i in g["items"]}
    add = []
    for k in sorted(missing, key=lambda k: -k["weight"]):
        for item in portfolio.skill_pool(profile):
            if item.lower() not in shown and any(_has(item.lower(), x) for x in [k["kw"]] + k["alts"]):
                add.append(item)
                shown.add(item.lower())
                break
    if not add:
        return t, []
    groups = [dict(g, items=list(g["items"])) for g in t["skill_groups"]]
    if len(groups) < 6:
        groups.append({"name": "Also relevant", "items": add[:10]})
    else:
        groups[-1]["items"] = (groups[-1]["items"] + add)[:14]
    return dict(t, skill_groups=groups), add[:10]


def tailored_text(profile, t):
    p = dict(profile)
    p.update({k: t[k] for k in ("headline", "summary", "skill_groups", "work_experience")})
    return profile_text(p) + "\n" + "\n".join(f"{x['title']}: {x['line']}" for x in t.get("projects") or [])


def cover_letter(llm, profile, job, keywords, missing):
    """Generate, then check the letter doesn't claim skills the CV lacks: one
    regeneration naming the offenders, then any sentence still claiming one is cut."""
    cv_lc = expand_equivalents(portfolio.candidate_text(profile, profile_text(profile))).lower()
    banned = [k for k in missing if not any(_has(cv_lc, t) for t in [k["kw"]] + k["alts"])]
    extra_rule = ""
    for attempt in range(2):
        text = _draft_letter(llm, profile, job, keywords, missing, extra_rule)
        bad = [k["kw"] for k in banned if any(_has(text.lower(), t) for t in [k["kw"]] + k["alts"])]
        if not bad:
            return text
        print(f"[letter] claims not in CV: {bad[:6]}" + ("; regenerating" if attempt == 0 else "; cutting those sentences"))
        extra_rule = f"\nThe previous draft wrongly claimed: {', '.join(bad)}. The candidate does NOT have these -- do not mention them at all."
    paragraphs = []
    for para in text.split("\n"):
        sentences = re.split(r"(?<=[.!?])\s+", para)
        paragraphs.append(" ".join(x for x in sentences if not any(_has(x.lower(), b) for b in bad)))
    return "\n".join(paragraphs)


def availability(job):
    """(CV header phrase, cover-letter instruction) for where this job is done."""
    from . import candidate
    from .screen import work_setting  # screen imports this module
    where = f"{candidate.home_city()}, {candidate.home_country()}" if candidate.home_city() else candidate.the(candidate.home_country())
    country = candidate.the(job["job_country"]) if job.get("job_country") else "the job's country"
    return {
        "remote": ("Open to remote work", f"mention working remotely from {where}"),
        "home": (f"Willing to relocate within {country}" if job.get("job_country") else "Open to on-site and hybrid work",
                 f"mention being based in {where} and ready to work from the role's office in {country} (relocating if needed)"),
        "abroad": ("Open to relocation", "mention being ready to relocate for the role (the candidate would need the employer's visa sponsorship)"),
    }[work_setting(job)]


def _draft_letter(llm, profile, job, keywords, missing, extra_rule):
    present = [k["kw"] for k in keywords if k not in missing][:12]
    return llm.chat(TRUTH_RULES + extra_rule, f"""Write a cover letter for {profile['personal']['full_name']} applying to "{job['title']}" at {job['company']}.

Rules: 220-320 words, 3-4 short paragraphs, plain text, no placeholders, no address block, no date, no subject line. Open with why this role/company specifically (use details from the description), then 2-3 concrete achievements from the profile or portfolio projects that match the job's needs (naturally using these terms the candidate has: {', '.join(present)}), {availability(job)[1]}, and close briefly. Sign off with "Best regards," and the candidate's name. Do not claim anything the profile doesn't state; don't apologise for missing skills.

JOB DESCRIPTION
{job['description'][:5000]}

CANDIDATE PROFILE
{json.dumps({k: profile[k] for k in ('summary', 'skill_groups', 'work_experience', 'education', 'portfolio')}, separators=(',', ':'))}

PORTFOLIO PROJECTS (the candidate's own work; cite the most relevant one or two by name as evidence)
{chr(10).join(portfolio.project_line(p) for p in portfolio.relevant_projects(job, limit=3))}""",
        temperature=0.4, max_tokens=4000)


# ---------------------------------------------------------------- PDF text helpers

UNICODE_REPLACEMENTS = {
    # Dashes/hyphens (LLM output regularly uses whichever of these, not just em/en dash)
    "‐": "-", "‑": "-", "‒": "-", "–": "-",
    "—": "-", "―": "-", "−": "-",
    # Quotes
    "‘": "'", "’": "'", "‚": "'", "‛": "'",
    "“": '"', "”": '"', "„": '"', "‟": '"',
    # Spaces
    " ": " ", " ": " ", " ": " ", "​": "",
    # Misc
    "…": "...", "•": "-", "●": "-", "▪": "-",
    "£": "GBP ", "€": "EUR ", "°": " deg",
}

MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def clean(text):
    # fpdf2's built-in core fonts (Helvetica etc.) have incomplete glyph-width
    # metrics for some characters that are technically valid latin-1 (e.g. £),
    # which corrupts its line-wrapping math rather than just misrendering --
    # so this stays strictly ASCII rather than the wider latin-1 range.
    for src, dst in UNICODE_REPLACEMENTS.items():
        text = text.replace(src, dst)
    # NFKD splits accented letters into base + combining mark (e.g. e + ´),
    # so dropping non-ascii bytes below still leaves a plain "e" rather than
    # nothing at all.
    text = unicodedata.normalize("NFKD", text)
    # Anything still non-ascii at this point (rare) is silently dropped rather
    # than shown as "?" -- a missing character is far less visible/ugly on a
    # resume than a stray question mark.
    return text.encode("ascii", errors="ignore").decode("ascii")


def format_date(value):
    if value.lower() == "present":
        return "Present"
    m = re.fullmatch(r"(\d{4})-(\d{2})", value)
    if not m:
        return value
    year, month = m.groups()
    return f"{MONTHS[int(month) - 1]} {year}"


# ---------------------------------------------------------------- PDF (ATS-friendly)

class _PDF(FPDF):
    pass


def render_cv(profile, t, path):
    """Single column, standard headings, real selectable text, core fonts, no
    tables/columns/images/icons -- the layout ATS parsers read most reliably."""
    p = profile["personal"]
    pdf = _PDF(format="A4", unit="mm")
    pdf.set_title(f"{p['full_name']} - CV")
    pdf.set_author(p["full_name"])
    pdf.set_auto_page_break(auto=True, margin=12)
    pdf.set_margins(16, 12, 16)
    pdf.add_page()
    w = pdf.w - pdf.l_margin - pdf.r_margin

    pdf.set_font("Helvetica", "B", 18)
    pdf.cell(w, 8, clean(p["full_name"]), align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 10.5)
    pdf.cell(w, 5.5, clean(t["headline"]), align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 9.5)
    pdf.cell(w, 5, clean(f"{p['email']}  |  {p['phone']}  |  {p['location']}  |  {t.get('_availability') or 'Open to remote work'}"),
             align="C", new_x="LMARGIN", new_y="NEXT")
    links = [x.replace("https://", "").replace("www.", "").rstrip("/") for x in (p.get("linkedin"), p.get("github"), p.get("website")) if x]
    pdf.cell(w, 5, clean("  |  ".join(links)), align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)

    def section(title):
        pdf.ln(1.5)
        pdf.set_font("Helvetica", "B", 11)
        pdf.cell(w, 6, title.upper(), new_x="LMARGIN", new_y="NEXT")
        y = pdf.get_y()
        pdf.set_draw_color(120, 120, 120)
        pdf.line(pdf.l_margin, y, pdf.l_margin + w, y)
        pdf.ln(1.2)

    def line_lr(left, right, style="B", size=10.5):
        pdf.set_font("Helvetica", style, size)
        rw = pdf.get_string_width(clean(right)) + 2
        pdf.cell(w - rw, 5.5, clean(left), new_x="RIGHT", new_y="TOP")
        pdf.set_font("Helvetica", "", 9.5)
        pdf.cell(rw, 5.5, clean(right), align="R", new_x="LMARGIN", new_y="NEXT")

    section("Professional Summary")
    pdf.set_font("Helvetica", "", 9.8)
    pdf.multi_cell(w, 4.8, clean(t["summary"]), new_x="LMARGIN", new_y="NEXT")

    section("Technical Skills")
    for g in t["skill_groups"]:
        pdf.set_font("Helvetica", "B", 9.8)
        label = clean(g["name"]) + ": "
        pdf.write(4.8, label)
        pdf.set_font("Helvetica", "", 9.8)
        pdf.write(4.8, clean(", ".join(g["items"])))
        pdf.ln(5.2)

    section("Work Experience")
    for i, r in enumerate(t["work_experience"]):
        if i:
            pdf.ln(1.5)
        line_lr(r["title"], f"{format_date(r['start'])} - {format_date(r['end'])}")
        line_lr(r["company"], r["location"], style="I", size=10)
        pdf.set_font("Helvetica", "", 9.8)
        for h in r["highlights"]:
            x = pdf.l_margin
            pdf.set_x(x)
            pdf.cell(4, 4.8, "-", new_x="RIGHT", new_y="TOP")
            pdf.multi_cell(w - 4, 4.8, clean(h), new_x="LMARGIN", new_y="NEXT")

    if t.get("projects"):
        section("Selected Projects")
        for i, pr in enumerate(t["projects"]):
            if i:
                pdf.ln(0.8)
            line_lr(pr["title"], pr["years"], size=10)
            pdf.set_font("Helvetica", "", 9.8)
            text = pr["line"] + (f" ({pr['repo'].replace('https://', '')})" if pr.get("repo") else "")
            pdf.multi_cell(w, 4.8, clean(text), align="L", new_x="LMARGIN", new_y="NEXT")

    section("Education")
    for e in profile["education"]:
        grade = f", {e['grade']}" if e.get("grade") else ""
        line_lr(f"{e['degree']}{grade}", f"{format_date(e['start'])} - {format_date(e['end'])}")
        pdf.set_font("Helvetica", "", 9.8)
        pdf.cell(w, 5, clean(f"{e['institution']}, {e['location']}"), new_x="LMARGIN", new_y="NEXT")

    if profile.get("portfolio"):
        section("Portfolio")
        pdf.set_font("Helvetica", "", 9.8)
        pdf.multi_cell(w, 4.8, clean(profile["portfolio"]), new_x="LMARGIN", new_y="NEXT")

    pdf.output(path)
    return pdf.pages_count


def render_letter(profile, job, text, path):
    p = profile["personal"]
    pdf = FPDF(format="A4", unit="mm")
    pdf.set_title(f"{p['full_name']} - Cover Letter - {job['company']}")
    pdf.set_margins(22, 20, 22)
    pdf.add_page()
    w = pdf.w - 44
    pdf.set_font("Helvetica", "B", 14)
    pdf.cell(w, 7, clean(p["full_name"]), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 9.5)
    pdf.cell(w, 5, clean(f"{p['email']}  |  {p['phone']}  |  {p['location']}"), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(6)
    pdf.set_font("Helvetica", "", 10.5)
    pdf.cell(w, 6, clean(f"Re: {job['title']} - {job['company']}"), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(3)
    pdf.multi_cell(w, 5.4, clean(text), new_x="LMARGIN", new_y="NEXT")
    pdf.output(path)


# ---------------------------------------------------------------- orchestration

def build(llm, profile, job):
    """Create CV + cover letter for a job. Returns a dict of paths/scores/notes."""
    out_dir = os.path.join(APPS_DIR, slugify(f"{job['company']}-{job['title']}-{job['ats_job_id']}", 90))
    os.makedirs(out_dir, exist_ok=True)
    keywords = json.loads(job["keywords_json"]) if job.get("keywords_json") else extract_keywords(llm, job)
    before, missing_before = ats_score(profile_text(profile), keywords)
    # What the candidate lacks is judged against CV + portfolio, not the CV alone.
    _, missing_truly = ats_score(portfolio.candidate_text(profile, profile_text(profile)), keywords)
    t, notes = tailor(llm, profile, job, keywords, missing_truly)
    t, added = add_verified_skills(profile, t, keywords)
    if added:
        notes.append(f"skills section: added {added}")
    after, missing_after = ats_score(tailored_text(profile, t), keywords)
    if after < before:  # tailoring should never make the match worse
        t = {k: profile[k] for k in ("headline", "summary", "skill_groups", "work_experience")}
        t["projects"] = []
        after, missing_after = before, missing_before
        notes.append("tailored version scored lower; used original CV content")

    name = profile["personal"]["full_name"].replace(" ", "_")
    cv_path = os.path.join(out_dir, f"{name}_CV.pdf")
    pages = render_cv(profile, dict(t, _availability=availability(job)[0]), cv_path)
    letter = cover_letter(llm, profile, job, keywords, missing_after)
    cl_txt = os.path.join(out_dir, "cover_letter.txt")
    with open(cl_txt, "w") as f:
        f.write(letter)
    cl_pdf = os.path.join(out_dir, f"{name}_Cover_Letter.pdf")
    render_letter(profile, job, letter, cl_pdf)
    meta = {"ats_before": before, "ats_after": after, "pages": pages,
            "missing_keywords": [k["kw"] for k in missing_after], "keywords": keywords, "notes": notes}
    with open(os.path.join(out_dir, "ats_report.json"), "w") as f:
        json.dump(meta, f, indent=2)
    meta.update({"dir": out_dir, "cv_pdf": cv_path, "cover_letter_pdf": cl_pdf, "cover_letter_text": letter,
                 "tailored": t})
    return meta
