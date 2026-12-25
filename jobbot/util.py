"""Shared paths, config loading and a fault-tolerant LLM wrapper for the job bot."""
import json
import os
import re
import sys
import time
from datetime import datetime, timezone

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CONFIG_DIR = os.path.join(PROJECT_ROOT, "config")
OUTPUT_DIR = os.path.join(PROJECT_ROOT, "output")

PROFILE_PATH = os.path.join(CONFIG_DIR, "profile_cv.json")
ANSWERS_PATH = os.path.join(CONFIG_DIR, "answers.json")
SETTINGS_PATH = os.path.join(CONFIG_DIR, "jobbot.json")
BOARDS_PATH = os.path.join(CONFIG_DIR, "ats_boards.json")
API_KEYS_PATH = os.path.join(CONFIG_DIR, "api_keys.json")
LLM_CONFIG_PATH = os.path.join(CONFIG_DIR, "llm.json")
PREFERENCES_PATH = os.path.join(CONFIG_DIR, "preferences.json")

DB_PATH = os.path.join(OUTPUT_DIR, "jobbot.db")
APPS_DIR = os.path.join(OUTPUT_DIR, "jobbot_applications")
REPORTS_DIR = os.path.join(OUTPUT_DIR, "reports")
BROWSER_PROFILE_DIR = os.path.join(OUTPUT_DIR, "browser_profile")

import requests  # noqa: E402

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/128.0 Safari/537.36")


def load_json(path, default=None):
    if default is not None and not os.path.exists(path):
        return default
    with open(path) as f:
        return json.load(f)


def load_settings():
    """config/jobbot.json with the dashboard's job preferences (config/preferences.json)
    laid over it: work modes/countries -> job_types, fit score, daily cap. The full
    preferences stay under settings["prefs"] for the screening filters."""
    from . import context  # the active user's own search settings and preferences, if any
    settings = load_json(SETTINGS_PATH)
    settings.update(context.setting_overrides())
    prefs = context.preferences()
    settings["prefs"] = prefs
    if context.CURRENT and not context.CURRENT.is_owner:
        # A customer's job titles come from their CV / Preferences ("Job titles"),
        # not the owner's role families and exclusions in jobbot.json.
        own = context.setting_overrides()
        never = r"(?!x)x"
        settings["title_include_regex"] = own.get("title_include_regex") or never
        settings["title_exclude_regex"] = own.get("title_exclude_regex") or never
        settings["discovery_search_terms"] = own.get("discovery_search_terms") or list(prefs.get("include_keywords") or [])
    modes = set(prefs.get("work_modes") or [])
    if modes:
        settings["job_types"] = dict(settings.get("job_types") or {},
                                     remote="remote" in modes,
                                     onsite_hybrid_in_india=bool(modes & {"hybrid", "onsite"}),
                                     onsite_hybrid_abroad_with_sponsorship=bool(modes & {"hybrid", "onsite"})
                                     and prefs.get("abroad", "unless_ruled_out") != "no")
    if prefs.get("min_fit_score"):
        settings["min_fit_score"] = int(prefs["min_fit_score"])
    if prefs.get("applications_per_day"):
        settings["schedule"]["applications_per_day"] = min(int(prefs["applications_per_day"]), 25)
    return settings


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def slugify(text, limit=60):
    return re.sub(r"[^a-zA-Z0-9]+", "-", text.lower()).strip("-")[:limit]


def strip_html(html):
    import html as htmllib
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html or "", flags=re.S | re.I)
    text = re.sub(r"<br\s*/?>|</p>|</li>|</h\d>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = htmllib.unescape(htmllib.unescape(text))
    return re.sub(r"[ \t]+", " ", re.sub(r"\n\s*\n+", "\n", text)).strip()


class LLMUnavailable(RuntimeError):
    """Every model in the chain failed -- an outage, not a problem with the job."""


class LLM:
    """Chat over a chain of models/providers (config/llm.json "chain"). Each
    model gets a time limit; errors, empty replies and (for chat_json) invalid
    JSON fall through to the next model, and a model that fails twice is
    benched for the rest of the run so a stuck one can't stall a daily run."""

    MAX_FAILURES = 3

    def __init__(self):
        from . import context  # the active user's keys (owner: config/api_keys.json)
        keys = context.api_keys()
        cfg = load_json(LLM_CONFIG_PATH, default={})
        providers = cfg.get("providers") or {"nvidia": {"base_url": "https://integrate.api.nvidia.com/v1", "key": "nvidia_api_key"}}
        chain = cfg.get("chain") or [{"provider": "nvidia", "model": cfg.get("nvidia_model", "nvidia/nemotron-3-super-120b-a12b")}]
        self.chain = []
        for c in chain:
            prov = providers.get(c["provider"])
            key = keys.get(prov["key"], "") if prov else ""
            if key:
                self.chain.append({"name": f"{c['provider']}:{c['model']}", "url": prov["base_url"].rstrip("/") + "/chat/completions",
                                   "key": key, "model": c["model"], "timeout": c.get("timeout", 90),
                                   "request_token_limit": c.get("request_token_limit"), "min_max_tokens": c.get("min_max_tokens")})
        if not self.chain:
            raise RuntimeError("No usable model: config/llm.json chain has no provider with a key in config/api_keys.json.")
        self.failures = {}
        self.usage = {"input": 0, "output": 0}  # tokens billed so far, failed replies included

    def _call(self, m, system, user, temperature, max_tokens):
        if m.get("min_max_tokens"):  # reasoning models spend part of the budget thinking
            max_tokens = max(max_tokens, m["min_max_tokens"])
        if m.get("request_token_limit"):  # Groq's free tier rejects prompt + max_tokens over its limit (413)
            room = m["request_token_limit"] - (len(system) + len(user)) // 3 - 100
            if room < 800:
                raise RuntimeError(f"prompt too large for this model's {m['request_token_limit']}-token request limit")
            max_tokens = min(max_tokens, room)
        payload = {"model": m["model"], "temperature": temperature, "max_tokens": max_tokens,
                   "messages": [{"role": "system", "content": system + ("\ndetailed thinking off" if "nemotron" in m["model"] else "")},
                                {"role": "user", "content": user}]}
        for attempt in range(2):
            r = requests.post(m["url"], headers={"Authorization": f"Bearer {m['key']}"}, json=payload, timeout=m["timeout"])
            if r.status_code in (429, 502, 503, 504) and attempt == 0:
                time.sleep(3)
                continue
            r.raise_for_status()
            data = r.json()
            u = data.get("usage") or {}
            self.usage["input"] += int(u.get("prompt_tokens") or 0)
            self.usage["output"] += int(u.get("completion_tokens") or 0)
            msg = data["choices"][0]["message"]
            out = re.sub(r"<think>.*?</think>", "", msg.get("content") or "", flags=re.S).strip()
            if not out:
                raise RuntimeError("empty content (reasoning used up max_tokens?)")
            return out
        r.raise_for_status()

    def _run(self, system, user, temperature, max_tokens, parse):
        last = None
        for m in self.chain:
            if self.failures.get(m["name"], 0) >= self.MAX_FAILURES:
                continue
            try:
                out = self._call(m, system, user, temperature, max_tokens)
                return parse(out) if parse else out
            except Exception as e:  # noqa: BLE001 -- any failure means: try the next model
                last = e
                self.failures[m["name"]] = self.failures.get(m["name"], 0) + 1
                print(f"[llm] {m['name']} failed ({e.__class__.__name__}: {str(e)[:100]}); next model")
        raise LLMUnavailable(f"all models failed or benched; last error: {last}")

    def chat(self, system, user, temperature=0.2, max_tokens=3000):
        return self._run(system, user, temperature, max_tokens, None)

    def chat_json(self, system, user, temperature=0.1, max_tokens=4000):
        system += "\nRespond with ONLY a JSON value -- no markdown fences, no commentary."
        return self._run(system, user, temperature, max_tokens, parse_json)


def parse_json(raw):
    """Strict JSON first; then repair small syntax slips (missing commas, a
    truncated tail). Repaired output may lack keys -- callers treat missing keys
    as the safe default (reject / unanswered / keep original)."""
    raw = raw.strip()
    raw = re.sub(r"^```[a-zA-Z]*\s*", "", raw)
    raw = re.sub(r"\s*```$", "", raw)
    try:
        return json.loads(raw)
    except ValueError:
        pass
    start = min([i for i in (raw.find("{"), raw.find("[")) if i >= 0], default=-1)
    if start < 0:
        raise ValueError(f"unparseable model output: {raw[:120]!r}")
    try:
        return json.JSONDecoder().raw_decode(raw[start:])[0]  # valid JSON followed by commentary
    except ValueError:
        pass
    import json_repair
    fixed = json_repair.loads(raw[start:])
    if not fixed:
        raise ValueError(f"unparseable model output: {raw[:120]!r}")
    return fixed
