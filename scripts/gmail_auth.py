"""One-time Gmail sign-in for the job bot (read + move to Trash; no sending).

    python3 scripts/gmail_auth.py ~/Downloads/client_secret_XXXX.json

Opens Google's consent page for hksahni0@gmail.com with the gmail.modify
scope, catches the redirect on localhost, and stores GMAIL_CLIENT_ID,
GMAIL_CLIENT_SECRET and GMAIL_REFRESH_TOKEN as GitHub Actions secrets via the
gh CLI (the token is never printed). The bot uses it only to read the security
code Greenhouse emails during an application, and to move that email to Trash
once the application is submitted (jobbot/gmail.py).
"""
import http.server
import json
import os
import secrets
import shutil
import subprocess
import sys
import urllib.parse
import webbrowser

import requests

SCOPE = "https://www.googleapis.com/auth/gmail.modify"  # read the code email, then move it to Trash
PORT = 8765
REDIRECT = f"http://localhost:{PORT}/"
REPO = "prateeksahni94-ai/job-apply-automation"
GH = shutil.which("gh") or os.path.expanduser("~/.local/gh/gh_2.102.0_macOS_arm64/bin/gh")


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    client = json.load(open(os.path.expanduser(sys.argv[1])))
    client = client.get("installed") or client.get("web")
    cid, csecret = client["client_id"], client["client_secret"]
    state = secrets.token_urlsafe(16)
    url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode({
        "client_id": cid, "redirect_uri": REDIRECT, "response_type": "code", "scope": SCOPE,
        "access_type": "offline", "prompt": "consent", "state": state, "login_hint": "hksahni0@gmail.com"})

    got = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            got.update({k: v[0] for k, v in q.items()})
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<h2>Done - you can close this tab and go back to the terminal.</h2>")

        def log_message(self, *a):
            pass

    print("Opening Google sign-in. If no browser opens, visit:\n\n" + url + "\n")
    webbrowser.open(url)
    server = http.server.HTTPServer(("localhost", PORT), Handler)
    while "code" not in got and "error" not in got:
        server.handle_request()
    if got.get("error") or got.get("state") != state:
        sys.exit(f"Sign-in failed: {got.get('error') or 'state mismatch'}")

    r = requests.post("https://oauth2.googleapis.com/token", data={
        "code": got["code"], "client_id": cid, "client_secret": csecret,
        "redirect_uri": REDIRECT, "grant_type": "authorization_code"}, timeout=20)
    r.raise_for_status()
    refresh = r.json().get("refresh_token")
    if not refresh:
        sys.exit("Google returned no refresh token -- remove the app's access at myaccount.google.com/permissions and retry.")

    for name, value in (("GMAIL_CLIENT_ID", cid), ("GMAIL_CLIENT_SECRET", csecret), ("GMAIL_REFRESH_TOKEN", refresh)):
        subprocess.run([GH, "secret", "set", name, "--repo", REPO], input=value.encode(), check=True)
    print("Saved GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and GMAIL_REFRESH_TOKEN to GitHub secrets.")


if __name__ == "__main__":
    main()
