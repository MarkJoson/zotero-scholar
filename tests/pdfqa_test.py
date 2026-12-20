"""Independent fixtures for the rendered PDF quality checks."""

from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugin"))
import pdfqa as qa


def pdf_file(path, *pages):
    """A minimal letter-sized PDF with Unicode-free Helvetica fixture lines."""
    nodes = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Count {len(pages)} /Kids ["
        + " ".join(f"{4 + i * 2} 0 R" for i in range(len(pages)))
        + "] >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for ops in pages:
        nodes.extend(
            [
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 3 0 R >> "
                + f"/XObject << /Pic {4 + 2 * len(pages)} 0 R >> >> "
                + f"/Contents {len(nodes) + 2} 0 R >>",
                f"<< /Length {len(ops)} >>\nstream\n{ops}\nendstream",
            ]
        )
    nodes.append(
        "<< /Type /XObject /Subtype /Image /Width 4 /Height 4 /BitsPerComponent 8 /ColorSpace /DeviceGray /Length 16 >>\nstream\n****************\nendstream"
    )
    data = "%PDF-1.4\n"
    offsets = []
    for idx, obj in enumerate(nodes, 1):
        offsets.append(len(data))
        data += f"{idx} 0 obj\n{obj}\nendobj\n"
    xref = len(data)
    data += f"xref\n0 {len(nodes) + 1}\n0000000000 65535 f \n"
    data += "".join(f"{n:010} 00000 n \n" for n in offsets)
    data += (
        f"trailer << /Size {len(nodes) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    path.write_bytes(data.encode("ascii"))
    return path


PROSE = "The controller estimates the position of the robot. We show that an additional sensor can reduce the uncertainty of this estimate."


def line(text, x=70, y=680):
    return f"BT /F 9 Tf {x} {y} Td ({text}) Tj ET\n"


class QualityTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def check(self, pages, source=None):
        original = pdf_file(self.root / "original.pdf", *source) if source else None
        translated = pdf_file(self.root / "candidate.pdf", *pages)
        return qa.audit(original, translated)["issues"]

    def test_cover_and_blank_page(self):
        issues = self.check(
            ["", line("Content with an example"), "", line("More content")]
        )
        self.assertEqual(
            [
                (i["page"], i["severity"])
                for i in issues
                if i["kind"].startswith("blank")
            ],
            [(1, "error"), (3, "error")],
        )

    def test_short_cover_matching_original_requires_matching_visual_evidence(self):
        title = line("Title")
        body = line("Control experiments")
        original = [title, body]
        unchanged = self.check(original, original)
        self.assertEqual(
            [(i["kind"], i["severity"]) for i in unchanged],
            [("sparse_cover", "warning")],
        )
        for before, after in [
            (title + "60 290 350 300 re f\n", title),
            (title, line("Other")),
            (line("1"), line("1")),
            ("", ""),
        ]:
            with self.subTest(before=before, after=after):
                self.assertIn(
                    "blank_cover",
                    [
                        i["kind"]
                        for i in self.check([after, body], [before, body])
                        if i["severity"] == "error"
                    ],
                )

    def test_full_page_picture_and_short_ending_are_not_blank(self):
        picture = "q 520 0 0 680 50 60 cm /Pic Do Q\n"
        issues = self.check([picture, line("A short summary"), line("Done")])
        self.assertFalse(any(i["severity"] == "error" or i.get("confirmed") for i in issues))
        self.assertIn("blank_page", [i["kind"] for i in self.check([picture, line("2")])])

    def test_missing_figure_even_with_caption_and_page_count_unchanged(self):
        caption = line("Figure 1: A complete experiment", y=100)
        figure = "q 290 0 0 220 55 260 cm /Pic Do Q\n"
        other = line("Section 2: tests")
        source = [caption + figure, other]
        def lost(pages):
            return [i for i in self.check(pages, source) if i["kind"] == "image_loss" and i.get("confirmed")]
        self.assertEqual([i["originalPage"] for i in lost([caption, other])], [1])
        self.assertEqual(lost([other, caption + figure.replace("290", "190")]), [])

    def test_english_without_code_or_proper_names(self):
        self.assertTrue(qa._english("中文。" + PROSE))
        self.assertFalse(
            qa._english("中文 DOI: 10.1234/abcdefghijklmnopqrstuvwxyz0123456789")
        )
        self.assertFalse(qa._english("中文 `" + PROSE + "`"))
        self.assertFalse(
            qa._english(
                "Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho Sigma Tau."
            )
        )

    def test_references_and_appendix(self):
        issues = self.check(
            [
                line("REFERENCES", y=720) + line(PROSE),
                line(PROSE),
                line("APPENDIX", y=720) + line(PROSE),
            ]
        )
        self.assertEqual(
            [i["page"] for i in issues if i["kind"] == "untranslated"], [3]
        )

    def test_reference_markers(self):
        issues = self.check([line("See [1] and [??]")], [line("See [1] [2] [3]")])
        self.assertIn("citation_loss", [i["kind"] for i in issues])
        self.assertIn(
            "unresolved_reference",
            [i["kind"] for i in issues if i["severity"] == "error"],
        )

    def test_literal_question_marks_only_match_same_context_once(self):
        literal = line("The ?? operator")

        def levels(pages, source):
            return [
                i["severity"]
                for i in self.check(pages, source)
                if i["kind"] == "unresolved_reference"
            ]

        self.assertEqual(levels([literal], [literal]), ["warning"])
        self.assertEqual(levels([literal, literal], [literal]), ["warning", "error"])
        self.assertEqual(levels([line("different ?? line")], [literal]), ["error"])
        self.assertEqual(levels([literal], None), ["error"])
        for marker in ["??", "See [??]", "Fig. ??"]:
            self.assertEqual(levels([line(marker)], [line(marker)]), ["error"])

    def test_clipped_and_large_gap(self):
        issues = self.check(
            ["60 670 180 50 re f\n60 50 130 60 re f\n" + line("Outside", x=720)]
        )
        self.assertIn("layout_gap", [i["kind"] for i in issues])
        self.assertIn(
            "page_overflow", [i["kind"] for i in issues if i["severity"] == "error"]
        )

    def test_visual_overlap_threshold(self):
        self.assertTrue(qa._overlaps((0, 0, 1, 0.3), (0, 0, 1, 1)))
        self.assertFalse(qa._overlaps((0, 0, 1, 0.29), (0, 0, 1, 1)))
        self.assertFalse(qa._overlaps((0, 0, 0.01, 0.01), (0, 0, 0.01, 0.01)))
        self.assertFalse(qa._overlaps((0, 0, 1, 1), (0.5, 0.5, 0.5, 0.5)))

    def test_missing_caption_and_page_count_not_equivalent(self):
        f1 = line("Fig. 1: Control unit")
        f2 = line("Fig. 2: Restoration", y=640)
        self.assertIn("caption_loss", [i["kind"] for i in self.check([f1], [f1 + f2])])
        reflow = self.check([f1 + f2], [f1, f2])
        self.assertNotIn("caption_loss", [i["kind"] for i in reflow])
        self.assertFalse(any(i["severity"] == "error" for i in reflow))

    def test_reused_labels_not_confused_with_new_overlap(self):
        picture = "q 400 0 0 100 40 650 cm /Pic Do Q\n"
        label = line("Motion after the external perturbation", y=705)
        body = line("An independent sentence crosses the picture")
        self.assertFalse(self.check([picture + label], [picture + label]))
        changed = picture + line("Motion after a variable perturbation", y=705)
        self.assertFalse(any(i.get("confirmed") for i in self.check([changed], [picture + label])))
        crossing = picture + line("An independent sentence crosses the picture", x=370)
        self.assertTrue(any(i.get("confirmed") for i in self.check([crossing])))
        issues = self.check([picture + label + body], [picture + label])
        self.assertIn("image_overlap", [i["kind"] for i in issues])
        self.assertTrue(next(i for i in issues if i["kind"] == "image_overlap")["confirmed"])

    def test_actual_text_overlap_vs_columns_and_duplicate_layer(self):
        left = line("Left column contains enough regular text")
        right = line("Right column contains enough regular text", x=320)
        collide = line("Another line covering the first sentence", y=679)
        table = line("A wide table row intrudes into next column", x=202)
        issues = self.check([left + right, left + left, left + collide, table + right])
        self.assertEqual([(i["page"], i["kind"]) for i in issues if i.get("confirmed")],
                         [(3, "text_overlap"), (4, "text_overlap")])

    def test_float_void_needs_adjacent_picture_in_same_column(self):
        before = "".join(line("The new policy controls the aircraft.", y=y) for y in (695, 680, 665))
        picture = "q 160 0 0 100 70 120 cm /Pic Do Q\n"
        clean = before + "q 160 0 0 100 70 530 cm /Pic Do Q\n"
        misplaced = before + picture
        cases = [before, before + picture.replace("70 120", "360 120"),
                 before + line("This begins a separate section", y=100)]
        for page in cases:
            with self.subTest(page=page):
                baseline = clean if "/Pic" in page else before
                self.assertFalse(any(i.get("confirmed") for i in self.check([page], [baseline])))
        self.assertFalse(any(i.get("confirmed") for i in self.check([misplaced], [misplaced])))
        issues = self.check([misplaced], [clean])
        gap = next(i for i in issues if i["kind"] == "layout_gap")
        self.assertTrue(gap["confirmed"])
        self.assertGreater(gap["rect"][3] - gap["rect"][1], 0.4)

    def test_caption_gap_and_real_clipping(self):
        picture = "q 230 0 0 100 70 620 cm /Pic Do Q\n"
        caption = "Figure 1: Policy results"
        issues = self.check([
            picture + line(caption, y=180),
            line("The end of this equation is not visible", x=540),
            "q 220 0 0 100 520 620 cm /Pic Do Q\n",
        ], [picture + line(caption, y=600)])
        self.assertEqual([(i["page"], i["kind"]) for i in issues if i.get("confirmed")],
                         [(1, "caption_gap"), (2, "page_overflow"), (3, "page_overflow")])

    def test_sparse_cover_and_vanishing_body(self):
        full = "".join(line(PROSE, y=730 - 24 * n) for n in range(10))
        issues = self.check(
            [line("Unexpected title"), line("A single sentence.")], [full, full]
        )
        self.assertIn(
            "sparse_cover", [i["kind"] for i in issues if i["severity"] == "error"]
        )
        self.assertIn(
            "body_loss", [i["kind"] for i in issues if i["severity"] == "error"]
        )

    def test_missing_content_even_when_pages_are_equal(self):
        plain = line("The measured samples")
        numbers = line("Values 33.31, 5432, 2.88, and [8]")
        source = [plain, numbers, plain]
        reordered = self.check([numbers, plain, plain], source)
        self.assertFalse(any(i["kind"] == "page_evidence_loss" for i in reordered))
        missing = self.check([plain, plain, plain], source)
        self.assertEqual(
            [i["originalPage"] for i in missing if i["kind"] == "page_evidence_loss"],
            [2],
        )

    def test_nonsense_pdf_is_not_approved(self):
        broken = self.root / "broken.pdf"
        broken.write_text("Not a PDF")
        with self.assertRaises(ValueError):
            qa.audit(None, broken)


if __name__ == "__main__":
    unittest.main()
