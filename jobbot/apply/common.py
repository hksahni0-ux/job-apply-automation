"""Browser session and checks shared by the per-ATS appliers."""
import os
import re
import time

from ..util import BROWSER_PROFILE_DIR, UA

CONFIRM_TEXT = re.compile(
    r"thank(s| you) for (applying|your (application|interest))|application (has been |was )?(successfully )?"
    r"(submitted|received)|we.?ve received your application|successfully submitted|your application is in", re.I)
VERIFY_CODE_TEXT = re.compile(r"(security|verification) code|enter the code|code (was )?sent to", re.I)


class Outcome(Exception):
    """Raised to stop an application with a status ('needs_manual' / 'failed' / 'closed')."""

    def __init__(self, status, detail):
        super().__init__(detail)
        self.status, self.detail = status, detail


def open_context(pw, headless):
    """A persistent real-Chrome profile: same cookies/history across runs, like a
    person's browser. Falls back to Playwright's Chromium if Chrome is missing."""
    os.makedirs(BROWSER_PROFILE_DIR, exist_ok=True)
    kw = dict(headless=headless, viewport={"width": 1280, "height": 900}, locale="en-US",
              timezone_id="Asia/Kolkata")
    try:
        return pw.chromium.launch_persistent_context(BROWSER_PROFILE_DIR, channel="chrome", **kw)
    except Exception:  # noqa: BLE001
        return pw.chromium.launch_persistent_context(BROWSER_PROFILE_DIR, user_agent=UA, **kw)


def visible_challenge(page):
    """True if a CAPTCHA puzzle is actually showing (invisible/score-based ones aren't)."""
    for frame in page.frames:
        url = frame.url or ""
        # hCaptcha can also be served from the ATS's own domain (Recruitee): match the frame path.
        if re.search(r"recaptcha/(api2|enterprise)/bframe|hcaptcha.*(challenge|#frame=challenge)|challenges\.cloudflare\.com", url):
            try:
                el = frame.frame_element()
                box = el.bounding_box()
                if box and box["width"] > 100 and box["height"] > 100 and el.is_visible():
                    return True
            except Exception:  # noqa: BLE001
                continue
    return False


def visible_errors(page, selector):
    try:
        texts = page.locator(selector).all_inner_texts()
    except Exception:  # noqa: BLE001
        return []
    return [t.strip() for t in texts if t.strip()][:8]


SPAM_TEXT = re.compile(r"flagged as (possible )?spam|suspicious activity|unusual traffic|automated (requests|submissions?)", re.I)
SPAM_RESUBMITS = 2          # Ashby: "If you believe this was a mistake, please submit your application again."
SPAM_PAUSE_MS = 45000
BUSY_TEXT = re.compile(r"try again when (they.?re|it.?s) finished|still uploading|upload(ing)? in progress|"
                       r"please wait (for|until)", re.I)


def settle(page, timeout_ms=20000):
    """Let uploads / resume parsing finish before going on."""
    try:
        page.wait_for_load_state("networkidle", timeout=timeout_ms)
    except Exception:  # noqa: BLE001 -- long-polling pages never go fully idle
        page.wait_for_timeout(3000)


def enter_code(page, code):
    """Type an emailed security code into the ATS's code field: a row of
    one-character boxes (Greenhouse) or a single input. True if it took."""
    boxes = page.locator("input[maxlength='1']:visible")
    if boxes.count() >= len(code):
        boxes.first.click()
        page.keyboard.type(code, delay=80)  # the boxes auto-advance
        typed = "".join(boxes.nth(i).input_value() for i in range(len(code)))
        if typed != code:
            for i, ch in enumerate(code):
                boxes.nth(i).fill(ch)
            typed = "".join(boxes.nth(i).input_value() for i in range(len(code)))
        return typed == code
    single = page.locator("input[autocomplete='one-time-code']:visible, input[name*='code' i]:visible, "
                          "input[id*='code' i]:visible")
    if single.count():
        single.first.fill(code)
        return single.first.input_value() == code
    return False


def _email_code(page, since, company=None):
    """Fetch the emailed code from the applicant's Gmail and enter it. With
    several applications in flight at once, only an email naming this company
    counts. Returns (problem or None, the code email's message id)."""
    from .. import gmail
    if not gmail.available():
        return "site asked for an email verification code (Gmail access not set up)", None
    try:
        name = re.sub(r"[^A-Za-z0-9 &.-]", " ", company or "").strip()
        code, msg_id = gmail.wait_for_code(since, query=f'greenhouse "{name}" newer_than:1d' if name else "greenhouse newer_than:1d")
    except Exception as e:  # noqa: BLE001
        return f"site asked for an email verification code; Gmail read failed ({e.__class__.__name__}: {str(e)[:80]})", None
    if not code:
        return "site asked for an email verification code; none arrived within 3 minutes", None
    if not enter_code(page, code):
        return "site asked for an email verification code; couldn't enter it on the page", msg_id
    print("   [code] entered the emailed security code")
    return None, msg_id


def _applied(detail, code_msg_id):
    """An application went through: move its security-code email to Trash (user's request)."""
    if code_msg_id:
        from .. import gmail
        try:
            gmail.trash(code_msg_id)
            detail += " | code email moved to Trash"
        except Exception as e:  # noqa: BLE001 -- never fail a submitted application over this
            print(f"   [code] couldn't trash the code email: {e.__class__.__name__}")
    return "applied", detail


def submit_and_confirm(page, button, success_url_re, error_selector, timeout_s=30, company=None):
    """Click submit and decide what happened. Success needs either the ATS's
    success URL, or the submit button gone AND thank-you text that wasn't on the
    page before the click (pages often say "thanks for your interest" up front).
    A "still uploading, try again" notice gets a wait and a re-click (3 tries).
    An emailed security code is read from Gmail, entered, and submitted once.
    A "flagged as possible spam ... please submit again" (Ashby's score-based
    check) gets what the message asks for: a pause and a resubmit, twice at most."""
    settle(page)
    try:
        before = page.inner_text("body")
    except Exception:  # noqa: BLE001
        before = ""
    pre_confirm = set(m.group(0).lower() for m in CONFIRM_TEXT.finditer(before))
    clicks, code_entered, code_msg_id = 0, False, None
    resubmits, last_resubmit = 0, 0.0
    clicked_at = time.time()
    button.click()
    clicks += 1
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        page.wait_for_timeout(500)
        try:
            body = page.inner_text("body")
        except Exception:  # noqa: BLE001
            body = ""
        if success_url_re and re.search(success_url_re, page.url):
            return _applied(f"confirmation page {page.url}", code_msg_id)
        new_confirm = [m.group(0) for m in CONFIRM_TEXT.finditer(body) if m.group(0).lower() not in pre_confirm]
        try:
            button_gone = not button.is_visible()
        except Exception:  # noqa: BLE001
            button_gone = True
        if new_confirm and button_gone:
            return _applied(f"confirmation text '{new_confirm[0]}' at {page.url}", code_msg_id)
        if visible_challenge(page):
            return "needs_manual", "CAPTCHA challenge shown after submit"
        # The flag is new, or still showing 15 s after a resubmit (the banner can linger).
        if SPAM_TEXT.search(body) and (not SPAM_TEXT.search(before) or (resubmits and time.time() - last_resubmit > 15)):
            if resubmits < SPAM_RESUBMITS:
                resubmits += 1
                print(f"   [spam flag] site asked to submit again -- resubmitting ({resubmits}/{SPAM_RESUBMITS}) after a pause")
                page.wait_for_timeout(SPAM_PAUSE_MS)
                before = body
                button.click()
                clicks += 1
                last_resubmit = time.time()
                deadline = time.time() + timeout_s
                continue
            return "needs_manual", (f"site flagged the submission as possible spam, also after {resubmits} resubmits "
                                    "-- apply by hand")
        if VERIFY_CODE_TEXT.search(body) and re.search(r"email", body, re.I) and not code_entered:
            problem, code_msg_id = _email_code(page, clicked_at, company)
            if problem:
                return "needs_manual", problem
            code_entered = True
            before = body
            button.click()
            clicks += 1
            deadline = time.time() + timeout_s
        if BUSY_TEXT.search(body) and not BUSY_TEXT.search(before) and clicks < 3:
            settle(page)
            page.wait_for_timeout(5000)
            before = body = page.inner_text("body")
            button.click()
            clicks += 1
    errs = visible_errors(page, error_selector)
    if errs and re.search(r"flagged as (possible )?spam", " ".join(errs), re.I):
        return "needs_manual", f"site's spam filter blocked the submit ({resubmits} resubmits) -- apply by hand"
    if errs:
        return "failed", "form errors: " + " | ".join(errs)
    return "failed", f"no confirmation detected after submit ({clicks} click(s), url {page.url})"


def screenshot(page, path):
    try:
        page.screenshot(path=path, full_page=True)
        return path
    except Exception:  # noqa: BLE001
        return None
