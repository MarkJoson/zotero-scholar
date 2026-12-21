"""Package only reviewed extension files. No development fixtures or local config."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import json
import subprocess
import base64
import zlib
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "plugin"
FILES = ["manifest.json", "logo.svg", "bootstrap.js"]


def application(workers):
    tools = ROOT/"node_modules"
    if not (tools/"typescript").exists():
        raise SystemExit("Run npm ci --ignore-scripts before building Scholar")
    subprocess.run(["node", tools/"typescript/bin/tsc", "--noEmit"], cwd=ROOT, check=True)
    subprocess.run(["node", ROOT/"packaging/core.cjs"], cwd=ROOT, check=True)
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp)/"bundle.js"
        resources = Path(tmp)/"workers.json"
        resources.write_text(json.dumps(workers))
        subprocess.run(["node", ROOT/"packaging/application.cjs", resources, output], cwd=ROOT, check=True)
        return output.read_bytes()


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
    bundle = application({"relaySource": relay, **{name+"Source": code for name, code in engines.items()}})
    with ZipFile(out.with_suffix(".tmp"), "w") as z:
        for name in FILES:
            data = (PLUGIN / name).read_bytes()
            if name == "bootstrap.js":
                data = bundle + b"\n" + data
            z.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    out.with_suffix(".tmp").replace(out)
    return out


if __name__ == "__main__":
    print(build())
