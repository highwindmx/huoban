"""U7 导入断言：驱动 sidecar `import_document` 解析样例 pptx / docx 并校验映射与报告。

用法：python tools/check_import.py
断言：PPTX 页序/标题 h1/副标题 h2/正文 body/图片写入 extras_b64/静态表格首行表头/备注/形状降级/主题色；
     DOCX Heading 1 起新页/正文流重排/列表项「• 」/修订与批注与公式计数/图片/表格/页眉页脚 layout；
     无 Heading 1 时约 12 行自动分页；错误文件与超限 zip 成员返回 IMPORT_ERROR。
全部用临时目录生成额外样例，不污染项目。
"""

import base64
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SIDECAR = ROOT / "sidecar" / "main.py"
SAMPLES = ROOT / "examples" / "import-samples"
sys.path.insert(0, str(ROOT / "tools"))

from make_import_samples import build_docx, build_pptx  # noqa: E402


def call(params: dict) -> dict:
    req = {"id": 1, "method": "import_document", "params": params}
    proc = subprocess.run(
        [sys.executable, str(SIDECAR)],
        input=json.dumps(req, ensure_ascii=False) + "\n",
        capture_output=True, text=True, encoding="utf-8", timeout=120,
    )
    lines = [ln for ln in proc.stdout.splitlines() if ln.strip()]
    if not lines:
        return {"ok": False, "error": {"code": "NO_OUTPUT", "message": proc.stderr[-800:]}}
    return json.loads(lines[0])


def degraded_map(rep: dict) -> dict:
    return {d["type"]: d["count"] for d in rep.get("degraded", [])}


def check_structure(doc: dict, kind: str, checks: dict, prefix: str):
    man = doc.get("manifest", {})
    checks[f"{prefix} manifest 字段齐全"] = (
        man.get("format") == "hb" and man.get("format_version") == 1
        and len(str(man.get("doc_id", ""))) == 36
        and man.get("canvas") == "slide-16x9" and man.get("cache_format") == "json"
        and ("import-" + kind) in (man.get("capabilities") or [])
        and bool(man.get("title")) and bool(man.get("created_at"))
    )
    slides = doc.get("content", {}).get("slides", [])
    ok_blocks = True
    for s in slides:
        if not s.get("id") or not s.get("name") or "notes" not in s:
            ok_blocks = False
        for b in s.get("blocks", []):
            r = b.get("rect") or {}
            if not b.get("id") or b.get("layer") != "layout" or b.get("type") not in ("text", "image", "table"):
                ok_blocks = False
            if not all(isinstance(r.get(k), (int, float)) for k in ("x", "y", "w", "h")):
                ok_blocks = False
            elif r["x"] < 0 or r["y"] < 0 or r["w"] < 0.005 or r["h"] < 0.005 or r["x"] + r["w"] > 1.0001 or r["y"] + r["h"] > 1.0001:
                ok_blocks = False
    checks[f"{prefix} 幻灯片/块结构合法且 rect 归一化"] = ok_blocks and len(slides) >= 1
    checks[f"{prefix} annotations/sources 为合法空结构"] = (
        doc.get("annotations") == {"rules": []} and doc.get("sources") == {"sources": []}
    )


def main() -> int:
    checks = {}
    td = Path(tempfile.mkdtemp(prefix="huoban_import_"))

    # ------------------------------------------------------------ PPTX 样例
    pptx_path = SAMPLES / "demo-3pages.pptx"
    if not pptx_path.exists():
        build_pptx(pptx_path)
    resp = call({"path": str(pptx_path), "kind": "pptx"})
    checks["pptx 导入 ok"] = resp.get("ok") is True
    if resp.get("ok"):
        res = resp["result"]
        doc, rep = res["doc"], res["report"]
        checks["pptx 报告基础字段"] = (
            rep.get("ok") is True and rep.get("kind") == "pptx" and rep.get("file") == "demo-3pages.pptx"
            and rep.get("pages") == 3 and rep.get("truncated") is False and rep.get("warnings") == []
        )
        checks["pptx counts：文本6/图片1/表格1/备注1"] = rep.get("counts") == {
            "text": 6, "image": 1, "table": 1, "notes": 1,
        }
        checks["pptx 降级：形状 × 1"] = degraded_map(rep) == {"形状": 1}
        check_structure(doc, "pptx", checks, "pptx")
        slides = doc["content"]["slides"]
        checks["pptx 页序与页名取标题"] = [s["name"] for s in slides] == ["2026 年度业务回顾", "核心数据", "下一步计划"]
        checks["pptx 标题/副标题样式 h1/h2"] = (
            [b["content"]["style"] for b in slides[0]["blocks"]] == ["h1", "h2"]
            and slides[0]["blocks"][1]["content"]["text"] == "市场部 · 2026 年 12 月"
        )
        s2 = slides[1]["blocks"]
        checks["pptx 第2页块类型 text/text/image/table"] = [b["type"] for b in s2] == ["text", "text", "image", "table"]
        checks["pptx 多段文本按段落合并换行"] = s2[1]["content"]["text"] == "营收同比增长 18%\n华东区贡献最大"
        img = s2[2]["content"]
        extras = doc.get("extras_b64") or {}
        png = base64.b64decode(extras.get(img["asset"], ""))
        checks["pptx 图片写入 extras_b64 且为 PNG"] = (
            img["asset"] == "assets/import_1.png" and list(extras.keys()) == ["assets/import_1.png"]
            and png.startswith(b"\x89PNG\r\n\x1a\n") and img.get("alt") == "区域营收示意"
        )
        tbl = s2[3]["content"]
        checks["pptx 表格 static + 首行表头 3 列 + 2 数据行"] = (
            tbl.get("mode") == "static" and [c["title"] for c in tbl["columns"]] == ["区域", "营收(万元)", "同比"]
            and [c["type"] for c in tbl["columns"]] == ["text", "number", "number"]
            and tbl["rows"] == [{"c0": "华东", "c1": "428", "c2": "+18%"}, {"c0": "华北", "c1": "356", "c2": "+9%"}]
            and tbl.get("show_header") is True
        )
        checks["pptx 备注进入 slide.notes"] = slides[2]["notes"] == "演讲备注：强调华南渠道的投入节奏。" and slides[1]["notes"] == ""
        pal = (doc.get("layout") or {}).get("theme", {}).get("palette", {})
        checks["pptx 主题主色映射 layout.theme.palette"] = (
            pal.get("primary") == "#2563EB" and pal.get("text") == "#1F2937"
            and len(pal.get("series") or []) == 6
        )
        # 同一样例的页面顺序必须来自 sldIdLst（改写 sldIdLst 倒序应反映到结果）
        # 这里用生成器另建一个「单页」pptx 验证页数=1 且标题页占位符为空时页名回退
    # 4:3 画布 → 提示已按 16:9 适配（用最小合成包：把 sldSz 改成 4:3）
    src4x3 = td / "four-by-three.pptx"
    with zipfile.ZipFile(pptx_path) as zin, zipfile.ZipFile(src4x3, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == "ppt/presentation.xml":
                data = data.replace(b'cx="12192000" cy="6858000"', b'cx="9144000" cy="6858000"')
            zout.writestr(item, data)
    r4 = call({"path": str(src4x3), "kind": "pptx"})
    checks["pptx 非 16:9 适配并给出提示"] = (
        r4.get("ok") is True and any("16:9" in w for w in r4["result"]["report"]["warnings"])
        and r4["result"]["doc"]["content"]["slides"][0]["blocks"][0]["rect"]["w"] < 0.78
    )

    # ------------------------------------------------------------ DOCX 样例
    docx_path = SAMPLES / "demo.docx"
    if not docx_path.exists():
        build_docx(docx_path)
    resp = call({"path": str(docx_path), "kind": "docx"})
    checks["docx 导入 ok"] = resp.get("ok") is True
    if resp.get("ok"):
        res = resp["result"]
        doc, rep = res["doc"], res["report"]
        checks["docx 报告基础字段"] = (
            rep.get("ok") is True and rep.get("kind") == "docx" and rep.get("file") == "demo.docx"
            and rep.get("pages") == len(doc["content"]["slides"]) and rep.get("truncated") is False
        )
        checks["docx counts：文本10/图片1/表格1"] = (
            rep.get("counts", {}).get("text") == 10 and rep.get("counts", {}).get("image") == 1
            and rep.get("counts", {}).get("table") == 1
        )
        checks["docx 降级：批注1/修订2/公式1"] = degraded_map(rep) == {"批注": 1, "修订": 2, "公式": 1}
        checks["docx 提示非保真"] = any("内容流重排" in w for w in rep.get("warnings", []))
        check_structure(doc, "docx", checks, "docx")
        slides = doc["content"]["slides"]
        checks["docx Heading 1 起新页且页名取标题"] = (
            slides[0]["name"] == "项目背景" and slides[-1]["name"] == "实施计划"
            and slides[0]["blocks"][0]["content"] == {"text": "项目背景", "style": "h1"}
            and slides[-1]["blocks"][0]["content"] == {"text": "实施计划", "style": "h1"}
        )
        all_blocks = [b for s in slides for b in s["blocks"]]
        texts = [b["content"]["text"] for b in all_blocks if b["type"] == "text"]
        joined = "\n".join(texts)
        checks["docx 修订丢弃删除文本、保留插入文本"] = ("旧版" not in joined) and ("已完成 新版 手册修订。" in texts)
        checks["docx 批注文字不进入正文"] = "请补充数据来源" not in joined and "华东区营收 428 万元。" in texts
        checks["docx 公式被跳过仅保留前导文本"] = "增长率公式：" in texts and "18%" not in "\n".join(
            t for t in texts if t.startswith("增长率公式")
        )
        checks["docx 列表段落前缀「• 」"] = "• 扩展华南渠道合作伙伴" in texts
        checks["docx Heading 2 → h2"] = any(b["type"] == "text" and b["content"].get("style") == "h2"
                                              and b["content"].get("text") == "渠道结构" for b in all_blocks)
        imgs = [b for b in all_blocks if b["type"] == "image"]
        checks["docx 图片进入 extras_b64 且居中 60% 宽"] = (
            len(imgs) == 1 and imgs[0]["content"]["asset"] == "assets/import_1.png"
            and abs(imgs[0]["rect"]["w"] - 0.6) < 1e-6 and abs(imgs[0]["rect"]["x"] - 0.2) < 1e-6
            and base64.b64decode(doc["extras_b64"]["assets/import_1.png"]).startswith(b"\x89PNG")
        )
        tbls = [b for b in all_blocks if b["type"] == "table"]
        checks["docx 表格 static 首行表头"] = (
            len(tbls) == 1 and tbls[0]["content"]["mode"] == "static"
            and [c["title"] for c in tbls[0]["content"]["columns"]] == ["区域", "营收", "同比"]
            and len(tbls[0]["content"]["rows"]) == 2
        )
        lay = doc.get("layout") or {}
        checks["docx 页眉页脚进入 layout 默认值"] = (
            lay.get("header", {}).get("text") == "内部资料 · 市场部"
            and lay.get("header", {}).get("show_page") is False
            and lay.get("footer", {}).get("text") == "仅供内部讨论"
        )
        # 块自上而下不重叠（同一页内 y 单调递增）
        mono = True
        for s in slides:
            prev_end = 0.0
            for b in s["blocks"]:
                if b["rect"]["y"] < prev_end - 1e-6:
                    mono = False
                prev_end = b["rect"]["y"] + b["rect"]["h"]
        checks["docx 页内块自上而下堆叠不重叠"] = mono

    # ------------------------------------------------------------ 无 Heading 1 自动分页
    auto_short = td / "auto-short.docx"
    build_docx(auto_short, paragraphs=[
        '<w:p><w:r><w:t>第一段纯正文。</w:t></w:r></w:p>',
        '<w:p><w:r><w:t>第二段纯正文。</w:t></w:r></w:p>',
    ], with_furniture=False)
    rs = call({"path": str(auto_short), "kind": "docx"})
    checks["docx 无 H1 短文 → 1 页并提示自动分页"] = (
        rs.get("ok") is True and rs["result"]["report"]["pages"] == 1
        and any("12 行" in w for w in rs["result"]["report"]["warnings"])
        and rs["result"]["doc"]["content"]["slides"][0]["name"] == "第 1 页"
        and "header" not in (rs["result"]["doc"].get("layout") or {})
    )
    auto_long = td / "auto-long.docx"
    paras = [f'<w:p><w:r><w:t>第 {i} 段正文，用于验证约 12 行自动分页。</w:t></w:r></w:p>' for i in range(1, 31)]
    build_docx(auto_long, paragraphs=paras, with_furniture=False)
    rl = call({"path": str(auto_long), "kind": "docx"})
    checks["docx 无 H1 长文 → 自动分页（≥2 页，每页 ≤12 行估）"] = (
        rl.get("ok") is True and 2 <= rl["result"]["report"]["pages"] <= 5
        and all(len([b for b in s["blocks"] if b["type"] == "text"]) <= 12 for s in rl["result"]["doc"]["content"]["slides"])
    )

    # ------------------------------------------------------------ 错误处理
    r_missing = call({"path": str(td / "不存在.pptx"), "kind": "pptx"})
    checks["不存在文件 → IMPORT_ERROR"] = (
        r_missing.get("ok") is False and r_missing.get("error", {}).get("code") == "IMPORT_ERROR"
        and "不存在" in r_missing.get("error", {}).get("message", "")
    )
    fake = td / "fake.pptx"
    fake.write_text("这不是 zip 也不是 pptx", encoding="utf-8")
    r_fake = call({"path": str(fake), "kind": "pptx"})
    checks["非 zip 文件 → IMPORT_ERROR 提示"] = (
        r_fake.get("ok") is False and r_fake.get("error", {}).get("code") == "IMPORT_ERROR"
        and "Office" in r_fake.get("error", {}).get("message", "")
    )
    r_kind = call({"path": str(docx_path), "kind": "pdf"})
    checks["不支持的 kind → IMPORT_ERROR"] = (
        r_kind.get("ok") is False and r_kind.get("error", {}).get("code") == "IMPORT_ERROR"
    )
    # zip 炸弹防护：单成员声明解压 41 MB（实际高度压缩）
    bomb = td / "bomb.pptx"
    with zipfile.ZipFile(pptx_path) as zin, zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == "ppt/theme/theme1.xml":
                data = b"\x20" * (41 * 1024 * 1024)
            zout.writestr(item, data)
    r_bomb = call({"path": str(bomb), "kind": "pptx"})
    checks["单成员 >40MB → IMPORT_ERROR 拒绝"] = (
        r_bomb.get("ok") is False and r_bomb.get("error", {}).get("code") == "IMPORT_ERROR"
        and "40 MB" in r_bomb.get("error", {}).get("message", "")
    )

    print("=== U7 导入（PPTX / DOCX）断言 ===")
    for k, v in checks.items():
        print(f"  [{'PASS' if v else 'FAIL'}] {k}")
    ok_all = all(checks.values())
    print(f"\n共 {len(checks)} 项；结论: {'PASS' if ok_all else 'FAIL'}")
    for f in td.glob("*"):
        f.unlink(missing_ok=True)
    td.rmdir()
    if not ok_all:
        sys.exit(1)
    return 0


if __name__ == "__main__":
    main()
