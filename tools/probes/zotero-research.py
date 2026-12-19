"""Linux/Xvfb probe. Run from any directory with one argument, a Zotero 10 installation."""
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from zipfile import ZipFile


def run(app_dir, work, probe_path=None):
    fixture = Path("/usr/share/doc/shared-mime-info/shared-mime-info-spec.pdf").read_bytes()
    if sha256(fixture).hexdigest() != "1105105461da67756d62221da6d998186df8f4456b398f54e22c0bc8c1699b6d":
        raise SystemExit("Unexpected sample PDF. No library opened.")
    (work / "fixture.pdf").write_bytes(fixture)

    # Same isolation strategy as tests/host-smoke.py, without an HTTP server or model.
    profile, data, app = work / "profile", work / "data", work / "app"
    (profile / "extensions").mkdir(parents=True)
    data.mkdir()
    shutil.copytree(app_dir, app, ignore=shutil.ignore_patterns(
        "updated", "updates", "active-update.xml", "lock", ".parentlock"))
    prefs = {
        "extensions.zotero.useDataDir": True, "extensions.zotero.dataDir": str(data),
        "extensions.zotero.firstRun": False, "extensions.zotero.firstRun2": False,
        "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
        "extensions.zotero.sync.autoSync": False, "extensions.zotero.httpServer.enabled": False,
        "extensions.zotero.automaticScraperUpdates": False, "extensions.autoDisableScopes": 0,
        "extensions.update.enabled": False, "app.update.auto": False, "app.update.enabled": False,
        "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 1,
        "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": 1,
    }
    (profile / "user.js").write_text("".join(
        f'user_pref("{k}", {json.dumps(v)});\n' for k, v in prefs.items()))

    # Load just the baseline catalog into a temporary probe plugin, never Scholar's startup.
    here = Path(__file__).resolve()
    probe = (probe_path or here.with_suffix(".js")).read_text().replace("__WORK__", json.dumps(str(work)))
    plugin_id = "research-probe@scholar.invalid"
    with ZipFile(here.parents[2] / "dist/scholar-0.4.2.xpi") as src, \
            ZipFile(profile / "extensions" / (plugin_id + ".xpi"), "w") as dest:
        manifest = json.loads(src.read("manifest.json"))
        manifest["applications"]["zotero"]["id"] = plugin_id
        manifest["name"] = "Scholar temporary research probe"
        del manifest["icons"]
        dest.writestr("manifest.json", json.dumps(manifest))
        dest.writestr("bootstrap.js", b"var Scholar = {};\n" + src.read("src/catalog.js") + b"\n" + probe.encode())

    env = dict(PATH="/usr/bin:/bin", LANG="C.UTF-8", HOME=str(work), TMPDIR=str(work),
               MOZ_ENABLE_WAYLAND="0", GDK_BACKEND="x11")
    command = ["xvfb-run", "-a", str(app / "zotero-bin"), "-app", str(app / "app/application.ini"),
               "-no-remote", "-profile", str(profile)]
    result = work / "result.json"
    with (work / "log").open("w") as log:
        proc = subprocess.Popen(command, env=env, cwd=work, stdout=log, stderr=log, start_new_session=True)
        try:
            deadline = time.monotonic() + 60
            while not result.exists() and proc.poll() is None and time.monotonic() < deadline:
                time.sleep(.2)
            if not result.exists():
                if probe_path:
                    raise SystemExit("Integration probe exited or timed out")
                raise SystemExit("Probe exited or timed out.\n" + (work / "log").read_text(errors="replace")[-1000:])
            print(result.read_text())
            if not json.loads(result.read_text())["ok"]:
                raise SystemExit(1)
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(timeout=10)


if __name__ == "__main__":
    if len(sys.argv) != 2 or not (Path(sys.argv[1]) / "zotero-bin").is_file():
        raise SystemExit("Usage: python tools/probes/zotero-research.py ZOTERO_DIR")
    with tempfile.TemporaryDirectory(prefix="scholar-research-") as tmp:
        run(Path(sys.argv[1]).resolve(), Path(tmp).resolve())
