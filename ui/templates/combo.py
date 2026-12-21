# 活板脚本模板 · 柱线组合图（数值列 = 柱，第二个数值列 = 线）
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
second_col = ""
for c in columns:
    if c not in (label_col, value_col):
        second_col = c
        break
si = columns.index(second_col) if second_col else None

labels, vals, vals2 = [], [], []
for r in rows:
    labels.append(str(r[li]))
    try:
        vals.append(float(r[vi]))
    except (TypeError, ValueError):
        vals.append(0.0)
    if si is not None:
        try:
            vals2.append(float(r[si]))
        except (TypeError, ValueError):
            vals2.append(0.0)

PAD_L, PAD_R, PAD_T, PAD_B = 70, 70, 50, 60
cw, ch = W - PAD_L - PAD_R, H - PAD_T - PAD_B
n = max(len(vals), 1)
vmax = max(vals + [0.0]) or 1.0
vmin = min(vals + [0.0])
span = (vmax - vmin) or 1.0
slot = cw / n
bw = slot * 0.5
zero_y = PAD_T + ch - (0.0 - vmin) / span * ch


def y_of(v, lo, sp):
    return PAD_T + ch - (v - lo) / sp * ch


parts = [
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
    '<rect width="100%" height="100%" fill="#fff"/>',
    f'<text x="{W / 2}" y="30" font-size="26" font-family="sans-serif" text-anchor="middle" fill="#24292F">{escape(title)}</text>',
    f'<line x1="{PAD_L}" y1="{zero_y:.1f}" x2="{W - PAD_R}" y2="{zero_y:.1f}" stroke="#8C959F"/>',
]
for i, (lab, val) in enumerate(zip(labels, vals)):
    x = PAD_L + i * slot + (slot - bw) / 2
    bar_h = abs(val) / span * ch
    y = y_of(val, vmin, span) if val >= 0 else zero_y
    color = "#1F6FEB" if val >= 0 else "#CF222E"
    parts.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bw:.1f}" height="{bar_h:.1f}" fill="{color}"/>')
    parts.append(f'<text x="{x + bw / 2:.1f}" y="{y - 8:.1f}" font-size="16" font-family="sans-serif" text-anchor="middle" fill="#24292F">{val:g}</text>')
    parts.append(f'<text x="{x + bw / 2:.1f}" y="{H - 24}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#57606A">{escape(lab)}</text>')
if si is not None and vals2:
    lo2, hi2 = min(vals2), max(vals2)
    sp2 = (hi2 - lo2) or 1.0
    pts = []
    for i, v in enumerate(vals2):
        x = PAD_L + i * slot + slot / 2
        y = y_of(v, lo2, sp2)
        pts.append(f"{x:.1f},{y:.1f}")
    parts.append(f'<polyline points="{" ".join(pts)}" fill="none" stroke="#BF8700" stroke-width="3"/>')
    for p in pts:
        x, y = p.split(",")
        parts.append(f'<circle cx="{x}" cy="{y}" r="5" fill="#BF8700"/>')
parts.append("</svg>")
out_path = os.environ["HUOBAN_OUTPUT"]
os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    f.write("".join(parts))
