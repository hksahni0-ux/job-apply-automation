"""Who the bot is working for right now.

The single-user bot read its CV profile, facts, preferences, skills, portfolio
and saved answers from config/*.json. With the multi-user database each user's
copies live in user_settings / saved_answers / user_secrets; run_daily
activates one user at a time and every loader here returns that user's data.
With no active user (no database, or shared work) the loaders fall back to the
config files, so the single-user bot works exactly as before.

API keys: a user's own keys (user_secrets, decrypted) are the only ones used
for their runs. Only the owner account (plan 'owner') falls back to the keys in
config/api_keys.json, so the owner's keys are never spent on a customer.
"""
import os

from .util import ANSWERS_PATH, API_KEYS_PATH, PREFERENCES_PATH, PROFILE_PATH, load_json

CURRENT = None
# The web app's Google OAuth client: customers' Gmail connections (refresh tokens)
# are issued to it, so the bot refreshes them with the same client.
APP_KEYS = {"gmail_client_id": "JOBBOT_GOOGLE_CLIENT_ID", "gmail_client_secret": "JOBBOT_GOOGLE_CLIENT_SECRET"}


class UserContext:
    def __init__(self, uid, email, plan, profile, facts, preferences, settings, skills, portfolio, answers, keys):
        self.uid, self.email, self.plan = uid, email, plan
        self.profile, self.facts, self.preferences, self.settings = profile, facts, preferences, settings
        self.skills, self.portfolio, self.answers, self.keys = skills, portfolio, answers, keys

    @property
    def is_owner(self):
        return self.plan == "owner"


def activate(ctx):
    global CURRENT
    CURRENT = ctx


def profile():
    return CURRENT.profile if CURRENT else load_json(PROFILE_PATH)


def facts():
    return CURRENT.facts if CURRENT else load_json(ANSWERS_PATH)


def preferences():
    if CURRENT:
        # lists the plan limits (config/plans.json features) are cut to the plan's size, so
        # preferences saved on a bigger plan don't outlast a downgrade
        from .plans import feature
        prefs = dict(CURRENT.preferences or {})
        for key, name in (("include_keywords", "job_titles"), ("only_companies", "only_companies"), ("abroad_countries", "countries")):
            cap = feature(name)
            if cap is not None and isinstance(prefs.get(key), list):
                prefs[key] = prefs[key][:int(cap)]
        return prefs
    try:
        return load_json(PREFERENCES_PATH, default={})
    except ValueError:
        return {}


def setting_overrides():
    """Per-user parts of jobbot.json (title filters, job types, mode, plan)."""
    return dict(CURRENT.settings, plan=CURRENT.plan) if CURRENT else {}


def saved_answers():
    if CURRENT:
        return CURRENT.answers
    return None  # user_answers reads config/my_answers.json


def skills():
    return CURRENT.skills if CURRENT else None


def portfolio():
    return CURRENT.portfolio if CURRENT else None


def api_keys():
    """The keys this run may use (same names as config/api_keys.json)."""
    file_keys = load_json(API_KEYS_PATH, default={})
    if not CURRENT or CURRENT.is_owner:
        keys = dict(file_keys, **{k: v for k, v in (CURRENT.keys if CURRENT else {}).items() if v})
        if CURRENT and CURRENT.keys.get("gmail_refresh_token") and os.environ.get(APP_KEYS["gmail_client_id"]):
            # Gmail connected on the website: that token only refreshes with the website's client.
            keys.update({k: os.environ.get(env, "") for k, env in APP_KEYS.items()})
        return keys
    keys = {k: os.environ.get(env, "") for k, env in APP_KEYS.items()}
    keys.update({k: v for k, v in CURRENT.keys.items() if v})
    return keys


def load(conn, uid):
    """The user's context from the database (secrets decrypted if the master key is set)."""
    from . import pg, secrets_store
    row, answers, secrets = pg.user_bundle(conn, uid)
    if not row:
        raise LookupError(f"user {uid} has no settings row")
    keys = secrets_store.decrypt_all(uid, secrets)
    return UserContext(uid, row["email"], row["plan"], row["profile"] or {}, row["facts"] or {},
                       row["preferences"] or {}, row["settings"] or {}, list(row["skills"] or []),
                       row["portfolio"] or [], answers, keys)

