# 活板脚本模板 · 条形图（横向柱状）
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

PAD_L, PAD_R, PAD_T, PAD_B = 170, 70, 50, 60
cw, ch = W - PAD_L - PAD_R, H - PAD_T - PAD_B
n = max(len(values), 1)
vmax = max([v for v in values if v > 0] + [0.0]) or 1.0
vmin = min([0.0] + values)
span = (vmax - vmin) or 1.0
slot = ch / n
bh = slot * 0.6
zero_x = PAD_L + (0.0 - vmin) / span * cw


def fmt(v):
    return str(int(v)) if float(v).is_integer() else f"{v:.2f}"


parts = [
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
    '<rect width="100%" height="100%" fill="#fff"/>',
    f'<text x="{W / 2}" y="30" font-size="26" font-family="sans-serif" text-anchor="middle" fill="#24292F">{escape(title)}</text>',
    f'<line x1="{zero_x:.1f}" y1="{PAD_T}" x2="{zero_x:.1f}" y2="{H - PAD_B}" stroke="#8C959F"/>',
]
for i, (lab, val) in enumerate(zip(labels, values)):
    y = PAD_T + i * slot + (slot - bh) / 2
    bar_w = abs(val) / span * cw
    x = zero_x if val >= 0 else zero_x - bar_w
    color = "#1F6FEB" if val >= 0 else "#CF222E"
    parts.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bar_w:.1f}" height="{bh:.1f}" fill="{color}"/>')
    tx = x + bar_w + 10 if val >= 0 else x - 10
    anchor = "start" if val >= 0 else "end"
    parts.append(f'<text x="{tx:.1f}" y="{y + bh / 2 + 6:.1f}" font-size="18" font-family="sans-serif" text-anchor="{anchor}" fill="#24292F">{fmt(val)}</text>')
    parts.append(f'<text x="{PAD_L - 12}" y="{y + bh / 2 + 6:.1f}" font-size="18" font-family="sans-serif" text-anchor="end" fill="#57606A">{escape(lab)}</text>')
parts.append("</svg>")
out_path = os.environ["HUOBAN_OUTPUT"]
os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    f.write("".join(parts))
