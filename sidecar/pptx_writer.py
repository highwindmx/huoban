"""活板导出 · PPTX 生成器（纯标准库：zipfile + 手写 OOXML）。

输入 model（由前端 export.js 归一化后传入）：
  {
    "title": "文档标题",
    "slides": [
      { "notes": "演讲者备注",
        "blocks": [
          {"kind": "text", "rect": {x,y,w,h}, "anchor": "t|ctr|b",
           "paragraphs": [{"align": "l|ctr|r", "lineSpacingPct": 150,
                           "spaceBeforePt": 6,
                           "runs": [{"text": "...", "fontPx": 38, "bold": true, "color": "24292F"}]}]},
          {"kind": "rect", "rect": {..}, "fill": "D0D7DE"},          # 分隔线
          {"kind": "image", "rect": {..}, "data": "<base64>", "ext": "png", "alt": "..."}
        ] }
    ]
  }

约定：rect 是相对 1920×1080 画布的归一化坐标；幻灯片 16:9 = 12192000×6858000 EMU，
1920 逻辑像素 → 960pt，所以 fontPx × 0.5 = pt。文字输出为可编辑文本框，
图表/图片以 PNG/JPEG 媒体嵌入，演讲者备注写入 PowerPoint 备注页。
"""

import base64
import datetime
import re
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main"
NS_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
NS_CT = "http://schemas.openxmlformats.org/package/2006/content-types"

REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
REL_OFFICE = REL + "/officeDocument"
REL_SLIDE = REL + "/slide"
REL_SLIDE_MASTER = REL + "/slideMaster"
REL_SLIDE_LAYOUT = REL + "/slideLayout"
REL_NOTES_MASTER = REL + "/notesMaster"
REL_NOTES_SLIDE = REL + "/notesSlide"
REL_THEME = REL + "/theme"
REL_IMAGE = REL + "/image"
REL_CORE = "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties"
REL_EXT = REL + "/extended-properties"

CT_SLIDE = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml"
CT_LAYOUT = "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"
CT_MASTER = "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"
CT_NOTES_MASTER = "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"
CT_NOTES_SLIDE = "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"
CT_THEME = "application/vnd.openxmlformats-officedocument.theme+xml"
CT_PRESENTATION = "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"
CT_CORE = "application/vnd.openxmlformats-package.core-properties+xml"
CT_APP = "application/vnd.openxmlformats-officedocument.extended-properties+xml"

# 16:9 幻灯片：13.333in × 7.5in
EMU_W = 12192000
EMU_H = 6858000
PX_TO_PT = 0.5  # 1920 逻辑 px → 960pt
DEFAULT_FONT = "Microsoft YaHei"
XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

_EMPTY_GRP = (
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>'
    '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
)

_CLR_MAP = (
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" '
    'accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" '
    'hlink="hlink" folHlink="folHlink"/>'
)


# ---------- 基础工具 ----------

def _esc(text) -> str:
    return escape(str(text if text is not None else ""))


def _attr(text) -> str:
    return escape(str(text if text is not None else ""), {'"': "&quot;"})


def _hex_color(value, default="24292F") -> str:
    s = str(value or "").strip().lstrip("#").upper()
    if len(s) == 6 and all(c in "0123456789ABCDEF" for c in s):
        return s
    return default


def _rect_emu(rect) -> tuple:
    r = rect or {}
    x = int(round(float(r.get("x", 0)) * EMU_W))
    y = int(round(float(r.get("y", 0)) * EMU_H))
    cx = max(1, int(round(float(r.get("w", 0.1)) * EMU_W)))
    cy = max(1, int(round(float(r.get("h", 0.05)) * EMU_H)))
    return x, y, cx, cy


def _xfrm(rect, blk=None) -> str:
    x, y, cx, cy = _rect_emu(rect)
    attrs = ""
    if blk:
        try:
            rot = int(round(float(blk.get("rotate") or 0) * 60000)) % 21600000
            if rot:
                attrs += f' rot="{rot}"'
        except (TypeError, ValueError):
            pass
        if blk.get("flip_h"):
            attrs += ' flipH="1"'
        if blk.get("flip_v"):
            attrs += ' flipV="1"'
    return f'<a:xfrm{attrs}><a:off x="{x}" y="{y}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'


def _rels_xml(items) -> str:
    """items: [(id, type, target)] 或 [(id, type, target, 'External')]"""
    body = ""
    for item in items:
        rid, rtype, target = item[0], item[1], item[2]
        mode = ' TargetMode="External"' if len(item) > 3 and item[3] == "External" else ""
        body += f'<Relationship Id="{rid}" Type="{rtype}" Target="{_attr(target)}"{mode}/>'
    return f'{XML_HEAD}<Relationships xmlns="{NS_REL}">{body}</Relationships>'


# ---------- 文本 ----------

_ALIGN = {"l": "l", "ctr": "ctr", "r": "r", "left": "l", "center": "ctr", "right": "r", "just": "just"}
_ANCHOR = {"t": "t", "ctr": "ctr", "b": "b", "top": "t", "middle": "ctr", "bottom": "b"}


def _run_xml(run) -> str:
    font_px = float(run.get("fontPx") or 24)
    sz = max(100, int(round(font_px * PX_TO_PT * 100)))
    attrs = [f'lang="zh-CN"', 'altLang="en-US"', f'sz="{sz}"']
    if run.get("bold"):
        attrs.append('b="1"')
    if run.get("italic"):
        attrs.append('i="1"')
    if run.get("underline"):
        attrs.append('u="sng"')
    if run.get("strike"):
        attrs.append('strike="sngStrike"')
    # U7a：上标（引用标记 [n]）用 OOXML baseline 属性（30000 = 上标）
    if run.get("baseline"):
        try:
            attrs.append(f'baseline="{int(run["baseline"])}"')
        except (TypeError, ValueError):
            pass
    attrs.append('dirty="0"')
    color = _hex_color(run.get("color"), "24292F")
    font = _attr(run.get("font") or DEFAULT_FONT)
    highlight = ""
    if run.get("highlight"):
        highlight = f'<a:highlight><a:srgbClr val="{_hex_color(run.get("highlight"), "FFF8C5")}"/></a:highlight>'
    return (
        f'<a:r><a:rPr {" ".join(attrs)}>'
        f'<a:solidFill><a:srgbClr val="{color}"/></a:solidFill>'
        f'{highlight}'
        f'<a:latin typeface="{font}"/><a:ea typeface="{font}"/><a:cs typeface="{font}"/>'
        f'{_hlink_xml(run)}'
        f'</a:rPr><a:t xml:space="preserve">{_esc(run.get("text", ""))}</a:t></a:r>'
    )


def _hlink_xml(run) -> str:
    """W3：run 级链接 → a:hlinkClick（外部 URL 由 write_pptx 预分配 rIdL*）。"""
    rid = run.get("_rid")
    if not rid:
        return ""
    if run.get("link", {}).get("type") == "slide":
        return f'<a:hlinkClick r:id="{rid}" action="ppaction://hlinksldjump"/>'
    return f'<a:hlinkClick r:id="{rid}"/>'


def _para_xml(para) -> str:
    algn = _ALIGN.get(str(para.get("align") or "l"), "l")
    inner = ""
    if para.get("lineSpacingPct"):
        pct = max(50, int(round(float(para["lineSpacingPct"]) * 1000)))
        inner += f'<a:lnSpc><a:spcPct val="{pct}"/></a:lnSpc>'
    if para.get("spaceBeforePt"):
        inner += f'<a:spcBef><a:spcPts val="{max(0, int(round(float(para["spaceBeforePt"]) * 100)))}"/></a:spcBef>'
    if para.get("spaceAfterPt"):
        inner += f'<a:spcAft><a:spcPts val="{max(0, int(round(float(para["spaceAfterPt"]) * 100)))}"/></a:spcAft>'
    inner += "<a:buNone/>"
    runs = [r for r in (para.get("runs") or []) if r.get("text") is not None]
    if not runs:
        return f'<a:p><a:pPr algn="{algn}">{inner}</a:pPr><a:endParaRPr lang="zh-CN" dirty="0"/></a:p>'
    body = "".join(_run_xml(r) for r in runs)
    return f'<a:p><a:pPr algn="{algn}">{inner}</a:pPr>{body}</a:p>'


def _text_shape_xml(sid, blk, name) -> str:
    anchor = _ANCHOR.get(str(blk.get("anchor") or "t"), "t")
    paras = blk.get("paragraphs") or []
    body = "".join(_para_xml(p) for p in paras) or '<a:p><a:endParaRPr lang="zh-CN" dirty="0"/></a:p>'
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{_attr(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
        f'<p:spPr>{_xfrm(blk.get("rect"), blk)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
        f'<a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>'
        f'<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" '
        f'anchor="{anchor}" rtlCol="0"><a:noAutofit/></a:bodyPr><a:lstStyle/>{body}</p:txBody></p:sp>'
    )


def _rect_shape_xml(sid, blk, name) -> str:
    fill = _hex_color(blk.get("fill"), "D0D7DE")
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{_attr(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
        f'<p:spPr>{_xfrm(blk.get("rect"), blk)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
        f'<a:solidFill><a:srgbClr val="{fill}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>'
    )


_SHAPE_PREST = {
    "rect": "rect", "roundRect": "roundRect", "ellipse": "ellipse",
    "line": "line", "arrow": "rightArrow", "chevron": "chevron",
}


_LINE_ENDS = {"arrow": "arrow", "triangle": "triangle", "circle": "oval", "diamond": "diamond"}


def _ln_xml(stroke, extra_ends=True, head="none", tail="none", force_color="") -> str:
    """V5.1 P4：统一描边 → a:ln（颜色 / 粗细 / 虚线 / 线形端点）。"""
    stroke = stroke or {}
    color = str(stroke.get("color") or "").strip() or force_color
    width = max(1, int(round(float(stroke.get("width") or 2) * 12700)))
    style = str(stroke.get("style") or "").lower()
    dash = ""
    if style == "dashed":
        dash = '<a:prstDash val="dash"/>'
    elif style == "dotted":
        dash = '<a:prstDash val="sysDot"/>'
    ends = ""
    if extra_ends:
        h = _LINE_ENDS.get(str(head or "none"))
        t = _LINE_ENDS.get(str(tail or "none"))
        if h:
            ends += f'<a:headEnd type="{h}" w="med" len="med"/>'
        if t:
            ends += f'<a:tailEnd type="{t}" w="med" len="med"/>'
    if not color:
        return '<a:ln><a:noFill/></a:ln>'
    return (f'<a:ln w="{width}"><a:solidFill><a:srgbClr val="{_hex_color(color, "8B949E")}"/></a:solidFill>'
            f'{dash}{ends}</a:ln>')


def _shape_xml(sid, blk, name) -> str:
    """W2 / V5.1 P4：形状块 → p:sp 预设几何（fill 可透明 / stroke 粗细线型 / 线形端点 / 圆角 / 框内文字）。"""
    shape = str(blk.get("shape") or "rect")
    kind = _SHAPE_PREST.get(shape, "rect")
    is_line = shape == "line"
    stroke = blk.get("stroke") or {}
    fill_val = str(blk.get("fill") or "").strip()
    if is_line:
        # 线形本体由 a:ln 描边，不填充
        fill_xml = '<a:noFill/>'
        line = _ln_xml(stroke, force_color="8B949E", head=blk.get("lineStart"), tail=blk.get("lineEnd"))
    else:
        if fill_val and fill_val.lower() not in ("none", "transparent"):
            fill_xml = f'<a:solidFill><a:srgbClr val="{_hex_color(fill_val, "E5E7EB")}"/></a:solidFill>'
        else:
            fill_xml = '<a:noFill/>'
        line = _ln_xml(stroke)
    geom = f'<a:prstGeom prst="{kind}"><a:avLst/></a:prstGeom>'
    if kind == "roundRect" and blk.get("radius"):
        try:
            rect = blk.get("rect") or {}
            short_px = max(1.0, min(float(rect.get("w", 0.1)) * 1920.0, float(rect.get("h", 0.1)) * 1080.0))
            adj = max(0, min(50000, int(round(float(blk.get("radius")) / short_px * 100000))))
            geom = (f'<a:prstGeom prst="roundRect"><a:avLst>'
                    f'<a:gd name="adj" fmla="val {adj}"/></a:avLst></a:prstGeom>')
        except (TypeError, ValueError):
            pass
    paras = blk.get("paragraphs") or []
    body = ""
    if paras and not is_line:
        parts = "".join(_para_xml(p) for p in paras)
        body = (f'<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" '
                f'anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/>{parts}</p:txBody>')
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{_attr(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
        f'<p:spPr>{_xfrm(blk.get("rect"), blk)}{geom}'
        f'{fill_xml}{line}</p:spPr>{body}</p:sp>'
    )


def _group_xml(sid, blk, name, children_xml: str) -> str:
    """W2：组合 → p:grpSp；子块使用页面绝对坐标，chOff/chExt 与组 xfrm 一致。"""
    x, y, cx, cy = _rect_emu(blk.get("rect"))
    return (
        f'<p:grpSp><p:nvGrpSpPr><p:cNvPr id="{sid}" name="{_attr(name)}"/>'
        f'<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
        f'<p:grpSpPr>{_xfrm(blk.get("rect"), blk)}'
        f'<a:chOff x="{x}" y="{y}"/><a:chExt cx="{cx}" cy="{cy}"/></p:grpSpPr>'
        f'{children_xml}</p:grpSp>'
    )


def _pic_xml(sid, blk, rid, name) -> str:
    descr = _attr(blk.get("alt") or "")
    crop = blk.get("crop") or {}
    src = ""
    if any(float(crop.get(k) or 0) > 0 for k in ("l", "t", "r", "b")):
        vals = []
        for k in ("l", "t", "r", "b"):
            try:
                vals.append(f'{k}="{int(round(float(crop.get(k) or 0) * 100000))}"')
            except (TypeError, ValueError):
                vals.append(f'{k}="0"')
        src = f'<a:srcRect {" ".join(vals)}/>'
    # V5.1 R12：图片描边（颜色 / 粗细 / 虚线）
    img_ln = ""
    st = blk.get("stroke") or {}
    if str(st.get("color") or "").strip():
        img_ln = _ln_xml(st, extra_ends=False)
    return (
        f'<p:pic><p:nvPicPr><p:cNvPr id="{sid}" name="{_attr(name)}" descr="{descr}"/>'
        f'<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>'
        f'<p:blipFill><a:blip r:embed="{rid}"/>{src}<a:stretch><a:fillRect/></a:stretch></p:blipFill>'
        f'<p:spPr>{_xfrm(blk.get("rect"), blk)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>{img_ln}</p:spPr></p:pic>'
    )


# ---------- U3 表格（a:tbl） ----------

def _blend_color(value, default="FFFFFF") -> str:
    """把 rgba(...)/#hex 转成 PPTX 可用的 6 位 RGB（透明混合到白底）。"""
    s = str(value or "").strip()
    if s.startswith("#"):
        s = s[1:]
    low = s.lower()
    if low.startswith("rgb"):
        try:
            inner = s[s.find("(") + 1:s.rfind(")")]
            parts = [float(x.strip()) for x in inner.split(",")]
            r, g, b = parts[0], parts[1], parts[2]
            a = parts[3] if len(parts) > 3 else 1.0
            r = int(round(r * a + 255 * (1 - a)))
            g = int(round(g * a + 255 * (1 - a)))
            b = int(round(b * a + 255 * (1 - a)))
            return f"{max(0, min(255, r)):02X}{max(0, min(255, g)):02X}{max(0, min(255, b)):02X}"
        except Exception:
            return default
    if len(s) == 6 and all(ch in "0123456789abcdefABCDEF" for ch in s):
        return s.upper()
    return default


def _display_len(text) -> int:
    s = str(text or "")
    return sum(2 if ord(ch) > 0x2E80 else 1 for ch in s)


def _table_font_px(density) -> int:
    return {"compact": 18, "normal": 20, "loose": 23}.get(density or "normal", 20)


def _tc_xml(cell, font_px, bold=False, fill="", grid_span=0, hmerge=False) -> str:
    if hmerge:
        return (
            '<a:tc hMerge="1"><a:txBody><a:bodyPr/><a:lstStyle/>'
            '<a:p><a:endParaRPr lang="zh-CN" dirty="0"/></a:p></a:txBody><a:tcPr/></a:tc>'
        )
    text = str(cell.get("text") or "")
    tag = str(cell.get("tag") or "")
    algn = "r" if cell.get("num") else "l"
    runs = ""
    if text != "":
        runs += _run_xml({"text": text, "fontPx": font_px, "bold": bold,
                          "color": cell.get("color") or "24292F", "font": cell.get("font")})
    if tag:
        runs += _run_xml({"text": f" {tag}", "fontPx": max(10, font_px - 4), "bold": True, "color": "57606A"})
    body_inner = runs or '<a:endParaRPr lang="zh-CN" dirty="0"/>'
    para = f'<a:p><a:pPr algn="{algn}"/>{body_inner}</a:p>'
    attrs = ' marL="45720" marR="45720" marT="22860" marB="22860" anchor="ctr"'
    if grid_span > 1:
        attrs += f' gridSpan="{grid_span}"'
    border = (
        '<a:lnL w="6350"><a:solidFill><a:srgbClr val="D0D7DE"/></a:solidFill></a:lnL>'
        '<a:lnR w="6350"><a:solidFill><a:srgbClr val="D0D7DE"/></a:solidFill></a:lnR>'
        '<a:lnT w="6350"><a:solidFill><a:srgbClr val="D0D7DE"/></a:solidFill></a:lnT>'
        '<a:lnB w="6350"><a:solidFill><a:srgbClr val="D0D7DE"/></a:solidFill></a:lnB>'
    )
    fill_xml = f'<a:solidFill><a:srgbClr val="{fill}"/></a:solidFill>' if fill else '<a:noFill/>'
    return (
        f'<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>{para}</a:txBody>'
        f'<a:tcPr{attrs}>{border}{fill_xml}</a:tcPr></a:tc>'
    )


def _table_xml(sid, blk, name):
    """把导出模型中的 table 块写成可编辑的 PPTX 表格（a:tbl）。"""
    cols = blk.get("columns") or []
    rows = blk.get("rows") or []
    if not cols:
        return ""
    x, y, cx, cy = _rect_emu(blk.get("rect"))
    density = blk.get("density") or "normal"
    font_px = _table_font_px(density)
    show_header = blk.get("showHeader", True) is not False
    zebra = blk.get("zebra", True) is not False
    truncated = bool(blk.get("truncated"))
    total_rows = int(blk.get("totalRows") or len(rows))
    nrows = len(rows) + (1 if show_header else 0) + (1 if truncated else 0)
    if nrows <= 0:
        return ""
    # 列宽：按表头与内容的显示宽度估算（中文算 2 个单位）
    weights = []
    for ci, col in enumerate(cols):
        w = max(_display_len(col.get("title") or col.get("key") or ""), 4)
        for row in rows:
            cell = row[ci] if ci < len(row) else {}
            w = max(w, min(36, _display_len(cell.get("text") or "") + _display_len(cell.get("tag") or "") + 1))
        weights.append(w)
    total_w = sum(weights) or 1
    grid = []
    acc = 0
    for i, w in enumerate(weights):
        if i == len(weights) - 1:
            cw = max(1, cx - acc)
        else:
            cw = max(1, int(cx * w / total_w))
            acc += cw
        grid.append(f'<a:gridCol w="{cw}"/>')

    row_h = max(1, cy // nrows)

    def tr_xml(cells_xml) -> str:
        return f'<a:tr h="{row_h}">{"".join(cells_xml)}</a:tr>'

    trs = []
    if show_header:
        cells = [
            _tc_xml({"text": col.get("title") or col.get("key") or "", "num": False}, font_px, bold=True, fill="F3F4F6")
            for col in cols
        ]
        trs.append(tr_xml(cells))
    for ri, row in enumerate(rows):
        cells = []
        for ci, col in enumerate(cols):
            cell = row[ci] if ci < len(row) else {}
            fill = _blend_color(cell.get("fill"), "") if cell.get("fill") else ""
            if not fill and zebra and ri % 2 == 1:
                fill = "F8F9FA"
            cells.append(_tc_xml(cell, font_px, fill=fill))
        trs.append(tr_xml(cells))
    if truncated:
        foot = {"text": f"共 {total_rows} 行，仅展示前 {len(rows)} 行", "num": False}
        cells = [_tc_xml(foot, max(12, font_px - 4), fill="F8F9FA", grid_span=len(cols))]
        for _ in range(len(cols) - 1):
            cells.append(_tc_xml({}, font_px, hmerge=True))
        trs.append(tr_xml(cells))

    first_row = ' firstRow="1"' if show_header else ""
    band = ' bandRow="1"' if zebra else ""
    tbl_pr = f'<a:tblPr{first_row}{band}><a:tableStyleId>{{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}}</a:tableStyleId></a:tblPr>'
    return (
        f'<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{sid}" name="{_attr(name)}"/>'
        f'<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>'
        f'<p:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{cx}" cy="{cy}"/></p:xfrm>'
        f'<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">'
        f'<a:tbl>{tbl_pr}<a:tblGrid>{"".join(grid)}</a:tblGrid>{"".join(trs)}</a:tbl>'
        f'</a:graphicData></a:graphic></p:graphicFrame>'
    )


# ---------- 幻灯片 ----------

def _slide_xml(shapes_xml: str, bg: str = "") -> str:
    bg_xml = ""
    if isinstance(bg, str) and re.fullmatch(r"[0-9A-Fa-f]{6}", bg.strip()):
        bg_xml = f'<p:bg><p:bgPr><a:solidFill><a:srgbClr val="{bg.strip().upper()}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>'
    return (
        f'{XML_HEAD}<p:sld xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}">'
        f'<p:cSld>{bg_xml}<p:spTree>{_EMPTY_GRP}{shapes_xml}</p:spTree></p:cSld>'
        f'<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'
    )


def _notes_slide_xml(notes: str) -> str:
    paras = []
    for line in str(notes).splitlines() or [""]:
        if line == "":
            paras.append('<a:p><a:endParaRPr lang="zh-CN" dirty="0"/></a:p>')
        else:
            paras.append(
                '<a:p><a:r><a:rPr lang="zh-CN" altLang="en-US" dirty="0"><a:solidFill>'
                '<a:srgbClr val="24292F"/></a:solidFill>'
                f'<a:latin typeface="{DEFAULT_FONT}"/><a:ea typeface="{DEFAULT_FONT}"/>'
                f'<a:cs typeface="{DEFAULT_FONT}"/></a:rPr><a:t xml:space="preserve">{_esc(line)}</a:t></a:r></a:p>'
            )
    body = "".join(paras) or '<a:p><a:endParaRPr lang="zh-CN" dirty="0"/></a:p>'
    return (
        f'{XML_HEAD}<p:notes xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}">'
        f'<p:cSld><p:spTree>{_EMPTY_GRP}'
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/>'
        '<p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr>'
        '<p:nvPr><p:ph type="sldImg" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>'
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/>'
        '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
        '<p:nvPr><p:ph type="body" idx="2"/></p:nvPr></p:nvSpPr><p:spPr/>'
        f'<p:txBody><a:bodyPr/><a:lstStyle/>{body}</p:txBody></p:sp>'
        '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>'
    )


# ---------- 母版 / 版式 / 主题 ----------

def _theme_xml() -> str:
    return (
        f'{XML_HEAD}<a:theme xmlns:a="{NS_A}" name="Office Theme"><a:themeElements>'
        '<a:clrScheme name="Office">'
        '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>'
        '<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>'
        '<a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>'
        '<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>'
        '<a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>'
        '<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>'
        '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>'
        '</a:clrScheme>'
        '<a:fontScheme name="Office">'
        '<a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>'
        '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>'
        '</a:fontScheme>'
        '<a:fmtScheme name="Office">'
        '<a:fillStyleLst>'
        '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
        '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
        '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
        '</a:fillStyleLst>'
        '<a:lnStyleLst>'
        '<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'
        '<a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'
        '<a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'
        '</a:lnStyleLst>'
        '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle>'
        '<a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
        '<a:bgFillStyleLst>'
        '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
        '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
        '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
        '</a:bgFillStyleLst></a:fmtScheme></a:themeElements>'
        '<a:objectDefaults/><a:extraClrSchemeLst/></a:theme>'
    )


def _slide_layout_xml() -> str:
    return (
        f'{XML_HEAD}<p:sldLayout xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}" type="blank" preserve="1">'
        f'<p:cSld name="空白"><p:spTree>{_EMPTY_GRP}</p:spTree></p:cSld>'
        '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>'
    )


def _slide_master_xml() -> str:
    return (
        f'{XML_HEAD}<p:sldMaster xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}"><p:cSld>'
        '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>'
        f'<p:spTree>{_EMPTY_GRP}</p:spTree></p:cSld>{_CLR_MAP}'
        '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'
        '<p:txStyles>'
        '<p:titleStyle><a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">'
        '<a:defRPr sz="4400" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill>'
        '<a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle>'
        '<p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">'
        '<a:defRPr sz="2800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill>'
        '<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:bodyStyle>'
        '<p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr>'
        '<a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">'
        '<a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill>'
        '<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:otherStyle>'
        '</p:txStyles></p:sldMaster>'
    )


def _notes_master_xml() -> str:
    return (
        f'{XML_HEAD}<p:notesMaster xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}"><p:cSld>'
        '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>'
        f'<p:spTree>{_EMPTY_GRP}'
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/>'
        '<p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr>'
        '<p:nvPr><p:ph type="sldImg" idx="1"/></p:nvPr></p:nvSpPr>'
        '<p:spPr><a:xfrm><a:off x="685800" y="1143000"/><a:ext cx="5486400" cy="3086100"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>'
        '<a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln></p:spPr></p:sp>'
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/>'
        '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
        '<p:nvPr><p:ph type="body" sz="quarter" idx="2"/></p:nvPr></p:nvSpPr>'
        '<p:spPr><a:xfrm><a:off x="685800" y="4400550"/><a:ext cx="5486400" cy="3600450"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>'
        '<p:txBody><a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"/>'
        '<a:lstStyle/><a:p><a:pPr lvl="0"/><a:r><a:rPr lang="zh-CN" dirty="0"/><a:t>备注</a:t></a:r></a:p></p:txBody></p:sp>'
        '</p:spTree></p:cSld>'
        f'{_CLR_MAP}'
        '<p:notesStyle><a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">'
        '<a:defRPr sz="1200" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill>'
        '<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr>'
        '</a:lvl1pPr></p:notesStyle></p:notesMaster>'
    )


# ---------- 组装 ----------

def write_pptx(path, model: dict) -> dict:
    """把 model 写成 .pptx 文件，返回 {path, slides, notes, media, bytes}。"""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    title = str(model.get("title") or "未命名")
    slides_in = model.get("slides") or []
    if not slides_in:
        slides_in = [{"notes": "", "blocks": []}]

    # 媒体去重：base64 指纹 → (part name, ext, bytes)
    media = {}         # key -> {"part": "image1.png", "ext": "png", "bytes": bytes}
    media_order = []

    def add_media(data_b64: str, ext: str):
        ext = (ext or "png").lower().lstrip(".")
        if ext == "jpg":
            ext = "jpeg"
        if ext not in ("png", "jpeg", "gif"):
            ext = "png"
        key = f"{ext}:{data_b64}"
        if key in media:
            return media[key]["part"]
        try:
            raw = base64.b64decode(data_b64 or "")
        except Exception as exc:
            raise ValueError(f"图片 base64 解码失败: {exc}")
        part = f"image{len(media_order) + 1}.{ext}"
        media[key] = {"part": part, "ext": ext, "bytes": raw}
        media_order.append(key)
        return part

    slide_parts = []      # [(slide_index(1-based), xml, rels_xml)]
    notes_parts = []      # [(notes_index, slide_index, xml)]
    used_exts = set()

    for si, slide in enumerate(slides_in, start=1):
        # W3：run 级链接先分配关系 Id（rIdL*，不与图片/备注的 rIdN 冲突）
        link_rels = []
        link_rids = {}
        for blk in slide.get("blocks") or []:
            for para in blk.get("paragraphs") or []:
                for r in para.get("runs") or []:
                    link = r.get("link") or {}
                    link_target = link.get("target")
                    if not link_target:
                        continue
                    key = (link.get("type") or "url", str(link_target))
                    if key not in link_rids:
                        rid = f"rIdL{len(link_rids) + 1}"
                        link_rids[key] = rid
                        if link.get("type") == "slide":
                            try:
                                page = max(1, int(link_target))
                            except (TypeError, ValueError):
                                page = 1
                            link_rels.append((rid, REL_SLIDE, f"../slides/slide{page}.xml"))
                        else:
                            link_rels.append((rid, REL + "/hyperlink", str(link_target), "External"))
                    r["_rid"] = link_rids[key]
        shapes = []
        img_rels = []      # [(rid, media_part)]
        part_to_rid = {}
        sid = 2

        def emit(blk, name):
            """递归发射一个版面块（组块内子块沿用页面绝对坐标）。"""
            nonlocal sid
            kind = blk.get("kind") or "text"
            my_sid = sid
            sid += 1
            if kind == "group":
                inner = "".join(emit(child, f"{name}-{i + 1}")
                                for i, child in enumerate(blk.get("children") or []))
                shapes.append(_group_xml(my_sid, blk, name, inner))
            elif kind == "image" and blk.get("data"):
                part = add_media(blk["data"], blk.get("ext") or "png")
                if part not in part_to_rid:
                    rid = f"rId{2 + len(img_rels)}"
                    part_to_rid[part] = rid
                    img_rels.append((rid, part))
                rid = part_to_rid[part]
                used_exts.add(part.rsplit(".", 1)[-1])
                shapes.append(_pic_xml(my_sid, blk, rid, name))
            elif kind == "shape":
                shapes.append(_shape_xml(my_sid, blk, name))
            elif kind == "rect":
                shapes.append(_rect_shape_xml(my_sid, blk, name))
            elif kind == "table":
                tbl_xml = _table_xml(my_sid, blk, name)
                if tbl_xml:
                    shapes.append(tbl_xml)
            else:
                shapes.append(_text_shape_xml(my_sid, blk, name))

        for blk in slide.get("blocks") or []:
            kind = blk.get("kind") or "text"
            emit(blk, {"image": "Picture", "shape": "Shape", "rect": "Divider",
                       "table": "Table", "group": "Group"}.get(kind, "TextBox") + f" {sid - 1}")

        rels = [("rId1", REL_SLIDE_LAYOUT, "../slideLayouts/slideLayout1.xml")]
        for rid, part in img_rels:
            rels.append((rid, REL_IMAGE, f"../media/{part}"))
        rels.extend(link_rels)

        notes = str(slide.get("notes") or "").strip()
        if notes:
            n_idx = len(notes_parts) + 1
            n_rid = f"rId{2 + len(img_rels)}"
            rels.append((n_rid, REL_NOTES_SLIDE, f"../notesSlides/notesSlide{n_idx}.xml"))
            notes_rels = [
                ("rId1", REL_SLIDE, f"../slides/slide{si}.xml"),
                ("rId2", REL_NOTES_MASTER, "../notesMasters/notesMaster1.xml"),
            ]
            notes_parts.append((n_idx, _notes_slide_xml(notes), _rels_xml(notes_rels)))

        slide_parts.append((si, _slide_xml("".join(shapes), slide.get("background") or ""), _rels_xml(rels)))

    has_notes = bool(notes_parts)

    # ---- 包级文件 ----
    files = {}

    pres = [f'{XML_HEAD}<p:presentation xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}">']
    pres.append('<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>')
    if has_notes:
        pres.append('<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>')
    pres.append("<p:sldIdLst>")
    for si, _, _ in slide_parts:
        pres.append(f'<p:sldId id="{255 + si}" r:id="rId{2 + si}"/>')
    pres.append("</p:sldIdLst>")
    pres.append(f'<p:sldSz cx="{EMU_W}" cy="{EMU_H}"/>')
    pres.append('<p:notesSz cx="6858000" cy="9144000"/>')
    pres.append(
        '<p:defaultTextStyle><a:defPPr><a:defRPr lang="zh-CN"/></a:defPPr>'
        '<a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">'
        '<a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill>'
        '<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr>'
        '</a:lvl1pPr></p:defaultTextStyle>'
    )
    pres.append("</p:presentation>")
    files["ppt/presentation.xml"] = "".join(pres)

    pres_rels = [("rId1", REL_SLIDE_MASTER, "slideMasters/slideMaster1.xml")]
    if has_notes:
        pres_rels.append(("rId2", REL_NOTES_MASTER, "notesMasters/notesMaster1.xml"))
    for si, _, _ in slide_parts:
        pres_rels.append((f"rId{2 + si}", REL_SLIDE, f"slides/slide{si}.xml"))
    files["ppt/_rels/presentation.xml.rels"] = _rels_xml(pres_rels)

    files["ppt/theme/theme1.xml"] = _theme_xml()
    files["ppt/slideMasters/slideMaster1.xml"] = _slide_master_xml()
    files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = _rels_xml([
        ("rId1", REL_SLIDE_LAYOUT, "../slideLayouts/slideLayout1.xml"),
        ("rId2", REL_THEME, "../theme/theme1.xml"),
    ])
    files["ppt/slideLayouts/slideLayout1.xml"] = _slide_layout_xml()
    files["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = _rels_xml([
        ("rId1", REL_SLIDE_MASTER, "../slideMasters/slideMaster1.xml"),
    ])

    for si, xml, rels_xml in slide_parts:
        files[f"ppt/slides/slide{si}.xml"] = xml
        files[f"ppt/slides/_rels/slide{si}.xml.rels"] = rels_xml

    if has_notes:
        files["ppt/notesMasters/notesMaster1.xml"] = _notes_master_xml()
        files["ppt/notesMasters/_rels/notesMaster1.xml.rels"] = _rels_xml([
            ("rId1", REL_THEME, "../theme/theme1.xml"),
        ])
        for n_idx, xml, rels_xml in notes_parts:
            files[f"ppt/notesSlides/notesSlide{n_idx}.xml"] = xml
            files[f"ppt/notesSlides/_rels/notesSlide{n_idx}.xml.rels"] = rels_xml

    for key in media_order:
        m = media[key]
        files[f"ppt/media/{m['part']}"] = m["bytes"]

    # ---- 内容类型 ----
    ct = [f'{XML_HEAD}<Types xmlns="{NS_CT}">']
    ct.append('<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>')
    ct.append('<Default Extension="xml" ContentType="application/xml"/>')
    for ext in sorted(used_exts):
        ct.append(f'<Default Extension="{ext}" ContentType="image/{ext}"/>')
    ct.append(f'<Override PartName="/ppt/presentation.xml" ContentType="{CT_PRESENTATION}"/>')
    ct.append(f'<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="{CT_MASTER}"/>')
    ct.append(f'<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="{CT_LAYOUT}"/>')
    ct.append(f'<Override PartName="/ppt/theme/theme1.xml" ContentType="{CT_THEME}"/>')
    if has_notes:
        ct.append(f'<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="{CT_NOTES_MASTER}"/>')
        for n_idx, _, _ in notes_parts:
            ct.append(f'<Override PartName="/ppt/notesSlides/notesSlide{n_idx}.xml" ContentType="{CT_NOTES_SLIDE}"/>')
    for si, _, _ in slide_parts:
        ct.append(f'<Override PartName="/ppt/slides/slide{si}.xml" ContentType="{CT_SLIDE}"/>')
    ct.append(f'<Override PartName="/docProps/core.xml" ContentType="{CT_CORE}"/>')
    ct.append(f'<Override PartName="/docProps/app.xml" ContentType="{CT_APP}"/>')
    ct.append("</Types>")
    files["[Content_Types].xml"] = "".join(ct)

    # ---- 包关系 / 文档属性 ----
    files["_rels/.rels"] = _rels_xml([
        ("rId1", REL_OFFICE, "ppt/presentation.xml"),
        ("rId2", REL_CORE, "docProps/core.xml"),
        ("rId3", REL_EXT, "docProps/app.xml"),
    ])
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    files["docProps/core.xml"] = (
        f'{XML_HEAD}<cp:coreProperties '
        'xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" '
        'xmlns:dcterms="http://purl.org/dc/terms/" '
        'xmlns:dcmitype="http://purl.org/dc/dcmitype/" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        f'<dc:title>{_esc(title)}</dc:title><dc:creator>活板</dc:creator>'
        '<cp:lastModifiedBy>活板</cp:lastModifiedBy>'
        f'<dcterms:created xsi:type="dcterms:W3CDTF">{now}</dcterms:created>'
        f'<dcterms:modified xsi:type="dcterms:W3CDTF">{now}</dcterms:modified>'
        '</cp:coreProperties>'
    )
    files["docProps/app.xml"] = (
        f'{XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" '
        'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
        '<Application>活板</Application><PresentationFormat>宽屏</PresentationFormat>'
        f'<Slides>{len(slide_parts)}</Slides><Notes>{len(notes_parts)}</Notes>'
        '<AppVersion>0.1</AppVersion></Properties>'
    )

    # ---- 写 zip（先写临时文件再替换，防中断损坏） ----
    tmp = target.with_name(f".{target.name}.{datetime.datetime.now().timestamp():.0f}.tmp")
    try:
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("[Content_Types].xml", files.pop("[Content_Types].xml"))
            for name in sorted(files):
                data = files[name]
                if isinstance(data, str):
                    data = data.encode("utf-8")
                zf.writestr(name, data)
        if target.exists():
            target.unlink()
        tmp.replace(target)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass

    return {
        "ok": True,
        "path": str(target),
        "slides": len(slide_parts),
        "notes": len(notes_parts),
        "media": len(media_order),
        "bytes": target.stat().st_size,
    }
