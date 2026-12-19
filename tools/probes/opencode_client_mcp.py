"""Offline Linux x64 probe. Uses only a verified Scholar runtime and synthetic data."""
import argparse
import base64
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from queue import Queue
import re
import secrets
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread

import websocket  # websocket-client

HOST = "127.0.0.1"
VERSION = "2.6.4"
SHA256 = "8d9d02c4bc679046fe5bf91b9f6a073b35f6a0993da8d37f72b330208cb5be77"
TOOL = "scholar_library_overview"
RULE = {"action": "*", "resource": "*", "effect": "deny"}
ALLOW = {"action": TOOL, "resource": "*", "effect": "allow"}


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            return self.send_error(404)
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        tools = [t["function"]["name"] for t in body.get("tools", [])]
        got_result = any(m["role"] == "tool" and "sample_result" in str(m.get("content"))
                         for m in body["messages"])
        self.server.turns.append((tools, got_result))
        delta, finish = {"role": "assistant", "content": "ok"}, "stop"
        if len(self.server.turns) == 1 and tools == [TOOL]:
            delta = {"role": "assistant", "tool_calls": [{
                "id": "call_1", "type": "function", "index": 0,
                "function": {"name": TOOL, "arguments": "{}"}}]}
            finish = "tool_calls"
        self.send_chunked(delta, finish)

    def send_chunked(self, delta, finish):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for piece, stop in ((delta, None), ({}, finish)):
            chunk = {"id": "chatcmpl-test", "object": "chat.completion.chunk", "created": 1,
                     "model": "agent", "choices": [{"index": 0, "delta": piece, "finish_reason": stop}]}
            self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")


def exercise(port, password, turns):
    auth = base64.b64encode(("opencode:" + password).encode()).decode()

    def api(path, data=None):
        headers = {"Authorization": "Basic " + auth, "Content-Type": "application/json"}
        c = http.client.HTTPConnection(HOST, port, timeout=15)
        try:
            payload = None if data is None else json.dumps(data)
            c.request("GET" if data is None else "POST", "/api/" + path, payload, headers)
            r = c.getresponse()
            require(200 <= r.status < 300, f"{path} returned {r.status}")
            return json.loads(r.read() or b"null")
        finally:
            c.close()

    require(api("info")["version"] == VERSION, "Wrong runtime")
    prefix = "experimental/client-mcp"
    ws = websocket.create_connection(f"ws://{HOST}:{port}/api/{prefix}?name=scholar",
                                     header={"Authorization": "Basic " + auth},
                                     timeout=15, redirect_limit=0, http_no_proxy=[HOST])
    calls = []
    ready, errors = Queue(), []
    sid = None

    def serve():
        try:
            while raw := ws.recv():
                msg = json.loads(raw)
                if "id" not in msg:
                    continue
                method, params = msg["method"], msg.get("params", {})
                if method == "initialize":
                    result = {"protocolVersion": params["protocolVersion"],
                              "serverInfo": {"name": "scholar", "version": "1.0.0"},
                              "capabilities": {"tools": {}}}
                elif method == "tools/list":
                    result = {"tools": [{"name": name, "description": "Synthetic probe",
                                         "inputSchema": {"type": "object", "properties": {},
                                                         "additionalProperties": False}}
                                        for name in ("library_overview", "read_pdf")]}
                elif method == "tools/call":
                    require(sid and params["_meta"]["ai.opencode/sessionID"] == sid, "Wrong session")
                    require(params["name"] == "library_overview" and params["arguments"] == {}, "Wrong tool")
                    calls.append(msg["id"])
                    result = {"content": [{"type": "text", "text": "sample_result"}]}
                else:
                    ws.send(json.dumps({"jsonrpc": "2.0", "id": msg["id"],
                                        "error": {"code": -32601, "message": "Unknown method"}}))
                    continue
                ws.send(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}))
                if method == "tools/list":
                    ready.put(True)
        except Exception as exc:
            errors.append(exc)
            ready.put(False)

    worker = Thread(target=serve, daemon=True)
    worker.start()
    try:
        require(ready.get(timeout=10), "MCP initialization failed")
        for rules in ([RULE, ALLOW], [RULE]):
            room = api("session", {"title": "Probe", "permissions": rules,
                                   "model": {"providerID": "scholar", "id": "agent"}})["data"]
            require(room["permissions"] == rules, "Permission mismatch")
            sid = room["id"]
            path = "session/" + sid
            msg = api(path + "/prompt", {"text": "Synthetic test"})["data"]
            api("experimental/" + path + "/wait", {})
            require(api(path)["data"]["outcome"] == "succeeded", "Session did not succeed")
            history = api(path + "/message?order=asc")["data"]
            require(history[0]["id"] == msg["id"], "Wrong message")
            parts = [p["type"] for m in history if m["type"] == "assistant" for p in m["content"]]
            require(parts == (["tool", "text"] if ALLOW in rules else ["text"]), "Wrong message parts")
        require(not errors and len(calls) == 1, "Expected one bound tool call")
        require(turns == [([TOOL], False), ([TOOL], True), ([], False)], "Unexpected model requests")
        print("PASS: 2.6.4 client MCP, exact allow, session metadata, tool result, deny-only session")
    finally:
        ws.close(timeout=1)
        worker.join(timeout=2)


def run(binary, model_type=Model, check=exercise):
    with binary.open("rb") as f:
        require(hashlib.file_digest(f, "sha256").hexdigest() == SHA256, "Expected pinned Linux x64 binary")
    with TemporaryDirectory(prefix="scholar-oc-") as tmp, ThreadingHTTPServer((HOST, 0), model_type) as model:
        model.turns = []
        Thread(target=model.serve_forever, daemon=True).start()
        config = Path(tmp) / "opencode.json"
        config.write_text(json.dumps({"enabled_providers": ["scholar"], "model": "scholar/agent",
            "provider": {"scholar": {"npm": "@ai-sdk/openai-compatible", "name": "Scholar",
                "options": {"baseURL": f"http://{HOST}:{model.server_port}/v1", "apiKey": "mock"},
                "models": {"agent": {"name": "agent"}}}}}))
        password = secrets.token_hex(32)
        env = {"HOME": tmp, "TMPDIR": tmp, "PATH": str(binary.parent), "OPENCODE_CONFIG": str(config),
               "OPENCODE_DISABLE_MODELS_FETCH": "1", "OPENCODE_DISABLE_AUTOUPDATE": "1",
               "OPENCODE_SERVER_PASSWORD": password, "HTTPS_PROXY": "http://127.0.0.1:1",
               "HTTP_PROXY": "http://127.0.0.1:1", "NO_PROXY": HOST}
        proc = subprocess.Popen([binary, "serve", "--hostname", HOST, "--port", "0"],
                                cwd=tmp, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        try:
            ports = Queue()

            def drain():
                for line in proc.stdout:
                    match = re.search(r"http://127\.0\.0\.1:(\d+)", line)
                    if match:
                        ports.put(int(match[1]))

            Thread(target=drain, daemon=True).start()
            check(ports.get(timeout=10), password, model.turns)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            model.shutdown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime", type=Path, help="Cached OpenCode 2.6.4 Linux x64 executable")
    run(parser.parse_args().runtime.resolve(strict=True))
