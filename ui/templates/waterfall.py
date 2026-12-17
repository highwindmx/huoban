# 活板脚本模板 · 瀑布图
#
# 把数值列当作「增量」逐项累加：柱体悬浮在前后累计值之间，涨为蓝、跌为红，柱间虚线相连。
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
title = os.environ.get("HUOBAN_TITLE") or f"{value_col} 瀑布"

li, vi = columns.index(label_col), columns.index(value_col)
labels, deltas = [], []
for r in rows:
    labels.append(str(r[li]))
    try:
        deltas.append(float(r[vi]))
    except (TypeError, ValueError):
        deltas.append(0.0)

# 累计轨迹：(起点累计, 终点累计)
steps, cur = [], 0.0
for d in deltas:
    steps.append((cur, cur + d, d))
    cur += d

PAD_L, PAD_R, PAD_T, PAD_B = 80, 40, 70, 70
cw, ch = W - PAD_L - PAD_R, H - PAD_T - PAD_B
n = max(len(deltas), 1)
all_vals = [v for a, b, _ in steps for v in (a, b)] + [0.0]
vmax = max(all_vals)
vmin = min(all_vals)
if vmax == vmin:
    vmax, vmin = vmax + 1, vmin - 1
span = vmax - vmin
slot = cw / n
bw = slot * 0.56


def y_of(v):
    return PAD_T + ch - (v - vmin) / span * ch


def fmt(v):
    return ("+" if v > 0 else "") + (str(int(v)) if float(v).is_integer() else f"{v:.2f}")


parts = [
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
    '<rect width="100%" height="100%" fill="#fff"/>',
    f'<text x="{W / 2}" y="36" font-size="28" font-family="sans-serif" text-anchor="middle" fill="#24292F">{escape(title)}</text>',
]
for k in range(5):
    val = vmin + span * k / 4
    gy = y_of(val)
    parts.append(f'<line x1="{PAD_L}" y1="{gy:.1f}" x2="{W - PAD_R}" y2="{gy:.1f}" stroke="#EAEFF4"/>')
parts.append(f'<line x1="{PAD_L}" y1="{y_of(0):.1f}" x2="{W - PAD_R}" y2="{y_of(0):.1f}" stroke="#8C959F"/>')

prev_x = None
for i, (start, end, d) in enumerate(steps):
    x = PAD_L + i * slot + (slot - bw) / 2
    top, bottom = max(start, end), min(start, end)
    y = y_of(top)
    h = max(2.0, y_of(bottom) - y_of(top))
    color = "#1F6FEB" if d >= 0 else "#CF222E"
    parts.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bw:.1f}" height="{h:.1f}" fill="{color}" fill-opacity="0.88"/>')
    parts.append(
        f'<text x="{x + bw / 2:.1f}" y="{y - 8:.1f}" font-size="17" font-family="sans-serif" '
        f'text-anchor="middle" fill="#24292F">{fmt(d)}</text>'
    )
    parts.append(
        f'<text x="{x + bw / 2:.1f}" y="{H - 28}" font-size="18" font-family="sans-serif" '
        f'text-anchor="middle" fill="#57606A">{escape(labels[i])}</text>'
    )
    if prev_x is not None:
        parts.append(
            f'<line x1="{prev_x:.1f}" y1="{y_of(start):.1f}" x2="{x:.1f}" y2="{y_of(start):.1f}" '
            'stroke="#8C959F" stroke-dasharray="5 5"/>'
        )
    prev_x = x + bw
parts.append("</svg>")

out_path = os.environ["HUOBAN_OUTPUT"]
os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    f.write("".join(parts))
