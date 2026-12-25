"""The candidate's portfolio (prateeksahni.pages.dev) as the source of truth for
skills and projects -- the user's decision (2026-10-07): every skill on the
site is underpinned by a listed project, so the bot may use any of them to
tailor CVs, write cover letters, answer questions and judge fit.

config/portfolio_projects.json holds the site's projects, refreshed from
prateeksahni.pages.dev/portfolio.json before every run (scripts/sync_portfolio.py);
answers.json "extra_verified_skills" adds what the user stated directly
(Linux, Kubernetes, ISO 9001, ...)."""
import json
import os
import re

from .util import ANSWERS_PATH, CONFIG_DIR, load_json

PORTFOLIO_PATH = os.path.join(CONFIG_DIR, "portfolio_projects.json")


def projects():
    from . import context
    mine = context.portfolio()  # the active user's portfolio, when the database is in use
    if mine is not None:
        return mine.get("projects", []) if isinstance(mine, dict) else mine
    if not os.path.exists(PORTFOLIO_PATH):
        return []
    with open(PORTFOLIO_PATH) as f:
        return json.load(f)["projects"]


def _cap(text, limit=700):
    """Long write-ups (the portfolio-site card is ~2,500 chars) are cut at a
    sentence so prompts stay inside the free LLM tiers' request limits."""
    if len(text) <= limit:
        return text
    cut = text[:limit]
    return cut[:cut.rfind(". ") + 1] if ". " in cut else cut


def project_line(p, cap=700):
    return (f"- {p['title']} ({p['years']}; {p.get('context', '')}){' repo ' + p['repo'] if p.get('repo') else ''}. "
            f"Problem: {p.get('problem', '')} What I did: {_cap(p.get('did', ''), cap)} Outcome: {p.get('outcome', '')} "
            f"Skills: {', '.join(p.get('skills', []))}")


def all_projects_text():
    return "\n".join(project_line(p) for p in projects())


def _words(text):
    return {w for w in re.findall(r"[a-z][a-z0-9+#.]{2,}", text.lower())}


def relevant_projects(job, extra_text="", limit=4):
    """The `limit` projects sharing the most words with the job (and any extra
    text, e.g. the form's questions), best first."""
    want = _words(f"{job['title']} {job.get('description', '')[:3000]} {extra_text}")
    return sorted(projects(), key=lambda p: -len(want & _words(project_line(p))))[:limit]


def skill_pool(profile):
    """Every skill the candidate can claim: the CV's skill items, every skill
    tag on a portfolio project, and the user's directly stated skills."""
    pool = [i for g in profile["skill_groups"] for i in g["items"]]
    pool += [s for p in projects() for s in p.get("skills", [])]
    from . import context
    pool += context.facts().get("extra_verified_skills", []) if context.CURRENT else \
        load_json(ANSWERS_PATH, default={}).get("extra_verified_skills", [])
    from .user_answers import skills  # added on the dashboard
    pool += skills()
    seen, out = set(), []
    for s in pool:
        if s.lower() not in seen:
            seen.add(s.lower())
            out.append(s)
    return out


def candidate_text(profile, profile_text):
    """CV text + portfolio + full skill pool: what the candidate can truthfully
    present, used for the keyword-match gate and as the fact-check vocabulary."""
    return "\n".join([profile_text, all_projects_text(), ", ".join(skill_pool(profile))])
