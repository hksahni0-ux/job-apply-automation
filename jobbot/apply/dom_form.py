"""Lever, Ashby and Workable: questions are read from the rendered form itself
(none exposes its form through a public API), answered, then filled per control type."""
import os
import re

from .common import Outcome, screenshot, settle, submit_and_confirm, visible_challenge

EXTRACT_JS = open(os.path.join(os.path.dirname(__file__), "extract_fields.js")).read()

ATS = {
    "lever": {"container": "li.application-question", "submit": r"submit application",
              "success_url": r"/thanks", "errors": ".error-message:visible, .application-error:visible"},
    "ashby": {"container": ".ashby-application-form-field-entry", "submit": r"submit application",
              "success_url": r"/application/success|/success",
              "errors": "[class*=_error]:visible, [role=alert]:visible"},
    "workable": {"container": "[data-ui='section-fields'] > *", "submit": r"submit application",
                 "success_url": r"/success|/applied|/thank",
                 "errors": "[data-ui='error']:visible, [data-ui*='error']:visible, [role=alert]:visible"},
}

def _register_sources():
    """Form settings of the extra sources (jobbot/sources/) that can be applied to."""
    from ..boards import APPLYABLE
    for ats, mod in APPLYABLE.items():
        ATS.setdefault(ats, mod.APPLY)


_register_sources()

# Helper inputs (a phone field's country search) are never the answer box.
TEXT_INPUT = "input:not([type=search]):not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio])"

COOKIE_BUTTONS = re.compile(r"^\s*((decline|reject)( all)?( non[- ]?(necessary|essential))?( cookies)?|"
                            r"(only )?necessary( cookies)? only|accept all( cookies)?)\s*$", re.I)


def prime_dropdowns(page):
    """Dropdown widgets that aren't <select>s (react-widgets' div[role=combobox])
    only render their options when opened: open each once, note its options in
    data-jobbot-options (read by extract_fields.js), close it. A form that
    re-renders meanwhile (Paylocity, still filling itself from the CV) drops the
    notes, so it goes round again until every visible one has them."""
    for _ in range(3):
        todo = [dd for dd in page.locator("[role=combobox]:not(input)[aria-owns]:not([data-jobbot-options])").all()
                if dd.is_visible()]
        if not todo:
            return
        for dd in todo:
            try:
                dd.click(timeout=3000)
                page.wait_for_timeout(250)
                opts = page.locator(f"[id='{dd.get_attribute('aria-owns')}'] [role=option]").all_inner_texts()
                page.keyboard.press("Escape")
                dd.evaluate("(e, o) => e.setAttribute('data-jobbot-options', JSON.stringify(o))",
                            [o.strip() for o in opts if o.strip() and o.strip() != "--"])
            except Exception:  # noqa: BLE001 -- left as an unknown field
                continue
        page.wait_for_timeout(1000)


def read_questions(page, ats, materials=None):
    from ..boards import APPLYABLE
    prep = getattr(APPLYABLE.get(ats), "prepare", None)
    if prep:  # e.g. Breezy: wrap each question in its own block first; Paylocity: upload the CV
        import inspect
        info = (prep(page, materials) if len(inspect.signature(prep).parameters) > 1 else prep(page)) or {}
        if info.get("unsupported_required"):
            raise Outcome("needs_manual", "form has required sections the bot can't fill: "
                          + ", ".join(info["unsupported_required"][:3]))
    prime_dropdowns(page)
    fields = page.evaluate(EXTRACT_JS, ATS[ats]["container"])
    qs = []
    for f in fields:
        if not f["visible"] or f["type"] == "unknown":
            continue
        label = re.sub(r"\s*(ATTACH RESUME/CV|ATTACH|Upload File.*|or drag and drop here)\s*$", "", f["label"], flags=re.I).strip()
        label = re.sub(r"^\*\s*", "", label)  # Workable marks required fields with a leading "*"
        qs.append({"key": f"idx{f['idx']}", "idx": f["idx"], "label": label or (f["names"][0] if f["names"] else ""),
                   "type": "location" if f["type"] == "combobox" and re.search(r"location|city|where", label, re.I)
                   else "select" if f["type"] == "combobox" else f["type"],
                   "combobox": f["type"] == "combobox",
                   "required": f["required"], "options": f["options"],
                   "description": f"Format: {f['hint']}" if f.get("hint") else ""})
    return qs


def open_form(page, job):
    from ..boards import APPLYABLE
    custom = getattr(APPLYABLE.get(job["ats"]), "open_form", None)
    if custom:  # e.g. ApplicantPro: verify the applicant's email with a code first
        custom(page, job)
    else:
        page.goto(job["apply_url"], wait_until="domcontentloaded", timeout=60000)
    try:
        page.wait_for_selector(ATS[job["ats"]]["container"], timeout=30000)
    except Exception:  # noqa: BLE001
        body = page.inner_text("body")[:300] if page.locator("body").count() else ""
        if re.search(r"not found|no longer|closed|isn.?t accepting", body, re.I):
            raise Outcome("closed", "posting no longer accepting applications")
        raise Outcome("failed", "application form did not load")
    page.wait_for_timeout(1500)
    banner = page.get_by_role("button", name=COOKIE_BUTTONS)
    if banner.count():  # cookie banners can cover the submit button
        try:
            banner.first.click(timeout=3000)
        except Exception:  # noqa: BLE001
            pass


def _combobox(page, c, value):
    box = c.locator("input[role=combobox]").first
    box.click()
    box.fill(value)
    page.wait_for_timeout(1500)
    opts = page.locator("[role=option]:visible")
    if not opts.count():
        raise Outcome("failed", f"no suggestions for '{value}'")
    texts = [t.strip().lower() for t in opts.all_inner_texts()]
    i = next((k for k, t in enumerate(texts) if t == value.lower()), None)
    if i is None:
        i = next((k for k, t in enumerate(texts) if value.lower().split(",")[0] in t), 0)
    opts.nth(i).click()
    page.wait_for_timeout(300)


def _choose(c, option):
    """Pick one option in a radio group / Yes-No buttons / native select / dropdown widget."""
    if c.locator("select").count():
        c.locator("select").first.select_option(label=option)
        return
    widget = c.locator("[role=combobox]:not(input)[aria-owns]")
    if widget.count():
        widget.first.click()
        c.page.wait_for_timeout(250)
        opt = c.page.locator(f"[id='{widget.first.get_attribute('aria-owns')}'] [role=option]",
                             has_text=re.compile(rf"^\s*{re.escape(option)}\s*$", re.I))
        if not opt.count():
            c.page.keyboard.press("Escape")
            raise Outcome("failed", f"option '{option}' not found in dropdown")
        opt.first.click()
        return
    btn = c.locator("button:visible", has_text=re.compile(rf"^\s*{re.escape(option)}\s*$", re.I))
    if btn.count():
        btn.first.click()
        return
    exact = re.compile(rf"^\s*{re.escape(option)}\s*$", re.I)
    lab = c.locator("label", has_text=exact)
    if not lab.count():
        lab = c.locator("label", has_text=option)
    # Options inside a menu (Teamtailor's dropdown questions: a button with
    # aria-haspopup over hidden radios) only become clickable once it's opened.
    trigger = c.locator("button[aria-haspopup]")
    if trigger.count() and not (lab.count() and lab.first.is_visible()):
        trigger.first.click()
        c.page.wait_for_timeout(300)
        item = c.page.locator("[role=menuitemradio]:visible, [role=menuitem]:visible, [role=option]:visible", has_text=exact)
        if item.count():
            item.first.click()
            c.page.wait_for_timeout(200)
            if trigger.first.get_attribute("aria-expanded") == "true":  # close it, or it covers the next question
                c.page.keyboard.press("Escape")
            return
        lab = c.locator("label:visible", has_text=exact)
    if not lab.count():
        raise Outcome("failed", f"option '{option}' not clickable")
    lab.first.click()


def fill_and_submit(page, job, questions, answers, materials, profile, dry_run, shot_path):
    fill_fields(page, job, questions, answers, materials, profile)
    return submit_form(page, job, dry_run, shot_path)


def fill_fields(page, job, questions, answers, materials, profile):
    by_idx = {q["idx"]: q for q in questions}
    # Upload the CV first: Lever/Ashby parse it and overwrite name/email/etc.,
    # so the typed answers have to come after the parse finishes.
    order = sorted(by_idx.values(), key=lambda q: 0 if q["type"] == "file" else 1)
    for q in order:
        val = answers.get(q["key"])
        if val is None:
            continue
        c = page.locator(f"[data-jobbot-idx='{q['idx']}']")
        t = q["type"]
        if t == "file":
            path = materials["cv_pdf"] if val == "resume" else materials["cover_letter_pdf"] if val == "cover_letter" else None
            if path:
                c.locator("input[type=file]").first.set_input_files(path)
                page.wait_for_timeout(1500)
                settle(page)
        elif t in ("text", "textarea"):
            c.locator("textarea" if t == "textarea" else TEXT_INPUT).first.fill(str(val))
        elif t == "location":
            if c.locator("input[role=combobox]").count():
                _combobox(page, c, profile["personal"]["location"] if job["ats"] == "lever" else profile["personal"]["city"])
            else:
                c.locator("input").first.fill(str(val))
                page.wait_for_timeout(1200)
                sug = page.locator(".dropdown-results div:visible, [role=option]:visible")
                if sug.count():
                    sug.first.click()
        elif t == "select":
            if q.get("combobox"):
                _combobox(page, c, str(val))
            else:
                _choose(c, str(val))
        elif t == "multiselect":
            for v in (val if isinstance(val, list) else [val]):
                _choose(c, str(v))
        elif t == "checkbox":
            box = c.locator("input[type=checkbox]").first
            if bool(val) != box.is_checked():
                try:
                    box.check(force=True) if val else box.uncheck(force=True)
                except Exception:  # noqa: BLE001 -- styled checkboxes: click the label instead
                    c.locator("label").first.click()

    # Lever's resume parser can blank or overwrite fields; re-assert text answers.
    # Ashby can show a typed value while its form state is empty ("Missing entry
    # for required field: Country of Residence"), so there every answer is
    # re-typed and blurred so the form registers it.
    for q in order:
        val = answers.get(q["key"])
        if q["type"] in ("text", "textarea") and val is not None:
            el = page.locator(f"[data-jobbot-idx='{q['idx']}']").locator("textarea" if q["type"] == "textarea" else TEXT_INPUT).first
            if job["ats"] == "ashby":
                el.fill("")
                if len(str(val)) <= 80:  # real keystrokes: filled-in values sometimes don't reach Ashby's form state
                    el.press_sequentially(str(val), delay=40)
                else:
                    el.fill(str(val))
                el.press("Tab")
                page.wait_for_timeout(200)
            elif el.input_value() != str(val):
                el.fill(str(val))
    page.wait_for_timeout(500)


def submit_form(page, job, dry_run, shot_path):
    cfg = ATS[job["ats"]]
    shot = screenshot(page, shot_path)
    if dry_run:
        return "dry_run", "form filled, not submitted (dry run)", shot
    if visible_challenge(page):
        return "needs_manual", "CAPTCHA challenge visible before submit", shot
    btn = page.get_by_role("button", name=re.compile(cfg["submit"], re.I))
    if not btn.count():
        raise Outcome("failed", "submit button not found")
    status, detail = submit_and_confirm(page, btn.last, cfg["success_url"], cfg["errors"], company=job["company"])
    screenshot(page, shot_path.replace(".png", "_after.png"))
    return status, detail, shot


# ---------------------------------------------------------------- multi-step forms

MAX_STEPS = 8  # a source can allow more ("max_steps" in its APPLY config)


def is_multistep(ats):
    return bool(ATS.get(ats, {}).get("next"))


def _click(button):
    try:
        button.click(timeout=5000)
    except Exception:  # noqa: BLE001 -- something overlaps the button (e.g. a promo panel): click it in the page
        button.evaluate("b => b.click()")


def next_step(page, ats):
    """Save the step if the form has a separate save button (ATS "save"), then
    click "next step"; False on the last step."""
    cfg = ATS[ats]
    if cfg.get("save"):
        save = page.get_by_role("button", name=re.compile(cfg["save"], re.I))
        save = [save.nth(i) for i in range(save.count()) if save.nth(i).is_visible()]
        if save:
            _click(save[0])
            page.wait_for_timeout(2500)
            settle(page)
            errors = page.locator(cfg["errors"])
            if errors.count():
                raise Outcome("failed", "form refused a step: " + " | ".join(t.strip()[:80] for t in errors.all_inner_texts()[:3]))
    btn = page.get_by_role("button", name=re.compile(cfg["next"], re.I))
    visible = [btn.nth(i) for i in range(btn.count()) if btn.nth(i).is_visible()]
    if not visible:
        return False
    _click(visible[0])
    page.wait_for_timeout(2500)
    settle(page)
    errors = page.locator(cfg["errors"])
    if errors.count():
        raise Outcome("failed", "form refused a step: " + " | ".join(t.strip()[:80] for t in errors.all_inner_texts()[:3]))
    return True
