"""Spread applications over the day, inside the employer's working hours.

Each job gets one or more regions from its location text (India/APAC, Europe,
Americas); "worldwide"/unspecified jobs count as any region. A job may only be
applied to while one of its regions is inside working hours on a working day.

The daily cap is paced: by any moment, at most ceil(per_day x share of today's
open half-hour slots already reached) attempts may have happened, and each tick
sends at most max_per_tick. Missed slots (e.g. an AI outage) catch up later.
"""
import math
import re
from datetime import datetime, timedelta, timezone

try:
    from zoneinfo import ZoneInfo
except ImportError:  # Python < 3.9
    from backports.zoneinfo import ZoneInfo

REGION_PATTERNS = {
    "india": r"\b(india|bangalore|bengaluru|delhi|ncr|gurgaon|gurugram|noida|hyderabad|pune|mumbai|chennai|kolkata|"
             r"apac|asia|asia[- ]pacific|singapore|australia)\b",
    "europe": r"\b(emea|europe|eu|uk|united kingdom|england|london|ireland|dublin|germany|berlin|france|paris|spain|"
              r"netherlands|amsterdam|poland|portugal|sweden|switzerland|italy|israel|cet)\b",
    "americas": r"\b(us|usa|u\.s\.|united states|america|americas|canada|toronto|new york|san francisco|latam|"
                r"mexico|brazil|est|pst)\b",
}


def job_regions(job):
    text = f"{job.get('location') or ''}"
    found = {r for r, pat in REGION_PATTERNS.items() if re.search(pat, text, re.I)}
    if not found or re.search(r"\b(worldwide|anywhere|global)\b", text, re.I):
        return set(REGION_PATTERNS)
    return found


def region_open(region, cfg, at):
    w = cfg["working_hours"][region]
    local = at.astimezone(ZoneInfo(w["tz"]))
    if local.weekday() not in cfg.get("working_days", [0, 1, 2, 3, 4]):
        return False
    return w["start"] <= local.hour + local.minute / 60 < w["end"]


def open_regions(cfg, at=None):
    at = at or datetime.now(timezone.utc)
    return {r for r in cfg["working_hours"] if region_open(r, cfg, at)}


def tick_quota(cfg, attempted_today, now=None):
    """How many applications this tick may start. Day = UTC calendar day."""
    now = now or datetime.now(timezone.utc)
    day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    slots = [day_start + timedelta(minutes=30 * i) for i in range(48)]
    open_slots = [s for s in slots if open_regions(cfg, s)]
    if not open_slots or not open_regions(cfg, now):
        return 0
    reached = sum(1 for s in open_slots if s <= now)
    target = math.ceil(cfg["applications_per_day"] * reached / len(open_slots))
    return max(0, min(cfg["max_applications_per_tick"], target - attempted_today))
