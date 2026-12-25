"""What the active user's plan allows (config/plans.json): application caps,
and the extras gated per plan under "features" (None = no limit; 0 = not
included, e.g. reply_tracking on Starter). The web app
reads the same file (web/src/app.js features())."""
import os

from . import context
from .util import CONFIG_DIR, load_json


def all_plans():
    return load_json(os.path.join(CONFIG_DIR, "plans.json"), default={"plans": {}})["plans"]


def current_plan_id():
    return context.CURRENT.plan if context.CURRENT else "owner"


def feature(name, plan_id=None):
    """A feature's value for a plan (default: the active user's): True/False, a
    number, or None for no limit. Unknown plans get everything (the owner)."""
    plan = all_plans().get(plan_id or current_plan_id()) or {}
    return (plan.get("features") or {}).get(name, None if name not in ("alerts", "weekly_summary", "export", "priority", "skills_report") else True)
