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


def handle_ingest(params: dict) -> dict:
    path = params.get("path")
    if not path:
        raise SidecarError("ENOENT_SOURCE", "未提供数据源 path")
    p = Path(path)
    if not p.exists():
        raise SidecarError("ENOENT_SOURCE", f"数据源文件不存在: {path}")
    encoding = params.get("encoding") or "utf-8-sig"
    try:
        raw = p.read_bytes()
        text = raw.decode(encoding)
    except (UnicodeDecodeError, LookupError) as exc:
        raise SidecarError("PARSE_ERROR", f"读取编码失败: {exc}")

    try:
        reader = csv.reader(text.splitlines())
        rows_raw = list(reader)
    except csv.Error as exc:
        raise SidecarError("PARSE_ERROR", f"CSV 解析失败: {exc}")
    if not rows_raw:
        raise SidecarError("PARSE_ERROR", "CSV 为空")

    header = rows_raw[0]
    data_rows = [r for r in rows_raw[1:] if any(c.strip() for c in r)]
    # 补齐/截断每行到表头宽度
    width = len(header)
    norm_rows = [(r + [""] * width)[:width] for r in data_rows]

    schema = [
        {"name": header[i], "type": _infer_type([r[i] for r in norm_rows])}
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


def _svg_bar(labels: list[str], values: list[float], width: int, height: int, title: str) -> str:
    pad_l, pad_r, pad_t, pad_b = 70, 30, 50, 60
    cw, ch = width - pad_l - pad_r, height - pad_t - pad_b
    n = max(len(values), 1)
    vmax = max(values) if values and max(values) > 0 else 1
    vmin = min(0, min(values)) if values else 0
    span = vmax - vmin if vmax > vmin else 1
    slot = cw / n
    bw = slot * 0.6
    zero_y = pad_t + ch - (0 - vmin) / span * ch
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        '<rect width="100%" height="100%" fill="#fff"/>',
        f'<text x="{width/2}" y="30" font-size="26" font-family="sans-serif" text-anchor="middle" fill="#24292F">{_svg_escape(title)}</text>',
        f'<line x1="{pad_l}" y1="{zero_y:.1f}" x2="{width-pad_r}" y2="{zero_y:.1f}" stroke="#8C959F"/>',
    ]
    for i, (lab, val) in enumerate(zip(labels, values)):
        x = pad_l + i * slot + (slot - bw) / 2
        bar_h = abs(val) / span * ch
        y = pad_t + ch - (val - vmin) / span * ch if val >= 0 else zero_y
        color = "#1F6FEB" if val >= 0 else "#CF222E"
        parts.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bw:.1f}" height="{bar_h:.1f}" fill="{color}"/>')
        ty = y - 8 if val >= 0 else y + bar_h + 22
        parts.append(f'<text x="{x+bw/2:.1f}" y="{ty:.1f}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#24292F">{_fmt_num(val)}</text>')
        parts.append(f'<text x="{x+bw/2:.1f}" y="{height-24}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#57606A">{_svg_escape(lab)}</text>')
    parts.append("</svg>")
    return "".join(parts)


def _svg_line(labels: list[str], values: list[float], width: int, height: int, title: str) -> str:
    pad_l, pad_r, pad_t, pad_b = 70, 30, 50, 60
    cw, ch = width - pad_l - pad_r, height - pad_t - pad_b
    n = max(len(values), 1)
    vmax = max(values) if values else 1
    vmin = min(values) if values else 0
    if vmax == vmin:
        vmax, vmin = vmax + 1, vmin - 1
    span = vmax - vmin
    pts = []
    for i, val in enumerate(values):
        x = pad_l + (i * cw / max(n - 1, 1))
        y = pad_t + ch - (val - vmin) / span * ch
        pts.append((x, y))
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        '<rect width="100%" height="100%" fill="#fff"/>',
        f'<text x="{width/2}" y="30" font-size="26" font-family="sans-serif" text-anchor="middle" fill="#24292F">{_svg_escape(title)}</text>',
        f'<line x1="{pad_l}" y1="{pad_t+ch}" x2="{width-pad_r}" y2="{pad_t+ch}" stroke="#8C959F"/>',
    ]
    if len(pts) > 1:
        poly = " ".join(f"{x:.1f},{y:.1f}" for x, y in pts)
        parts.append(f'<polyline points="{poly}" fill="none" stroke="#1F6FEB" stroke-width="3"/>')
    for (x, y), lab, val in zip(pts, labels, values):
        parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="5" fill="#1F6FEB"/>')
        parts.append(f'<text x="{x:.1f}" y="{height-24}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#57606A">{_svg_escape(lab)}</text>')
        parts.append(f'<text x="{x:.1f}" y="{y-14:.1f}" font-size="16" font-family="sans-serif" text-anchor="middle" fill="#24292F">{_fmt_num(val)}</text>')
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
    label_col = params.get("label_column") or columns[0]
    value_col = params.get("value_column") or (columns[1] if len(columns) > 1 else columns[0])
    if label_col not in columns or value_col not in columns:
        raise SidecarError("SCHEMA_MISMATCH", f"列不存在: {label_col} / {value_col}")
    li, vi = columns.index(label_col), columns.index(value_col)

    labels, values = [], []
    for r in rows:
        labels.append(str(r[li]))
        try:
            values.append(float(r[vi]))
        except (ValueError, TypeError):
            values.append(0.0)

    width = int(params.get("width") or 1600)
    height = int(params.get("height") or 900)
    title = params.get("title") or f"{value_col} by {label_col}"
    if kind == "line":
        return _svg_line(labels, values, width, height, title)
    return _svg_bar(labels, values, width, height, title)


def _render_matplotlib(params: dict) -> str:
    """执行用户脚本：从环境变量读 IO 路径，30s 超时；输出 SVG 文本。"""
    script_rel = params.get("script_rel")
    cache_path = params.get("cache_path")
    if not script_rel or not Path(script_rel).exists():
        raise SidecarError("ENOENT_SOURCE", f"脚本不存在: {script_rel}")
    out_rel = params.get("output_rel")
    out_path = Path(out_rel or "assets/render.svg")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    env.update({
        "HUOBAN_INPUT": str(cache_path or ""),
        "HUOBAN_OUTPUT": str(out_path),
        "HUOBAN_WIDTH": str(params.get("width") or 1600),
        "HUOBAN_HEIGHT": str(params.get("height") or 900),
        # P7a：列选择 / 标题也下发给脚本，模板可直接复用界面选择的列
        "HUOBAN_TITLE": str(params.get("title") or ""),
        "HUOBAN_LABEL_COLUMN": str(params.get("label_column") or ""),
        "HUOBAN_VALUE_COLUMN": str(params.get("value_column") or ""),
    })
    try:
        kw = {"creationflags": 0x08000000} if os.name == "nt" else {}
        proc = subprocess.run(
            [sys.executable, str(script_rel)],
            env=env, capture_output=True, text=True, timeout=RENDER_TIMEOUT, **kw,
        )
    except subprocess.TimeoutExpired:
        raise SidecarError("SCRIPT_TIMEOUT", f"render 超过 {RENDER_TIMEOUT}s")
    if proc.returncode != 0:
        raise SidecarError("SCRIPT_RUNTIME_ERROR", proc.stderr.strip()[:2000] or "脚本执行失败")
    if not out_path.exists():
        raise SidecarError("SCRIPT_RUNTIME_ERROR", "脚本未生成输出文件")
    return out_path.read_text(encoding="utf-8", errors="replace")


def handle_render(params: dict) -> dict:
    engine = (params.get("engine") or "svg-native").lower()
    if engine in ("matplotlib", "python", "script"):
        svg = _render_matplotlib(params)
    else:
        svg = _render_svg_native(params)
    return {"asset_svg": svg, "ok": True, "engine": engine}


# ---------- pipeline（单进程跑完 ingest → render → data_view） ----------

def handle_pipeline(params: dict) -> dict:
    """一次启动完成三步，减少重复起进程的开销（Rust 侧 data_refresh 走这里）。
    若 only_if_changed 且 expect_checksum 与本次文件校验和一致，直接返回 unchanged（不渲染）。"""
    ingest = handle_ingest({
        "source_id": params.get("source_id", ""),
        "path": params.get("path"),
        "encoding": params.get("encoding") or "utf-8-sig",
        "cache_path": params.get("cache_path"),
    })
    expected = params.get("expect_checksum") or ""
    if params.get("only_if_changed") and expected and ingest.get("checksum_sha256") == expected:
        return {"unchanged": True, "ingest": ingest}
    engine = (params.get("engine") or "svg-native").lower()
    render_params = {
        "cache_path": params.get("cache_path"),
        "chart_type": params.get("chart_type") or "bar",
        "label_column": params.get("label_column"),
        "value_column": params.get("value_column"),
        "title": params.get("title") or "",
        "width": params.get("width"),
        "height": params.get("height"),
        "engine": engine,
    }
    if engine in ("matplotlib", "python", "script"):
        # 用户脚本（P7a）：脚本路径由 Rust 写到临时目录后传入，输出写到临时 SVG
        render_params["script_rel"] = params.get("script_path")
        render_params["output_rel"] = params.get("output_rel")
    svg = handle_render(render_params)["asset_svg"]
    dv = handle_data_view({"cache_path": params.get("cache_path")})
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


# ---------- dispatch ----------

def handle_hello(params: dict) -> dict:
    return {"hello": "from sidecar", "who": params.get("who", "?"), "engine": "huoban-sidecar-p3"}


METHODS = {
    "hello": handle_hello,
    "ingest": handle_ingest,
    "data_view": handle_data_view,
    "render": handle_render,
    "pipeline": handle_pipeline,
    "export_pptx": handle_export_pptx,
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
