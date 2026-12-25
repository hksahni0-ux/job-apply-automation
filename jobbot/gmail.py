"""Gmail access (gmail.modify) for the active user: fetching the security code
an ATS (Greenhouse) emails to the applicant's address before it accepts an
application, moving that email to Trash once the application is submitted
(approved 2026-10-07), and placing the bot's alerts in their own inbox
(deliver: messages.insert -- nothing is sent, so no mail server or domain is
needed). Credentials: the user's Gmail connection from the web app (or the
owner's config/api_keys.json, written from GitHub secrets)."""
import base64
import html
import re
import time
from email.message import EmailMessage
from email.utils import formatdate

import requests


TOKEN_URL = "https://oauth2.googleapis.com/token"
API = "https://gmail.googleapis.com/gmail/v1/users/me"


def _keys():
    from . import context  # the active user's Gmail connection (owner: config/api_keys.json)
    k = context.api_keys()
    return k.get("gmail_client_id"), k.get("gmail_client_secret"), k.get("gmail_refresh_token")


def available():
    return all(_keys())


def _access_token():
    cid, secret, refresh = _keys()
    r = requests.post(TOKEN_URL, data={"client_id": cid, "client_secret": secret, "refresh_token": refresh,
                                       "grant_type": "refresh_token"}, timeout=20)
    r.raise_for_status()
    return r.json()["access_token"]


def _body_text(payload):
    """Plain text of a message: text/plain parts, else text/html with tags stripped."""
    plain, rich = [], []

    def walk(p):
        data = (p.get("body") or {}).get("data")
        if data:
            txt = base64.urlsafe_b64decode(data + "=" * (-len(data) % 4)).decode("utf-8", "replace")
            (plain if p.get("mimeType") == "text/plain" else rich if p.get("mimeType") == "text/html" else plain).append(txt)
        for sub in p.get("parts") or []:
            walk(sub)
    walk(payload)
    if plain:
        return "\n".join(plain)
    return html.unescape(re.sub(r"<[^>]+>", " ", "\n".join(rich)))


def extract_code(text, length=8, digits=False):
    """The verification code in an email. Greenhouse: an 8-character token like
    'p8hPliBc'; others (ApplicantPro) send 6 digits (digits=True). Prefer the
    first one after the word 'code' that doesn't look like an ordinary word (has
    a digit, or a capital letter after the first character)."""
    token = re.compile(r"(?<![A-Za-z0-9])(%s{%d})(?![A-Za-z0-9])" % (r"\d" if digits else "[A-Za-z0-9]", length))

    def looks_like_code(tok):
        return any(c.isdigit() for c in tok) or any(c.isupper() for c in tok[1:])
    tail = text[m.end():] if (m := re.search(r"\bcode\b", text, re.I)) else text
    for chunk in (tail, text):
        for tok in token.findall(chunk):
            if looks_like_code(tok):
                return tok
    return None


def recent(query="greenhouse newer_than:1d", n=5):
    """[(from, subject)] of the newest matching emails -- for checking how codes arrive."""
    token = _access_token()
    r = requests.get(f"{API}/messages", params={"q": query, "maxResults": n},
                     headers={"Authorization": f"Bearer {token}"}, timeout=20)
    r.raise_for_status()
    out = []
    for m in r.json().get("messages", []):
        msg = requests.get(f"{API}/messages/{m['id']}", params={"format": "metadata", "metadataHeaders": ["From", "Subject"]},
                           headers={"Authorization": f"Bearer {token}"}, timeout=20).json()
        h = {x["name"]: x["value"] for x in msg.get("payload", {}).get("headers", [])}
        out.append((h.get("From", ""), h.get("Subject", "")))
    return out


def deliver(to, subject, text, html_body=None):
    """Put an email from the bot straight into the user's own inbox, unread."""
    msg = EmailMessage()
    msg["From"] = f"JobBot <{to}>"
    msg["To"] = to
    msg["Subject"] = subject
    msg["Date"] = formatdate(localtime=False)
    msg.set_content(text)
    if html_body:
        msg.add_alternative(html_body, subtype="html")
    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode()
    r = requests.post(f"{API}/messages", params={"internalDateSource": "receivedTime"},  # messages.insert
                      json={"raw": raw, "labelIds": ["INBOX", "UNREAD"]},
                      headers={"Authorization": f"Bearer {_access_token()}"}, timeout=20)
    r.raise_for_status()
    return r.json().get("id")


def trash(message_id):
    """Move a message to Trash (recoverable for 30 days)."""
    r = requests.post(f"{API}/messages/{message_id}/trash", headers={"Authorization": f"Bearer {_access_token()}"}, timeout=20)
    r.raise_for_status()


def wait_for_code(since, query="greenhouse newer_than:1d", timeout_s=180, poll_s=10, length=8, digits=False):
    """Poll the inbox until an email matching `query` that arrived after `since`
    (epoch seconds) contains a code. Returns (code, message_id), or (None, None)
    if nothing arrives in time."""
    token, seen = _access_token(), set()
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        r = requests.get(f"{API}/messages", params={"q": query, "maxResults": 5},
                         headers={"Authorization": f"Bearer {token}"}, timeout=20)
        r.raise_for_status()
        for m in r.json().get("messages", []):
            if m["id"] in seen:
                continue
            seen.add(m["id"])
            msg = requests.get(f"{API}/messages/{m['id']}", params={"format": "full"},
                               headers={"Authorization": f"Bearer {token}"}, timeout=20).json()
            if int(msg.get("internalDate", 0)) / 1000 < since - 30:
                continue
            code = extract_code(_body_text(msg.get("payload") or {}), length, digits)
            if code:
                return code, m["id"]
        time.sleep(poll_s)
    return None, None
