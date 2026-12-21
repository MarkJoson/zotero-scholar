"""Local source and PDF reading-copy regression fixtures."""
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugin"))
import latex
import publish
from pdfqa_test import pdf_file, line


class SourceTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)

    def test_zip_preserves_project_and_rejects_links_and_traversal(self):
        source = self.root / "source.tar"
        link = zipfile.ZipInfo("symlink")
        link.external_attr = 0o120777 << 16
        for entry in [link, "../outside", "/absolute", "src/main.tex"]:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as project:
                project.writestr(entry, "Main text")
            source.write_bytes(buf.getvalue())
            if entry == "src/main.tex":
                latex.unpack(source, self.root)
                self.assertEqual((self.root / entry).read_text(), "Main text")
            else:
                with self.assertRaises(ValueError):
                    latex.unpack(source, self.root)

    def test_visual_and_missing_page_copy_preserves_figure_in_chinese_pdf(self):
        source = pdf_file(self.root / "original.pdf", line("Figure 1") + "40 300 200 300 re f\n", "")
        pages = [{"visual": True}, {"missing": True}]
        self.assertEqual(len(publish.extract({"source": source})["pages"]), 2)
        (self.root / "pages.json").write_text(json.dumps({
            "title": "Demo", "paragraphs": [{"translation": "图一", "pageIndex": 0}]
        }))
        result = publish.publish(self.root, {"source": source, "pages": pages})
        self.assertEqual(result["failedPreviews"], [])
        self.assertEqual(result["pageMap"], [0, 1])
        file = self.root / "chinese.pdf"
        images = subprocess.check_output(["pdfimages", "-list", file], text=True)
        self.assertGreaterEqual(images.count("image"), 2)
        text = subprocess.check_output(["pdftotext", file, "-"], text=True)
        self.assertIn("未识别正文", text)
        self.assertIn("图一", text)

    def test_ocr_requires_confidence_and_does_not_silently_use_low_score(self):
        with patch.object(Path, "is_file", return_value=True), patch.object(publish, "raster"), patch.object(publish, "run_tool") as run:
            for confidence in (15, 95):
                run.return_value = f"tsv\n5\t1\t1\t1\t1\t1\t2\t2\t3\t3\t{confidence}\tRecognized words\n".encode()
                result = publish.extract({"source": "test.pdf", "page": 1})
                self.assertEqual("text" in result, confidence == 95)


if __name__ == "__main__":
    unittest.main()
