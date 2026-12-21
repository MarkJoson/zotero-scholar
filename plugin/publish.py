"""Render a reflowed, searchable Chinese reading copy using the Linux font stack."""

import ctypes as C
import json
import os
from pathlib import Path
import sys
import re
import subprocess
from tempfile import NamedTemporaryFile, TemporaryDirectory


class InvalidInput(Exception):
    pass


def bind(library, name, result, *arguments):
    function = getattr(library, name)
    function.argtypes = arguments
    function.restype = result
    return function


def run_tool(*args):
    return subprocess.run(args, check=True, timeout=25, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout


def raster(source, page, folder, size):
    dest = Path(folder) / "page"
    run_tool("/usr/bin/pdftocairo", "-png", "-singlefile", "-scale-to", str(size),
             "-f", str(page), "-l", str(page), source, str(dest))
    return dest.with_suffix(".png")


def extract(options):
    source = options["source"]
    page = options.get("page")
    if page is None:
        raw = run_tool("/usr/bin/pdfinfo", source).decode("utf-8", "replace")
        count = re.search(r"^Pages:\s+(\d+)", raw, re.MULTILINE)
        if not count or not 0 < int(count[1]) < 100000:
            raise InvalidInput("无法确定原稿页数，请检查 PDF。")
        return {"ok": True, "pages": [{} for _ in range(int(count[1]))]}
    if type(page) is not int or page < 1:
        raise InvalidInput("无效的 OCR 页码。")
    if not Path("/usr/bin/tesseract").is_file():
        return {"ok": True, "reason": "未安装 Tesseract，无法识别"}
    try:
        with TemporaryDirectory() as temp:
            image = raster(source, page, temp, 2400)
            raw = run_tool("/usr/bin/tesseract", str(image), "stdout", "-l", "eng", "tsv")
            words = []
            for line in raw.decode("utf8", "replace").splitlines()[1:]:
                fields = line.split("\t", 11)
                if len(fields) == 12 and fields[0] == "5" and fields[11].strip():
                    words.append((float(fields[10]), fields[11].strip()))
            text = " ".join(w for _, w in words)
            if words and 12 <= len(text) <= 32000 and sum(v for v, _ in words) / len(words) >= 60:
                return {"ok": True, "reason": "OCR 英文识别，需核对", "text": text}
            return {"ok": True, "reason": "OCR 置信度低或文字不足"}
    except (OSError, ValueError, subprocess.SubprocessError):
        return {"ok": True, "reason": "OCR 失败，请检查英文语言包与页面"}


class Drawing:
    """Only fixed library functions and plain UTF-8 text cross this boundary."""

    def __init__(self):
        cairo = C.CDLL("libcairo.so.2")
        pango = C.CDLL("libpango-1.0.so.0")
        pc = C.CDLL("libpangocairo-1.0.so.0")
        glib = C.CDLL("libgobject-2.0.so.0")
        ptr, string, number, integer = C.c_void_p, C.c_char_p, C.c_double, C.c_int
        self.png = bind(cairo, "cairo_image_surface_create_from_png", ptr, string)
        self.image_width = bind(cairo, "cairo_image_surface_get_width", integer, ptr)
        self.image_height = bind(cairo, "cairo_image_surface_get_height", integer, ptr)
        self.image = bind(cairo, "cairo_set_source_surface", None, ptr, ptr, number, number)
        self.save = bind(cairo, "cairo_save", None, ptr)
        self.restore = bind(cairo, "cairo_restore", None, ptr)
        self.translate = bind(cairo, "cairo_translate", None, ptr, number, number)
        self.scale = bind(cairo, "cairo_scale", None, ptr, number, number)
        self.paint = bind(cairo, "cairo_paint", None, ptr)
        self.pdf = bind(cairo, "cairo_pdf_surface_create", ptr, string, number, number)
        self.metadata = bind(cairo, "cairo_pdf_surface_set_metadata", None, ptr, integer, string)
        self.context = bind(cairo, "cairo_create", ptr, ptr)
        self.move = bind(cairo, "cairo_move_to", None, ptr, number, number)
        self.color = bind(cairo, "cairo_set_source_rgb", None, ptr, number, number, number)
        self.rect = bind(cairo, "cairo_rectangle", None, ptr, number, number, number, number)
        self.fill = bind(cairo, "cairo_fill", None, ptr)
        self.page = bind(cairo, "cairo_show_page", None, ptr)
        self.finish = bind(cairo, "cairo_surface_finish", None, ptr)
        self.pdf_status = bind(cairo, "cairo_surface_status", integer, ptr)
        self.status = bind(cairo, "cairo_status", integer, ptr)
        self.destroy = bind(cairo, "cairo_destroy", None, ptr)
        self.release = bind(cairo, "cairo_surface_destroy", None, ptr)
        self.layout = bind(pc, "pango_cairo_create_layout", ptr, ptr)
        self.draw = bind(pc, "pango_cairo_show_layout_line", None, ptr, ptr)
        self.font = bind(pango, "pango_font_description_from_string", ptr, string)
        self.font_size = bind(pango, "pango_font_description_set_absolute_size", None, ptr, number)
        self.free_font = bind(pango, "pango_font_description_free", None, ptr)
        self.set_font = bind(pango, "pango_layout_set_font_description", None, ptr, ptr)
        self.text = bind(pango, "pango_layout_set_text", None, ptr, string, integer)
        self.width = bind(pango, "pango_layout_set_width", None, ptr, integer)
        self.wrap = bind(pango, "pango_layout_set_wrap", None, ptr, integer)
        self.ellipsis = bind(pango, "pango_layout_set_ellipsize", None, ptr, integer)
        self.unknown = bind(pango, "pango_layout_get_unknown_glyphs_count", integer, ptr)
        self.lines = bind(pango, "pango_layout_get_line_count", integer, ptr)
        self.line = bind(pango, "pango_layout_get_line_readonly", ptr, ptr, integer)
        self.unref = bind(glib, "g_object_unref", None, ptr)


WIDTH, HEIGHT = 595.28, 841.89  # A4 in points
# The left gutter carries source labels. Keep 98 pt clear on the right for
# Zotero text annotations, including notes added after importing this PDF.
LEFT, RIGHT, TOP, BOTTOM = 68, 497, 86, 771
RULE_END = 555
SANS, SERIF = "Noto Sans CJK SC", "Noto Serif CJK SC"
TEAL = (0.01, 0.45, 0.40)
INK = (0.08, 0.15, 0.20)
MUTED = (0.33, 0.41, 0.46)
HAIRLINE = (0.81, 0.86, 0.86)
SCALE = 1024  # PANGO_SCALE


def paginated(line_count, first_capacity, next_capacity):
    """Yield line counts per page. New pages fit at least four lines."""
    capacity = max(0, first_capacity)
    while line_count > capacity:
        take = min(capacity, line_count - 2)
        if take < 2:  # Start the paragraph on the next page instead.
            take = 0
        yield take
        line_count -= take
        capacity = next_capacity
    yield line_count


class Publication:
    def __init__(self, title):
        self.api = Drawing()
        self.title = title
        self.pages = 0

    def set_text(self, layout, text, family, size, width):
        a = self.api
        desc = a.font(family.encode())
        a.font_size(desc, size * SCALE)
        a.set_font(layout, desc)
        a.free_font(desc)
        a.width(layout, int(width * SCALE))
        a.text(layout, text.encode("utf-8"), -1)

    def draw_line(self, layout, index, x, y, color):
        a = self.api
        a.move(self.ctx, x, y)
        a.color(self.ctx, *color)
        a.draw(self.ctx, a.line(layout, index))

    def label(self, text, x, y, size, width, color, bold=False):
        self.set_text(self.caption, text, SANS + (" Bold" if bold else ""), size, width)
        self.draw_line(self.caption, 0, x, y, color)

    def rectangle(self, x, y, w, h, color):
        self.api.color(self.ctx, *color)
        self.api.rect(self.ctx, x, y, w, h)
        self.api.fill(self.ctx)

    def start_page(self):
        if self.pages:
            self.api.page(self.ctx)
        self.pages += 1
        self.y = TOP
        self.source = None
        self.rectangle(40, 34, 3.5, 12, TEAL)
        self.label("Scholar", 49, 44, 10.5, 55, TEAL, True)
        self.label("中文译本", 99, 44, 9, 49, TEAL)
        if self.pages > 1:
            self.label(self.title, 168, 44, 8.5, RULE_END-168, MUTED)
        self.rectangle(40, 55, RULE_END-40, .6, HAIRLINE)
        self.rectangle(40, 788, RULE_END-40, .6, HAIRLINE)
        self.label("机器翻译　·　原文页码标于左侧，公式与图表请查阅原文", 40, 807, 8, 425, MUTED)
        self.label(str(self.pages).zfill(2), 515, 807, 10, 44, TEAL, True)

    def paragraph(self, text, source=None):
        heading = source is None
        font, size, leading = (SANS+" Bold", 18, 26) if heading else (SERIF, 11.7, 20)
        self.set_text(self.body, text, font, size, RIGHT-LEFT)
        counts = paginated(self.api.lines(self.body), (BOTTOM-self.y) // leading + 1,
                           (BOTTOM-TOP) // leading + 1)
        i = 0
        for page, count in enumerate(counts):
            if page:
                self.start_page()
            if count and source is not None and source < len(self.page_map) and self.page_map[source] is None:
                self.page_map[source] = self.pages-1
            if count and source != self.source:
                self.label("原文 " + str(source+1), 18, self.y-1, 8, 47, TEAL, True)
                self.source = source
            for _ in range(count):
                self.draw_line(self.body, i, LEFT, self.y, INK)
                self.y += leading
                i += 1
        self.y += 10 if heading else 7

    def preview(self, source, page, missing):
        a = self.api
        with TemporaryDirectory() as temp:
            surface = a.png(os.fsencode(raster(source, page, temp, 1250)))
        try:
            if a.pdf_status(surface):
                raise InvalidInput("原稿页面渲染失败。")
            scale = min((RIGHT-LEFT)/a.image_width(surface), 555/a.image_height(surface))
            height = scale*a.image_height(surface)
            if self.y + height + 40 > BOTTOM:
                self.start_page()
            label = "未识别正文，请查阅原图" if missing else "图表对照"
            self.label(f"原文第 {page} 页 · {label}", LEFT, self.y, 10, RIGHT-LEFT, TEAL, True)
            a.save(self.ctx)
            a.translate(self.ctx, LEFT, self.y+10)
            a.scale(self.ctx, scale, scale)
            a.image(self.ctx, surface, 0, 0)
            a.paint(self.ctx)
            a.restore(self.ctx)
            self.y += height + 37
        finally:
            a.release(surface)

    def render(self, paragraphs, path, options):
        pages = options.get("pages") or []
        self.page_map = [None] * len(pages)
        self.failed = []
        a = self.api
        surface = a.pdf(os.fsencode(path), WIDTH, HEIGHT)
        a.metadata(surface, 0, self.title.encode())
        a.metadata(surface, 4, b"Scholar for Zotero")
        self.ctx = a.context(surface)
        self.caption = a.layout(self.ctx)
        self.body = a.layout(self.ctx)
        try:
            a.wrap(self.body, 2)  # PANGO_WRAP_WORD_CHAR for long URLs and equations
            a.ellipsis(self.caption, 3)  # PANGO_ELLIPSIZE_END, running labels only
            self.set_text(self.body, "中文译文", SERIF, 12, RIGHT-LEFT)
            if a.unknown(self.body):
                raise InvalidInput("缺少中文字体，请安装 Noto CJK 字体后重试。")
            self.start_page()
            self.paragraph(self.title)
            if pages:
                by_page = [[] for _ in pages]
                for entry in paragraphs:
                    by_page[entry["pageIndex"]].append(entry)
                for i, page in enumerate(pages):
                    if page.get("visual") or page.get("missing"):
                        try:
                            self.preview(options["source"], i+1, page.get("missing"))
                            self.page_map[i] = self.pages-1
                        except (OSError, InvalidInput, subprocess.SubprocessError):
                            self.failed.append(i+1)
                            self.paragraph("原文缩略图不可用，请查看原件。", i)
                    for entry in by_page[i]:
                        self.paragraph(entry["translation"].strip(), i)
            else:
                for entry in paragraphs:
                    self.paragraph(entry["translation"].strip(), entry["pageIndex"])
            a.page(self.ctx)
            a.finish(surface)
            if a.status(self.ctx) or a.pdf_status(surface):
                raise InvalidInput("中文 PDF 生成失败，请检查磁盘空间。")
            return self.pages
        finally:
            a.unref(self.body)
            a.unref(self.caption)
            a.destroy(self.ctx)
            a.release(surface)


def valid(value):
    return isinstance(value, str) and value.strip() and "\x00" not in value


def publish(workspace, options=None):
    source = workspace / "pages.json"
    if source.stat().st_size > 64 * 1024 * 1024:
        raise InvalidInput("译文文件过大，请分开生成。")
    document = json.loads(source.read_text(encoding="utf-8"))
    if not isinstance(document, dict) or not valid(document.get("title")):
        raise InvalidInput("缺少论文标题。")
    paragraphs = document.get("paragraphs")
    if not isinstance(paragraphs, list) or not paragraphs:
        raise InvalidInput("缺少待排版的译文段落。")
    for index, p in enumerate(paragraphs, 1):
        if (not isinstance(p, dict) or not valid(p.get("translation"))
                or type(p.get("pageIndex")) is not int or not 0 <= p["pageIndex"] < 100000):
            raise InvalidInput(f"第 {index} 段缺少译文或原文页码。")
    title = " ".join(document["title"].split())
    with NamedTemporaryFile(dir=workspace, suffix=".pdf", delete=False) as out:
        tmp = Path(out.name)
    try:
        pub = Publication(title)
        pages = pub.render(paragraphs, tmp, options or {})
        tmp.replace(workspace / "chinese.pdf")
        if pub.page_map:
            return {"ok": True, "pages": pages, "pageMap": pub.page_map, "failedPreviews": pub.failed}
        return {"ok": True, "pages": pages}
    finally:
        tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        options = json.loads(sys.argv[3]) if len(sys.argv) > 3 else {}
        result = extract(options) if sys.argv[2:3] == ["extract"] else publish(Path(sys.argv[1]), options)
    except subprocess.SubprocessError:
        result = {"error": "无法读取 PDF，请检查 Poppler 和原文文件。"}
    except InvalidInput as exc:
        result = {"error": str(exc)}
    except (OSError, AttributeError):
        result = {"error": "请检查文件读写权限及系统 Cairo、Pango 库。"}
    except (ValueError, IndexError, RecursionError):
        result = {"error": "请检查译文数据格式。"}
    print(json.dumps(result))
    sys.exit(0 if result.get("ok") else 1)
