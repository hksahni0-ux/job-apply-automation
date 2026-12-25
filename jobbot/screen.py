"""Two-stage screening: a free regex prefilter on title/location, then an LLM
judgment of (a) whether the candidate can take the job where it is -- remote
and open to where they live, on-site/hybrid in a country they can already work
in ("home"), or on-site/hybrid abroad unless the posting rules out visa
sponsorship (settings "job_types") -- and (b) how well the CV fits it. Only
jobs passing both get queued. New jobs are screened best-first: remote and
home before abroad, then by how many of the candidate's skills the posting
mentions. Where the candidate lives and may work comes from jobbot/candidate.py."""
import concurrent.futures as cf
import json
import re

from . import candidate, context, db, materials, portfolio

REMOTE_WORDS = re.compile(r"\b(remote|home[- ]based|work from home|wfh|distributed|fully[- ]remote|anywhere)\b", re.I)
# A country/region named in the title ("... (Spain)", "... - US Shift" aside) means a local hire.
TITLE_REGION = re.compile(
    r"\b(united states|usa|u\.s\.|us|canada|toronto|vancouver|united kingdom|uk|london|ireland|dublin|"
    r"netherlands|amsterdam|spain|madrid|barcelona|germany|berlin|munich|france|paris|poland|portugal|lisbon|"
    r"italy|sweden|switzerland|austria|belgium|denmark|norway|finland|israel|mexico|brazil|argentina|colombia|"
    r"latam|emea|europe|dach|nordics|americas|north america|japan|tokyo|korea|australia|new zealand|singapore|"
    r"philippines|vietnam|indonesia|uae|dubai|saudi|south africa|nigeria|kenya|egypt|turkey)\b", re.I)
SPONSOR_YES = re.compile(r"visa sponsorship (is )?(available|provided|offered)|(we|will|can|able to) (provide |offer )?sponsor|"
                         r"sponsorship (is )?(available|provided|offered)|relocation (support|assistance|package|bonus)|"
                         r"help (you )?relocate|relocation and visa|visa support", re.I)
SPONSOR_NO = re.compile(r"(no|not|unable to|cannot|can.?t|won.?t|do not|does not) (offer |provide )?(visa )?sponsor|"
                        r"without (the need for )?(visa )?sponsorship|must (already )?(have|hold) (the )?right to work|"
                        r"sponsorship (is )?not (available|provided|offered)", re.I)


def _age_days(posted):
    """Days since a posting date (ISO string or epoch ms); 0 when unknown."""
    from datetime import datetime, timezone
    if not posted:
        return 0
    try:
        p = str(posted)
        dt = (datetime.fromtimestamp(int(p) / 1000, timezone.utc) if p.isdigit()
              else datetime.fromisoformat(p.replace("Z", "+00:00")))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - dt).days
    except (ValueError, OverflowError):
        return 0


def job_types(settings):
    """Which jobs the candidate takes: remote (open to where they live), on-site/
    hybrid at home (a country they can work in; the key keeps its old name),
    on-site/hybrid abroad unless the posting rules out visa sponsorship."""
    jt = {"remote": True, "onsite_hybrid_in_india": False, "onsite_hybrid_abroad_with_sponsorship": False}
    if settings.get("accept_non_remote_in_india"):  # the older single switch
        jt["onsite_hybrid_in_india"] = True
    jt.update(settings.get("job_types") or {})
    return jt


def work_setting(job):
    """'remote' | 'home' (on-site/hybrid in a country the candidate can work in)
    | 'abroad' (on-site/hybrid elsewhere): from the screening verdict when there
    is one, else the location text."""
    mode, country = (job.get("work_mode") or "").lower(), job.get("job_country") or ""
    if mode == "remote":
        return "remote"
    if mode in ("onsite", "hybrid"):
        if country and country.lower() not in ("any", "unclear"):
            return "home" if candidate.in_work_country(country) else "abroad"
        return "home" if candidate.home_ok().search(job.get("location") or "") else "abroad"
    loc = f"{job.get('location') or ''} {job.get('workplace') or ''}"
    if REMOTE_WORDS.search(loc) or (job.get("workplace") or "").lower() == "remote":
        return "remote"
    return "home" if candidate.home_ok().search(loc) else "abroad"


_COMPANY_SUFFIX = re.compile(r"\b(inc|llc|ltd|limited|gmbh|ag|plc|corp|corporation|co|company|group|holdings?|"
                             r"pvt|private|sa|bv|ab|oy|as|srl|technologies|technology)\b\.?", re.I)


def _company_key(name):
    """'Acme Holdings, Inc.' and 'acme' both -> 'acme' (for matching chosen companies)."""
    return re.sub(r"[^a-z0-9]", "", _COMPANY_SUFFIX.sub("", (name or "").lower()))


LOCATION_FILLER = re.compile(r"\b(remote|home|based|first|only|friendly|hybrid|in|the|or|and|of|ok|from|work)\b|[^a-z]", re.I)


def prefilter(job, settings, queued=False):
    """Return None if the job should go to LLM screening, else the reason it's filtered."""
    title = job["title"]
    prefs = settings.get("prefs") or {}
    low = lambda xs: [str(x).strip().lower() for x in xs or [] if str(x).strip()]
    if any(c in (job.get("company") or "").lower() or c == (job.get("token") or "").lower()
           for c in low(prefs.get("exclude_companies"))):
        return "company excluded in your preferences"
    only = [_company_key(c) for c in prefs.get("only_companies") or [] if _company_key(c)]
    if only:
        names = {_company_key(job.get("company")), _company_key(job.get("token"))} - {""}
        if not job.get("company"):  # a stub listing (details fetched later): its title words include the company
            names.add(_company_key(job.get("title")))
        if not any(o in n or n in o for o in only for n in names if min(len(o), len(n)) >= 3):
            return "not one of the companies you chose"
    if any(re.search(rf"\b{re.escape(k)}\b", title, re.I) for k in low(prefs.get("exclude_keywords"))):
        return "title has a keyword you excluded"
    days = prefs.get("posted_within_days")
    if days and not queued and _age_days(job.get("posted_at")) > int(days):
        return f"posted more than {days} days ago"
    if prefs.get("min_salary_usd"):
        from .answers import posted_salary_top  # answers imports this module's helpers lazily too
        top = posted_salary_top(job.get("description") or "").get("USD")
        if top and top < int(prefs["min_salary_usd"]):
            return f"posted salary up to ${top:,}, below your minimum"
    words = set(re.findall(r"[a-z0-9+#]+", title.lower()))
    # A wanted title matches when all its words are in the job title, in any order
    # ("data analyst" matches "Analyst, Data & Insights").
    wanted = any(set(re.findall(r"[a-z0-9+#]+", k)) <= words for k in low(prefs.get("include_keywords")))
    if not wanted and not re.search(settings["title_include_regex"], title, re.I):
        return "title not in target role families"
    if re.search(settings["title_exclude_regex"], title, re.I):
        return "seniority/title excluded"
    home_ok = candidate.home_ok()
    m = TITLE_REGION.search(title)
    if m and not home_ok.search(title) and not re.search(r"\b(us|uk|eu|emea|americas) (shift|hours|time ?zone)", title, re.I):
        return f"title restricted to {m.group(0)}"
    loc = f"{job['location']} {job.get('workplace') or ''}"
    if home_ok.search(loc):
        return None
    is_remote = bool(REMOTE_WORDS.search(loc)) or (job.get("workplace") or "").lower() == "remote"
    if not is_remote:
        desc = job.get("description") or ""
        if job_types(settings)["onsite_hybrid_abroad_with_sponsorship"]:
            if not SPONSOR_NO.search(desc):
                return None  # on-site abroad and sponsorship not ruled out: the LLM decides
            return f"not remote, not in {candidate.home_country()}; the posting rules out visa sponsorship"
        return f"not remote and not in {candidate.home_country()}"
    leftover = LOCATION_FILLER.sub("", loc)
    if len(leftover) >= 3:
        return f"remote but restricted to: {job['location'][:80]}"
    return None  # remote with no stated restriction -- the LLM reads the description to decide


SCREEN_SYSTEM = (
    "You screen job postings for one specific candidate. Be strict and realistic, like an experienced "
    "recruiter: you are protecting the candidate's reputation, so a mass of low-probability applications "
    "is worse than a few strong ones. Judge only from the posting and the candidate profile given."
)


def _screen_prompt(job, profile, settings):
    jt = job_types(settings)
    home = candidate.home_country()
    wants = [f"fully remote roles open to people living in {home}"]
    if jt["onsite_hybrid_in_india"]:
        wants.append("on-site or hybrid roles in a country they can already work in (willing to relocate within it)")
    if jt["onsite_hybrid_abroad_with_sponsorship"]:
        wants.append("on-site or hybrid roles in other countries, needing the employer to sponsor the work visa")
    calibration = context.facts().get("screen_calibration")
    return f"""CANDIDATE ({candidate.describe()}; wants: {'; '.join(wants)}):
{f"CALIBRATION: {calibration}" + chr(10) if calibration else ""}Judge seniority and years of experience from the dates in the work history below.
Headline: {profile['headline']}
Summary: {profile['summary']}
Skills: {json.dumps(profile['skill_groups'])}
Verified skills: {', '.join(portfolio.skill_pool(profile))}
Portfolio projects: {'; '.join(f"{p['title']} ({', '.join(p['skills'][:5])})" for p in portfolio.projects())}
Experience: {json.dumps([{k: r[k] for k in ('title', 'company', 'start', 'end', 'highlights')} for r in profile['work_experience']])}
Education: {json.dumps(profile['education'])}
Languages: {', '.join(profile.get('languages_spoken', []))}

JOB
Company: {job['company']}
Title: {job['title']}
Location field: {job['location']}  Workplace type: {job.get('workplace') or 'not stated'}
Description: {job['description'][:6000]}

Return a JSON object with exactly these keys:
- "work_mode": "remote" if the role can be done fully remotely, "hybrid" or "onsite" if office presence is required, "unclear" otherwise.
- "remote": "yes" if work_mode is remote, "no" if onsite/hybrid, "unclear" otherwise.
- "job_country": the country the candidate would have to work in for an onsite/hybrid role (e.g. "India", "Germany"); "any" for remote roles.
- "eligible": for a REMOTE role: "yes" only if someone living in {home} can be hired for it ({home}, a region containing it, or worldwide listed, or the company explicitly hires in {home} or "anywhere"); "no" if it is restricted to other countries/regions, requires a work permit or time-zone presence that excludes {home}, or requires residence elsewhere; "unclear" if the posting doesn't say. For an onsite/hybrid role: "yes" if it is in a country the candidate can already work in, "no" otherwise.
- "employment_type": one of "full-time", "part-time", "contract", "internship", "temporary" (full-time if the posting doesn't say).
- "seniority": one of "entry", "mid", "senior", "lead", "executive" -- the level the role is pitched at.
- "visa_sponsorship": for an onsite/hybrid role in a country the candidate can't already work in: "yes" if the posting says the employer sponsors visas or supports relocation of international hires, "no" if it rules that out (no sponsorship, must already have the right to work there, citizens/permanent residents only, security clearance), "unclear" if it doesn't say. "n/a" for remote roles and roles in countries they can already work in.
- "fit_score": integer 0-100 = realistic probability-weighted fit for THIS candidate getting an interview. Hard requirements the candidate clearly lacks (e.g. years in a specific stack, a language like French/Japanese, a security clearance, a specific degree, people-management experience) must pull the score below 50. Rough guide: 80+ strong match, 65-79 plausible, below 65 not worth applying.
- "role_family": a short label for the kind of role (e.g. "software engineering", "data/analytics", "nursing", "sales").
- "reason": one sentence on the main reason for the score."""


def screen_one(llm, job, profile, settings):
    try:
        v = llm.chat_json(SCREEN_SYSTEM, _screen_prompt(job, profile, settings), max_tokens=4000)
    except Exception as e:  # noqa: BLE001
        return job, None, f"LLM error: {e.__class__.__name__}: {str(e)[:100]}"
    return job, v, None


def verdict_status(v, settings):
    score = int(v.get("fit_score") or 0)
    jt = job_types(settings)
    mode = (v.get("work_mode") or ("remote" if v.get("remote") == "yes" else "unclear")).lower()
    at_home = candidate.in_work_country(str(v.get("job_country") or ""))
    eligible = v.get("eligible", v.get("india_eligible"))
    home = candidate.home_country()
    if mode == "remote":
        if not jt["remote"]:
            return "rejected", "remote (only on-site/hybrid roles wanted)"
        if eligible == "no":
            return "rejected", f"remote but not open to candidates in {home}"
        if eligible == "unclear" and not settings.get("allow_unclear_eligibility", False):
            return "rejected", f"remote; eligibility for {home} unclear"
    prefs = settings.get("prefs") or {}
    modes = set(prefs.get("work_modes") or [])
    if modes and mode in ("remote", "hybrid", "onsite") and mode not in modes:
        return "rejected", f"{mode} (not in your work modes)"
    types = set(prefs.get("employment_types") or [])
    if types and v.get("employment_type") and v["employment_type"] not in types:
        return "rejected", f"{v['employment_type']} (not in your job types)"
    levels = set(prefs.get("seniority") or [])
    if levels and v.get("seniority") and v["seniority"] not in levels:
        return "rejected", f"{v['seniority']}-level (not in your seniority choices)"
    if mode == "remote":
        pass
    elif mode in ("onsite", "hybrid") and at_home:
        if not jt["onsite_hybrid_in_india"]:
            return "rejected", f"{mode} in {v.get('job_country')} (only remote roles wanted)"
    elif mode in ("onsite", "hybrid"):
        if not jt["onsite_hybrid_abroad_with_sponsorship"]:
            return "rejected", f"{mode} in {v.get('job_country')} (not taking roles abroad)"
        if v.get("visa_sponsorship") == "no":
            return "rejected", f"{mode} in {v.get('job_country')}; the posting rules out visa sponsorship"
        if prefs.get("abroad") == "offered_only" and v.get("visa_sponsorship") != "yes":
            return "rejected", f"{mode} in {v.get('job_country')}; sponsorship not offered in the posting"
        countries = [c.lower() for c in prefs.get("abroad_countries") or []]
        if countries and not any(c in str(v.get("job_country") or "").lower() for c in countries):
            return "rejected", f"{mode} in {v.get('job_country')} (not one of your countries abroad)"
    else:
        return "rejected", "work mode / location unclear"
    if score < settings["min_fit_score"]:
        return "rejected", f"fit {score} < {settings['min_fit_score']}"
    return "queued", f"fit {score}"


def keyword_gate(llm, job, profile, settings):
    """Second check after the fit score: the share of the job's weighted ATS
    keywords that the candidate's CV + portfolio + stated skills cover. Returns
    (passes, score, keywords)."""
    # One extraction per job, reused afterwards: re-extracting gives a slightly
    # different list each time and the score could swing ~15 points.
    keywords = json.loads(job["keywords_json"]) if job.get("keywords_json") else materials.extract_keywords(llm, job)
    if not keywords:
        return True, None, []  # extraction failed -- don't block on it
    score, _ = materials.ats_score(portfolio.candidate_text(profile, materials.profile_text(profile)), keywords)
    return score >= settings.get("min_ats_score", 0), score, keywords


def _skill_terms(profile):
    """The candidate's skill pool as lowercase search terms (short ones only
    when they're distinctive, e.g. 'sql', 'php')."""
    terms = set()
    for s in portfolio.skill_pool(profile):
        for part in re.split(r"[/,()]| and ", s.lower()):
            part = part.strip()
            if len(part) >= 3 or part in ("r", "ai", "ml", "go"):
                terms.add(part)
    return terms


_SKILL_RE = {}


def skill_hits(job, terms):
    """How many distinct candidate skills the posting mentions (free, no LLM):
    one combined pattern, longest terms first so 'machine learning' beats 'learning'."""
    key = frozenset(terms)
    if key not in _SKILL_RE:
        alts = "|".join(re.escape(t) for t in sorted(terms, key=len, reverse=True))
        _SKILL_RE[key] = re.compile(rf"(?<![a-z0-9])(?:{alts})(?![a-z0-9])")
    text = f"{job.get('title') or ''} {job.get('description') or ''}".lower()
    return len(set(_SKILL_RE[key].findall(text)))


DESCRIBE_PER_RUN = 40


def describe_pending(conn, rows):
    """Sources whose listing is only a stub (no description: Jobylon's sitemap,
    Paylocity's board) define describe(job) -> the job's real fields. Fetch them
    for up to DESCRIBE_PER_RUN new jobs a run and store them; returns the ids
    still waiting for theirs (screened on a later run)."""
    from .boards import APPLYABLE
    waiting, done = set(), 0
    for job in rows:
        mod = APPLYABLE.get(job["ats"])
        if not getattr(mod, "describe", None) or (job.get("description") or "").strip():
            continue
        if done >= DESCRIBE_PER_RUN:
            waiting.add(job["id"])
            continue
        done += 1
        try:
            fields = mod.describe(job)
        except Exception as e:  # noqa: BLE001 -- try again next run
            print(f"[describe] {job['id']}: {e.__class__.__name__}: {str(e)[:100]}")
            waiting.add(job["id"])
            continue
        if not fields:  # the posting is gone
            db.set_status(conn, job["id"], "closed", "posting no longer listed")
            job["status"] = "closed"
            continue
        job.update(fields)
        conn.execute("UPDATE jobs SET title=?, company=?, token=?, location=?, workplace=?, description=?, posted_at=? WHERE id=?",
                     (job["title"], job["company"], job["token"], job["location"], job.get("workplace", ""),
                      job["description"], job.get("posted_at", ""), job["id"]))
        conn.commit()
    return waiting


def screen_new_jobs(conn, llm, profile, settings, limit=None):
    """Prefilter + LLM-screen every job in status 'new'. Returns counts."""
    rows = [dict(r) for r in conn.execute("SELECT * FROM jobs WHERE status='new' ORDER BY first_seen")]
    counts = {"filtered": 0, "rejected": 0, "queued": 0, "errors": 0}
    to_llm, dropped = [], []
    undescribed = describe_pending(conn, rows)
    waiting = len(undescribed)
    for job in rows:
        if job["id"] in undescribed or job.get("status") == "closed":
            continue
        reason = prefilter(job, settings)
        if reason:
            dropped.append((job["id"], reason))
        elif not (job.get("description") or "").strip():
            waiting += 1  # re-opened by `refilter`; the next board fetch restores its description
        else:
            to_llm.append(job)
    # Best first: jobs mentioning few of the candidate's skills are dropped without
    # an LLM call; the rest go remote / home before abroad, most skills first.
    terms, keep = _skill_terms(profile), []
    min_hits = settings.get("min_skill_hits", 2)
    for job in to_llm:
        job["_hits"] = skill_hits(job, terms)
        # Jobs abroad need a visa on top, so they must match more of the CV to be worth an LLM call.
        need = settings.get("min_skill_hits_abroad", min_hits) if work_setting(job) == "abroad" else min_hits
        if job["_hits"] < need:
            dropped.append((job["id"], f"posting mentions only {job['_hits']} of your skills"))
        else:
            keep.append(job)
    db.set_statuses(conn, dropped, "filtered")  # one batch: thousands of rows on a big fetch
    counts["filtered"] = len(dropped)
    to_llm = sorted(keep, key=lambda j: (work_setting(j) == "abroad", -j["_hits"]))
    if limit is not None:
        to_llm = to_llm[:limit]
    print(f"[screen] {len(rows)} new jobs -> {counts['filtered']} filtered by title/location, {len(to_llm)} to LLM"
          + (f", {waiting} waiting for their description" if waiting else ""))
    with cf.ThreadPoolExecutor(settings.get("llm_workers", 4)) as ex:
        for job, v, err in ex.map(lambda j: screen_one(llm, j, profile, settings), to_llm):
            if err:
                counts["errors"] += 1  # stays 'new' and is retried next run
                print(f"[screen] {job['company']} / {job['title']}: {err}")
                continue
            status, why = verdict_status(v, settings)
            extra = {}
            if status == "queued" and settings.get("min_ats_score"):
                try:
                    ok, ats, kws = keyword_gate(llm, job, profile, settings)
                except Exception as e:  # noqa: BLE001 -- retried on the next run
                    counts["errors"] += 1
                    print(f"[screen] {job['company']} / {job['title']}: keyword gate failed ({e.__class__.__name__})")
                    continue
                extra = {"keywords_json": json.dumps(kws)} if kws else {}
                if not ok:
                    status, why = "rejected", f"fit {v.get('fit_score')} but keyword match {ats}% < {settings['min_ats_score']}%"
                elif ats is not None:
                    why += f", keyword match {ats}%"
            db.set_status(conn, job["id"], status, why, fit_score=int(v.get("fit_score") or 0), **extra,
                          india_eligible=v.get("eligible", v.get("india_eligible")), work_mode=v.get("work_mode"),
                          job_country=v.get("job_country"),
                          screen_reason=f"[{v.get('role_family')}; {v.get('work_mode')} {v.get('job_country') or ''}] {v.get('reason')}")
            counts[status] += 1
            if status == "queued":
                print(f"[screen] QUEUED  {v.get('fit_score')}  {job['company']} / {job['title']}")
    return counts
