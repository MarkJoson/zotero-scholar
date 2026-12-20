"""Exercise the same embedded, isolated worker invoked by Zotero."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packaging"))
from build import latex_source, latex_code, pack_worker


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.archive = self.root / "source.tar"
        self.document = r"""\documentclass{article}
\begin{document}
This is a test of the working copy.
\end{document}
"""
        self.archive.write_text(self.document)
        self.project = self.root / "project-job"

    def worker(self, mode="workspace", job="job", **request):
        proc = subprocess.run(
            ["/usr/bin/python3", "-I", "-S", "-c", latex_source(), mode,
             self.root, "", job, json.dumps(request)],
            capture_output=True, timeout=100, check=True, env={
                "LANG": "C.UTF-8", "HOME": str(self.root), "PATH": "/usr/bin:/bin",
                "SCHOLAR_SECRET_TEST": "must-not-leak"
            }
        )
        self.events = [json.loads(line) for line in proc.stderr.splitlines()]
        return json.loads(proc.stdout)

    def test_environment_and_live_output(self):
        result = self.worker(action="environment")
        self.assertTrue(result["ok"], result)
        self.assertTrue(result["tools"]["xelatex"]["path"])
        self.assertIn("pdftotext version", result["tools"]["pdftotext"]["version"])
        result = self.worker(action="bash", command="printf 阶段一; printf 检查 >&2; sleep .7; printf 完成")
        self.assertEqual(result["exitCode"], 0)
        self.assertEqual(result["stdout"], "阶段一完成")
        frames = [e for e in self.events if e["phase"] == "output"]
        self.assertTrue(any(e["stdout"] == "阶段一" and e["stderr"] == "检查" for e in frames))
        self.assertEqual(self.events[-1]["phase"], "exit")

    def test_native_repair_without_bash(self):
        broken = self.document.replace("This", r"\BadControl This")
        self.archive.write_text(broken)
        self.assertFalse(self.worker("baseline")["ok"])
        self.assertTrue(self.worker(action="search", path="logs", query="Undefined control sequence")["rows"])
        change = self.worker(action="edit", path="main.tex", oldText=r"\BadControl ", newText="")
        self.assertTrue(change["draft"])
        self.assertEqual(self.worker(action="diff")["changes"], change["changes"])
        self.assertTrue(self.worker(action="check")["ok"])
        self.assertTrue(self.worker("baseline")["cached"])
        self.assertEqual(self.archive.read_text(), broken)
        self.assertFalse(any((self.project / "logs").glob("*bash*")))

    def test_same_size_damaged_baseline_is_not_a_cache_hit(self):
        self.assertTrue(self.worker("baseline")["ok"])
        pdf = self.project / "baseline.pdf"
        pdf.write_bytes(b"X" * pdf.stat().st_size)
        self.assertNotIn("cached", self.worker("baseline"))
        self.assertTrue(pdf.read_bytes().startswith(b"%PDF-"))

    def test_dependency_builders_and_rollback(self):
        self.archive.write_text(self.document.replace("This", r"\cite{example} This").replace(
            r"\end{document}", "\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}"))
        first = self.worker("baseline")
        self.assertTrue(first["unresolved"])
        for font in ["../bad", "bad name", "bad;uname", 3]:
            self.assertIn("error", self.worker(action="build", tool="metafont", font=font))
        self.assertFalse(self.worker(action="build", tool="bibtex")["ok"])
        self.assertFalse(self.worker(action="status")["draft"])
        self.worker(action="write", path="refs.bib",
                    content="@book{example,author={A. Author},title={A Book},publisher={Test},year=2024}")
        result = self.worker(action="build", tool="bibtex")
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["artifact"], "src/main.bbl")
        self.assertFalse(self.worker(action="check")["unresolved"])

    def test_write_overwrite_and_persistence(self):
        self.assertNotIn("error", self.worker(action="write", path="notes/a.txt", content="hello\n"))
        self.assertEqual(self.worker(action="read", path="notes/a.txt")["text"], "hello\n")
        self.assertIn("error", self.worker(action="write", path="notes/a.txt", content="again"))
        self.assertNotIn("error", self.worker(action="write", path="notes/a.txt", content="again", overwrite=True))
        self.assertEqual(self.worker(action="read", path="notes/a.txt")["text"], "again")

    def test_adversarial_paths(self):
        self.worker(action="list")
        (self.project / "logs" / "bad").symlink_to(self.archive)
        for path in ("../source.tar", "/etc/passwd", "src/../logs", "logs/bad", "notes/../../x"):
            self.assertIn("error", self.worker(action="write", path=path, content="x"))
            self.assertIn("error", self.worker(action="read", path=path))

    def test_edit_unique_replace_all_and_errors(self):
        self.assertIn("error", self.worker(action="edit", path="src/main.tex", oldText="t", newText="T"))
        self.assertIn("error", self.worker(action="edit", path="src/main.tex", oldText="not present", newText="x"))
        self.assertNotIn("error", self.worker(action="edit", path="src/main.tex", oldText="working copy", newText="changed copy"))
        text = self.worker(action="read", path="src/main.tex")["text"]
        self.assertIn("changed copy", text)
        self.assertNotIn("error", self.worker(action="edit", path="src/main.tex", oldText="e", newText="E", replaceAll=True))
        text2 = self.worker(action="read", path="src/main.tex")["text"]
        self.assertNotIn("e", text2)
        self.assertIn("E", text2)

    def test_search_pagination_default_path(self):
        p1 = self.worker(action="search", query="e", limit=2)
        self.assertNotIn("error", p1)
        rows = p1["rows"]
        self.assertEqual(len(rows), 2)
        self.assertIsNotNone(p1["nextOffset"])
        for row in rows:
            self.assertEqual(set(row), {"path", "line", "text"})
            self.assertIn("main.tex", row["path"])
        p2 = self.worker(action="search", query="e", limit=2, offset=p1["nextOffset"])
        self.assertNotIn("error", p2)
        self.assertNotEqual(rows, p2["rows"])
        self.assertEqual(len(p2["rows"]), 2)

    def test_status_diff_report_and_reset(self):
        st = self.worker(action="status")
        self.assertNotIn("error", st)
        self.assertIn("draft", st)
        self.assertIsInstance(st["capabilities"], list)
        for action in ("write", "edit", "search", "status", "diff", "report", "reset"):
            self.assertIn(action, st["capabilities"])
        for action in ("diff", "report"):
            self.assertNotIn("error", self.worker(action=action))
        self.worker(action="write", path="notes/a.txt", content="x")
        self.assertTrue(self.worker(action="status")["draft"])
        self.assertEqual(self.worker(action="diff")["changes"][0]["path"], "src/notes/a.txt")
        for action in ("diff", "report"):
            self.assertNotIn("error", self.worker(action=action))
        self.assertNotIn("error", self.worker(action="edit", path="src/main.tex", oldText="working copy", newText="changed copy"))
        self.assertEqual(
            self.worker(action="read", path="src/main.tex")["text"],
            self.document.replace("working copy", "changed copy"),
        )
        self.assertNotIn("error", self.worker(action="reset"))
        self.assertEqual(self.worker(action="read", path="src/main.tex")["text"], self.document)

    def test_paths_and_pagination(self):
        names = [r["path"] for r in self.worker(action="list")["rows"]]
        self.assertEqual(names, ["build", "logs", "src"])
        page = self.worker(action="read", path="main.tex", limit=9, offset=4)
        self.assertEqual(page["text"], self.document[4:13])
        self.assertEqual(page["nextOffset"], 13)
        self.assertEqual(self.worker(action="read", path="src/main.tex")["text"], self.document)
        (self.project / "logs" / "bad").symlink_to(self.archive)
        for name in ("../source.tar", "/etc/passwd", "src/../logs", "logs/bad"):
            self.assertIn("error", self.worker(action="read", path=name))
        self.assertIn("error", self.worker(action="list", job="../../bad"))

    def test_source_errors_available_before_process_start(self):
        self.archive.write_text("\\documentclass{article}\n")
        result = self.worker("baseline")
        self.assertFalse(result["ok"])
        self.assertEqual(result["compiler"]["logs"], [])
        self.assertIn("error", result)
        self.assertEqual(self.events, [])

    def test_fork_copies_only_approved_revision_and_matching_baseline(self):
        self.assertTrue(self.worker("baseline")["ok"])
        state = json.loads((self.project / "baseline.json").read_text())
        for name in ("src-1", "src-2"):
            (self.project / name).mkdir()
            (self.project / name / "main.tex").write_text("% " + name + "\n" + self.document)
        (self.project / "state.json").write_text(json.dumps({
            "sha": state["sha"], "approved": "src-1", "draft": "src-2"
        }))
        self.assertTrue(self.worker("baseline")["ok"])
        self.assertIn("src-1", (self.project / "build/source/main.tex").read_text())
        self.assertTrue(self.worker(action="read", path="main.tex")["draft"])
        result = self.worker(job="fork", action="fork", **{"from": "job"})
        self.assertEqual(result, {"ok": True, "approved": True, "cached": True})
        child = self.root / "project-fork"
        self.assertFalse((child / "src-2").exists())
        log = next((self.project / "logs").glob("*.log"))
        self.assertEqual((child / "logs" / log.name).stat().st_ino, log.stat().st_ino)
        parent_log = self.project / "build/scholar.log"
        parent_bytes = parent_log.read_bytes()
        self.assertEqual((child / "build/scholar.log").stat().st_ino, parent_log.stat().st_ino)
        self.assertNotEqual((child / "baseline.pdf").stat().st_ino, (self.project / "baseline.pdf").stat().st_ino)
        self.assertTrue(self.worker("baseline", job="fork")["cached"])
        self.assertTrue(self.worker(job="fork", action="read", path="main.tex")["text"].startswith("% src-1"))
        self.assertTrue(self.worker(action="read", path="main.tex")["text"].startswith("% src-2"))
        self.assertIn("error", self.worker(job="fork", action="fork", **{"from": "job"}))
        self.assertTrue(self.worker("baseline", job="fork")["cached"])
        self.assertTrue(self.worker(job="fork", action="check")["ok"])
        self.assertNotEqual((child / "build/scholar.log").stat().st_ino, parent_log.stat().st_ino)
        self.assertEqual(parent_bytes, parent_log.read_bytes())

    def test_fork_rejects_links_and_uses_archive_for_old_jobs(self):
        result = self.worker(job="fork", action="fork", **{"from": "missing"})
        self.assertEqual(result, {"ok": True, "approved": False, "cached": False})
        self.assertFalse((self.root / "project-missing").exists())
        self.assertEqual(self.worker(job="fork", action="read", path="main.tex")["text"], self.document)
        self.project.mkdir()
        (self.project / "baseline.pdf").symlink_to(self.archive)
        (self.root / "project-link").symlink_to(self.project)
        for parent in ("../job", "link", "job", "new"):
            self.assertIn("error", self.worker(job="new", action="fork", **{"from": parent}))
            self.assertFalse((self.root / "project-new").exists())

    def test_error_evidence_and_retry(self):
        self.archive.write_text(self.document.replace("This", r"\CommandThatDoesNotExist This"))
        result = self.worker("baseline")
        self.assertFalse(result["ok"])
        self.assertIn("xelatex", result["error"])
        compiler = result["compiler"]
        self.assertEqual(compiler["exitCode"], 1)
        self.assertEqual([e["phase"] for e in self.events if e["phase"]!="output"], ["start", "exit"])
        self.assertTrue((self.project / "build" / "scholar.log").is_file())
        self.assertIn("CommandThatDoesNotExist", self.worker(action="read", path="build/source/main.tex")["text"])
        log = next(p for p in compiler["logs"] if p.endswith(".log"))
        self.assertIn("Undefined control sequence", (self.project / log).read_text())
        self.archive.write_text(self.document)
        self.assertTrue(self.worker(action="check")["ok"])
        self.assertTrue((self.project / "build" / "result.pdf").is_file())
        self.assertEqual(self.events[-1]["program"], "xdvipdfmx")
        self.assertEqual(self.events[-1]["exitCode"], 0)
        self.assertTrue(self.worker("baseline")["cached"])
        self.assertEqual(self.events, [])
        self.assertIn("Undefined control sequence", (self.project / log).read_text())
        self.archive.write_text(self.document.replace("test", "different test"))
        self.assertNotIn("cached", self.worker("baseline"))
        self.assertTrue(self.events)

    def shell(self, command):
        result = self.worker(action="bash", command=command)
        if os.environ.get("SCHOLAR_REQUIRE_BWRAP"):
            self.assertEqual(result.get("sandbox"), "bubblewrap", result)
        return result

    def test_shell_isolation_and_draft_lifecycle(self):
        result = self.shell(
            'test -z "$SCHOLAR_SECRET_TEST" && ! cat /etc/passwd 2>/dev/null && '
            'test ! -e ../source.tar && ! touch ../logs/no 2>/dev/null && ! touch ../build/no 2>/dev/null && '
            'echo ok && echo notice >&2 && sed -i "1i% testing" main.tex'
        )
        self.assertEqual(result["exitCode"], 0, result)
        self.assertEqual(result["stdout"], "ok\n")
        self.assertEqual(result["stderr"], "notice\n")
        self.assertIn("+% testing", result["changes"][0]["diff"])
        self.assertTrue(self.worker(action="read", path="main.tex")["text"].startswith("% testing"))
        self.assertEqual(self.worker(job="other", action="read", path="main.tex")["text"], self.document)
        self.assertIn("error", self.shell("ln -s /etc/passwd bad"))
        self.assertIn("error", self.worker(action="read", path="bad"))
        self.assertTrue(self.worker(action="reset")["ok"])
        self.assertEqual(self.worker(action="read", path="main.tex")["text"], self.document)
        self.assertEqual(self.archive.read_text(), self.document)

    def test_desktop_probe_failure_and_missing_isolation(self):
        code = latex_code().replace('probe = bubblewrap_probe(env)', 'probe = "bwrap: RTM_NEWADDR"')

        def run(worker, command):
            proc = subprocess.run(
                ["/usr/bin/python3", "-I", "-S", "-c", pack_worker(worker), "workspace", self.root, "", "job",
                 json.dumps(dict(action="bash", command=command))],
                capture_output=True, check=True, timeout=12)
            return json.loads(proc.stdout)

        result = run(code, "printf x >> once; echo 'bwrap: loopback' >&2; exit 1")
        self.assertEqual(result["sandbox"], "landlock+seccomp")
        self.assertEqual(result["sandboxProbe"], "bwrap: RTM_NEWADDR")
        self.assertEqual(result["exitCode"], 1)
        self.assertEqual(self.worker(action="read", path="once")["text"], "x")
        canary = self.root / "private"
        canary.write_text("private")
        private = run(code, f"""python3 - <<'PY'
from pathlib import Path
import os, socket
outside = Path({str(canary)!r})
for action in (socket.socket, outside.read_bytes, lambda: outside.write_text('bad'),
               lambda: Path('../build/no').write_text('bad'), lambda: Path('../logs/no').write_text('bad')):
    try:
        action()
    except PermissionError:
        continue
    raise Exception('unexpected access')
os.chmod(outside, 0)
PY
""")
        self.assertEqual(private["exitCode"], 0, private)
        self.assertEqual(canary.read_text(), "private")
        self.assertNotEqual(canary.stat().st_mode & 0o777, 0)
        blocked = run(code.replace("libseccomp.so.2", "missing-scholar-library.so"), "echo bad >> once")
        self.assertEqual(blocked["exitCode"], 125)
        self.assertIn("landlock+seccomp", blocked["error"])
        self.assertEqual(self.worker(action="read", path="once")["text"], "x")

    def test_background_shell_cannot_change_persisted_draft(self):
        result = self.shell("echo initial > report; (sleep .3; echo changed > report) &")
        self.assertEqual(result["exitCode"], 0, result)
        self.assertEqual(self.shell("sleep .5; cat report")["stdout"], "initial\n")

    def test_verified_repair_reuses_translation_and_survives_bad_draft(self):
        self.assertTrue(self.worker("baseline")["ok"])
        original = self.worker("prepare")
        (self.root / "zh.json").write_text(json.dumps({r["id"]: "中文译文。" for r in original["segments"]}))
        (self.root / "chinese.pdf").write_bytes(b"untouched")
        self.assertTrue(self.shell("sed -i '1i% valid edit' main.tex")["draft"])
        self.assertTrue(self.worker("baseline")["cached"])
        self.assertTrue(self.worker(action="check")["ok"])
        self.assertEqual(self.worker("saved"), original)
        self.assertEqual(self.worker("prepare"), original)
        self.assertTrue(self.worker("baseline")["cached"])
        self.shell("sed -i 's/This/\\\\invalidcommand This/' main.tex")
        self.assertFalse(self.worker(action="check")["ok"])
        self.assertEqual((self.root / "chinese.pdf").read_bytes(), b"untouched")
        self.assertEqual(self.worker("prepare"), original)
        trial = self.worker("trial")
        self.assertTrue(trial["pdfReady"])
        self.assertIn("中文译文", self.worker(action="read", path="build/source/main.tex")["text"])
        self.assertTrue((self.project / "build" / "baseline.pdf").is_file())
        self.assertEqual(trial["reference"], "baseline")
        self.assertEqual((self.root / "chinese.pdf").read_bytes(), b"untouched")
        self.assertTrue(self.worker("compile")["pdfReady"])
        self.worker(action="reset")
        self.assertTrue(self.worker(action="read", path="main.tex")["text"].startswith("% valid edit"))
        self.assertEqual(self.archive.read_text(), self.document)


if __name__ == "__main__":
    unittest.main()
