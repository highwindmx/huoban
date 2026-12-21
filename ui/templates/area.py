# 活板脚本模板 · 面积图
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
vmax = max(values + [0.0]) or 1.0
vmin = min(values + [0.0])
span = (vmax - vmin) or 1.0
xs = [PAD_L + (cw * i / max(n - 1, 1)) for i in range(n)]
ys = [PAD_T + ch - (v - vmin) / span * ch for v in values]
zero_y = PAD_T + ch - (0.0 - vmin) / span * ch

parts = [
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
    '<rect width="100%" height="100%" fill="#fff"/>',
    f'<text x="{W / 2}" y="30" font-size="26" font-family="sans-serif" text-anchor="middle" fill="#24292F">{escape(title)}</text>',
    f'<line x1="{PAD_L}" y1="{zero_y:.1f}" x2="{W - PAD_R}" y2="{zero_y:.1f}" stroke="#8C959F"/>',
]
if values:
    pts = " ".join(f"{x:.1f},{y:.1f}" for x, y in zip(xs, ys))
    parts.append(f'<polygon points="{PAD_L},{zero_y:.1f} {pts} {xs[-1]:.1f},{zero_y:.1f}" fill="rgba(31,111,235,0.25)"/>')
    parts.append(f'<polyline points="{pts}" fill="none" stroke="#1F6FEB" stroke-width="3"/>')
for x, y, lab, val in zip(xs, ys, labels, values):
    parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="5" fill="#1F6FEB"/>')
    parts.append(f'<text x="{x:.1f}" y="{y - 14:.1f}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#24292F">{val:g}</text>')
    parts.append(f'<text x="{x:.1f}" y="{H - 24}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#57606A">{escape(lab)}</text>')
parts.append("</svg>")
out_path = os.environ["HUOBAN_OUTPUT"]
os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    f.write("".join(parts))
