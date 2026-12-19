"""Run the isolated Zotero integration suite using the pinned release as a download fixture."""
import os
from pathlib import Path
import subprocess
import sys

if len(sys.argv) not in (4,5):
    raise SystemExit("usage: opencode-smoke.py OPENCODE_TAR_GZ ZOTERO_DIR PDF [BETTER_NOTES_XPI]")
archive=Path(sys.argv[1]).resolve(strict=True)
subprocess.run([sys.executable,str(Path(__file__).with_name("host-smoke.py")),*sys.argv[2:]],
               env={**os.environ,"SCHOLAR_TEST_ARCHIVE":str(archive)},check=True)
