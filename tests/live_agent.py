"""Opt-in proxy for the isolated synthetic agent evaluation. No token in Zotero."""
import json
import os
import secrets
import threading
from urllib.error import HTTPError
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.parse import urlsplit

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

class LiveAgent:
    def __init__(self):
        self.secret = os.environ.pop("SCHOLAR_LIVE_KEY")
        self.url = os.environ["SCHOLAR_LIVE_URL"].rstrip("/") + "/chat/completions"
        if urlsplit(self.url).scheme != "https" or not self.secret:
            raise ValueError("Live tests require HTTPS and a test token")
        self.token = secrets.token_hex(24)
        self.model = os.environ["SCHOLAR_LIVE_MODEL"]
        self.failed = False
        self.calls = 0
        self.lock = threading.Lock()

    def handle(self, handler, body):
        if (handler.path != "/v1/chat/completions" or body.get("model") != self.model
                or handler.headers.get("Authorization") != "Bearer " + self.token):
            handler.send_error(403)
            return
        with self.lock:
            if self.failed:
                handler.send_error(400, "Earlier upstream request failed")
                return
            self.calls += 1
            if self.calls > 36:
                handler.send_error(400, "Synthetic evaluation exhausted its request budget")
                return
        req = Request(self.url, json.dumps(body).encode(), {
            "Content-Type":"application/json","Authorization":"Bearer " + self.secret})
        try:
            with build_opener(NoRedirect()).open(req, timeout=150) as response:
                handler.send_response(200)
                handler.send_header("Content-Type",response.headers.get("Content-Type","text/event-stream"))
                handler.end_headers()
                for chunk in response:
                    handler.wfile.write(chunk)
                    handler.wfile.flush()
        except HTTPError as error:
            self.failed = True
            # Fail this test on the first provider error. OpenCode retries 5xx.
            print("Live upstream HTTP",error.code,flush=True)
            handler.send_error(400, "Evaluation stopped after upstream error")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except OSError as error:
            self.failed = True
            handler.send_error(400, type(error).__name__)
