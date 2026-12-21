"""Run with /usr/bin/python3 -B tests/latex_test.py on a Linux TeX Live host."""

import gzip
import io
import json
import os
import socket
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugin"))
import latex as engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packaging"))
from build import latex_source


def archive(entries):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, data in entries:
            info = tarfile.TarInfo(name)
            if data is None:
                info.type = tarfile.SYMTYPE
                info.linkname = "other.tex"
                tf.addfile(info)
            else:
                data = data.encode()
                info.size = len(data)
                tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


class LatexTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "source.tar"

    def run_worker(self, mode, *args):
        process = subprocess.run(
            ["/usr/bin/python3", "-I", "-S", "-c", latex_source(), mode, self.root, *args],
            capture_output=True,
            timeout=60,
            check=True,
            env={"LANG": "C.UTF-8", "HOME": str(self.root), "PATH": "/usr/bin:/bin"},
        )
        return json.loads(process.stdout)

    def translate(self, mapping):
        (self.root / "zh.json").write_text(json.dumps(mapping))
        return self.run_worker("compile")

    def plan(self, body):
        tex = "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}"
        self.source.write_bytes(tex.encode())
        result = self.run_worker("prepare")
        return [r["text"] for r in result["segments"]]

    def test_audit_uses_compiled_source_even_with_a_stale_download(self):
        self.plan("One sentence.")
        segment = self.run_worker("prepare")["segments"][0]
        self.assertNotIn("error", self.run_worker("baseline"))
        self.assertFalse((self.root / "original.pdf").exists())
        payload = {segment["id"]: "一句话。"}
        report = self.translate(payload)
        self.assertEqual(report["originalPages"], 1)
        self.assertEqual(report["reference"], "baseline")
        (self.root / "original.pdf").write_bytes(b"unrelated download")
        self.assertEqual(self.run_worker("trial")["originalPages"], 1)

    def test_continuous_latex(self):
        paragraphs = [
            r"We train \emph{without} LPF using $x_{hidden}$ and \(Y\) as in Fig.~\ref{private}." + "\n"
            + r"See \citep[page 4]{source} for details.",
            r"\emph{Without} an action filter, \textbf{strong \textit{oscillations}} occur.",
            r"Use \textcolor{violet}{color} for emphasis.",
            "Before $x$ literal [[1]] text $y$ after.",
            " $z$ ".join(["word"] * 14),
        ]
        self.assertEqual(self.plan("\n\n".join(paragraphs)), paragraphs)

    def test_structural_boundaries(self):
        for gap in [
            "\n \t\n", " % hidden comment\n", " & ", r" \\ ", r"\item ",
            r"\begin{equation}x\end{equation}", r"\[x\]", r"$$x$$",
            r"\unknown{value}", r"\input{other}", r"\label{identifier}",
            r"\iffalse private\fi ", r"\verb|private|", r"\par ",
        ]:
            with self.subTest(gap=gap):
                self.assertEqual(self.plan("Before"+gap+"After"), ["Before","After"])
        self.assertEqual(
            self.plan(
                r"""\section{Short title}
First \footnote{Important note} sentence.
\caption{Caption \emph{with} formatting} Next text.
\begin{tabular}{rr}Speed & Value \\ Error & Time\end{tabular}"""
            ),
            [
                "Short title", "First", "Important note", "sentence.",
                r"Caption \emph{with} formatting", "Next text.",
            ],
        )

    def test_only_captions_inside_floats_and_no_math_statements(self):
        self.source.write_bytes(archive([
            ("main.tex", r"""\documentclass{article}
\newtheorem{custom}{Theorem}
\begin{document}
First paragraph.
\begin{table*}\caption[Short heading]{Long heading with \textbf{bold} text.}
\input{cells}
\begin{tabular}{cc}Name & Score\\ Alice & 99\end{tabular}
Table note.\end{table*}
\begin{figure}\textbf{Diagram text.}
\begin{subfigure}{.4\linewidth}\caption{Left plot}\end{subfigure}
\caption{Whole plot}\end{figure}
\begin{definition}Not sent.\end{definition}
\begin{theorem*}[Named]Not sent.\end{theorem*}
\begin{custom}A theorem. \input{statement}\end{custom}
\begin{lemma}A lemma.\end{lemma}
\begin{equation}\text{not prose} = x\end{equation}
\begin{IEEEeqnarray*}{rCl}x &=& \text{Do not translate}\end{IEEEeqnarray*}
Last paragraph.
\end{document}"""),
            ("cells.tex", r"More cells.\caption{Nested caption}"),
            ("statement.tex", "An included statement."),
        ]))
        segments = self.run_worker("prepare")["segments"]
        self.assertEqual([s["text"] for s in segments], [
            "First paragraph.", "Short heading", r"Long heading with \textbf{bold} text.",
            "Nested caption", "Left plot", "Whole plot", "Last paragraph."
        ])

    def test_commentary_using_theorem_counters_is_prose_and_old_maps_still_load(self):
        self.source.write_bytes(archive([("main.tex", r"""\documentclass{article}
\newtheorem{formal}{Theorem}
\newtheorem{rmk}[formal]{Remark}
\newtheorem*{observationnote}{Note}
\newtheorem{named}{Definition}
\begin{document}
Body text.
\begin{formal}Not sent.\end{formal}
\begin{named}Not sent.\end{named}
\begin{rmk}Discuss the result $x$ and \cite{author}.\end{rmk}
\begin{observationnote}An explanatory note.\end{observationnote}
\end{document}""")]))
        rows = self.run_worker("prepare")["segments"]
        self.assertEqual([row["text"] for row in rows], [
            "Body text.", r"Discuss the result $x$ and \cite{author}.", "An explanatory note."
        ])
        (self.root / "zh.json").write_text(json.dumps({rows[0]["id"]: "正文"}))
        self.assertEqual(self.run_worker("saved")["segments"], rows[:1])

    def test_existing_block_editions_remain_readable(self):
        self.plan(r"Text.\begin{tabular}{l}Hidden cell\end{tabular}")
        src = self.root / "old"
        src.mkdir()
        engine.unpack(self.source, src)
        _, old = engine.project(src, prose_only=False)
        self.assertEqual(len(old), 2)
        (self.root / "zh.json").write_text(json.dumps({r[3]: "旧版" for r in old}))
        self.assertEqual(len(self.run_worker("saved")["segments"]), 2)
        self.assertEqual(len(self.run_worker("prepare")["segments"]), 1)

    def test_split_only_between_whole_expressions(self):
        line = r"The \emph{policy} uses $r_t$, $u_t$ and \cite{key} for training."
        long = " ".join([line] * 180)
        blocks = self.plan(long)
        self.assertGreater(len(blocks), 1)
        self.assertEqual(" ".join(blocks), long)
        self.assertTrue(all(len(b)<=4600 and b.endswith(".") for b in blocks))

    def test_empty_join_and_moved_reference(self):
        source = r"The \textit{motion tracking} term tracks $x$ and $y$, see Fig.~\ref{fig:x}."
        target = r"如图~\ref{fig:x} 所示，\textit{运动跟踪}项跟踪 $x$ 和 $y$。"
        self.assertEqual(self.plan(source), [source])
        self.assertEqual(engine.render_block(source, target), target)
        for wrong in (target.replace("$x$", ""),target.replace("fig:x","fig:y"),target+"$x$",target.replace("}项","项")):
            self.assertIsNone(engine.render_block(source,wrong))
        self.assertNotIn(r"\input", engine.render_block("plain", r"中文 \input{abc}"))

    def test_visible_arguments_and_include_order(self):
        self.assertEqual(self.plan(
            r"\hyperref[methods]{See our results.} \colorbox{yellow}{Only the left robot succeeds.}"
        ), ["See our results.","Only the left robot succeeds."])
        self.source.write_bytes(archive([
            ("main.tex", r"\documentclass{article}\begin{document}Before\input{one}Between\input{two}After\end{document}"),
            ("one.tex", r"First\input{inner}\iffalse\input{hidden}\fi"),
            ("inner.tex", r"Inside\input{one}"),
            ("two.tex","Last"),
            ("hidden.tex","Hidden"),
        ]))
        rows=self.run_worker("prepare")["segments"]
        self.assertEqual([r["text"] for r in rows],["Before","First","Inside","Between","Last","After"])

    def test_adversarial_block_output(self):
        self.assertEqual(self.plan(r"A \texttt{runner} starts."),[r"A \texttt{runner} starts."])
        self.assertIsNone(engine.render_block(r"The \textit{long} runner.",r"\textit{}跑步者。"))
        self.assertIsNone(engine.render_block("Plain.",'{"text":"正文"}'))
        self.assertNotIn("\n\n", engine.render_block("Use $x$.","用 $x$。\n\n下一句。"))
        self.assertNotEqual(engine.translated_numbers(r"42\%"),engine.translated_numbers("42"))
        self.assertEqual(engine.translated_numbers(r"42\%"),engine.translated_numbers("42％"))

    def test_translated_emphasis_survives_pdf_rebuild(self):
        self.plan(r"\paragraph{Relabeling.} We relabel \textit{multi-step} goals with $g$." +
                  "\n\n" + r"We follow \textbf{these} goals.")
        title, body, other = [s["id"] for s in self.run_worker("prepare")["segments"]]
        report = self.translate({title:"事后指令重标记。",body:"我们对 *多步* 目标 $g$ 进行重标记。",other:"我们遵循这些目标。"})
        self.assertTrue(report["pdfReady"])
        self.assertFalse([i for i in report["issues"] if i["kind"] == "inline_fallback"])
        text = subprocess.check_output(["pdftotext",self.root/"chinese.pdf","-"]).decode()
        self.assertNotIn("We relabel", text)
        self.assertIn("多步", text)
        self.assertNotIn("*", text)

    def test_style_recovery_preserves_source_atoms(self):
        original = r"We \emph{use} $a*b*c$ and \textbf{test} \cite{ref}."
        self.assertEqual(engine.render_block(original, r"*使用* $a*b*c$ 并 **测试** \cite{ref}。"),
                         r"\emph{使用} $a*b*c$ 并 \textbf{测试} \cite{ref}。")
        self.assertIsNone(engine.render_block(original, r"*使用* $a*b*c$ 并 **测试** \cite{other}。"))
        self.assertIsNone(engine.render_block(original, r"*使用* 并 **测试** \cite{ref}。"))
        self.assertIsNone(engine.render_block(original, r"*使用* $a*b*c$ 并 **测试** \cite{ref} $x$。"))
        self.assertNotIn(r"\input", engine.render_block(r"\textit{Use} $x$.",r"*使用* $x$ \input{bad}。"))
        self.assertEqual(engine.render_block(r"\textbf{Our model.}", "模型。"), r"\textbf{模型。}")

    def test_floatbox_caption_and_previous_edition(self):
        body = (r"Body." + "\n" + r"\begin{figure}\floatbox[{\capbeside}]{figure}[\FBwidth]"
                r"{\caption{A maze with $g$.}\label{fig:x}}{Image content.}\end{figure}")
        self.assertEqual(self.plan(body), ["Body.", "A maze with $g$."])
        first = self.run_worker("prepare")["segments"][0]
        (self.root / "zh.json").write_text(json.dumps({first["id"]: "正文。"}))
        self.assertEqual(self.run_worker("saved")["segments"], [first])

    def test_fallback_local_and_repairable(self):
        self.plan("The robot tracks $x$.\n\nAnother sentence.\n\nA third sentence.")
        rows = self.run_worker("prepare")["segments"]
        a,b,c = [s["id"] for s in rows]
        report = self.translate({a:"机器人跟踪。",b:"其他句子。",c:""})
        self.assertTrue(report["pdfReady"])
        self.assertEqual([i["id"] for i in report["issues"] if i["kind"]=="inline_fallback"],[a,c])
        pdf = subprocess.check_output(["pdftotext",self.root/"chinese.pdf","-"]).decode()
        self.assertIn("The robot",pdf)
        self.assertIn("其他句子",pdf)
        self.assertIn("A third sentence",pdf)
        fixed = self.translate({a:"机器人跟踪 $x$。",b:"其他句子。",c:"第三句。"})
        self.assertFalse(any(i["kind"]=="inline_fallback" for i in fixed["issues"]))

    def test_saved_v3_edition_still_compiles(self):
        self.plan(r"The \textit{motion tracking} term.")
        root = self.root / "src"
        root.mkdir()
        engine.unpack(self.source, root)
        _, old = engine.project(root, blocks=False)
        values = {s[3]:"旧译" for s in old}
        self.assertEqual(len(values), 3)
        self.assertTrue(self.translate(values)["pdfReady"])
        self.assertEqual([s["id"] for s in self.run_worker("saved")["segments"]], list(values))
        self.assertEqual(len(self.run_worker("prepare")["segments"]),1)

    def test_arxiv_front_matter_and_appendix(self):
        tex = r"""\pdfoutput=1
\documentclass[journal]{IEEEtran}
\newcommand{\teaser}{\small{The first page contains an overview of our approach to robot learning.}}
\begin{document}
\iffalse Hidden text should never go to the model. \fi
\multirow{2}{4cm}{Robot speed}
\appendix{Additional experiments}
\end{document}"""
        main = self.root / "main.tex"
        main.write_text(tex)
        (self.root / "ieeetran.cls").touch()
        segments = [
            (main, a, b, str(i), tex[a:b])
            for i, (a, b) in enumerate(engine.spans(tex, True))
        ]
        self.assertEqual(
            [r[-1] for r in segments],
            [
                "The first page contains an overview of our approach to robot learning.",
                "Robot speed",
                "Additional experiments",
            ],
        )
        engine.rebuild(main, segments, {"0": "概览", "1": "速度", "2": "补充实验"})
        result = main.read_text()
        self.assertNotIn(r"\pdfoutput", result)
        self.assertIn(r"\documentclass[journal]{ieeetran}", result)
        self.assertIn(r"\multirow{2}{4cm}{速度}", result)
        self.assertIn(r"\appendix{补充实验}", result)
        self.assertIn(r"\small{概览}", result)

    def test_prose_audit(self):
        self.assertEqual(
            engine.translated_numbers("August 9, 2022"),
            engine.translated_numbers("2022 年 8 月 9 日"),
        )
        self.assertNotEqual(
            engine.translated_numbers("August 9, 2022"),
            engine.translated_numbers("2022 年 7 月 9 日"),
        )
        source = "The robot can walk at speeds of up to 1.2 meters per second."
        segments = [(self.root / "main.tex", 0, len(source), "a", source)]

        def issues(text):
            return [i["kind"] for i in engine.check_prose(segments, {"a": text})]

        self.assertEqual(issues(source), ["untranslated_segment"])
        self.assertEqual(issues("机器人行走速度可达每秒 1.3 米。"), ["numeric_change"])
        self.assertEqual(issues("机器人行走速度可达每秒 1.2 米。"), [])

    def test_typographic_equivalents_and_changed_numbers(self):
        numbers = engine.translated_numbers
        self.assertEqual(numbers("100-meter dash, 3D, two seconds"), numbers("百米冲刺、三维、两秒"))
        self.assertNotEqual(numbers("two seconds"), numbers("三秒"))
        self.assertEqual(numbers("− 3.5 %, 4E−2"), numbers("-3.5％，4e-2"))
        self.assertEqual(numbers("Fig-3, 4-6"), numbers("图3，4至6"))
        for before, after in [
            ("−3.5", "3.5"), ("±0.2", "+0.2"), ("5%", "5"),
            ("1e-3", "1e+3"), ("1e-3", "1 and 3"), ("1.3", "1.2"),
        ]:
            with self.subTest(before=before, after=after):
                self.assertNotEqual(numbers(before), numbers(after))

    def test_inline_reordering_keeps_real_number_changes(self):
        rows = [(self.root / "main.tex",0,1,"a","After 3 tests we find the following in Fig."),
                (self.root / "main.tex",2,3,"b","with 4 models.")]
        units = [{"id":"a","parts":["a","b"]}]
        def numbers(text):
            return [i for i in engine.check_prose(rows, {"a":"如图","b":text}, units) if i["kind"]=="numeric_change"]
        self.assertFalse(numbers("所示，在 3 次试验中使用了 4 个模型。"))
        self.assertEqual(len(numbers("所示，在 2 次试验中使用了 4 个模型。")), 1)

    def test_unresolved_reference_is_readable_and_trials_do_not_replace_it(self):
        self.source.write_text(r"\documentclass{article}\begin{document}See missing reference~\ref{missing}.\end{document}")
        segment=self.run_worker("prepare")["segments"][0]
        report=self.translate({segment["id"]:"参见未解析的引用"})
        self.assertTrue(report["unresolved"] and report["pdfReady"])
        self.assertTrue(any(i.get("confirmed") and i["kind"]=="references" for i in report["issues"]))
        pdf=self.root / "chinese.pdf"
        before=pdf.read_bytes()
        (self.root / "zh.json").write_text(json.dumps({segment["id"]:"另一种排版"}))
        self.assertTrue(self.run_worker("trial")["pdfReady"])
        self.assertNotEqual((self.root / "candidate.pdf").read_bytes(),before)
        self.assertEqual(pdf.read_bytes(),before)

    def test_compiler_evidence_preserves_hints_without_false_charges(self):
        quiet = ["Label(s) may have changed.", "Label 'name' multiply defined.",
                 "Missing character: There is no \u200b (U+200B) in font test!"]
        for line in quiet:
            result = list(engine.compiler_findings(line, True))
            self.assertTrue(result and not any(i["confirmed"] for i in result), line)
        self.assertFalse(list(engine.compiler_findings("Some font shapes were not available.", False)))
        findings = list(engine.compiler_findings(
            "LaTeX Warning: Citation 'missing' undefined.\n"
            "Missing character: There is no 中 (U+4E2D) in font test!", False))
        self.assertEqual([i["kind"] for i in findings if i["confirmed"]], ["references", "glyphs"])

    def test_reference_identity_allows_renumbering_and_independent_counters(self):
        before = engine.references("\\newlabel{eq:energy}{{1}{4}}\n\\newlabel{fig:robot}{{2}{5}}\n"
                                   "\\bibcite{smith}{{1}{2018}}\n\\bibcite{lee}{2}\n")
        self.assertEqual(len(before), 4)
        def confirmed(after):
            return [i for i in engine.numbering_findings(before, after) if i["confirmed"]]
        for after in (before, {**before, "newlabel:eq:energy":"2"},
                      {**before, "bibcite:smith":"2", "bibcite:lee":"1"},
                      {**before, "newlabel:eq:extra":"1"}):
            self.assertFalse(confirmed(after))
        for key in before:
            self.assertTrue(confirmed({k:v for k,v in before.items() if k != key}))
            self.assertTrue(confirmed({**before, key:""}))
        clash = confirmed({**before, "bibcite:lee":"1"})
        self.assertEqual(clash[0]["keys"], ["bibcite:lee", "bibcite:smith"])

    def test_missing_translated_content_verifies_rendered_source_and_reflow(self):
        original = "We trained a policy for this task and measured the final return across all independent trials."
        expected = "我们为此任务训练了一个策略，并在所有独立试验中测量最终回报。"
        rows = [(self.source, 0, len(original), "key", original)]
        def issues(source, target, fallbacks=(), captions=()):
            return list(engine.rendered_losses([{"text":source}], [{"text":target}], rows,
                                               {"key":expected}, fallbacks, captions))
        self.assertFalse(issues(original, "新一页\n"+expected))
        self.assertFalse(issues("macro not rendered", "无对应正文"))
        self.assertFalse(issues(original, "无对应正文", fallbacks={"key"}))
        for ids, kind in [([], "body_loss"), (["key"], "caption_loss")]:
            result, = issues(original, "无对应正文", captions=ids)
            self.assertTrue(result["confirmed"])
            self.assertEqual((result["kind"], result["id"], result["originalPage"]), (kind, "key", 1))

    def test_untranslated_caption_skips_proper_names(self):
        self.plan(r"\begin{figure}\caption{Training results on different robot platforms.}\end{figure}" +
                  r"\begin{table}\caption{OpenAI DeepMind NASA}\end{table}")
        segments = self.run_worker("prepare")["segments"]
        report = self.translate({s["id"]: s["text"] for s in segments})
        self.assertTrue(report["pdfReady"])
        self.assertEqual([i["id"] for i in report["issues"]
                          if i["kind"]=="untranslated_segment" and i.get("confirmed")], [segments[0]["id"]])

    def test_prose_severity(self):
        def review(sources, output=None):
            rows = [(self.root / "main.tex", 0, len(s), i, s) for i, s in enumerate(sources)]
            return list(engine.check_prose(rows, dict(enumerate(output or sources))))

        names = "IEEE ICRA IROS RSS CoRL NeurIPS ICML ACM"
        short = "The robot can walk at speeds of up to 1.2 meters per second."
        sentence = "We evaluate the policy in the real world with multiple robots."
        long = sentence + " " + short
        # A translated heading alone should not conceal a whole copied paragraph.
        mixed = review(["Training. " + long], ["训练（Training）。" + long])
        self.assertEqual([i["kind"] for i in mixed if i.get("confirmed")], ["untranslated_segment"])
        self.assertFalse([i for i in review(["Training. " + long], ["训练（Training）。" + names])
                          if i.get("confirmed")])
        for source in (names, short, sentence):
            self.assertEqual([i["severity"] for i in review([source])], ["warning"])
        self.assertEqual([i["severity"] for i in review([long])], ["error"])
        self.assertEqual(
            [i["severity"] for i in review([short, sentence])], ["error", "error"]
        )
        separate = review([short, names, sentence])
        self.assertTrue(separate)
        self.assertTrue(all(i["severity"] == "warning" and not i.get("confirmed")
                            for i in separate))
        affiliations = "Department of Science and Engineering at the University of Technology, " * 5
        affiliation_issues = review([affiliations])
        self.assertTrue(affiliation_issues)
        self.assertTrue(all(i["severity"] == "warning" and not i.get("confirmed")
                            for i in affiliation_issues))
        warnings = review([long], ["真实机器人实验"])
        self.assertEqual([i["kind"] for i in warnings], ["short_translation", "numeric_change"])
        self.assertTrue(all(i["severity"] == "warning" and not i.get("confirmed")
                            for i in warnings))
        swapped = review(["The score rose from 12 to 19."], ["得分从 19 升至 12。"])
        self.assertEqual([i["kind"] for i in swapped], ["numeric_order"])
        self.assertTrue(all(i["severity"] == "warning" and not i.get("confirmed")
                            for i in swapped))
        self.assertFalse(review(["From 12 to 19."], ["从 12 到 19。"]))
        self.assertFalse(review(["Apply 30 N from 8 to 11 seconds."], ["从 8 到 11 秒施加 30 N。"]))

    def test_prose(self):
        tex = (
            "\\documentclass{article}\n"
            "\\title{A Short Title}\n"
            "\\begin{document}\n"
            "\\section{Introduction}\n"
            "% a private comment\n"
            "Plain text before $x^2 + y^2$ and a citation \\cite{smith2020} here.\n"
            "\\begin{equation}\n"
            "E = mc^2 \\label{eq:energy}\n"
            "\\end{equation}\n"
            "Trailing prose stays.\n"
            "\\end{document}"
        )
        found = list(engine.spans(tex, True))
        self.assertTrue(found)
        rebuilt, cursor = [], 0
        for start, end in found:
            self.assertGreaterEqual(start, cursor)
            self.assertLess(start, end)
            self.assertLessEqual(end, len(tex))
            rebuilt.append(tex[cursor:start])
            rebuilt.append(tex[start:end].upper())
            cursor = end
        rebuilt.append(tex[cursor:])
        out = "".join(rebuilt)
        for protected in (
            "$x^2 + y^2$",
            "\\cite{smith2020}",
            "% a private comment",
            "\\label{eq:energy}",
            "E = mc^2",
        ):
            self.assertIn(protected, out)
        self.assertIn("A SHORT TITLE", out)
        self.assertIn("PLAIN TEXT BEFORE", out)
        self.assertIn("TRAILING PROSE STAYS.", out)

    def test_bad_archives(self):
        example = r"\documentclass{article}\begin{document}Paper text.\end{document}"
        for entries in [
            [("../escape", "oops")],
            [("sym.tex", None)],
            [("/etc/passwd", "oops")],
            [("main.tex", example), ("main.tex", example)],
            [("readme.txt", "no TeX sources")],
        ]:
            self.source.write_bytes(archive(entries))
            with self.assertRaises((OSError, ValueError)):
                engine.work("prepare", self.root)

    def test_declared_root_only_when_unambiguous_and_overridable(self):
        doc = r"\documentclass{article}\begin{document}Content in the paper.\end{document}"
        names = ["extra.tex", "paper/main.tex"]
        for rows in [[names[1]], names, ["../wrong.tex"], [None]]:
            manifest = {"sources": [{"usage": "toplevel", "filename": n} for n in rows]}
            self.source.write_bytes(archive([(n, doc) for n in names] + [("00README.json", json.dumps(manifest))]))
            result = self.run_worker("prepare")
            if rows == [names[1]]:
                self.assertEqual(result["main"], names[1])
                self.assertEqual(result["alternatives"], names)
                self.assertIn("00README", result["mainReason"])
                self.assertEqual(self.run_worker("prepare", names[0])["main"], names[0])
            else:
                self.assertEqual(result["mainChoices"], names)

    def test_editor_root_and_baseline_reuse(self):
        doc = r"\documentclass{article}\begin{document}Content in the paper.\end{document}"
        self.source.write_bytes(archive([("supp/extra.tex", "% !TeX root = ../paper.tex\n" + doc), ("paper.tex", doc)]))
        result = self.run_worker("baseline", "", "mainjob")
        self.assertTrue(result["ok"])
        self.assertEqual(result["main"], "paper.tex")
        self.assertTrue(self.run_worker("baseline", "paper.tex", "mainjob")["cached"])
        self.assertTrue(self.run_worker("baseline", "", "mainjob")["cached"])
        self.source.write_bytes(archive([("a.tex", "% !TeX root=b.tex\n" + doc), ("b.tex", "% !TeX root=a.tex\n" + doc)]))
        self.assertIn("mainChoices", self.run_worker("prepare"))

    def test_choose_nested_main_before_compilation(self):
        doc = r"\documentclass{article}\begin{document}\input{part}\end{document}"
        self.source.write_bytes(archive([
            ("paper/main.tex", doc), ("paper/part.tex", "The main paper text."),
            ("extra/main.tex", doc), ("extra/part.tex", "Supplementary material."),
            ("notes.tex", "% " + doc),
        ]))
        self.assertEqual(self.run_worker("baseline"), {"mainChoices": ["extra/main.tex", "paper/main.tex"]})
        self.assertEqual(list(self.root.iterdir()), [self.source])
        for bad in ["../main.tex", "main.tex", "/paper/main.tex", "paper/part.tex"]:
            self.assertIn("error", self.run_worker("prepare", bad))
        for folder, expected in [("paper", "The main paper text."), ("extra", "Supplementary material.")]:
            path = folder + "/main.tex"
            plan = self.run_worker("prepare", path)
            self.assertEqual(plan["main"], path)
            self.assertEqual([r["text"] for r in plan["segments"]], [expected])
            (self.root / "zh.json").write_text(json.dumps({plan["segments"][0]["id"]: "译文"}))
            self.assertEqual(self.run_worker("saved", path), plan)

    def test_choose_main_without_literal_documentclass(self):
        self.source.write_bytes(archive([
            ("class.tex", "% class included separately"),
            ("paper.tex", r"\input{class}\begin{document}Ordinary text.\end{document}"),
        ]))
        self.assertEqual(self.run_worker("prepare"), {"mainChoices": ["class.tex", "paper.tex"]})
        self.assertEqual(self.run_worker("prepare", "paper.tex")["main"], "paper.tex")

    def test_repair_uses_selected_baseline_after_compiling_another_entry(self):
        page = "\\documentclass{article}\n\\begin{document}\nFirst paragraph.\n"
        self.source.write_bytes(archive([
            ("paper.tex", page + r"\end{document}"),
            ("appendix.tex", page + r"\newpage Second paragraph.\end{document}"),
        ]))
        for path in ("paper.tex", "appendix.tex"):
            self.assertNotIn("error", self.run_worker("baseline", path))
        for path, count in (("paper.tex", 1), ("appendix.tex", 2)):
            plan = self.run_worker("prepare", path)
            zh = {r["id"]: "这是译文。" for r in plan["segments"]}
            (self.root / "zh.json").write_text(json.dumps(zh))
            self.assertEqual(self.run_worker("trial", path)["originalPages"], count)

    def test_multifile(self):
        self.source.write_bytes(
            archive(
                [
                    (
                        "paper/main.tex",
                        "\\documentclass{article}\r\n\\begin{document}\r\n"
                        "\\section{Method}\r\n\\input{sec/body}\r\n\\end{document}",
                    ),
                    (
                        "paper/sec/body.tex",
                        "We estimate $x=5$ here.\\label{eq:safe}\n\nAnother observation.",
                    ),
                    ("unrelated.tex", "Unrelated data."),
                ]
            )
        )
        plan = self.run_worker("prepare")
        self.assertEqual(plan["main"], "paper/main.tex")
        self.assertEqual(
            [s["text"] for s in plan["segments"]],
            ["Method", "We estimate $x=5$ here.", "Another observation."],
        )
        payload = {s["id"]: "中文实验" + (" $x=5$" if "$" in s["text"] else "") for s in plan["segments"]}
        self.assertIn("error", self.translate({}))
        key = plan["segments"][-1]["id"]
        payload[key] = "\x00"
        self.assertIn("error", self.translate(payload))
        payload[key] = r"危险字符 \invalidCmd{123}_50% $#&~^^5c"
        result = self.translate(payload)
        self.assertTrue(result.get("ok"), result)
        text = subprocess.check_output(
            ["pdftotext", self.root / "chinese.pdf", "-"]
        ).decode()
        self.assertIn("中文实验", text)
        self.assertIn("危险字符", text)
        self.assertIn("invalidCmd", text)
        self.assertIn("5", text)

    def test_single_gzip_and_bad_typesetting(self):
        self.source.write_bytes(
            gzip.compress(
                b"\\documentclass{article}\n\\begin{document}\nA paragraph.\\doesNotExist{abc}\n\\end{document}"
            )
        )
        (segment,) = self.run_worker("prepare")["segments"]
        result = self.translate({segment["id"]: "无法编译"})
        self.assertIn("error", result)
        self.assertNotIn(str(self.root), result["error"])
        self.assertEqual(result["issues"][0]["id"], segment["id"])

    def test_place_reference_inside_chinese_phrase(self):
        pair = r"~\ref{fig:first},~\ref{fig:second}"
        self.assertEqual(
            engine.place_reference("as shown in Figs.", "如图所示", pair + ".", 0),
            ("如图" + pair + "所示", len(pair)),
        )
        self.assertEqual(
            engine.place_reference("in Sec.", "在节中", pair, 0),
            ("在第" + pair + "节中", len(pair)),
        )
        self.assertEqual(
            engine.place_reference("Table", "表。", pair, 0), ("表" + pair, len(pair))
        )
        self.assertEqual(
            engine.place_reference("Fig.", "图", r"~\cite{ref}", 0), ("图", 0)
        )
        self.assertEqual(
            engine.place_reference("Table", "表", r"~\ref{\macro}", 0), ("表", 0)
        )

    def test_layout_issues(self):
        [oversized] = engine.problems(
            "LaTeX Warning: Float too large for page by 40.34949pt on input line 192.", {}, []
        )
        self.assertEqual(oversized["kind"], "vertical_overflow")
        self.assertIn("192", oversized["message"])
        self.assertAlmostEqual(oversized["overflowPt"], 40.34949)
        [column] = engine.problems(
            r"Overfull \vbox (30.52pt too high) has occurred while \output is active",
            {},
            [],
        )
        self.assertEqual(column["kind"], "vertical_overflow")
        self.assertEqual(column["severity"], "error")
        log = r"Overfull \hbox (12.2pt too wide) in paragraph at lines 12--13"
        origins = {"main.tex": {12: {"abcd1"}}}
        self.assertEqual(engine.layout_issues(log, origins)[0]["id"], "abcd1")
        origins["main.tex"][13] = {"abcd2"}
        self.assertEqual(engine.layout_issues(log, origins), [])
        [overflow] = engine.problems(log, origins, [])
        self.assertEqual(overflow["severity"], "error")
        self.assertNotIn("id", overflow)
        [formula] = engine.problems(
            r"Overfull \hbox (20pt too wide) detected at line 22",
            origins,
            [dict(kind="equation", file="main.tex", startLine=20, endLine=23, id="eq")],
        )
        self.assertEqual(formula["kind"], "equation_overflow")
        self.assertEqual(formula["id"], "eq")

    def test_sandbox_enforced(self):
        source, out, external = (
            self.root / "src",
            self.root / "out",
            self.root / "private",
        )
        source.mkdir()
        out.mkdir()
        external.write_text("outside")
        pid = os.fork()
        if not pid:
            try:
                engine.restrict(engine.tex_bin() / "xelatex", source, out)
                (out / "allowed").write_text("written")
                for probe in (
                    external.read_bytes,
                    lambda: external.write_text("bad"),
                    lambda: (source / "unwanted").write_text("bad"),
                    socket.socket,
                ):
                    try:
                        probe()
                    except PermissionError:
                        continue
                    os._exit(1)
                os._exit(0)
            except BaseException:
                os._exit(2)
        self.assertEqual(os.waitpid(pid, 0)[1], 0)
        self.assertEqual((out / "allowed").read_text(), "written")
        self.assertEqual(external.read_text(), "outside")

    def test_landlock_denies_reads_writes_and_shell(self):
        secret = self.root / "private.txt"
        secret.write_text("CONFIDENTIAL")
        self.source.write_text(
            r"""\documentclass{article}
\begin{document}
\immediate\write18{touch """
            + str(self.root / "bad")
            + r"""}
\newread\testread
\openin\testread="""
            + str(secret)
            + r"""
\ifeof\testread\else\errmessage{Unexpected external read}\fi
Protected environment.
\end{document}"""
        )
        payload = {s["id"]: "隔离正常" for s in self.run_worker("prepare")["segments"]}
        result = self.translate(payload)
        self.assertTrue(result.get("ok"), result)
        self.assertFalse((self.root / "bad").exists())


if __name__ == "__main__":
    unittest.main()
