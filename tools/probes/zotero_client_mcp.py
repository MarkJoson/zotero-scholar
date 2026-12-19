"""Connect a temporary Zotero profile to a pinned runtime and a loopback model."""
import argparse
import json
from pathlib import Path
import re
import runpy
import sys
from tempfile import TemporaryDirectory
from threading import Thread

import websocket


def relay():
    """Called by the test XPI via pipes. No inherited credentials or public listener."""
    boot = json.loads(sys.stdin.readline())
    port = int(boot["port"])
    url = f"ws://127.0.0.1:{port}/api/experimental/client-mcp?name=scholar"
    ws = websocket.create_connection(url, header={"Authorization": boot.pop("authorization")},
                                     timeout=15, redirect_limit=0, http_no_proxy=["127.0.0.1"])

    def send():
        for line in sys.stdin:
            ws.send(line.strip())
        ws.close(timeout=1)

    Thread(target=send, daemon=True).start()
    while frame := ws.recv():
        print(json.dumps(json.loads(frame)), flush=True)


def main():
    import opencode_client_mcp as oc

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zotero_dir", type=Path)
    parser.add_argument("runtime", type=Path)
    args = parser.parse_args()
    here = Path(__file__).resolve()
    launch = runpy.run_path(str(here.with_name("zotero-research.py")))["run"]

    class ResearchModel(oc.Model):
        def do_POST(self):
            if self.path != "/v1/chat/completions":
                return self.send_error(404)
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            tools = sorted(t["function"]["name"] for t in body.get("tools", []))
            if tools != ["scholar_read_pdf", "scholar_search_fulltext"]:
                return self.send_error(400)
            results = str([m["content"] for m in body["messages"] if m["role"] == "tool"])
            ref = re.search(r"probe_[a-zA-Z0-9]{14}", results)
            passage = "freedesktop" in results
            self.server.turns.append((bool(ref), passage))
            step = len(self.server.turns)
            if step > 2:
                return self.send_chunked({"role": "assistant", "content": "ok" if passage else "missing"}, "stop")
            name = "scholar_search_fulltext" if step == 1 else "scholar_read_pdf"
            values = {"query": "freedesktop"} if step == 1 else {"docRef": ref[0] if ref else "missing"}
            self.send_chunked({"role": "assistant", "tool_calls": [{
                "index": 0, "id": f"call_{step}", "type": "function",
                "function": {"name": name, "arguments": json.dumps(values)}}]}, "tool_calls")

    def exercise(port, password, turns):
        with TemporaryDirectory(prefix="scholar-mcp-") as tmp:
            work = Path(tmp).resolve()
            config = work / "boot.json"
            config.touch(mode=0o600)
            config.write_text(json.dumps({"port": port, "password": password,
                                          "python": sys.executable, "relay": str(here)}))
            launch(args.zotero_dir.resolve(), work, here.with_suffix(".js"))
        oc.require(turns == [(False, False), (True, False), (True, True)], "Unexpected model flow")
        print("PASS: two session-bound calls, random reference reused, PDF passage returned")

    oc.run(args.runtime.resolve(strict=True), ResearchModel, exercise)


if __name__ == "__main__":
    if sys.argv[1:] == ["--relay"]:
        try:
            relay()
        except Exception:
            sys.exit("Local relay failed")  # Never log the connection URL.
    else:
        main()
