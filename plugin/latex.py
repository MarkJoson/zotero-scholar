"""Scholar's isolated, offline arXiv source worker. Invoked by Zotero using python3 -I -S."""

from collections import Counter
from contextlib import nullcontext
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import zipfile
import stat
import tempfile
import unicodedata

# Build injects helpers here for the isolated python -c worker.
if "layout_project" not in globals():
    from layout import layout_project
    from pdfqa import audit
    from workspace import TaskWorkspace
    from isolation import restrict

MiB = 1024 * 1024
MAX_ARCHIVE = 64 * MiB
MAX_TOTAL = 160 * MiB
MAX_TEX = 6 * MiB


def unpack(path, root):
    """Accept zip, tar, tar.gz or a single raw/gzipped TeX file, never archive links."""
    if path.stat().st_size > MAX_ARCHIVE:
        raise ValueError("源码包超过 64 MiB。")
    data = path.read_bytes()
    if data.startswith(b"\x1f\x8b"):
        with gzip.GzipFile(fileobj=io.BytesIO(data)) as f:
            data = f.read(MAX_TOTAL + 1)
    if len(data) > MAX_TOTAL:
        raise ValueError("解压后源码过大。")
    if data.startswith(b"PK\x03\x04"):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                total = 0
                for i, member in enumerate(archive.infolist()):
                    name = member.orig_filename
                    p = Path(name)
                    kind = stat.S_IFMT(member.external_attr >> 16)
                    if (i >= 3000 or len(name) > 480 or not p.parts or len(p.parts) > 14
                            or p.is_absolute() or ".." in p.parts or re.search(r"[\x00-\x1f\\]", name)
                            or kind not in (0, stat.S_IFREG, stat.S_IFDIR) or member.flag_bits & 1
                            or member.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                        raise ValueError("源码包的路径、文件类型或数量不受支持。")
                    if member.is_dir():
                        continue
                    total += member.file_size
                    if member.file_size > MAX_ARCHIVE or total > MAX_TOTAL:
                        raise ValueError("源码包展开超限。")
                    target = root / p
                    target.parent.mkdir(exist_ok=True, parents=True)
                    with target.open("xb") as out:
                        out.write(archive.read(member))
        except zipfile.BadZipFile as exc:
            raise ValueError("ZIP 工程已损坏。") from exc
        return
    try:
        archive = tarfile.open(fileobj=io.BytesIO(data), mode="r:")
    except tarfile.ReadError:
        if b"\0" in data or b"\\documentclass" not in data or len(data) > MAX_TEX:
            raise ValueError("不是支持的 arXiv TeX 源码包。")
        (root / "main.tex").write_bytes(data)
        return
    total = 0
    with archive:
        for i, member in enumerate(archive):
            p = Path(member.name)
            if (
                i >= 3000
                or len(member.name) > 480
                or len(p.parts) > 14
                or p.is_absolute()
                or ".." in p.parts
                or re.search(r"[\x00-\x1f\\]", member.name)
                or not (member.isdir() or member.isfile())
                or member.issparse()
            ):
                raise ValueError("源码包的路径、文件类型或数量不受支持。")
            if member.isdir():
                continue
            total += member.size
            if member.size < 0 or member.size > MAX_ARCHIVE or total > MAX_TOTAL:
                raise ValueError("源码包展开超限。")
            target = root / p
            target.parent.mkdir(exist_ok=True, parents=True)
            with target.open("xb") as out, archive.extractfile(member) as src:
                out.write(src.read())


# Inline math stays in the local text used to rebuild and check each passage.
TOKEN = re.compile(r"\\(?:[a-zA-Z@]+\*?|.)|[{}$%&~#_^]|\n[ \t]*\n+", re.S)
PROSE = set(
    (
        "appendix title subtitle chapter part section subsection subsubsection paragraph "
        "subparagraph caption captionof emph textit textbf textsc textnormal "
        "textrm textsf underline footnote thanks abstract textcolor small scriptsize footnotesize notsotiny"
    ).split()
)
DOCUMENT = re.compile(r"\\begin\s*{document}")
ENV_SKIP = set(
    (
        "equation eqnarray align aligned alignat gather multline displaymath math "
        "flalign split cases array subequations matrix smallmatrix verbatim Verbatim "
        "lstlisting minted tikzpicture algorithm algorithmic pseudocode comment "
        "thebibliography bibliography filecontents picture"
    ).split()
)
SPACE = re.compile(r"\s*")
INPUT = re.compile(r"\\(?:input|include)\s*(?:{([^{}]+)}|([^\s%{}]+))")


END = re.compile(r"\\end\s*{document}")
ENV = re.compile(r"\s*{([^{}]*)}")


def group(s, pos):
    left = s[pos]
    right = "}" if left == "{" else "]"
    depth = 1
    i = pos + 1
    while i < len(s):
        ch = s[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "%":
            i = s.find("\n", i)
            if i == -1:
                break
        elif ch == left:
            depth += 1
        elif ch == right:
            depth -= 1
            if not depth:
                return i + 1
        i += 1
    raise ValueError("源码中的括号未闭合。")


def protected(s, m, blocks=False):
    at, end = m.span()
    token = m[0]
    if token == "%":
        j = s.find("\n", end)
        return j if j >= 0 else len(s)
    if token in ("$", r"\(", r"\["):
        close = {r"\(": r"\)", r"\[": r"\]"}.get(token, "$")
        if s.startswith("$$", at):
            end += 1
            close = "$$"
        while True:
            j = s.find(close, end)
            if j < 0:
                raise ValueError("公式分隔符未闭合。")
            if s[j - 1] != "\\" or s[j - 2 : j] == "\\\\":
                return j + len(close)
            end = j + len(close)
    if not token.startswith("\\"):
        return end
    name = token[1:].rstrip("*")
    if blocks and name == "hyperref" and s.startswith("[", SPACE.match(s,end).end()):
        name = "emph"  # optional label stays protected, visible argument is prose
    if blocks and name == "colorbox":
        name = "textcolor"
    if name in {
        "openin",
        "openout",
        "read",
        "write",
        "immediate",
        "closein",
        "closeout",
        "catcode",
    }:
        j = s.find("\n", end)
        return j if j >= 0 else len(s)
    if name == "verb" and end < len(s):
        j = s.find(s[end], end + 1)
        if j < 0:
            raise ValueError("无法识别行内代码。")
        return j + 1
    if name == "iffalse":
        depth = 1
        for condition in re.finditer(r"\\(if[a-zA-Z@]*|fi)\b", s[end:]):
            depth += -1 if condition[1] == "fi" else 1
            if not depth:
                return end + condition.end()
        raise ValueError("未闭合的条件区块。")
    if name in (
        "multicolumn",
        "multirow",
        "href",
        "foreignlanguage",
        "resizebox",
        "scalebox",
    ):
        # Structural arguments stay byte-identical. Descend into the visible argument.
        left = 2 if name in ("multicolumn", "multirow", "resizebox") else 1
        while end < len(s):
            q = SPACE.match(s, end).end()
            if q >= len(s) or s[q] not in "[{":
                return end
            if s[q] == "{":
                if not left:
                    return q + 1
                left -= 1
            end = group(s, q)
        return end
    if name in ("input", "include"):
        inc = INPUT.match(s, at)
        if inc:
            return inc.end()
    if name in ("begin", "end"):
        env = ENV.match(s, end)
        if env:
            end = env.end()
            if name == "begin" and env[1].rstrip("*") in ENV_SKIP:
                tail = re.compile(r"\\end\s*{" + re.escape(env[1]) + "}").search(s, end)
                if not tail:
                    raise ValueError("源码环境未闭合。")
                return tail.end()
            name = "env_" + env[1].rstrip("*")
    if name.startswith("env_") and not name.startswith(
        (
            "env_tabular",
            "env_minipage",
            "env_subfigure",
            "env_subtable",
            "env_tabularx",
            "env_longtable",
        )
    ):
        q = SPACE.match(s, end).end()
        return group(s, q) if q < len(s) and s[q] == "[" else end
    if name in ("def", "edef", "gdef", "xdef"):
        first = s.find("{", end)
        return group(s, first) if first >= 0 else len(s)
    # Learn no new macros from the input. Unknown arguments, including file
    # paths, citation keys, and label identifiers, are immutable by default.
    while end < len(s):
        arg = SPACE.match(s, end).end()
        if arg >= len(s) or s[arg] not in "[{":
            break
        if s[arg] == "{" and name in PROSE:
            if name in ("textcolor", "captionof"):
                end = group(s, arg)
                name = "caption"
                continue
            return arg + 1
        end = group(s, arg)
    return end


# Translate prose in the main text. Inside floats and tables, only explicit
# captions are prose. Keep formal statements intact, including optional titles.
FLOAT_ENVS = set((
    "figure table figurehere tablehere wrapfigure wraptable subfigure subtable "
    "sidewaysfigure sidewaystable SCfigure SCtable threeparttable threeparttablex "
    "tabular tabularx tabulary tabu longtabu longtable xltabular ltablex supertabular "
    "tblr longtblr talltblr tabbing"
).lower().split())
STATEMENTS = set((
    "definition defn defi defin def theorem thm th lemma lem proposition prop "
    "corollary cor axiom assumption conjecture claim postulate property hypothesis "
    "fact observation invariant notation condition principle result "
    "ieeeeqnarray alignedat gathered multlined xalignat xxalignat "
    "dcases rcases pmatrix bmatrix vmatrix mathpar"
).split())
DECLARED_THEOREM = re.compile(
    r"\\(?:newtheorem|declaretheorem|newtcbtheorem|renewtheorem)\*?\s*"
    r"(?:\[[^\]]*\]\s*)?\{\s*([\w:.-]+)\s*\}"
)
# A theorem counter is also used to typeset ordinary commentary. Respect
# the displayed environment title, including aliases such as {rmk}{Remark}.
PROSE_STATEMENTS = {"remark", "remarks", "example", "examples", "note", "notes", "discussion", "explanation"}
STATEMENT_TITLE = re.compile(r"\s*(?:\[[^\]]*\]\s*)?\{\s*([\w .-]+)\s*\}")


def declared_statements(text, legacy):
    for declaration in DECLARED_THEOREM.finditer(text):
        env = declaration[1].lower()
        title = STATEMENT_TITLE.match(text, declaration.end())
        label = title[1].strip().lower() if title else env
        if legacy or label not in PROSE_STATEMENTS:
            yield env


CAPTIONS = {"caption", "captionof", "subcaption", "subcaptionbox", "captionbox", "subfloat", "subfigure", "subtable"}


def caption_args(s, end, name):
    """Short title, long caption, or the bracketed title of a subfloat."""
    pos = SPACE.match(s, end).end()
    if name == "captionof" and s[pos:pos+1] == "{":
        pos = SPACE.match(s, group(s, pos)).end()
    while s[pos:pos+1] == "[":
        stop = group(s, pos)
        yield pos+1, stop-1
        pos = SPACE.match(s, stop).end()
    if name not in {"subfloat", "subfigure", "subtable"} and s[pos:pos+1] == "{":
        yield pos+1, group(s, pos)-1


def spans(s, main, blocks=False, includes=None, statements=None, captions_only=False, boxed_captions=True):
    hidden = []
    start = 0
    active = not main
    while start < len(s):
        m = TOKEN.search(s, start)
        stop = m.start() if m else len(s)
        restricted = captions_only or bool(hidden)
        if active and blocks and not restricted:
            # A block is delimited by structural TeX, not by an inline formula,
            # emphasis, or a citation. Old editions still use the exact v3 spans.
            while m:
                end = inline_end(s, m)
                if end is None:
                    break
                m = TOKEN.search(s, end)
            stop = m.start() if m else len(s)
            yield from split_block(s, start, stop)
        elif active and not blocks:
            for piece in re.finditer(
                r"\S(?:.{0,1798}\S)?(?=\s|$)|\S+", s[start:stop], re.S
            ):
                if re.search(r"[a-zA-Z]{2,}", piece[0]) and len(piece[0]) <= 2000:
                    yield start + piece.start(), start + piece.end()
        if not m or END.match(s, m.start()):
            return
        if DOCUMENT.match(s, m.start()):
            active = True
        if statements is not None and active:
            name = m[0][1:].rstrip("*")
            if m[0] in (r"\begin", r"\end") and (env := ENV.match(s, m.end())):
                kind = env[1].rstrip("*").lower()
                if kind in FLOAT_ENVS or kind in statements:
                    if m[0] == r"\begin":
                        hidden.append(kind)
                    elif hidden and hidden[-1] == kind:
                        hidden.pop()
                    start = env.end()
                    continue
            if restricted and name in CAPTIONS and not any(k in statements for k in hidden):
                start = m.end()
                for lo, hi in caption_args(s, start, name):
                    for a, b in spans(s[lo:hi], False, blocks, statements=statements):
                        yield lo+a, lo+b
                    start = hi+1
                continue
        if includes is not None and (include := INPUT.match(s, m.start())):
            if not hidden or not any(k in statements for k in hidden):
                includes.append((include, restricted))
        start = protected(s, m, blocks)
        if (boxed_captions and restricted and statements is not None and m[0] == r"\floatbox"
                and not any(k in statements for k in hidden)):
            # floatrow hides the caption and the artwork inside one command.
            # Visit the arguments in captions-only mode, never the setup text.
            for a, b in spans(s[m.end():start], False, blocks, statements=statements, captions_only=True):
                yield m.end()+a, m.end()+b
        if not active and m[0] in (
            r"\newcommand",
            r"\renewcommand",
            r"\providecommand",
        ):
            # Title-page artwork is sometimes hidden in a preamble macro.
            # Only descend into text-bearing wrappers, never parameter names.
            consumed = m.end()
            for node in re.finditer(
                r"\\(?:small|footnotesize|caption|textnormal)\s*{", s[m.end() : start]
            ):
                q = m.end() + node.end() - 1
                if q < consumed:
                    continue
                stop = group(s, q) - 1
                if (
                    stop < start
                    and len(re.findall("[A-Za-z]{2,}", s[q + 1 : stop])) >= 10
                ):
                    consumed = stop + 1
                    for a, b in spans(s[q + 1 : stop], False, blocks, statements=statements):
                        yield q + 1 + a, q + 1 + b
        if (
            not active
            and m[0] in (r"\title", r"\subtitle", r"\abstract")
            and s[start - 1] == "{"
        ):
            end = group(s, start - 1)
            for a, b in spans(s[start : end - 1], False, blocks, statements=statements):
                yield start + a, start + b
            start = end


INLINE_FORMAT = re.compile(
    r"(?<!\\)\\(?:emph|textit|textbf|texttt|textsc|textnormal|textrm|textsf|underline"
    r"|textcolor\s*\{[^{}%\n]*\})\s*\{\s*"
)
INLINE_REFERENCE = re.compile(
    r"\\(?:ref|eqref|pageref|autoref|[cC]ref|[cC]ite[pt]?|citealp|parencite|textcite)"
    r"\*?\s*(?:\[[^\[\]\n%]*\]\s*){0,2}\{[^{}%\n]*\}"
)


INLINE_SYMBOLS = {r"\%", r"\,", r"\ ", r"\&", r"\$", r"\#", r"\_", "~"}


def inline_end(s, token, depth=0):
    """Recognize one whole inline expression. Do not cross a structural command."""
    i = token.start()
    if token[0] in INLINE_SYMBOLS:
        return token.end()
    if token[0] in ("$", r"\(") and not s.startswith("$$", i):
        end = protected(s, token)
        if not re.search(r"(?<!\\)%|\n[ \t]*\n", s[i:end]):
            return end
    if ref := INLINE_REFERENCE.match(s, i):
        return ref.end()
    if depth < 12 and (style := INLINE_FORMAT.match(s, i)):
        pos = style.end()
        while inner := TOKEN.search(s, pos):
            if inner[0] == "}":
                return inner.end()
            pos = inline_end(s, inner, depth + 1)
            if pos is None:
                break
    return None


def split_block(s, start, stop):
    """Prefer sentence boundaries in very long paragraphs. Never cut a TeX atom."""
    limit = 4600
    while start < stop:
        start = SPACE.match(s, start, stop).end()
        if start == stop:
            return
        pos = start
        sentence = space = None
        prose = False
        while pos < stop:
            m = TOKEN.search(s, pos, stop)
            end = m.start() if m else stop
            sample = s[pos:min(end, start + limit)]
            prose |= bool(re.search(r"[A-Za-z]{2,}", sample))
            if stop - start > limit:
                for match in re.finditer(r"\s+", sample):
                    space = pos + match.start()
                    if s[space-1] in ".?!":
                        sentence = space
                if end > start + limit:
                    if not space:
                        tail = re.search(r"\s+", s[start + limit:end])
                        if tail:
                            space = start + limit + tail.start()
                    if space:
                        break
            if not m:
                pos = stop
                break
            atom = inline_end(s, m)
            if atom > start + limit and space:
                break
            if INLINE_FORMAT.match(s, m.start()):
                prose = True
            pos = atom
        end = stop if pos == stop else sentence or space
        chunk = s[start:end].rstrip()
        if prose and chunk:
            yield start, start + len(chunk)
        start = end


def inline_parts(text):
    """Return only source-verifiable markup and plain text, including empty joins."""
    pos = level = 0
    while token := TOKEN.search(text, pos):
        i = token.start()
        if i > pos:
            yield "text", text[pos:i]
        if style := INLINE_FORMAT.match(text, i):
            level += 1
            pos = style.end()
            if text[pos:pos+1] == "}":
                raise ValueError("行内格式为空")
            yield "style", style[0].rstrip()
        elif token[0] == "}" and level:
            level -= 1
            pos = token.end()
            yield "close", "}"
        elif token[0] in INLINE_SYMBOLS:
            pos = token.end()
            yield "symbol", token[0]
        elif end := inline_end(text, token):
            pos = end
            yield "atom", text[i:end]
        else:
            pos = token.end()
            yield "text", token[0]
    if level:
        raise ValueError("行内格式未闭合")
    yield "text", text[pos:]


EMPHASIS = {r"\textit{": "*", r"\emph{": "*", r"\textbf{": "**"}
MARKDOWN_EMPHASIS = re.compile(r"(?<!\*)(\*{1,2})([^*\n]+?)\1(?!\*)")


def restore_emphasis(source, parts):
    """Recover lost typography without guessing a new location for a formula."""
    styles = Counter(v for k, v in source if k == "style")
    used = Counter(v for k, v in parts if k == "style")
    missing = styles - used
    if not missing or used - styles or not missing.keys() <= EMPHASIS.keys():
        return parts
    result = []
    for kind, value in parts:
        if kind != "text":
            result.append((kind, value))
            continue
        pos = 0
        for m in MARKDOWN_EMPHASIS.finditer(value):
            style = next((v for v in missing if missing[v] and EMPHASIS[v] == m[1]), None)
            if not style or not m[2].strip():
                continue
            result.extend([("text", value[pos:m.start()]), ("style", style),
                           ("text", m[2]), ("close", "}")])
            missing[style] -= 1
            pos = m.end()
        result.append(("text", value[pos:]))
    # A whole-block title has unambiguous boundaries even without markers.
    if (sum(styles.values()) == 1 and not used and sum(missing.values())
            and source[0][0] == "style" and source[-2][0] == "close" and not source[-1][1]):
        return [source[0], *result, ("close", "}")]
    return result


def render_block(original, translated, reasons=None):
    """Preserve source atoms exactly. Loss of emphasis alone never loses prose."""
    def signature(parts):
        return Counter(value for kind, value in parts if kind in ("atom", "style"))

    def reject(reason):
        if reasons is not None:
            reasons.append(reason)
        return None

    if not translated.strip() or re.match(r'^\s*(?:\[\s*)?\{\s*"', translated):
        return reject("未收到有效译文")
    if not TOKEN.search(original):
        return " ".join(translated.split()).translate(ESCAPES)
    try:
        source = list(inline_parts(original))
        parts = restore_emphasis(source, list(inline_parts(translated)))
        expected, actual = signature(source), signature(parts)
        missing, extra = expected - actual, actual - expected
        for style in EMPHASIS:
            missing.pop(style, None)
        if missing or extra:
            return reject("，".join(label + " " + "、".join(list(diff.elements())[:3])[:120]
                                   for label, diff in [("缺少", missing), ("多出", extra)] if diff))
    except ValueError:
        return reject("译文的行内格式或公式未闭合")
    return "".join(re.sub(r"\s+", " ", value).translate(ESCAPES) if kind == "text" else value
                   for kind, value in parts)


class MainChoice(Exception):
    """Return the archive's selectable entry points before doing any work."""


def declared_root(root, entries, files):
    """Honor a single explicit declaration. Never choose by name or file size."""
    manifest = root / "00README.json"
    if manifest.is_file() and manifest.stat().st_size <= MiB:
        try:
            metadata = json.loads(manifest.read_bytes())
        except (ValueError, RecursionError):
            return None, None
        sources = metadata.get("sources") if isinstance(metadata, dict) else None
        if isinstance(sources, list):
            declared = [row.get("filename") for row in sources
                        if isinstance(row, dict) and row.get("usage") == "toplevel"]
            if declared:
                if len(declared) == 1 and isinstance(declared[0], str) and declared[0] in entries:
                    return declared[0], "00README.json 指定"
                return None, None
    # Editor root directives apply to their declaring source. Require every
    # other entry point to opt in, so an independent supplement stays visible.
    roots = set()
    for name, path in entries.items():
        targets = re.findall(r"(?im)^[ \t]*%[ \t]*!tex[ \t]+root[ \t]*=[ \t]*([^\r\n]+)",
                             files[path][:4096].decode("utf-8-sig", errors="replace"))
        if not targets:
            roots.add(name)
        for target in targets:
            relative = os.path.normpath(Path(name).parent / target.strip())
            if relative not in entries:
                return None, None
            roots.add(relative)
    if len(roots) == 1 and len(entries) > 1:
        return roots.pop(), "TeX root 指令指定"
    return None, None


def project(root, paths=None, blocks=True, prose_only=True, selected_main=None, selection=None, boxed_captions=True, legacy_statements=False):
    files = {}
    candidates = []
    size = 0
    for p in sorted(root.rglob("*.tex")):
        size += p.stat().st_size
        if size > MAX_TEX:
            raise ValueError("TeX 文件过大。")
        data = p.read_bytes()
        files[p] = data
        if re.search(
            rb"(?m)^[ \t]*\\documentclass\b", data.removeprefix(b"\xef\xbb\xbf")
        ):
            candidates.append(p)
    if not files:
        raise ValueError("源码包中没有 TeX 文件。")
    entries = {
        p.relative_to(root).as_posix(): p for p in candidates or files
        if re.fullmatch(r"[\w. -]+\.tex", p.name) and not p.name.startswith("-")
    }
    if not entries:
        raise ValueError("主文件名不受支持。")
    if selected_main is not None:
        if selected_main not in entries:
            raise ValueError("所选主文件不在当前源码包的候选列表中。")
        main = entries[selected_main]
    elif len(candidates) == 1:
        main = candidates[0]
    else:
        name, reason = declared_root(root, entries, files)
        if not name:
            raise MainChoice(list(entries))
        main = entries[name]
        if selection is not None:
            selection.update(main=name, mainReason=reason, alternatives=list(entries))
    statements = None
    if blocks and prose_only:
        statements = STATEMENTS.copy()
        for data in files.values():
            clean = re.sub(r"(?m)(?<!\\)%.*$", "", data.decode("utf-8-sig", errors="replace"))
            statements.update(declared_statements(clean, legacy_statements))
    pending = [(main, False)]
    seen = set()
    total = 0
    segments = []
    while pending:
        path, value = pending.pop()
        if path is None:
            segments.append(value)
            continue
        captions_only = value
        if path in seen:
            continue
        seen.add(path)
        if paths is not None:
            paths.append(path)
        text = files[path].decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
        label = str(path.relative_to(root))
        includes = [] if blocks else None
        events = []
        for a, b in spans(text, path == main, blocks, includes, statements, captions_only, boxed_captions):
            key = hashlib.sha256(f"{label}\0{a}\0{text[a:b]}".encode()).hexdigest()[:16]
            if blocks:
                key = "b-" + key
            original = text[a:b] if blocks else re.sub(r"\s+", " ", text[a:b])
            row = (path, a, b, key, original)
            if blocks:
                events.append((a, (None, row)))
            else:
                segments.append(row)
            total += 1
            if total > 10000:
                raise ValueError("译段过多。")
        if not blocks:
            includes = INPUT.finditer(re.sub(r"(?m)(?<!\\)%.*$", "", text))
            includes = ((match, False) for match in includes)
        for match, only_captions in includes:
            name = (match[1] or match[2]).strip()
            if not name.endswith(".tex"):
                name += ".tex"
            child = Path(os.path.normpath(main.parent / name))
            if child in files:
                if blocks:
                    events.append((match.start(), (child, only_captions)))
                else:
                    pending.append((child, False))
        # Visit includes at their insertion point. A stack also handles cycles
        # and deep input trees without recursively parsing arbitrary source.
        pending.extend(event for _, event in sorted(events, reverse=True))
    if not segments:
        raise ValueError("未找到可翻译的正文。")
    return main, segments


ESCAPES = str.maketrans(
    {
        **{c: "\\" + c for c in "$%&#_{}"},
        "\\": r"\textbackslash{}",
        "^": r"\textasciicircum{}",
        "~": r"\textasciitilde{}",
    }
)


REF_RUN = re.compile(r"[ \t]*~?\\ref\{[\w:./+-]+\}(?:,[ \t]*~?\\ref\{[\w:./+-]+\})*")


def place_reference(original, text, source, end):
    """Keep the author's ref commands together when Chinese changes word order."""
    refs = REF_RUN.match(source, end)
    label = re.search(
        r"\b(Fig(?:ure)?s?|Table|Sec(?:tion)?|Appendix)\.?$", original, re.I
    )
    if not refs or not label or not re.search("[一-龥]", text):
        return text, end
    noun = {"fig": "图", "tab": "表", "sec": "节", "app": "附录"}[label[1][:3].lower()]
    # Never insert TeX from the model. Only move this adjacent reference run.
    anchor = refs[0]
    if noun == "节" and text.endswith("第"):
        return text + anchor + "节", refs.end()
    # 见图。~\ref{...} and 如图所示~\ref{...} are common split translations.
    match = re.search(
        re.escape(noun)
        + r"(?P<tail>(?:中|所示|给出|列出|展示|显示|描述|讨论|介绍|提供|报告|所述)[^，。；！？]{0,24})?[.。]?$",
        text,
    )
    if match:
        tail = match["tail"] or ""
        head = text[: match.start()]
        placed = (
            ("" if head.endswith("第") else "第") + anchor + noun
            if noun == "节"
            else noun + anchor
        )
        return head + placed + tail, refs.end()
    return text, end


def rebuild(main, segments, translations, fallbacks=None, captions=None):
    if not isinstance(translations, dict) or set(translations) != {
        s[3] for s in segments
    }:
        raise ValueError("译段缺失或来源已改变，请重新翻译。")
    origins = {}
    grouped = {}
    for path, a, b, key, original in segments:
        text = translations[key]
        if (
            not isinstance(text, str)
            or (not text.strip() and not key.startswith("b-"))
            or (len(text) > 8000 and text != original)
            or re.search(r"[\x00-\x08\x0b-\x1f\x7f]", text)
        ):
            raise ValueError("无效译文 " + key)
        grouped.setdefault(path, []).append((a, b, text, original, key))
    for p in set(grouped) | {main}:
        s = p.read_text(encoding="utf-8-sig")
        pieces = []
        last = 0
        line = 1
        lines = {}
        for a, b, text, original, key in grouped.get(p, []):
            if captions is not None and re.search(
                r"\\(?:sub)?caption(?:of\s*\{[^}]+\}|box)?\*?\s*(?:\[[^\]]*\]\s*)?\{\s*$",
                s[max(a-500, 0):a],
            ):
                captions.add(key)
            inserted = (
                s[a:b]
                if text == original
                else " ".join(text.split()).translate(ESCAPES)
            )
            if text != original:
                if key.startswith("b-"):
                    reasons = []
                    inserted = render_block(original, text, reasons)
                    if inserted is None:
                        inserted = s[a:b]
                        if fallbacks is not None:
                            fallbacks[key] = reasons[0]
                else:
                    inserted, b = place_reference(original, inserted, s, b)
                # Give a plain CJK title a natural break at the subtitle.
                # Let TeX keep it on one line if the whole title still fits.
                if (
                    s[:a].endswith(r"\title{")
                    and s[b : b + 1] == "}"
                    and re.fullmatch(r"[一-龥、，]{6,16}：[一-龥、，]{6,16}", inserted)
                ):
                    left, right = inserted.split("：")
                    inserted = left + r"：\allowbreak\mbox{" + right + "}"
            pieces.extend([s[last:a], inserted])
            line += s.count("\n", last, a)
            lines.setdefault(line, set()).add(key)
            line += inserted.count("\n")
            last = b
        s = "".join(pieces) + s[last:]
        if p == main:
            # pdfTeX engine directives are invalid under XeLaTeX.
            s = re.sub(r"(?m)^[ \t]*\\pdfoutput\s*=?\s*[01]\b", "", s)

            def fix_class(m):
                local = [
                    f.stem
                    for f in main.parent.glob("*.cls")
                    if f.stem.lower() == m[2].lower()
                    and re.fullmatch("[a-zA-Z0-9_.-]+", f.stem)
                ]
                return m[1] + (local[0] if len(local) == 1 else m[2]) + "}"

            s = re.sub(
                r"(\\documentclass(?:\s*\[[^\]]*\])?\s*\{)([\w.-]+)\}", fix_class, s
            )
            match = re.search(r"(?m)^[^%\n]*?\\begin\s*{document}", s)
            if not match:
                raise ValueError("没有找到正文。")
            cjk = (
                "\n"
                + r"""\usepackage{xeCJK}
\setCJKmainfont{FandolSong-Regular.otf}[BoldFont=FandolSong-Bold.otf,ItalicFont=FandolKai-Regular.otf]
\setCJKsansfont{FandolHei-Regular.otf}
\setCJKmonofont{FandolFang-Regular.otf}
"""
            )
            if (
                re.search(r"\\documentclass(?:\[[^]]+\])?\{IEEEtran\}", s, re.I)
                and "\\setmainfont" not in s
            ):
                cjk += r"""\setmainfont{texgyretermes-regular.otf}[BoldFont=texgyretermes-bold.otf,ItalicFont=texgyretermes-italic.otf,BoldItalicFont=texgyretermes-bolditalic.otf]
\AtBeginDocument{\renewcommand{\abstractname}{摘要}\renewcommand{\figurename}{图}\renewcommand{\tablename}{表}\renewcommand{\refname}{参考文献}\renewcommand{\appendixname}{附录}}
"""
            split = DOCUMENT.search(s, match.start()).start()
            line = s.count("\n", 0, split) + 1
            lines = {
                n if n < line else n + cjk.count("\n"): ids
                for n, ids in lines.items()
                if n != line
            }
            s = s[:split] + cjk + s[split:]
        origins[os.path.relpath(p, main.parent)] = lines
        p.write_text(s, encoding="utf8")
    return origins


def tex_bin():
    roots = sorted(
        Path("/usr/local/texlive").glob("20??/bin/x86_64-linux"), reverse=True
    )
    for directory in [*roots, Path("/usr/bin")]:
        if all((directory / name).is_file() for name in ("xelatex", "xdvipdfmx")):
            return directory
    raise ValueError("本机需要安装 XeLaTeX 与 xdvipdfmx。")


_CTRL = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|[\x00-\x08\x0b-\x1f\x7f]")
_WARN = re.compile(r"^(?:LaTeX|Package\s+\S+|Class\s+\S+)\s+Warning")
_MISS = re.compile(r"File\s+[`'\"]([^`'\"]+)[`'\"]\s+not found")
_ERR = re.compile(r"^(?:LaTeX|Package\s+\S+|Class\s+\S+)\s+Error:\s*")


def _base(p):
    p = p.strip().strip("()\"'")
    return p.replace("\\", "/").rsplit("/", 1)[-1] or "?"


def _fmt(f, n, msg):
    msg = _ERR.sub("", re.sub(r"\s+", " ", msg)).lstrip("! ").strip().rstrip(".")
    msg = re.sub(r"/[^\s]+", "[路径]", msg)
    pre = (f + " " if f else "") + ("第%s行 " % n if n else "")
    s = f"排版失败。{pre}{msg}"
    return s if len(s) <= 220 else s[:217] + "..."


def diagnostic(log):
    lines = _CTRL.sub("", log or "").replace("\r", "").split("\n")
    for i, raw in enumerate(lines):
        ln = raw.strip()
        if not ln:
            continue
        m = re.match(r"^(.*?):(\d+):\s*(.+)$", ln)
        if m:
            f, n, msg = _base(m.group(1)), m.group(2), m.group(3)
            if _WARN.match(msg):
                continue
            mm = _MISS.search(msg)
            return _fmt(f, n, "缺少文件 " + _base(mm.group(1)) if mm else msg)
        if ln.startswith("!"):
            msg = ln.lstrip("!").strip()
            mm = _MISS.search(msg)
            if mm:
                return _fmt("", "", "缺少文件 " + _base(mm.group(1)))
            n = ""
            for nxt in lines[i + 1 : i + 6]:
                lm = re.match(r"^l\.(\d+)", nxt.strip())
                if lm:
                    n = lm.group(1)
                    break
            return _fmt("", n, msg)
    return "XeLaTeX 或 PDF 生成失败。请检查字体、宏包和工具链。"


class LayoutError(ValueError):
    def __init__(self, log):
        self.log = log
        super().__init__(diagnostic(log))


def layout_issues(log, origins):
    issues = {}

    def report(path, first, last, message):
        lines = origins.get(path, {})
        candidates = {key for n in lines if first <= n <= last for key in lines[n]}
        if len(candidates) == 1:
            issues[candidates.pop()] = message

    for file, number in re.findall(r"(?m)^(?:\./)?([-\w ./]+\.tex):(\d{1,7}):", log):
        report(
            file,
            int(number),
            int(number),
            f"第 {number} 行排版失败，请检查并简化译文。",
        )
    if len(origins) == 1:
        # Overfull diagnostics do not contain file names. Only infer the
        # source line for single-file manuscripts with a unique translation.
        for amount, first, last in re.findall(
            r"Overfull \\hbox \(([0-9.]{1,14})pt too wide\) in paragraph at lines (\d{1,7})--(\d{1,7})",
            log,
        ):
            if amount.count(".") <= 1 and amount != "." and float(amount) > 10:
                report(
                    next(iter(origins)),
                    int(first),
                    int(last),
                    f"第 {first} 行段落超宽 {amount} pt。",
                )
    return [{"id": k, "message": text} for k, text in list(issues.items())[:5]]


def run_tex(binary, args, src, out, cwd, task=None):
    env = dict(
        PATH="/usr/bin:/bin",
        HOME="/nonexistent",
        TMPDIR=str(out),
        LANG="C.UTF-8",
        openin_any="p",
        openout_any="p",
        shell_escape="f",
        TEXMFHOME="/nonexistent",
        TEXMFCONFIG="/nonexistent",
        TEXMFVAR="/nonexistent",
        MKTEXPK="0",
        MKTEXFMT="0",
        MKTEXTFM="0",
        MKTEXMF="0",
    )
    if task:
        stdout, stderr = task.start(binary.name, args)
        streams = stdout.open("x+b"), stderr.open("x+b")
    else:
        streams = tempfile.TemporaryFile(dir=out), tempfile.TemporaryFile(dir=out)
    done = None
    with streams[0] as log, streams[1] as errors:
        try:
            with subprocess.Popen(
                [binary, *args],
                env=env,
                cwd=cwd,
                stdout=log,
                stderr=errors,
                stdin=subprocess.DEVNULL,
                close_fds=True,
                preexec_fn=lambda: restrict(binary, src, out),
            ) as done:
                try:
                    for _ in range(210):
                        try:
                            done.wait(timeout=0.2)
                            break
                        except subprocess.TimeoutExpired:
                            if task:
                                task.monitor.poll()
                            size = 0
                            with os.scandir(out) as files:
                                for i, entry in enumerate(files):
                                    size += entry.stat().st_size
                                    if i >= 1000 or size > 256 * MiB:
                                        raise ValueError("排版中间文件超过限制。")
                    else:
                        raise ValueError("隔离排版超时。")
                finally:
                    if done.poll() is None:
                        done.kill()
        except subprocess.SubprocessError:
            raise ValueError("无法建立 Landlock 与 seccomp 隔离，已停止编译。")
        finally:
            if task:
                task.finish(done.returncode if done else None,
                            out / "scholar.log" if binary.name == "xelatex" else None)
        for stream in streams:
            stream.seek(max(0, stream.tell() - 65536))
        text = (log.read() + b"\n" + errors.read()).decode("utf8", "replace")
        if done.returncode:
            raise LayoutError(text)
        return text


def compile_pdf(main, src, out, dest, origins, targets, task=None):
    directory = tex_bin()
    # arXiv submissions often carry an already formatted bibliography.
    # Keep it available despite the private compiler job name.
    bibliography = main.with_suffix(".bbl")
    if bibliography.is_file():
        (out / "scholar.bbl").write_bytes(bibliography.read_bytes())
    for cycle in range(4):
        log = run_tex(
            directory / "xelatex",
            [
                "-no-shell-escape",
                "-no-pdf",
                "-no-parse-first-line",
                "-halt-on-error",
                "-interaction=nonstopmode",
                "-file-line-error",
                "-jobname=scholar",
                "-output-directory=" + str(out),
                "./" + main.name,
            ],
            src,
            out,
            main.parent,
            task,
        )
        log_file = out / "scholar.log"
        if log_file.exists() and log_file.stat().st_size < 8 * MiB:
            log = log_file.read_text(errors="replace")
        rerun = "Rerun to get" in log or "Label(s) may have changed" in log
        if cycle >= 1 and not rerun:
            break
    run_tex(
        directory / "xdvipdfmx",
        ["-o", str(out / "result.pdf"), str(out / "scholar.xdv")],
        src,
        out,
        main.parent,
        task,
    )
    pdf = (out / "result.pdf").read_bytes()
    if not pdf.startswith(b"%PDF-") or b"%%EOF" not in pdf[-1024:]:
        raise ValueError("生成的 PDF 不完整。")
    (out / "result.pdf").replace(dest)
    issues = list(problems(log, origins, targets))
    issues.extend(compiler_findings(log, rerun))
    return {
        "ok": True,
        "issues": issues,
        "unresolved": any(i["kind"] == "references" and i["confirmed"] for i in issues),
        "numbers": references((out / "scholar.aux").read_text(errors="replace")),
        "overfull": log.count("Overfull "),
        "missingGlyphs": sum(i["count"] for i in issues if i["kind"] == "glyphs" and i["confirmed"]),
        "passes": cycle + 1,
    }


def compiler_findings(log, rerun):
    # A rerun hint, including one caused by a table of contents, is not an
    # unresolved citation. Preserve the hint without launching a repair.
    if re.search(r"undefined (?:references|citations)|(?:Citation|Reference) .{0,150}undefined", log):
        yield issue("references", "编译后仍有未解析的引用。", confirmed=True)
    elif rerun or "multiply defined" in log:
        yield issue("references", "标签重复或编译器仍提示重新排版。", severity="warning", confirmed=False)
    missing = re.findall(r"Missing character:([^\n]*)", log)
    if missing:
        # XeTeX also reports zero-width formatting marks as missing glyphs.
        points = [int(c, 16) for line in missing for c in re.findall(r"\(U\+([0-9A-Fa-f]{4,6})\)", line)]
        visible = sum(c <= 0x10ffff and unicodedata.category(chr(c))[0] not in "CZ" for c in points)
        count = visible + max(0, len(missing) - len(points))
        yield issue("glyphs", f"有 {count} 处可见字符缺失。" if count else "排版日志仅报告不可见字符缺失。",
                    count=count, confirmed=bool(count), severity="error" if count else "warning")


def references(aux):
    # A page number can legitimately move. Only compare key -> printed number.
    numbers = {
        kind + ":" + key: value
        for kind, key, value in re.findall(
            r"(?m)^\\(newlabel|bibcite)\{([^{}]+)\}\{\{?([^{}\n]*)", aux
        )
    }

    # biblatex writes ordered reference keys per section instead of \bibcite.
    order = Counter()
    for section, key in re.findall(r"(?m)^\\abx@aux@defaultrefcontext\{([^{}]+)\}\{([^{}]+)\}", aux):
        order[section] += 1
        numbers[f"biblatex:{section}:{key}"] = str(order[section])
    return numbers


def numbering_findings(before, after):
    if before == after:
        return
    lost = sorted(key for key, value in before.items()
                  if key not in after or value and not after[key].strip())
    if lost:
        yield issue("numbering", f"原稿的 {len(lost)} 个标签或引用键在译稿中缺失或编号为空，含 "
                    + "、".join(lost[:4])[:210], confirmed=True, keys=lost[:4])

    # Printed figure, section and equation numbers can overlap, even within
    # the same chapter. A newly merged numeric bibliography entry is distinct.
    owners = {}
    conflicts = set()
    for key in before.keys() & after.keys():
        value = after[key]
        if key.startswith("bibcite:") and value.isdecimal() and before[key].isdecimal():
            other = owners.setdefault(value, key)
            if before[key] != before[other]:
                conflicts.update((key, other))
    if conflicts:
        example = sorted(conflicts)[:4]
        yield issue("numbering", "原稿中不同的文献在译稿中共用编号，含 "
                    + "、".join(example)[:210], confirmed=True, keys=example)
    if not lost and not conflicts:
        yield issue("numbering", "标签或引文编号顺序与原稿不同，未发现缺失或新冲突。",
                    severity="warning", confirmed=False)


def issue(kind, message, **data):
    return dict(
        kind=kind, message=message, severity=data.pop("severity", "error"), **data
    )


def translated_numbers(text):
    # In English dates the month is spelled out. In Chinese it is a number.
    text = unicodedata.normalize("NFKC", text).replace("−", "-").replace(r"\%", "%")
    text = re.sub(r"(?<![零一二三四五六七八九十百千万\d])百米", "100米", text)
    text = re.sub(r"(?<![零一二三四五六七八九十百千万\d])([一二两三四五六七八九])(?=[维秒])",
                  lambda m: str("零一二三四五六七八九".index(m[1].replace("两", "二"))), text)
    digits = "zero one two three four five six seven eight nine".split()
    text = re.sub(r"\b(" + "|".join(digits) + r")(?=[ -]seconds?\b)",
                  lambda m: str(digits.index(m[1].lower())), text, flags=re.I)
    months = "January February March April May June July August September October November December".split()
    text = re.sub(
        r"\b(" + "|".join(months) + r") (?=\d{1,2},? \d{4}\b)",
        lambda m: str(months.index(m[1]) + 1) + " ",
        text,
    )
    # A minus in a signed value or exponent matters. A hyphen in "Fig-3" or
    # "2-3" is not a sign. Ignore typography such as spaces before a percent.
    numbers = re.findall(
        r"(?:(?<![a-z0-9])[+±-][ \t]*)?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?(?:[ \t]*%)?",
        text.lower(),
    )
    return sorted("".join(n.split()) for n in numbers)


def reversed_range(source, text):
    """Only flag a reversed pair, not a range moved ahead of another quantity."""
    value = r"([+±-]?\d+(?:\.\d+)?%?)"
    pairs = re.findall(r"\bfrom\s+" + value + r"\s+to\s+" + value, source, re.I)
    if not pairs:
        return False
    target = unicodedata.normalize("NFKC", text).replace("−", "-").replace(r"\%", "%")
    ranges = re.findall(r"[由从]\s*" + value + r"\s*(?:上升|升|降|增|减|提高|减少|下降)?[至到]\s*" + value, target)
    return any(a != b and (b, a) in ranges and (a, b) not in ranges for a, b in pairs)


def copied_prose(segments, translations):
    """Reserve blocking findings for unchanged long or consecutive prose."""
    copied = set()
    previous = None
    connectors = set("the is are has was be by of we in to with this that and for on".split())
    for path, _, _, key, source in segments:
        text = translations[key]
        # Ignore typographic spacing, but not Chinese added by the translator.
        if re.search("[一-龥]", source):
            previous = None
            continue
        if source.split() != text.split():
            # A translated heading can hide a whole copied paragraph in the
            # same block. Require a verbatim passage from this specific source.
            original = "".join(source.split())
            for fragment in re.split(r"[\u3400-\u9fff]+", text):
                words = list(re.finditer(r"\b[a-z]{2,}\b", fragment))
                if len(words) < 18 or len({m[0] for m in words} & connectors) < 3:
                    continue
                passage = "".join(fragment[words[0].start():words[-1].end()].split())
                if passage in original:
                    copied.add(key)
                    break
            previous = None
            continue
        # Proper names, acronyms, and lists of symbols can legitimately survive
        # unchanged. Look for actual English prose, not just ASCII characters.
        words = re.findall(r"\b[a-z]{2,}\b", source)
        content = {word for word in words if len(word) >= 3} - connectors
        if len(words) < 8 or len(set(words) & connectors) < 2 or len(content) < 3:
            previous = None
            continue
        if len(words) >= 18:
            copied.add(key)
        if previous and previous[0] == path:
            copied.update((previous[1], key))
        previous = path, key
    return copied


def check_prose(segments, translations, units=(), captions=()):
    # An echoed English paragraph can be valid TeX but still untranslated.
    copied = copied_prose(segments, translations)
    # Chinese word order can shift a number or clause across an inline reference.
    # Check the same unit that was sent to the translator, never adjacent paragraphs.
    originals = {s[3]: s[4] for s in segments}
    grouped = {}
    for unit in units:
        parts = unit["parts"]
        if len(parts) > 1:
            pair = (" ".join(originals[k] for k in parts), " ".join(translations[k] for k in parts))
            for part in parts:
                grouped[part] = (unit["id"], *pair)
    seen = set()
    for path, _, _, key, source in segments:
        text = translations[key]
        group, whole, translated = grouped.get(key, (key, source, text))
        # Captions are shorter than paragraphs. Only count an unchanged
        # descriptive caption, leaving names and acronyms alone.
        echoed_caption = (key in captions and source.split() == text.split()
                          and not re.search("[一-龥]", source)
                          and len(re.findall(r"\b[a-z]{3,}\b", source)) >= 3)
        if key in copied or echoed_caption:
            yield issue(
                "untranslated_segment", path.name + (" 中有图表题未翻译。" if echoed_caption else " 中有英文正文原样返回。"),
                id=key, confirmed=True
            )
        elif key == group and len(re.findall(r"[a-zA-Z]{2,}", whole)) >= 8 and (
            not re.search("[一-龥]", translated)
            or len(re.findall("[一-龥]", translated)) < len(whole) * 0.045
            and len(whole) >= 200
        ):
            yield issue(
                "untranslated_segment",
                path.name + " 中存在疑似漏译的正文。",
                id=key,
                severity="warning",
            )
        elif len(source) >= 90 and len(text) < 0.13 * len(source) and len(translated) < 0.13 * len(whole):
            yield issue(
                "short_translation",
                path.name + " 中的译段异常短，请核对漏译或串段。",
                id=key,
                severity="warning",
            )
        if (group not in seen and translated_numbers(text) != translated_numbers(source)
                and translated_numbers(whole) != translated_numbers(translated)):
            seen.add(group)
            yield issue(
                "numeric_change",
                path.name + " 译段的数字与原文有差异。",
                id=key,
                severity="warning",
            )
        elif reversed_range(source, text):
            yield issue(
                "numeric_order",
                path.name + " 中的起止数值顺序有变化，请核对变化方向。",
                id=key,
                severity="warning",
            )


def rendered_losses(source, candidate, segments, translations, fallbacks, captions):
    """Match the expected Chinese text to the *entire* PDF, after reflow.

    A source segment may be in a disabled branch or an unused macro. Confirm
    it was rendered in the baseline before treating absence as evidence.
    """
    def normalized(text, pattern):
        return re.sub(pattern, "", unicodedata.normalize("NFKC", text)).lower()

    def probes(text, width):
        mid = (len(text) - width) // 2
        return (text[:width], text[mid:mid+width], text[-width:])

    english = [normalized(p["text"], "[^A-Za-z]") for p in source]
    chinese = normalized("".join(p["text"] for p in candidate), "[^一-鿿]")
    for path, _, _, key, original in segments:
        if key in fallbacks:
            continue
        caption = key in captions
        target_width, source_width = (4, 8) if caption else (8, 20)
        expected = normalized(translations[key], "[^一-鿿]")
        if len(expected) < 3 * target_width or any(sample in chinese for sample in probes(expected, target_width)):
            continue
        raw = normalized(original, "[^A-Za-z]")
        if len(raw) < 3 * source_width:
            continue
        marks = probes(raw, source_width)
        hits = [i for i, page in enumerate(english, 1) if all(sample in page for sample in marks)]
        if len(hits) != 1:
            continue
        label = "图表题" if caption else "正文"
        yield issue("caption_loss" if caption else "body_loss",
                    f"{path.name} · 原稿第 {hits[0]} 页的{label}在译稿全文均未找到对应译文，请检查排版。",
                    id=key, originalPage=hits[0], confirmed=True)


def problems(log, origins, targets):
    for amount, line in re.findall(
        r"Float too large for page by (\d+(?:\.\d+)?)pt on input line (\d+)", log
    ):
        yield issue("vertical_overflow",
                    f"第 {line} 行浮动图表超过页面高度 {float(amount):.1f} pt。",
                    overflowPt=float(amount), severity="warning")
    vertical = [
        float(v)
        for v in re.findall(r"Overfull \\vbox \((\d+(?:\.\d+)?)pt too high\)", log)
    ]
    if vertical and max(vertical) > 10:
        yield issue(
            "vertical_overflow",
            f"页面或栏高度超限，最大 {max(vertical):.1f} pt，请核对浮动图表和分页。",
            overflowPt=max(vertical),
            severity="error" if max(vertical) > 20 else "warning",
        )
    for m in re.finditer(
        r"Overfull \\hbox \(([0-9.]+)pt too wide\)[^\n]*?lines? (\d+)(?:--(\d+))?",
        log,
    ):
        if not m[2] or m[1].count(".") > 1 or m[1] == "." or float(m[1]) < 3:
            continue
        files = re.findall(r"\(\./([^()\n]+?\.tex)\b", log[: m.start()])
        name = (
            files[-1] if files else next(iter(origins)) if len(origins) == 1 else None
        )
        start, end = int(m[2]), int(m[3] or m[2])
        hits = [
            t
            for t in targets
            if t["file"] == name and t["startLine"] <= end and t["endLine"] >= start
        ]
        # Prefer the smallest overlapping table or formula over its containing float.
        hits.sort(key=lambda t: t["endLine"] - t["startLine"])
        label = f"{name or 'TeX'} 第 {start} 行超宽 {float(m[1]):.1f} pt"
        if hits:
            t = hits[0]
            yield issue(
                t["kind"] + "_overflow",
                label,
                id=t["id"],
                overflowPt=float(m[1]),
                severity="error" if float(m[1]) > 8 else "warning",
            )
        else:
            ids = {
                k
                for n, keys in origins.get(name, {}).items()
                if start <= n <= end
                for k in keys
            }
            yield issue(
                "overflow",
                label,
                **({"id": ids.pop()} if len(ids) == 1 else {}),
                overflowPt=float(m[1]),
                severity="error" if float(m[1]) > 10 else "warning",
            )


def is_blocking(report):
    return any(i.get("severity") == "error" for i in report["issues"])


def baseline_stem(selected_main):
    # Alternate entry points share the archive but not their pagination or numbering.
    if selected_main:
        return "baseline-" + hashlib.sha256(selected_main.encode()).hexdigest()[:16]
    return "baseline"


def compiled_report(root, main, paths, segments, translations, workspace, mode, selected_main=None, task=None):
    fallbacks = {}
    captions = set()
    origins = rebuild(main, segments, translations, fallbacks, captions)
    notices = [
        issue("inline_fallback", f"{p.name} · 第 {n} 段暂用原文。{fallbacks[k]}。", id=k)
        for n, (p, _, _, k, _) in enumerate(segments, 1) if k in fallbacks
    ]
    layout_file = workspace / "layout.json"
    layout = (
        json.loads(layout_file.read_text())
        if mode != "baseline" and layout_file.exists()
        else {}
    )
    targets = layout_project(main, paths, layout)
    out = root.parent / "build"
    out.mkdir()
    candidate = root.parent / "checked.pdf"
    try:
        report = compile_pdf(main, root, out, candidate, origins, targets, task)
    except LayoutError as exc:
        return {
            "error": str(exc),
            "layoutTargets": targets,
            "issues": notices + [
                dict(i, kind="compile", severity="error")
                for i in layout_issues(exc.log, origins)
            ],
        }
    numbers = report.pop("numbers")
    report["layoutTargets"] = targets
    report["labels"] = sum(k.startswith("newlabel:") for k in numbers)
    report["citations"] = len(numbers) - report["labels"]
    stem = baseline_stem(selected_main)
    cache = task.base if task else workspace
    saved = cache / (stem + ".json")
    reference = cache / (stem + ".pdf")
    shasum = task.state["sha"] if task else hashlib.sha256((workspace / "source.tar").read_bytes()).hexdigest()
    if mode == "baseline":
        if candidate.exists():
            candidate.replace(reference)
        report.pop("layoutTargets")
        metadata = {"sha": shasum, "numbers": numbers}
        if task:
            metadata.update(task.metadata, report=report, size=reference.stat().st_size,
                            pdfHash=hashlib.sha256(reference.read_bytes()).hexdigest())
        temp = saved.with_suffix(".json.tmp")
        temp.write_text(json.dumps(metadata))
        temp.replace(saved)
        return report
    if saved.exists():
        baseline = json.loads(saved.read_text())
        if shasum != baseline["sha"]:
            raise ValueError("源文件已变更，请重新预检。")
        report["issues"].extend(numbering_findings(baseline["numbers"], numbers))
    report["issues"][:0] = notices
    report["issues"].extend(i for i in check_prose(segments, translations, captions=captions)
                            if i.get("id") not in fallbacks)
    report["segments"] = len(segments)
    if candidate.exists():
        # Use the same sources and toolchain for both sides of the layout audit.
        try:
            baseline_pdf = reference if saved.exists() and reference.is_file() else None
            rendered = audit(baseline_pdf, candidate, verify_content=lambda source, target:
                             rendered_losses(source, target, segments, translations, fallbacks, captions))
            if baseline_pdf:
                rendered["reference"] = "baseline"
        except Exception:
            rendered = {"issues": [issue("audit", "页面检查未完成，请打开译文核对。", severity="warning")]}
        report["issues"].extend(rendered.pop("issues"))
        report.update(rendered)
        # An active balance output routine may silently discard queued floats.
        if report["unresolved"] or any(
            i.get("confirmed") is not False and i["kind"]
            in ("blank_page", "caption_loss", "numbering", "vertical_overflow")
            for i in report["issues"]
        ):
            balances = [
                t for t in targets if t["kind"] == "balance" and t["id"] not in layout
            ]
            if balances:
                report["issues"].insert(
                    0,
                    issue(
                        "float_queue",
                        "双栏平衡可能影响图表位置，可尝试关闭后复编。",
                        id=balances[0]["id"],
                        severity="warning",
                    ),
                )
                report["layoutTargets"] = balances + [
                    t for t in targets if t not in balances
                ]
        # Keep a readable first edition even when optional repair fails.
        candidate.replace(workspace / "candidate.pdf")
        report["pdfReady"] = True
        if mode == "compile":
            (workspace / "chinese.pdf").write_bytes(
                (workspace / "candidate.pdf").read_bytes()
            )
    (workspace / "quality.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2)
    )
    return report


def work(mode, workspace, selected_main=None, job=None, request=None):
    selected_main = selected_main or None
    paper = mode == "paper"
    action = json.loads(request or "{}") if mode in ("workspace", "paper") else {}
    if action.get("action") == "fork":
        if paper:
            raise ValueError("论文工作区不支持分叉。")
        return TaskWorkspace.fork(workspace, job, action.get("from"), baseline_stem(action.get("main") or selected_main))
    context = TaskWorkspace(workspace, job or ("paper" if paper else job), mode) if (job or paper) else nullcontext()
    with context as task, tempfile.TemporaryDirectory(dir=workspace) as tmp:
        root = Path(tmp) / "src"
        root.mkdir()
        if task:
            task.materialize(root, unpack, True if paper else mode == "workspace", action)
            if paper:
                return task.handle(action)
            if mode == "workspace":
                if action.get("action") != "check":
                    return task.handle(action)
                mode = "baseline"
        else:
            unpack(workspace / "source.tar", root)
        paths = []
        if mode not in ("prepare", "saved", "baseline", "compile", "trial"):
            raise ValueError("不支持的操作。")
        translations = None
        if mode in ("saved", "compile", "trial"):
            translations = json.loads((workspace / "zh.json").read_text(encoding="utf8"))
        blocks = translations is None or any(str(k).startswith("b-") for k in translations)
        selection = {}
        try:
            main, segments = project(root, paths, blocks, selected_main=selected_main, selection=selection)
            selected_main = selection.get("main", selected_main)
        except MainChoice as choice:
            return {"mainChoices": choice.args[0]}
        except (ValueError, OSError) as exc:
            if not task:
                raise
            return {**selection, "ok": False, "error": str(exc), "issues": [issue("source", str(exc))],
                    "compiler": task.compiler(selection.get("main", selected_main), root.parent / "build")}
        if task:
            stem = baseline_stem(selected_main)
            segments = task.bind(stem, segments)
            if mode == "baseline" and not action:
                cached = task.cached_report()
                if cached:
                    return dict(cached, **{**selection, "main": str(main.relative_to(root))},
                                compiler=task.compiler(str(main.relative_to(root)), root.parent / "build"))
        # Pre-1.5 excluded all declared theorem environments, including remarks.
        # Before 1.1.1 boxed captions were skipped. Before 0.15.3 table
        # cells were also translated. Only use exact saved maps.
        if blocks and translations is not None and set(translations) != {r[3] for r in segments}:
            for prose_only, boxed in ((True, True), (True, False), (False, False)):
                legacy_paths = []
                _, legacy = project(root, legacy_paths, True, prose_only=prose_only,
                                    selected_main=selected_main, boxed_captions=boxed, legacy_statements=True)
                if task:
                    legacy = task.bind(stem, legacy)
                if set(translations) == {r[3] for r in legacy}:
                    paths, segments = legacy_paths, legacy
                    break
        if mode in ("prepare", "saved"):
            return {
                **selection, "main": str(main.relative_to(root)),
                "segments": [
                    {"id": key, "text": text} for _, _, _, key, text in segments
                ],
            }
        if mode == "baseline":
            translations = {key: raw for _, _, _, key, raw in segments}
        try:
            result = compiled_report(
                root, main, paths, segments, translations, workspace, mode, selected_main, task
            )
        except (ValueError, OSError) as exc:
            if not task:
                raise
            result = {"error": str(exc)}
        if task:
            if mode == "baseline":
                result.pop("layoutTargets", None)
            result["main"] = str(main.relative_to(root))
            pdf = None
            if mode == "baseline" and result.get("ok"):
                pdf = task.reference
            elif result.get("pdfReady"):
                pdf = workspace / "candidate.pdf"
            compiler = task.compiler(result["main"], root.parent / "build", pdf)
            result["compiler"] = compiler
            if result.get("error"):
                result["ok"] = False
                if compiler.get("exitCode"):
                    tail = (compiler["stderr"].strip() or compiler["stdout"].strip())[-1100:]
                    result["error"] = f"{compiler['program']} · 退出码 {compiler['exitCode']}\n{tail}"
                if not result.get("issues"):
                    result["issues"] = [issue("compile", result["error"])]
            elif action.get("action") == "check" and result.get("ok"):
                task.promote()
            result["draft"] = bool(task.state.get("draft"))
        result.update(selection)
        return result


if __name__ == "__main__":
    try:
        result = work(sys.argv[1], Path(sys.argv[2]).absolute(), *sys.argv[3:])
    except (OSError, UnicodeError, tarfile.TarError, EOFError, json.JSONDecodeError):
        result = {
            "error": "无法处理源文件或编译产物，请检查 UTF-8 编码、依赖和文件完整性。"
        }
    except ValueError as error:
        result = {"error": str(error)[:240]}
    except Exception:
        result = {"error": "源码处理失败，请尝试 PDF 翻译。"}
    print(json.dumps(result, ensure_ascii=False))
