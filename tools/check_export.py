"""P7 导出断言：驱动 sidecar export_pptx 生成 .pptx 并做包结构校验。

用法：python tools/check_export.py
断言：文件可生成；zip 条目齐全（presentation / 母版 / 版式 / 主题 / slides / notesSlides / media）；
     每个 XML 良构；关系目标都存在；中文文本、参考文献、备注、图片字节都在包里；
     图片去重；若本机可 import python-pptx 再用它打开做二次校验（不可用则跳过）。
全部用临时目录，不污染项目。
"""

import base64
import json
import posixpath
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SIDECAR = ROOT / "sidecar" / "main.py"

PNG_1X1 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


def run_text(runs, align="l", **kw):
    return {"align": align, "runs": runs, **kw}


MODEL = {
    "title": "销售数据速览",
    "slides": [
        {
            "notes": "演讲者备注：本页强调区域营收排名。\n第二行备注。",
            "blocks": [
                {"kind": "text", "rect": {"x": 0.05, "y": 0.02, "w": 0.68, "h": 0.05},
                 "anchor": "ctr", "paragraphs": [run_text([{"text": "销售周报 · 销售数据速览", "fontPx": 24, "color": "#57606A"}])]},
                {"kind": "text", "rect": {"x": 0.73, "y": 0.02, "w": 0.22, "h": 0.05},
                 "anchor": "ctr", "paragraphs": [run_text([{"text": "第 1 / 2 页", "fontPx": 24, "color": "57606A"}], "ctr")]},
                {"kind": "rect", "rect": {"x": 0.05, "y": 0.066, "w": 0.9, "h": 0.003}, "fill": "D0D7DE"},
                {"kind": "text", "rect": {"x": 0.05, "y": 0.09, "w": 0.9, "h": 0.1},
                 "anchor": "ctr", "paragraphs": [run_text([{"text": "各区域年度营收", "fontPx": 76, "bold": True, "color": "24292F"}])]},
                {"kind": "image", "rect": {"x": 0.08, "y": 0.2, "w": 0.84, "h": 0.55},
                 "data": PNG_1X1, "ext": "png", "alt": "各区域年度营收"},
                {"kind": "text", "rect": {"x": 0.08, "y": 0.76, "w": 0.84, "h": 0.05},
                 "anchor": "ctr", "paragraphs": [run_text([
                     {"text": "图 1", "fontPx": 26, "bold": True, "color": "24292F"},
                     {"text": "  各区域年度营收（单位：万元）", "fontPx": 26, "color": "57606A"},
                 ], "ctr")]},
                # U3：表格块（含 cell 高亮、标签、截断表尾）
                {"kind": "text", "rect": {"x": 0.55, "y": 0.3, "w": 0.4, "h": 0.05},
                 "anchor": "b", "paragraphs": [run_text([{"text": "区域明细", "fontPx": 30, "bold": True, "color": "24292F"}])]},
                {"kind": "table", "rect": {"x": 0.55, "y": 0.36, "w": 0.4, "h": 0.3},
                 "columns": [{"key": "region", "title": "区域", "type": "text"},
                             {"key": "revenue", "title": "营收", "type": "number"}],
                 "rows": [
                     [{"text": "华东", "num": False, "fill": "rgba(255, 209, 102, 0.34)", "tag": "▲ 峰值"},
                      {"text": "428", "num": True, "fill": "rgba(255, 209, 102, 0.34)", "tag": ""}],
                     [{"text": "华北", "num": False, "fill": "", "tag": ""},
                      {"text": "356", "num": True, "fill": "", "tag": ""}],
                 ],
                 "showHeader": True, "zebra": True, "density": "normal",
                 "totalRows": 10, "truncated": True, "shownRows": 2},
            ],
        },
        {
            "notes": "",
            "blocks": [
                {"kind": "text", "rect": {"x": 0.05, "y": 0.05, "w": 0.9, "h": 0.1},
                 "anchor": "ctr", "paragraphs": [run_text([{"text": "结论", "fontPx": 76, "bold": True}])]},
                {"kind": "image", "rect": {"x": 0.1, "y": 0.3, "w": 0.3, "h": 0.3},
                 "data": PNG_1X1, "ext": "png", "alt": "复用图"},
                {"kind": "text", "rect": {"x": 0.05, "y": 0.7, "w": 0.9, "h": 0.2},
                 "anchor": "t", "paragraphs": [
                     run_text([{"text": "参考文献", "fontPx": 26, "bold": True, "color": "57606A"}]),
                     run_text([{"text": "[1] 公司财务部. 2026 年度销售汇总报表. 2026.", "fontPx": 21}], spaceBeforePt=4, lineSpacingPct=150),
                     run_text([{"text": "[2] 中国商业联合会. 零售行业年度分析报告. 2025.", "fontPx": 21}], lineSpacingPct=150),
                 ]},
            ],
        },
    ],
}


def resolve_target(base_part: str, target: str) -> str:
    base_dir = posixpath.dirname(base_part)  # e.g. ppt/slides/_rels -> ppt/slides? rels file path given separately
    return posixpath.normpath(posixpath.join(posixpath.dirname(base_part), target))


def main():
    td = Path(tempfile.mkdtemp(prefix="huoban_p7_"))
    out = td / "export_test.pptx"
    req = {"id": 1, "method": "export_pptx", "params": {"path": str(out), "model": MODEL}}
    proc = subprocess.run(
        [sys.executable, str(SIDECAR)],
        input=json.dumps(req, ensure_ascii=False) + "\n",
        capture_output=True, text=True, timeout=60,
    )
    line = [l for l in proc.stdout.splitlines() if l.strip()]
    resp = json.loads(line[0]) if line else {"ok": False, "error": {"message": proc.stderr[-800:]}}
    checks = {}
    checks["sidecar export_pptx ok"] = resp.get("ok") is True
    if resp.get("ok"):
        res = resp.get("result", {})
        checks["返回 slides=2 notes=1 media=1"] = res.get("slides") == 2 and res.get("notes") == 1 and res.get("media") == 1
    checks["文件存在且非空"] = out.exists() and out.stat().st_size > 2000

    z = zipfile.ZipFile(out)
    names = set(z.namelist())
    checks["zip 包含必需部件"] = {
        "[Content_Types].xml", "_rels/.rels", "docProps/core.xml", "docProps/app.xml",
        "ppt/presentation.xml", "ppt/_rels/presentation.xml.rels", "ppt/theme/theme1.xml",
        "ppt/slideMasters/slideMaster1.xml", "ppt/slideLayouts/slideLayout1.xml",
        "ppt/slides/slide1.xml", "ppt/slides/slide2.xml",
        "ppt/slides/_rels/slide1.xml.rels", "ppt/slides/_rels/slide2.xml.rels",
        "ppt/notesMasters/notesMaster1.xml", "ppt/notesSlides/notesSlide1.xml",
        "ppt/notesSlides/_rels/notesSlide1.xml.rels", "ppt/media/image1.png",
    }.issubset(names)
    checks["无 notesSlide2（第2页无备注）"] = "ppt/notesSlides/notesSlide2.xml" not in names

    # 所有 XML 良构
    bad_xml = []
    for n in names:
        if n.endswith(".xml") or n.endswith(".rels"):
            try:
                ET.fromstring(z.read(n))
            except ET.ParseError as e:
                bad_xml.append(f"{n}: {e}")
    checks["全部 XML 良构"] = not bad_xml

    # 关系目标都存在
    missing_rel = []
    for n in names:
        if not n.endswith(".rels"):
            continue
        # _rels/x.rels 对应 x（或包根的 .rels 对应包根）
        target_part = n.replace("_rels/", "").removesuffix(".rels")
        base_dir = posixpath.dirname(target_part)
        root = ET.fromstring(z.read(n))
        for rel in root:
            tgt = rel.get("Target", "")
            if rel.get("TargetMode") == "External":
                continue
            resolved = posixpath.normpath(posixpath.join(base_dir, tgt))
            if resolved not in names:
                missing_rel.append(f"{n} -> {tgt}")
    checks["关系目标均存在"] = not missing_rel

    s1 = z.read("ppt/slides/slide1.xml").decode("utf-8")
    s2 = z.read("ppt/slides/slide2.xml").decode("utf-8")
    notes1 = z.read("ppt/notesSlides/notesSlide1.xml").decode("utf-8")
    pres = z.read("ppt/presentation.xml").decode("utf-8")
    ct = z.read("[Content_Types].xml").decode("utf-8")
    checks["第1页含中文标题与运行文本"] = "各区域年度营收" in s1 and "销售数据速览" in s1
    checks["第1页含图题两段 run"] = "图 1" in s1 and "各区域年度营收（单位：万元）" in s1
    checks["第2页含参考文献两条"] = "[1] 公司财务部. 2026 年度销售汇总报表. 2026." in s2 and "[2] 中国商业联合会. 零售行业年度分析报告. 2025." in s2
    checks["备注页写入两行备注"] = "本页强调区域营收排名" in notes1 and "第二行备注" in notes1
    checks["slide1 引用备注页关系"] = "relationships/notesSlide" in z.read("ppt/slides/_rels/slide1.xml.rels").decode()
    checks["presentation 2 张幻灯片 + 16:9 尺寸"] = pres.count("<p:sldId ") == 2 and 'cx="12192000"' in pres and 'cy="6858000"' in pres
    checks["字体字号写入(76px→38pt)"] = 'sz="3800"' in s1 and 'Microsoft YaHei' in s1
    checks["内容类型覆盖各页与备注"] = ct.count("presentationml.slide+xml") == 2 and ct.count("notesSlide+xml") == 1 and 'Extension="png"' in ct
    checks["媒体字节一致"] = z.read("ppt/media/image1.png") == base64.b64decode(PNG_1X1)
    # U3：表格导出（a:tbl）
    checks["表格写入 a:tbl 与标题"] = "<a:tbl>" in s1 and "<a:gridCol" in s1 and "区域明细" in s1
    checks["表格表头/数值单元格/截断表尾合并"] = (
        "区域" in s1 and "营收" in s1 and "428" in s1
        and "共 10 行，仅展示前 2 行" in s1 and 'gridSpan="2"' in s1 and 'hMerge="1"' in s1
    )
    checks["cell 高亮底色(rgba→RGB)与标签写入单元格"] = "FFEFCB" in s1 and "峰值" in s1
    checks["表格样式(表头底纹/斑马/密度字号)"] = 'val="F3F4F6"' in s1 and 'val="F8F9FA"' in s1 and 'sz="1000"' in s1

    # 可选：python-pptx 打开校验
    pptx_opened = None
    try:
        import pptx  # type: ignore
        prs = pptx.Presentation(str(out))
        texts = "\n".join(
            sh.text_frame.text
            for sl in prs.slides
            for sh in sl.shapes
            if getattr(sh, "has_text_frame", False) and sh.has_text_frame
        )
        n_notes = prs.slides[0].notes_slide.notes_text_frame.text if prs.slides[0].has_notes_slide else ""
        pptx_opened = (len(prs.slides) == 2 and "各区域年度营收" in texts and "本页强调区域营收排名" in n_notes)
    except ImportError:
        pptx_opened = None

    print("=== P7 导出（PPTX）断言 ===")
    for k, v in checks.items():
        print(f"  [{'PASS' if v else 'FAIL'}] {k}")
    if pptx_opened is not None:
        print(f"  [{'PASS' if pptx_opened else 'FAIL'}] python-pptx 可打开并读出文本/备注")
        checks["python-pptx"] = pptx_opened
    else:
        print("  [SKIP] python-pptx 未安装，跳过二次打开校验")
    if bad_xml:
        print("XML 错误:", bad_xml[:5])
    if missing_rel:
        print("关系缺失:", missing_rel[:5])
    ok_all = all(checks.values())
    print("\n结论:", "PASS" if ok_all else "FAIL")
    z.close()
    for p in td.iterdir():
        p.unlink(missing_ok=True)
    td.rmdir()
    if not ok_all:
        sys.exit(1)


if __name__ == "__main__":
    main()
