"""Run /usr/bin/python3 -B tests/layout_test.py on a Linux TeX Live host."""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugin"))
from layout import layout_project
import latex


class LayoutTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.src = self.root / "src"
        self.src.mkdir()
        self.main = self.src / "main.tex"
        self.part = self.src / "body.tex"
        self.main.write_text(
            r"""\documentclass{article}
\usepackage{amsmath}
\begin{document}
\input{body}
\end{document}"""
        )
        self.part.write_text(
            r"""Table~\ref{tab:t}. Equation~\eqref{eq:f}.
\begin{table}[h!]
\centering
\caption{Wide table}\label{tab:t}
\begin{tabular}{cc}
One & Two \\
\rule{450pt}{1pt} & B \\
\end{tabular}
\end{table}
\begin{align}\label{eq:f}
a&=b
\end{align}
\begin{figure}[h]
\centering
\includegraphics[width=\linewidth]{example-image-a}
\caption{Figure}\label{fig:x}
\end{figure}
\vspace{-6pt}
Figure~\ref{fig:x}."""
        )

    def apply(self, plan=None):
        return layout_project(
            self.main, [self.main, self.part], {} if plan is None else plan
        )

    def test_compile_all_actions(self):
        targets = self.apply()
        self.assertEqual(
            [t["kind"] for t in targets], ["table", "equation", "figure", "spacing"]
        )
        self.assertEqual(targets[0]["file"], "body.tex")
        self.assertEqual((targets[0]["startLine"], targets[0]["endLine"]), (5, 8))
        original = self.part.read_text()
        self.apply({t["id"]: t["actions"][-1] for t in targets})
        updated = self.part.read_text()
        self.assertEqual(updated.count("\n"), original.count("\n"))
        self.assertIn(r"\ifdim\wd0>\linewidth", updated)
        self.assertIn(
            original[
                original.index(r"\begin{tabular}") : original.index(r"\end{table}")
            ].strip(),
            updated,
        )
        self.assertIn(r"\begin{figure}[!htbp]", updated)
        self.assertIn(r"\vspace{0pt}", updated)
        self.assertIn(r"\footnotesize \begin{align}", updated)
        out = self.root / "out"
        out.mkdir()
        result = latex.compile_pdf(
            self.main, self.src, out, self.root / "test.pdf", {}, targets
        )
        self.assertEqual(result["overfull"], 0)
        self.assertFalse(result["unresolved"])
        aux = (out / "scholar.aux").read_text()
        for key in ("tab:t", "eq:f", "fig:x"):
            self.assertIn("\\newlabel{" + key + "}{{1}", aux)

    def test_ignore_literal_text(self):
        self.part.write_text(
            r"""% \vspace{-4em}
\begin{verbatim}
\begin{figure}\end{figure}
\end{verbatim}
\verb|\begin{tabular}{c}a\end{tabular}|
\[a=b\]
\begin{equation*}
x = y
\end{equation*}"""
        )
        targets = self.apply()
        self.assertEqual([t["kind"] for t in targets], ["equation", "equation"])
        self.apply({targets[0]["id"]: "small"})
        self.assertIn("\\begingroup\\small \\[a=b\\]", self.part.read_text())
        self.assertNotIn("\\small \\begin{equation*}", self.part.read_text())

    def test_ids_stable_across_textual_edits(self):
        initial = self.apply()
        self.part.write_text(
            "\\paragraph{Additional heading}\n" + self.part.read_text()
        )
        updated = self.apply()
        self.assertEqual([t["id"] for t in initial], [t["id"] for t in updated])
        self.assertEqual(initial[0]["startLine"] + 1, updated[0]["startLine"])

    def test_figure_preserves_other_content(self):
        figure = next(t for t in self.apply() if t["kind"] == "figure")
        original = self.part.read_text()
        self.apply({figure["id"]: "float"})
        self.assertEqual(self.part.read_text(), original.replace("[h]", "[!htbp]"))

    def test_symbolic_width_and_crop(self):
        self.part.write_text(r"""\begin{figure*}
[t]
\includegraphics[width=.75\linewidth]{a.png}
\includegraphics[width=\textwidth,height=3in,trim=1 2 3 4]{b.pdf}
\end{figure*}""")
        (target,) = self.apply()
        self.apply({target["id"]: "compact"})
        result = self.part.read_text()
        self.assertIn(r"width=0.675\linewidth", result)
        self.assertIn(
            r"\scalebox{0.9}{\includegraphics[width=\textwidth,height=3in,trim=1 2 3 4]{b.pdf}}",
            result,
        )
        self.assertIn("[!tbp]", result)

    def test_disable_balance_without_touching_comments_or_other_commands(self):
        self.part.write_text("% \\balance\n\\balanced \\balance\n")
        [target] = self.apply()
        self.assertEqual(target["kind"], "balance")
        self.apply({target["id"]: "disable"})
        self.assertEqual(self.part.read_text(), "% \\balance\n\\balanced \\relax{}\n")

    def test_no_arbitrary_patches(self):
        targets = self.apply()
        for invalid in [
            {"../main.tex": "float"},
            {targets[0]["id"]: "small"},
            {targets[0]["id"]: "fit", targets[1]["id"]: "\\input{payload}"},
            [],
            {"x": {}},
        ]:
            before = [f.read_bytes() for f in (self.main, self.part)]
            with self.assertRaises(ValueError):
                self.apply(invalid)
            self.assertEqual(before, [f.read_bytes() for f in (self.main, self.part)])


if __name__ == "__main__":
    unittest.main()
