# 活板脚本模板 · 折线图
#
# 从环境变量读取输入输出（HUOBAN_INPUT / HUOBAN_OUTPUT / HUOBAN_WIDTH / HEIGHT /
# HUOBAN_TITLE / HUOBAN_LABEL_COLUMN / HUOBAN_VALUE_COLUMN），用标准库写 SVG。
# 绘图区与内置 svg-native 一致（70/30/50/60），公式化标注的坐标可直接复用。
import json
import os
from xml.sax.saxutils import escape

W = int(os.environ.get("HUOBAN_WIDTH") or 1600)
H = int(os.environ.get("HUOBAN_HEIGHT") or 900)

with open(os.environ["HUOBAN_INPUT"], encoding="utf-8") as f:
    cache = json.load(f)
columns = cache.get("columns", [])
rows = cache.get("rows", [])
label_col = os.environ.get("HUOBAN_LABEL_COLUMN") or columns[0]
value_col = os.environ.get("HUOBAN_VALUE_COLUMN") or (columns[1] if len(columns) > 1 else columns[0])
title = os.environ.get("HUOBAN_TITLE") or f"{value_col} by {label_col}"

li, vi = columns.index(label_col), columns.index(value_col)
labels, values = [], []
for r in rows:
    labels.append(str(r[li]))
    try:
        values.append(float(r[vi]))
    except (TypeError, ValueError):
        values.append(0.0)

PAD_L, PAD_R, PAD_T, PAD_B = 70, 30, 50, 60
cw, ch = W - PAD_L - PAD_R, H - PAD_T - PAD_B
n = max(len(values), 1)
vmax = max(values) if values else 1.0
vmin = min(values) if values else 0.0
if vmax == vmin:
    vmax, vmin = vmax + 1, vmin - 1
span = vmax - vmin
pts = [
    (PAD_L + i * cw / max(n - 1, 1), PAD_T + ch - (v - vmin) / span * ch)
    for i, v in enumerate(values)
]


def fmt(v):
    return str(int(v)) if float(v).is_integer() else f"{v:.2f}"


parts = [
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
    '<rect width="100%" height="100%" fill="#fff"/>',
    f'<text x="{W / 2}" y="30" font-size="26" font-family="sans-serif" text-anchor="middle" fill="#24292F">{escape(title)}</text>',
    f'<line x1="{PAD_L}" y1="{PAD_T + ch}" x2="{W - PAD_R}" y2="{PAD_T + ch}" stroke="#8C959F"/>',
]
# 三条淡网格线，便于读数
for k in (1, 2, 3):
    gy = PAD_T + ch * k / 4
    parts.append(
        f'<line x1="{PAD_L}" y1="{gy:.1f}" x2="{W - PAD_R}" y2="{gy:.1f}" '
        'stroke="#EAEFF4" stroke-dasharray="4 6"/>'
    )
if len(pts) > 1:
    poly = " ".join(f"{x:.1f},{y:.1f}" for x, y in pts)
    parts.append(f'<polyline points="{poly}" fill="none" stroke="#1F6FEB" stroke-width="3"/>')
for (x, y), lab, val in zip(pts, labels, values):
    parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="5" fill="#1F6FEB"/>')
    parts.append(
        f'<text x="{x:.1f}" y="{H - 24}" font-size="18" font-family="sans-serif" '
        f'text-anchor="middle" fill="#57606A">{escape(lab)}</text>'
    )
    parts.append(
        f'<text x="{x:.1f}" y="{y - 14:.1f}" font-size="16" font-family="sans-serif" '
        f'text-anchor="middle" fill="#24292F">{fmt(val)}</text>'
    )
parts.append("</svg>")

out_path = os.environ["HUOBAN_OUTPUT"]
os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    f.write("".join(parts))
