"""Bounded LaTeX layout operations. Model input is only target ID -> action."""

from bisect import bisect_left
import hashlib
import re
from pathlib import Path

_LAYOUT_SKIP = re.compile(
    r"\\(?:[%\\]|verb\*?(?P<v>[^\sA-Za-z]).*?(?P=v)|"
    r"begin\s*\{(?P<env>verbatim\*?|Verbatim|minted|lstlisting|comment)\}"
    r"[\s\S]*?\\end\s*\{(?P=env)\})|%[^\n]*"
)
_LAYOUT_TOKEN = re.compile(
    r"\\(begin|end)\s*\{((?:figure|tabular|equation|eqnarray|align|alignat|flalign|multline|gather)\*?)\}"
    r"|\\(\[|\])|(?<!\\)\$\$"
)
_LAYOUT_GAP = re.compile(
    r"\\vspace\*?\s*\{\s*(-\s*(?:\d*\.\d+|\d+)\s*(?:pt|mm|cm|in|em|ex|bp))\s*\}"
)
_LAYOUT_GRAPHIC = re.compile(r"\\includegraphics\*?\s*(?:\[[^\[\]]*\]\s*)?\{[^{}\n]+\}")
_LAYOUT_PLACEMENT = re.compile(r"\s*(\[[ \t]*[htbpH! ]*\])")
_LAYOUT_OPEN = r"\begingroup\leavevmode\setbox0=\hbox{"
_LAYOUT_CLOSE = (
    r"}\ifdim\wd0>\linewidth\resizebox{\linewidth}{!}{\box0}\else\box0\fi\endgroup{}"
)


def _layout_mask(text):
    # Preserve all offsets and ignore tokens in comments or literal code.
    return _LAYOUT_SKIP.sub(lambda m: re.sub(r"[^\n]", " ", m[0]), text)


def _layout_environments(mask, start, stop):
    stack = []
    for token in _LAYOUT_TOKEN.finditer(mask, start, stop):
        op, name, bracket = token.groups()
        if bracket:
            op, name = ("begin" if bracket == "[" else "end"), "display"
        elif name is None:
            op = "end" if stack and stack[-1][0] == "$$" else "begin"
            name = "$$"
        if op == "begin":
            stack.append((name, token.start(), token.end()))
        elif stack and stack[-1][0] == name:
            _, a, opener = stack.pop()
            if not any(parent[0].rstrip("*") == name.rstrip("*") for parent in stack):
                yield name, a, opener, token.end()


def _layout_shrink(graphic):
    """Prefer width edits for simple symbolic widths. Scale both axes otherwise."""
    simple = re.fullmatch(
        r"\\includegraphics\*?\s*\[\s*width\s*=\s*((?:\d{0,2}\.\d{1,6}|\d{1,2})?)(\\(?:line|column|text)width)\s*\]\s*\{[^{}]+\}",
        graphic[0],
    )
    if simple:
        factor = float(simple[1] or 1)
        if factor >= 0.01 and (simple[2] == r"\linewidth" or factor <= 1):
            width = min(1, factor * 0.9)
            a, b = simple.span(1)
            return [
                (
                    graphic.start() + a,
                    graphic.start() + b,
                    f"{width:.7f}".rstrip("0").rstrip("."),
                )
            ]
    return [
        (graphic.start(), graphic.start(), r"\scalebox{0.9}{"),
        (graphic.end(), graphic.end(), "}"),
    ]


def _layout_candidates(mask, start, stop):
    for name, a, opener, b in _layout_environments(mask, start, stop):
        if name.startswith("tabular"):
            yield "table", a, b, {"fit": [(a, a, _LAYOUT_OPEN), (b, b, _LAYOUT_CLOSE)]}
        elif name.startswith("figure"):
            place = _LAYOUT_PLACEMENT.match(mask, opener)
            end = place.end() if place else opener
            placement = [
                (
                    place.start(1) if place else opener,
                    end,
                    "[!tbp]" if name.endswith("*") else "[!htbp]",
                )
            ]
            options = {"float": placement}
            shrink = []
            for graphic in _LAYOUT_GRAPHIC.finditer(mask, end, b):
                shrink.extend(_layout_shrink(graphic))
            if shrink:
                options.update(shrink=shrink, compact=placement + shrink)
            yield "figure", a, b, options
        else:
            # Keep the full math environment and original label/tag machinery.
            yield (
                "equation",
                a,
                b,
                {
                    size: [
                        (a, a, "\\begingroup\\" + size + " "),
                        (b, b, r"\endgroup{}"),
                    ]
                    for size in ("small", "footnotesize")
                },
            )
    for balancing in re.compile(r"\\balance(?![a-zA-Z@])").finditer(mask, start, stop):
        a, b = balancing.span()
        yield "balance", a, b, {"disable": [(a, b, r"\relax{}")]}
    for gap in _LAYOUT_GAP.finditer(mask, start, stop):
        yield "spacing", gap.start(), gap.end(), {"relax": [(*gap.span(1), "0pt")]}


def layout_project(main, paths, layout):
    """Discover edits on a fresh rebuild. Validate the whole plan before writes."""
    if not isinstance(layout, dict) or not all(
        isinstance(key, str) and isinstance(value, str) for key, value in layout.items()
    ):
        raise ValueError("修复指令必须由版面编号和动作组成。")
    main = Path(main)
    targets = []
    pending = set(layout)
    files, edits = {}, {}
    graphicx = False
    for path in sorted(set(map(Path, paths)) | {main}):
        filename = path.relative_to(main.parent).as_posix()
        if (
            not path.resolve().is_relative_to(main.parent.resolve())
            or ".." in Path(filename).parts
            or path.is_symlink()
            or path.suffix != ".tex"
        ):
            raise ValueError("无效的排版目标。")
        original = path.read_text(encoding="utf-8")
        mask = _layout_mask(original)
        start = 0
        if path == main:
            opening = re.search(r"\\begin\s*\{document\}", mask)
            if not opening:
                raise ValueError("没有找到主文档正文。")
            start = opening.end()
        tail = re.search(r"\\end\s*\{document\}", mask[start:])
        stop = start + tail.start() if tail else len(mask)
        files[path] = original
        edits[path] = []
        counters = {}
        breaks = [m.start() for m in re.finditer("\n", original)]
        for kind, a, b, options in sorted(
            _layout_candidates(mask, start, stop), key=lambda r: r[1]
        ):
            counters[kind] = counters.get(kind, 0) + 1
            key = f"{filename}\0{kind}\0{counters[kind]}"
            uid = "l" + hashlib.sha256(key.encode()).hexdigest()[:16]
            line = bisect_left(breaks, a) + 1
            preview = " ".join(mask[a:b].split())[:420]
            targets.append(
                dict(
                    id=uid,
                    kind=kind,
                    preview=preview,
                    actions=list(options),
                    file=filename,
                    startLine=line,
                    endLine=line + mask.count("\n", a, b),
                )
            )
            if len(targets) > 4000:
                raise ValueError("待核查版面区块过多。")
            if uid not in layout:
                continue
            pending.remove(uid)
            action = layout[uid]
            if action not in options:
                raise ValueError("此区块不支持选定的版面操作。")
            edits[path].extend(options[action])
            graphicx |= action in ("fit", "shrink", "compact")
    if pending:
        raise ValueError("版面操作目标不存在，请重新读取。")
    if graphicx:
        edits[main].append((opening.start(), opening.start(), r"\usepackage{graphicx}"))
    changed = {}
    for path, patches in edits.items():
        if not patches:
            continue
        parts, last = [], 0
        for a, b, replacement in sorted(patches, key=lambda patch: patch[:2]):
            if a < last or "\n" in files[path][a:b]:
                raise ValueError("版面修改重叠或超出可处理范围。")
            parts.extend((files[path][last:a], replacement))
            last = b
        changed[path] = "".join(parts) + files[path][last:]
    for path, text in changed.items():
        path.write_text(text, encoding="utf-8")
    return targets
