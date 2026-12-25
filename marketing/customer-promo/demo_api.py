"""Sample data for the video: what the JobBot web app's API returns for "Alex Morgan".
Every person, company and number here is made up (see the marketing-sample-data rule):
nothing comes from the real bot or a real user."""
import datetime as _dt

NOW = _dt.datetime.now(_dt.timezone.utc)


def ago(**kw):
    return (NOW - _dt.timedelta(**kw)).isoformat()


FEATURES = {"export": True, "alerts": True, "weekly_summary": True, "skills_report": True, "priority": False,
            "assistant_messages_per_day": 60, "reply_tracking": 50, "only_companies": 20, "countries": 10, "job_titles": 15}

ME = {
    "appName": "JobBot", "tagline": "Your CV. More opportunities.", "admin": False, "waiting": 0, "features": FEATURES,
    "user": {"email": "alex.morgan@example.com", "name": "Alex Morgan", "status": "active", "plan": "pro", "photo": None},
    "plan": {"name": "Pro", "text": "Pro plan · renews 2 Nov", "active": True, "perDay": 6, "perMonth": 150},
}

ROLES = [
    {"title": "Data Analyst", "company": "Contoso Retail", "start": "2021-03", "end": "present"},
    {"title": "Junior Analyst", "company": "Fabrikam Insurance", "start": "2019-01", "end": "2021-02"},
    {"title": "Analytics Intern", "company": "Northwind Traders", "start": "2018-06", "end": "2018-12"},
]


def profile(uploaded):
    return {
        "personal": {"full_name": "Alex Morgan", "email": "alex.morgan@example.com", "phone": "+353 87 123 4567",
                     "city": "Dublin", "country": "Ireland", "linkedin": "linkedin.com/in/alex-morgan-example", "github": "", "website": ""},
        "citizenships": ["Ireland"], "authorized": ["Ireland", "United Kingdom"],
        "cv": {"filename": "Alex_Morgan_CV.docx", "uploadedAt": ago(minutes=1), "read": True, "error": ""} if uploaded else None,
        "roles": ROLES if uploaded else [],
        "education": [{"degree": "BSc Economics", "institution": "University College Dublin"}] if uploaded else [],
        "countries": ["Ireland", "United Kingdom", "Germany", "Netherlands", "Spain", "France", "United States", "Canada"],
    }


PREFERENCES = {
    "prefs": {"work_modes": ["remote", "hybrid"], "employment_types": ["full-time"], "seniority": ["mid", "senior"],
              "abroad": "unless_ruled_out", "abroad_countries": ["United Kingdom", "Netherlands"],
              "include_keywords": ["Data Analyst", "Senior Data Analyst", "Analytics Manager", "BI Analyst"],
              "exclude_keywords": ["Intern"], "only_companies": [], "exclude_companies": ["Contoso Retail"],
              "posted_within_days": 30, "min_salary_usd": 55000, "min_fit_score": 70, "applications_per_day": 6},
    "perDay": 6, "countries": ["Ireland", "United Kingdom", "Germany", "Netherlands", "Spain", "France", "United States", "Canada"],
    "limits": {"only_companies": 20, "countries": 10, "job_titles": 15}, "planName": "Pro",
}

# (company, title, location, cat, label, minutes ago, match before, after, missing)
_ROWS = [
    ("Lumen Analytics", "Senior Data Analyst", "Dublin · Hybrid", "submitted", "Submitted", 4, 48, 79, ["dbt", "Snowflake", "A/B testing"]),
    ("Brightside Health", "Analytics Manager", "Remote · Ireland", "interview", "Interview or offer", 140, 52, 84, ["Looker", "Stakeholder management"]),
    ("Northwind Logistics", "Business Intelligence Lead", "Manchester · Hybrid", "submitted", "Submitted", 300, 44, 76, ["Snowflake", "dbt", "Azure"]),
    ("Kestrel Group", "Data Analyst", "Remote · UK", "submitted", "Submitted", 410, 55, 86, ["Airflow"]),
    ("Harbor & Pine", "Senior Data Scientist", "London · Hybrid", "yourself", "Apply yourself", 1300, 41, 72, ["PyTorch", "Spark", "dbt"]),
    ("Fernhill Software", "Product Analytics Lead", "Remote · UK", "answers", "Needs your answers", 1500, 50, 81, ["Amplitude", "A/B testing"]),
    ("Atlas Energy", "BI Analyst", "Cork · On-site", "submitted", "Submitted", 1700, 46, 78, ["Power Query"]),
    ("Meridian Bank", "Senior Analyst, Risk", "Dublin · Hybrid", "submitted", "Submitted", 2900, 39, 71, ["SAS", "Credit risk"]),
    ("Bluebird Travel", "Data Analyst", "Amsterdam · Hybrid", "submitted", "Submitted", 3100, 53, 82, ["dbt"]),
    ("Oakline Foods", "Commercial Analyst", "Remote · Ireland", "submitted", "Submitted", 4400, 47, 77, ["SAP"]),
]


def dashboard():
    rows = []
    for i, (co, ti, loc, cat, label, mins, b, a, miss) in enumerate(_ROWS):
        rows.append({
            "id": f"demo-{i}", "at": ago(minutes=mins), "cat": cat, "label": label,
            "tag": "CAPTCHA" if cat == "yourself" else "", "company": co, "title": ti, "location": loc,
            "url": "https://careers.example.com/jobs/" + str(1000 + i), "hasCv": True, "hasLetter": True,
            "info": "The site asks for a CAPTCHA, which only a person should answer" if cat == "yourself" else "",
            "match": {"before": b, "after": a, "missing": miss},
            "response": "interview" if cat == "interview" else None, "responseAt": ago(minutes=120) if cat == "interview" else None,
            "responseSubject": "Next steps: interview for Analytics Manager" if cat == "interview" else "", "followUp": 0,
        })
    sent = [3, 4, 5, 2, 6, 6, 4, 5, 6, 3, 2, 5, 6, 6, 4, 5, 6, 5, 3, 6, 6, 4, 5, 6, 6, 5, 4, 6, 6, 1]
    days = [(NOW - _dt.timedelta(days=29 - i)).strftime("%Y-%m-%d") for i in range(30)]
    tabs = [("all", "All", 112), ("submitted", "Submitted", 96), ("interview", "Interview or offer", 4), ("declined", "Employer said no", 6),
            ("yourself", "Apply yourself", 3), ("answers", "Needs your answers", 1), ("retrying", "Retrying", 0),
            ("by_you", "Applied by you", 2), ("other", "Didn't go through", 0)]
    return {
        "first": "Alex", "status": "active", "botNote": "", "ready": True,
        "plan": {"text": "Pro plan · renews 2 Nov", "active": True, "perDay": 6, "perMonth": 150},
        "stats": {"today": 1, "month": 112, "total": 112, "queued": 48, "waiting": 0, "starter_done": 12, "replies": 5, "self_used": 3},
        "activity": [{"day": d, "sent": s, "other": 1 if i % 6 == 0 else 0} for i, (d, s) in enumerate(zip(days, sent))],
        "steps": [{"done": True, "label": x, "href": "/app", "hint": ""} for x in
                  ["Upload your CV", "Add your contact details and country", "Add your free NVIDIA AI key",
                   "Choose the jobs you want", "Answer the common application questions", "Connect your Gmail (optional)"]],
        "tabs": [{"id": i, "label": l, "n": n} for i, l, n in tabs], "countries": ["Ireland", "Netherlands", "United Kingdom"],
        "filter": {"f": "all", "q": "", "c": "", "page": 1}, "more": True, "rows": rows,
        "selfCap": 75, "selfUsed": 3, "selfPeriod": "month",
        "gaps": {"locked": False, "jobs": 40, "top": [{"skill": "dbt", "n": 21}, {"skill": "Snowflake", "n": 17}, {"skill": "A/B testing", "n": 12},
                                                       {"skill": "Looker", "n": 9}, {"skill": "Airflow", "n": 7}]},
    }


PUBLIC = {"appName": "JobBot", "tagline": "Your CV. More opportunities.", "contact": "", "currency": "USD", "emailCodes": False,
          "turnstileSiteKey": "", "plans": [], "trial": {"applications": 10, "days": 3, "auto": 5, "self": 5}, "everyPlan": []}


# ---- settings pages (for the proposal and setup-guide screenshots) ----
import json as _json
import pathlib as _pl

_CFG = _json.loads((_pl.Path(__file__).resolve().parents[2] / "config" / "plans.json").read_text())
_CORE = ["A CV and cover letter tailored to every job, written for ATS keyword searches", "Honest answers, never made up",
         "Employers' own career sites, any field or country", "Gmail security codes entered for you",
         "A keyword-match score on every CV, before and after tailoring"]


def _usd(n):
    return f"${n:g}"


def plan_cards():
    """The pricing cards as the web app builds them (web/src/api.js planCards), from config/plans.json."""
    paid = [(k, v) for k, v in _CFG["plans"].items() if k not in ("trial", "owner")]
    cards = []
    for i, (pid, p) in enumerate(paid):
        f, pf = p["features"], (paid[i - 1][1]["features"] if i else None)
        more = lambda k: pf is None or f.get(k) != pf.get(k)
        rt = f.get("reply_tracking")
        replies = None if rt == 0 else f"Spots employers' replies on {'all your' if rt is None else f'your {rt} latest'} applications"
        hl = [f"{p['applications_per_day']} applications a day (up to {p['applications_per_month']} a month)"] + ([] if i else _CORE) + [
            (('"Apply yourself": unlimited' if f.get("apply_yourself") is None else f'"Apply yourself": up to {f["apply_yourself"]} jobs a month, CV and cover letter ready') if more("apply_yourself") else None),
            ("Email alerts and a weekly summary" if more("alerts") and f.get("alerts") else None),
            (replies if more("reply_tracking") else None),
            ("Spreadsheet export" if more("export") and f.get("export") else None),
            ("Skills report: what employers keep asking for that your CV doesn't show yet" if more("skills_report") and f.get("skills_report") else None),
            ("Priority: your applications go out first each hour" if more("priority") and f.get("priority") else None),
            ("A one-to-one setup call to get you started" if more("setup_call") and f.get("setup_call") else None),
            (f"AI assistant: {f['assistant_messages_per_day']} messages a day" if more("assistant_messages_per_day") else None)]
        save = round(100 * (1 - p["price_quarterly"] / (3 * p["price_monthly"]))) if p.get("price_quarterly") else 0
        cards.append({"id": pid, "name": p["name"], "price": _usd(p["price_monthly"]), "priceQuarter": _usd(p["price_quarterly"]), "local": "",
                      "perDay": p["applications_per_day"], "perMonth": p["applications_per_month"], "features": f, "save": save,
                      "lead": f"Everything in {paid[i - 1][1]['name']}, plus:" if i else None, "highlights": [h for h in hl if h]})
    return cards


PUBLIC["plans"] = plan_cards()
PUBLIC["everyPlan"] = _CFG["included_in_every_plan"]


def billing():
    paid = [(k, v) for k, v in _CFG["plans"].items() if k not in ("trial", "owner")]
    return {"text": ME["plan"]["text"], "active": True, "current": "pro", "bank": "", "contact": "", "plans": plan_cards(),
            "everyPlan": _CFG["included_in_every_plan"],
            "options": [{"value": f"{k}:{t}", "label": f"{v['name']}, {lbl}", "eur": "", "usd": _usd(v[pk])}
                        for k, v in paid for t, lbl, pk in (("monthly", "1 month", "price_monthly"), ("quarterly", "3 months", "price_quarterly"))],
            "payments": [{"at": ago(days=8), "plan": "Pro", "term": "monthly", "amount": "EUR 22.10", "status": "approved", "until": ago(days=-22)}]}


KEYS = {"owner": False, "keys": [
    {"kind": "nvidia_api_key", "label": "NVIDIA API key", "required": True, "get": "https://build.nvidia.com/settings/api-keys",
     "help": 'Free. Sign in at build.nvidia.com, open "API Keys", create one and paste it here. It starts with nvapi-.', "saved": True},
    {"kind": "groq_api_key", "label": "Groq API key", "required": False, "get": "https://console.groq.com/keys",
     "help": "Optional backup, also free: used when NVIDIA is busy. Starts with gsk_.", "saved": False}]}

EMAIL = {"connected": True, "gmail": "alex.morgan@gmail.com", "appEmail": "alex.morgan@gmail.com", "alerts": True, "trackReplies": True,
         "plan": {"alerts": True, "replyTracking": 50, "name": "Pro"}}

_SAMPLE = {"How many years of total professional experience do you have?": "7",
           "How many years of experience do you have in the field you are applying for?": "5",
           "Please explain any gaps in your employment history. If none, say N/A.": "N/A"}


def answers():
    qs = _json.loads((_pl.Path(__file__).resolve().parents[2] / "config" / "common_questions.json").read_text())
    qs = qs.get("questions", qs) if isinstance(qs, dict) else qs
    return {"pending": [{"job": "demo-5", "key": "notice", "label": "What is your notice period?", "type": "select",
                         "options": ["Immediately", "Two weeks", "One month", "Two months", "Three months"], "description": "",
                         "company": "Fernhill Software", "title": "Product Analytics Lead", "url": "https://careers.example.com/jobs/1005"}],
            "common": [{"i": i, "section": q.get("section", ""), "question": q["question"], "type": q.get("type", "text"),
                        "options": q.get("options", []), "answer": _SAMPLE.get(q["question"], "")} for i, q in enumerate(qs)],
            "own": [], "skills": ["SQL", "Python", "Power BI", "Excel", "Google BigQuery", "Tableau"]}
