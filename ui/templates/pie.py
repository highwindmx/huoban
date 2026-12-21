# 活板脚本模板 · 饼图
import json
import math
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
items = []
for r in rows:
    try:
        v = max(0.0, float(r[vi]))
    except (TypeError, ValueError):
        v = 0.0
    items.append((str(r[li]), v))
total = sum(v for _, v in items) or 1.0
cx, cy = W / 2, H / 2 + 20
R = min(W, H) * 0.34
colors = ["#1F6FEB", "#2DA44E", "#BF8700", "#CF222E", "#8250DF", "#0A3069", "#953800", "#57606A"]

parts = [
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
    '<rect width="100%" height="100%" fill="#fff"/>',
    f'<text x="{W / 2}" y="30" font-size="26" font-family="sans-serif" text-anchor="middle" fill="#24292F">{escape(title)}</text>',
]
angle = -math.pi / 2
for i, (lab, val) in enumerate(items):
    frac = val / total
    if frac <= 0:
        continue
    a2 = angle + frac * 2 * math.pi
    x1, y1 = cx + R * math.cos(angle), cy + R * math.sin(angle)
    x2, y2 = cx + R * math.cos(a2), cy + R * math.sin(a2)
    large = 1 if frac > 0.5 else 0
    color = colors[i % len(colors)]
    if frac >= 0.9999:
        parts.append(f'<circle cx="{cx}" cy="{cy}" r="{R}" fill="{color}"/>')
    else:
        parts.append(
            f'<path d="M {cx} {cy} L {x1:.1f} {y1:.1f} A {R} {R} 0 {large} 1 {x2:.1f} {y2:.1f} Z" fill="{color}"/>'
        )
    mid = (angle + a2) / 2
    lx, ly = cx + (R + 46) * math.cos(mid), cy + (R + 46) * math.sin(mid)
    parts.append(
        f'<text x="{lx:.1f}" y="{ly:.1f}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#24292F">'
        f'{escape(lab)} {val:g}（{frac * 100:.1f}%）</text>'
    )
    angle = a2
parts.append("</svg>")
out_path = os.environ["HUOBAN_OUTPUT"]
os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    f.write("".join(parts))
