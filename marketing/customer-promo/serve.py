"""Local server for rendering: the real JobBot web app (web/dist, the built React app)
with its API answered from demo_api.py, and this folder under /video/. The app thinks
it is signed in as the sample user; uploading a CV in the profile page "reads" it.

    python serve.py          # serve on http://127.0.0.1:8765 to look around by hand
"""
import http.server
import json
import pathlib
import threading
import urllib.parse

import demo_api

HERE = pathlib.Path(__file__).resolve().parent
DIST = HERE.parents[1] / "web" / "dist"
STATE = {"cv": False, "out": False}  # out: act signed out (the public pages)


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path.rstrip("/") or "/"
        api = {"/api/me": lambda: demo_api.ME, "/api/dashboard": demo_api.dashboard,
               "/api/profile": lambda: demo_api.profile(STATE["cv"]), "/api/preferences": lambda: demo_api.PREFERENCES,
               "/api/public": lambda: demo_api.PUBLIC, "/api/billing": demo_api.billing, "/api/keys": lambda: demo_api.KEYS,
               "/api/email": lambda: demo_api.EMAIL, "/api/answers": demo_api.answers}
        if STATE["out"] and path != "/api/public" and path.startswith("/api/"):
            return self._json({"ok": False, "error": "signed_out"}, 401)
        if path in api:
            return self._json(api[path]())
        if path.startswith("/api/"):
            return self._json({"ok": True})
        if path.startswith("/video/"):
            self.directory = str(HERE)
            self.path = self.path[len("/video"):]
            return super().do_GET()
        self.directory = str(DIST)
        if not (DIST / path.lstrip("/")).is_file():
            self.path = "/index.html"  # the app routes itself
        return super().do_GET()

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path.rstrip("/")
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if path == "/api/profile/cv":
            STATE["cv"] = True
            return self._json({"ok": True, "message": "CV uploaded and read: 3 roles, 26 skills."})
        return self._json({"ok": True, "message": ""})


def serve(port=0):
    STATE["cv"] = False
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{httpd.server_address[1]}"


if __name__ == "__main__":
    print(serve(8765))
    threading.Event().wait()
