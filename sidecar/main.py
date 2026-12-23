"""活板 Python sidecar · 数据管线 / 脚本运行 / 导出。

JSON-RPC over stdio：从 stdin 逐行读请求，向 stdout 逐行写响应。
诊断信息写 stderr，绝不污染 stdout 协议流。

方法：
  hello        - P0 握手探针
  ingest       - 外部 CSV → JSON cache + schema + sha256（标准库，零依赖）
  data_view    - 读 cache 返回 columns/rows（供前端表格/标注）
  render       - engine=svg-native 纯 Python 出 SVG；engine=python/matplotlib 跑用户脚本
  pipeline     - 单进程 ingest → render（内置或用户脚本）→ data_view
  export_pptx  - 按前端归一化的版面模型生成可编辑 .pptx（纯标准库 OOXML）
  import_document - 导入 .pptx / .docx 近似还原为 .hb 文档对象 + 降级报告（标准库）
"""

import csv
import hashlib
import json
import os
import subprocess
import sys
import traceback
from pathlib import Path

# 打包后 sidecar 脚本与内置 Python 运行时不在同一目录：确保能导入同目录的 pptx_writer
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pptx_writer import write_pptx
from importer import ImporterError, import_docx, import_pptx

RENDER_TIMEOUT = 30  # 秒


# ---------- 错误 ----------

class SidecarError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


# ---------- ingest ----------

def _infer_type(values: list[str]) -> str:
    nums = 0
    total = 0
    for v in values:
        s = str(v).strip()
        if s == "":
            continue
        total += 1
        try:
            float(s)
            nums += 1
        except ValueError:
            pass
    return "float" if total > 0 and nums == total else "str"


def _csv_table(text: str) -> tuple[list, list]:
    try:
        reader = csv.reader(text.splitlines())
        rows_raw = list(reader)
    except csv.Error as exc:
        raise SidecarError("PARSE_ERROR", f"CSV 解析失败: {exc}")
    if not rows_raw:
        raise SidecarError("PARSE_ERROR", "CSV 为空")
    header = [str(c) for c in rows_raw[0]]
    data_rows = [r for r in rows_raw[1:] if any(str(c).strip() for c in r)]
    width = len(header)
    norm_rows = [(r + [""] * width)[:width] for r in data_rows]
    return header, norm_rows


def _json_table(text: str) -> tuple[list, list]:
    """V5 W5：JSON 数组对象（或 {columns, rows} / {data:[...]}）→ 表头 + 行。"""
    try:
        obj = json.loads(text)
    except Exception as exc:
        raise SidecarError("PARSE_ERROR", f"JSON 解析失败：{exc}")
    if isinstance(obj, dict):
        if isinstance(obj.get("columns"), list) and isinstance(obj.get("rows"), list):
            header = [str(c.get("key") if isinstance(c, dict) else c) for c in obj["columns"]]
            rows = []
            for r in obj["rows"]:
                if isinstance(r, dict):
                    rows.append([r.get(c, "") for c in header])
                elif isinstance(r, list):
                    rows.append((list(r) + [""] * len(header))[:len(header)])
                else:
                    raise SidecarError("PARSE_ERROR", "JSON rows 必须是对象数组或二维数组")
            return header, rows
        if isinstance(obj.get("data"), list):
            obj = obj["data"]
        else:
            raise SidecarError("PARSE_ERROR", "JSON 需为对象数组，或含 data / columns+rows 的对象")
    if not isinstance(obj, list):
        raise SidecarError("PARSE_ERROR", "JSON 顶层需为对象数组")
    if not obj:
        raise SidecarError("PARSE_ERROR", "JSON 为空")
    header = []
    for r in obj:
        if not isinstance(r, dict):
            raise SidecarError("PARSE_ERROR", "JSON 数组元素必须是对象（字段名为列名）")
        for k in r.keys():
            if str(k) not in header:
                header.append(str(k))
    if not header:
        raise SidecarError("PARSE_ERROR", "JSON 对象没有字段")
    rows = []
    for r in obj:
        row = []
        for k in header:
            v = r.get(k, "")
            row.append("" if v is None else (v if isinstance(v, (int, float)) and not isinstance(v, bool) else str(v)))
        rows.append(row)
    return header, rows


def _xlsx_table(raw: bytes) -> tuple[list, list]:
    """V5 W5：xlsx 首表单表纯数据（标准库 zipfile + ElementTree）；含公式/合并单元格时拒绝并提示。"""
    import io
    import re
    import zipfile
    import xml.etree.ElementTree as ET

    def local(tag: str) -> str:
        return tag.rsplit("}", 1)[-1]

    try:
        zf = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile:
        raise SidecarError("PARSE_ERROR", "xlsx 不是有效的 Office 压缩包")
    names = set(zf.namelist())
    sheet_name = "xl/worksheets/sheet1.xml"
    if sheet_name not in names:
        cands = sorted(n for n in names if re.match(r"xl/worksheets/sheet\d+\.xml$", n))
        if not cands:
            raise SidecarError("PARSE_ERROR", "xlsx 中没有工作表")
        sheet_name = cands[0]
    sheet_xml = zf.read(sheet_name).decode("utf-8", errors="replace")
    if "<f>" in sheet_xml or "<f " in sheet_xml or "<mergeCells" in sheet_xml:
        raise SidecarError("PARSE_ERROR", "xlsx 含公式或合并单元格，暂不支持；请另存为 CSV 后导入")

    shared: list[str] = []
    if "xl/sharedStrings.xml" in names:
        root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
        for si in root.iter():
            if local(si.tag) != "si":
                continue
            shared.append("".join((t.text or "") for t in si.iter() if local(t.tag) == "t"))

    def col_index(ref: str) -> int:
        letters = re.match(r"([A-Z]+)", ref or "")
        if not letters:
            return -1
        n = 0
        for ch in letters.group(1):
            n = n * 26 + (ord(ch) - 64)
        return n - 1

    try:
        root = ET.fromstring(sheet_xml)
    except ET.ParseError as exc:
        raise SidecarError("PARSE_ERROR", f"xlsx 工作表解析失败：{exc}")
    grid: list[list[str]] = []
    for row_el in root.iter():
        if local(row_el.tag) != "row":
            continue
        cells: dict[int, str] = {}
        for c in row_el:
            if local(c.tag) != "c":
                continue
            idx = col_index(c.attrib.get("r", ""))
            if idx < 0:
                idx = len(cells)
            t = c.attrib.get("t", "")
            v_el = next((ch for ch in c if local(ch.tag) == "v"), None)
            raw_v = (v_el.text or "") if v_el is not None else ""
            if t == "s":
                try:
                    val = shared[int(raw_v)]
                except (ValueError, IndexError):
                    val = ""
            elif t == "inlineStr":
                val = "".join((x.text or "") for x in c.iter() if local(x.tag) == "t")
            elif t == "b":
                val = "TRUE" if raw_v == "1" else "FALSE"
            else:
                val = raw_v
            cells[idx] = str(val)
        if cells:
            width = max(cells.keys()) + 1
            grid.append([cells.get(i, "") for i in range(width)])
    if not grid:
        raise SidecarError("PARSE_ERROR", "xlsx 首表单表没有数据")
    header = grid[0]
    width = len(header)
    norm_rows = [(r + [""] * width)[:width] for r in grid[1:] if any(str(c).strip() for c in r)]
    return header, norm_rows


def handle_ingest(params: dict) -> dict:
    # v0.0.3：内嵌数据表直接提供 cache JSON（已是标准 cache 结构），跳过文件解析。
    cache_json = params.get("cache_json")
    if cache_json:
        try:
            obj = json.loads(cache_json)
        except (ValueError, TypeError) as exc:
            raise SidecarError("PARSE_ERROR", f"内嵌数据表 JSON 无效: {exc}")
        cols = obj.get("columns") if isinstance(obj, dict) else None
        rows = obj.get("rows") if isinstance(obj, dict) else None
        if not isinstance(cols, list) or not isinstance(rows, list):
            raise SidecarError("PARSE_ERROR", "内嵌数据表缺少 columns/rows")
        cp = Path(params.get("cache_path") or "cache/ingested.json")
        cp.parent.mkdir(parents=True, exist_ok=True)
        cp.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
        return {
            "schema": obj.get("schema") or [{"name": str(c), "type": "str"} for c in cols],
            "rows": len(rows),
            "checksum_sha256": hashlib.sha256(cache_json.encode("utf-8")).hexdigest(),
            "cache_path": str(cp).replace("\\", "/"),
        }
    path = params.get("path")
    if not path:
        raise SidecarError("ENOENT_SOURCE", "未提供数据源 path")
    p = Path(path)
    if not p.exists():
        raise SidecarError("ENOENT_SOURCE", f"数据源文件不存在: {path}")
    encoding = params.get("encoding") or "utf-8-sig"
    try:
        raw = p.read_bytes()
    except OSError as exc:
        raise SidecarError("ENOENT_SOURCE", f"读取数据源失败: {exc}")

    suffix = p.suffix.lower()
    if suffix == ".xlsx":
        header, norm_rows = _xlsx_table(raw)
    else:
        try:
            text = raw.decode(encoding)
        except (UnicodeDecodeError, LookupError) as exc:
            raise SidecarError("PARSE_ERROR", f"读取编码失败: {exc}")
        if suffix == ".json":
            header, norm_rows = _json_table(text)
        else:
            header, norm_rows = _csv_table(text)
    width = len(header)

    schema = [
        {"name": header[i], "type": _infer_type([str(r[i]) for r in norm_rows])}
        for i in range(width)
    ]
    cache_path = params.get("cache_path") or "cache/ingested.json"
    cp = Path(cache_path)
    cp.parent.mkdir(parents=True, exist_ok=True)
    cache = {
        "source_id": params.get("source_id", ""),
        "columns": header,
        "schema": schema,
        "rows": norm_rows,
        "row_count": len(norm_rows),
    }
    cp.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")

    return {
        "schema": schema,
        "rows": len(norm_rows),
        "checksum_sha256": hashlib.sha256(raw).hexdigest(),
        "cache_path": str(cp).replace("\\", "/"),
    }


# ---------- data_view ----------

def handle_data_view(params: dict) -> dict:
    cache_path = params.get("cache_path")
    if not cache_path or not Path(cache_path).exists():
        raise SidecarError("ENOENT_SOURCE", f"cache 不存在: {cache_path}")
    cache = json.loads(Path(cache_path).read_text(encoding="utf-8"))
    columns = params.get("columns") or cache.get("columns", [])
    rows = cache.get("rows", [])
    limit = params.get("limit")
    if isinstance(limit, int) and limit > 0:
        rows = rows[:limit]
    # 按 columns 投影
    idx = [cache.get("columns", []).index(c) for c in columns if c in cache.get("columns", [])]
    projected = [[r[i] for i in idx] for r in rows] if idx else rows
    return {"columns": columns, "rows": projected, "row_count": len(projected)}


# ---------- render ----------

def _svg_escape(s: str) -> str:
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;"))


def _fmt_num(v) -> str:
    try:
        f = float(v)
        return str(int(f)) if f.is_integer() else f"{f:.2f}"
    except (ValueError, TypeError):
        return str(v)


CHART_PALETTE = ["#1F5FBF", "#0E7C86", "#C2410C", "#2E7D32", "#6D4AA6", "#64748B"]
CHART_FONT = "Microsoft YaHei UI, Segoe UI, sans-serif"


def _nice_ticks(lo: float, hi: float, count: int = 5) -> list:
    import math
    if not (hi > lo):
        hi = lo + 1.0
    raw = (hi - lo) / max(1, count)
    mag = 10 ** math.floor(math.log10(raw)) if raw > 0 else 1.0
    step = 10 * mag
    for m in (1, 2, 2.5, 5, 10):
        if raw <= m * mag + 1e-12:
            step = m * mag
            break
    start = math.floor(lo / step + 1e-9) * step
    ticks = []
    t = start
    while t <= hi + step * 0.001 and len(ticks) < 40:
        ticks.append(round(t, 10))
        t += step
    if ticks and ticks[-1] < hi - 1e-9:
        ticks.append(round(ticks[-1] + step, 10))
    return ticks


def _chart_palette(opts: dict) -> list:
    p = opts.get("palette")
    if isinstance(p, list):
        clean = [str(c).strip() for c in p if isinstance(c, str) and c.strip().startswith("#")]
        if len(clean) >= 2:
            return clean
    return CHART_PALETTE


def _ref_value(opts: dict):
    r = opts.get("ref_line")
    if isinstance(r, dict):
        r = r.get("value")
    try:
        return float(r)
    except (TypeError, ValueError):
        return None


def _legend_items(x: float, y: float, items: list, colors: list, width: float) -> str:
    """横向图例（靠右对齐），items 为系列名列表。"""
    if not items:
        return ""
    est = [max(40.0, len(str(t)) * 17 + 34) for t in items]
    total = sum(est)
    cx = max(x + 10, x + width - total)
    parts = []
    for label, c, w in zip(items, colors, est):
        parts.append(f'<rect x="{cx:.1f}" y="{y - 14:.1f}" width="18" height="18" rx="3" fill="{_svg_escape(c)}"/>')
        parts.append(f'<text x="{cx + 26:.1f}" y="{y:.1f}" font-size="18" font-family="{CHART_FONT}" fill="#57606A">{_svg_escape(label)}</text>')
        cx += w
    return "".join(parts)


def _pie_svg(labels: list, values: list, width: int, height: int, title: str, opts: dict) -> str:
    import math
    colors = _chart_palette(opts)
    total = sum(max(0.0, v) for v in values)
    cx, cy, r = width * 0.36, height * 0.55, min(width * 0.32, height * 0.36)
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        '<rect width="100%" height="100%" fill="#fff"/>',
        f'<text x="{width / 2:.1f}" y="42" font-size="26" font-family="{CHART_FONT}" text-anchor="middle" fill="#24292F">{_svg_escape(title)}</text>',
    ]
    if total <= 0:
        parts.append(f'<text x="{width / 2:.1f}" y="{height / 2:.1f}" font-size="22" font-family="{CHART_FONT}" text-anchor="middle" fill="#57606A">无正值数据</text></svg>')
        return "".join(parts)
    show_labels = opts.get("data_labels", True) is not False
    a0 = -math.pi / 2
    for i, (lab, val) in enumerate(zip(labels, values)):
        v = max(0.0, float(val))
        if v <= 0:
            continue
        frac = v / total
        a1 = a0 + frac * 2 * math.pi
        color = colors[i % len(colors)]
        if frac >= 0.9999:
            parts.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r:.1f}" fill="{_svg_escape(color)}"/>')
        else:
            x0, y0 = cx + r * math.cos(a0), cy + r * math.sin(a0)
            x1, y1 = cx + r * math.cos(a1), cy + r * math.sin(a1)
            large = 1 if frac > 0.5 else 0
            parts.append(f'<path d="M{cx:.1f},{cy:.1f} L{x0:.1f},{y0:.1f} A{r:.1f},{r:.1f} 0 {large} 1 {x1:.1f},{y1:.1f} Z" fill="{_svg_escape(color)}" stroke="#fff" stroke-width="2"/>')
        if show_labels and frac >= 0.04:
            am = (a0 + a1) / 2
            lx, ly = cx + r * 0.64 * math.cos(am), cy + r * 0.64 * math.sin(am)
            parts.append(f'<text x="{lx:.1f}" y="{ly + 6:.1f}" font-size="18" font-family="{CHART_FONT}" text-anchor="middle" fill="#fff">{frac * 100:.0f}%</text>')
        a0 = a1
    # 右侧图例（扇区名称 + 数值）
    lx0, ly0 = width * 0.68, 140
    for i, (lab, val) in enumerate(zip(labels, values)):
        yy = ly0 + i * 34
        if yy > height - 30:
            break
        color = colors[i % len(colors)]
        parts.append(f'<rect x="{lx0:.1f}" y="{yy - 15:.1f}" width="18" height="18" rx="3" fill="{_svg_escape(color)}"/>')
        parts.append(f'<text x="{lx0 + 28:.1f}" y="{yy:.1f}" font-size="19" font-family="{CHART_FONT}" fill="#24292F">{_svg_escape(str(lab))} · {_fmt_num(val)}</text>')
    parts.append("</svg>")
    return "".join(parts)


def _category_svg(kind: str, labels: list, series: list, width: int, height: int, title: str, opts: dict) -> str:
    """直角坐标图表：bar / hbar / line / area / stacked-bar / combo。series = [{name, values}]。"""
    colors = _chart_palette(opts)
    horizontal = kind == "hbar"
    stacked = kind == "stacked-bar"
    is_combo = kind == "combo"
    pad_l = 100 if horizontal else 96
    pad_t = 104
    pad_r = 40
    pad_b = 84 if not horizontal else 60
    cw, ch = width - pad_l - pad_r, height - pad_t - pad_b

    if horizontal:
        lo0 = min([0.0] + [min(s["values"]) for s in series if s["values"]])
        hi0 = max([0.0] + [max(s["values"]) for s in series if s["values"]])
    else:
        if stacked:
            pos = [sum(max(0.0, s["values"][i] if i < len(s["values"]) else 0.0) for s in series) for i in range(len(labels))]
            neg = [sum(min(0.0, s["values"][i] if i < len(s["values"]) else 0.0) for s in series) for i in range(len(labels))]
            lo0, hi0 = min([0.0] + neg), max([0.0] + pos)
        else:
            lo0 = min([0.0] + [min(s["values"]) for s in series if s["values"]])
            hi0 = max([0.0] + [max(s["values"]) for s in series if s["values"]])
    ticks = _nice_ticks(lo0, hi0)
    lo, hi = ticks[0], ticks[-1]
    span = (hi - lo) or 1.0

    def val_pos(v: float) -> float:
        if horizontal:
            return pad_l + cw * (v - lo) / span
        return pad_t + ch - ch * (v - lo) / span

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        '<rect width="100%" height="100%" fill="#fff"/>',
        f'<text x="{width / 2:.1f}" y="42" font-size="26" font-family="{CHART_FONT}" text-anchor="middle" fill="#24292F">{_svg_escape(title)}</text>',
    ]
    if len(series) > 1 and opts.get("legend") is not False:
        parts.append(_legend_items(pad_l, 82, [s["name"] for s in series],
                                   [colors[i % len(colors)] for i in range(len(series))], cw))

    # 网格与刻度
    grid_on = opts.get("grid", True) is not False
    for t in ticks:
        if horizontal:
            x = val_pos(t)
            if grid_on and t != lo:
                parts.append(f'<line x1="{x:.1f}" y1="{pad_t}" x2="{x:.1f}" y2="{pad_t + ch}" stroke="#E5E7EB"/>')
            parts.append(f'<text x="{x:.1f}" y="{pad_t + ch + 26}" font-size="16" font-family="{CHART_FONT}" text-anchor="middle" fill="#57606A">{_fmt_num(t)}</text>')
        else:
            y = val_pos(t)
            if grid_on and t != lo:
                parts.append(f'<line x1="{pad_l}" y1="{y:.1f}" x2="{pad_l + cw}" y2="{y:.1f}" stroke="#E5E7EB"/>')
            parts.append(f'<text x="{pad_l - 12}" y="{y + 6:.1f}" font-size="16" font-family="{CHART_FONT}" text-anchor="end" fill="#57606A">{_fmt_num(t)}</text>')
    # 轴
    if horizontal:
        parts.append(f'<line x1="{val_pos(0):.1f}" y1="{pad_t}" x2="{val_pos(0):.1f}" y2="{pad_t + ch}" stroke="#8C959F"/>')
    else:
        parts.append(f'<line x1="{pad_l}" y1="{val_pos(0):.1f}" x2="{pad_l + cw}" y2="{val_pos(0):.1f}" stroke="#8C959F"/>')
    if opts.get("axis_x"):
        if horizontal:
            parts.append(f'<text x="{pad_l + cw:.1f}" y="{height - 16}" font-size="17" font-family="{CHART_FONT}" text-anchor="end" fill="#57606A">{_svg_escape(str(opts["axis_x"]))}</text>')
        else:
            parts.append(f'<text x="{pad_l + cw / 2:.1f}" y="{height - 14}" font-size="17" font-family="{CHART_FONT}" text-anchor="middle" fill="#57606A">{_svg_escape(str(opts["axis_x"]))}</text>')
    if opts.get("axis_y"):
        if horizontal:
            parts.append(f'<text x="18" y="{pad_t - 12}" font-size="17" font-family="{CHART_FONT}" fill="#57606A">{_svg_escape(str(opts["axis_y"]))}</text>')
        else:
            parts.append(f'<text x="22" y="{pad_t - 12}" font-size="17" font-family="{CHART_FONT}" fill="#57606A">{_svg_escape(str(opts["axis_y"]))}</text>')

    n = max(len(labels), 1)
    slot = (ch if horizontal else cw) / n
    labels_on = True
    show_vals = opts.get("data_labels") is True

    if kind in ("bar", "stacked-bar", "combo"):
        bars = [s for s in series] if (kind == "bar" and len(series) > 1) else ([series[-1]] if is_combo else series)
        if is_combo:
            bars = [series[0]]
        gcount = len(bars)
        for i, lab in enumerate(labels):
            if not horizontal:
                parts.append(f'<text x="{pad_l + i * slot + slot / 2:.1f}" y="{height - 46}" font-size="17" font-family="{CHART_FONT}" text-anchor="middle" fill="#57606A">{_svg_escape(str(lab))}</text>')
            else:
                parts.append(f'<text x="{pad_l - 12}" y="{pad_t + i * slot + slot / 2 + 6:.1f}" font-size="17" font-family="{CHART_FONT}" text-anchor="end" fill="#57606A">{_svg_escape(str(lab))}</text>')
            pos_base = 0.0
            neg_base = 0.0
            if stacked:
                for si, s in enumerate(series):
                    v = float(s["values"][i]) if i < len(s["values"]) else 0.0
                    if horizontal:
                        base = pos_base if v >= 0 else neg_base
                        v0, v1 = base, base + v
                        x0, x1 = sorted((val_pos(v0), val_pos(v1)))
                        y = pad_t + i * slot + slot * 0.18
                        parts.append(f'<rect x="{x0:.1f}" y="{y:.1f}" width="{max(0.5, x1 - x0):.1f}" height="{slot * 0.64:.1f}" fill="{_svg_escape(colors[si % len(colors)])}"/>')
                        if show_vals and abs(v) > 0:
                            parts.append(f'<text x="{(x0 + x1) / 2:.1f}" y="{y + slot * 0.42:.1f}" font-size="15" font-family="{CHART_FONT}" text-anchor="middle" fill="#fff">{_fmt_num(v)}</text>')
                        if v >= 0:
                            pos_base += v
                        else:
                            neg_base += v
                    else:
                        base = pos_base if v >= 0 else neg_base
                        v0, v1 = base, base + v
                        y0, y1 = sorted((val_pos(v0), val_pos(v1)))
                        x = pad_l + i * slot + slot * 0.2
                        parts.append(f'<rect x="{x:.1f}" y="{y0:.1f}" width="{slot * 0.6:.1f}" height="{max(0.5, y1 - y0):.1f}" fill="{_svg_escape(colors[si % len(colors)])}"/>')
                        if show_vals and abs(v) > 0:
                            parts.append(f'<text x="{x + slot * 0.3:.1f}" y="{(y0 + y1) / 2 + 6:.1f}" font-size="15" font-family="{CHART_FONT}" text-anchor="middle" fill="#fff">{_fmt_num(v)}</text>')
                        if v >= 0:
                            pos_base += v
                        else:
                            neg_base += v
                continue
            inner = slot * 0.68
            bw = inner / max(1, gcount)
            for gi, s in enumerate(bars):
                si = series.index(s)
                v = float(s["values"][i]) if i < len(s["values"]) else 0.0
                color = colors[si % len(colors)]
                if horizontal:
                    off = (i * slot + (slot - inner) / 2 + gi * bw)
                    x0, x1 = sorted((val_pos(0), val_pos(v)))
                    parts.append(f'<rect x="{x0:.1f}" y="{pad_t + off + bw * 0.12:.1f}" width="{max(0.5, x1 - x0):.1f}" height="{bw * 0.76:.1f}" fill="{_svg_escape(color)}"/>')
                    if show_vals:
                        parts.append(f'<text x="{x1 + 6:.1f}" y="{pad_t + off + bw * 0.62:.1f}" font-size="15" font-family="{CHART_FONT}" fill="#24292F">{_fmt_num(v)}</text>')
                else:
                    off = pad_l + i * slot + (slot - inner) / 2 + gi * bw
                    y0, y1 = sorted((val_pos(0), val_pos(v)))
                    parts.append(f'<rect x="{off:.1f}" y="{y0:.1f}" width="{bw:.1f}" height="{max(0.5, y1 - y0):.1f}" fill="{_svg_escape(color)}"/>')
                    if show_vals:
                        parts.append(f'<text x="{off + bw / 2:.1f}" y="{y0 - 7:.1f}" font-size="15" font-family="{CHART_FONT}" text-anchor="middle" fill="#24292F">{_fmt_num(v)}</text>')

    def line_series(s: dict, si: int, fill: bool) -> str:
        vals = s["values"]
        color = colors[si % len(colors)]
        pts = []
        for i in range(len(labels)):
            v = float(vals[i]) if i < len(vals) else 0.0
            if horizontal:
                x = val_pos(v)
                y = pad_t + i * slot + slot / 2
            else:
                x = pad_l + i * slot + slot / 2
                y = val_pos(v)
            pts.append((x, y, v))
        out = []
        if fill and len(pts) > 1:
            base = val_pos(0)
            if horizontal:
                poly = f"{base:.1f},{pts[0][1]:.1f} " + " ".join(f"{x:.1f},{y:.1f}" for x, y, _ in pts) + f" {base:.1f},{pts[-1][1]:.1f}"
            else:
                poly = f"{pts[0][0]:.1f},{base:.1f} " + " ".join(f"{x:.1f},{y:.1f}" for x, y, _ in pts) + f" {pts[-1][0]:.1f},{base:.1f}"
            out.append(f'<polygon points="{poly}" fill="{_svg_escape(color)}" fill-opacity="0.22" stroke="none"/>')
        if len(pts) > 1:
            out.append(f'<polyline points="{" ".join(f"{x:.1f},{y:.1f}" for x, y, _ in pts)}" fill="none" stroke="{_svg_escape(color)}" stroke-width="3"/>')
        for (x, y, v) in pts:
            out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="5" fill="{_svg_escape(color)}"/>')
            if show_vals:
                out.append(f'<text x="{x:.1f}" y="{y - 12:.1f}" font-size="15" font-family="{CHART_FONT}" text-anchor="middle" fill="#24292F">{_fmt_num(v)}</text>')
        return "".join(out)

    if kind == "line" or kind == "area":
        for si, s in enumerate(series):
            parts.append(line_series(s, si, kind == "area"))
    elif is_combo:
        for si, s in enumerate(series[1:], start=1):
            parts.append(line_series(s, si, False))

    # 水平柱图的类别标签
    if horizontal and kind == "hbar":
        for i, lab in enumerate(labels):
            parts.append(f'<text x="{pad_l - 12}" y="{pad_t + i * slot + slot / 2 + 6:.1f}" font-size="17" font-family="{CHART_FONT}" text-anchor="end" fill="#57606A">{_svg_escape(str(lab))}</text>')

    # 参考线
    rv = _ref_value(opts)
    if rv is not None and lo <= rv <= hi:
        if horizontal:
            x = val_pos(rv)
            parts.append(f'<line x1="{x:.1f}" y1="{pad_t}" x2="{x:.1f}" y2="{pad_t + ch}" stroke="#CF222E" stroke-width="2" stroke-dasharray="8 6"/>')
        else:
            y = val_pos(rv)
            parts.append(f'<line x1="{pad_l}" y1="{y:.1f}" x2="{pad_l + cw}" y2="{y:.1f}" stroke="#CF222E" stroke-width="2" stroke-dasharray="8 6"/>')
            rl = opts.get("ref_line")
            label = rl.get("label") if isinstance(rl, dict) else ""
            parts.append(f'<text x="{pad_l + cw - 6:.1f}" y="{y - 8:.1f}" font-size="15" font-family="{CHART_FONT}" text-anchor="end" fill="#CF222E">{_svg_escape(str(label or f"参考线 {_fmt_num(rv)}"))}</text>')
    parts.append("</svg>")
    return "".join(parts)


def _render_svg_native(params: dict) -> str:
    cache_path = params.get("cache_path")
    if not cache_path or not Path(cache_path).exists():
        raise SidecarError("ENOENT_SOURCE", f"cache 不存在: {cache_path}")
    cache = json.loads(Path(cache_path).read_text(encoding="utf-8"))
    columns = cache.get("columns", [])
    rows = cache.get("rows", [])
    if not columns or not rows:
        raise SidecarError("SCHEMA_MISMATCH", "cache 无数据")

    kind = (params.get("chart_type") or "bar").lower()
    if kind not in ("bar", "hbar", "line", "area", "pie", "stacked-bar", "combo", "scatter", "waterfall"):
        kind = "bar"
    if kind in ("scatter", "waterfall"):
        kind = "bar" if kind == "waterfall" else "line"
    label_col = params.get("label_column") or columns[0]
    vc = params.get("value_columns")
    cols_wanted = [str(c) for c in vc if str(c) in columns] if isinstance(vc, list) else []
    if not cols_wanted:
        v1 = params.get("value_column") or (columns[1] if len(columns) > 1 else columns[0])
        cols_wanted = [v1]
    label_col = label_col if label_col in columns else columns[0]
    cols_wanted = [c for c in cols_wanted if c != label_col]
    if not cols_wanted or cols_wanted[0] not in columns:
        cols_wanted = [c for c in columns if c != label_col][:1]
    if not cols_wanted:
        raise SidecarError("SCHEMA_MISMATCH", f"列不存在: {label_col} / {params.get('value_column')}")
    opts = params.get("options") if isinstance(params.get("options"), dict) else {}

    li = columns.index(label_col)
    labels = [str(r[li]) for r in rows]
    series = []
    for col in cols_wanted:
        vi = columns.index(col)
        vals = []
        for r in rows:
            try:
                vals.append(float(r[vi]))
            except (ValueError, TypeError):
                vals.append(0.0)
        series.append({"name": col, "values": vals})
    # 组合图/堆叠柱至少两系列：不足时自动补一个其它数值列
    if kind in ("combo", "stacked-bar") and len(series) < 2:
        for col in columns:
            if col in (label_col, cols_wanted[0]) or col in cols_wanted:
                continue
            vi = columns.index(col)
            vals = []
            for r in rows:
                try:
                    vals.append(float(r[vi]))
                except (ValueError, TypeError):
                    continue
            if len(vals) == len(rows):
                series.append({"name": col, "values": vals})
                break

    width = int(params.get("width") or 1600)
    height = int(params.get("height") or 900)
    title = params.get("title") or f"{cols_wanted[0]} by {label_col}"
    if kind == "pie":
        return _pie_svg(labels, series[0]["values"], width, height, title, opts)
    return _category_svg(kind, labels, series, width, height, title, opts)


def _render_matplotlib(params: dict) -> str:
    """执行用户脚本：从环境变量读 IO 路径，30s 超时；输出 SVG 文本。"""
    out_path = Path(params.get("output_rel") or "assets/render.svg")
    _run_script(params.get("script_rel"), params.get("cache_path"), str(out_path), params, "chart")
    return out_path.read_text(encoding="utf-8", errors="replace")


def handle_render(params: dict) -> dict:
    engine = (params.get("engine") or "svg-native").lower()
    if engine in ("matplotlib", "python", "script"):
        svg = _render_matplotlib(params)
    else:
        svg = _render_svg_native(params)
    return {"asset_svg": svg, "ok": True, "engine": engine}


# ---------- U3：table JSON 生产者（脚本表格） ----------

TABLE_KEY_RE = None  # 延迟编译


def _validate_table_json(text: str) -> dict:
    """校验脚本表格输出（V4 §17.2）：columns 非空且 key 唯一合法、rows 为对象数组。"""
    global TABLE_KEY_RE
    import re
    if TABLE_KEY_RE is None:
        TABLE_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
    if len(text.encode("utf-8")) > 2 * 1024 * 1024:
        raise SidecarError("SCHEMA_MISMATCH", "表格 JSON 超过 2 MB 上限")
    try:
        obj = json.loads(text)
    except Exception as exc:
        raise SidecarError("SCHEMA_MISMATCH", f"表格输出不是合法 JSON：{exc}")
    if not isinstance(obj, dict):
        raise SidecarError("SCHEMA_MISMATCH", "表格输出顶层必须是对象")
    cols = obj.get("columns")
    if not isinstance(cols, list) or not cols:
        raise SidecarError("SCHEMA_MISMATCH", "columns 必须是非空数组")
    seen = set()
    norm_cols = []
    for i, c in enumerate(cols):
        if isinstance(c, str):
            c = {"key": c, "title": c}
        if not isinstance(c, dict):
            raise SidecarError("SCHEMA_MISMATCH", f"columns[{i}] 必须是字符串或对象")
        key = str(c.get("key") or "")
        if not TABLE_KEY_RE.match(key):
            raise SidecarError("SCHEMA_MISMATCH", f"columns[{i}].key 不合法：{key!r}（需匹配 ^[A-Za-z_][A-Za-z0-9_]*$）")
        if key in seen:
            raise SidecarError("SCHEMA_MISMATCH", f"columns[{i}].key 重复：{key}")
        seen.add(key)
        ctype = str(c.get("type") or "text")
        if ctype not in ("text", "number", "date"):
            raise SidecarError("SCHEMA_MISMATCH", f"columns[{i}].type 非法：{ctype}")
        norm_cols.append({"key": key, "title": str(c.get("title") or key), "type": ctype})
    rows = obj.get("rows")
    if not isinstance(rows, list):
        raise SidecarError("SCHEMA_MISMATCH", "rows 必须是数组")
    if len(rows) > 5000:
        raise SidecarError("SCHEMA_MISMATCH", "rows 超过 5000 行上限：请截断并设置 truncated: true")
    for i, r in enumerate(rows[:5]):
        if not isinstance(r, dict):
            raise SidecarError("SCHEMA_MISMATCH", f"rows[{i}] 必须是对象")
    return {
        "title": str(obj.get("title") or ""),
        "columns": norm_cols,
        "rows": [r for r in rows if isinstance(r, dict)],
        "truncated": bool(obj.get("truncated")),
    }


_INLINE_RUNNER_SRC = r'''# -*- coding: utf-8 -*-
# 活板自动生成：内嵌表变量预加载包装器（不改变用户脚本行号：exec(compile(src, 原始脚本路径))）
import sys as _hb_sys

_TABLES = __HB_TABLES__
_SCRIPT = __HB_SCRIPT__


def _hb_mini_pandas():
    import csv as _csv

    class Series(list):
        def tolist(self):
            return list(self)

        @property
        def values(self):
            return list(self)

    class DataFrame:
        def __init__(self, columns, rows):
            self.columns = list(columns)
            self._rows = [list(r) for r in rows]

        @property
        def shape(self):
            return (len(self._rows), len(self.columns))

        @property
        def empty(self):
            return not self._rows

        @property
        def values(self):
            return [list(r) for r in self._rows]

        def __len__(self):
            return len(self._rows)

        def __iter__(self):
            return iter(self.columns)

        def __getitem__(self, key):
            if isinstance(key, str):
                if key not in self.columns:
                    raise KeyError(key)
                i = self.columns.index(key)
                return Series(r[i] for r in self._rows)
            if isinstance(key, (list, tuple)):
                idx = [self.columns.index(k) for k in key]
                return DataFrame(key, [[r[i] for i in idx] for r in self._rows])
            return Series(r[key] for r in self._rows)

        def get(self, key, default=None):
            return self[key] if key in self.columns else default

        def head(self, n=5):
            return DataFrame(self.columns, self._rows[:n])

        def to_dict(self, orient="dict"):
            if orient == "records":
                return [{c: r[i] for i, c in enumerate(self.columns)} for r in self._rows]
            if orient == "list":
                return {c: [r[i] for r in self._rows] for i, c in enumerate(self.columns)}
            return {c: {i: r[ci] for i, r in enumerate(self._rows)} for ci, c in enumerate(self.columns)}

        def iterrows(self):
            for i, r in enumerate(self._rows):
                yield i, Series(r)

        def itertuples(self, index=False, name="Pandas"):
            from collections import namedtuple
            NT = namedtuple(name, ["Index"] + self.columns) if index else namedtuple(name, self.columns)
            for i, r in enumerate(self._rows):
                yield NT(i, *r) if index else NT(*r)

        def __repr__(self):
            return "DataFrame(shape=%r, columns=%r)" % (self.shape, self.columns)

    def read_csv(path, **kwargs):
        delim = kwargs.get("sep") or kwargs.get("delimiter") or ","
        with open(path, "r", encoding=kwargs.get("encoding") or "utf-8-sig", newline="") as f:
            rd = list(_csv.reader(f, delimiter=delim))
        if not rd:
            return DataFrame([], [])
        cols = rd[0]
        rows = []
        for raw in rd[1:]:
            row = []
            for v in raw:
                s = v.strip()
                if s == "":
                    row.append("")
                else:
                    try:
                        row.append(int(s))
                    except ValueError:
                        try:
                            row.append(float(s))
                        except ValueError:
                            row.append(v)
            row += [""] * (len(cols) - len(row))
            rows.append(row[:len(cols)])
        return DataFrame(cols, rows)

    _DF = DataFrame
    _Series = Series
    _read_csv = read_csv

    class _Module:
        DataFrame = _DF
        Series = _Series
        read_csv = staticmethod(_read_csv)

        def __repr__(self):
            return "<pandas fallback (huoban inline)>"

    mod = _Module()
    _hb_sys.modules.setdefault("pandas", mod)
    return mod


try:
    import pandas as _hb_pd
except Exception:
    _hb_pd = _hb_mini_pandas()

_hb_globals = {
    "__name__": "__main__",
    "__file__": _SCRIPT,
    "__package__": None,
    "__cached__": None,
    "__builtins__": __builtins__,
}
_hb_sys.argv = [_SCRIPT]
for _var, _csv_path in _TABLES:
    _hb_globals[_var] = _hb_pd.read_csv(_csv_path)
with open(_SCRIPT, "r", encoding="utf-8") as _f:
    _src = _f.read()
exec(compile(_src, _SCRIPT, "exec"), _hb_globals)
'''


def _write_inline_csv(json_path: str) -> str:
    """把内嵌表缓存 JSON（columns + rows）写成临时 CSV，供 pandas.read_csv 读取。"""
    import csv
    with open(json_path, "r", encoding="utf-8") as f:
        obj = json.load(f)
    columns = [str(c) for c in (obj.get("columns") or [])]
    rows = obj.get("rows") or []
    csv_path = str(Path(json_path).with_suffix(".csv"))
    with open(csv_path, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(columns)
        for r in rows:
            if isinstance(r, dict):
                vals = [r.get(c, "") for c in columns]
            elif isinstance(r, (list, tuple)):
                vals = list(r[:len(columns)]) + [""] * max(0, len(columns) - len(r))
            else:
                vals = [r]
            w.writerow(["" if v is None else v for v in vals])
    return csv_path


def _run_script(script_rel: str, cache_path: str, out_path: str, params: dict, block_type: str = "chart") -> None:
    """执行包内脚本：通过环境变量传 IO 路径，30s 超时，非零退出即失败。
    inline_tables（[{var, json_path}]）非空时写临时包装器预加载变量（pandas.read_csv）后执行用户脚本。"""
    if not script_rel or not Path(script_rel).exists():
        raise SidecarError("ENOENT_SOURCE", f"脚本不存在: {script_rel}")
    out_p = Path(out_path)
    out_p.parent.mkdir(parents=True, exist_ok=True)
    # R19：脚本缺少输入数据时也提供合法的空缓存 JSON，避免读取不存在的文件直接崩溃
    input_path = Path(cache_path) if cache_path else None
    tmp_input = None
    if input_path is None or not input_path.exists():
        import tempfile
        fd, tmp_name = tempfile.mkstemp(prefix="huoban_input_", suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write('{"columns": [], "rows": [], "schema": []}')
        tmp_input = tmp_name
        input_path = Path(tmp_name)
    # 内嵌表变量预加载（勾选「使用内置数据表」时由 Rust 传入）
    tmp_runner = None
    cmd = [sys.executable, str(script_rel)]
    inline_tables = params.get("inline_tables") or []
    if inline_tables:
        try:
            pairs = []
            for item in inline_tables:
                var = str((item or {}).get("var") or "")
                jp = str((item or {}).get("json_path") or "")
                if not var or not jp or not Path(jp).exists():
                    continue
                pairs.append((var, _write_inline_csv(jp)))
            if pairs:
                import tempfile
                fd, runner_name = tempfile.mkstemp(prefix="_huoban_run_", suffix=".py")
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    f.write(_INLINE_RUNNER_SRC
                            .replace("__HB_TABLES__", repr(pairs))
                            .replace("__HB_SCRIPT__", repr(str(script_rel))))
                tmp_runner = runner_name
                cmd = [sys.executable, runner_name]
        except SidecarError:
            raise
        except Exception as e:
            raise SidecarError("INLINE_TABLE_ERROR", f"准备内嵌数据表失败：{e}")
    env = os.environ.copy()
    env.update({
        "HUOBAN_INPUT": str(input_path),
        "HUOBAN_OUTPUT": str(out_p),
        "HUOBAN_WIDTH": str(params.get("width") or 1600),
        "HUOBAN_HEIGHT": str(params.get("height") or 900),
        "HUOBAN_TITLE": str(params.get("title") or ""),
        "HUOBAN_LABEL_COLUMN": str(params.get("label_column") or ""),
        "HUOBAN_VALUE_COLUMN": str(params.get("value_column") or ""),
        "HUOBAN_BLOCK_TYPE": block_type,
        "HUOBAN_BLOCK_ID": str(params.get("block_id") or ""),
        "HUOBAN_SCRIPT": str(params.get("script_name") or Path(script_rel).name),
    })
    try:
        kw = {"creationflags": 0x08000000} if os.name == "nt" else {}
        proc = subprocess.run(
            cmd,
            env=env, capture_output=True, text=True, timeout=RENDER_TIMEOUT, **kw,
        )
    except subprocess.TimeoutExpired:
        raise SidecarError("SCRIPT_TIMEOUT", f"脚本执行超过 {RENDER_TIMEOUT}s（{script_rel}）")
    finally:
        if tmp_input:
            try:
                os.unlink(tmp_input)
            except OSError:
                pass
        if tmp_runner:
            try:
                os.unlink(tmp_runner)
            except OSError:
                pass
    if proc.returncode != 0:
        err = (proc.stderr or "").strip()[:4000] or (proc.stdout or "").strip()[:1000] or "脚本执行失败"
        raise SidecarError("SCRIPT_RUNTIME_ERROR", err)
    if not out_p.exists():
        raise SidecarError("SCRIPT_RUNTIME_ERROR", "脚本执行成功但未生成输出文件（请检查 HUOBAN_OUTPUT 写入）")


# ---------- pipeline（单进程跑完 ingest → render → data_view） ----------

def handle_pipeline(params: dict) -> dict:
    """一次启动完成 ingest → producer → data_view。
    producer=chart（默认）：内置 svg-native 或用户脚本出 SVG；
    producer=table：脚本输出 table JSON（V4 §17.2），校验后随结果返回 table。
    若 only_if_changed 且 expect_checksum 与本次文件校验和一致，直接返回 unchanged。"""
    ingest = handle_ingest({
        "source_id": params.get("source_id", ""),
        "path": params.get("path"),
        "encoding": params.get("encoding") or "utf-8-sig",
        "cache_path": params.get("cache_path"),
        "cache_json": params.get("cache_json"),
    })
    expected = params.get("expect_checksum") or ""
    if params.get("only_if_changed") and expected and ingest.get("checksum_sha256") == expected:
        return {"unchanged": True, "ingest": ingest}

    producer = (params.get("producer") or "chart").lower()
    engine = (params.get("engine") or "svg-native").lower()
    dv = handle_data_view({"cache_path": params.get("cache_path")})

    if producer == "table":
        script_rel = params.get("script_rel")
        if not script_rel:
            raise SidecarError("ENOENT_SOURCE", "脚本表格未绑定脚本")
        out_path = str(params.get("output_rel") or "table.json")
        _run_script(script_rel, params.get("cache_path"), out_path, params, "table")
        raw = Path(out_path).read_text(encoding="utf-8", errors="replace")
        table = _validate_table_json(raw)
        return {"unchanged": False, "ingest": ingest, "table": table, "data_view": dv}

    render_params = {
        "cache_path": params.get("cache_path"),
        "chart_type": params.get("chart_type") or "bar",
        "label_column": params.get("label_column"),
        "value_column": params.get("value_column"),
        "value_columns": params.get("value_columns"),
        "options": params.get("options"),
        "title": params.get("title") or "",
        "width": params.get("width"),
        "height": params.get("height"),
        "engine": engine,
    }
    if engine in ("matplotlib", "python", "script"):
        render_params["script_rel"] = params.get("script_path")
        render_params["output_rel"] = params.get("output_rel")
    svg = handle_render(render_params)["asset_svg"]
    return {"unchanged": False, "ingest": ingest, "render": {"asset_svg": svg, "ok": True, "engine": engine}, "data_view": dv}


# ---------- P7 导出 ----------

def handle_export_pptx(params: dict) -> dict:
    path = params.get("path")
    if not path:
        raise SidecarError("EXPORT_ERROR", "未提供导出路径 path")
    model = params.get("model")
    if not isinstance(model, dict):
        raise SidecarError("EXPORT_ERROR", "导出模型缺失")
    try:
        return write_pptx(path, model)
    except SidecarError:
        raise
    except Exception as exc:
        raise SidecarError("EXPORT_ERROR", f"生成 PPTX 失败: {exc}")


# ---------- U7 导入 ----------

def handle_import_document(params: dict) -> dict:
    """PPTX / DOCX → 活板文档对象 + 导入报告（V4 §19）。

    kind = "pptx" | "docx"；返回 {doc: {…, extras_b64}, report}。
    解析失败 / 超限抛 SidecarError("IMPORT_ERROR", …)，不产生半成品文档。
    """
    path = params.get("path")
    kind = str(params.get("kind") or "").strip().lower()
    if not path:
        raise SidecarError("IMPORT_ERROR", "未提供导入文件 path")
    if kind not in ("pptx", "docx"):
        raise SidecarError("IMPORT_ERROR", f"不支持的导入类型: {kind or '(空)'}（仅支持 pptx / docx）")
    try:
        if kind == "pptx":
            return import_pptx(str(path))
        return import_docx(str(path))
    except ImporterError as exc:
        raise SidecarError("IMPORT_ERROR", str(exc))
    except SidecarError:
        raise
    except Exception as exc:
        raise SidecarError("IMPORT_ERROR", f"导入失败: {exc}")


# ---------- dispatch ----------

def handle_hello(params: dict) -> dict:
    return {"hello": "from sidecar", "who": params.get("who", "?"), "engine": "huoban-sidecar-p3"}


def handle_font_subset(params: dict) -> dict:
    """#15：TTF 子集化——按文本提取所需字形，返回子集 TTF 字节（base64）。

    font_path：本机字体文件路径（绝对路径）；或 font_b64：字体文件的 base64。
    text：需要保留的字符；extra_chars：额外保留字符。
    """
    import base64
    from fontsubset import subset_ttf
    text = params.get("text") or ""
    extra_chars = params.get("extra_chars") or ""
    font_b64 = params.get("font_b64")
    if font_b64:
        raw = base64.b64decode(font_b64)
    else:
        font_path = params.get("font_path") or ""
        if not font_path or not Path(font_path).exists():
            raise SidecarError("ENOENT_SOURCE", f"字体文件不存在: {font_path}")
        raw = Path(font_path).read_bytes()
    out = subset_ttf(raw, text, extra_chars)
    return {"ok": True, "ttf_b64": base64.b64encode(out).decode("ascii"),
            "orig_bytes": len(raw), "subset_bytes": len(out)}


def handle_run_content(params: dict) -> dict:
    """#12：通用内容脚本——执行用户脚本，产物写到 output_path 并读回文本。

    脚本从环境变量取 IO：HUOBAN_INPUT（可选缓存 JSON）、HUOBAN_OUTPUT（产物路径）。
    产物为任意文本（JSON / SVG / 纯文本），原样返回给调用方写入 .hb extras。
    """
    script_rel = params.get("script_rel")
    if not script_rel or not Path(script_rel).exists():
        raise SidecarError("ENOENT_SOURCE", f"脚本不存在: {script_rel}")
    out_path = str(params.get("output_rel") or "")
    if not out_path:
        raise SidecarError("ENOENT_SOURCE", "未指定输出路径")
    cache_path = str(params.get("cache_path") or "")
    _run_script(script_rel, cache_path, out_path, params, params.get("block_type") or "text")
    raw = Path(out_path).read_text(encoding="utf-8", errors="replace")
    return {"ok": True, "content": raw, "length": len(raw)}


METHODS = {
    "hello": handle_hello,
    "ingest": handle_ingest,
    "data_view": handle_data_view,
    "render": handle_render,
    "pipeline": handle_pipeline,
    "run_content": handle_run_content,
    "font_subset": handle_font_subset,
    "export_pptx": handle_export_pptx,
    "import_document": handle_import_document,
}


def main():
    # 协议流固定 UTF-8：Windows 管道默认走本地编码（GBK），打包后中文会乱码/解析失败
    for stream in (sys.stdin, sys.stdout):
        try:
            stream.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            rid = req.get("id", 0)
            method = req.get("method")
            params = req.get("params") or {}
            handler = METHODS.get(method)
            if not handler:
                raise SidecarError("UNKNOWN_METHOD", f"未知方法: {method}")
            result = handler(params)
            resp = {"id": rid, "ok": True, "result": result}
        except SidecarError as e:
            resp = {"id": req.get("id", 0) if isinstance(locals().get("req"), dict) else 0,
                    "ok": False, "error": {"code": e.code, "message": e.message}}
        except Exception:
            resp = {"id": req.get("id", 0) if isinstance(locals().get("req"), dict) else 0,
                    "ok": False, "error": {"code": "INTERNAL", "message": traceback.format_exc()[-1500:]}}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
