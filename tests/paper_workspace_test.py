"""Exercise the embedded worker for paper workspaces without TeX inputs."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packaging"))
from build import latex_source


class PaperWorkspaceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def worker(self, **request):
        proc = subprocess.run(
            ["/usr/bin/python3", "-I", "-S", "-c", latex_source(), "paper",
             str(self.root), "", "PAPERKEY", json.dumps(request)],
            capture_output=True, timeout=100, check=True, env={
                "LANG": "C.UTF-8", "HOME": str(self.root), "PATH": "/usr/bin:/bin",
                "SCHOLAR_SECRET_TEST": "must-not-leak"
            }
        )
        return json.loads(proc.stdout)

    def test_empty_status_and_report_need_no_archive(self):
        status = self.worker(action="status")
        self.assertTrue(status["ok"])
        self.assertEqual(status["files"], [])
        report = self.worker(action="report")
        self.assertEqual(report["summary"]["files"], 0)
        listing = self.worker(action="list", path="src")
        self.assertEqual(listing["rows"], [])
        self.assertFalse((self.root / "source.tar").exists())

    def test_bash_persists_files_and_reports_changes(self):
        if not Path("/usr/bin/bwrap").is_file():
            self.skipTest("bubblewrap is not installed")
        first = self.worker(action="bash", command="printf 'hello\\n' > greeting.txt")
        self.assertNotIn("error", first)
        self.assertGreaterEqual(first.get("total", 0), 1)
        page = self.worker(action="read", path="greeting.txt")
        self.assertEqual(page["text"], "hello\n")
        second = self.worker(action="bash", command="printf 'more\\n' >> greeting.txt")
        self.assertNotIn("error", second)
        page = self.worker(action="read", path="greeting.txt")
        self.assertEqual(page["text"], "hello\nmore\n")
        diff = self.worker(action="diff")
        self.assertGreaterEqual(diff["total"], 1)
        status = self.worker(action="status")
        self.assertTrue(any(row["path"].endswith("greeting.txt") for row in status["files"]))
        self.worker(action="reset")
        listing = self.worker(action="list", path="src")
        self.assertEqual(listing["rows"], [])

    def test_edit_and_search_without_tex_or_bash(self):
        self.assertNotIn("error", self.worker(action="write", path="sub/notes.md", content="a\r\nb\r\n"))
        self.assertNotIn("error", self.worker(action="edit", path="src/sub/notes.md", oldText="b", newText="观察结果"))
        self.assertEqual(self.worker(action="read", path="sub/notes.md")["text"], "a\r\n观察结果\r\n")
        status = self.worker(action="status")
        self.assertNotIn("check", status["capabilities"])
        self.assertNotIn("reset", status["capabilities"])
        self.assertEqual(self.worker(action="search", query="观察")["rows"][0]["line"], 2)
        self.assertIn("error", self.worker(action="write", path="build/x", content="out"))
        self.assertEqual(self.worker(action="diff")["changes"][0]["path"], "src/sub/notes.md")


if __name__ == "__main__":
    unittest.main()
