"""生成 U7 导入验收样例：examples/import-samples/demo-3pages.pptx 与 demo.docx。

纯标准库手写最小 OOXML 包（含标题页 / 正文 / 图片 / 表格 / 备注 / 页眉页脚 / 批注 / 修订 / 公式），
避免提交来源不明的二进制文件；`build_pptx(path)` / `build_docx(path, ...)` 也被 tools/check_import.py 复用。

用法：python tools/make_import_samples.py
"""

import base64
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "examples" / "import-samples"

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
FIXED_TIME = (2026, 12, 18, 0, 0, 0)

A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
WP = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
M = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'
XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

GROUP_SPTREE_HEAD = (
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>'
    '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
)


def _write_zip(path: Path, parts: dict[str, bytes | str]):
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in parts.items():
            info = zipfile.ZipInfo(name, date_time=FIXED_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            if isinstance(data, str):
                data = data.encode("utf-8")
            zf.writestr(info, data)


# ---------------------------------------------------------------------
# PPTX
# ---------------------------------------------------------------------

PPTX_THEME = XML_HEAD + f'''<a:theme {A} name="活板样例">
  <a:themeElements>
    <a:clrScheme name="样例配色">
      <a:dk1><a:srgbClr val="1F2937"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="57606A"/></a:dk2>
      <a:lt2><a:srgbClr val="E5E7EB"/></a:lt2>
      <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
      <a:accent2><a:srgbClr val="0E7C86"/></a:accent2>
      <a:accent3><a:srgbClr val="C2410C"/></a:accent3>
      <a:accent4><a:srgbClr val="2E7D32"/></a:accent4>
      <a:accent5><a:srgbClr val="6D4AA6"/></a:accent5>
      <a:accent6><a:srgbClr val="64748B"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink>
      <a:folHlink><a:srgbClr val="6D4AA6"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="样例字体">
      <a:majorFont><a:latin typeface="Calibri"/><a:ea typeface="微软雅黑"/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="微软雅黑"/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="样例样式">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>'''

PPTX_SLIDE_MASTER = XML_HEAD + f'''<p:sldMaster {A} {R} {P}>
  <p:cSld><p:spTree>{GROUP_SPTREE_HEAD}</p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
  <p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4000"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="2400"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles>
</p:sldMaster>'''

PPTX_SLIDE_LAYOUT = XML_HEAD + f'''<p:sldLayout {A} {R} {P} type="blank" preserve="1">
  <p:cSld name="空白"><p:spTree>{GROUP_SPTREE_HEAD}</p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>'''

PPTX_NOTES_MASTER = XML_HEAD + f'''<p:notesMaster {A} {R} {P}>
  <p:cSld><p:spTree>{GROUP_SPTREE_HEAD}</p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:notesStyle><a:lvl1pPr><a:defRPr sz="1200"/></a:lvl1pPr></p:notesStyle>
</p:notesMaster>'''


def _pptx_paras(paras: list[str], sz: int = 2400) -> str:
    return "".join(
        f'<a:p><a:r><a:rPr lang="zh-CN" sz="{sz}"/><a:t>{txt}</a:t></a:r></a:p>' for txt in paras
    )


def _pptx_text_sp(sid: int, name: str, ph_type: str, x: int, y: int, cx: int, cy: int, paras, sz: int = 2400) -> str:
    if isinstance(paras, str):
        paras = [paras]
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{name}"/>'
        f'<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="{ph_type}"/></p:nvPr></p:nvSpPr>'
        f'<p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm></p:spPr>'
        f'<p:txBody><a:bodyPr/><a:lstStyle/>{_pptx_paras(paras, sz)}</p:txBody></p:sp>'
    )


def _pptx_slide(body_xml: str) -> str:
    return XML_HEAD + f'''<p:sld {A} {R} {P}>
  <p:cSld><p:spTree>{GROUP_SPTREE_HEAD}{body_xml}</p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>'''


def _pptx_table_xml(x: int, y: int, cx: int, cy: int) -> str:
    col_w = cx // 3
    rows = [
        ("区域", "营收(万元)", "同比"),
        ("华东", "428", "+18%"),
        ("华北", "356", "+9%"),
    ]
    grid = "".join(f'<a:gridCol w="{col_w}"/>' for _ in range(3))
    tr_xml = []
    for ri, row in enumerate(rows):
        tcs = []
        for cell in row:
            bold = ' b="1"' if ri == 0 else ""
            tcs.append(
                f'<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="l"/><a:r><a:rPr lang="zh-CN" sz="1400"{bold}/>'
                f'<a:t>{cell}</a:t></a:r></a:p></a:txBody><a:tcPr anchor="ctr"/></a:tc>'
            )
        tr_xml.append(f'<a:tr h="{cy // 3}">{"".join(tcs)}</a:tr>')
    return (
        f'<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="7" name="表格 1"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>'
        f'<p:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{cx}" cy="{cy}"/></p:xfrm>'
        f'<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">'
        f'<a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>{grid}</a:tblGrid>{"".join(tr_xml)}</a:tbl>'
        f'</a:graphicData></a:graphic></p:graphicFrame>'
    )


def build_pptx(path: Path, slides_override: list[str] | None = None):
    slide1 = _pptx_slide(
        _pptx_text_sp(2, "标题 1", "ctrTitle", 1524000, 1825625, 9144000, 1325563, "2026 年度业务回顾", 4000)
        + _pptx_text_sp(3, "副标题 2", "subTitle", 1524000, 3429000, 9144000, 635000, "市场部 · 2026 年 12 月", 2000)
    )
    pic = (
        '<p:pic><p:nvPicPr><p:cNvPr id="5" name="图片 1" descr="区域营收示意"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
        '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
        '<p:spPr><a:xfrm><a:off x="5943600" y="1600200"/><a:ext cx="5486400" cy="3086100"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
    )
    shape = (
        '<p:sp><p:nvSpPr><p:cNvPr id="6" name="装饰矩形"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
        '<p:spPr><a:xfrm><a:off x="457200" y="3886200"/><a:ext cx="1828800" cy="457200"/></a:xfrm>'
        '<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="DDEBF7"/></a:solidFill></p:spPr></p:sp>'
    )
    slide2 = _pptx_slide(
        _pptx_text_sp(2, "标题 1", "title", 457200, 228600, 11064240, 952500, "核心数据", 3600)
        + _pptx_text_sp(3, "内容占位符 2", "body", 457200, 1600200, 5029200, 1828800, ["营收同比增长 18%", "华东区贡献最大"], 2400)
        + pic
        + shape
        + _pptx_table_xml(457200, 4114800, 6400800, 1600200)
    )
    slide3 = _pptx_slide(
        _pptx_text_sp(2, "标题 1", "title", 457200, 228600, 11064240, 952500, "下一步计划", 3600)
        + _pptx_text_sp(3, "内容占位符 2", "body", 457200, 1600200, 11064240, 3200400, ["扩展华南渠道", "发布 Q1 新产品手册"], 2400)
    )
    slides = slides_override if slides_override is not None else [slide1, slide2, slide3]
    notes = XML_HEAD + f'''<p:notes {A} {R} {P}>
  <p:cSld><p:spTree>{GROUP_SPTREE_HEAD}
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="幻灯片图像占位符 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="3" name="备注占位符 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1200"/><a:t>演讲备注：强调华南渠道的投入节奏。</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:notes>'''

    n = len(slides)
    sld_ids = "".join(f'<p:sldId id="{255 + i}" r:id="rId{1 + i}"/>' for i in range(1, n + 1))
    pres_rels = ['<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>']
    for i in range(1, n + 1):
        pres_rels.append(f'<Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{i}.xml"/>')
    pres_rels.append(f'<Relationship Id="rId{n + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="notesMasters/notesMaster1.xml"/>')
    pres_rels.append(f'<Relationship Id="rId{n + 3}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>')

    presentation = XML_HEAD + f'''<p:presentation {A} {R} {P} saveSubsetFonts="1">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:notesMasterIdLst><p:notesMasterId r:id="rId{n + 2}"/></p:notesMasterIdLst>
  <p:sldIdLst>{sld_ids}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>'''

    ct_overrides = [
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
        '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
        '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
        '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
        '<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>',
    ]
    for i in range(1, n + 1):
        ct_overrides.append(f'<Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>')
    if n >= 3:
        ct_overrides.append('<Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>')
    content_types = XML_HEAD + (
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Default Extension="png" ContentType="image/png"/>'
        + "".join(ct_overrides)
        + "</Types>"
    )
    root_rels = XML_HEAD + (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>'
        "</Relationships>"
    )

    def rels(items):
        body = "".join(
            f'<Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{typ}" Target="{target}"/>'
            for rid, typ, target in items
        )
        return XML_HEAD + f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{body}</Relationships>'

    parts = {
        "[Content_Types].xml": content_types,
        "_rels/.rels": root_rels,
        "ppt/presentation.xml": presentation,
        "ppt/_rels/presentation.xml.rels": rels(
            [("rId1", "slideMaster", "slideMasters/slideMaster1.xml")]
            + [(f"rId{i + 1}", "slide", f"slides/slide{i}.xml") for i in range(1, n + 1)]
            + [(f"rId{n + 2}", "notesMaster", "notesMasters/notesMaster1.xml"),
               (f"rId{n + 3}", "theme", "theme/theme1.xml")]
        ),
        "ppt/slideMasters/slideMaster1.xml": PPTX_SLIDE_MASTER,
        "ppt/slideMasters/_rels/slideMaster1.xml.rels": rels([
            ("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"),
            ("rId2", "theme", "../theme/theme1.xml"),
        ]),
        "ppt/slideLayouts/slideLayout1.xml": PPTX_SLIDE_LAYOUT,
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels([
            ("rId1", "slideMaster", "../slideMasters/slideMaster1.xml"),
        ]),
        "ppt/theme/theme1.xml": PPTX_THEME,
        "ppt/notesMasters/notesMaster1.xml": PPTX_NOTES_MASTER,
        "ppt/notesMasters/_rels/notesMaster1.xml.rels": rels([
            ("rId1", "theme", "../theme/theme1.xml"),
        ]),
    }
    for i in range(1, n + 1):
        parts[f"ppt/slides/slide{i}.xml"] = slides[i - 1]
    # 各页关系：布局 + 第 2 页图片 + 第 3 页备注
    for i in range(1, n + 1):
        items = [("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")]
        if i == 2:
            items.append(("rId2", "image", "../media/image1.png"))
        if i == 3:
            items.append(("rId2", "notesSlide", "../notesSlides/notesSlide1.xml"))
        parts[f"ppt/slides/_rels/slide{i}.xml.rels"] = rels(items)
    if n >= 3:
        parts["ppt/notesSlides/notesSlide1.xml"] = notes
        parts["ppt/notesSlides/_rels/notesSlide1.xml.rels"] = rels([
            ("rId1", "notesMaster", "../notesMasters/notesMaster1.xml"),
            ("rId2", "slide", "../slides/slide3.xml"),
        ])
    parts["ppt/media/image1.png"] = PNG_1X1
    _write_zip(path, parts)
    return path


# ---------------------------------------------------------------------
# DOCX
# ---------------------------------------------------------------------

DOCX_STYLES = XML_HEAD + f'''<w:styles {W}>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/></w:style>
</w:styles>'''


def _w_p(text: str, style: str = "", extra_ppr: str = "", raw: str = "") -> str:
    ppr = ""
    if style or extra_ppr:
        ppr = f'<w:pPr>{f"<w:pStyle w:val=\"{style}\"/>" if style else ""}{extra_ppr}</w:pPr>'
    runs = raw if raw else f'<w:r><w:t xml:space="preserve">{text}</w:t></w:r>'
    return f"<w:p>{ppr}{runs}</w:p>"


def _w_tbl(rows: list[list[str]]) -> str:
    grid = "".join('<w:gridCol w:w="3000"/>' for _ in rows[0])
    trs = []
    for row in rows:
        tcs = "".join(
            f'<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>{cell}</w:t></w:r></w:p></w:tc>'
            for cell in row
        )
        trs.append(f"<w:tr>{tcs}</w:tr>")
    return (
        '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>'
        f"<w:tblGrid>{grid}</w:tblGrid>{''.join(trs)}</w:tbl>"
    )


def _w_image_par() -> str:
    return (
        '<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
        '<wp:extent cx="3048000" cy="1905000"/><wp:docPr id="1" name="图片 1" descr="区域营收示意"/>'
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        '<pic:nvPicPr><pic:cNvPr id="1" name="图片 1"/><pic:cNvPicPr/></pic:nvPicPr>'
        '<pic:blipFill><a:blip r:embed="rId5"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3048000" cy="1905000"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
        '</pic:pic></a:graphicData></a:graphic>'
        '</wp:inline></w:drawing></w:r></w:p>'
    )


def build_docx(path: Path, paragraphs: list[str] | None = None, with_furniture: bool = True):
    if paragraphs is None:
        rev_run = (
            '<w:r><w:t xml:space="preserve">已完成 </w:t></w:r>'
            '<w:del w:id="1" w:author="审稿人" w:date="2026-12-18T00:00:00Z"><w:r><w:delText>旧版</w:delText></w:r></w:del>'
            '<w:ins w:id="2" w:author="审稿人" w:date="2026-12-18T00:00:00Z"><w:r><w:t>新版</w:t></w:r></w:ins>'
            '<w:r><w:t xml:space="preserve"> 手册修订。</w:t></w:r>'
        )
        comment_runs = (
            '<w:commentRangeStart w:id="0"/><w:r><w:t>华东区营收 428 万元。</w:t></w:r>'
            '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>'
        )
        formula_run = (
            '<w:r><w:t xml:space="preserve">增长率公式：</w:t></w:r>'
            '<m:oMath><m:r><m:t>x</m:t></m:r><m:r><m:t>=</m:t></m:r><m:r><m:t>18%</m:t></m:r></m:oMath>'
        )
        body = "".join([
            _w_p("项目背景", "Heading1"),
            _w_p("本季度聚焦华东与华北渠道建设，整体营收同比增长 18%。"),
            _w_p("扩展华南渠道合作伙伴", extra_ppr="<w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr>"),
            _w_p("", raw=rev_run),
            _w_p("", raw=comment_runs),
            _w_p("", raw=formula_run),
            _w_image_par(),
            _w_p("渠道结构", "Heading2"),
            _w_tbl([["区域", "营收", "同比"], ["华东", "428", "+18%"], ["华北", "356", "+9%"]]),
            _w_p("实施计划", "Heading1"),
            _w_p("12 月完成渠道签约，1 月启动联合推广。"),
            _w_p("详细排期见附表。"),
        ])
    else:
        body = "".join(paragraphs)

    sect = (
        '<w:sectPr>'
        + ('<w:headerReference w:type="default" r:id="rId7"/>' if with_furniture else "")
        + ('<w:footerReference w:type="default" r:id="rId8"/>' if with_furniture else "")
        + '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>'
        '</w:sectPr>'
    )
    document = XML_HEAD + f'<w:document {W} {R} {A} {WP} {M}><w:body>{body}{sect}</w:body></w:document>'

    doc_rels = [
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
        '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>',
    ]
    if with_furniture:
        doc_rels += [
            '<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>',
            '<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>',
            '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>',
        ]

    def xml_root(tag: str, attrs: str, inner: str) -> str:
        return XML_HEAD + f'<{tag} {attrs}>{inner}</{tag}>'

    header = xml_root("w:hdr", W, _w_p("内部资料 · 市场部"))
    footer = xml_root("w:ftr", W, _w_p("仅供内部讨论"))
    comments = xml_root(
        "w:comments", W,
        '<w:comment w:id="0" w:author="审稿人" w:date="2026-12-18T00:00:00Z" w:initials="审">'
        "<w:p><w:r><w:t>请补充数据来源</w:t></w:r></w:p></w:comment>",
    )
    ct_parts = [
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
        '<Default Extension="xml" ContentType="application/xml"/>',
        '<Default Extension="png" ContentType="image/png"/>',
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    ]
    if with_furniture:
        ct_parts += [
            '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
            '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>',
            '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>',
        ]
    content_types = XML_HEAD + (
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' + "".join(ct_parts) + "</Types>"
    )
    root_rels = XML_HEAD + (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        "</Relationships>"
    )
    parts = {
        "[Content_Types].xml": content_types,
        "_rels/.rels": root_rels,
        "word/document.xml": document,
        "word/_rels/document.xml.rels": XML_HEAD + (
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + "".join(doc_rels) + "</Relationships>"
        ),
        "word/styles.xml": DOCX_STYLES,
        "word/media/image1.png": PNG_1X1,
    }
    if with_furniture:
        parts["word/header1.xml"] = header
        parts["word/footer1.xml"] = footer
        parts["word/comments.xml"] = comments
    _write_zip(path, parts)
    return path


def main() -> int:
    pptx = build_pptx(OUT_DIR / "demo-3pages.pptx")
    docx = build_docx(OUT_DIR / "demo.docx")
    print(f"[OK] {pptx.relative_to(ROOT)} ({pptx.stat().st_size} B)")
    print(f"[OK] {docx.relative_to(ROOT)} ({docx.stat().st_size} B)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
