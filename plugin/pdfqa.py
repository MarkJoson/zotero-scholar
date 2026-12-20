"""Rendered PDF checks for the arXiv translation worker (stdlib + Poppler)."""

from collections import Counter
import hashlib
from pathlib import Path
import re
import resource
import subprocess
import tempfile
import xml.etree.ElementTree as ET


def _qa_limits():
    # The caller is a single-threaded Python worker. Bound decoded images, not
    # just the compressed PDF size. No output paths are derived from the PDF.
    for kind, cap in [
        (resource.RLIMIT_AS, 1200 << 20),
        (resource.RLIMIT_FSIZE, 160 << 20),
    ]:
        _, hard = resource.getrlimit(kind)
        cap = min(cap, hard) if hard != resource.RLIM_INFINITY else cap
        resource.setrlimit(kind, (cap, cap))


def _poppler(pdf, command, *args):
    with tempfile.TemporaryFile() as output:
        try:
            subprocess.run(
                ["/usr/bin/" + command, "-q", *args, str(Path(pdf).absolute())],
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=subprocess.DEVNULL,
                timeout=40,
                preexec_fn=_qa_limits,
                check=True,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise ValueError(
                f"PDF 校验失败，请检查 {command}、文档完整性或文件大小。"
            ) from exc
        output.seek(0)
        return output.read()


def _ink(data):
    """Measure true blank areas, including vector drawings invisible to text extraction."""
    start = 0
    while start < len(data):
        m = re.compile(rb"P5\s+(\d+)\s+(\d+)\s+255\s").match(data, start)
        if not m:
            raise ValueError("无法识别 PDF 页面的灰度图。")
        w, h = map(int, m.groups())
        start = m.end()
        if min(w, h) < 5 or start + w * h > len(data):
            raise ValueError("PDF 页面尺寸异常。")
        page = data[start : start + w * h]
        start += w * h
        occupied = sum(p < 245 for p in page) / (w * h)
        gaps = []
        for left, right in ((0.05, 0.49), (0.51, 0.95)):
            hits = []
            for y in range(int(h * 0.06), int(h * 0.95)):
                strip = page[y * w + int(w * left) : y * w + int(w * right)]
                if sum(p < 245 for p in strip) >= 2:
                    hits.append(y)
            # Preserve the position and column for the float check below.
            for a, b in zip(hits, hits[1:]):
                if (b - a - 1) / h > 0.32:
                    gaps.append((left, (a + 1) / h, right, b / h))
        yield occupied, gaps


def _overlaps(image, line):
    dx = min(image[2], line[2]) - max(image[0], line[0])
    dy = min(image[3], line[3]) - max(image[1], line[1])
    area = (line[2] - line[0]) * (line[3] - line[1])
    picture = (image[2] - image[0]) * (image[3] - image[1])
    return (
        dx > 0 and dy > 0 and area > 0 and picture >= 0.001 and dx * dy >= 0.30 * area
    )


def _same_column(a, b):
    return min(a[2], b[2]) - max(a[0], b[0]) > 0.06


def _text_collision(lines):
    # Poppler can split a line into runs, especially near formulas and links.
    # Only compare substantial runs sharing at least half a line's height.
    active = []
    for box, text in sorted(set(lines), key=lambda item: (item[0][1], item[0], item[1])):
        active = [(b, t) for b, t in active if b[3] > box[1]]
        for other, previous in active:
            height = max(other[3] - other[1], box[3] - box[1])
            dy = min(other[3], box[3]) - box[1]
            dx = min(other[2], box[2]) - max(other[0], box[0])
            if previous != text and dy > 0.5 * height and dx > 0.022:
                return (max(other[0], box[0]), box[1], min(other[2], box[2]), box[1] + dy)
        active.append((box, text))


def _float_gap(gaps, images, lines, captions):
    # Require the blank strip to actually border the float, in the same column.
    for gap in sorted(gaps, key=lambda b: b[3] - b[1], reverse=True):
        before = any(_same_column(b, gap) and abs(b[3] - gap[1]) < 0.025 for b, _ in lines)
        for image in images:
            if not _same_column(image, gap) or image[3] - image[1] < 0.04:
                continue
            if before and abs(image[1] - gap[3]) < 0.035:
                return ("layout_gap", gap)
            if abs(image[3] - gap[1]) < 0.035 and any(
                _same_column(c, gap) and abs(c[1] - gap[3]) < 0.025 for c in captions
            ):
                return ("caption_gap", gap)


def _english(text):
    # Skip literal code and URI fragments. Multi-column text may arrive
    # wrapped into dozens of XML nodes, so line breaks are soft boundaries.
    text = re.sub(
        r"`[^`]*`|https?://\S+|doi:\s*\S+|10\.\d{4,9}/\S+", " ", text, flags=re.I
    )
    for fragment in re.split(r"[^\x00-\x7f]+", text):
        words = re.findall(r"\b[a-zA-Z]{2,}\b", fragment)
        if (
            len(words) >= 18
            and len(
                re.findall(
                    r"\b(?:is|the|of|for|are|that|from|was|been|our|we|be|by|and|to|on|in|it|this|with)\b",
                    fragment,
                    re.I,
                )
            )
            >= 3
        ):
            return True
    return False


def _layout(pdf):
    xml = _poppler(pdf, "pdftohtml", "-xml", "-stdout", "-dataurls", "-zoom", "1")
    # Both PDFs come from the same TeX project. Identify an unchanged
    # raster even when it moved or was scaled to fit the column.
    def fingerprint(match):
        digest = hashlib.sha256(memoryview(xml)[match.start():match.end()]).hexdigest()
        return b' fingerprint="' + digest.encode() + b'"'
    try:
        pages = ET.fromstring(re.sub(rb' src="data:[^"]*"', fingerprint, xml)).findall("page")
    except ET.ParseError as exc:
        raise ValueError("PDF 页面结构无法解析。") from exc
    if not pages:
        raise ValueError("PDF 中没有可校验的页面。")
    return pages


def _read_pages(pdf, visual):
    pages = _layout(pdf)
    pixels = (
        list(_ink(_poppler(pdf, "pdftoppm", "-gray", "-scale-to", "192")))
        if visual
        else []
    )
    if visual and len(pages) != len(pixels):
        raise ValueError("页面渲染数量与 PDF 结构不符。")
    refs = False
    result = []
    for i, page in enumerate(pages):
        w, h = float(page.get("width")), float(page.get("height"))
        if not (w > 0 and h > 0):
            raise ValueError("PDF 页面尺寸无效。")

        def box(e):
            x, y = float(e.get("left")) / w, float(e.get("top")) / h
            return x, y, x + float(e.get("width")) / w, y + float(e.get("height")) / h

        rasters = [(n.get("fingerprint"), box(n)) for n in page.findall("image")]
        images = [b for _, b in rasters]
        images = [b for b in images if (b[2] - b[0]) * (b[3] - b[1]) >= 0.001]
        body, all_lines = [], []
        overlap = {}
        lines, figure_labels = [], []
        outside = None
        clipped = None
        for image in images:
            if min(image[:2]) < -0.025 or max(image[2:]) > 1.025:
                outside = clipped = image
        for node in page.findall("text"):
            line = "".join(node.itertext()).strip()
            if not line:
                continue
            heading = "".join(line.upper().split())
            if heading in {
                "REFERENCES",
                "EFERENCES",
                "BIBLIOGRAPHY",
                "参考文献",
                "引用文献",
            }:
                refs = True
            if re.match(r"^(?:A?PPENDI(?:X|CES)|附录|补充材料)", heading):
                refs = False
            all_lines.append(line)
            if not refs:
                body.append(line)
            b = box(node)
            if re.match(r"^(?:Fig(?:ure)?\.?|图)\s*(?:\d+|[IVXLCDM]+)\s*[:：.．]", line, re.I):
                figure_labels.append(b)
            if len(line) > 1 and (min(b[:2]) < -0.01 or max(b[2:]) > 1.01):
                outside = b
                if min(b[:2]) < -0.015 or max(b[2:]) > 1.015:
                    clipped = b
            if b[2] - b[0] > 0.14 and (
                len(line) >= 24 or len(re.findall("[一-鿿]", line)) >= 9
            ):
                if 0.06 <= b[1] <= 0.94 and b[3] > b[1]:
                    lines.append((b, line))
                for image in images:
                    if _overlaps(image, b):
                        # Labels embedded in figures can move together with a
                        # float. Crossing its boundary is stronger evidence.
                        crosses = b[0] < image[0] - 0.02 or b[2] > image[2] + 0.02
                        overlap["".join(line.split())] = (b, crosses)
                        break
        full = "\n".join(all_lines)
        prose = "\n".join(body)
        amount = len(re.findall(r"[A-Za-z]{2,}", prose)) + 0.55 * len(
            re.findall("[一-鿿]", prose)
        )
        captions = set()
        for match in re.finditer(
            r"^(Fig(?:ure)?\.?|图|Table|表)\s*([0-9]{1,4}|[IVXLCDM]{1,8})\s*[:：.．]",
            full,
            re.I | re.M,
        ):
            kind = "图" if match[1].lower().startswith(("f", "图")) else "表"
            captions.add(kind + match[2].upper())
        occupied, gaps = pixels[i] if visual else (None, [])
        result.append(
            dict(
                text=full,
                body=prose,
                amount=amount,
                images=len(images),
                rasters=rasters,
                captions=captions,
                overlap=overlap,
                outside=outside,
                clipped=clipped,
                ink=occupied,
                gap=max((b[3] - b[1] for b in gaps), default=0),
                float_gap=_float_gap(gaps, images, lines, figure_labels),
                collision=_text_collision(lines),
            )
        )
    return result


def _question_contexts(text):
    # Never excuse isolated marks, split lines, or explicit citation markers.
    if re.search(r"\?\s*\n\s*\?", text):
        yield None
    for line in text.splitlines():
        if not re.search(r"\?\s*\?", line):
            continue
        if not any(c.isalpha() for c in line) or re.search(
            r"(?:[\[(]|\b(?:fig(?:ure)?|table|eq(?:uation)?|sec(?:tion)?|ref)\.?|[图表式第])\s*\?\s*\?",
            line,
            re.I,
        ):
            yield None
        else:
            yield " ".join(line.split())


def _same_sparse_cover(original, source, translated):
    # An identical text layer alone cannot rule out lost vector artwork.
    # Only render the original cover for likely short-title false positives.
    title = "".join(translated[0]["text"].split())
    if (
        not source
        or len(translated) < 2
        or translated[0]["ink"] >= 0.002
        or len(title) > 8
        or sum(c.isalpha() for c in title) < 2
        or title != "".join(source[0]["text"].split())
    ):
        return False
    first = _poppler(
        original, "pdftoppm", "-f", "1", "-l", "1", "-gray", "-scale-to", "192"
    )
    ink, _ = next(_ink(first))
    return ink < 0.002


def _assess(source, translated, same_cover=False):
    issues = []

    def finding(kind, page, message, severity="warning", **data):
        issues.append(
            dict(kind=kind, page=page, message=message, severity=severity, **data)
        )

    original_labels = set().union(*(p["overlap"] for p in source))
    literals = Counter(
        line for p in source for line in _question_contexts(p["text"]) if line
    )
    for number, p in enumerate(translated, 1):
        chars = len(re.sub(r"\s", "", p["text"]))
        if p["ink"] < 0.002 and (
            not chars
            or (chars <= 8 and (len(translated) > 1 or p["text"].strip().isdigit()))
        ):
            if number == 1 and same_cover:
                finding(
                    "sparse_cover", number, "原稿和译文首页均仅有相同的短标题，请核对。"
                )
            elif number == len(translated) and number > 1 and any(
                c.isalpha() for c in p["text"]
            ):
                finding("sparse_page", number, "末页仅有少量文字。")
            else:
                finding(
                    "blank_cover" if number == 1 else "blank_page",
                    number,
                    "页面几乎全白，仅有页码或无正文。",
                    "error",
                )
        elif chars < 60 and p["ink"] < 0.028:
            if number == 1 and len(translated) > 1:
                finding(
                    "sparse_cover",
                    number,
                    "首页仅有少量文字，检查标题页与首图分页。",
                    "error" if source and source[0]["amount"] >= 80 else "warning",
                )
            elif number < len(translated):
                finding("sparse_page", number, "本页仅有少量文字，请检查意外分页。")
        float_gap = p["float_gap"]
        if float_gap:
            kind, rect = float_gap
            existing = any(
                original["float_gap"] and original["float_gap"][0] == kind and (
                    p["captions"] & original["captions"]
                    or (i == number and not (p["captions"] or original["captions"]))
                )
                for i, original in enumerate(source, 1)
            )
            finding(
                kind,
                number,
                ("图片与图题之间" if kind == "caption_gap" else "图片上方")
                + "连续留白约 %.0f%% 页高。" % (100 * (rect[3] - rect[1])),
                confirmed=not existing, rect=rect,
            )
        elif p["gap"] > 0.32:
            finding(
                "layout_gap",
                number,
                "栏内连续留白约 %.0f%% 页高，请核对图表位置。" % (100 * p["gap"]),
            )
        new = p["overlap"].keys() - original_labels
        if new:
            rect, crosses = max(
                (p["overlap"][line] for line in new), key=lambda item: (item[1], item[0])
            )
            # A renamed label in place is not sufficient evidence. Look for
            # text crossing a border or an extra line over the same figure.
            strong = crosses or (
                number <= len(source)
                and source[number - 1]["images"] == p["images"]
                and len(p["overlap"]) > len(source[number - 1]["overlap"])
            )
            finding(
                "image_overlap", number,
                "正文与图像框重叠。" if strong else "可能是图内文字，请核对。",
                rect=rect, confirmed=strong and 0.06 <= rect[1] <= 0.94,
            )
        if p["collision"]:
            finding("text_overlap", number, "正文行相互覆盖。", confirmed=True, rect=p["collision"])
        if p["outside"]:
            finding(
                "page_overflow",
                number,
                "检测到内容越过纸张边界，检查宽公式、表格和图片。",
                "error" if p["clipped"] else "warning",
                confirmed=bool(p["clipped"]), rect=p["clipped"] or p["outside"],
            )
        contexts = Counter(_question_contexts(p["text"]))
        if contexts:
            unexpected = bool(contexts - literals)
            literals -= contexts
            finding(
                "unresolved_reference",
                number,
                "PDF 含未解析的双问号，请检查引用。"
                if unexpected
                else "原稿同一行已有双问号，请确认属于正文。",
                "error" if unexpected else "warning",
            )
        if _english(p["body"]):
            finding("untranslated", number, "检测到连续英文。请核对正文，图表内容、定义和定理可保留原文。")

    def count(rows, key):
        return sum(row[key] for row in rows)

    answer = {
        "pages": len(translated),
        "originalPages": len(source) or None,
        "issues": issues,
        "images": count(translated, "images"),
        "originalImages": count(source, "images") if source else None,
    }
    if not source:
        return answer
    # Page numbers may legitimately differ after Chinese reflow. Compare
    # independent landmarks rather than equating shorter output with lost pages.
    if count(source, "amount") >= 100 and count(translated, "amount") < 0.50 * count(
        source, "amount"
    ):
        finding(
            "body_loss",
            1,
            "可识别的译文正文量不足原文估计的一半，请核对缺段、附录与字符提取。",
            "error"
            if count(translated, "amount") < 0.15 * count(source, "amount")
            else "warning",
        )
    if len(translated) < 0.75 * len(source):
        finding(
            "page_change",
            1,
            f"页数从 {len(source)} 变为 {len(translated)}，请对照章节与附录核实。",
        )
    if answer["images"] < 0.8 * answer["originalImages"]:
        finding(
            "image_loss",
            1,
            f"光栅图块从 {answer['originalImages']} 降到 {answer['images']}，请核对图像。",
            "error"
            if not answer["images"] and answer["originalImages"] >= 3
            else "warning",
        )

    # A different image encoding, reflow or tiling is not proof of loss.
    # Require a uniquely identifiable, substantial figure to have vanished
    # without any newly introduced image data elsewhere in the manuscript.
    original = Counter(k for p in source for k, _ in p["rasters"] if k)
    current = Counter(k for p in translated for k, _ in p["rasters"] if k)
    if original - current and not (current - original):
        for number, p in enumerate(source, 1):
            for key, rect in p["rasters"]:
                if not key or original[key] != 1 or current[key]:
                    continue
                if (rect[2] - rect[0]) * (rect[3] - rect[1]) >= 0.03:
                    finding("image_loss", None, f"原稿第 {number} 页的图片在整份译稿中消失。",
                            confirmed=True, originalPage=number, rect=rect)

    def captions(rows):
        return set().union(*(p["captions"] for p in rows))

    answer.update(
        originalCaptions=len(captions(source)), captions=len(captions(translated))
    )
    missing = captions(source) - captions(translated)
    if missing:
        finding(
            "caption_loss",
            1,
            "未找到原文图表编号 "
            + "、".join(sorted(missing)[:12])
            + "，请核对图表或编号格式。",
        )

    # Find a missing interior page even if reflow kept the total page count.
    # An anchor must be unique to one source page and absent *everywhere*
    # in the translated body. Rounding or renumbering is a warning only.
    def landmarks(row):
        return set(
            re.findall(
                r"(?<![\d.])(?:\d+\.\d+|\d{3,})(?!\d)|\[\d{1,4}\]|\(\d{1,4}\)",
                row["body"].translate(str.maketrans("（）［］", "()[]")),
            )
        )

    anchors = [landmarks(p) for p in source]
    owners = {}
    for n, group in enumerate(anchors, 1):
        for token in group:
            owners[token] = n if token not in owners else None
    present = set().union(*(landmarks(p) for p in translated))
    for n, group in enumerate(anchors, 1):
        unique = {token for token in group if owners[token] == n}
        if len(unique) >= 3 and len(unique - present) >= 0.75 * len(unique):
            finding(
                "page_evidence_loss",
                1,
                f"原文第 {n} 页独有的 {len(unique)} 个数值或编号中，译文缺少 {len(unique - present)} 个，请核对缺页或改写。",
                originalPage=n,
            )

    def refs(rows):
        return set(
            re.findall(r"\[\s*(\d{1,4})\s*\]", "\n".join(p["text"] for p in rows))
        )

    if len(refs(source)) >= 3:
        absent = refs(source) - refs(translated)
        if absent:
            finding(
                "citation_loss",
                1,
                "未找到部分原文引用编号 "
                + "、".join(sorted(absent, key=int)[:12])
                + "，请检查参考文献。",
            )
    return answer


def audit(original, candidate, verify_content=None):
    translated = _read_pages(candidate, True)
    compare_gaps = any(p["float_gap"] for p in translated)
    source = _read_pages(original, compare_gaps) if original else []
    result = _assess(source, translated, _same_sparse_cover(original, source, translated))
    if verify_content and source:
        result["issues"].extend(verify_content(source, translated))
    return result


if __name__ == "__main__":
    import sys
    import json

    if len(sys.argv) != 3:
        raise SystemExit("usage: pdfqa.py original.pdf|- translated.pdf")
    print(
        json.dumps(
            audit(sys.argv[1] if sys.argv[1] != "-" else None, sys.argv[2]),
            ensure_ascii=False,
        )
    )
