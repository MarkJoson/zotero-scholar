"""Exercise the shipped command as a black box, including PDF text extraction."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET

SCRIPT = Path(__file__).resolve().parents[1] / "plugin" / "publish.py"


class PublicationTest(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory(prefix="scholar-publish-")
        self.addCleanup(workspace.cleanup)
        self.temp = Path(workspace.name)
        self.pdf = self.temp / "chinese.pdf"

    def publish(self, paragraphs):
        source = dict(title="验证中文译文排版", paragraphs=paragraphs)
        (self.temp / "pages.json").write_text(json.dumps(source), encoding="utf-8")
        proc = subprocess.run(
            ["/usr/bin/python3", "-I", "-B", str(SCRIPT), str(self.temp)],
            capture_output=True, text=True, timeout=20,
        )
        result = json.loads(proc.stdout)
        self.assertEqual(proc.returncode, 0 if result.get("ok") else 1, proc.stderr)
        if result.get("ok"):
            self.assertTrue(self.pdf.read_bytes().startswith(b"%PDF-"))
        return result

    def extract(self):
        return subprocess.check_output(
            ["pdftotext", "-layout", str(self.pdf), "-"], encoding="utf-8", timeout=15
        )

    def test_page_refs_and_selectable_text(self):
        rows = [dict(id="a", pageIndex=0, text="Some words", translation="中文首段"),
                dict(id="b", pageIndex=23, text="Last words", translation="中文末段")]
        self.assertEqual(self.publish(rows), dict(ok=True, pages=1))
        content = self.extract()
        for term in ["中文首段", "中文末段", "原文 1", "原文 24"]:
            self.assertIn(term, content)
        self.assertNotIn("Last words", content)

    def test_invalid_inputs_preserve_previous_pdf(self):
        self.pdf.write_bytes(b"existing")
        for paragraphs in [[], [dict(pageIndex=-1, translation="正文")],
                           [dict(pageIndex=0, translation="译文\0不能截断")]]:
            self.assertIn("error", self.publish(paragraphs))
            self.assertEqual(self.pdf.read_bytes(), b"existing")

    def test_long_paragraph_survives(self):
        body = "这是一段用于验证长段落不会丢失的中文测试文本。" * 200
        result = self.publish([dict(id="p1", pageIndex=0, translation=body, text="原文")])
        self.assertTrue(result.get("ok"))
        self.assertGreater(result["pages"], 1)
        text = self.extract()
        self.assertEqual(text.count("\f"), result["pages"])
        self.assertEqual(text.count("原文 1"), result["pages"])
        for letter in "丢失段落。":
            self.assertEqual(text.count(letter), body.count(letter))

    def test_markup_is_literal(self):
        raw = "<b>粗体</b> & <script>alert('注入')</script>"
        self.assertTrue(self.publish([dict(id="m1", pageIndex=0, translation=raw, text=raw)]).get("ok"))
        self.assertIn(raw, self.extract())

    def test_pagination_leaves_space_for_margin_notes(self):
        # One line more than the first page holds. Keep the last two together.
        body = "\n".join(f"测试行{i:02d}" for i in range(34))
        result = self.publish([dict(id="p1", pageIndex=2, translation=body, text="原文")])
        self.assertEqual(result["pages"], 2)
        lines = [page.count("测试行") for page in self.extract().split("\f") if page.strip()]
        self.assertEqual(sum(lines), 34)
        self.assertGreaterEqual(min(lines), 2)
        xml = subprocess.check_output(["pdftotext", "-bbox", str(self.pdf), "-"], timeout=15)
        words = ET.fromstring(xml).findall(".//{*}word")
        rows = [word for word in words if word.text and "测试行" in word.text]
        self.assertEqual(len(rows), 34)
        for word in rows:
            self.assertLess(float(word.get("xMax")), 500)
            self.assertLess(float(word.get("yMax")), 780)

    def test_missing_translation_fails(self):
        for entry in [dict(id="x1", pageIndex=0, translation="", text="源文本"),
                      dict(id="x1", pageIndex=1, text="源文本")]:
            self.assertIn("error", self.publish([entry]))
            self.assertFalse(self.pdf.exists())


if __name__ == "__main__":
    unittest.main()
