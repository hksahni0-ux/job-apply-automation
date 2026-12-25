"""Answer engine for application forms.

Input: a list of normalized questions
    {"key", "label", "type": text|textarea|select|multiselect|checkbox|file|location,
     "required": bool, "options": [labels], "description": str}
Output: (answers {key: value}, unanswered [labels of REQUIRED questions with no safe answer])

Order of precedence: deterministic rules for identity/contact/EEO/consent fields,
then one LLM call for everything else, grounded in profile_cv.json + answers.json.
Choice answers must match one of the offered options or they're discarded. A
required question left unanswered makes the caller skip the job (needs_manual)
instead of guessing.
"""
import json
import re

from . import portfolio, user_answers
from .materials import _numbers, _tech_terms, _vocab, profile_text

def portfolio_text(job=None, questions=None, limit=4):
    """The candidate's portfolio projects as compact text -- source material for
    free-text answers, checked like the CV. With a job, only the `limit` most
    relevant: all 22 overflow the free LLM tiers' request size."""
    if job is None:
        return portfolio.all_projects_text()
    labels = " ".join(q["label"] for q in questions or [])
    return "\n".join(portfolio.project_line(p) for p in portfolio.relevant_projects(job, labels, limit))


DECLINE = re.compile(r"decline|prefer not|don.?t wish|do not wish|not to (say|answer|disclose|self)|choose not|rather not|wish not", re.I)
EEO = re.compile(r"\b(gender|sex\b|race|racial|ethnic|hispanic|latino|veteran|disabilit|sexual orientation|transgender|lgbt|pronoun|age range|date of birth|religio)", re.I)
CONSENT = re.compile(r"consent|privacy|acknowledg|i agree|agree to|terms|gdpr|data (processing|protection)|accurate and complete|certify", re.I)
MARKETING = re.compile(r"marketing|newsletter|promotional|text message|sms|whatsapp", re.I)


def _pick(options, *patterns):
    for pat in patterns:
        for o in options:
            if re.search(pat, o, re.I):
                return o
    return None


def _match_option(options, value):
    if value is None:
        return None
    v = str(value).strip().lower()
    for o in options:
        if o.strip().lower() == v:
            return o
    hits = [o for o in options if v and (v in o.lower() or o.lower() in v)]
    return hits[0] if len(hits) == 1 else None


# "US" only in capitals: lowercase "us" is the pronoun ("authorized to work for us").
US_CAPS = re.compile(r"\bUS\b|\bU\.S\.?|\bUSA\b")
OTHER_COUNTRY = re.compile(
    r"\b(u\.s\.a?|usa|united states|america|canada|u\.?k\.?|united kingdom|britain|england|ireland|europe|e\.?u\.?|"
    r"european union|germany|france|netherlands|spain|poland|australia|new zealand|singapore|japan|israel|mexico|brazil)\b", re.I)
SPONSOR_Q = re.compile(r"sponsor|visa", re.I)
# "Are you authorised to work in the UK (without a visa or sponsorship)?" asks about
# authorisation; it's a sponsorship question only when it asks whether one is needed.
NEEDS_SPONSOR_Q = re.compile(r"(need|require|requir|will you|would you|do you).{0,60}(sponsor|visa)|"
                             r"(sponsor\w*|visa)\s+(required|needed)|sponsor(ship)? (now or in the future|in the future)", re.I)
AUTHORIZED_Q = re.compile(r"(legally )?(authori[sz]ed|eligible|right|permit(ted)?) to work|work (authori[sz]ation|permit)", re.I)


def _named_countries(text):
    """Countries a question names (by name, city or common abbreviation)."""
    from . import candidate
    found = {c for c in candidate.CITIES if re.search(rf"\b({candidate._names(c)})\b", text, re.I)}
    if re.search(r"\b(europe|e\.?u\.?|european union)\b", text, re.I):
        found.add("EU")
    return found


def _work_auth_answer(q, job=None):
    """Sponsorship / work-authorization questions. For remote jobs done from
    home and on-site jobs in a country the candidate can already work in, they
    need no sponsorship and are authorized. If the question names a country
    they can't work in, or the job itself is on-site/hybrid abroad, the honest
    answer flips (would need sponsorship / not authorized there).
    Returns (handled, yes) or (False, None) when it doesn't apply."""
    from . import candidate
    from .screen import work_setting
    label = f"{q['label']} {q.get('description') or ''}"
    named = _named_countries(label)
    can = candidate.work_countries()
    # The EU as a whole only with an EU/EEA passport (working in Ireland as a Briton isn't EU-wide).
    named_ok = {c for c in named if c in can or (c == "EU" and set(candidate.citizenships()) & candidate.EEA)}
    if named:
        other = not named_ok      # only countries they can't work in are named
    else:
        other = (OTHER_COUNTRY.search(label) is not None or US_CAPS.search(label) is not None
                 or (job is not None and work_setting(job) == "abroad"))
    if SPONSOR_Q.search(label) and (NEEDS_SPONSOR_Q.search(label) or not AUTHORIZED_Q.search(label)):
        return True, other            # needs sponsorship only for another named country
    if AUTHORIZED_Q.search(label):
        return True, not other        # authorized at home / unnamed (= where these jobs are done)
    return False, None


def _links_answer(p):
    """Links straight from the CV -- no LLM, nothing claimed about their contents."""
    lines = [f"GitHub: {p['github']}" if p.get("github") else "",
             f"Open source: {p['_open_source']}" if p.get("_open_source") else "",
             f"Portfolio: {p['website']}" + (f" ({p['_portfolio_note']})" if p.get("_portfolio_note") else "") if p.get("website") else "",
             f"LinkedIn: {p['linkedin']}" if p.get("linkedin") else ""]
    return "\n".join(x for x in lines if x)


CURRENCIES = [("EUR", r"\beur(o|os)?\b|€"), ("GBP", r"\bgbp\b|£|pounds?"), ("INR", r"\binr\b|₹|lpa|lakh|rupee"),
              ("USD", r"\busd\b|\$|dollars?")]


_NUM = r"(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k|lpa|lakhs?|l)?\b"
SALARY_RANGE = re.compile(_NUM + r"\s*(?:-|–|—|to)\s*(?:[$€£₹]|usd|eur|gbp|inr)?\s*" + _NUM, re.I)


def _amount(num, unit):
    v = float(num.replace(",", ""))
    unit = (unit or "").lower()
    return int(v * 1000 if unit == "k" else v * 100000 if unit.startswith("l") else v)


def posted_salary_top(description):
    """{currency: top of the salary range the job posting states} -- annual
    ranges only (hourly/monthly ones are skipped)."""
    tops = {}
    for m in SALARY_RANGE.finditer(description or ""):
        around = description[max(0, m.start() - 12):m.end() + 25]
        if re.search(r"/\s*h(ou)?r|per hour|hourly|/\s*mo|per month|monthly", around, re.I):
            continue
        cur = next((c for c, pat in CURRENCIES if re.search(pat, around, re.I)), None)
        top = _amount(m.group(3), m.group(4) or m.group(2))
        if cur and top >= (100000 if cur == "INR" else 10000):
            tops[cur] = max(tops.get(cur, 0), top)
    return tops


SALARY_Q = re.compile(r"salary|compensation|pay expectation|expected (pay|ctc)|\bctc\b", re.I)


def _where(job):
    from . import candidate
    from .screen import work_setting
    return {"remote": f"will work remotely from {candidate.the(candidate.home_country())} for this company",
            "home": f"will work from the role's office in {job.get('job_country') or 'the job location'}",
            "abroad": f"will relocate to {job.get('job_country') or 'the job location'} for this role"}[work_setting(job)]


def _hire(job):
    from . import candidate
    from .screen import work_setting
    return {"remote": f"a remote hire based in {candidate.the(candidate.home_country())}", "home": "a hire in that city",
            "abroad": f"a hire in {job.get('job_country') or 'the job location'}"}[work_setting(job)]


def market_salary_top(llm, job, facts):
    """{currency: upper end of the market rate for this role}, estimated by the
    LLM for this hire (e.g. remote from the candidate's country); each figure must sit between the
    benchmark minimum and 4x the benchmark target or it's discarded."""
    table = {k: v for k, v in (facts.get("salary_expectations") or {}).items() if not k.startswith("_")}
    try:
        est = llm.chat_json(
            "You estimate current market salaries for job roles. Be realistic and conservative.",
            f"""Role: {job['title']} at {job['company']}
Location in posting: {job.get('location') or ''}
Description (excerpt): {job['description'][:1500]}

The candidate {_where(job)}.
What is the typical ANNUAL base salary range the market pays for this role, at this seniority, for {_hire(job)}?
Return JSON: {{"USD": [low, high], "EUR": [low, high], "GBP": [low, high], "INR": [low, high]}} with plain integers.""",
            max_tokens=800)
    except Exception:  # noqa: BLE001 -- fall back to the benchmark targets
        return {}
    tops = {}
    for cur, lim in table.items():
        rng = est.get(cur) if isinstance(est, dict) else None
        if isinstance(rng, list) and len(rng) == 2 and all(isinstance(x, (int, float)) for x in rng):
            high = int(max(rng))
            if lim["minimum"] <= high <= 4 * lim["target"]:
                tops[cur] = round(high, -3)
    return tops


EURO = r"germany|france|spain|italy|netherlands|belgium|austria|ireland|portugal|finland|greece|estonia|latvia|" \
       r"lithuania|slovakia|slovenia|luxembourg|malta|cyprus|croatia|berlin|munich|paris|madrid|amsterdam|dublin|lisbon|vienna"


def _country_currency(job):
    """The currency of the country an on-site/hybrid job is in, when a salary
    question doesn't name one (remote jobs keep the USD default)."""
    if not job:
        return None
    from .screen import work_setting
    if work_setting(job) == "remote":
        return None
    where = f"{job.get('job_country') or ''} {job.get('location') or ''}"
    if re.search(EURO, where, re.I):
        return "EUR"
    if re.search(r"united kingdom|\buk\b|england|scotland|london|manchester", where, re.I):
        return "GBP"
    if re.search(r"india|bangalore|bengaluru|delhi|mumbai|pune|hyderabad|chennai|gurgaon|noida", where, re.I):
        return "INR"
    return None


def _salary_answer(q, facts, job=None):
    """Salary questions (user's rule): the top of the range the job posting
    states; else the upper end of the role's market rate (job["_market_salary"],
    filled by answer_all); else facts.salary_expectations' target -- as a figure
    in the currency the question names, or as the option/band containing it."""
    table = facts.get("salary_expectations") or {}
    posted = posted_salary_top(job["description"]) if job else {}
    market = (job or {}).get("_market_salary") or {}
    text = f"{q['label']} {q.get('description') or ''}"
    t, opts = q["type"], q.get("options") or []
    cur = next((c for c, pat in CURRENCIES if re.search(pat, text, re.I)), None)
    if opts and not cur:
        cur = next((c for c, _ in CURRENCIES if any(o.strip().upper() == c for o in opts)), None)
    cur = cur or (next(iter(posted)) if len(posted) == 1 else None) or _country_currency(job) or "USD"
    if cur in posted:
        target = posted[cur]
    elif cur in market:
        target = market[cur]
    elif cur in table:
        target = table[cur]["target"]
    else:
        return None
    if t == "text" and re.search(r"number|numeric|digits", text, re.I):
        return str(target)
    if t in ("text", "textarea"):
        return f"{target:,} {cur} per year (flexible for the right role)"

    def band_has(o):
        nums = [int(n.replace(",", "")) for n in re.findall(r"\d[\d,]*", o)]
        if re.search(r"more than|above|\+", o, re.I) and nums:
            return target > nums[0]
        return len(nums) >= 2 and nums[0] <= target <= nums[1]
    band = next((o for o in opts if band_has(o)), None)
    if not band:
        return None
    if t == "multiselect":
        c = next((o for o in opts if o.strip().upper() == cur), None)
        return [x for x in (c, band) if x]
    return band


CONDITIONAL_ELSEWHERE = re.compile(
    r"^\s*(if|for (candidates|applicants|those))\b.{0,40}\b(based|located|living|resid\w*|in)\b.{0,30}" + OTHER_COUNTRY.pattern,
    re.I)


DATE_ONLY = re.compile(r"^\s*(\d{1,2}[/.-])?(\d{1,2}[/.-])?\d{2,4}([/.-]\d{1,2})?\s*$")
# Whether a past employer may be contacted is the candidate's call: never guessed.
CONTACT_CONSENT_Q = re.compile(r"may we contact|can we contact|okay to contact|ok to contact|permission to contact", re.I)

NOT_POSTAL = re.compile(r"e-?mail|web|url|\bip\b|link", re.I)
ADDRESS_FIELDS = [  # (form label pattern, address part); order matters: line 2 before line 1
    ("street2", re.compile(r"(street |mailing )?address (line )?2\b|apartment|\bapt\b|suite|\bunit\b", re.I)),
    ("zip", re.compile(r"\bzip\b|zip ?code|postal|post ?code", re.I)),
    ("state", re.compile(r"^\s*(state|province|region|state/province|state or province)\b", re.I)),
    ("street1", re.compile(r"street|address (line )?1\b|^\s*(home |mailing |residential |current )?address\s*$", re.I)),
]


def _address_answer(q, personal, addr):
    """Postal-address fields from the starter questions' Address section (and the
    profile's city/country). None when the field isn't an address part or no
    answer is saved (a required one then goes to the user's Questions page)."""
    label = q["label"]
    if NOT_POSTAL.search(label) or q["type"] not in ("text", "textarea", "select"):
        return None
    if re.search(r"full (postal |mailing |home )?address|complete address", label, re.I) and addr.get("street1"):
        return ", ".join(x for x in (addr.get("street1"), addr.get("street2"), addr.get("city") or personal.get("city"),
                                     addr.get("state"), addr.get("zip"), personal.get("country")) if x)
    if q["type"] == "textarea":
        return None
    for part, pat in ADDRESS_FIELDS:
        if pat.search(label):
            val = addr.get(part)
            if not val:
                return None
            if q["type"] == "select":
                return _match_option(q.get("options") or [], val)
            return val
    return None


YEARS_YES_NO = re.compile(r"^\s*(?:do|have) you (?:have )?(?:more than|over|at least|a minimum of|minimum)?\s*"
                          r"(\d+)\s*\+?\s*years?\b.*\bexperience\b", re.I)


def rule_answer(q, profile, facts, job=None):
    """Return (handled, value). handled=False means: ask the LLM."""
    p = profile["personal"]
    label = q["label"].strip()
    lc = label.lower()
    t, opts = q["type"], q.get("options") or []

    # "If you are based in the U.S., please provide your zipcode" -- doesn't apply from elsewhere.
    from . import candidate
    if CONDITIONAL_ELSEWHERE.search(label) and candidate.home_country() not in _named_countries(label):
        if t in ("text", "textarea"):
            return True, f"N/A - based in {candidate.home_country()}"
        if opts:
            o = _pick(opts, r"not applicable|n/?a\b|i do not reside|don.?t reside|not (based|located)|outside", r"^\s*no\b")
            if o:
                return True, [o] if t == "multiselect" else o

    if t == "file":
        if re.search(r"resume|\bcv\b|curriculum", lc):
            return True, "resume"
        if re.search(r"cover|motivation", lc):
            return True, "cover_letter"
        return True, None

    if EEO.search(lc) and not re.search(r"pronunciation", lc):
        gender = facts.get("gender")
        if gender and re.search(r"\bgender\b|\bsex\b", lc) and not re.search(r"transgender|same as|assigned", lc) and opts:
            o = _pick(opts, rf"^\s*{gender}\s*$", r"^\s*man\s*$" if gender.lower() == "male" else r"^\s*woman\s*$")
            if o:
                return True, [o] if t == "multiselect" else o
        if t in ("select", "multiselect", "checkbox") and opts:
            o = _pick(opts, DECLINE.pattern)
            return True, ([o] if t == "multiselect" and o else o)
        if re.search(r"pronoun", lc) and facts.get("pronouns"):
            return True, facts["pronouns"]
        return True, None

    if t == "checkbox" and not opts:
        if MARKETING.search(lc):
            return True, False
        if CONSENT.search(lc):
            return True, True
        return False, None

    # "Do you have more than 5 years of work experience?" -- a yes/no threshold the stated
    # years cover (facts: years_experience_total "5+") is a plain Yes, not a question for the user.
    years = re.match(r"\s*(\d+)", str(facts.get("years_experience_total") or ""))
    m = YEARS_YES_NO.search(label)
    if years and m and int(m.group(1)) <= int(years.group(1)):
        if t in ("text", "textarea"):
            return True, "Yes"
        if opts:
            o = _pick(opts, r"^\s*yes\b")
            if o:
                return True, [o] if t == "multiselect" else o

    if CONTACT_CONSENT_Q.search(label) and re.search(r"supervisor|employer|reference|manager|previous", lc):
        return True, None  # asked on the user's Questions page (when required), then reused
    addr = _address_answer(q, p, facts.get("address") or {})
    if addr is not None:
        return True, addr

    simple = [
        (r"^(legal )?first name|^given name|^first$", p["first_name"]),
        (r"^(legal )?last name|^surname|^family name|^last$", p["last_name"]),
        (r"^(full |legal )?name$|^your name$|full name", p["full_name"]),
        (r"(electronic |e-?|digital )?signature|sign (here|your name)|type your (full |legal )?name", p["full_name"]),
        (r"preferred (first )?name|name you.?d prefer|nickname", facts.get("preferred_name") or p["first_name"]),
        (r"e-?mail", p["email"]),
        (r"phone|mobile|telephone", p["phone"]),
        (r"linkedin", p["linkedin"]),
        (r"github", p.get("github")),
        (r"website|portfolio|personal (site|url)|other (link|url)|^url", p.get("website")),
        (r"current (company|employer)|^company$|^organi[sz]ation$|most recent (company|employer)", facts.get("current_company")),
        (r"current (job )?title|^title$|most recent (job )?title", facts.get("current_title")),
    ]
    if t == "textarea" and (re.search(r"\blinks?\b|\burls?\b|code samples?|work samples?", lc)
                            or (re.search(r"open[- ]source|github|portfolio", lc) and re.search(r"\b(share|provide|list|include)\b", lc))):
        return True, _links_answer(dict(p, _open_source=facts.get("open_source_projects"), _portfolio_note=facts.get("portfolio_note")))
    if SALARY_Q.search(lc) and not re.search(r"current", lc):
        val = _salary_answer(q, facts, job)
        if val:
            return True, val
    hs = facts.get("high_school") or {}
    if opts and re.search(r"perform in mathematics at (high )?school", lc) and hs.get("mathematics_band"):
        o = _match_option(opts, hs["mathematics_band"])
        if o:
            return True, o
    if opts and re.search(r"perform in your native language at (high )?school", lc) and hs.get("native_language_band"):
        o = _match_option(opts, hs["native_language_band"])
        if o:
            return True, o
    if t in ("text", "textarea") and re.search(r"english (language )?(proficiency|level|fluency)", lc) and facts.get("english_proficiency"):
        return True, facts["english_proficiency"]
    # Someone else's details (a supervisor, a reference, an emergency contact): never the candidate's own.
    other_person = re.search(r"supervisor|manager|referee|reference|emergency|next of kin|relative|spouse|recruiter", lc)
    if other_person and t in ("text", "textarea") and re.search(r"name|phone|e-?mail|address|contact|number", lc) \
            and not re.search(r"how did you hear|referred by|referral", lc):
        return True, None  # their real details come from the user, never a guess
    if t in ("text", "textarea") and not other_person:
        for pat, val in simple:
            if re.search(pat, lc) and val:
                return True, val
        if re.fullmatch(r"(current )?city( \(optional\))?", lc):
            return True, p.get("city") or p["location"]
        if re.search(r"^(current )?(location|city)( \(city\))?$|where are you (currently )?(located|based)|city.*(live|reside)"
                     r"|(what|where) is (you|your) (current )?location", lc):
            return True, p["location"]
        if re.search(r"^country", lc):
            return True, p["country"]
    if t == "location":
        return True, p["location"]

    if t in ("select", "multiselect") and opts:
        handled, yes = _work_auth_answer(q, job)
        if handled:
            o = _pick(opts, r"^\s*yes\b") if yes else _pick(opts, r"^\s*no\b")
            if o:
                return True, [o] if t == "multiselect" else o
        cits = candidate.citizenships()
        if re.search(r"nationality|citizenship", lc) and not re.search(r"\bother\b|dual", lc) and len(cits) == 1:
            c = cits[0]
            o = _pick(opts, rf"^\s*({re.escape(c)}|{re.escape(candidate.demonym(c))})\s*$")
            if o:
                return True, [o] if t == "multiselect" else o
        if (re.search(r"country|location|where.*(live|reside|based)", lc)
                and not re.search(r"\b(other|work in|authori[sz]ed|sponsor|born|birth|citizen|nationality|passport|"
                                r"school|employer|college|university|reference|supervisor)", lc)):
            home = re.escape(candidate.home_country())
            o = _pick(opts, rf"^{home}$", rf"\b{home}\b") or _pick(opts, r"^\s*other\b")
            if o:
                return True, [o] if t == "multiselect" else o
        if re.search(r"how did you (hear|find|learn)|source|referr(ed|al) source", lc):
            o = _pick(opts, r"career|company (web)?site|website", r"job board|online", r"^other")
            if o:
                return True, [o] if t == "multiselect" else o
        if CONSENT.search(lc) and not MARKETING.search(lc):
            o = _pick(opts, r"^yes", r"i agree|i acknowledge|i consent|^agree|^acknowledge")
            if o:
                return True, [o] if t == "multiselect" else o
    return False, None


# answers.json keys that only the rules read (their substance is in facts["facts"]);
# leaving them out keeps the prompt inside the free LLM tiers' request limits.
RULE_ONLY_KEYS = {"salary_expectations", "high_school", "high_school_results", "gender", "english_proficiency",
                  "open_source_projects", "degree_results", "programming", "engineering_interests", "eeo_policy",
                  "screen_calibration", "portfolio_note"}


def _prompt_facts(facts):
    return {k: v for k, v in facts.items() if not k.startswith("_") and k not in RULE_ONLY_KEYS}


ANSWER_SYSTEM = (
    "You fill in job application questions on behalf of a candidate, truthfully. Use ONLY the candidate "
    "profile and the facts list. Never invent experience, numbers, certifications, employers or "
    "preferences. If a question can't be answered truthfully from that information, answer null -- a "
    "human will answer it. For yes/no and multiple-choice questions you must return one of the given "
    "options verbatim."
)


LONG_OPTIONS = 40   # a select with more options (countries, states) shows the model only those the profile mentions
BATCH_CHARS = 2000  # questions per prompt: with the profile and facts (~6k tokens) it fits the free tiers' 8k-token requests


def _short_options(options, context):
    keep = [o for o in options if len(o) > 2 and re.search(rf"(?<!\w){re.escape(o.lower())}(?!\w)", context)]
    return keep or options


def llm_answers(llm, questions, profile, facts, job, feedback=None, projects=""):
    if not questions:
        return {}
    context = json.dumps([profile, _prompt_facts(facts), job.get("location"), [q["label"] for q in questions]]).lower()
    questions = [dict(q, options=_short_options(q["options"], context)) if len(q.get("options") or []) > LONG_OPTIONS else q
                 for q in questions]
    if len(questions) > 1 and len(json.dumps([[q["label"], q.get("options")] for q in questions])) > BATCH_CHARS:
        half = len(questions) // 2
        return {**llm_answers(llm, questions[:half], profile, facts, job, feedback, projects),
                **llm_answers(llm, questions[half:], profile, facts, job, feedback, projects)}
    return _llm_batch(llm, questions, profile, facts, job, feedback, projects)


def _llm_batch(llm, questions, profile, facts, job, feedback, projects):
    from . import candidate
    free_text = any(q["type"] == "textarea" for q in questions)
    projects = ("\nPORTFOLIO PROJECTS (all the candidate's own work; use them as evidence in free-text answers -- "
                "pick the project(s) that best fit the question and this job)\n" + projects + "\n") if free_text and projects else ""
    qs = [{"key": q["key"], "question": q["label"], "help": (q.get("description") or "")[:300], "type": q["type"],
           "required": q["required"], "options": q.get("options") or None} for q in questions]
    prompt = f"""JOB: {job['title']} at {job['company']} ({job.get('location') or ''}; the candidate {_where(job)})
Job description (excerpt): {job['description'][:1800]}

CANDIDATE PROFILE
{json.dumps({k: profile[k] for k in ('personal', 'headline', 'summary', 'skill_groups', 'work_experience', 'education', 'portfolio', 'languages_spoken')}, separators=(',', ':'))}

FACTS (authoritative for eligibility, logistics and preferences)
{json.dumps(_prompt_facts(facts), separators=(',', ':'))}
{projects}
QUESTIONS
{json.dumps(qs, separators=(',', ':'))}
{feedback or ""}
Return a JSON object mapping each question "key" to its answer:
- select: one option string verbatim, or null
- multiselect: a list of option strings verbatim, or null
- checkbox (no options): true or false
- text: a short factual answer (numbers as plain digits where a number is asked)
- yes/no questions asked as text or textarea ("Do you have...", "Are you able to..."): start with Yes or No, then at most two sentences citing only what the profile, facts or projects state -- nothing about home offices, internet, teams or tools they don't mention.
- textarea: 60-160 words, first person, specific to this job. Open-ended questions ("describe your experience with X", "tell us about a time...", leadership, motivation, why this company) should be ANSWERED using the closest genuinely relevant experience in the profile, framed honestly (e.g. leading a project end to end counts as leadership; building internal tools counts as software delivery) -- don't claim the specific thing if the profile doesn't show it, but do answer. Never add details the profile doesn't state: no licences, publishing/open-sourcing, user counts, CI pipelines, team sizes, outcomes or tools beyond what's written. When a question asks for links, give the profile's real URLs (GitHub, portfolio, LinkedIn) and describe only what the profile says about them.
- null ONLY when the question asks for a specific fact the profile and facts don't contain at all (school grades, a certification, a licence, a named tool/OS they've never used, a reference's contact details, a date), or when any truthful answer would misrepresent them.
For work authorization/sponsorship questions, read the exact wording: the candidate {candidate.describe()}; they are authorized and need no sponsorship only for those countries (and for remote work done from {candidate.home_country()}); for any other named country the answer is not authorized / would need sponsorship."""
    out = llm.chat_json(ANSWER_SYSTEM, prompt, max_tokens=4000)
    return out if isinstance(out, dict) else {}


VERIFY_SYSTEM = (
    "You are a strict fact-checker for job application answers. A claim is supported only if the candidate "
    "profile, facts list or portfolio projects state it (paraphrase is fine; embellishment, added details, implied results or "
    "invented specifics are not). Flag ONLY concrete, checkable inventions: tools, technologies, employers, "
    "titles, numbers/metrics, credentials, dates, team sizes, named projects, publications, or claims that work "
    "is public/published/open source or about what a link or repository contains. Statements about the hiring "
    "company or the role itself are fine when the job description says them. Repeating the question's own examples "
    "as things the candidate did (e.g. 'created work orders', 'handled RMAs', 'conducted audits') is unsupported "
    "unless the profile or facts say so; so are invented working habits (syncs, meetings, logging). Do NOT flag reasonable "
    "characterisations of stated experience, soft-skill framing, motivation or opinions (e.g. 'leading end-to-end "
    "process development gave me responsibility for planning and coordination' is fine), and do NOT flag statements "
    "that the candidate has NOT done or used something (e.g. 'I haven't used X in a personal project') -- those "
    "claim nothing."
)


def _unsupported(llm, items, profile, facts, job, projects=""):
    """{key: [problems]} for free-text answers that state things the profile/facts don't."""
    portfolio = portfolio_text()
    words = lambda t: {w.lower().rstrip(".") for w in re.findall(r"[A-Za-z0-9][A-Za-z0-9.+#&]*", t)}
    allowed = (_tech_terms(profile_text(profile) + "\n" + portfolio) | {w.rstrip(".") for w in _vocab(profile)}
               | words(json.dumps(facts) + " " + portfolio + " " + job["company"] + " " + job["title"])
               | {"ai", "ml", "llm", "llms", "api", "apis", "ui", "crm", "crms", "it", "uk", "us", "url", "urls",
                  "github", "linkedin", "portfolio",
                  # time zones (facts: IST, overlap with US/European hours) and plain readings of CV terms
                  "ist", "utc", "gmt", "bst", "cet", "cest", "est", "edt", "pst", "pdt", "et", "pt", "emea", "apac",
                  "3d", "saas", "b2b", "async", "europe", "xii", "developer", "developers"})
    own_links = {re.sub(r"^(https?://)?(www\.)?", "", v).rstrip("/").lower() for v in profile["personal"].values()
                 if isinstance(v, str) and ("." in v and "/" in v or v.endswith(".dev"))}
    own_links |= {re.sub(r"^https?://", "", u).rstrip("/").lower()
                  for u in re.findall(r"https?://[^\s,;)\"]+", portfolio + json.dumps(facts))}
    url_re = re.compile(r"https?://[^\s,;)]+|www\.[^\s,;)]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|dev|io|org|net|ai|app|co|me|in|uk|xyz)\b(?:/[^\s,;)]*)?", re.I)
    allowed_nums = _numbers(profile_text(profile) + json.dumps(facts) + portfolio)
    if "three.js" in profile_text(profile).lower():
        allowed_nums |= {"3"}  # "3D" is a plain reading of three.js
    # places on the CV (role and study locations aren't part of profile_text)
    for r in profile["work_experience"] + profile["education"]:
        allowed |= {w.lower() for w in re.findall(r"[A-Za-z]+", r.get("location", ""))}
    allowed |= {w.lower() for w in re.findall(r"[A-Za-z]+", profile["personal"].get("location", ""))}
    # initials of the CV's own institutions/employers (DCU, DTU, IMR...)
    for name in [e["institution"] for e in profile["education"]] + [r["company"] for r in profile["work_experience"]]:
        for part in [re.sub(r"\(.*?\)", "", name)] + re.findall(r"\((?:formerly )?(.*?)\)", name):
            allowed.add("".join(w[0] for w in re.findall(r"[A-Z][A-Za-z]+", part)).lower())
    # dates on the CV: years, and month names for "September 2019"-style wording
    for r in profile["work_experience"] + profile["education"]:
        for d in (r.get("start", ""), r.get("end", "")):
            if re.match(r"\d{4}-\d{2}", d):
                allowed_nums.add(d[:4])
                allowed.add(["january", "february", "march", "april", "may", "june", "july", "august", "september",
                             "october", "november", "december"][int(d[5:7]) - 1])
    problems = {}
    for key, (q, text) in items.items():
        q_words = {w.lower() for w in re.findall(r"[A-Za-z0-9][A-Za-z0-9.+#&]*", q["label"])}
        links = url_re.findall(text)
        foreign = [u for u in links if re.sub(r"^(https?://)?(www\.)?", "", u).rstrip("/.").lower() not in own_links]
        bare = url_re.sub(" ", text) if links else text
        bad = sorted((_tech_terms(bare) - allowed - q_words) | (_numbers(bare) - allowed_nums)) + [f"link {u}" for u in foreign]
        if bad:
            problems[key] = [f"terms/numbers not in profile: {', '.join(bad[:8])}"]
    rest = {k: v for k, v in items.items() if k not in problems and len(v[1].split()) > 12}
    batches, cur = [], {}
    for k, v in rest.items():  # a few answers per check, so the prompt fits the free tiers' request limits
        if cur and len(json.dumps([x[1] for x in cur.values()] + [v[1]])) > BATCH_CHARS:
            batches.append(cur)
            cur = {}
        cur[k] = v
    for rest in batches + ([cur] if cur else []):
        verdict = llm.chat_json(VERIFY_SYSTEM, f"""CANDIDATE PROFILE
{json.dumps({k: profile[k] for k in ('personal', 'summary', 'skill_groups', 'work_experience', 'education', 'portfolio', 'languages_spoken')}, separators=(',', ':'))}

FACTS
{json.dumps(_prompt_facts(facts), separators=(',', ':'))}

PORTFOLIO PROJECTS (the candidate's own work)
{projects}

JOB DESCRIPTION (claims about the company/role may come from here)
{job['title']} at {job['company']}: {job['description'][:1500]}

ANSWERS TO CHECK
{json.dumps({k: {"question": q["label"], "answer": a} for k, (q, a) in rest.items()}, indent=1)}

Return a JSON object mapping each key to a list of the specific claims in that answer that the profile/facts do NOT support (empty list if fully supported).""", max_tokens=3000)
        for k, v in (verdict.items() if isinstance(verdict, dict) else []):
            if k in rest and isinstance(v, list) and v:
                problems[k] = [str(x)[:150] for x in v[:5]]
    return problems


def _fill_from_llm(answers, questions, raw):
    for q in questions:
        val = raw.get(q["key"])
        if val is None or val == "" or val == []:
            continue
        opts = q.get("options") or []
        if q["type"] == "select" and opts:
            val = _match_option(opts, val)
        elif q["type"] == "multiselect" and opts:
            vals = val if isinstance(val, list) else [val]
            val = [m for m in (_match_option(opts, v) for v in vals) if m] or None
        elif q["type"] == "checkbox" and not opts:
            val = bool(val) if isinstance(val, bool) else str(val).lower() in ("true", "yes")
        else:
            val = str(val).strip()
        if val is not None and val != "":
            answers[q["key"]] = val


LANGUAGES = r"english|german|french|spanish|italian|dutch|portuguese|polish|swedish|danish|norwegian|finnish|czech|" \
            r"japanese|mandarin|chinese|cantonese|korean|arabic|hebrew|turkish|russian|hindi|bengali|tamil|urdu"
LANG_LEVEL_Q = re.compile(rf"\b({LANGUAGES})\b.*\b(level|skills?|proficien\w*|fluen\w*|speak|written|spoken)\b|"
                          rf"\b(level|proficien\w*|fluen\w*)\b.*\b({LANGUAGES})\b", re.I)
LEVEL_WORDS = re.compile(r"\b([abc][12]|native|mother tongue|bilingual|fluent|basic|beginner|elementary|intermediate|"
                         r"advanced|professional|conversational|business)\b", re.I)


def _unstated_language_levels(answers, questions, facts, saved_keys):
    """A language-level answer the AI picked is dropped unless the facts give a
    level for that language (a dropdown like 'B2 (fluent)' is otherwise a guess);
    the question then goes to the user."""
    text = json.dumps(facts, ensure_ascii=False)
    for q in questions:
        if q["key"] in saved_keys or q["key"] not in answers:
            continue
        m = LANG_LEVEL_Q.search(q["label"])
        if not m:
            continue
        lang = (m.group(1) or m.group(4)).lower()
        # A level counts only right after the language is named ("English (professional)",
        # "english_proficiency": "Fluent ..."), not anywhere in the same sentence.
        stated = any(LEVEL_WORDS.search(text[m.end():m.end() + 40])
                     for m in re.finditer(rf"\b{lang}\b", text, re.I))
        if not stated:
            print(f"[answers] no {lang} level in your facts -- asking you instead: {q['label'][:80]}")
            answers.pop(q["key"])


def answer_all(llm, questions, profile, facts, job):
    answers, ask_llm, from_user = {}, [], set()
    saved = user_answers.load()
    if saved:  # the user's own answers to earlier questions: ground the LLM on rewordings of them too
        facts = dict(facts, facts=list(facts.get("facts") or []) + user_answers.as_facts(saved, questions),
                     address=user_answers.address(saved))
    if any(SALARY_Q.search(q["label"]) for q in questions) and not posted_salary_top(job["description"]):
        job = dict(job, _market_salary=market_salary_top(llm, job, facts))
        print(f"[answers] market salary estimate (upper end): {job['_market_salary'] or 'unavailable -- using benchmark'}")
    for q in questions:
        mine = user_answers.lookup(q, saved, job.get("id"), _match_option)
        if mine not in (None, "", []):
            answers[q["key"]] = mine
            from_user.add(q["key"])
            continue
        handled, val = rule_answer(q, profile, facts, job)
        if handled:
            if val is not None:
                answers[q["key"]] = val
        else:
            ask_llm.append(q)

    if ask_llm:
        projects = portfolio_text(job, ask_llm)
        _fill_from_llm(answers, ask_llm, llm_answers(llm, ask_llm, profile, facts, job, projects=projects))
        missed = [q for q in ask_llm if q["required"] and q["key"] not in answers and q["type"] not in ("text", "textarea")]
        if missed:  # a flaky model sometimes drops part of a batch; ask once more for just those
            _fill_from_llm(answers, missed, llm_answers(llm, missed, profile, facts, job, projects=projects))
        # Free-text answers get fact-checked; failures are rewritten once with the
        # problems spelled out, and dropped if they still fail.
        for attempt in range(3):
            free = {q["key"]: (q, answers[q["key"]]) for q in ask_llm
                    if q["type"] in ("text", "textarea") and isinstance(answers.get(q["key"]), str)
                    and not DATE_ONLY.match(answers[q["key"]])}  # a bare date (09/2018) states no claim
            problems = _unsupported(llm, free, profile, facts, job, projects) if free else {}
            if not problems:
                break
            print(f"[answers] unsupported claims in {len(problems)} answer(s): {list(problems.values())[:2]}")
            for k in problems:
                answers.pop(k, None)
            if attempt < 2:
                redo = [q for q in ask_llm if q["key"] in problems]
                fb = "\nYOUR PREVIOUS ANSWERS CONTAINED UNSUPPORTED CLAIMS -- rewrite without them:\n" + json.dumps(problems, indent=1)
                _fill_from_llm(answers, redo, llm_answers(llm, redo, profile, facts, job, feedback=fb, projects=projects))

    _unstated_language_levels(answers, questions, facts, from_user)
    unanswered = [q["label"] for q in questions
                  if q["required"] and q["key"] not in answers and q["type"] != "checkbox"]
    unanswered += [q["label"] for q in questions
                   if q["required"] and q["type"] == "checkbox" and not q.get("options") and answers.get(q["key"]) is not True]
    return answers, unanswered
