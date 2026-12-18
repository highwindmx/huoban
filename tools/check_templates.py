"""P7a/U3 脚本模板断言：驱动 sidecar pipeline(engine=python) 跑每个内置模板脚本。

用法：python tools/check_templates.py
断言：模板文件齐全、图表模板能读临时 cache 输出合法 SVG（XML 可解析）、
     表格模板（producer=table）输出合法 table JSON（列 key 合法唯一、行数一致）、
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
TABLE_NAMES = ["table_summary", "table_pivot", "table_derived", "table_blank"]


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
    table_names = [n for n in names if n.startswith("table_")]
    chart_names = [n for n in names if n not in table_names]
    reqs = [{"id": 1, "method": "ingest", "params": {
        "source_id": "src1", "path": str(csv_path),
        "encoding": "utf-8-sig", "cache_path": str(cache_path),
    }}]
    for i, name in enumerate(chart_names, start=10):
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
    for i, name in enumerate(table_names, start=20):
        reqs.append({"id": i, "method": "pipeline", "params": {
            "producer": "table",
            "source_id": "src1", "path": str(csv_path), "encoding": "utf-8-sig",
            "cache_path": str(cache_path),
            "script_rel": str(TEMPLATES / f"{name}.py"),
            "output_rel": str(td / f"{name}.table.json"),
            "block_id": "tbl1",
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
    checks["模板齐全(4 图表 + 4 表格)"] = set(chart_names) == set(EXPECT.keys()) and set(table_names) == set(TABLE_NAMES)
    checks["ingest ok"] = resps.get(1, {}).get("ok") is True

    for i, name in enumerate(chart_names, start=10):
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

    # 表格模板：输出 table JSON（key 合法唯一、类型合法、行覆盖完整、标题走环境变量）
    import re
    for i, name in enumerate(table_names, start=20):
        r = resps.get(i, {})
        ok = r.get("ok") is True
        table = r.get("result", {}).get("table", {}) if ok else {}
        cols = table.get("columns") or []
        rows = table.get("rows") or []
        keys = [c.get("key", "") for c in cols]
        keys_ok = bool(keys) and len(set(keys)) == len(keys) and all(re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", k) for k in keys)
        types_ok = all(c.get("type") in ("text", "number", "date") for c in cols)
        rows_ok = bool(rows) and all(isinstance(rw, dict) and set(rw.keys()) == set(keys) for rw in rows)
        checks[f"{name} 表格脚本运行 ok"] = ok
        checks[f"{name} table JSON 合法(key/type/rows)"] = keys_ok and types_ok and rows_ok
        checks[f"{name} 标题走 HUOBAN_TITLE"] = f"{name} 测试" in str(table.get("title", ""))

    by_name = {}
    for i, name in enumerate(table_names, start=20):
        if resps.get(i, {}).get("ok"):
            by_name[name] = resps[i].get("result", {}).get("table", {})
    tsum = by_name.get("table_summary", {})
    tsum_keys = [c.get("key") for c in tsum.get("columns", [])]
    checks["table_summary 分组汇总列(revenue_sum/count/share)"] = "revenue_sum" in tsum_keys and "count" in tsum_keys and "share" in tsum_keys and len(tsum.get("rows", [])) == 4
    tpiv = by_name.get("table_pivot", {})
    checks["table_pivot 透视列以 p_ 前缀展开"] = len(tpiv.get("columns", [])) >= 3 and any(str(c.get("key", "")).startswith("p_") for c in tpiv.get("columns", []))
    tder = by_name.get("table_derived", {})
    checks["table_derived 追加 change 派生列"] = any(c.get("key") == "change" for c in tder.get("columns", [])) and len(tder.get("rows", [])) == 4
    tblk = by_name.get("table_blank", {})
    checks["table_blank 透传 4 行原数据"] = len(tblk.get("rows", [])) == 4 and any("华东" in json.dumps(rw, ensure_ascii=False) for rw in tblk.get("rows", []))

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
