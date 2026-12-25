"""Refresh config/portfolio_projects.json from the live portfolio site.

    python3 scripts/sync_portfolio.py          # rewrite the file if the site changed
    python3 scripts/sync_portfolio.py --check  # only report what would change

Source: https://prateeksahni.pages.dev/portfolio.json, which the site writes on
every deploy from the same content file as the page ({version, built,
projects:[{id, title, tracks, years, repo?, oneLiner, metric, problem, did,
outcome, context, skills}]}). If that file is ever missing, the projects are
scraped from the site's JS bundle instead. The workflows run this before each
job-bot run (failures keep the committed copy), so a website update reaches
the bot on its next run with no manual step.
"""
import json
import os
import re
import sys

import requests

SITE = "https://prateeksahni.pages.dev"
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config", "portfolio_projects.json")
FIELDS = ("oneLiner", "metric", "problem", "did", "outcome", "context")


def fetch_feed():
    """The site's own projects file: (projects, version)."""
    r = requests.get(SITE + "/portfolio.json", timeout=30)
    r.raise_for_status()
    data = r.json()
    projects = data["projects"]
    if len(projects) < 10 or not all(p.get("id") and p.get("title") and "skills" in p for p in projects):
        raise RuntimeError("portfolio.json looks incomplete")
    return projects, data.get("version")


def fetch_projects():
    """(projects, version, source): the JSON feed, else the bundle scrape."""
    try:
        projects, version = fetch_feed()
        return projects, version, "portfolio.json"
    except Exception as e:  # noqa: BLE001 -- any failure falls back to scraping
        print(f"portfolio.json unavailable ({e}); scraping the site bundle")
    return scrape_bundle(), None, "bundle"


def scrape_bundle():
    html = requests.get(SITE, timeout=30).text
    m = re.search(r'src="(/assets/index-[^"]+\.js)"', html)
    if not m:
        raise RuntimeError("site bundle not found")
    js = requests.get(SITE + m.group(1), timeout=30).text
    projects = []
    starts = [s.start() for s in re.finditer(r"\{id:`([a-z0-9-]+)`,", js)]
    for i, start in enumerate(starts):
        block = js[start:starts[i + 1] if i + 1 < len(starts) else start + 6000]
        title = re.search(r"title:`([^`]+)`", block)
        years = re.search(r"years:`([^`]+)`", block)
        skills = re.search(r"skills:\[([^\]]*)\]", block)
        if not (title and years and skills and re.search(r"did:`", block)):
            continue  # not a project card (timeline entries etc.)
        p = {"id": re.match(r"\{id:`([a-z0-9-]+)`", block).group(1), "title": title.group(1), "years": years.group(1)}
        repo = re.search(r"repo:`([^`]+)`", block)
        if repo:
            p["repo"] = repo.group(1)
        for k in FIELDS:
            v = re.search(k + r":`([^`]*)`", block)
            if v:
                p[k] = v.group(1)
        p["skills"] = re.findall(r"`([^`]+)`", skills.group(1))
        projects.append(p)
    if len(projects) < 10:
        raise RuntimeError(f"only {len(projects)} projects parsed -- site layout changed?")
    return projects


def main():
    projects, version, source = fetch_projects()
    old = json.load(open(OUT)) if os.path.exists(OUT) else {"projects": []}
    old_by_id = {p["id"]: p for p in old["projects"]}
    added = [p["title"] for p in projects if p["id"] not in old_by_id]
    removed = [p["title"] for p in old["projects"] if p["id"] not in {q["id"] for q in projects}]
    new_skills = sorted({s for p in projects for s in p["skills"]} - {s for p in old["projects"] for s in p["skills"]})
    changed = [p["title"] for p in projects if p["id"] in old_by_id and p != old_by_id[p["id"]]]
    print(f"{len(projects)} projects from {source}{' v' + version if version else ''} | added {added} | removed {removed} | changed {len(changed)} | new skills {new_skills}")
    if "--check" in sys.argv or not (added or removed or changed):
        return
    json.dump({"_comment": old.get("_comment", "Projects from " + SITE + " (the candidate's own work)."),
               "version": version, "projects": projects}, open(OUT, "w"), indent=1, ensure_ascii=False)
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
