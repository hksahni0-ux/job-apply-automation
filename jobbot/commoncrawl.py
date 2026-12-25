"""Board discovery from the Common Crawl URL index (free, no key): the
subdomains of a job system's domain that the latest monthly crawl saw, e.g.
*.homerun.co -> each company's career site. One small index query per source
a day; sources still check each candidate (a dead one is switched off on its
first fetch)."""
import json
import re

import requests

from .util import UA

COLLINFO = "https://index.commoncrawl.org/collinfo.json"
TIMEOUT = 120
_NOT_COMPANIES = {"www", "app", "api", "apidoc", "careers", "jobs", "help", "support", "blog", "status", "cdn",
                  "assets", "static", "docs", "mail", "login", "auth", "admin", "demo", "test", "staging", "404"}


def _latest_index():
    r = requests.get(COLLINFO, headers={"User-Agent": UA}, timeout=60)
    r.raise_for_status()
    return r.json()[0]["cdx-api"]


def subdomains(domain, pages=3):
    """Company subdomains of `domain` seen in the latest crawl (first label only)."""
    api = _latest_index()
    found = set()
    for page in range(pages):
        try:
            r = requests.get(api, params={"url": f"*.{domain}", "output": "json", "fl": "url", "page": page},
                             headers={"User-Agent": UA}, timeout=TIMEOUT)
        except requests.RequestException as e:
            print(f"[commoncrawl] {domain} page {page}: {e.__class__.__name__}")
            break
        if r.status_code != 200 or not r.text.strip():
            break
        for line in r.text.splitlines():
            try:
                url = json.loads(line)["url"]
            except (ValueError, KeyError):
                continue
            m = re.match(rf"https?://([a-z0-9-]+)\.{re.escape(domain)}(?:[:/]|$)", url, re.I)
            if m and m.group(1).lower() not in _NOT_COMPANIES:
                found.add(m.group(1).lower())
    return found
