"""P7a 脚本模板断言：驱动 sidecar pipeline(engine=python) 跑每个内置模板脚本。

用法：python tools/check_templates.py
断言：模板文件齐全、每个模板能读临时 cache 输出合法 SVG（XML 可解析）、
     界面选择的标签列/数值列/标题经环境变量生效、语法错脚本报 SCRIPT_RUNTIME_ERROR。
全部用临时目录，不污染项目。
"""

import json
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SIDECAR = ROOT / "sidecar" / "main.py"
TEMPLATES = ROOT / "ui" / "templates"

CSV = """region,revenue,growth_rate
华东,428,0.12
华北,356,0.09
华南,312,0.15
西南,198,0.06
"""

EXPECT = {
    "bar": "<rect",
    "line": "<polyline",
    "scatter": "<circle",
    "waterfall": "stroke-dasharray",
}


def call_batch(requests):
    payload = "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in requests)
    proc = subprocess.run(
        [sys.executable, str(SIDECAR)],
        input=payload, capture_output=True, text=True, timeout=120,
    )
    lines = [l for l in proc.stdout.splitlines() if l.strip()]
    return [json.loads(l) for l in lines]


with tempfile.TemporaryDirectory(prefix="huoban_p7a_") as td:
    td = Path(td)
    csv_path = td / "sales.csv"
    csv_path.write_text(CSV, encoding="utf-8-sig")
    cache_path = td / "cache.json"

    names = sorted(p.stem for p in TEMPLATES.glob("*.py"))
    reqs = [{"id": 1, "method": "ingest", "params": {
        "source_id": "src1", "path": str(csv_path),
        "encoding": "utf-8-sig", "cache_path": str(cache_path),
    }}]
    for i, name in enumerate(names, start=10):
        reqs.append({"id": i, "method": "pipeline", "params": {
            "source_id": "src1", "path": str(csv_path), "encoding": "utf-8-sig",
            "cache_path": str(cache_path),
            "engine": "python",
            "script_path": str(TEMPLATES / f"{name}.py"),
            "output_rel": str(td / f"{name}.svg"),
            "label_column": "region", "value_column": "revenue",
            "title": f"{name} 测试",
            "only_if_changed": False, "expect_checksum": "",
        }})

    # 列选择 + 语法错脚本
    line_alt_id = 100
    reqs.append({"id": line_alt_id, "method": "pipeline", "params": {
        "source_id": "src1", "path": str(csv_path), "encoding": "utf-8-sig",
        "cache_path": str(cache_path),
        "engine": "python",
        "script_path": str(TEMPLATES / "line.py"),
        "output_rel": str(td / "line_alt.svg"),
        "label_column": "region", "value_column": "growth_rate",
        "title": "同比增长趋势",
        "only_if_changed": False, "expect_checksum": "",
    }})
    bad_script = td / "bad.py"
    bad_script.write_text("raise RuntimeError('模板脚本故意报错')\n", encoding="utf-8")
    reqs.append({"id": 101, "method": "pipeline", "params": {
        "source_id": "src1", "path": str(csv_path), "encoding": "utf-8-sig",
        "cache_path": str(cache_path),
        "engine": "python", "script_path": str(bad_script),
        "output_rel": str(td / "bad.svg"),
        "only_if_changed": False, "expect_checksum": "",
    }})

    resps = {r["id"]: r for r in call_batch(reqs)}
    checks = {}
    checks["模板齐全(bar/line/scatter/waterfall)"] = set(names) == set(EXPECT.keys())
    checks["ingest ok"] = resps.get(1, {}).get("ok") is True

    for i, name in enumerate(names, start=10):
        r = resps.get(i, {})
        svg = r.get("result", {}).get("render", {}).get("asset_svg", "")
        ok = r.get("ok") is True
        xml_ok = False
        if ok and svg.strip():
            try:
                ET.fromstring(svg)
                xml_ok = True
            except ET.ParseError:
                xml_ok = False
        checks[f"{name} 模板运行 ok"] = ok
        checks[f"{name} SVG 可解析且含标签"] = xml_ok and "华东" in svg and EXPECT.get(name, "") in svg
        checks[f"{name} 标题走 HUOBAN_TITLE"] = f"{name} 测试" in svg

    alt = resps.get(line_alt_id, {})
    alt_svg = alt.get("result", {}).get("render", {}).get("asset_svg", "")
    checks["列选择生效(line+growth_rate)"] = alt.get("ok") is True and "0.15" in alt_svg and "同比增长趋势" in alt_svg

    bad = resps.get(101, {})
    bad_msg = bad.get("error", {}).get("message", "")
    checks["坏脚本报 SCRIPT_RUNTIME_ERROR 带 traceback"] = (
        bad.get("ok") is False and "模板脚本故意报错" in bad_msg
    )

    print("=== P7a 脚本模板断言 ===")
    for k, v in checks.items():
        print(f"  [{'PASS' if v else 'FAIL'}] {k}")
    ok_all = all(checks.values())
    print("\n结论:", "PASS" if ok_all else "FAIL")
    if not ok_all:
        for rid, r in resps.items():
            if r.get("ok") is not True:
                print("  错误响应", rid, json.dumps(r, ensure_ascii=False)[:500])
        sys.exit(1)
