"""Package only reviewed extension files. No development fixtures or local config."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import json
import subprocess
import base64
import zlib

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "plugin"
FILES = ["manifest.json", "logo.svg", "bootstrap.js", *[
    f"src/{name}.js" for name in ("icons", "papers", "usage", "store", "columns", "runtime", "files", "context", "mcp", "bridge", "changes", "agents", "research", "managed", "events", "models", "ui", "credentials", "settings", "library", "arxiv", "catalog", "anchors", "study", "translator", "guidance", "agent-turn", "project", "translation-agent", "choice-cards", "arxiv-card", "margin-agent", "migration-files", "alignment", "migration-tools", "migration-marks", "migration-notes", "migration-agent", "repair-policy", "repair", "translation-stages", "translation", "revisions", "deletion", "tasks", "plan-graph", "plans", "templates", "template-ui", "plan-tools", "export", "task-results", "delegation", "task-hub", "host-approval", "host-command", "task-dock", "study-ui", "lab", "focus", "memory", "evidence", "research-notes", "batches", "watch", "controller", "host")
]]


def latex_code():
    worker = (PLUGIN / "latex.py").read_text()
    helpers = []
    for name in ("layout", "pdfqa", "isolation", "workspace"):
        source = (PLUGIN / (name + ".py")).read_text()
        helpers.append(source.split('if __name__ == "__main__":')[0])
    return "\n".join(helpers + [worker])


def pack_worker(code):
    # Zotero passes the bundled worker as one python -c argument. Keep it
    # below the OS per-argument limit without touching a user-writable script.
    compile(code, "latex.py", "exec")
    payload = base64.b64encode(zlib.compress(code.encode(), 9))
    return ("import base64,zlib\n"
            f"exec(compile(zlib.decompress(base64.b64decode({payload!r})), 'latex.py', 'exec'))")


def latex_source():
    return pack_worker(latex_code())


def build():
    manifest = json.loads((PLUGIN / FILES[0]).read_text())
    out = ROOT / "dist" / f"scholar-{manifest['version']}.xpi"
    out.parent.mkdir(exist_ok=True)
    for name in FILES[2:]:
        subprocess.run(["node", "--check", PLUGIN / name], check=True)
    relay = (PLUGIN / "relay.py").read_text()
    compile(relay, "relay.py", "exec")
    engines = {}
    for module in ("latex", "publish"):
        code = latex_source() if module == "latex" else (PLUGIN / (module + ".py")).read_text()
        compile(code, module + ".py", "exec")
        engines[module] = code
    with ZipFile(out.with_suffix(".tmp"), "w") as z:
        for name in FILES:
            data = (PLUGIN / name).read_bytes()
            if name == "src/bridge.js":
                data += ("\nScholar.relaySource=" + json.dumps(relay) + ";\n").encode()
            if name == "src/translation.js":
                for module, code in engines.items():
                    data += ("\nScholar." + module + "Source=" + json.dumps(code) + ";\n").encode()
            z.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    out.with_suffix(".tmp").replace(out)
    return out


if __name__ == "__main__":
    print(build())
