# 活板脚本模板 · 堆叠柱状图（第二分类列作堆叠段）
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
seg_col = None
for c in columns:
    if c not in (label_col, value_col):
        seg_col = c
        break
si = columns.index(seg_col) if seg_col else None

labels, order = [], []
data = {}
for r in rows:
    lab = str(r[li])
    if lab not in labels:
        labels.append(lab)
    seg = str(r[si]) if si is not None else "value"
    if seg not in order:
        order.append(seg)
    try:
        v = float(r[vi])
    except (TypeError, ValueError):
        v = 0.0
    data[(lab, seg)] = data.get((lab, seg), 0.0) + v

PAD_L, PAD_R, PAD_T, PAD_B = 70, 30, 50, 60
cw, ch = W - PAD_L - PAD_R, H - PAD_T - PAD_B
n = max(len(labels), 1)
totals = [sum(data.get((lab, s), 0.0) for s in order) for lab in labels]
vmax = max([v for v in totals if v > 0] + [0.0]) or 1.0
slot = cw / n
bw = slot * 0.6
colors = ["#1F6FEB", "#2DA44E", "#BF8700", "#CF222E", "#8250DF", "#0A3069", "#953800", "#57606A"]

parts = [
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
    '<rect width="100%" height="100%" fill="#fff"/>',
    f'<text x="{W / 2}" y="30" font-size="26" font-family="sans-serif" text-anchor="middle" fill="#24292F">{escape(title)}</text>',
    f'<line x1="{PAD_L}" y1="{PAD_T + ch}" x2="{W - PAD_R}" y2="{PAD_T + ch}" stroke="#8C959F"/>',
]
for i, lab in enumerate(labels):
    x = PAD_L + i * slot + (slot - bw) / 2
    acc = 0.0
    for j, seg in enumerate(order):
        val = max(0.0, data.get((lab, seg), 0.0))
        h = val / vmax * ch
        y = PAD_T + ch - (acc + val) / vmax * ch
        parts.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bw:.1f}" height="{h:.1f}" fill="{colors[j % len(colors)]}"/>')
        acc += val
    parts.append(f'<text x="{x + bw / 2:.1f}" y="{PAD_T + ch - acc / vmax * ch - 8:.1f}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#24292F">{acc:g}</text>')
    parts.append(f'<text x="{x + bw / 2:.1f}" y="{H - 24}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#57606A">{escape(lab)}</text>')
for j, seg in enumerate(order):
    lx = PAD_L + j * 150
    parts.append(f'<rect x="{lx}" y="44" width="14" height="14" fill="{colors[j % len(colors)]}"/>')
    parts.append(f'<text x="{lx + 20}" y="56" font-size="16" font-family="sans-serif" fill="#57606A">{escape(seg)}</text>')
parts.append("</svg>")
out_path = os.environ["HUOBAN_OUTPUT"]
os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    f.write("".join(parts))
