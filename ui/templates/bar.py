# 活板脚本模板 · 柱状图
#
# 约定：脚本是普通 Python 文件，从环境变量读取输入与输出，写完即可运行：
#   HUOBAN_INPUT        数据缓存 JSON（含 columns / rows / schema）
#   HUOBAN_OUTPUT       输出 SVG 文件路径
#   HUOBAN_WIDTH / HEIGHT   画布尺寸（默认 1600×900）
#   HUOBAN_TITLE        标题
#   HUOBAN_LABEL_COLUMN / HUOBAN_VALUE_COLUMN   界面里选的标签列 / 数值列
#
# 只依赖 Python 标准库（手写 SVG），不用 matplotlib 也能跑；想换引擎随意改写。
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

# 与内置 svg-native 保持同一套绘图区（70/30/50/60），标注坐标才能对得上
PAD_L, PAD_R, PAD_T, PAD_B = 70, 30, 50, 60
cw, ch = W - PAD_L - PAD_R, H - PAD_T - PAD_B
n = max(len(values), 1)
vmax = max(values) if values and max(values) > 0 else 1.0
vmin = min(0.0, min(values)) if values else 0.0
span = (vmax - vmin) or 1.0
slot = cw / n
bw = slot * 0.6
zero_y = PAD_T + ch - (0.0 - vmin) / span * ch


def fmt(v):
    return str(int(v)) if float(v).is_integer() else f"{v:.2f}"


parts = [
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
    '<rect width="100%" height="100%" fill="#fff"/>',
    f'<text x="{W / 2}" y="30" font-size="26" font-family="sans-serif" text-anchor="middle" fill="#24292F">{escape(title)}</text>',
    f'<line x1="{PAD_L}" y1="{zero_y:.1f}" x2="{W - PAD_R}" y2="{zero_y:.1f}" stroke="#8C959F"/>',
]
for i, (lab, val) in enumerate(zip(labels, values)):
    x = PAD_L + i * slot + (slot - bw) / 2
    bar_h = abs(val) / span * ch
    y = PAD_T + ch - (val - vmin) / span * ch if val >= 0 else zero_y
    color = "#1F6FEB" if val >= 0 else "#CF222E"
    parts.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bw:.1f}" height="{bar_h:.1f}" fill="{color}"/>')
    ty = y - 8 if val >= 0 else y + bar_h + 22
    parts.append(
        f'<text x="{x + bw / 2:.1f}" y="{ty:.1f}" font-size="18" font-family="sans-serif" '
        f'text-anchor="middle" fill="#24292F">{fmt(val)}</text>'
    )
    parts.append(
        f'<text x="{x + bw / 2:.1f}" y="{H - 24}" font-size="18" font-family="sans-serif" '
        f'text-anchor="middle" fill="#57606A">{escape(lab)}</text>'
    )
parts.append("</svg>")

out_path = os.environ["HUOBAN_OUTPUT"]
os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
with open(out_path, "w", encoding="utf-8") as f:
    f.write("".join(parts))
