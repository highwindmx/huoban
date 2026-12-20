"""生成一个符合 V2 schema 的示例 .hb 文档，供 UI「打开」按钮验证。

用法：python tools/make_demo.py [输出路径]
默认输出：examples/demo.hb
"""

import csv
import json
import sys
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "examples" / "demo.hb"
OUT.parent.mkdir(parents=True, exist_ok=True)

now = datetime.now(timezone.utc).isoformat()

manifest = {
    "format": "hb",
    "format_version": 1,
    "doc_id": str(uuid.uuid4()),
    "title": "2026 年度区域销售概览",
    "canvas": "slide-16x9",
    "cache_format": "json",
    "created_at": now,
    "updated_at": now,
    "app_version": "0.0.3",
}

content = {
    "slides": [
        {
            "id": "s1",
            "name": "概览",
            "notes": "演讲者备注：本页强调各区域年度营收排名，注意对照上季度数据。",
            "blocks": [
                {
                    "id": "hd1",
                    "type": "header",
                    "layer": "layout",
                    "rect": {"x": 0.05, "y": 0.018, "w": 0.9, "h": 0.048},
                    "content": {"text": "销售周报 · {title}", "show_page": True},
                },
                {
                    "id": "b1",
                    "type": "text",
                    "layer": "layout",
                    "rect": {"x": 0.05, "y": 0.085, "w": 0.9, "h": 0.09},
                    "content": {"text": "各区域年度营收", "style": "h1"},
                },
                {
                    "id": "b2",
                    "type": "chart",
                    "layer": "data",
                    "rect": {"x": 0.08, "y": 0.19, "w": 0.84, "h": 0.55},
                    "binding": {
                        "source": "src1",
                        "script": "scripts/chart1.py",
                        "output": "assets/chart1.svg",
                        "refresh": "watch",
                    },
                    "content": {
                        "asset": "assets/chart1.svg",
                        "chart_type": "bar",
                        "label_column": "region",
                        "value_column": "revenue",
                    },
                },
                {
                    "id": "cap1",
                    "type": "caption",
                    "layer": "layout",
                    "rect": {"x": 0.08, "y": 0.748, "w": 0.84, "h": 0.05},
                    "content": {"text": "各区域年度营收（单位：万元）", "prefix": "图", "number": True},
                },
                {
                    "id": "ref1",
                    "type": "refs",
                    "layer": "layout",
                    "rect": {"x": 0.05, "y": 0.805, "w": 0.9, "h": 0.105},
                    "content": {
                        "title": "参考文献",
                        "items": [
                            "公司财务部. 2026 年度销售汇总报表. 2026.",
                            "中国商业联合会. 零售行业年度分析报告. 2025.",
                        ],
                    },
                },
                {
                    "id": "ft1",
                    "type": "footer",
                    "layer": "layout",
                    "rect": {"x": 0.05, "y": 0.925, "w": 0.9, "h": 0.045},
                    "content": {"text": "内部资料 · 仅供演示 · 第 {page} / {total} 页"},
                },
            ],
        }
    ]
}

annotations = {
    "rules": [
        {
            "id": "r1",
            "target": "b2",
            "scope": "point",
            "when": "y == max(y)",
            "do": {"kind": "marker", "shape": "arrow", "label": "峰值", "fill": "#CF222E"},
            "note": "最大值数据点打箭头标记",
        },
        {
            "id": "r2",
            "target": "b2",
            "scope": "point",
            "when": "y > 300",
            "do": {"kind": "highlight", "fill": "#FFD166"},
            "note": "营收超过 300 万元的区域高亮",
        },
    ]
}

sources = {
    "sources": [
        {
            "id": "src1",
            "type": "csv",
            "path": "data/sales.csv",
            "encoding": "utf-8-sig",
            "checksum_sha256": "9f86d081...",
            "watch": True,
            "last_loaded": now,
            "cache": "cache/src1.json",
        }
    ]
}

layout = {
    "theme": "default",
    "font": {"family": "system-ui", "h1": 48, "body": 24},
    "grid": {"cols": 12, "gap": 0.02},
    "colors": {"primary": "#1F6FEB", "text": "#24292F"},
    "header": {"text": "销售周报 · {title}", "show_page": True},
    "footer": {"text": "内部资料 · 仅供演示 · 第 {page} / {total} 页"},
}

files = {
    "manifest.json": manifest,
    "content.json": content,
    "annotations.json": annotations,
    "sources.json": sources,
    "layout.json": layout,
}

# 包内数据缓存快照（与 examples/data/sales.csv 同源）：离线打开也能重算标注
csv_path = ROOT / "examples" / "data" / "sales.csv"
cache_blob = None
if csv_path.exists():
    with open(csv_path, encoding="utf-8-sig", newline="") as f:
        rows = [r for r in csv.reader(f) if any(c.strip() for c in r)]
    if rows:
        header, data_rows = rows[0], rows[1:]
        cache = {
            "source_id": "src1",
            "columns": header,
            "rows": data_rows,
            "row_count": len(data_rows),
        }
        cache_blob = json.dumps(cache, ensure_ascii=False, indent=2)

with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as zf:
    for name, data in files.items():
        zf.writestr(name, json.dumps(data, ensure_ascii=False, indent=2))
    if cache_blob:
        zf.writestr("cache/src1.json", cache_blob)
    # 示例脚本直接取内置柱状图模板（单一来源：ui/templates/bar.py），打开 demo 后可在编辑器里改写并运行
    bar_tpl = ROOT / "ui" / "templates" / "bar.py"
    script_text = bar_tpl.read_text(encoding="utf-8") if bar_tpl.exists() else "# 用户脚本（示例占位）\n"
    zf.writestr("scripts/chart1.py", script_text)
    zf.writestr("assets/chart1.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>\n')

print(f"生成示例文档: {OUT}")
