"""Greenhouse: the form's questions come from the public job-board API
(?questions=true), so every answer is decided before the browser opens; the
browser only types them into the hosted form at job-boards.greenhouse.io."""
import re

import requests

from jobbot import candidate

from .common import Outcome, screenshot, settle, submit_and_confirm, visible_challenge

TYPE_MAP = {"input_text": "text", "textarea": "textarea", "input_file": "file",
            "multi_value_single_select": "select", "multi_value_multi_select": "multiselect"}


def questions_for(job):
    r = requests.get(f"https://boards-api.greenhouse.io/v1/boards/{job['token']}/jobs/{job['ats_job_id']}",
                     params={"questions": "true"}, timeout=20)
    if r.status_code == 404:
        raise Outcome("closed", "posting no longer on the board")
    r.raise_for_status()
    d = r.json()
    qs = []

    def add(q, section=""):
        fields = [f for f in q.get("fields", []) if f.get("type") != "input_hidden"]
        if not fields:
            return
        # Resume/cover letter come as a file field plus a paste-text alternative; we always upload.
        f = next((x for x in fields if x["type"] == "input_file"), fields[0])
        qtype = TYPE_MAP.get(f["type"])
        if qtype is None:
            qtype = "select" if f.get("values") else "text"
        qs.append({"key": f["name"], "label": q.get("label") or f["name"], "type": qtype,
                   "required": bool(q.get("required")), "description": re.sub(r"<[^>]+>", " ", q.get("description") or "")[:300],
                   "options": [v["label"] for v in f.get("values", [])], "section": section})

    for q in d.get("questions", []):
        add(q)
    for q in d.get("location_questions") or []:
        add(q, "location")
    for block in d.get("compliance") or []:
        for q in block.get("questions", []):
            add(q, "eeo")
    demo = d.get("demographic_questions") or {}
    for q in (demo.get("questions") or []) if isinstance(demo, dict) else []:
        if q.get("required"):
            raise Outcome("needs_manual", f"required demographic question: {q.get('label')}")
    return qs, d


def _select(page, key, label):
    box = page.locator(f"[id='{key}']")
    box.click()
    box.fill(label[:40])
    page.wait_for_timeout(500)
    opts = page.locator(".select__option:visible")
    texts = [t.strip().lower() for t in opts.all_inner_texts()]
    exact = [i for i, t in enumerate(texts) if t == label.strip().lower()]
    if exact:
        opts.nth(exact[0]).click()
    elif len(texts) == 1 and texts[0].startswith(label.strip().lower()[:40]):
        opts.first.click()  # long labels get truncated when typed into the search box
    else:
        page.keyboard.press("Escape")
        raise Outcome("failed", f"option '{label}' not found for {key}")
    page.wait_for_timeout(150)


def _tick(fieldset, key, values):
    for v in values:
        lab = fieldset.locator("label", has_text=re.compile(rf"^\s*{re.escape(str(v))}\s*$", re.I))
        if not lab.count():
            raise Outcome("failed", f"checkbox '{v}' not found for {key}")
        lab.first.click()


def _phone_country(page):
    """Pick the candidate's phone country. The list labels options like
    'India+91'; plain substring matching on 'India' picks 'British Indian Ocean
    Territory+246' first, so match the whole label with the dial code."""
    if not page.locator("[id='country']").count():
        return
    country, code = candidate.dial_country()
    box = page.locator("[id='country']")
    box.click()
    box.fill(country)
    page.wait_for_timeout(500)
    name = re.escape(country)
    opt = page.locator(".select__option:visible",
                       has_text=re.compile(rf"^\s*{name}\s*\+?\s*{code}\s*$|^\s*{name}\s*$" if code else rf"^\s*{name}\b", re.I))
    if not opt.count():
        page.keyboard.press("Escape")
        raise Outcome("failed", f"phone country '{country} +{code}' not found")
    opt.first.click()
    page.wait_for_timeout(150)


def fill_and_submit(page, job, questions, answers, materials, profile, dry_run, shot_path):
    url = f"https://job-boards.greenhouse.io/{job['token']}/jobs/{job['ats_job_id']}"
    page.goto(url, wait_until="domcontentloaded", timeout=60000)
    try:
        page.wait_for_selector("#first_name, [id='first_name']", timeout=15000)
    except Exception:  # noqa: BLE001 -- the board redirects to the company's own site (Storyblok): use Greenhouse's embed form
        page.goto(f"https://job-boards.greenhouse.io/embed/job_app?for={job['token']}&token={job['ats_job_id']}",
                  wait_until="domcontentloaded", timeout=60000)
        page.wait_for_selector("#first_name, [id='first_name']", timeout=30000)
    page.wait_for_timeout(1000)

    # CV first: some boards (GiveDirectly) parse the upload and blank the name and
    # email fields, so typed answers go in after it and are re-checked at the end.
    for q in sorted(questions, key=lambda q: 0 if q["type"] == "file" else 1):
        key, val = q["key"], answers.get(q["key"])
        if val is None:
            continue
        sel = f"[id='{key}']"
        if q["type"] == "file":
            path = materials["cv_pdf"] if val == "resume" else materials["cover_letter_pdf"] if val == "cover_letter" else None
            if path and page.locator(sel).count():
                page.locator(sel).set_input_files(path)
                settle(page)
            continue
        if key == "phone":
            _phone_country(page)
            val = candidate.phone_national() or val
        if (q["section"] == "location" or key == "candidate-location") and not q.get("options"):
            # The API calls it "location"; the page renders the autocomplete as #candidate-location.
            box = page.locator(sel) if page.locator(sel).count() else page.locator("[id='candidate-location']")
            box.click()
            box.fill(profile["personal"]["city"])
            page.wait_for_timeout(1500)
            opt = page.locator(".select__option:visible, [role=option]:visible", has_text=re.compile("Delhi", re.I))
            if opt.count():
                opt.first.click()
            continue
        if not page.locator(sel).count():
            if q["required"]:
                raise Outcome("failed", f"field {key} ('{q['label'][:60]}') not on the page")
            continue
        if q["type"] in ("text", "textarea"):
            page.locator(sel).fill(str(val))
        elif q["type"] == "select":
            _select(page, key, str(val))
        elif q["type"] == "multiselect":
            vals = val if isinstance(val, list) else [val]
            if page.locator(sel).first.evaluate("e => e.tagName") == "FIELDSET":  # "select all that apply" tick-boxes
                _tick(page.locator(sel).first, key, vals)
            else:
                for v in vals:
                    _select(page, key, str(v))

    for q in questions:
        val = answers.get(q["key"])
        if q["type"] in ("text", "textarea") and val is not None and q["section"] != "location" and q["key"] != "phone":
            el = page.locator(f"[id='{q['key']}']")
            if el.count() and el.first.input_value() != str(val):
                el.first.fill(str(val))
    page.wait_for_timeout(300)

    shot = screenshot(page, shot_path)
    if dry_run:
        return "dry_run", "form filled, not submitted (dry run)", shot
    if visible_challenge(page):
        return "needs_manual", "CAPTCHA challenge visible before submit", shot
    btn = page.get_by_role("button", name=re.compile(r"submit application|^submit$|^apply$", re.I))
    if not btn.count():
        raise Outcome("failed", "submit button not found")
    status, detail = submit_and_confirm(page, btn.last, r"/confirmation|/thank",
                                       "[class*=error]:visible, [id$='-error']:visible", company=job["company"])
    screenshot(page, shot_path.replace(".png", "_after.png"))
    return status, detail, shot
