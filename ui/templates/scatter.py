# 活板脚本模板 · 散点图（类别点图）
#
# 按标签列等距排 x、数值列定 y，画带网格与数值标签的点图。
# 环境变量约定同其他模板：HUOBAN_INPUT / HUOBAN_OUTPUT / HUOBAN_WIDTH / HEIGHT /
# HUOBAN_TITLE / HUOBAN_LABEL_COLUMN / HUOBAN_VALUE_COLUMN。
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

PAD_L, PAD_R, PAD_T, PAD_B = 90, 40, 60, 70
cw, ch = W - PAD_L - PAD_R, H - PAD_T - PAD_B
n = max(len(values), 1)
vmax = max(values) if values and max(values) > 0 else 1.0
vmin = 0.0
span = (vmax - vmin) or 1.0
slot = cw / n


def fmt(v):
    return str(int(v)) if float(v).is_integer() else f"{v:.2f}"


parts = [
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
    '<rect width="100%" height="100%" fill="#fff"/>',
    f'<text x="{W / 2}" y="34" font-size="28" font-family="sans-serif" text-anchor="middle" fill="#24292F">{escape(title)}</text>',
]
# 纵轴刻度与水平网格
for k in range(5):
    val = vmax * k / 4
    gy = PAD_T + ch - (val - vmin) / span * ch
    parts.append(f'<line x1="{PAD_L}" y1="{gy:.1f}" x2="{W - PAD_R}" y2="{gy:.1f}" stroke="#EAEFF4"/>')
    parts.append(
        f'<text x="{PAD_L - 12}" y="{gy + 6:.1f}" font-size="16" font-family="sans-serif" '
        f'text-anchor="end" fill="#8C959F">{fmt(val)}</text>'
    )
parts.append(f'<line x1="{PAD_L}" y1="{PAD_T}" x2="{PAD_L}" y2="{PAD_T + ch}" stroke="#8C959F"/>')
parts.append(f'<line x1="{PAD_L}" y1="{PAD_T + ch}" x2="{W - PAD_R}" y2="{PAD_T + ch}" stroke="#8C959F"/>')

for i, (lab, val) in enumerate(zip(labels, values)):
    x = PAD_L + i * slot + slot / 2
    y = PAD_T + ch - (val - vmin) / span * ch
    parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="9" fill="#1F6FEB" fill-opacity="0.85" stroke="#fff" stroke-width="2"/>')
    parts.append(
        f'<text x="{x:.1f}" y="{y - 16:.1f}" font-size="18" font-family="sans-serif" '
        f'text-anchor="middle" fill="#24292F">{fmt(val)}</text>'
    )
    parts.append(
        f'<text x="{x:.1f}" y="{H - 28}" font-size="18" font-family="sans-serif" '
        f'text-anchor="middle" fill="#57606A">{escape(lab)}</text>'
    )
parts.append(
    f'<text x="{PAD_L - 12}" y="{PAD_T - 18}" font-size="16" font-family="sans-serif" '
    f'text-anchor="end" fill="#57606A">{escape(value_col)}</text>'
)
parts.append("</svg>")

out_path = os.environ["HUOBAN_OUTPUT"]
os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    f.write("".join(parts))
