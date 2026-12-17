"""P3 数据管线断言：直接驱动 sidecar 走 ingest → data_view → render 全链路。

用法：python tools/check_pipeline.py
断言：三方法 ok、schema 推断正确、sha256 有值、data_view 行数正确、
      render 产出合法 SVG（含 <svg 与数据标签）。全部用临时目录，不污染项目。
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SIDECAR = ROOT / "sidecar" / "main.py"

CSV = """region,revenue,growth_rate
华东,428,0.12
华北,356,0.09
华南,312,0.15
西南,198,0.06
"""


def call_batch(requests):
    """一次进程发多个请求，逐行读响应。"""
    payload = "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in requests)
    proc = subprocess.run(
        [sys.executable, str(SIDECAR)],
        input=payload, capture_output=True, text=True, timeout=90,
    )
    lines = [l for l in proc.stdout.splitlines() if l.strip()]
    return [json.loads(l) for l in lines]


with tempfile.TemporaryDirectory(prefix="huoban_p3_") as td:
    td = Path(td)
    csv_path = td / "sales.csv"
    csv_path.write_text(CSV, encoding="utf-8-sig")
    cache_path = td / "cache" / "src1.json"

    reqs = [
        {"id": 1, "method": "ingest", "params": {
            "source_id": "src1", "path": str(csv_path),
            "encoding": "utf-8-sig", "cache_path": str(cache_path),
        }},
        {"id": 2, "method": "data_view", "params": {"cache_path": str(cache_path)}},
        {"id": 3, "method": "render", "params": {
            "engine": "svg-native", "chart_type": "bar",
            "cache_path": str(cache_path),
            "label_column": "region", "value_column": "revenue",
            "width": 1600, "height": 900, "title": "区域营收",
        }},
        {"id": 4, "method": "render", "params": {
            "engine": "svg-native", "chart_type": "line",
            "cache_path": str(cache_path),
            "label_column": "region", "value_column": "growth_rate",
            "width": 1600, "height": 900,
        }},
    ]

    resps = call_batch(reqs)
    by_id = {r["id"]: r for r in resps}

    checks = {}
    ing = by_id.get(1, {})
    checks["ingest ok"] = ing.get("ok") is True
    schema = ing.get("result", {}).get("schema", [])
    checks["schema 3列"] = len(schema) == 3
    checks["类型推断 revenue=float"] = any(
        s["name"] == "revenue" and s["type"] == "float" for s in schema)
    checksum = ing.get("result", {}).get("checksum_sha256", "")
    checks["sha256 有效"] = len(checksum) == 64

    dv = by_id.get(2, {})
    checks["data_view ok"] = dv.get("ok") is True
    checks["data_view 4行"] = dv.get("result", {}).get("row_count") == 4

    bar = by_id.get(3, {})
    checks["render bar ok"] = bar.get("ok") is True
    svg_bar = bar.get("result", {}).get("asset_svg", "")
    checks["bar SVG 合法"] = svg_bar.strip().startswith("<svg") and "华东" in svg_bar

    line = by_id.get(4, {})
    checks["render line ok"] = line.get("ok") is True
    svg_line = line.get("result", {}).get("asset_svg", "")
    checks["line SVG 含折线"] = "<polyline" in svg_line

    print("=== P3 数据管线断言 ===")
    print(f"schema: {schema}")
    print(f"checksum: {checksum[:16]}...")
    print(f"data_view rows: {dv.get('result', {}).get('row_count')}")
    print(f"bar svg bytes: {len(svg_bar)}, line svg bytes: {len(svg_line)}")
    print("---")
    for k, v in checks.items():
        print(f"  [{'PASS' if v else 'FAIL'}] {k}")
    print("\n结论:", "PASS" if all(checks.values()) else "FAIL")

    if not all(checks.values()):
        print("\n原始响应:")
        for r in resps:
            print(json.dumps(r, ensure_ascii=False)[:400])
        sys.exit(1)
