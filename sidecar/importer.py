"""活板 U7 文档导入器：PPTX / DOCX → .hb 文档（近似还原，纯标准库）。

只读 zip 成员 + xml.etree 解析，不解析宏 / 外部链接 / OLE，不引入第三方依赖。
输出：{"doc": 前端文档模型（extras_b64 为 base64 文本，由 Rust convert_import_doc 转字节数组）,
       "report": 导入报告（页数 / 块计数 / 降级清单 / 提示）}。
"""

import base64
import datetime
import math
import os
import posixpath
import re
import unicodedata
import uuid
import xml.etree.ElementTree as ET
import zipfile

# ---------- 上限（V4 §19.1 安全约束） ----------
MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_MEMBER_BYTES = 40 * 1024 * 1024
MAX_TOTAL_BYTES = 200 * 1024 * 1024
MAX_PPTX_SLIDES = 200
MAX_DOCX_PAGES = 200
APP_VERSION = "0.0.3"

IMAGE_EXTS = {"png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"}

NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "c": "http://schemas.openxmlformats.org/drawingml/2006/chart",
    "dgm": "http://schemas.openxmlformats.org/drawingml/2006/diagram",
    "m": "http://schemas.openxmlformats.org/officeDocument/2006/math",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "mc": "http://schemas.openxmlformats.org/markup-compatibility/2006",
    "v": "urn:schemas-microsoft-com:vml",
}
_T = {k: "{%s}" % v for k, v in NS.items()}


def _q(prefix: str, tag: str) -> str:
    return _T[prefix] + tag


def T(prefix: str, tag: str) -> str:
    return _T[prefix] + tag


class ImporterError(Exception):
    """导入失败（文件不可读 / 结构不支持 / 超限），由 main.py 转为 SidecarError。"""


# ---------- 通用：报告 / zip ----------

class _Report:
    def __init__(self, file: str, kind: str):
        self.file = file
        self.kind = kind
        self.degraded = []
        self._deg_idx = {}
        self.warnings = []
        self.truncated = False

    def degrade(self, typ: str, count: int = 1, reason: str = ""):
        if count <= 0:
            return
        if typ in self._deg_idx:
            self.degraded[self._deg_idx[typ]]["count"] += count
        else:
            self._deg_idx[typ] = len(self.degraded)
            self.degraded.append({"type": typ, "count": count, "reason": reason or "已跳过"})

    def warn(self, text: str):
        if text and text not in self.warnings:
            self.warnings.append(text)


class _Zip:
    """带体积上限的只读 zip 访问（防 zip 炸弹）。"""

    def __init__(self, path: str):
        self.path = path
        self._total = 0
        self.zf = None
        self._names = set()

    def __enter__(self):
        if not os.path.exists(self.path):
            raise ImporterError(f"文件不存在: {self.path}")
        size = os.path.getsize(self.path)
        if size > MAX_FILE_BYTES:
            raise ImporterError(
                f"文件大小 {size / 1024 / 1024:.1f} MB 超过 50 MB 上限，请拆分后再导入"
            )
        try:
            self.zf = zipfile.ZipFile(self.path)
        except (zipfile.BadZipFile, zipfile.LargeZipFile, OSError) as exc:
            raise ImporterError(f"不是有效的 Office 文档（zip 解析失败：{exc}）")
        self._names = set(self.zf.namelist())
        return self

    def __exit__(self, *exc):
        if self.zf is not None:
            try:
                self.zf.close()
            except Exception:
                pass

    def has(self, name: str) -> bool:
        return name in self._names

    def read(self, name: str):
        if name not in self._names:
            return None
        try:
            info = self.zf.getinfo(name)
        except KeyError:
            return None
        if info.file_size > MAX_MEMBER_BYTES:
            raise ImporterError(
                f"压缩包成员 {name} 解压后 {info.file_size / 1024 / 1024:.1f} MB，超过单成员 40 MB 上限"
            )
        if self._total + info.file_size > MAX_TOTAL_BYTES:
            raise ImporterError("压缩包解压总大小超过 200 MB 上限，已拒绝（防 zip 炸弹）")
        data = self.zf.read(name)
        self._total += len(data)
        return data

    def xml(self, name: str):
        data = self.read(name)
        if data is None:
            return None
        try:
            return ET.fromstring(data)
        except ET.ParseError as exc:
            raise ImporterError(f"XML 解析失败（{name}）：{exc}")

    def text(self, name: str):
        data = self.read(name)
        if data is None:
            return None
        return data.decode("utf-8", errors="replace")


def _rels(z: _Zip, part: str) -> dict:
    """读取某个部件的 .rels：rId → {type, target, part}（目标已解析为包内路径）。"""
    d = posixpath.dirname(part)
    rels_name = posixpath.join(d, "_rels", posixpath.basename(part) + ".rels") if d else "_rels/" + part + ".rels"
    root = z.xml(rels_name)
    out = {}
    if root is None:
        return out
    for rel in root:
        if not rel.tag.endswith("Relationship"):
            continue
        rid = rel.get("Id")
        target = rel.get("Target") or ""
        if not rid:
            continue
        if (rel.get("TargetMode") or "").lower() == "external":
            out[rid] = {"type": rel.get("Type") or "", "target": target, "part": None}
            continue
        if target.startswith("/"):
            part_path = target.lstrip("/")
        else:
            part_path = posixpath.normpath(posixpath.join(d, target)) if d else target
        out[rid] = {"type": rel.get("Type") or "", "target": target, "part": part_path}
    return out


def _iso_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def _base_manifest(title: str, kind: str) -> dict:
    now = _iso_now()
    return {
        "format": "hb",
        "format_version": 1,
        "doc_id": str(uuid.uuid4()),
        "title": title,
        "canvas": "slide-16x9",
        "cache_format": "json",
        "created_at": now,
        "updated_at": now,
        "app_version": APP_VERSION,
        "capabilities": ["import-" + kind],
    }


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _clamp_rect(x: float, y: float, w: float, h: float) -> dict:
    x = min(max(x, 0.0), 0.995)
    y = min(max(y, 0.0), 0.995)
    w = min(max(w, 0.01), 1.0 - x)
    h = min(max(h, 0.01), 1.0 - y)
    return {"x": round(x, 4), "y": round(y, 4), "w": round(w, 4), "h": round(h, 4)}


def _is_num(v) -> bool:
    s = str(v).strip().replace(",", "")
    if not s:
        return False
    if s.endswith("%"):
        s = s[:-1].strip()
    try:
        float(s)
        return True
    except ValueError:
        return False


def _build_static_table(rows: list[list[str]]):
    """二维字符串表 → 静态表格 content（首行为表头）。空表返回 None。"""
    rows = [[("" if c is None else str(c)) for c in r] for r in (rows or [])]
    rows = [r for r in rows if len(r) > 0]
    if not rows:
        return None
    width = max(len(r) for r in rows)
    if width == 0:
        return None
    norm = [(r + [""] * width)[:width] for r in rows]
    header = norm[0]
    data = norm[1:]
    cols = []
    for j in range(width):
        title = header[j].strip() or f"列{j + 1}"
        vals = [r[j] for r in data if r[j].strip() != ""]
        num = bool(vals) and all(_is_num(v) for v in vals)
        cols.append({"key": f"c{j}", "title": title, "type": "number" if num else "text"})
    out_rows = [{cols[j]["key"]: r[j] for j in range(width)} for r in data]
    return {
        "mode": "static",
        "title": "",
        "columns": cols,
        "rows": out_rows,
        "show_header": True,
    }


def _image_aspect(data: bytes, ext: str):
    """尽力读取图片宽高比（宽/高），读不到返回 None。"""
    try:
        if ext == "png" and len(data) >= 24 and data[:8] == b"\x89PNG\r\n\x1a\n":
            w = int.from_bytes(data[16:20], "big")
            h = int.from_bytes(data[20:24], "big")
            return (w / h) if w > 0 and h > 0 else None
        if ext == "gif" and len(data) >= 10:
            w = int.from_bytes(data[6:8], "little")
            h = int.from_bytes(data[8:10], "little")
            return (w / h) if w > 0 and h > 0 else None
        if ext in ("jpg", "jpeg"):
            i = 2
            n = len(data)
            while i + 9 < n:
                if data[i] != 0xFF:
                    i += 1
                    continue
                marker = data[i + 1]
                if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
                    i += 2
                    continue
                seg_len = int.from_bytes(data[i + 2:i + 4], "big")
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    h = int.from_bytes(data[i + 5:i + 7], "big")
                    w = int.from_bytes(data[i + 7:i + 9], "big")
                    return (w / h) if w > 0 and h > 0 else None
                if seg_len < 2:
                    break
                i += 2 + seg_len
    except Exception:
        return None
    return None


def _clean_text(s: str) -> str:
    s = (s or "").replace("\u00a0", " ")
    lines = [ln.rstrip() for ln in s.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines).strip()


def _truncate_name(text: str, limit: int = 24) -> str:
    first = (text or "").strip().split("\n")[0].strip()
    if not first:
        return ""
    return first if len(first) <= limit else first[:limit]


# =====================================================================
# PPTX
# =====================================================================

SLIDE_W_EMU = 12192000.0
SLIDE_H_EMU = 6858000.0


class _PptxGeom:
    """源画布（EMU）→ 16:9 .hb 归一化坐标（等比缩放居中留白）。"""

    def __init__(self, cx: float, cy: float):
        self.cx = cx or SLIDE_W_EMU
        self.cy = cy or SLIDE_H_EMU
        self.scale = min(SLIDE_W_EMU / self.cx, SLIDE_H_EMU / self.cy)
        self.ox = (SLIDE_W_EMU - self.cx * self.scale) / 2.0
        self.oy = (SLIDE_H_EMU - self.cy * self.scale) / 2.0

    def needs_fit(self) -> bool:
        return abs((self.cx / self.cy) - (16.0 / 9.0)) / (16.0 / 9.0) > 0.01

    def rect_from_xfrm(self, xfrm):
        if xfrm is None:
            return None
        off = xfrm.find(_q("a", "off"))
        ext = xfrm.find(_q("a", "ext"))
        if off is None or ext is None:
            return None
        try:
            x = int(off.get("x") or 0)
            y = int(off.get("y") or 0)
            w = int(ext.get("cx") or 0)
            h = int(ext.get("cy") or 0)
        except ValueError:
            return None
        if w <= 0 or h <= 0:
            return None
        nx = (self.ox + x * self.scale) / SLIDE_W_EMU
        ny = (self.oy + y * self.scale) / SLIDE_H_EMU
        nw = w * self.scale / SLIDE_W_EMU
        nh = h * self.scale / SLIDE_H_EMU
        return _clamp_rect(nx, ny, nw, nh)


def _pptx_txbody_text(tx_body) -> str:
    if tx_body is None:
        return ""
    paras = []
    for p in tx_body.findall(_q("a", "p")):
        buf = []

        def walk(el):
            for ch in list(el):
                tg = ch.tag
                if tg == _q("a", "t"):
                    buf.append(ch.text or "")
                elif tg == _q("a", "br"):
                    buf.append("\n")
                elif tg == _q("a", "tab"):
                    buf.append(" ")
                elif tg == _q("a", "pPr") or tg == _q("a", "rPr"):
                    continue
                else:
                    walk(ch)

        walk(p)
        line = "".join(buf).replace("\u00a0", " ").strip()
        if line:
            paras.append(line)
    return "\n".join(paras)


def _pptx_color(val: str):
    if not val:
        return None
    s = str(val).strip().lstrip("#")
    if re.fullmatch(r"[0-9a-fA-F]{6}", s):
        return "#" + s.upper()
    if re.fullmatch(r"[0-9a-fA-F]{8}", s):
        return "#" + s[2:].upper()
    return None


def _pptx_theme_palette(z: _Zip):
    """读 ppt/theme/theme1.xml 主色映射到 layout.theme.palette 近似值。"""
    root = None
    for name in ("ppt/theme/theme1.xml", "ppt/theme/theme.xml"):
        if z.has(name):
            root = z.xml(name)
            break
    if root is None:
        return None
    scheme = root.find(".//" + _q("a", "clrScheme"))
    if scheme is None:
        return None

    def color(tag):
        el = scheme.find(_q("a", tag))
        if el is None:
            return None
        for ch in list(el):
            if ch.tag == _q("a", "srgbClr"):
                return _pptx_color(ch.get("val"))
            if ch.tag == _q("a", "sysClr"):
                return _pptx_color(ch.get("lastClr") or ch.get("val"))
        return None

    dk1, lt1, dk2, lt2 = color("dk1"), color("lt1"), color("dk2"), color("lt2")
    accents = [color(f"accent{i}") for i in range(1, 7)]
    palette = {}
    if dk1:
        palette["text"] = dk1
    if dk2:
        palette["muted"] = dk2
    if accents[0]:
        palette["primary"] = accents[0]
    rule = lt2 if (lt2 and lt2 != "#FFFFFF") else None
    if rule:
        palette["rule"] = rule
    acc_ok = [c for c in accents if c]
    if len(acc_ok) == 6:
        palette["series"] = acc_ok
    elif len(acc_ok) >= 3:
        palette["series"] = [acc_ok[i % len(acc_ok)] for i in range(6)]
    if not palette:
        return None
    return palette


def _pptx_table(tbl, rep: _Report):
    rows = []
    merged = 0
    for tr in tbl.findall(_q("a", "tr")):
        row = []
        for tc in tr.findall(_q("a", "tc")):
            span = 1
            try:
                span = int(tc.get("gridSpan") or 1)
            except ValueError:
                span = 1
            vmerge = tc.get("vMerge")
            hmerge = tc.get("hMerge") in ("1", "true")
            if hmerge:
                continue
            text = _pptx_txbody_text(tc.find(_q("a", "txBody")))
            text = " ".join(x.strip() for x in text.split("\n") if x.strip())
            if vmerge in ("1", "true"):
                # 纵向合并的延续格：跳过后用空串占位保持列对齐
                row.append("")
                continue
            if span > 1:
                merged += 1
                row.append(text)
                row.extend([""] * (span - 1))
            else:
                row.append(text)
        rows.append(row)
    if merged:
        rep.degrade("合并单元格", merged, "合并单元格已按普通单元格展开（文字保留在左上格）")
    table = _build_static_table(rows)
    if table is None:
        return None, 0
    return table, len(rows)


def _pptx_notes(z: _Zip, rels: dict) -> str:
    for rel in rels.values():
        if rel.get("part") and rel["type"].endswith("/notesSlide"):
            root = z.xml(rel["part"])
            if root is None:
                continue
            tree = root.find(_q("p", "cSld") + "/" + _q("p", "spTree"))
            if tree is None:
                continue
            texts = []
            for sp in tree.findall(_q("p", "sp")):
                nv = sp.find(_q("p", "nvSpPr"))
                ph = nv.find(_q("p", "nvPr") + "/" + _q("p", "ph")) if nv is not None else None
                if ph is not None and ph.get("type") in ("sldImg", "sldNum"):
                    continue
                t = _pptx_txbody_text(sp.find(_q("p", "txBody")))
                if t:
                    texts.append(t)
            return _clean_text("\n".join(texts))
    return ""


def import_pptx(path: str) -> dict:
    file_name = os.path.basename(path)
    title = os.path.splitext(file_name)[0]
    rep = _Report(file_name, "pptx")
    extras = {}
    counters = {"text": 0, "image": 0, "table": 0, "notes": 0, "asset": 0}
    block_seq = [0]

    def next_block_id() -> str:
        block_seq[0] += 1
        return f"b{block_seq[0]}"

    with _Zip(path) as z:
        pres = z.xml("ppt/presentation.xml")
        if pres is None:
            raise ImporterError("缺少 ppt/presentation.xml，不是有效的 PowerPoint 文件")
        pres_rels = _rels(z, "ppt/presentation.xml")

        sz = pres.find(_q("p", "sldSz"))
        try:
            cx = float(sz.get("cx")) if sz is not None and sz.get("cx") else SLIDE_W_EMU
            cy = float(sz.get("cy")) if sz is not None and sz.get("cy") else SLIDE_H_EMU
        except ValueError:
            cx, cy = SLIDE_W_EMU, SLIDE_H_EMU
        geom = _PptxGeom(cx, cy)
        if geom.needs_fit():
            rep.warn(f"原页面比例约 {cx / cy:.2f}:1，非 16:9；已等比缩放并居中留白")

        sld_lst = pres.find(_q("p", "sldIdLst"))
        sld_ids = list(sld_lst.findall(_q("p", "sldId"))) if sld_lst is not None else []
        if len(sld_ids) > MAX_PPTX_SLIDES:
            rep.truncated = True
            rep.warn(f"幻灯片共 {len(sld_ids)} 页，超过 {MAX_PPTX_SLIDES} 页上限，仅导入前 {MAX_PPTX_SLIDES} 页")
            sld_ids = sld_ids[:MAX_PPTX_SLIDES]

        slides = []
        hidden = 0
        missing_xfrm = 0

        for si, sld_id in enumerate(sld_ids):
            rid = sld_id.get(_q("r", "id"))
            rel = pres_rels.get(rid)
            if not rel or not rel.get("part") or not z.has(rel["part"]):
                rep.degrade("幻灯片", 1, "幻灯片文件缺失，已跳过")
                continue
            sld_part = rel["part"]
            root = z.xml(sld_part)
            if root is None:
                continue
            if (root.get("show") or "1") == "0":
                hidden += 1
            srels = _rels(z, sld_part)

            blocks = []
            title_text = ""

            def default_rect(kind: str):
                nonlocal missing_xfrm
                missing_xfrm += 1
                if kind == "image":
                    return {"x": 0.3, "y": 0.22, "w": 0.4, "h": 0.5}
                if kind == "table":
                    return {"x": 0.1, "y": 0.25, "w": 0.8, "h": 0.4}
                return {"x": 0.08, "y": 0.3, "w": 0.84, "h": 0.12}

            def add_block(block_type: str, rect: dict, content: dict):
                blocks.append({
                    "id": next_block_id(),
                    "type": block_type,
                    "layer": "layout",
                    "rect": rect,
                    "content": content,
                })
                counters[block_type] += 1

            tree = root.find(_q("p", "cSld") + "/" + _q("p", "spTree"))
            if tree is None:
                slides.append({"id": f"s{len(slides) + 1}", "name": f"第 {len(slides) + 1} 页", "notes": "", "blocks": []})
                continue

            for child in list(tree):
                tag = child.tag
                if tag == _q("p", "sp"):
                    tx_body = child.find(_q("p", "txBody"))
                    nv = child.find(_q("p", "nvSpPr"))
                    ph = nv.find(_q("p", "nvPr") + "/" + _q("p", "ph")) if nv is not None else None
                    ph_type = (ph.get("type") if ph is not None else None) or ""
                    if tx_body is None:
                        rep.degrade("形状", 1, "自选形状/线条/箭头未导入")
                        continue
                    text = _pptx_txbody_text(tx_body)
                    if not text:
                        continue
                    if ph_type == "sldNum":
                        continue
                    if ph_type in ("title", "ctrTitle"):
                        style = "h1"
                        if not title_text:
                            title_text = text
                    elif ph_type == "subTitle":
                        style = "h2"
                    else:
                        style = "body"
                    sp_pr = child.find(_q("p", "spPr"))
                    xfrm = sp_pr.find(_q("a", "xfrm")) if sp_pr is not None else None
                    rect = geom.rect_from_xfrm(xfrm)
                    if rect is None:
                        rect = default_rect("text")
                    add_block("text", rect, {"text": text, "style": style})

                elif tag == _q("p", "pic"):
                    blip_fill = child.find(_q("p", "blipFill"))
                    blip = blip_fill.find(_q("a", "blip")) if blip_fill is not None else None
                    embed = blip.get(_q("r", "embed")) if blip is not None else None
                    srel = srels.get(embed) if embed else None
                    if not srel or not srel.get("part"):
                        rep.degrade("图片", 1, "图片引用缺失，已跳过")
                        continue
                    part = srel["part"]
                    data = z.read(part)
                    if data is None:
                        rep.degrade("图片", 1, "图片引用缺失，已跳过")
                        continue
                    ext = posixpath.splitext(part)[1].lstrip(".").lower()
                    if ext not in IMAGE_EXTS or not data:
                        rep.degrade("图片", 1, f"不支持的图片格式（{ext or '未知'}），已跳过")
                        continue
                    counters["asset"] += 1
                    asset = f"assets/import_{counters['asset']}.{ext}"
                    extras[asset] = _b64(data)
                    sp_pr = child.find(_q("p", "spPr"))
                    xfrm = sp_pr.find(_q("a", "xfrm")) if sp_pr is not None else None
                    rect = geom.rect_from_xfrm(xfrm)
                    if rect is None:
                        rect = default_rect("image")
                    nv_pic = child.find(_q("p", "nvPicPr"))
                    c_nv = nv_pic.find(_q("p", "cNvPr")) if nv_pic is not None else None
                    alt = ""
                    if c_nv is not None:
                        alt = c_nv.get("descr") or c_nv.get("name") or ""
                    # 裁剪 / 旋转 / 翻转忽略并报告
                    rotated = bool(xfrm is not None and xfrm.get("rot") not in (None, "", "0"))
                    cropped = False
                    if blip_fill is not None:
                        src_rect = blip_fill.find(_q("a", "srcRect"))
                        if src_rect is not None and any(k in src_rect.attrib for k in ("l", "t", "r", "b")):
                            cropped = True
                    if rotated or cropped:
                        rep.degrade("图片变换", 1, "裁剪/旋转/滤镜已忽略，按原图显示")
                    add_block("image", rect, {"asset": asset, "alt": alt or "导入图片"})

                elif tag == _q("p", "graphicFrame"):
                    xfrm = child.find(_q("p", "xfrm"))
                    graphic = child.find(_q("a", "graphic"))
                    data_el = graphic.find(_q("a", "graphicData")) if graphic is not None else None
                    if data_el is None:
                        rep.degrade("图形", 1, "嵌入图形未导入")
                        continue
                    tbl = data_el.find(_q("a", "tbl"))
                    if tbl is not None:
                        rect = geom.rect_from_xfrm(xfrm)
                        if rect is None:
                            rect = default_rect("table")
                        table, nrows = _pptx_table(tbl, rep)
                        if table is None:
                            rep.degrade("形状", 1, "空表格已跳过")
                            continue
                        add_block("table", rect, table)
                        continue
                    uri = data_el.get("uri") or ""
                    if data_el.find(_q("c", "chart")) is not None or "/chart" in uri:
                        rep.degrade("图表", 1, "图表未转换为可编辑块（不支持内嵌工作簿）")
                    elif data_el.find(_q("dgm", "relIds")) is not None or "/diagram" in uri:
                        rep.degrade("SmartArt", 1, "SmartArt 图形未导入")
                    elif "ole" in (data_el.tag or "").lower() or child.find(".//" + _q("p", "oleObj")) is not None:
                        rep.degrade("媒体", 1, "音视频与嵌入对象已跳过")
                    else:
                        rep.degrade("图形", 1, "嵌入图形未导入")

                elif tag == _q("p", "grpSp"):
                    rep.degrade("组合", 1, "组合图形整组未导入（避免坐标混乱）")
                elif tag == _q("p", "cxnSp"):
                    rep.degrade("形状", 1, "自选形状/线条/箭头未导入")
                elif tag == _q("p", "contentPart"):
                    rep.degrade("媒体", 1, "音视频与嵌入对象已跳过")

            notes = _pptx_notes(z, srels)
            if notes:
                counters["notes"] += 1
            name = _truncate_name(title_text) or f"第 {len(slides) + 1} 页"
            slides.append({
                "id": f"s{len(slides) + 1}",
                "name": name,
                "notes": notes,
                "blocks": blocks,
            })

        if not slides:
            slides.append({"id": "s1", "name": "第 1 页", "notes": "", "blocks": []})
        if hidden:
            rep.warn(f"已导入 {hidden} 页隐藏页（隐藏属性未保留）")
        if missing_xfrm:
            rep.warn(f"{missing_xfrm} 个元素缺少位置信息，已按默认位置居中占位")

        palette = _pptx_theme_palette(z)
        layout = {"theme": {"id": "brief-blue"}}
        if palette:
            layout["theme"]["palette"] = palette

        doc = {
            "manifest": _base_manifest(title, "pptx"),
            "content": {"slides": slides},
            "annotations": {"rules": []},
            "sources": {"sources": []},
            "layout": layout,
            "extras_b64": extras,
        }
        report = {
            "ok": True,
            "file": file_name,
            "kind": "pptx",
            "pages": len(slides),
            "counts": {
                "text": counters["text"],
                "image": counters["image"],
                "table": counters["table"],
                "notes": counters["notes"],
            },
            "degraded": rep.degraded,
            "warnings": rep.warnings,
            "truncated": rep.truncated,
        }
        return {"doc": doc, "report": report}


# =====================================================================
# DOCX
# =====================================================================

_DOCX_DEGRADE = {
    "comment": ("批注", "批注未导入（仅保留正文）"),
    "revision": ("修订", "修订标记已忽略：保留插入文本、丢弃删除文本"),
    "note": ("脚注/尾注", "脚注与尾注引用未导入"),
    "formula": ("公式", "公式未转换（仅保留正文文本）"),
    "textbox": ("文本框", "文本框/浮层未导入"),
    "shape": ("图形", "形状与线条未导入"),
    "chart": ("图表", "图表未转换为可编辑块"),
    "ole": ("OLE 对象", "嵌入对象未导入"),
}


def _docx_styles(z: _Zip) -> dict:
    root = z.xml("word/styles.xml")
    out = {}
    if root is None:
        return out
    for st in root.findall(_q("w", "style")):
        if st.get(_q("w", "type")) not in (None, "", "paragraph"):
            continue
        sid = st.get(_q("w", "styleId")) or ""
        if not sid:
            continue
        name_el = st.find(_q("w", "name"))
        name = (name_el.get(_q("w", "val")) if name_el is not None else "") or ""
        based_el = st.find(_q("w", "basedOn"))
        based = (based_el.get(_q("w", "val")) if based_el is not None else "") or ""
        lvl = None
        ppr = st.find(_q("w", "pPr"))
        if ppr is not None:
            ol = ppr.find(_q("w", "outlineLvl"))
            if ol is not None and ol.get(_q("w", "val")) is not None:
                try:
                    lvl = int(ol.get(_q("w", "val")))
                except ValueError:
                    lvl = None
        out[sid] = {"name": name, "based": based, "lvl": lvl}
    return out


def _docx_heading_level(p, styles: dict) -> int:
    """返回标题级别（1 起）或 0（正文）。"""
    ppr = p.find(_q("w", "pPr"))
    if ppr is None:
        return 0
    ol = ppr.find(_q("w", "outlineLvl"))
    if ol is not None and ol.get(_q("w", "val")) is not None:
        try:
            v = int(ol.get(_q("w", "val")))
            if 0 <= v <= 5:
                return v + 1
        except ValueError:
            pass
    ps = ppr.find(_q("w", "pStyle"))
    sid = (ps.get(_q("w", "val")) if ps is not None else "") or ""
    if not sid:
        return 0
    chain = []
    seen = set()
    cur = sid
    while cur and cur not in seen and cur in styles:
        seen.add(cur)
        chain.append(styles[cur])
        cur = styles[cur]["based"]
    for st in chain:
        if st["lvl"] is not None and 0 <= st["lvl"] <= 5:
            return st["lvl"] + 1
    names = ([styles[sid]["name"]] if sid in styles else []) + [x["name"] for x in chain]
    for name in names:
        m = re.search(r"heading\s*(\d)", name or "", re.I) or re.search(r"标题\s*(\d)", name or "")
        if m:
            try:
                return int(m.group(1))
            except ValueError:
                pass
    m = re.match(r"Heading(\d)$", sid, re.I) or re.match(r"^标题(\d)$", sid)
    if m:
        return int(m.group(1))
    return 0


class _DocxAudit:
    def __init__(self):
        self.counts = {
            "comment": 0, "revision": 0, "note": 0, "formula": 0,
            "textbox": 0, "shape": 0, "chart": 0, "ole": 0,
            "merged": 0, "nested_table": 0, "cell_image": 0,
        }

    def flush(self, rep: _Report):
        for key, (typ, reason) in _DOCX_DEGRADE.items():
            rep.degrade(typ, self.counts[key], reason)
        rep.degrade("合并单元格", self.counts["merged"], "合并单元格已按普通单元格展开（文字保留在左上格）")
        rep.degrade("嵌套表格", self.counts["nested_table"], "嵌套表格已忽略")
        rep.degrade("表格内图片", self.counts["cell_image"], "表格单元格内图片未导入")


def _docx_new_state():
    return {
        "comment": 0, "revision": 0, "note": 0, "formula": 0,
        "textbox": 0, "shape": 0, "chart": 0, "ole": 0,
        "images": [], "page_break": False,
    }


def _docx_add_images(drawing, state):
    blips = list(drawing.iter(_q("a", "blip")))
    charts = list(drawing.iter(_q("c", "chart")))
    if charts:
        state["chart"] += len(charts)
    doc_pr = drawing.find(".//" + _q("wp", "docPr"))
    alt = ""
    if doc_pr is not None:
        alt = doc_pr.get("descr") or doc_pr.get("name") or ""
    for b in blips:
        rid = b.get(_q("r", "embed")) or b.get(_q("r", "link"))
        if rid:
            state["images"].append({"rid": rid, "alt": alt})
    has_txbx = drawing.find(".//" + _q("w", "txbxContent")) is not None
    if has_txbx:
        state["textbox"] += 1
    elif not blips and not charts:
        state["shape"] += 1


def _docx_walk(el, parts: list, state: dict):
    """遍历段落内的行内元素，收集文本（按文档顺序），并计数需降级的元素。"""
    for ch in list(el):
        tg = ch.tag
        if tg == _q("w", "pPr") or tg == _q("w", "rPr"):
            continue
        if tg == _q("w", "del") or tg == _q("w", "moveFrom"):
            state["revision"] += 1
            continue
        if tg == _q("w", "ins") or tg == _q("w", "moveTo"):
            state["revision"] += 1
            _docx_walk(ch, parts, state)
            continue
        if tg == _q("w", "commentRangeStart"):
            state["comment"] += 1
            continue
        if tg == _q("w", "commentRangeEnd") or tg == _q("w", "commentReference"):
            continue
        if tg in (_q("w", "footnoteReference"), _q("w", "endnoteReference")):
            state["note"] += 1
            continue
        if tg == _q("w", "t"):
            parts.append(ch.text or "")
            continue
        if tg in (_q("w", "instrText"), _q("w", "delText")):
            continue
        if tg == _q("w", "tab"):
            parts.append("\t")
            continue
        if tg == _q("w", "br"):
            if (ch.get(_q("w", "type")) or "") == "page":
                state["page_break"] = True
            else:
                parts.append("\n")
            continue
        if tg == _q("w", "cr"):
            parts.append("\n")
            continue
        if tg in (_q("m", "oMath"), _q("m", "oMathPara")):
            state["formula"] += 1
            continue
        if tg == _q("w", "drawing"):
            _docx_add_images(ch, state)
            continue
        if tg == _q("w", "pict"):
            state["shape"] += 1
            continue
        if tg == _q("w", "object"):
            state["ole"] += 1
            continue
        if tg == _q("w", "txbxContent"):
            state["textbox"] += 1
            continue
        if tg == _q("mc", "AlternateContent"):
            branch = ch.find(_q("mc", "Choice"))
            if branch is None:
                branch = ch.find(_q("mc", "Fallback"))
            if branch is not None:
                _docx_walk(branch, parts, state)
            continue
        _docx_walk(ch, parts, state)


def _docx_part_text(el) -> str:
    """页眉/页脚纯文本（取 w:t，忽略域代码）。"""
    if el is None:
        return ""
    texts = []
    for p in el.iter(_q("w", "p")):
        buf = []
        for ch in p.iter():
            if ch.tag == _q("w", "t"):
                buf.append(ch.text or "")
            elif ch.tag == _q("w", "tab"):
                buf.append(" ")
        s = "".join(buf).strip()
        if s:
            texts.append(s)
    return " ".join(texts).strip()


def _docx_table(tbl, state: dict, audit: _DocxAudit):
    """w:tbl → 静态表 content 与行数。state 用于累计计数。"""
    rows = []
    for tr in tbl.findall(_q("w", "tr")):
        row = []
        for tc in tr.findall(_q("w", "tc")):
            tc_pr = tc.find(_q("w", "tcPr"))
            span = 1
            vmerge = None
            if tc_pr is not None:
                gs = tc_pr.find(_q("w", "gridSpan"))
                if gs is not None and gs.get(_q("w", "val")):
                    try:
                        span = max(1, int(gs.get(_q("w", "val"))))
                    except ValueError:
                        span = 1
                vm = tc_pr.find(_q("w", "vMerge"))
                if vm is not None:
                    vmerge = vm.get(_q("w", "val")) or "continue"
            if vmerge == "continue":
                row.append("")
                continue
            cell_parts = []
            for p in tc.findall(_q("w", "p")):
                cell_state = _docx_new_state()
                parts = []
                _docx_walk(p, parts, cell_state)
                txt = _clean_text("".join(parts))
                if txt:
                    cell_parts.append(txt.replace("\n", " "))
                state["comment"] += cell_state["comment"]
                state["revision"] += cell_state["revision"]
                state["note"] += cell_state["note"]
                state["formula"] += cell_state["formula"]
                state["textbox"] += cell_state["textbox"]
                state["shape"] += cell_state["shape"]
                state["chart"] += cell_state["chart"]
                state["ole"] += cell_state["ole"]
                if cell_state["images"]:
                    audit.counts["cell_image"] += len(cell_state["images"])
            if tc.find(_q("w", "tbl")) is not None:
                audit.counts["nested_table"] += 1
            text = " ".join(cell_parts).strip()
            if span > 1:
                audit.counts["merged"] += 1
                row.append(text)
                row.extend([""] * (span - 1))
            else:
                if vmerge == "restart":
                    audit.counts["merged"] += 1
                row.append(text)
        rows.append(row)
    table = _build_static_table(rows)
    return table, len(rows)


def _docx_read_part_rels(z: _Zip, part: str) -> dict:
    try:
        return _rels(z, part)
    except ImporterError:
        return {}


def _char_units(ch: str) -> float:
    if unicodedata.east_asian_width(ch) in ("W", "F"):
        return 1.0
    if ch == "\t":
        return 2.0
    return 0.55


def _units(s: str) -> float:
    return sum(_char_units(c) for c in s)


def _wrap_lines(para: str, cpl: float) -> int:
    if not para:
        return 1
    total = 0
    used = 0.0
    for ch in para:
        w = _char_units(ch)
        if used + w > cpl + 1e-9 and used > 0:
            total += 1
            used = 0.0
        used += w
    return total + (1 if used > 0 else 0)


def _take_units(s: str, max_units: float):
    used = 0.0
    i = 0
    for ch in s:
        w = _char_units(ch)
        if used + w > max_units + 1e-9:
            break
        used += w
        i += 1
    return s[:i], s[i:]


def _split_by_lines(text: str, max_lines: int, cpl: float):
    """把文本按「每行 cpl 列、至多 max_lines 行」切成 (本页块文本, 剩余文本)。"""
    if max_lines <= 0:
        return "", text
    paras = text.split("\n")
    out = []
    used_lines = 0
    for pi, para in enumerate(paras):
        need = _wrap_lines(para, cpl)
        if used_lines + need <= max_lines:
            out.append(para)
            used_lines += need
            continue
        fit = max_lines - used_lines
        if fit <= 0:
            return "\n".join(out), "\n".join(paras[pi:])
        # 在 fit 行内尽量取字符
        capacity = fit * cpl
        head, tail = _take_units(para, capacity)
        # 若切点正好在行首（tail 为空但 head 已满），仍可保留
        if head:
            out.append(head)
        rest = ([tail] if tail else []) + paras[pi + 1:]
        return "\n".join(out), "\n".join(rest)
    return "\n".join(out), ""


class _Pager:
    """DOCX 内容流 → 16:9 幻灯片堆叠排版。"""

    STYLE = {
        "h1": {"cpl": 23.0, "lh": 0.105, "pad": 0.022},
        "h2": {"cpl": 29.0, "lh": 0.08, "pad": 0.016},
        "body": {"cpl": 46.0, "lh": 0.055, "pad": 0.013},
    }
    X = 0.06
    W = 0.88
    TOP = 0.09
    BOTTOM = 0.92
    AUTO_LINES = 12

    def __init__(self, heading_mode: bool, max_pages: int = MAX_DOCX_PAGES):
        self.heading_mode = heading_mode
        self.max_pages = max_pages
        self.overflow = False
        self.slides = []
        self.cur = None
        self.y = 0.0
        self.lines = 0
        self._bid = 0

    @property
    def quota(self):
        return 10 ** 6 if self.heading_mode else self.AUTO_LINES

    def new_page(self, name: str = ""):
        if len(self.slides) >= self.max_pages:
            # 超限：停止新增页（已有末页继续占用会被丢弃？不再追加任何块）
            self.overflow = True
            return self.cur
        s = {
            "id": f"s{len(self.slides) + 1}",
            "name": name or f"第 {len(self.slides) + 1} 页",
            "notes": "",
            "blocks": [],
        }
        self.slides.append(s)
        self.cur = s
        self.y = self.TOP
        self.lines = 0
        return s

    def _add(self, block_type: str, rect: dict, content: dict):
        if self.overflow or self.cur is None:
            return None
        self._bid += 1
        block = {
            "id": f"b{self._bid}",
            "type": block_type,
            "layer": "layout",
            "rect": rect,
            "content": content,
        }
        self.cur["blocks"].append(block)
        return block

    def _page_name_for_title(self, name: str):
        if self.cur is not None and name and self.cur["name"] == f"第 {len(self.slides)} 页":
            self.cur["name"] = name

    def add_text(self, text: str, style: str, force_new: bool = False, name: str = ""):
        if style not in self.STYLE:
            style = "body"
        cpl, lh, pad = self.STYLE[style]["cpl"], self.STYLE[style]["lh"], self.STYLE[style]["pad"]
        if self.cur is None or force_new:
            self.new_page(name)
            if self.overflow:
                return
        if style == "h1":
            self._page_name_for_title(name)

        if style != "body":
            lines = max(1, _wrap_lines_lines(text, cpl))
            h = min(self.BOTTOM - self.TOP, lines * lh + pad)
            if self.y + h > self.BOTTOM + 1e-9:
                self.new_page(name)
                if self.overflow:
                    return
            self._add("text", _clamp_rect(self.X, self.y, self.W, h), {"text": text, "style": style})
            self.y += h
            self.lines += lines
            return

        # 正文：按剩余高度（及自动分页行额）切分，超长段落续页
        remaining = text
        while remaining:
            if self.cur is None:
                self.new_page()
                if self.overflow:
                    return
            avail = self.BOTTOM - self.y
            max_lines_h = int((avail - pad + 1e-9) // lh)
            max_lines_q = self.quota - self.lines
            max_lines = min(max_lines_h, max_lines_q)
            if max_lines <= 0:
                self.new_page()
                if self.overflow:
                    return
                continue
            chunk, remaining = _split_by_lines(remaining, max_lines, cpl)
            if not chunk:
                self.new_page()
                if self.overflow:
                    return
                continue
            lines = max(1, _wrap_lines_lines(chunk, cpl))
            h = min(avail, lines * lh + pad)
            self._add("text", _clamp_rect(self.X, self.y, self.W, h), {"text": chunk, "style": style})
            self.y += h
            self.lines += lines
            if remaining:
                self.new_page()
                if self.overflow:
                    return

    def add_image(self, asset: str, alt: str, aspect):
        w = 0.6
        h = 0.4 if not aspect else 1.0667 / aspect
        h = min(max(h, 0.14), 0.62)
        if self.cur is None:
            self.new_page()
            if self.overflow:
                return
        need_break = self.y + h > self.BOTTOM + 1e-9 or (
            not self.heading_mode and self.lines + 4 > self.AUTO_LINES and bool(self.cur["blocks"])
        )
        if need_break:
            self.new_page()
            if self.overflow:
                return
        x = (1.0 - w) / 2.0
        self._add("image", _clamp_rect(x, self.y, w, h), {"asset": asset, "alt": alt or "导入图片"})
        self.y += h + 0.014
        self.lines += 4

    def add_table(self, table: dict, nrows: int):
        h = min(0.56, 0.055 + max(1, nrows) * 0.042)
        if self.cur is None:
            self.new_page()
            if self.overflow:
                return
        cost = min(12, nrows + 1)
        need_break = self.y + h > self.BOTTOM + 1e-9 or (
            not self.heading_mode and self.lines + cost > self.AUTO_LINES and bool(self.cur["blocks"])
        )
        if need_break:
            self.new_page()
            if self.overflow:
                return
        self._add("table", _clamp_rect(self.X, self.y, self.W, h), table)
        self.y += h + 0.014
        self.lines += cost


def _wrap_lines_lines(text: str, cpl: float) -> int:
    return sum(_wrap_lines(seg, cpl) for seg in str(text).split("\n")) or 1


def import_docx(path: str) -> dict:
    file_name = os.path.basename(path)
    title = os.path.splitext(file_name)[0]
    rep = _Report(file_name, "docx")
    extras = {}
    audit = _DocxAudit()
    state = _docx_new_state()
    counters = {"text": 0, "image": 0, "table": 0, "notes": 0, "asset": 0}

    with _Zip(path) as z:
        doc_root = z.xml("word/document.xml")
        if doc_root is None:
            raise ImporterError("缺少 word/document.xml，不是有效的 Word 文件")
        body = doc_root.find(_q("w", "body"))
        if body is None:
            raise ImporterError("Word 文档缺少正文（w:body）")
        rels = _docx_read_part_rels(z, "word/document.xml")
        styles = _docx_styles(z)

        def add_image(rid: str, alt: str):
            rel = rels.get(rid)
            if not rel or not rel.get("part"):
                rep.degrade("图片", 1, "图片引用缺失，已跳过")
                return None
            part = rel["part"]
            data = z.read(part)
            if not data:
                rep.degrade("图片", 1, "图片引用缺失，已跳过")
                return None
            ext = posixpath.splitext(part)[1].lstrip(".").lower()
            if ext not in IMAGE_EXTS:
                rep.degrade("图片", 1, f"不支持的图片格式（{ext or '未知'}），已跳过")
                return None
            counters["asset"] += 1
            asset = f"assets/import_{counters['asset']}.{ext}"
            extras[asset] = _b64(data)
            return {"asset": asset, "alt": alt or "导入图片", "aspect": _image_aspect(data, ext)}

        items = []
        sect_el = None

        def walk_body(container):
            nonlocal sect_el
            for ch in list(container):
                tg = ch.tag
                if tg == _q("w", "p"):
                    handle_para(ch)
                elif tg == _q("w", "tbl"):
                    table, nrows = _docx_table(ch, state, audit)
                    if table is not None and nrows > 0:
                        items.append({"kind": "table", "table": table, "rows": nrows})
                elif tg == _q("w", "sectPr"):
                    if sect_el is None:
                        sect_el = ch
                elif tg == _q("w", "sdt"):
                    content = ch.find(_q("w", "sdtContent"))
                    if content is not None:
                        walk_body(content)
                elif tg in (_q("w", "customXml"), _q("w", "ins"), _q("w", "moveTo")):
                    if tg != _q("w", "customXml"):
                        state["revision"] += 1
                    walk_body(ch)
                elif tg == _q("mc", "AlternateContent"):
                    branch = ch.find(_q("mc", "Choice"))
                    if branch is None:
                        branch = ch.find(_q("mc", "Fallback"))
                    if branch is not None:
                        walk_body(branch)

        def handle_para(p):
            ppr = p.find(_q("w", "pPr"))
            break_before = False
            is_list = False
            if ppr is not None:
                bb = ppr.find(_q("w", "pageBreakBefore"))
                if bb is not None and (bb.get(_q("w", "val")) or "1") not in ("0", "false"):
                    break_before = True
                is_list = ppr.find(_q("w", "numPr")) is not None
            level = _docx_heading_level(p, styles)
            p_state = _docx_new_state()
            parts = []
            _docx_walk(p, parts, p_state)
            for key in ("comment", "revision", "note", "formula", "textbox", "shape", "chart", "ole"):
                state[key] += p_state[key]
            text = _clean_text("".join(parts))
            if level == 1:
                style = "h1"
            elif level in (2, 3):
                style = "h2"
            else:
                style = "body"
            if text and is_list and style == "body":
                text = "• " + text
            if break_before:
                items.append({"kind": "break"})
            if text:
                items.append({"kind": "text", "text": text, "style": style})
            for img in p_state["images"]:
                info = add_image(img["rid"], img.get("alt") or "")
                if info:
                    items.append({"kind": "image", **info})
            if p_state["page_break"]:
                items.append({"kind": "break"})

        walk_body(body)
        for key in ("comment", "revision", "note", "formula", "textbox", "shape", "chart", "ole"):
            audit.counts[key] += state[key]

        # 页眉 / 页脚：取首个带引用的分节
        header_text = ""
        footer_text = ""
        if sect_el is not None:
            for ref in sect_el.findall(_q("w", "headerReference")):
                rel = rels.get(ref.get(_q("r", "id")))
                if rel and rel.get("part"):
                    header_text = _docx_part_text(z.xml(rel["part"]))
                    if header_text:
                        break
            for ref in sect_el.findall(_q("w", "footerReference")):
                rel = rels.get(ref.get(_q("r", "id")))
                if rel and rel.get("part"):
                    footer_text = _docx_part_text(z.xml(rel["part"]))
                    if footer_text:
                        break

        has_h1 = any(it["kind"] == "text" and it["style"] == "h1" for it in items)
        if not has_h1:
            rep.warn("未发现 Heading 1 标题：已按约 12 行自动分页")
        rep.warn("Word 文档按内容流重排为 16:9 幻灯片，不保留原版面（分栏、浮动与字体样式已忽略）")

        pager = _Pager(heading_mode=has_h1)
        for it in items:
            if pager.overflow:
                break
            kind = it["kind"]
            if kind == "break":
                if pager.cur is not None and pager.cur["blocks"]:
                    pager.new_page()
                continue
            if kind == "text":
                style = it["style"]
                text = it["text"]
                if style == "h1":
                    name = _truncate_name(text) or f"第 {len(pager.slides) + 1} 页"
                    need_new = pager.cur is None or bool(pager.cur["blocks"])
                    pager.add_text(text, "h1", force_new=need_new, name=name)
                else:
                    pager.add_text(text, style)
                if not pager.overflow:
                    counters["text"] += 1
                continue
            if kind == "image":
                pager.add_image(it["asset"], it.get("alt") or "", it.get("aspect"))
                if not pager.overflow:
                    counters["image"] += 1
                continue
            if kind == "table":
                pager.add_table(it["table"], it["rows"])
                if not pager.overflow:
                    counters["table"] += 1
                continue
        if pager.overflow:
            rep.truncated = True
            rep.warn(f"文档超过 {MAX_DOCX_PAGES} 页上限，仅导入前 {MAX_DOCX_PAGES} 页")
            # 丢弃溢出循环里可能残留在末页之后的空追踪：不新增页，末页内容保持
        # 空文档保底 1 页
        if not pager.slides:
            pager.new_page()
        audit.flush(rep)

        layout = {"theme": {"id": "brief-blue"}}
        if header_text or footer_text:
            if header_text:
                layout["header"] = {"text": header_text, "show_page": False}
            if footer_text:
                layout["footer"] = {"text": footer_text}

        doc = {
            "manifest": _base_manifest(title, "docx"),
            "content": {"slides": pager.slides},
            "annotations": {"rules": []},
            "sources": {"sources": []},
            "layout": layout,
            "extras_b64": extras,
        }
        report = {
            "ok": True,
            "file": file_name,
            "kind": "docx",
            "pages": len(pager.slides),
            "counts": {
                "text": counters["text"],
                "image": counters["image"],
                "table": counters["table"],
                "notes": 0,
            },
            "degraded": rep.degraded,
            "warnings": rep.warnings,
            "truncated": rep.truncated,
        }
        return {"doc": doc, "report": report}
