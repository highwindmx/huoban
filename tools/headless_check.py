"""P2–P7a 零构建前端无头验证：从 ui/index.html 派生诊断页，Edge headless 检查。

不修改源文件。起本地 HTTP 服务（ESM 需同源），注入 __TAURI__ mock（doc_open/doc_save/
data_refresh/export_pptx + print/fullscreen mock），验证：
  · P2/P4：画布居中(scale 贴合且舞台不溢出)、缩放、多页缩略图、备注在画布下方、图片导入、拖出画布
  · P5/P6：标注层、版式件（渲染、占位符、编号、编辑提交与取消、落盘、应用到所有页）
  · P7：备注栏折叠、导出 PDF 打印视图、导出 PPTX 模型（文字已编译/图表已栅格化/备注）、演示模式（翻页/N 备注/Esc）
  · P7a：模板加载、插入模板、可折叠脚本编辑器、编辑保存落盘、运行脚本、新建空白脚本
  · U1：外壳（顶栏/文件菜单/7 选项卡功能区/左侧导航分段/右侧图标栏+任务窗格/状态栏/设置对话框）
  · 零 JS 异常

用法：python tools/headless_check.py
"""

import functools
import http.server
import json
import os
import re
import subprocess
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UI = ROOT / "ui"
EDGE = Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe")
if not EDGE.exists():
    EDGE = Path("C:/Program Files/Microsoft/Edge/Application/msedge.exe")

def slide(sid, name, notes, blocks):
    return {"id": sid, "name": name, "notes": notes, "blocks": blocks}

def tblock(bid, text, y):
    return {"id": bid, "type": "text", "layer": "layout",
            "rect": {"x": 0.05, "y": y, "w": 0.9, "h": 0.1},
            "content": {"text": text, "style": "h1" if y < 0.1 else "body"}}

SVG_DIAG = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900">'
            '<rect width="1600" height="900" fill="white"/></svg>')
def cblock(bid):
    return {"id": bid, "type": "chart", "layer": "data",
            "rect": {"x": 0.1, "y": 0.2, "w": 0.8, "h": 0.6},
            "content": {"asset": "assets/chart1.svg", "chart_type": "bar",
                        "label_column": "region", "value_column": "revenue"}}

cache_diag = {
    "source_id": "src1",
    "columns": ["region", "revenue"],
    "rows": [["华东", "428"], ["华北", "356"], ["华南", "312"],
             ["西南", "198"], ["西北", "96"]],
    "row_count": 5,
}

def hblock(bid, text="诊断文档 · {title}", show_page=True):
    return {"id": bid, "type": "header", "layer": "layout",
            "rect": {"x": 0.05, "y": 0.02, "w": 0.9, "h": 0.05},
            "content": {"text": text, "show_page": show_page}}

def fblock(bid, text="内部资料 · 第 {page} / {total} 页"):
    return {"id": bid, "type": "footer", "layer": "layout",
            "rect": {"x": 0.05, "y": 0.94, "w": 0.9, "h": 0.045},
            "content": {"text": text}}

def capblock(bid, text, prefix="图", number=True, y=0.82):
    return {"id": bid, "type": "caption", "layer": "layout",
            "rect": {"x": 0.1, "y": y, "w": 0.8, "h": 0.05},
            "content": {"text": text, "prefix": prefix, "number": number}}

def refblock(bid):
    return {"id": bid, "type": "refs", "layer": "layout",
            "rect": {"x": 0.05, "y": 0.88, "w": 0.9, "h": 0.1},
            "content": {"title": "参考文献", "items": ["文献甲. 2026.", "文献乙. 2025."]}}

demo_doc = {
    "manifest": {
        "format": "hb", "format_version": 1, "doc_id": "diag-1",
        "title": "诊断文档", "canvas": "slide-16x9", "cache_format": "json",
        "created_at": "", "updated_at": "", "app_version": "0.1.0",
    },
    "content": {"slides": [
        slide("s1", "封面", "第1页备注", [
            hblock("h1"), tblock("b1", "封面标题", 0.05), cblock("c1"),
            capblock("cap1", "各区域年度营收"), refblock("ref1"), fblock("f1"),
        ]),
        slide("s2", "概览", "第2页备注", [
            hblock("h2"), tblock("b2", "概览标题", 0.05), tblock("b3", "要点一", 0.3),
            capblock("cap2", "图甲", y=0.55), capblock("cap3", "图乙", y=0.62),
            capblock("cap4", "无编号图题", prefix="", y=0.69), fblock("f2"),
        ]),
        slide("s3", "结论", "", [tblock("b4", "结论标题", 0.05)]),
    ]},
    "annotations": {"rules": [
        {"id": "r1", "target": "c1", "scope": "point", "when": "y == max(y)",
         "do": {"kind": "marker", "label": "峰值"}, "note": ""},
        {"id": "r2", "target": "c1", "scope": "point", "when": "y > 300",
         "do": {"kind": "highlight", "fill": "#FFD166"}, "note": ""},
        {"id": "r3", "target": "c1", "scope": "point", "when": "y >< 5",
         "do": {"kind": "label", "label": "坏规则"}, "note": ""},
    ]},
    "sources": {"sources": []},
    "layout": {"theme": "default", "font": {"family": "system-ui", "h1": 48, "body": 24},
               "grid": {"cols": 12, "gap": 0.02},
               "colors": {"primary": "#1F6FEB", "text": "#24292F"},
               "header": {"text": "诊断文档 · {title}", "show_page": True},
               "footer": {"text": "内部资料 · 第 {page} / {total} 页"}},
    "extras": {
        "assets/chart1.svg": list(SVG_DIAG.encode("utf-8")),
        "cache/src1.json": list(json.dumps(cache_diag, ensure_ascii=False).encode("utf-8")),
    },
}

html = (UI / "index.html").read_text(encoding="utf-8")

mock = r"""<script>
window.__TAURI__ = {
  core: {
    invoke: function (cmd, args) {
      if (cmd === 'doc_open') { window.__docOpenPath = args.path; return Promise.resolve({ ok: true, document: JSON.parse(JSON.stringify(__DOC_JSON__)) }); }
      if (cmd === 'ping') return Promise.resolve({ pong: true, ts: 'diag' });
      if (cmd === 'sidecar_hello') return Promise.resolve({ ok: true, payload: { hello: 'diag' } });
      if (cmd === 'doc_save') { window.__savedDoc = JSON.parse(JSON.stringify(args.document)); window.__docSavePath = args.path; return Promise.resolve({ ok: true }); }
      if (cmd === 'export_pptx') {
        window.__exportArgs = args;
        var sl = (args.payload && args.payload.slides) || [];
        var notes = 0, media = 0;
        sl.forEach(function (s) {
          if (s.notes) notes++;
          (s.blocks || []).forEach(function (b) { if (b.kind === 'image') media++; });
        });
        return Promise.resolve({ ok: true, path: args.path, slides: sl.length, notes: notes, media: media, bytes: 20480 });
      }
      if (cmd === 'data_refresh') {
        window.__refreshArgs = args;
        if (window.__refreshFail) return Promise.resolve({ ok: false, error: window.__refreshFail });
        return Promise.resolve({ ok: true, changed: true, document: args.document, data_view: __CACHE_JSON__, asset: args.assetName });
      }
      // U3：数据源向导 / 导入 / 脚本表格刷新（返回克隆文档 + 缓存视图）
      if (cmd === 'source_preview') {
        window.__previewArgs = args;
        if (window.__previewFail) return Promise.resolve({ ok: false, columns: [], rows: [], schema: null, row_count: 0, error: 'CSV 解析失败：模拟错误' });
        return Promise.resolve({ ok: true, columns: ['region', 'revenue', 'growth'],
          rows: [['华东', '428', '0.12'], ['华北', '356', '0.09'], ['华南', '312', '0.15']],
          schema: { types: { region: 'text', revenue: 'number', growth: 'number' } }, row_count: 3, error: null });
      }
      if (cmd === 'source_import') {
        window.__importArgs = args;
        var impDoc = JSON.parse(JSON.stringify(args.document));
        var sid = args.sourceId;
        var cache = { source_id: sid, columns: ['region', 'revenue'],
          rows: [['华东', '428'], ['华北', '356'], ['华南', '312'], ['西南', '198']], row_count: 4 };
        impDoc.extras = impDoc.extras || {};
        impDoc.extras['cache/' + sid + '.json'] = Array.from(new TextEncoder().encode(JSON.stringify(cache)));
        impDoc.sources = impDoc.sources || { sources: [] };
        var exSrc = (impDoc.sources.sources || []).filter(function (x) { return x.id === sid; })[0];
        if (!exSrc) {
          exSrc = { id: sid, name: args.name || '', type: 'csv', path: args.path, encoding: args.encoding,
            checksum_sha256: 'abcd1234efgh5678', watch: args.watch !== false, last_loaded: '', cache: 'cache/' + sid + '.json' };
          impDoc.sources.sources.push(exSrc);
        } else {
          exSrc.path = args.path; exSrc.watch = args.watch !== false;
          if (args.name) exSrc.name = args.name;
          exSrc.checksum_sha256 = 'abcd1234efgh5678';
        }
        return Promise.resolve({ ok: true, document: impDoc, data_view: cache, error: null });
      }
      if (cmd === 'data_refresh_table') {
        window.__tableRefreshArgs = args;
        if (window.__tableRefreshFail) return Promise.resolve({ ok: false, document: null, table: null, error: '表格脚本运行失败：模拟错误' });
        var tbDoc = JSON.parse(JSON.stringify(args.document));
        var tbTable = { title: '表格标题',
          columns: [{ key: 'region', title: '区域', type: 'text' }, { key: 'revenue', title: '营收', type: 'number' }, { key: 'rank', title: '排名', type: 'number' }],
          rows: [{ region: '华东', revenue: 428, rank: 1 }, { region: '华北', revenue: 356, rank: 2 }, { region: '华南', revenue: 312, rank: 3 }],
          truncated: false };
        tbDoc.extras = tbDoc.extras || {};
        tbDoc.extras['cache/tables/' + args.blockId + '.json'] = Array.from(new TextEncoder().encode(JSON.stringify(tbTable)));
        tbDoc.content.slides.forEach(function (s) {
          (s.blocks || []).forEach(function (b) {
            if (b.id === args.blockId) {
              b.binding = Object.assign({ source: args.sourceId || 'src1', script: '', output: '', refresh: 'on_source_change' }, b.binding || {}, { script: args.script, output: 'cache/tables/' + args.blockId + '.json' });
              if (b.content && b.content.mode === 'static') b.content.mode = 'source';
            }
          });
        });
        return Promise.resolve({ ok: true, document: tbDoc, table: tbTable, error: null });
      }
      // U1：本地状态 / 最近文档 / 原生对话框（未显式模拟时返回非字符串对象 → 前端判定插件不可用并回退）
      if (cmd === 'app_state_load') return Promise.resolve(window.__appState || {});
      if (cmd === 'app_state_save') { window.__appState = args.state; window.__appStateSaves = (window.__appStateSaves || 0) + 1; return Promise.resolve({ ok: true }); }
      if (cmd === 'recent_load') return Promise.resolve((window.__recentStore || []).map(function (x) { return Object.assign({}, x, { exists: String(x.path).indexOf('gone') < 0 }); }));
      if (cmd === 'recent_save') { window.__recentStore = args.items; return Promise.resolve({ ok: true }); }
      if (cmd === 'plugin:dialog|open') return Promise.resolve(window.__dialogOpen !== undefined ? window.__dialogOpen : { unsupported: true });
      if (cmd === 'plugin:dialog|save') return Promise.resolve(window.__dialogSave !== undefined ? window.__dialogSave : { unsupported: true });
      if (cmd === 'demo_path') return Promise.resolve('D:/Share/Scripts/Explore/huoban/examples/demo.hb');
      // U5：导出中心 / 演讲者视图
      if (cmd === 'save_files') { window.__saveFilesArgs = args; return Promise.resolve({ ok: true, count: args.files.length, bytes: args.files.length * 1024, dir: args.dir }); }
      if (cmd === 'reveal_path') { window.__revealArgs = args; return Promise.resolve({ ok: true }); }
      if (cmd === 'display_info') return Promise.resolve({ count: window.__monitorCount || 1, extended: (window.__monitorCount || 1) >= 2 });
      if (cmd === 'presenter_open') {
        window.__presenterOpens = (window.__presenterOpens || 0) + 1;
        return Promise.resolve(window.__presenterOpen !== undefined ? window.__presenterOpen : { ok: false, reason: '未检测到第二显示器', count: 1 });
      }
      if (cmd === 'presenter_update') { window.__presenterUpdates = (window.__presenterUpdates || 0) + 1; window.__presenterPayload = args.payload; return Promise.resolve({ ok: true }); }
      if (cmd === 'presenter_close') { window.__presenterCloses = (window.__presenterCloses || 0) + 1; return Promise.resolve({ ok: true }); }
      return Promise.resolve({ ok: true });
    }
  }
};
window.__printed = 0;
window.print = function () { window.__printed++; };
window.__fsEl = null;
window.__fsReq = 0;
Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: function () { return window.__fsEl; } });
document.documentElement.requestFullscreen = function () { window.__fsReq++; window.__fsEl = document.documentElement; return Promise.resolve(); };
document.exitFullscreen = function () { window.__fsEl = null; return Promise.resolve(); };
window.__errs = [];
window.onerror = function (m, s, l) { window.__errs.push('ERR:' + m + '@' + l); };
window.addEventListener('unhandledrejection', function (ev) {
  window.__errs.push('REJ:' + ((ev.reason && ev.reason.message) || ev.reason));
});
</script>
"""
mock = mock.replace("__DOC_JSON__", json.dumps(demo_doc, ensure_ascii=False))
mock = mock.replace("__CACHE_JSON__", json.dumps(cache_diag, ensure_ascii=False))
html = html.replace("</head>", mock + "</head>")

diag = r"""<script>
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function waitFor(cond, timeout) {
  return new Promise(function (resolve) {
    var t0 = Date.now();
    (function poll() {
      if (cond()) return resolve(true);
      if (Date.now() - t0 > (timeout || 5000)) return resolve(false);
      setTimeout(poll, 40);
    })();
  });
}
function rectOf(el) {
  if (!el) return null;
  var r = el.getBoundingClientRect();
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
}
function txt(sel) { var n = document.querySelector(sel); return n ? n.textContent : ''; }
function key(k) { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }
function keyMod(k, opts) { document.body.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, opts || {}))); }

(async function main() {
  var r = document.createElement('div'); r.id = '__r';
  var p6 = {}, p6b = {}, p7 = {}, p7a = {};
  await waitFor(function () { return !!window.__hbReady; }, 20000);
  await sleep(120);
  // U1 欢迎层：无文档时可见 + 空最近列表占位
  var w0 = {
    hidden: document.getElementById('welcome').hidden,
    display: getComputedStyle(document.getElementById('welcome')).display,
    rows: document.querySelectorAll('#welcome-recent-list .welcome-recent-row').length,
    empty: (document.getElementById('welcome-recent-list').textContent || '').indexOf('暂无最近文件') >= 0
  };
  document.getElementById('doc-path').value = 'diag.hb';
  document.getElementById('btn-open').click();
  await sleep(900);
  var w1 = document.getElementById('welcome').hidden;

  var before = document.querySelectorAll('.slide-item').length;
  document.getElementById('btn-add-slide').click();
  var after = document.querySelectorAll('.slide-item').length;
  // 跳回第 1 页（含 chart 块）再检查渲染
  var first = document.querySelector('.slide-item');
  if (first) first.click();

  // ---- P6 版式件初始渲染（第 1 页；此时共 4 页）----
  p6.hdrCount = document.querySelectorAll('.hb-block-header').length;
  p6.hdrText = txt('.hb-block-header .hb-text-inner');
  p6.hdrPage = txt('.hb-block-header .hb-header-page');
  p6.ftrText = txt('.hb-block-footer .hb-text-inner');
  p6.capPrefix = txt('.hb-block-caption .hb-caption-prefix');
  p6.capText = txt('.hb-block-caption .hb-caption-text');
  p6.refsTitle = txt('.hb-block-refs .hb-refs-title');
  p6.refsLines = document.querySelectorAll('.hb-block-refs .hb-ref-line').length;
  p6.layoutHdr = document.getElementById('layout-header-text').value;
  p6.layoutFtr = document.getElementById('layout-footer-text').value;

  var stage = document.querySelector('.hb-stage');
  var wrap = document.getElementById('stage-wrap');
  var sr = rectOf(stage);
  var wr = rectOf(wrap);
  var tr = stage ? stage.style.transform : 'none';
  var mm = /scale\(([0-9.]+)\)/.exec(tr);
  var scale = mm ? parseFloat(mm[1]) : -1;
  var stageInside = sr && wr
    ? (sr.x >= wr.x - 1 && sr.x + sr.w <= wr.x + wr.w + 1 && sr.y >= wr.y - 1 && sr.y + sr.h <= wr.y + wr.h + 1)
    : false;
  // 缩放：放大后 scale 应变大，点「适配」恢复原 scale
  document.getElementById('btn-zoom-in').click();
  var trIn = stage.style.transform;
  var mmIn = /scale\(([0-9.]+)\)/.exec(trIn);
  var scaleIn = mmIn ? parseFloat(mmIn[1]) : -1;
  document.getElementById('btn-zoom-fit').click();
  var trFit = stage.style.transform;
  var mmFit = /scale\(([0-9.]+)\)/.exec(trFit);
  var scaleFit = mmFit ? parseFloat(mmFit[1]) : -1;

  // 选中块出现缩放手柄；拖拽可把块拖出画布（left/top 变负）
  var blk = document.querySelector('.hb-block');
  var resizeHandle = 'no';
  var handlesOnlySelected = 'no';
  var draggedOut = false;
  if (blk) {
    blk.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 300, pointerId: 1 }));
    resizeHandle = blk.querySelector(':scope > .hb-resize') ? 'yes' : 'no';
    var allHandles = document.querySelectorAll('.hb-resize');
    var visibleHandles = 0;
    allHandles.forEach(function (h) {
      var cs = getComputedStyle(h);
      if (cs.display !== 'none' && cs.visibility !== 'hidden') visibleHandles++;
    });
    handlesOnlySelected = (allHandles.length === 8 && visibleHandles === 8 && blk.classList.contains('selected')) ? 'yes' : 'no';
    var sl = document.querySelector('.hb-slide');
    sl.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 60, clientY: 60, pointerId: 1 }));
    sl.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 60, clientY: 60, pointerId: 1 }));
    draggedOut = parseFloat(blk.style.left) < 0 || parseFloat(blk.style.top) < 0;
  }
  // 标注层应在打开文档后已从 cache 渲染：1 个峰值 marker + 3 个 highlight（y>300），坏规则不中断
  var annotMarker = document.querySelectorAll('.hb-block-chart .hb-annot-marker').length;
  var annotHighlight = document.querySelectorAll('.hb-block-chart .hb-annot-highlight').length;
  var anStatusText = (document.getElementById('an-status') || {}).textContent || '';

  var notesEl = document.getElementById('notes');
  var nr = rectOf(notesEl);
  var notesBelow = nr && wr ? (nr.y >= wr.y + wr.h - 3) : false;

  // ---- 图片导入模拟：新建图片块 → 选中 → 选文件 → 检查渲染 ----
  var pngBytes = (function () {
    var bin = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
    var a = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return a;
  })();
  function pickFile(name) {
    var f = new File([pngBytes], name, { type: 'image/png' });
    var dt = new DataTransfer(); dt.items.add(f);
    var inp = document.getElementById('file-image');
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }
  document.getElementById('btn-add-image').click();
  var added = document.querySelectorAll('.hb-block-image');
  var target = added[added.length - 1];
  if (target) {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 300, pointerId: 1 }));
    document.querySelector('.hb-slide').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 500, clientY: 300, pointerId: 1 }));
    pickFile('diag.png');
  }
  await sleep(1500);
  var imgBlocks = document.querySelectorAll('.hb-block-image');
  var selectedImport = { count: imgBlocks.length, dataSrc: 0, rendered: 0, missing: 0 };
  imgBlocks.forEach(function (b) {
    var im = b.querySelector('.hb-img');
    if (im && im.src.indexOf('data:image/png') === 0) selectedImport.dataSrc++;
    if (im && im.complete && im.naturalWidth > 0) selectedImport.rendered++;
  });
  selectedImport.missing = document.querySelectorAll('.hb-img-missing').length;

  // 未选中块直接导入：不应留下新的占位块（应复用空占位块或新建后替换）
  document.querySelector('.hb-slide').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5, pointerId: 1 }));
  document.getElementById('btn-add-image').click();
  pickFile('diag2.png');
  await sleep(1500);
  var afterImgs = document.querySelectorAll('.hb-block-image');
  var unselectedImport = { count: afterImgs.length, missing: document.querySelectorAll('.hb-img-missing').length, dataSrc: 0 };
  afterImgs.forEach(function (b) {
    var im = b.querySelector('.hb-img');
    if (im && im.src.indexOf('data:image/png') === 0) unselectedImport.dataSrc++;
  });

  // 缩放手柄仅在选中块显示
  var handlesTotal = document.querySelectorAll('.hb-resize').length;
  var handlesVisible = 0;
  document.querySelectorAll('.hb-resize').forEach(function (h) {
    var cs = getComputedStyle(h);
    if (cs.display !== 'none' && cs.visibility !== 'hidden') handlesVisible++;
  });
  var selectedCount = document.querySelectorAll('.hb-block.selected').length;

  // ---- P6 版式件动态验证 ----
  // 1) 翻到第 2 页：页码占位符与图题编号随页重算
  document.querySelectorAll('.slide-item')[1].click();
  p6b.hdrPage = txt('.hb-block-header .hb-header-page');
  p6b.ftr = txt('.hb-block-footer .hb-text-inner');
  p6b.prefixes = Array.prototype.map.call(
    document.querySelectorAll('.hb-block-caption .hb-caption-prefix'),
    function (n) { return n.textContent; }
  ).join('|');
  // 2) 回到第 1 页：双击页眉就地编辑（进入编辑显示原文 → 改字 → 失焦提交后展示编译值）
  document.querySelectorAll('.slide-item')[0].click();
  var hInner = document.querySelector('.hb-block-header .hb-text-inner');
  hInner.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  p6b.editRaw = hInner.textContent;
  p6b.editMode = String(hInner.isContentEditable);
  hInner.textContent = 'P6页眉 · 第{page}页 · {title}';
  hInner.blur();
  if (hInner.isContentEditable) hInner.dispatchEvent(new FocusEvent('blur'));
  p6b.afterEditDisplay = txt('.hb-block-header .hb-text-inner');
  p6b.afterEditRaw = document.querySelector('.hb-block-header .hb-text-inner').dataset.raw;

  // 3) Esc 取消编辑：不改模型，展示恢复
  var h2 = document.querySelector('.hb-block-header .hb-text-inner');
  h2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  h2.textContent = '不应保存';
  h2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  if (h2.isContentEditable) h2.dispatchEvent(new FocusEvent('blur'));
  p6b.afterEsc = txt('.hb-block-header .hb-text-inner');

  // 4) 选中图题 → 面板选项出现；前缀改「表」→ 重编号为 表 1
  var capEl = document.querySelector('.hb-block-caption');
  capEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 300, pointerId: 1 }));
  document.querySelector('.hb-slide').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 500, clientY: 300, pointerId: 1 }));
  p6b.optVisible = String(document.getElementById('opt-caption').style.display !== 'none');
  var preSel = document.getElementById('opt-cap-prefix');
  preSel.value = '表';
  preSel.dispatchEvent(new Event('change', { bubbles: true }));
  p6b.capAfterPrefix = txt('.hb-block-caption .hb-caption-prefix');

  // 5) 双击参考文献改条目（多行编辑 → 失焦提交 → 重建行）
  var refInner = document.querySelector('.hb-block-refs .hb-refs-inner');
  refInner.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  refInner.textContent = '新文献一\n新文献二';
  refInner.blur();
  if (refInner.isContentEditable) refInner.dispatchEvent(new FocusEvent('blur'));
  var linesAfter = document.querySelectorAll('.hb-block-refs .hb-ref-line');
  p6b.refsLines = linesAfter.length;
  p6b.refsFirst = linesAfter.length ? linesAfter[0].textContent : '';

  // 6) 页眉页脚应用到所有页 → 保存 → 检查落盘模型（占位符应保持原文）
  document.getElementById('btn-apply-chrome').click();
  document.getElementById('btn-save').click();
  await sleep(30);
  var saved = window.__savedDoc || null;
  if (saved) {
    var s1 = saved.content.slides[0], s3 = saved.content.slides[2];
    var h1b = s1.blocks.filter(function (b) { return b.type === 'header'; })[0] || {};
    var cap1b = s1.blocks.filter(function (b) { return b.type === 'caption'; })[0] || {};
    var ref1b = s1.blocks.filter(function (b) { return b.type === 'refs'; })[0] || {};
    p6b.savedHdrRaw = (h1b.content || {}).text || '';
    p6b.savedCapPrefix = (cap1b.content || {}).prefix || '';
    p6b.savedRefs = ((ref1b.content || {}).items || []).join('|');
    p6b.s3Hdr = String(s3.blocks.some(function (b) { return b.type === 'header'; }));
    p6b.s3Ftr = String(s3.blocks.some(function (b) { return b.type === 'footer'; }));
  }

  // 7) 面板按钮：本页已有页眉不重复；+图题 新增并自动选中
  document.getElementById('btn-add-header').click();
  p6b.hdrAfterDupClick = document.querySelectorAll('.hb-block-header').length;
  document.getElementById('btn-add-caption').click();
  p6b.capAfterAdd = document.querySelectorAll('.hb-block-caption').length;
  p6b.newCapOpt = String(document.getElementById('opt-caption').style.display !== 'none');

  // ================= P7 =================
  // 1) 备注栏折叠 / 展开
  var notesBar = document.querySelector('.notes-bar');
  document.getElementById('btn-notes-toggle').click();
  p7.notesCollapsed = String(notesBar.classList.contains('collapsed'));
  p7.notesHidden = String(getComputedStyle(document.getElementById('notes')).display === 'none');
  document.getElementById('btn-notes-toggle').click();
  p7.notesExpanded = String(!notesBar.classList.contains('collapsed') && getComputedStyle(document.getElementById('notes')).display !== 'none');

  // 2) 导出 PDF：构造打印视图（每页一个 .print-page）并调起 window.print
  window.__printed = 0;
  document.getElementById('btn-export-pdf').click();
  await waitFor(function () { return window.__printed > 0; }, 10000);
  await sleep(120);
  var printRoot = document.getElementById('print-root');
  p7.pdfPages = printRoot.querySelectorAll('.print-page').length;
  p7.pdfSlides = printRoot.querySelectorAll('.print-page .hb-slide').length;
  p7.pdfPrinted = window.__printed;
  var phEl = printRoot.querySelector('.print-page .hb-block-header .hb-text-inner');
  p7.pdfHeaderText = phEl ? phEl.textContent : '';
  p7.pdfHasChartImg = printRoot.querySelectorAll('.print-page .hb-block-chart img').length;
  p7.pdfAnnot = printRoot.querySelectorAll('.print-page .hb-annot').length;
  p7.pdfNoTextarea = String(printRoot.querySelectorAll('textarea').length === 0);
  p7.pdfStatus = document.getElementById('doc-status').textContent;

  // 3) 导出 PPTX：检查传给 Rust 的版面模型
  window.__exportArgs = null;
  document.getElementById('btn-export-pptx').click();
  await waitFor(function () { return !!window.__exportArgs; }, 15000);
  await waitFor(function () {
    var t = document.getElementById('doc-status').textContent || '';
    return t.indexOf('PPTX 已导出') >= 0 || t.indexOf('失败') >= 0;
  }, 5000);
  await sleep(80);
  var ex = window.__exportArgs;
  p7.pptxCalled = String(!!ex);
  if (ex) {
    var payload = ex.payload || {};
    var sl0 = (payload.slides || [])[0] || { blocks: [] };
    var blocks0 = sl0.blocks || [];
    var texts = [];
    var imgCount = 0, imgBytes = 0, imgExt = '';
    blocks0.forEach(function (b) {
      if (b.kind === 'text') {
        (b.paragraphs || []).forEach(function (p) {
          (p.runs || []).forEach(function (ru) { texts.push(ru.text); });
        });
      } else if (b.kind === 'image') {
        imgCount++;
        imgBytes += (b.data || '').length;
        if (!imgExt) imgExt = b.ext || '';
      }
    });
    p7.pptxPath = ex.path;
    p7.pptxSlides = (payload.slides || []).length;
    p7.pptxTitle = payload.title || '';
    p7.pptxNotes0 = sl0.notes || '';
    p7.pptxHeaderCompiled = String(texts.indexOf('P6页眉 · 第1页 · 诊断文档') >= 0);
    p7.pptxNoRawPlaceholder = String(!texts.some(function (t) { return t.indexOf('{page}') >= 0 || t.indexOf('{title}') >= 0; }));
    p7.pptxPageRun = String(texts.indexOf('第 1 / 4 页') >= 0);
    p7.pptxCaption = String(texts.some(function (t) { return t.indexOf('表 1') >= 0; }));
    p7.pptxImgCount = imgCount;
    p7.pptxImgExt = imgExt;
    p7.pptxImgBytes = imgBytes;
  }
  p7.pptxStatus = document.getElementById('doc-status').textContent;

  // 4) 演示模式：全屏覆盖层、键盘翻页、N 切换备注、Esc 退出
  document.getElementById('btn-present').click();
  await sleep(150);
  var pr = document.getElementById('present-root');
  p7.presentOpen = String(pr.classList.contains('open') && document.body.classList.contains('presenting'));
  p7.presentFs = window.__fsReq;
  p7.presentPage0 = txt('#present-root .present-page');
  p7.presentStageHdr = txt('#present-root .present-stage .hb-block-header .hb-text-inner');
  p7.presentStageAnnot = pr.querySelectorAll('.present-stage .hb-annot').length;
  key('ArrowRight');
  await sleep(60);
  p7.presentPage1 = txt('#present-root .present-page');
  p7.presentNotesShown0 = String(pr.classList.contains('show-notes'));
  key('n');
  await sleep(60);
  p7.presentNotesShown1 = String(pr.classList.contains('show-notes'));
  p7.presentNotesBody = txt('#present-root .pn-body');
  key('ArrowLeft');
  await sleep(60);
  p7.presentPageBack = txt('#present-root .present-page');
  p7.presentNotesBodyBack = txt('#present-root .pn-body');
  key('Escape');
  await sleep(100);
  p7.presentClosed = String(!pr.classList.contains('open') && !document.body.classList.contains('presenting'));
  p7.presentFsExited = String(window.__fsEl === null);

  // ================= P7a =================
  await waitFor(function () { return document.querySelectorAll('#tpl-select option').length >= 4; }, 12000);
  p7a.tplCount = document.querySelectorAll('#tpl-select option').length;

  // 1) 插入模板 → 生成 scripts/bar.py 并展开编辑器
  document.getElementById('btn-tpl-insert').click();
  await waitFor(function () { return document.getElementById('ds-script').value === 'scripts/bar.py'; }, 12000);
  await sleep(250);
  var drawer = document.getElementById('script-drawer');
  var ta = document.getElementById('sd-code');
  p7a.dsScript = document.getElementById('ds-script').value;
  p7a.drawerExpanded = String(!drawer.classList.contains('collapsed'));
  p7a.titleAfterInsert = txt('#sd-title');
  p7a.codeHasOutput = String(ta.value.indexOf('HUOBAN_OUTPUT') >= 0);
  p7a.codeHasBar = String(ta.value.indexOf('柱状图') >= 0);
  p7a.statusAfterInsert = txt('#sd-status');
  p7a.gutterLines = txt('#sd-lines').split('\n').length;

  // 2) 折叠 / 再展开
  document.getElementById('btn-script-toggle').click();
  p7a.collapsed = String(drawer.classList.contains('collapsed'));
  p7a.iconCollapsed = txt('#script-handle-icon');
  document.getElementById('btn-script-toggle').click();
  p7a.expandedAgain = String(!drawer.classList.contains('collapsed'));

  // 3) 编辑脚本 → 保存脚本（进 extras）→ 保存文档落盘
  ta.value = ta.value + '\n# edited-marker\n';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  p7a.dirtyTitle = txt('#sd-title');
  document.getElementById('btn-script-save').click();
  p7a.savedTitle = txt('#sd-title');
  p7a.savedStatus = txt('#sd-status');
  document.getElementById('btn-save').click();
  await sleep(40);
  var saved2 = window.__savedDoc;
  if (saved2 && saved2.extras && saved2.extras['scripts/bar.py']) {
    var stext = new TextDecoder().decode(new Uint8Array(saved2.extras['scripts/bar.py']));
    p7a.savedHasScript = String(stext.indexOf('# edited-marker') >= 0 && stext.indexOf('HUOBAN_OUTPUT') >= 0);
  }

  // 4) 运行并出图：data_refresh 带 script 参数；图表绑定写入 binding.script
  window.__refreshArgs = null;
  document.getElementById('btn-script-run').click();
  await waitFor(function () { return !!window.__refreshArgs; }, 10000);
  await sleep(500);
  p7a.refreshScript = window.__refreshArgs ? window.__refreshArgs.script : '';
  p7a.runStatus = txt('#sd-status');
  p7a.dvStatus = txt('#dv-status');
  document.getElementById('btn-save').click();
  await sleep(40);
  var saved3 = window.__savedDoc;
  if (saved3) {
    var ch = (saved3.content.slides[0].blocks || []).filter(function (b) { return b.type === 'chart'; })[0] || {};
    p7a.bindingScript = (ch.binding || {}).script || '';
  }

  // 5) 新建空白脚本：唯一命名、内容为空白模板
  document.getElementById('btn-script-new').click();
  await sleep(120);
  p7a.newScript = document.getElementById('ds-script').value;
  p7a.newCodeHasBlank = String(ta.value.indexOf('空白模板') >= 0);
  p7a.scriptOptions = document.querySelectorAll('#ds-script option').length;

  // ================= U1 外壳 =================
  var u1 = {};
  function clickSel(sel) { var n = document.querySelector(sel); if (n) n.click(); return n; }
  u1.hasShell = String(!!document.getElementById('app-shell') && !!document.querySelector('.titlebar') && !!document.querySelector('.statusbar'));
  u1.tabCount = document.querySelectorAll('.tab[data-tab]').length;
  // 文件菜单：初始隐藏 → 点击展开 → Esc 关闭
  var fm = document.getElementById('file-menu');
  u1.menuHidden0 = String(fm.hidden);
  document.getElementById('btn-file-menu').click();
  u1.menuOpen = String(!fm.hidden && document.getElementById('btn-file-menu').getAttribute('aria-expanded') === 'true');
  key('Escape');
  u1.menuClosedByEsc = String(fm.hidden);
  // 功能区选项卡切换
  clickSel('.tab[data-tab="insert"]');
  u1.insertActive = String(document.querySelector('.ribbon-panel[data-panel="insert"]').classList.contains('active') &&
    !document.querySelector('.ribbon-panel[data-panel="start"]').classList.contains('active'));
  clickSel('.tab[data-tab="start"]');
  u1.startBack = String(document.querySelector('.ribbon-panel[data-panel="start"]').classList.contains('active'));
  // 右侧图标栏 + 任务窗格切换 / 收起
  clickSel('.rail-btn[data-pane="data"]');
  u1.paneData = String(document.querySelector('.task-pane[data-pane="data"]').classList.contains('active') &&
    !document.getElementById('pane-wrap').classList.contains('collapsed'));
  clickSel('.rail-btn[data-pane="script"]');
  u1.paneScript = String(document.querySelector('.task-pane[data-pane="script"]').classList.contains('active'));
  clickSel('.rail-btn[data-pane="script"]');
  u1.paneCollapsed = String(document.getElementById('pane-wrap').classList.contains('collapsed'));
  clickSel('.rail-btn[data-pane="props"]');
  u1.paneProps = String(!document.getElementById('pane-wrap').classList.contains('collapsed') &&
    document.querySelector('.task-pane[data-pane="props"]').classList.contains('active'));
  // 功能区 data-cmd 委托（标注 tab → 规则管理器）
  clickSel('.tab[data-tab="annot"]');
  clickSel('.ribbon-panel[data-panel="annot"] [data-cmd="pane-annot"]');
  u1.ribbonCmd = String(document.querySelector('.task-pane[data-pane="annot"]').classList.contains('active'));
  clickSel('.rail-btn[data-pane="props"]');
  clickSel('.tab[data-tab="start"]');
  // 左侧导航分段（幻灯片 / 大纲）
  clickSel('.left-tab[data-left="outline"]');
  u1.outlineTab = String(!document.querySelector('.left-body[data-left-body="outline"]').hidden &&
    document.querySelector('.left-body[data-left-body="slides"]').hidden);
  clickSel('.left-tab[data-left="slides"]');
  u1.slidesTabBack = String(!document.querySelector('.left-body[data-left-body="slides"]').hidden);
  // 欢迎层（无文档显示 / 打开后收起）
  u1.welcome0 = String(!w0.hidden && w0.display !== 'none' && w0.rows === 0 && w0.empty);
  u1.welcome1 = String(w1 === true);
  // 设置对话框 + 开发字段（文档路径）移入设置、主界面不可见
  var dlg = document.getElementById('settings-dialog');
  var dp = document.getElementById('doc-path');
  u1.settingsHidden0 = String(dlg.hidden);
  u1.devFieldInSettings = String(dp.closest('#settings-dialog') === dlg && dp.offsetParent === null);
  clickSel('.titlebar [data-cmd="settings"]');
  u1.settingsOpen = String(!dlg.hidden);
  document.getElementById('btn-settings-close').click();
  u1.settingsClosed = String(dlg.hidden);

  // ---- U1 续：数据健康 / 外观主题 / 最近文档 / 原生对话框 / 数据面板 ----
  // 1) 状态栏数据健康：已打开文档 + 缓存数据视图 + 3 条规则（含 1 条异常）
  u1.healthClass = document.querySelector('.status-health').className;
  u1.healthText = (document.getElementById('status-data') || {}).textContent || '';
  // 2) 外观主题：设置 select → 暗色（落盘）；标题栏按钮切回亮色
  var themeSel = document.getElementById('ui-theme-mode');
  themeSel.value = 'dark';
  themeSel.dispatchEvent(new Event('change', { bubbles: true }));
  u1.themeDark = document.documentElement.getAttribute('data-ui-theme');
  u1.themeIcon = (document.getElementById('btn-theme-toggle') || {}).textContent;
  await waitFor(function () { return (window.__appState || {}).uiTheme === 'dark'; }, 3000);
  u1.themePersisted = String((window.__appState || {}).uiTheme || '');
  document.getElementById('btn-theme-toggle').click();
  u1.themeBack = document.documentElement.getAttribute('data-ui-theme');
  // 3) 最近文档：打开的文档已记入 recent；模拟含「文件已移动」条目并重渲染
  u1.recentStored = (window.__recentStore || []).map(function (x) { return x.path; }).join('|');
  window.__recentStore = [
    { path: 'Z:/gone/diag-missing.hb', title: '已移动文档', openedAt: '2026-12-01T10:00:00+08:00' },
    { path: 'D:/diag.hb', title: '诊断文档', openedAt: new Date().toISOString() }
  ];
  await window.__shell.reloadRecent();
  await sleep(80);
  u1.recentMenu = document.querySelectorAll('#file-menu-recent .menu-recent-row').length + '/' +
    document.querySelectorAll('#file-menu-recent .menu-recent-item.missing').length;
  u1.recentWelcome = document.querySelectorAll('#welcome-recent-list .welcome-recent-row').length;
  window.__docOpenPath = null;
  var recentOpen = document.querySelector('#file-menu-recent .menu-recent-item[data-open-path="D:/diag.hb"]');
  if (recentOpen) recentOpen.click();
  await sleep(150);
  u1.recentOpenedPath = window.__docOpenPath || '';
  u1.recentDocPath = document.getElementById('doc-path').value;
  var recentDel = document.querySelector('#file-menu-recent .menu-recent-del');
  if (recentDel) recentDel.click();
  await sleep(80);
  u1.recentAfterRemove = document.querySelectorAll('#file-menu-recent .menu-recent-row').length;
  // 4) 原生对话框（mock 返回字符串路径）：打开 / 另存为走所选路径
  window.__dialogOpen = 'D:/native/picked.hb';
  window.__docOpenPath = null;
  document.getElementById('btn-open').click();
  await sleep(180);
  u1.nativeOpenPath = window.__docOpenPath || '';
  window.__dialogOpen = undefined;
  window.__dialogSave = 'D:/native/saved-as.hb';
  window.__docSavePath = null;
  window.__shell.runCommand('save-as');
  await waitFor(function () { return !!window.__docSavePath; }, 3000);
  await sleep(60);
  u1.saveAsPath = window.__docSavePath || '';
  u1.saveAsDocPath = document.getElementById('doc-path').value;
  window.__dialogSave = undefined;
  // 5) 数据面板：CSV 路径 / 源 ID / 资产移入设置；主界面只显示文件名胶囊 + 选择按钮
  var csvEl = document.getElementById('ds-csv');
  var srcEl = document.getElementById('ds-source');
  var assetEl = document.getElementById('ds-asset');
  u1.devDataInSettings = String(csvEl.closest('#settings-dialog') === dlg && srcEl.closest('#settings-dialog') === dlg && assetEl.closest('#settings-dialog') === dlg);
  u1.pickCsvBtnInPane = String(!!document.querySelector('.task-pane[data-pane="data"] #btn-pick-csv'));
  document.getElementById('doc-status').textContent = '';
  document.getElementById('btn-pick-csv').click();
  await sleep(80);
  u1.pickCsvFallback = document.getElementById('doc-status').textContent;
  window.__dialogOpen = 'D:/data/clinical.csv';
  document.getElementById('btn-pick-csv').click();
  await sleep(100);
  window.__dialogOpen = undefined;
  u1.csvPicked = document.getElementById('ds-csv').value;
  u1.csvPill = document.getElementById('ds-file-name').textContent;

  // ================= U2 画布编辑体验 =================
  var u2 = {};
  var HB = window.__hb;
  function blkEl(id) {
    var els = document.querySelectorAll('#stage-wrap .hb-block');
    for (var i = 0; i < els.length; i++) if (els[i].dataset.blockId === id) return els[i];
    return null;
  }
  function slideEl() { return document.querySelector('.hb-slide'); }
  function docBlocks0() { return HB.getDoc().content.slides[0].blocks; }
  function selOne(id) {
    var el = blkEl(id);
    if (!el) return null;
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 300, pointerId: 1 }));
    slideEl().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 500, clientY: 300, pointerId: 1 }));
    return el;
  }
  // 先回到第 1 页并取消任何选中
  document.querySelectorAll('.slide-item')[0].click();
  await sleep(80);
  HB.editor.clearSelection();
  await sleep(30);

  // U2-1 单选 8 手柄 / Shift 加选 / 多选框 / Ctrl+A / Esc
  selOne('h1');
  u2.handles8 = document.querySelectorAll('.hb-resize').length;
  var b1el = blkEl('b1');
  b1el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, shiftKey: true, clientX: 500, clientY: 300, pointerId: 1 }));
  await sleep(30);
  u2.multiSel = document.querySelectorAll('.hb-block.selected').length + '/' + (document.querySelector('.hb-selection-box') ? 1 : 0);
  keyMod('a', { ctrlKey: true });
  await sleep(40);
  u2.selectAll = document.querySelectorAll('.hb-block.selected').length;
  keyMod('Escape');
  await sleep(30);
  u2.escClear = document.querySelectorAll('.hb-block.selected').length;

  // U2-2 撤销 / 重做（新增文本块 → 撤销回保存点 → 重做 → 撤销）
  var base0 = docBlocks0().length;
  document.getElementById('btn-add-text').click();
  await sleep(40);
  u2.addAfter = docBlocks0().length;
  u2.undoKeyEnabled = String(!document.getElementById('btn-undo').disabled);
  u2.undoTitleHasLabel = document.getElementById('btn-undo').title.indexOf('插入文本块') >= 0 ? 'yes' : document.getElementById('btn-undo').title;
  keyMod('z', { ctrlKey: true });
  await sleep(60);
  u2.undoCount = docBlocks0().length;
  u2.undoClean = document.getElementById('dirty-state').textContent;
  keyMod('y', { ctrlKey: true });
  await sleep(60);
  u2.redoCount = docBlocks0().length;
  keyMod('z', { ctrlKey: true });
  await sleep(60);
  u2.undoAgain = docBlocks0().length;

  // U2-3 文本格式（加粗 / 居中 / 颜色 / 样式 + 撤销还原）与迷你工具栏
  selOne('b1');
  await sleep(30);
  u2.miniVisible = String(!document.getElementById('mini-toolbar').hidden);
  u2.miniStyle = document.getElementById('mini-style').value;
  document.getElementById('btn-bold').click();
  await sleep(40);
  u2.boldClass = blkEl('b1').classList.contains('tb-bold');
  document.getElementById('btn-align-center').click();
  await sleep(40);
  u2.alignVal = blkEl('b1').querySelector('.hb-text-inner').style.textAlign;
  var colorSel2 = document.getElementById('text-color');
  colorSel2.value = 'primary';
  colorSel2.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(40);
  var b1now = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0];
  u2.colorVal = b1now.content.color || '';
  u2.colorRender = getComputedStyle(blkEl('b1').querySelector('.hb-text-inner')).color;
  var styleSel2 = document.getElementById('text-style');
  styleSel2.value = 'body';
  styleSel2.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(40);
  u2.styleBody = blkEl('b1').classList.contains('style-body');
  // 撤销一次：恢复 h1（颜色/加粗/居中仍在）
  keyMod('z', { ctrlKey: true });
  await sleep(60);
  selOne('b1');
  await sleep(30);
  var b1u = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0];
  u2.styleUndo = (b1u.content.style === 'h1' && b1u.content.bold === true && b1u.content.align === 'center' && b1u.content.color === 'primary') ? 'yes' : JSON.stringify(b1u.content);

  // U2-4 快速复制 / 复制粘贴 / 剪切
  var beforeDup = docBlocks0().length;
  document.getElementById('btn-duplicate').click();
  await sleep(50);
  var afterDupBlocks = docBlocks0();
  var dupLast = afterDupBlocks[afterDupBlocks.length - 1];
  u2.dupCount = afterDupBlocks.length - beforeDup;
  u2.dupOffset = (Math.abs(dupLast.rect.x - 0.07) < 1e-6 && Math.abs(dupLast.rect.y - 0.07) < 1e-6) ? 'yes' : JSON.stringify(dupLast.rect);
  u2.dupSelected = (HB.editor.getSelectedIds().length === 1 && HB.editor.getSelectedIds()[0] === dupLast.id) ? 'yes' : 'no';
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  u2.dupUndo = docBlocks0().length - beforeDup;
  selOne('b1');
  keyMod('c', { ctrlKey: true });
  keyMod('v', { ctrlKey: true });
  await sleep(50);
  var pasted = docBlocks0()[docBlocks0().length - 1];
  u2.pasteCount = docBlocks0().length - beforeDup;
  u2.pasteOffset = (Math.abs(pasted.rect.x - 0.07) < 1e-6 && pasted.content.text === '封面标题') ? 'yes' : JSON.stringify(pasted.rect);
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  selOne('b1');
  keyMod('x', { ctrlKey: true });
  await sleep(50);
  u2.cutRemoved = String(!docBlocks0().some(function (b) { return b.id === 'b1'; }));
  u2.cutStatus = document.getElementById('doc-status').textContent;
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  u2.cutUndo = String(docBlocks0().some(function (b) { return b.id === 'b1'; }));

  // U2-5 对齐 / 分布 / 层级 / 锁定
  HB.editor.selectMany(['b1', 'c1', 'cap1']);
  document.getElementById('btn-arr-left').click();
  await sleep(50);
  var rectsLeft = ['b1', 'c1', 'cap1'].map(function (id) { return docBlocks0().filter(function (b) { return b.id === id; })[0].rect.x; });
  u2.alignLeft = rectsLeft.every(function (x) { return Math.abs(x - 0.05) < 1e-6; }) ? 'yes' : rectsLeft.join(',');
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  HB.editor.selectMany(['b1', 'c1', 'cap1']);
  document.getElementById('btn-dist-v').click();
  await sleep(50);
  var chartY = docBlocks0().filter(function (b) { return b.id === 'c1'; })[0].rect.y;
  u2.distMid = Math.abs(chartY - 0.185) < 1e-3 ? 'yes' : String(chartY);
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  HB.editor.selectMany(['b1']);
  document.getElementById('btn-z-front').click();
  await sleep(50);
  var zBlocks = docBlocks0();
  u2.zFront = zBlocks[zBlocks.length - 1].id;
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  selOne('b1');
  document.getElementById('btn-lock').click();
  await sleep(50);
  var b1lock = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0];
  u2.locked = String(b1lock.locked === true && blkEl('b1').classList.contains('locked'));
  var lx0 = b1lock.rect.x;
  var lockEl = blkEl('b1');
  lockEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 300, pointerId: 1 }));
  slideEl().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 700, clientY: 300, pointerId: 1 }));
  slideEl().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 700, clientY: 300, pointerId: 1 }));
  await sleep(40);
  u2.lockedNoMove = String(Math.abs(docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].rect.x - lx0) < 1e-9);
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  u2.unlockUndo = String(!docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].locked);

  // U2-6 吸附参考线（拖 b1 左缘靠近 0.1 处其他块左缘 → 吸附到 0.1 并出现竖向参考线）
  selOne('b1');
  var bEl = blkEl('b1');
  var sc = HB.canvas.getScale();
  var movePx = (0.055) * 1920 * sc;
  bEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 300, pointerId: 1 }));
  slideEl().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 500 + movePx, clientY: 300, pointerId: 1 }));
  await sleep(30);
  var snapRect = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].rect;
  u2.snapX = Math.abs(snapRect.x - 0.1) < 1e-4 ? 'yes' : String(snapRect.x);
  u2.guideCount = document.querySelectorAll('.hb-slide > .hb-guide').length;
  u2.guideV = String(!!document.querySelector('.hb-slide > .hb-guide.v'));
  slideEl().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 500 + movePx, clientY: 300, pointerId: 1 }));
  await sleep(40);
  u2.guideGone = String(document.querySelectorAll('.hb-slide > .hb-guide').length === 0);
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  u2.snapUndo = String(Math.abs(docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].rect.x - 0.05) < 1e-6);

  // U2-7 8 向手柄缩放（se 手柄拖大） + Alt 关闭吸附不测，测增长与撤销
  selOne('b1');
  var hSe = blkEl('b1').querySelector(':scope > .hb-resize[data-dir="se"]');
  var w0 = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].rect.w;
  if (hSe) {
    hSe.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 300, pointerId: 1 }));
    slideEl().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 560, clientY: 300, pointerId: 1 }));
    slideEl().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 560, clientY: 300, pointerId: 1 }));
  }
  await sleep(50);
  var w1 = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].rect.w;
  u2.resizeGrow = w1 > w0 + 0.01 ? 'yes' : (w0 + '->' + w1);
  keyMod('z', { ctrlKey: true });
  await sleep(50);

  // U2-8 方向键微调（连续 3 次合并为 1 条历史）
  selOne('b1');
  var nx0 = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].rect.x;
  keyMod('ArrowRight'); keyMod('ArrowRight'); keyMod('ArrowRight');
  await sleep(60);
  var nx1 = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].rect.x;
  u2.nudgeMoved = nx1 > nx0 ? 'yes' : (nx0 + '->' + nx1);
  await sleep(900);
  keyMod('z', { ctrlKey: true });
  await sleep(60);
  var nx2 = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].rect.x;
  u2.nudgeUndoOne = Math.abs(nx2 - nx0) < 1e-9 ? 'yes' : String(nx2);

  // U2-9 右键菜单（图表块含刷新/数据窗格；文本块锁定操作）
  var cEl = blkEl('c1');
  cEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 240, clientY: 240 }));
  await sleep(40);
  u2.ctxVisible = String(!document.getElementById('ctx-menu').hidden);
  u2.ctxChartItems = String(!!document.querySelector('#ctx-menu [data-ctx="refresh-chart"]') && !!document.querySelector('#ctx-menu [data-ctx="open-data"]'));
  keyMod('Escape');
  await sleep(30);
  u2.ctxEscClosed = String(document.getElementById('ctx-menu').hidden);
  blkEl('b1').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 240, clientY: 240 }));
  await sleep(30);
  var ctxLock = document.querySelector('#ctx-menu [data-ctx="lock"]');
  u2.ctxHasLock = String(!!ctxLock);
  if (ctxLock) ctxLock.click();
  await sleep(50);
  u2.ctxLockDone = String(docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].locked === true);
  keyMod('z', { ctrlKey: true });
  await sleep(50);

  // U2-10 IME 保护：组合期间 Enter 不提交；组合结束后 Enter 提交；Esc 取消
  selOne('b1');
  HB.editor.editBlock('b1');
  await sleep(30);
  var innerB1 = blkEl('b1').querySelector('.hb-text-inner');
  u2.imeEditing = String(innerB1.isContentEditable);
  innerB1.textContent = 'IME文本';
  innerB1.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  innerB1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await sleep(20);
  u2.imeStayEditing = String(innerB1.isContentEditable);
  innerB1.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  innerB1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await sleep(40);
  var b1ime = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0];
  u2.imeCommitted = (b1ime.content.text === 'IME文本' && !blkEl('b1').querySelector('.hb-text-inner').isContentEditable) ? 'yes' : (b1ime.content.text + '/' + blkEl('b1').querySelector('.hb-text-inner').isContentEditable);
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  selOne('b1');
  HB.editor.editBlock('b1');
  await sleep(20);
  var inner2 = blkEl('b1').querySelector('.hb-text-inner');
  inner2.textContent = '不应保存';
  inner2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await sleep(20);
  u2.escCancel = (docBlocks0().filter(function (b) { return b.id === 'b1'; })[0].content.text === '封面标题' && blkEl('b1').querySelector('.hb-text-inner').textContent === '封面标题') ? 'yes' : blkEl('b1').querySelector('.hb-text-inner').textContent;

  // U2-11 缩略图 + 拖拽重排页面 + 撤销
  u2.thumbCount = document.querySelectorAll('#slide-list .slide-thumb').length;
  u2.thumbBlocks = document.querySelectorAll('#slide-list .thumb-stage .th-blk').length;
  u2.thumbHasChart = String(!!document.querySelector('#slide-list .thumb-stage .th-img img'));
  var orderBefore = HB.getDoc().content.slides.map(function (x) { return x.id; }).join(',');
  var items = document.querySelectorAll('#slide-list .slide-item');
  var r0 = items[0].getBoundingClientRect(), r1 = items[1].getBoundingClientRect();
  var sList = document.getElementById('slide-list');
  var pe = function (type, x, y, target) {
    (target || sList).dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, pointerId: 9, clientX: x, clientY: y
    }));
  };
  pe('pointerdown', r0.x + 40, r0.y + 20, items[0]);
  pe('pointermove', r1.x + 40, r1.y + r1.height * 0.75);
  u2.slideDropHint = String(!!document.querySelector('#slide-list .slide-item.drop-after, #slide-list .slide-item.drop-before'));
  pe('pointerup', r1.x + 40, r1.y + r1.height * 0.75);
  await sleep(80);
  var orderAfter = HB.getDoc().content.slides.map(function (x) { return x.id; }).join(',');
  u2.slideOrder = orderBefore + '__' + orderAfter;
  // U2-11b 左栏右键菜单
  var it0 = document.querySelectorAll('#slide-list .slide-item')[0];
  it0.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 220 }));
  u2.slideCtx = String(!document.getElementById('ctx-menu').hidden) + ':' + document.querySelectorAll('#ctx-menu [data-ctx^="slide-"]').length;
  var ctxDup = document.querySelector('#ctx-menu [data-ctx="slide-duplicate"]');
  if (ctxDup) ctxDup.click();
  await sleep(60);
  u2.slideCtxDup = String(document.querySelectorAll('#slide-list .slide-item').length);
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  keyMod('z', { ctrlKey: true });
  await sleep(60);
  u2.slideOrderUndo = HB.getDoc().content.slides.map(function (x) { return x.id; }).join(',');
  document.querySelectorAll('.slide-item')[0].click();
  await sleep(60);

  // U2-12 大纲点击选中文本块
  var outItem = document.querySelector('#outline-list .outline-item[data-block="b1"]');
  if (outItem) outItem.click();
  await sleep(40);
  u2.outlineSel = (HB.editor.getSelectedId() === 'b1' && blkEl('b1').classList.contains('selected')) ? 'yes' : 'no';

  // ================= U2+ 功能区自定义 =================
  var rc = {};
  document.querySelector('.titlebar [data-cmd="settings"]').click();
  await sleep(40);
  document.getElementById('btn-ribbon-custom').click();
  await sleep(60);
  var rdlg = document.getElementById('ribbon-dialog');
  rc.open = String(!rdlg.hidden);
  rc.tabsBefore = window.__ribbonCustom.getModel().tabs.map(function (t) { return t.id; }).join(',');
  document.querySelector('#rc-body [data-rc-tab-up="insert"]').click();
  await sleep(40);
  var m1 = window.__ribbonCustom.getModel();
  var tabInsert = document.querySelector('.tab[data-tab="insert"]');
  var tabStart = document.querySelector('.tab[data-tab="start"]');
  rc.tabMoved = (m1.tabs[0].id === 'insert' && tabInsert.style.order === '0' && tabStart.style.order === '1') ? 'yes' : (m1.tabs[0].id + '/' + tabInsert.style.order + '/' + tabStart.style.order);
  var cbHelp = document.querySelector('#rc-body [data-rc-tab-vis="help"]');
  cbHelp.checked = false;
  cbHelp.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(50);
  rc.tabHidden = String(document.querySelector('.tab[data-tab="help"]').style.display === 'none');
  // 选 start 选项卡调整组与命令
  document.querySelector('#rc-body [data-rc-pick="start"]').click();
  await sleep(40);
  var cbPdf = document.querySelector('#rc-body [data-rc-item-vis="btn-export-pdf"]');
  cbPdf.checked = false;
  cbPdf.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(50);
  rc.itemHidden = String(document.getElementById('btn-export-pdf').style.display === 'none');
  document.querySelector('#rc-body [data-rc-item-up="btn-present"]').click();
  await sleep(50);
  var m2 = window.__ribbonCustom.getModel();
  var gSlides = m2.groups.start.filter(function (g) { return g.items.some(function (it) { return it.id === 'btn-present'; }); })[0];
  var gi = gSlides.items.map(function (it) { return it.id; }).join(',');
  var domPresent = document.getElementById('btn-present');
  var domAddSlide = document.querySelector('.ribbon [data-cmd="add-slide"]');
  rc.itemMoved = (gi.indexOf('btn-present') === 0 && domPresent.style.order === '0' && domAddSlide.style.order === '1') ? 'yes' : (gi + '/' + domPresent.style.order + '/' + domAddSlide.style.order);
  // 隐藏剪贴板组
  var clipGroup = document.getElementById('btn-copy').closest('.rgroup');
  var clipGid = clipGroup.dataset.groupId;
  var cbGroup = document.querySelector('#rc-body [data-rc-group-vis="' + clipGid + '"]');
  cbGroup.checked = false;
  cbGroup.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(50);
  rc.groupHidden = String(clipGroup.style.display === 'none');
  rc.groupChildrenHidden = clipGroup.querySelectorAll('.rbtn').length + ':' +
    Array.from(clipGroup.querySelectorAll('.rbtn')).filter(function (b) { return b.style.display === 'none'; }).length;
  var cbGroup2 = document.querySelector('#rc-body [data-rc-group-vis="' + clipGid + '"]');
  cbGroup2.checked = true;
  cbGroup2.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(50);
  rc.groupChildrenRestored = Array.from(clipGroup.querySelectorAll('.rbtn')).filter(function (b) { return b.style.display === ''; }).length;
  var exportGid = document.getElementById('btn-export-pptx').closest('.rgroup').dataset.groupId;
  rc.parentIndeterminate = String(!!document.querySelector('#rc-body [data-rc-group-vis="' + exportGid + '"]').indeterminate);
  // 落盘（app_state.json 防抖 180ms）
  await waitFor(function () { return !!(window.__appState && window.__appState.ribbonCustom && window.__appState.ribbonCustom.tabs); }, 3000);
  var persisted = window.__appState.ribbonCustom || {};
  rc.persisted = ((persisted.tabs && persisted.tabs[0].id === 'insert') ? 'moved' : 'no') + '/' +
    ((persisted.tabs && persisted.tabs.filter(function (t) { return t.id === 'help'; })[0].hidden) ? 'hidden' : 'no');
  // 恢复默认
  document.getElementById('btn-ribbon-reset').click();
  await sleep(60);
  rc.reset = (document.querySelector('.tab[data-tab="help"]').style.display === '' &&
    document.getElementById('btn-export-pdf').style.display === '' &&
    clipGroup.style.display === '' &&
    window.__ribbonCustom.getModel().tabs[0].id === 'start') ? 'yes' : 'no';
  document.getElementById('btn-ribbon-done').click();
  await sleep(40);
  rc.closed = String(rdlg.hidden);
  document.getElementById('btn-settings-close').click();
  await sleep(40);

  // ================= U3：WPS 顶栏 / 多文档标签 / 数据工作台 / 表格块 =================
  var u3 = {};
  var topEl = document.querySelector('.shell-top');
  var quickRow = document.getElementById('quick-row');
  var quickAcc = topEl.querySelector('.quick-access');
  var tabRowEl = topEl.querySelector('.tab-row');
  var ribbonEl = document.querySelector('.ribbon');
  var qrBox = quickRow.getBoundingClientRect();
  var qaBox = quickAcc.getBoundingClientRect();
  var trBox = tabRowEl.getBoundingClientRect();
  var rbBox = ribbonEl.getBoundingClientRect();
  u3.wpsRow = (Math.abs(qaBox.top - trBox.top) < 4 && qaBox.right <= trBox.left + 1 &&
    Math.max(qaBox.bottom, trBox.bottom) <= rbBox.top + 1 && qrBox.height <= 44)
    ? 'yes' : [qaBox.top, trBox.top, qaBox.right, trBox.left, qrBox.height].join('/');
  u3.wpsBtns = ['btn-file-menu', 'btn-save', 'btn-undo', 'btn-redo'].every(function (id) {
    var el = document.getElementById(id);
    return !!el && quickAcc.contains(el);
  }) && !!quickAcc.querySelector('#dirty-state') ? 'yes' : 'no';
  u3.titlebarTabsOnly = (topEl.querySelector('.titlebar #doc-tabs') && topEl.querySelector('.titlebar #btn-new-tab') &&
    !topEl.querySelector('.titlebar #btn-save') && !topEl.querySelector('.titlebar .quick-access')) ? 'yes' : 'no';
  u3.docTitleMoved = (document.getElementById('doc-title').closest('#settings-dialog') === document.getElementById('settings-dialog') &&
    !document.querySelector('.titlebar #doc-title')) ? 'yes' : 'no';

  // 多文档标签：新建内存标签 / 独立撤销栈 / 切换 / 双击重命名 / 关闭确认 / 同路径去重 / 全关回欢迎层
  var tab0 = HB.docTabs.length;
  document.getElementById('btn-new-tab').click();
  await sleep(90);
  var newTabId = HB.getActiveTabId();
  u3.newTabCount = (HB.docTabs.length === tab0 + 1 && !!newTabId) ? 'yes' : 'no';
  u3.newTabBlank = (HB.getDoc().content.slides.length === 1 && HB.getDoc().content.slides[0].blocks.length === 0 &&
    document.getElementById('dirty-state').textContent.indexOf('已保存') >= 0) ? 'yes' : 'no';
  document.getElementById('btn-add-text').click();
  await sleep(70);
  u3.newTabDirty = (HB.getDoc().content.slides[0].blocks.length === 1 &&
    document.querySelector('.doc-tab.active').classList.contains('dirty') &&
    !document.getElementById('btn-undo').disabled) ? 'yes' : 'no';
  var otherTab = HB.docTabs.filter(function (t) { return t.id !== newTabId; })[0];
  document.querySelector('.doc-tab[data-tab-id="' + otherTab.id + '"]').click();
  await sleep(90);
  u3.tabSwitch = (HB.getActiveTabId() === otherTab.id && HB.docTabs.length === tab0 + 1 &&
    HB.getDoc().manifest.title !== '未命名' && HB.getDoc().content.slides.length !== 1) ? 'yes' : 'no';
  document.querySelector('.doc-tab[data-tab-id="' + newTabId + '"]').click();
  await sleep(90);
  u3.tabBack = (HB.getDoc().content.slides[0].blocks.length === 1 && !document.getElementById('btn-undo').disabled &&
    document.getElementById('dirty-state').textContent.indexOf('未保存') >= 0) ? 'yes' : 'no';
  document.querySelector('.doc-tab[data-tab-id="' + newTabId + '"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await sleep(60);
  var rnInput = document.querySelector('.doc-tab[data-tab-id="' + newTabId + '"] .doc-tab-rename');
  u3.tabRenameInput = rnInput ? 'yes' : 'no';
  if (rnInput) {
    rnInput.value = '方案草稿';
    rnInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await sleep(70);
  }
  u3.tabRenamed = (HB.getDoc().manifest.title === '方案草稿' &&
    document.querySelector('.doc-tab[data-tab-id="' + newTabId + '"] .doc-tab-title').textContent === '方案草稿' &&
    HB.docTabs.filter(function (t) { return t.id === newTabId; })[0].dirty === true) ? 'yes' : 'no';
  var origConfirm = window.confirm;
  window.__confirmYes = false;
  window.confirm = function () { return window.__confirmYes === true; };
  var beforeCloseCnt = HB.docTabs.length;
  document.querySelector('.doc-tab[data-tab-id="' + newTabId + '"] .doc-tab-close').click();
  await sleep(70);
  u3.closeCancelled = HB.docTabs.length === beforeCloseCnt ? 'yes' : 'no';
  window.__confirmYes = true;
  document.querySelector('.doc-tab[data-tab-id="' + newTabId + '"] .doc-tab-close').click();
  await sleep(100);
  u3.closeDirty = (HB.docTabs.length === beforeCloseCnt - 1 && HB.getActiveTabId() !== newTabId) ? 'yes' : 'no';
  window.confirm = origConfirm;
  var withPathTab = HB.docTabs.filter(function (t) { return t.path; })[0];
  var cntD = HB.docTabs.length;
  var rrOpen = await HB.openDocAt(withPathTab.path);
  await sleep(80);
  u3.dedup = (rrOpen === true && HB.docTabs.length === cntD && HB.getActiveTabId() === withPathTab.id) ? 'yes' : 'no';
  while (HB.docTabs.length) { if (!HB.closeTab(HB.docTabs[0].id, true)) break; }
  await sleep(70);
  u3.closeAll = (HB.docTabs.length === 0 && HB.getDoc() === null && document.getElementById('welcome').hidden === false &&
    !!document.querySelector('#doc-tabs .doc-tabs-empty')) ? 'yes' : 'no';
  await HB.openDocAt('diag.hb');
  await sleep(140);
  u3.reopened = (HB.docTabs.length === 1 && !!HB.getDoc() && HB.getDoc().manifest.title === '诊断文档' &&
    document.getElementById('welcome').hidden === true) ? 'yes' : 'no';

  // 数据工作台 + 添加数据源向导
  document.querySelector('.rail-btn[data-pane="data"]').click();
  await sleep(60);
  u3.wbEmpty = document.querySelector('#source-list').textContent.indexOf('还没有数据源') >= 0 ? 'yes' : 'no';
  document.getElementById('btn-add-source-ribbon').click();
  await sleep(60);
  var sdlg = document.getElementById('source-dialog');
  u3.wizardOpen = !sdlg.hidden ? 'yes' : 'no';
  window.__dialogOpen = 'D:/data/clinical.csv';
  document.getElementById('btn-src-pick').click();
  await sleep(100);
  window.__dialogOpen = undefined;
  u3.wizardPicked = (document.getElementById('src-file-pill').textContent === 'clinical.csv' &&
    document.getElementById('btn-src-confirm').disabled) ? 'yes' : 'no';
  document.getElementById('btn-src-preview').click();
  await sleep(140);
  u3.wizardPreview = (document.getElementById('src-preview-status').textContent.indexOf('解析成功') >= 0 &&
    !document.getElementById('btn-src-confirm').disabled &&
    document.querySelectorAll('#src-preview-table tbody tr').length === 3) ? 'yes' : 'no';
  document.getElementById('src-name').value = '临床数据';
  document.getElementById('btn-src-confirm').click();
  await sleep(200);
  var srcListNow = HB.getDoc().sources.sources;
  u3.wizardImported = (sdlg.hidden && srcListNow.length === 1 && srcListNow[0].id === 'src1' &&
    srcListNow[0].name === '临床数据' && window.__importArgs && window.__importArgs.sourceId === 'src1' &&
    window.__importArgs.name === '临床数据') ? 'yes' : 'no';
  u3.wbCard = (document.querySelectorAll('#source-list .source-card').length === 1 &&
    document.querySelector('#source-list .source-name').textContent === '临床数据' &&
    document.querySelectorAll('#source-preview tbody tr').length === 4 &&
    document.querySelectorAll('#source-fields .field-chip').length === 2 &&
    document.getElementById('source-preview-meta').textContent.indexOf('4 行') >= 0) ? 'yes' : 'no';

  // 表格块：内置渲染 / 排序 / 选列 / 静态 / 脚本 / 标注 / 错误保留 / 导出 / 源操作
  document.querySelector('.rail-btn[data-pane="props"]').click();
  await sleep(60);
  document.querySelectorAll('.slide-item')[0].click();
  await sleep(90);
  HB.editor.clearSelection();
  await sleep(30);
  document.getElementById('btn-add-table').click();
  await sleep(160);
  function tblBlock() {
    return HB.getDoc().content.slides.reduce(function (acc, sl) {
      return acc || (sl.blocks || []).filter(function (b) { return b.type === 'table'; })[0];
    }, null);
  }
  var tb0 = tblBlock();
  u3.tableAdded = (!!tb0 && tb0.id === 'tbl1' && HB.editor.getSelectedId() === 'tbl1' &&
    document.querySelectorAll('.hb-block-table .hb-table tbody tr').length === 4 &&
    document.querySelectorAll('.hb-block-table .hb-table thead th').length === 2 &&
    document.getElementById('opt-table').style.display !== 'none' &&
    document.getElementById('prop-ctx').style.display !== 'none' &&
    document.getElementById('prop-ctx-id').textContent === 'tbl1') ? 'yes' : 'no';
  u3.tableOptBuiltin = (document.getElementById('opt-table-producer').value === 'builtin' &&
    document.getElementById('opt-table-source').value === 'src1' &&
    document.getElementById('opt-table-cols').querySelectorAll('input[data-tbl-col]').length === 2) ? 'yes' : 'no';
  var sortColEl = document.getElementById('opt-table-sort-col');
  sortColEl.value = 'revenue';
  sortColEl.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(70);
  var orderEl = document.getElementById('opt-table-sort-order');
  orderEl.value = 'desc';
  orderEl.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(70);
  u3.tableSortDesc = (document.querySelector('.hb-block-table .hb-table tbody tr td').textContent === '华东' &&
    tblBlock().content.sort.column === 'revenue' && tblBlock().content.sort.order === 'desc') ? 'yes' : 'no';
  var orderEl2 = document.getElementById('opt-table-sort-order');
  orderEl2.value = 'asc';
  orderEl2.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(70);
  u3.tableSortAsc = document.querySelector('.hb-block-table .hb-table tbody tr td').textContent === '西南' ? 'yes' : 'no';
  var revCb = document.querySelector('#opt-table-cols input[data-tbl-col="revenue"]');
  revCb.checked = false;
  revCb.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(70);
  u3.tableColsOff = (document.querySelectorAll('.hb-block-table .hb-table thead th').length === 1 &&
    JSON.stringify(tblBlock().content.columns) === JSON.stringify(['region'])) ? 'yes' : 'no';
  var revCb2 = document.querySelector('#opt-table-cols input[data-tbl-col="revenue"]');
  revCb2.checked = true;
  revCb2.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(70);
  u3.tableColsOn = document.querySelectorAll('.hb-block-table .hb-table thead th').length === 2 ? 'yes' : 'no';
  var prodEl = document.getElementById('opt-table-producer');
  prodEl.value = 'static';
  prodEl.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(120);
  u3.tableStatic = (tblBlock().content.mode === 'static' && Array.isArray(tblBlock().content.rows) &&
    tblBlock().content.rows.length === 4 && document.querySelectorAll('.hb-block-table .hb-table tbody tr').length === 4 &&
    document.getElementById('opt-table-producer').value === 'static' &&
    document.getElementById('opt-table-script-row').style.display === 'none') ? 'yes' : 'no';
  prodEl = document.getElementById('opt-table-producer');
  prodEl.value = 'script';
  prodEl.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(function () { return !!window.__tableRefreshArgs; }, 4000);
  await sleep(160);
  var tbS = tblBlock();
  u3.tableScript = (!!tbS.binding && tbS.binding.script === 'scripts/table_blank.py' &&
    tbS.binding.output === 'cache/tables/tbl1.json' && tbS.content.mode === 'source' &&
    !!HB.getDoc().extras['scripts/table_blank.py'] &&
    window.__tableRefreshArgs.blockId === 'tbl1' && window.__tableRefreshArgs.sourceId === 'src1' &&
    document.querySelectorAll('.hb-block-table .hb-table tbody tr').length === 3 &&
    document.querySelectorAll('.hb-block-table .hb-table thead th').length === 3 &&
    document.getElementById('opt-table-status').textContent.indexOf('共 3 行') >= 0 &&
    document.getElementById('opt-table-producer').value === 'script' &&
    document.getElementById('opt-table-script-row').style.display !== 'none') ? 'yes' : 'no';

  // 表格 cell 标注（模板填充 / 高亮 / 标签 / 停用启用）
  document.querySelector('.rail-btn[data-pane="annot"]').click();
  await sleep(60);
  var anTpl = document.getElementById('an-template');
  anTpl.value = 'cell_high';
  anTpl.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  u3.anTplFill = (document.getElementById('an-scope').value === 'cell' &&
    document.getElementById('an-when').value === 'value > 400' &&
    document.getElementById('an-target').value === 'tbl1') ? 'yes' : 'no';
  document.getElementById('btn-add-rule').click();
  await sleep(100);
  u3.cellHigh = (document.querySelectorAll('.hb-block-table td.hb-cell-hl').length === 1 &&
    document.querySelectorAll('.hb-block-table td.hb-cell-hl[data-col="revenue"]').length === 1 &&
    document.getElementById('rule-list').textContent.indexOf('命中 1 处') >= 0) ? 'yes' : 'no';
  anTpl = document.getElementById('an-template');
  anTpl.value = 'cell_label';
  anTpl.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  document.getElementById('btn-add-rule').click();
  await sleep(100);
  u3.cellTag = (document.querySelectorAll('.hb-block-table .hb-cell-tag').length === 3 &&
    Array.prototype.every.call(document.querySelectorAll('.hb-block-table .hb-cell-tag'), function (n) { return n.textContent === '分类'; }) &&
    document.getElementById('rule-list').textContent.indexOf('命中 3 处') >= 0) ? 'yes' : 'no';
  var ruleHi = HB.getDoc().annotations.rules.filter(function (r) { return r.target === 'tbl1' && r.do && r.do.kind === 'highlight'; })[0];
  var tgl = document.querySelector('#rule-list input[data-toggle-rule="' + ruleHi.id + '"]');
  tgl.checked = false;
  tgl.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(90);
  u3.ruleDisabled = (ruleHi.enabled === false && document.querySelectorAll('.hb-block-table td.hb-cell-hl').length === 0 &&
    document.querySelectorAll('.hb-block-table .hb-cell-tag').length === 3 &&
    document.getElementById('rule-list').textContent.indexOf('已停用') >= 0) ? 'yes' : 'no';
  tgl = document.querySelector('#rule-list input[data-toggle-rule="' + ruleHi.id + '"]');
  tgl.checked = true;
  tgl.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(90);
  u3.ruleEnabled = (ruleHi.enabled !== false && document.querySelectorAll('.hb-block-table td.hb-cell-hl').length === 1 &&
    document.getElementById('rule-list').textContent.indexOf('命中 1 处') >= 0) ? 'yes' : 'no';

  // 脚本表格失败保留上次快照
  window.__tableRefreshFail = true;
  document.getElementById('opt-table-refresh').click();
  await sleep(160);
  var errBar = document.querySelector('.hb-block-table .hb-table-err-bar');
  u3.tableErrKeep = (!!errBar && errBar.textContent.indexOf('脚本出错，显示上次结果') >= 0 &&
    document.querySelectorAll('.hb-block-table .hb-table tbody tr').length === 3 &&
    document.getElementById('opt-table-status').textContent.indexOf('脚本出错') >= 0) ? 'yes' : 'no';
  window.__tableRefreshFail = false;
  document.getElementById('opt-table-refresh').click();
  await sleep(160);
  u3.tableErrRecover = (!document.querySelector('.hb-block-table .hb-table-err-bar') &&
    document.querySelectorAll('.hb-block-table .hb-table tbody tr').length === 3) ? 'yes' : 'no';

  // 导出模型含 table 块（消费统一 table JSON + cell 标注 → fill/tag）
  window.__exportArgs = null;
  document.getElementById('btn-export-pptx').click();
  await waitFor(function () { return !!window.__exportArgs; }, 6000);
  await sleep(100);
  var expBlocks = ((window.__exportArgs || {}).payload || {}).slides ? window.__exportArgs.payload.slides[0].blocks : [];
  var expTbl = expBlocks.filter(function (b) { return b.kind === 'table'; })[0];
  u3.exportTable = (!!expTbl && expTbl.columns.length === 3 && expTbl.rows.length === 3 &&
    expTbl.rows[0][1].text === '428' && String(expTbl.rows[0][1].fill || '').indexOf('rgba') === 0 &&
    expTbl.rows.some(function (r) { return r.some(function (c) { return c.tag === '分类'; }); })) ? 'yes' : (expTbl ? 'bad' : 'none');
  u3.exportTitle = expBlocks.some(function (b) {
    return b.kind === 'text' && JSON.stringify(b.paragraphs || []).indexOf('表格标题') >= 0;
  }) ? 'yes' : 'no';

  // 数据工作台源卡片操作：刷新 / 固化 / 监听 / 固化后不再刷新
  document.querySelector('.rail-btn[data-pane="data"]').click();
  await sleep(60);
  window.__importArgs = null;
  document.querySelector('#source-list [data-src-action="refresh"]').click();
  await sleep(180);
  u3.srcRefresh = (window.__importArgs && window.__importArgs.sourceId === 'src1' &&
    window.__importArgs.path === 'D:/data/clinical.csv' &&
    document.getElementById('doc-status').textContent.indexOf('刷新数据源成功') >= 0) ? 'yes' : 'no';
  document.querySelector('#source-list [data-src-action="snapshot"]').click();
  await sleep(110);
  var srcAfterSnap = HB.getDoc().sources.sources[0];
  u3.srcSnapshot = (srcAfterSnap.path === '' && srcAfterSnap.watch === false &&
    document.querySelector('#source-list .source-meta').textContent.indexOf('已固化快照') >= 0 &&
    document.getElementById('ds-csv').value === '' &&
    document.querySelectorAll('#source-preview tbody tr').length === 4) ? 'yes' : 'no';
  document.querySelector('#source-list [data-src-action="watch"]').click();
  await sleep(100);
  u3.srcWatch = (HB.getDoc().sources.sources[0].watch === true &&
    document.querySelector('#source-list [data-src-action="watch"]').textContent === '监听中') ? 'yes' : 'no';
  document.getElementById('doc-status').textContent = '';
  document.querySelector('#source-list [data-src-action="refresh"]').click();
  await sleep(110);
  u3.srcSnapshotRefresh = document.getElementById('doc-status').textContent.indexOf('已固化') >= 0 ? 'yes' : 'no';

  // ================= U4：模板中心 / 文档主题 / 空页占位 / 首次引导 =================
  var u4 = {};
  u4.tplCards = document.querySelectorAll('#template-cards .template-card:not([disabled])').length + '/' +
    document.querySelectorAll('#template-cards .template-card.disabled').length;
  u4.obVisible = String(!document.getElementById('onboard').hidden);
  document.getElementById('ob-next').click();
  document.getElementById('ob-next').click();
  document.getElementById('ob-next').click();
  u4.obClosed = String(document.getElementById('onboard').hidden);
  var expMod = await import('./export.js');
  var tplResults = [];
  for (var ti = 0; ti < HB.TEMPLATES.length; ti++) {
    var tdef = HB.TEMPLATES[ti];
    if (tdef.id === 'blank') continue;
    HB.openTemplate(tdef.id);
    await sleep(140);
    var td = HB.getDoc();
    var frozen = td.sources.sources[0].path === '' && td.sources.sources[0].watch === false;
    var hasSvg = !!Array.from(document.querySelectorAll('.hb-block-chart .hb-img'))
      .find(function (im) { return (im.src || '').indexOf('data:image/svg+xml') >= 0; });
    var anns = document.querySelectorAll('#stage-wrap .hb-annot').length;
    var tm = await expMod.buildPptxModel(td, HB.getDataView());
    tplResults.push(tdef.id + ':' + td.content.slides.length + 'p/' + (frozen ? 'frozen' : 'ext') +
      '/' + (hasSvg ? 'svg' : 'nosvg') + '/' + anns + 'a/' + tm.slides.length + 'x');
  }
  u4.tplResults = tplResults.join(',');
  HB.openTemplate('sales-weekly');
  await sleep(120);
  HB.setTheme('brief-blue');
  await sleep(60);
  var cssVars = getComputedStyle(document.documentElement);
  u4.themePrimary = cssVars.getPropertyValue('--doc-primary').trim();
  u4.themeTitleFont = cssVars.getPropertyValue('--doc-title-font').indexOf('Microsoft YaHei') >= 0 ? 'sans' : 'serif';
  u4.themeSaved = String(HB.getDoc().layout.theme.id === 'brief-blue');
  var expBlue = await expMod.buildPptxModel(HB.getDoc(), HB.getDataView());
  var h1Run = expBlue.slides[0].blocks.filter(function (b) {
    return b.kind === 'text' && b.paragraphs[0].runs[0].text === '本周区域营收概览';
  })[0].paragraphs[0].runs[0];
  u4.themeExport = expBlue.theme + '/' + expBlue.slides[0].background + '/' + h1Run.color + '/' + (h1Run.font || '');
  HB.setBackground('#FBF9F4');
  HB.setGrid(true);
  await sleep(60);
  u4.bgGrid = getComputedStyle(document.documentElement).getPropertyValue('--doc-bg').trim() + '/' +
    String(document.documentElement.classList.contains('doc-show-grid'));
  HB.onNew();
  await sleep(100);
  u4.emptyPh = String(!!document.querySelector('.hb-empty-page'));
  document.querySelector('.hb-empty-page [data-ep="title-body"]').click();
  await sleep(80);
  u4.emptyPhInserted = HB.getDoc().content.slides[0].blocks.length + '/' + String(!document.querySelector('.hb-empty-page'));

  // ================= U5：脚本任务窗格 / 导出中心 / 演示 HUD 与演讲者视图 =================
  var u5 = {};
  document.getElementById('btn-demo').click();
  await waitFor(function () { return (HB.getDoc().content.slides || []).length >= 4; }, 10000);
  await sleep(150);
  var sp = window.__hbScripts;
  var ps = window.__hbPresenter;

  // U5-A：文件列表 / 语法高亮 / 运行状态 / 输出折叠 / 错误行定位
  document.getElementById('btn-tpl-insert').click();
  await waitFor(function () { return document.querySelectorAll('#script-file-list .sp-file-item').length >= 1; }, 8000);
  await sleep(120);
  u5.fileListCount = document.querySelectorAll('#script-file-list .sp-file-item').length;
  u5.hlTokens = (document.querySelectorAll('#sd-hl .tok-kw').length > 0 && document.querySelectorAll('#sd-hl .tok-str').length > 0) ? 'yes' : 'no';
  window.__refreshArgs = null;
  document.getElementById('btn-script-run').click();
  await waitFor(function () { return !!window.__refreshArgs; }, 8000);
  await sleep(220);
  u5.runStateOk = document.getElementById('sp-run-state').textContent;
  u5.logCount = sp.getLogs().length;
  u5.bindHint = document.getElementById('script-bind-hint').textContent;
  u5.outputFold0 = String(document.getElementById('sp-output').hidden);
  document.getElementById('btn-sp-output-toggle').click();
  u5.outputFold1 = String(document.getElementById('sp-output').hidden);
  window.__refreshFail = 'SCRIPT_RUNTIME_ERROR: Traceback (most recent call last):\n  File "scripts/bar.py", line 7, in <module>\n    raise ValueError("boom")\nValueError: boom';
  await sp.runScript();
  u5.errLine = sp.getErrorLine();
  u5.errBtn = String(!document.getElementById('sp-error-line').hidden);
  document.getElementById('sp-error-line').click();
  u5.errState = document.getElementById('sp-run-state').textContent;
  u5.errOutputOpen = String(!document.getElementById('sp-output').hidden);
  window.__refreshFail = '';

  // U5-B：导出中心（格式 / 页范围 / PPTX 选项 / PNG 落盘 / 进度）
  var ecMod = await import('./export-center.js');
  u5.rangeCustom = ecMod.parsePageSpec({ mode: 'custom', text: '1-3,5' }, 6).pages.join(',');
  u5.rangeBad = ecMod.parsePageSpec({ mode: 'custom', text: '9' }, 4).error ? 'yes' : 'no';
  document.getElementById('btn-export-center').click();
  await sleep(60);
  u5.exOpen = String(!document.getElementById('export-dialog').hidden);
  document.querySelector('#ex-formats [data-fmt="pdf"]').click();
  u5.fmtPdf = String(!document.getElementById('ex-pdf-opts').hidden && document.getElementById('ex-pptx-opts').hidden);
  document.querySelector('#ex-formats [data-fmt="png"]').click();
  u5.fmtPng = String(!document.getElementById('ex-png-opts').hidden);
  document.querySelector('#ex-formats [data-fmt="pptx"]').click();
  document.querySelector('input[name="ex-range"][value="custom"]').click();
  document.getElementById('ex-range-text').value = '1,3';
  document.getElementById('ex-notes').checked = false;
  window.__exportArgs = null;
  document.getElementById('btn-ex-start').click();
  await waitFor(function () { return !!window.__exportArgs; }, 12000);
  await sleep(120);
  var pSl = window.__exportArgs.payload.slides;
  u5.pptxPages = pSl.length + '/' + pSl.map(function (s) { return s.notes ? 'N' : '-'; }).join('');
  u5.pptxProgress = document.getElementById('ex-progress-pct').textContent;
  document.querySelector('#ex-formats [data-fmt="png"]').click();
  document.querySelector('input[name="ex-range"][value="custom"]').click();
  document.getElementById('ex-range-text').value = '1-2';
  document.getElementById('ex-path').value = 'C:/tmp/hb-png';
  window.__saveFilesArgs = null;
  document.getElementById('btn-ex-start').click();
  await waitFor(function () { return !!window.__saveFilesArgs; }, 20000);
  await sleep(120);
  u5.pngFiles = window.__saveFilesArgs.files.length + '/' + window.__saveFilesArgs.files.map(function (f) { return f.path; }).join(',');
  u5.pngProgress = document.getElementById('ex-progress-pct').textContent;
  u5.pngReveal = String(!document.getElementById('btn-ex-reveal').hidden);

  // U5-C：演示 HUD（计时 / 黑屏 / 白屏 / 跳页 / 备注字号）与副屏回退 / 创建成功
  document.getElementById('btn-present').click();
  await sleep(140);
  u5.hud = String(!!document.querySelector('#present-root .present-hud') && document.querySelector('#present-root .hud-timer').textContent === '00:00');
  u5.speakerFallback = String(!ps.getState().speakerActive && (window.__presenterOpens || 0) > 0);
  key('b'); await sleep(30);
  u5.blankBlack = String(document.getElementById('present-root').classList.contains('blank-black'));
  key('b'); await sleep(30);
  key('w'); await sleep(30);
  u5.blankWhite = String(document.getElementById('present-root').classList.contains('blank-white'));
  key('w'); await sleep(30);
  u5.blankOff = String(!document.getElementById('present-root').classList.contains('blank-black') && !document.getElementById('present-root').classList.contains('blank-white'));
  key('g'); await sleep(30);
  u5.jumpOpen = String(ps.getState().jumping);
  document.getElementById('present-jump-input').value = '3';
  key('Enter'); await sleep(50);
  u5.jumpPage = ps.getIndex() + 1;
  key('n'); await sleep(30);
  document.querySelector('#present-root .pn-size[data-act="bigger"]').click();
  await sleep(30);
  u5.notesSize = ps.getState().notesSize;
  key('Escape'); await sleep(80);
  u5.presentClosed = String(!ps.isOpen() && (window.__presenterCloses || 0) > 0);
  window.__presenterOpen = { ok: true, reused: false, count: 2 };
  document.getElementById('btn-present-speaker').click();
  await sleep(160);
  u5.speakerOn = String(ps.getState().speakerActive && (window.__presenterUpdates || 0) > 0);
  key('Escape'); await sleep(60);
  window.__presenterOpen = { ok: false, reason: '未检测到第二显示器', count: 1 };

  r.setAttribute('data-r', [
    'errs:' + window.__errs.length,
    'errDetail:' + (window.__errs.join('|') || 'none'),
    'stage:' + (stage ? 'yes' : 'no'),
    'scale:' + scale,
    'stageInside:' + stageInside,
    'scaleIn:' + scaleIn,
    'scaleFit:' + scaleFit,
    'resizeHandle:' + resizeHandle,
    'handlesOnlySelected:' + handlesOnlySelected,
    'draggedOut:' + draggedOut,
    'annotMarker:' + annotMarker,
    'annotHighlight:' + annotHighlight,
    'anStatus:' + anStatusText,
    'stageOverflowX:' + (sr && wr ? (sr.x + sr.w - (wr.x + wr.w)) : 'na'),
    'sr:' + (sr ? sr.x + ',' + sr.y + ',' + sr.w + ',' + sr.h : 'na') +
      ',wr:' + (wr ? wr.x + ',' + wr.y + ',' + wr.w + ',' + wr.h : 'na') +
      ',tr:' + tr,
    'wrapW:' + (wr ? wr.w : 'na') + 'x' + (wr ? wr.h : 'na'),
    'slidesBefore:' + before + 'After:' + after,
    'page:' + document.getElementById('page-info').textContent,
    'notes:' + (notesEl ? notesEl.value : 'na'),
    'notesBelow:' + notesBelow,
    'importBtn:' + (document.getElementById('btn-import-image') ? 'yes' : 'no'),
    'leftPanel:' + (document.querySelector('.left .slide-list') ? 'yes' : 'no'),
    'outline:' + (document.getElementById('outline-list') ? 'yes' : 'no'),
    'chartBlock:' + (document.querySelector('.hb-block-chart') ? 'yes' : 'no'),
    'chartImg:' + (function () {
      var im = document.querySelector('.hb-block-chart .hb-img');
      return im && im.src.indexOf('data:image/svg+xml') === 0 ? 'yes' : 'no';
    })(),
    'imgSelCount:' + selectedImport.count,
    'imgSelData:' + selectedImport.dataSrc,
    'imgSelRendered:' + selectedImport.rendered,
    'imgSelMissing:' + selectedImport.missing,
    'imgUnselCount:' + unselectedImport.count,
    'imgUnselData:' + unselectedImport.dataSrc,
    'imgUnselMissing:' + unselectedImport.missing,
    'resizeHandlesTotal:' + handlesTotal,
    'resizeHandlesVisible:' + handlesVisible,
    'selectedCount:' + selectedCount,
    'p6HdrCount:' + p6.hdrCount,
    'p6HdrText:' + p6.hdrText,
    'p6HdrPage:' + p6.hdrPage,
    'p6FtrText:' + p6.ftrText,
    'p6CapPrefix:' + p6.capPrefix,
    'p6CapText:' + p6.capText,
    'p6RefsTitle:' + p6.refsTitle,
    'p6RefsLines:' + p6.refsLines,
    'p6LayoutHdr:' + p6.layoutHdr,
    'p6LayoutFtr:' + p6.layoutFtr,
    'p6bHdrPage:' + p6b.hdrPage,
    'p6bFtr:' + p6b.ftr,
    'p6bPrefixes:' + p6b.prefixes,
    'p6bEditRaw:' + p6b.editRaw,
    'p6bEditMode:' + p6b.editMode,
    'p6bAfterEditDisplay:' + p6b.afterEditDisplay,
    'p6bAfterEditRaw:' + p6b.afterEditRaw,
    'p6bAfterEsc:' + p6b.afterEsc,
    'p6bOptVisible:' + p6b.optVisible,
    'p6bCapAfterPrefix:' + p6b.capAfterPrefix,
    'p6bRefsLines:' + p6b.refsLines,
    'p6bRefsFirst:' + p6b.refsFirst,
    'p6bSavedHdrRaw:' + p6b.savedHdrRaw,
    'p6bSavedCapPrefix:' + p6b.savedCapPrefix,
    'p6bSavedRefs:' + p6b.savedRefs,
    'p6bS3Hdr:' + p6b.s3Hdr,
    'p6bS3Ftr:' + p6b.s3Ftr,
    'p6bHdrAfterDupClick:' + p6b.hdrAfterDupClick,
    'p6bCapAfterAdd:' + p6b.capAfterAdd,
    'p6bNewCapOpt:' + p6b.newCapOpt,
    // ---- P7 ----
    'p7NotesCollapsed:' + p7.notesCollapsed,
    'p7NotesHidden:' + p7.notesHidden,
    'p7NotesExpanded:' + p7.notesExpanded,
    'p7PdfPages:' + p7.pdfPages,
    'p7PdfSlides:' + p7.pdfSlides,
    'p7PdfPrinted:' + p7.pdfPrinted,
    'p7PdfHeaderText:' + p7.pdfHeaderText,
    'p7PdfHasChartImg:' + p7.pdfHasChartImg,
    'p7PdfAnnot:' + p7.pdfAnnot,
    'p7PdfNoTextarea:' + p7.pdfNoTextarea,
    'p7PdfStatus:' + p7.pdfStatus,
    'p7PptxCalled:' + p7.pptxCalled,
    'p7PptxPath:' + p7.pptxPath,
    'p7PptxSlides:' + p7.pptxSlides,
    'p7PptxTitle:' + p7.pptxTitle,
    'p7PptxNotes0:' + p7.pptxNotes0,
    'p7PptxHeaderCompiled:' + p7.pptxHeaderCompiled,
    'p7PptxNoRawPlaceholder:' + p7.pptxNoRawPlaceholder,
    'p7PptxPageRun:' + p7.pptxPageRun,
    'p7PptxCaption:' + p7.pptxCaption,
    'p7PptxImgCount:' + p7.pptxImgCount,
    'p7PptxImgExt:' + p7.pptxImgExt,
    'p7PptxImgBytes:' + p7.pptxImgBytes,
    'p7PptxStatus:' + p7.pptxStatus,
    'p7PresentOpen:' + p7.presentOpen,
    'p7PresentFs:' + p7.presentFs,
    'p7PresentPage0:' + p7.presentPage0,
    'p7PresentStageHdr:' + p7.presentStageHdr,
    'p7PresentStageAnnot:' + p7.presentStageAnnot,
    'p7PresentPage1:' + p7.presentPage1,
    'p7PresentNotesShown0:' + p7.presentNotesShown0,
    'p7PresentNotesShown1:' + p7.presentNotesShown1,
    'p7PresentNotesBody:' + p7.presentNotesBody,
    'p7PresentPageBack:' + p7.presentPageBack,
    'p7PresentNotesBodyBack:' + p7.presentNotesBodyBack,
    'p7PresentClosed:' + p7.presentClosed,
    'p7PresentFsExited:' + p7.presentFsExited,
    // ---- P7a ----
    'p7aTplCount:' + p7a.tplCount,
    'p7aDsScript:' + p7a.dsScript,
    'p7aDrawerExpanded:' + p7a.drawerExpanded,
    'p7aTitleAfterInsert:' + p7a.titleAfterInsert,
    'p7aCodeHasOutput:' + p7a.codeHasOutput,
    'p7aCodeHasBar:' + p7a.codeHasBar,
    'p7aStatusAfterInsert:' + p7a.statusAfterInsert,
    'p7aGutterLines:' + p7a.gutterLines,
    'p7aCollapsed:' + p7a.collapsed,
    'p7aIconCollapsed:' + p7a.iconCollapsed,
    'p7aExpandedAgain:' + p7a.expandedAgain,
    'p7aDirtyTitle:' + p7a.dirtyTitle,
    'p7aSavedTitle:' + p7a.savedTitle,
    'p7aSavedStatus:' + p7a.savedStatus,
    'p7aSavedHasScript:' + p7a.savedHasScript,
    'p7aRefreshScript:' + p7a.refreshScript,
    'p7aRunStatus:' + p7a.runStatus,
    'p7aDvStatus:' + p7a.dvStatus,
    'p7aBindingScript:' + p7a.bindingScript,
    'p7aNewScript:' + p7a.newScript,
    'p7aNewCodeHasBlank:' + p7a.newCodeHasBlank,
    'p7aScriptOptions:' + p7a.scriptOptions,
    // ---- U1 外壳 ----
    'u1HasShell:' + u1.hasShell,
    'u1TabCount:' + u1.tabCount,
    'u1MenuHidden0:' + u1.menuHidden0,
    'u1MenuOpen:' + u1.menuOpen,
    'u1MenuClosedByEsc:' + u1.menuClosedByEsc,
    'u1InsertActive:' + u1.insertActive,
    'u1StartBack:' + u1.startBack,
    'u1PaneData:' + u1.paneData,
    'u1PaneScript:' + u1.paneScript,
    'u1PaneCollapsed:' + u1.paneCollapsed,
    'u1PaneProps:' + u1.paneProps,
    'u1RibbonCmd:' + u1.ribbonCmd,
    'u1OutlineTab:' + u1.outlineTab,
    'u1SlidesTabBack:' + u1.slidesTabBack,
    'u1SettingsHidden0:' + u1.settingsHidden0,
    'u1DevFieldInSettings:' + u1.devFieldInSettings,
    'u1SettingsOpen:' + u1.settingsOpen,
    'u1SettingsClosed:' + u1.settingsClosed,
    'u1HealthClass:' + u1.healthClass,
    'u1HealthText:' + u1.healthText,
    'u1ThemeDark:' + u1.themeDark,
    'u1ThemeIcon:' + u1.themeIcon,
    'u1ThemePersisted:' + u1.themePersisted,
    'u1ThemeBack:' + u1.themeBack,
    'u1Welcome0:' + u1.welcome0,
    'u1Welcome1:' + u1.welcome1,
    'u1RecentWelcome:' + u1.recentWelcome,
    'u1RecentStored:' + u1.recentStored,
    'u1RecentMenu:' + u1.recentMenu,
    'u1RecentOpenedPath:' + u1.recentOpenedPath,
    'u1RecentDocPath:' + u1.recentDocPath,
    'u1RecentAfterRemove:' + u1.recentAfterRemove,
    'u1NativeOpenPath:' + u1.nativeOpenPath,
    'u1SaveAsPath:' + u1.saveAsPath,
    'u1SaveAsDocPath:' + u1.saveAsDocPath,
    'u1DevDataInSettings:' + u1.devDataInSettings,
    'u1PickCsvBtnInPane:' + u1.pickCsvBtnInPane,
    'u1PickCsvFallback:' + u1.pickCsvFallback,
    'u1CsvPicked:' + u1.csvPicked,
    'u1CsvPill:' + u1.csvPill,
    // ---- U2 ----
    'u2Handles8:' + u2.handles8,
    'u2MultiSel:' + u2.multiSel,
    'u2SelectAll:' + u2.selectAll,
    'u2EscClear:' + u2.escClear,
    'u2AddAfter:' + u2.addAfter,
    'u2UndoKeyEnabled:' + u2.undoKeyEnabled,
    'u2UndoTitle:' + u2.undoTitleHasLabel,
    'u2UndoCount:' + u2.undoCount,
    'u2UndoClean:' + u2.undoClean,
    'u2RedoCount:' + u2.redoCount,
    'u2UndoAgain:' + u2.undoAgain,
    'u2MiniVisible:' + u2.miniVisible,
    'u2MiniStyle:' + u2.miniStyle,
    'u2BoldClass:' + u2.boldClass,
    'u2AlignVal:' + u2.alignVal,
    'u2ColorVal:' + u2.colorVal,
    'u2ColorRender:' + u2.colorRender,
    'u2StyleBody:' + u2.styleBody,
    'u2StyleUndo:' + u2.styleUndo,
    'u2DupCount:' + u2.dupCount,
    'u2DupOffset:' + u2.dupOffset,
    'u2DupSelected:' + u2.dupSelected,
    'u2DupUndo:' + u2.dupUndo,
    'u2PasteCount:' + u2.pasteCount,
    'u2PasteOffset:' + u2.pasteOffset,
    'u2CutRemoved:' + u2.cutRemoved,
    'u2CutStatus:' + u2.cutStatus,
    'u2CutUndo:' + u2.cutUndo,
    'u2AlignLeft:' + u2.alignLeft,
    'u2DistMid:' + u2.distMid,
    'u2ZFront:' + u2.zFront,
    'u2Locked:' + u2.locked,
    'u2LockedNoMove:' + u2.lockedNoMove,
    'u2UnlockUndo:' + u2.unlockUndo,
    'u2SnapX:' + u2.snapX,
    'u2GuideV:' + u2.guideV,
    'u2GuideCount:' + u2.guideCount,
    'u2GuideGone:' + u2.guideGone,
    'u2SnapUndo:' + u2.snapUndo,
    'u2ResizeGrow:' + u2.resizeGrow,
    'u2NudgeMoved:' + u2.nudgeMoved,
    'u2NudgeUndoOne:' + u2.nudgeUndoOne,
    'u2CtxVisible:' + u2.ctxVisible,
    'u2CtxChartItems:' + u2.ctxChartItems,
    'u2CtxEscClosed:' + u2.ctxEscClosed,
    'u2CtxHasLock:' + u2.ctxHasLock,
    'u2CtxLockDone:' + u2.ctxLockDone,
    'u2ImeEditing:' + u2.imeEditing,
    'u2ImeStayEditing:' + u2.imeStayEditing,
    'u2ImeCommitted:' + u2.imeCommitted,
    'u2EscCancel:' + u2.escCancel,
    'u2ThumbCount:' + u2.thumbCount,
    'u2ThumbBlocks:' + u2.thumbBlocks,
    'u2ThumbHasChart:' + u2.thumbHasChart,
    'u2SlideOrder:' + u2.slideOrder,
    'u2SlideDropHint:' + u2.slideDropHint,
    'u2SlideCtx:' + u2.slideCtx,
    'u2SlideCtxDup:' + u2.slideCtxDup,
    'u2SlideOrderUndo:' + u2.slideOrderUndo,
    'u2OutlineSel:' + u2.outlineSel,
    // ---- U2+ 功能区自定义 ----
    'rcOpen:' + rc.open,
    'rcTabsBefore:' + rc.tabsBefore,
    'rcTabMoved:' + rc.tabMoved,
    'rcTabHidden:' + rc.tabHidden,
    'rcItemHidden:' + rc.itemHidden,
    'rcItemMoved:' + rc.itemMoved,
    'rcGroupHidden:' + rc.groupHidden,
    'rcGroupChildrenHidden:' + rc.groupChildrenHidden,
    'rcGroupChildrenRestored:' + rc.groupChildrenRestored,
    'rcParentIndeterminate:' + rc.parentIndeterminate,
    'rcPersisted:' + rc.persisted,
    'rcReset:' + rc.reset,
    'rcClosed:' + rc.closed,
    // ---- U3 + WPS 顶栏 ----
    'u3WpsRow:' + u3.wpsRow,
    'u3WpsBtns:' + u3.wpsBtns,
    'u3TitlebarTabsOnly:' + u3.titlebarTabsOnly,
    'u3DocTitleMoved:' + u3.docTitleMoved,
    'u3NewTabCount:' + u3.newTabCount,
    'u3NewTabBlank:' + u3.newTabBlank,
    'u3NewTabDirty:' + u3.newTabDirty,
    'u3TabSwitch:' + u3.tabSwitch,
    'u3TabBack:' + u3.tabBack,
    'u3TabRenameInput:' + u3.tabRenameInput,
    'u3TabRenamed:' + u3.tabRenamed,
    'u3CloseCancelled:' + u3.closeCancelled,
    'u3CloseDirty:' + u3.closeDirty,
    'u3Dedup:' + u3.dedup,
    'u3CloseAll:' + u3.closeAll,
    'u3Reopened:' + u3.reopened,
    'u3WbEmpty:' + u3.wbEmpty,
    'u3WizardOpen:' + u3.wizardOpen,
    'u3WizardPicked:' + u3.wizardPicked,
    'u3WizardPreview:' + u3.wizardPreview,
    'u3WizardImported:' + u3.wizardImported,
    'u3WbCard:' + u3.wbCard,
    'u3TableAdded:' + u3.tableAdded,
    'u3TableOptBuiltin:' + u3.tableOptBuiltin,
    'u3TableSortDesc:' + u3.tableSortDesc,
    'u3TableSortAsc:' + u3.tableSortAsc,
    'u3TableColsOff:' + u3.tableColsOff,
    'u3TableColsOn:' + u3.tableColsOn,
    'u3TableStatic:' + u3.tableStatic,
    'u3TableScript:' + u3.tableScript,
    'u3AnTplFill:' + u3.anTplFill,
    'u3CellHigh:' + u3.cellHigh,
    'u3CellTag:' + u3.cellTag,
    'u3RuleDisabled:' + u3.ruleDisabled,
    'u3RuleEnabled:' + u3.ruleEnabled,
    'u3TableErrKeep:' + u3.tableErrKeep,
    'u3TableErrRecover:' + u3.tableErrRecover,
    'u3ExportTable:' + u3.exportTable,
    'u3ExportTitle:' + u3.exportTitle,
    'u3SrcRefresh:' + u3.srcRefresh,
    'u3SrcSnapshot:' + u3.srcSnapshot,
    'u3SrcWatch:' + u3.srcWatch,
    'u3SrcSnapshotRefresh:' + u3.srcSnapshotRefresh,
    // ---- U4 ----
    'u4TplCards:' + u4.tplCards,
    'u4ObVisible:' + u4.obVisible,
    'u4ObClosed:' + u4.obClosed,
    'u4TplResults:' + u4.tplResults,
    'u4ThemePrimary:' + u4.themePrimary,
    'u4ThemeTitleFont:' + u4.themeTitleFont,
    'u4ThemeSaved:' + u4.themeSaved,
    'u4ThemeExport:' + u4.themeExport,
    'u4BgGrid:' + u4.bgGrid,
    'u4EmptyPh:' + u4.emptyPh,
    'u4EmptyPhInserted:' + u4.emptyPhInserted,
    // ---- U5 ----
    'u5FileListCount:' + u5.fileListCount,
    'u5HlTokens:' + u5.hlTokens,
    'u5RunStateOk:' + u5.runStateOk,
    'u5LogCount:' + u5.logCount,
    'u5BindHint:' + u5.bindHint,
    'u5OutputFold:' + u5.outputFold0 + '/' + u5.outputFold1,
    'u5ErrLine:' + u5.errLine,
    'u5ErrBtn:' + u5.errBtn,
    'u5ErrState:' + u5.errState,
    'u5ErrOutputOpen:' + u5.errOutputOpen,
    'u5RangeCustom:' + u5.rangeCustom,
    'u5RangeBad:' + u5.rangeBad,
    'u5ExOpen:' + u5.exOpen,
    'u5FmtPdf:' + u5.fmtPdf,
    'u5FmtPng:' + u5.fmtPng,
    'u5PptxPages:' + u5.pptxPages,
    'u5PptxProgress:' + u5.pptxProgress,
    'u5PngFiles:' + u5.pngFiles,
    'u5PngProgress:' + u5.pngProgress,
    'u5PngReveal:' + u5.pngReveal,
    'u5Hud:' + u5.hud,
    'u5SpeakerFallback:' + u5.speakerFallback,
    'u5BlankBlack:' + u5.blankBlack,
    'u5BlankWhite:' + u5.blankWhite,
    'u5BlankOff:' + u5.blankOff,
    'u5JumpOpen:' + u5.jumpOpen,
    'u5JumpPage:' + u5.jumpPage,
    'u5NotesSize:' + u5.notesSize,
    'u5PresentClosed:' + u5.presentClosed,
    'u5SpeakerOn:' + u5.speakerOn
  ].join(';'));
  document.body.appendChild(r);
})().catch(function (e) {
  var d = document.createElement('div');
  d.id = '__dbg';
  d.setAttribute('data-e', 'MAIN:' + ((e && e.stack) || e) + ' | errs=' + (window.__errs || []).join(' | '));
  document.body.appendChild(d);
});
</script>
"""
html = html.replace("</body>", diag + "</body>")

diag_path = UI / "_diag.html"
diag_path.write_text(html, encoding="utf-8")

handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(UI))
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
port = server.server_address[1]
threading.Thread(target=server.serve_forever, daemon=True).start()

fd, tdom_name = tempfile.mkstemp(prefix="huoban_tdom_", suffix=".html")
os.close(fd)
tdom = Path(tdom_name)
try:
    with open(tdom, "w", encoding="utf-8") as f:
        subprocess.run([
            str(EDGE), "--headless=new", "--disable-gpu", "--no-sandbox",
            "--window-size=1400,900", "--virtual-time-budget=45000", "--dump-dom",
            f"http://127.0.0.1:{port}/_diag.html",
        ], stdout=f, stderr=subprocess.DEVNULL, timeout=150)

    dom = tdom.read_text(encoding="utf-8", errors="replace")
    mm = re.search(r'data-r="([^"]*)"', dom)
    print("=== P7 headless 诊断 ===")
    if not mm:
        print("未找到诊断标记，DOM 尾部：")
        print(dom[-1800:])
        dm = re.search(r'data-e="([^"]*)"', dom)
        print("JS 异常:", dm.group(1) if dm else "(无 __dbg)")
        raise SystemExit(1)
    raw = mm.group(1)
    for part in raw.split(';'):
        print("  " + part)
    def getv(k):
        m2 = re.search(r'(?:^|;)' + re.escape(k) + r':([^;]*)', raw)
        return m2.group(1) if m2 else ''
    scale_s = getv('scale')
    try:
        scale_ok = 0 < float(scale_s) < 1
    except ValueError:
        scale_ok = False
    ov = getv('stageOverflowX')
    try:
        not_overflow = int(ov) <= 1
    except ValueError:
        not_overflow = False
    try:
        zin = float(getv('scaleIn'))
        zfit = float(getv('scaleFit'))
        zbase = float(scale_s)
        zoom_ok = zin > zbase * 1.05
        fit_ok = abs(zfit - zbase) < 0.002
    except ValueError:
        zoom_ok = fit_ok = False
    try:
        pptx_img_bytes = int(getv('p7PptxImgBytes'))
    except ValueError:
        pptx_img_bytes = 0
    checks = {
        "无JS异常": getv('errs') == '0',
        "scale有限贴合(<1)": scale_ok,
        "舞台在容器内": getv('stageInside') == 'true',
        "舞台未溢出容器": not_overflow,
        "整体缩放生效": zoom_ok,
        "适配恢复": fit_ok,
        "选中显示缩放手柄": getv('resizeHandle') == 'yes',
        "手柄仅在选中块显示": getv('handlesOnlySelected') == 'yes',
        "标注 marker 渲染(峰值)": getv('annotMarker') == '1',
        "标注 highlight 渲染(3处)": getv('annotHighlight') == '3',
        "坏规则不中断且报异常": '规则异常' in getv('anStatus'),
        "所选块导入图片渲染": getv('imgSelData') == '1' and getv('imgSelRendered') == '1' and getv('imgSelMissing') == '0' and getv('imgSelCount') == '1',
        "未选中导入复用占位块": getv('imgUnselCount') == '2' and getv('imgUnselData') == '2' and getv('imgUnselMissing') == '0',
        "块可拖出画布": getv('draggedOut') == 'true',
        "新页生效(3→4)": getv('slidesBefore') == '3After:4',
        "备注在画布下方": getv('notesBelow') == 'true',
        "备注按页同步": getv('notes') != 'na',
        "左侧幻灯片栏": getv('leftPanel') == 'yes',
        "大纲存在": getv('outline') == 'yes',
        "导入按钮存在": getv('importBtn') == 'yes',
        "chart块渲染": getv('chartBlock') == 'yes',
        "chart SVG data URL": getv('chartImg') == 'yes',
        # ---- P6 版式件 ----
        "页眉块渲染": getv('p6HdrCount') == '1',
        "页眉 {title} 替换且原文保留": getv('p6HdrText') == '诊断文档 · 诊断文档',
        "页眉页码 第 1 / 4 页": getv('p6HdrPage') == '第 1 / 4 页',
        "页脚 {page}/{total} 替换": getv('p6FtrText') == '内部资料 · 第 1 / 4 页',
        "图题自动编号 图 1": getv('p6CapPrefix') == '图 1' and getv('p6CapText') == '各区域年度营收',
        "参考文献标题与 2 条": getv('p6RefsTitle') == '参考文献' and getv('p6RefsLines') == '2',
        "版式默认面板同步 layout": getv('p6LayoutHdr') == '诊断文档 · {title}' and getv('p6LayoutFtr') == '内部资料 · 第 {page} / {total} 页',
        "翻页后页码跟随(第2页)": getv('p6bHdrPage') == '第 2 / 4 页' and getv('p6bFtr') == '内部资料 · 第 2 / 4 页',
        "翻页后图题页内重编号(图 1|图 2)": getv('p6bPrefixes') == '图 1|图 2',
        "双击页眉编辑显示原文": getv('p6bEditRaw') == '诊断文档 · {title}' and getv('p6bEditMode') == 'true',
        "页眉编辑提交后展示编译值": getv('p6bAfterEditDisplay') == 'P6页眉 · 第1页 · 诊断文档' and getv('p6bAfterEditRaw') == 'P6页眉 · 第{page}页 · {title}',
        "Esc 取消编辑不落模型": getv('p6bAfterEsc') == 'P6页眉 · 第1页 · 诊断文档',
        "选中图题显示选项面板": getv('p6bOptVisible') == 'true',
        "改前缀重编号为 表 1": getv('p6bCapAfterPrefix') == '表 1',
        "参考文献多行编辑提交": getv('p6bRefsLines') == '2' and getv('p6bRefsFirst') == '新文献一',
        "落盘页眉保留占位符原文": getv('p6bSavedHdrRaw') == 'P6页眉 · 第{page}页 · {title}',
        "落盘图题前缀与文献条目": getv('p6bSavedCapPrefix') == '表' and getv('p6bSavedRefs') == '新文献一|新文献二',
        "应用到所有页(第3页有页眉页脚)": getv('p6bS3Hdr') == 'true' and getv('p6bS3Ftr') == 'true',
        "已有页眉不重复添加": getv('p6bHdrAfterDupClick') == '1',
        "面板 +图题 新增并选中": getv('p6bCapAfterAdd') == '2' and getv('p6bNewCapOpt') == 'true',
        # ---- P7 导出与演示 ----
        "备注栏可折叠且隐藏输入": getv('p7NotesCollapsed') == 'true' and getv('p7NotesHidden') == 'true',
        "备注栏可展开恢复": getv('p7NotesExpanded') == 'true',
        "PDF打印视图 4 页": getv('p7PdfPages') == '4' and getv('p7PdfSlides') == '4',
        "PDF 调起 window.print 一次": getv('p7PdfPrinted') == '1',
        "PDF 第1页页眉已编译": getv('p7PdfHeaderText') == 'P6页眉 · 第1页 · 诊断文档',
        "PDF 含图表图与标注层": int(getv('p7PdfHasChartImg') or 0) >= 1 and int(getv('p7PdfAnnot') or 0) >= 1,
        "PDF 不含备注输入框": getv('p7PdfNoTextarea') == 'true',
        "PPTX 导出命令已调用且路径默认 .pptx": getv('p7PptxCalled') == 'true' and getv('p7PptxPath') == 'diag.pptx',
        "PPTX 模型 4 页 + 标题 + 第1页备注": getv('p7PptxSlides') == '4' and getv('p7PptxTitle') == '诊断文档' and getv('p7PptxNotes0') == '第1页备注',
        "PPTX 页眉文字为编译值(无占位符)": getv('p7PptxHeaderCompiled') == 'true' and getv('p7PptxNoRawPlaceholder') == 'true',
        "PPTX 页码与图题前缀": getv('p7PptxPageRun') == 'true' and getv('p7PptxCaption') == 'true',
        "PPTX 图表+图片已栅格化为 PNG": getv('p7PptxImgCount') == '3' and getv('p7PptxImgExt') == 'png' and pptx_img_bytes > 200,
        "PPTX 导出状态反馈": 'PPTX 已导出' in getv('p7PptxStatus'),
        "演示模式打开并请求全屏": getv('p7PresentOpen') == 'true' and getv('p7PresentFs') == '1',
        "演示起始页 1 / 4 + 编译页眉 + 标注": getv('p7PresentPage0') == '1 / 4' and getv('p7PresentStageHdr') == 'P6页眉 · 第1页 · 诊断文档' and int(getv('p7PresentStageAnnot') or 0) >= 1,
        "演示 → 翻到第 2 页": getv('p7PresentPage1') == '2 / 4',
        "演示 N 切换备注显示第2页备注": getv('p7PresentNotesShown0') == 'false' and getv('p7PresentNotesShown1') == 'true' and getv('p7PresentNotesBody') == '第2页备注',
        "演示 ← 返回第 1 页备注跟随": getv('p7PresentPageBack') == '1 / 4' and getv('p7PresentNotesBodyBack') == '第1页备注',
        "演示 Esc 退出并还原状态": getv('p7PresentClosed') == 'true' and getv('p7PresentFsExited') == 'true',
        # ---- P7a 模板与脚本编辑器 ----
        "模板下拉加载 4 个": int(getv('p7aTplCount') or 0) >= 4,
        "插入模板生成 scripts/bar.py 并选中": getv('p7aDsScript') == 'scripts/bar.py',
        "脚本编辑器展开且内容为柱状图模板": getv('p7aDrawerExpanded') == 'true' and getv('p7aCodeHasOutput') == 'true' and getv('p7aCodeHasBar') == 'true' and 'scripts/bar.py' in getv('p7aTitleAfterInsert'),
        "行号渲染多行": int(getv('p7aGutterLines') or 0) >= 30,
        "编辑器可折叠并再展开": getv('p7aCollapsed') == 'true' and getv('p7aIconCollapsed') == '‹' and getv('p7aExpandedAgain') == 'true',
        "编辑标脏(标题●)": '●' in getv('p7aDirtyTitle'),
        "保存脚本清除标脏": '●' not in getv('p7aSavedTitle') and 'scripts/bar.py' in getv('p7aSavedTitle'),
        "脚本落盘到 extras 且含编辑标记": getv('p7aSavedHasScript') == 'true',
        "运行并出图带 script 参数": getv('p7aRefreshScript') == 'scripts/bar.py',
        "运行成功状态 + 图表绑定脚本": '运行成功' in getv('p7aRunStatus') and getv('p7aBindingScript') == 'scripts/bar.py',
        "管线状态提示脚本名": '脚本 bar.py' in getv('p7aDvStatus'),
        "新建空白脚本 scripts/custom.py": getv('p7aNewScript') == 'scripts/custom.py' and getv('p7aNewCodeHasBlank') == 'true',
        "脚本下拉 3 项(内置+2脚本)": getv('p7aScriptOptions') == '3',
        # ---- U1 外壳 ----
        "U1 外壳(顶栏/功能区/状态栏)存在": getv('u1HasShell') == 'true' and getv('u1TabCount') == '7',
        "U1 文件菜单可开且 Esc 关闭": getv('u1MenuHidden0') == 'true' and getv('u1MenuOpen') == 'true' and getv('u1MenuClosedByEsc') == 'true',
        "U1 功能区选项卡切换(插入↔开始)": getv('u1InsertActive') == 'true' and getv('u1StartBack') == 'true',
        "U1 图标栏切换与收起(数据/脚本/收起/属性)": getv('u1PaneData') == 'true' and getv('u1PaneScript') == 'true' and getv('u1PaneCollapsed') == 'true' and getv('u1PaneProps') == 'true',
        "U1 功能区 data-cmd 委托(规则管理器)": getv('u1RibbonCmd') == 'true',
        "U1 左侧导航分段(大纲↔幻灯片)": getv('u1OutlineTab') == 'true' and getv('u1SlidesTabBack') == 'true',
        "U1 设置对话框开合": getv('u1SettingsHidden0') == 'true' and getv('u1SettingsOpen') == 'true' and getv('u1SettingsClosed') == 'true',
        "U1 文档路径字段移入设置(主界面不可见)": getv('u1DevFieldInSettings') == 'true',
        "U1 欢迎层(无文档显示/打开后收起)": getv('u1Welcome0') == 'true' and getv('u1Welcome1') == 'true',
        "U1 状态栏数据健康显示行数与规则异常": '规则异常 1' in getv('u1HealthText') and 'fail' in getv('u1HealthClass'),
        "U1 外观主题切换(暗色 token + 图标 + 持久化 + 返回亮色)": getv('u1ThemeDark') == 'dark' and getv('u1ThemeIcon') == '☀' and getv('u1ThemePersisted') == 'dark' and getv('u1ThemeBack') == 'light',
        "U1 最近文档落盘并记录已打开文档": 'diag.hb' in getv('u1RecentStored'),
        "U1 最近文档菜单与欢迎页渲染(2 条 / 1 条文件已移动)": getv('u1RecentMenu') == '2/1' and getv('u1RecentWelcome') == '2',
        "U1 点击最近文档打开并切换路径": getv('u1RecentOpenedPath') == 'D:/diag.hb' and getv('u1RecentDocPath') == 'D:/diag.hb',
        "U1 移除最近文档条目": getv('u1RecentAfterRemove') == '1',
        "U1 原生打开对话框(mock 返回路径)优先于路径框": getv('u1NativeOpenPath') == 'D:/native/picked.hb',
        "U1 另存为走保存对话框并切换当前路径": getv('u1SaveAsPath') == 'D:/native/saved-as.hb' and getv('u1SaveAsDocPath') == 'D:/native/saved-as.hb',
        "U1 数据路径/源ID/资产移入设置(数据面板保留文件名+选择)": getv('u1DevDataInSettings') == 'true' and getv('u1PickCsvBtnInPane') == 'true',
        "U1 原生对话框不可用时给出回退提示": '系统文件对话框不可用' in getv('u1PickCsvFallback'),
        "U1 选择 CSV 更新文件名胶囊": getv('u1CsvPicked') == 'D:/data/clinical.csv' and getv('u1CsvPill') == 'clinical.csv',
        # ---- U2 画布编辑体验 ----
        "U2 单选显示 8 向手柄": getv('u2Handles8') == '8',
        "U2 Shift 加选与多选包围框": getv('u2MultiSel') == '2/1',
        "U2 Ctrl+A 全选 6 块 / Esc 清除选中": getv('u2SelectAll') == '6' and getv('u2EscClear') == '0',
        "U2 新增块后撤销键可用且带动作名": getv('u2AddAfter') == '7' and getv('u2UndoKeyEnabled') == 'true' and getv('u2UndoTitle') == 'yes',
        "U2 Ctrl+Z 撤销回保存点(6 块 + 已保存)": getv('u2UndoCount') == '6' and '已保存' in getv('u2UndoClean'),
        "U2 Ctrl+Y 重做 7 块 / 再撤销 6 块": getv('u2RedoCount') == '7' and getv('u2UndoAgain') == '6',
        "U2 选中文本块显示迷你工具栏且样式同步": getv('u2MiniVisible') == 'true' and getv('u2MiniStyle') == 'h1',
        "U2 加粗/居中/主题色渲染": getv('u2BoldClass') == 'true' and getv('u2AlignVal') == 'center' and getv('u2ColorVal') == 'primary' and 'rgb(180, 55, 42)' in getv('u2ColorRender'),
        "U2 文本样式切换 body 并可撤销回 h1(其余格式保留)": getv('u2StyleBody') == 'true' and getv('u2StyleUndo') == 'yes',
        "U2 快速复制偏移 2% 并选中新块": getv('u2DupCount') == '1' and getv('u2DupOffset') == 'yes' and getv('u2DupSelected') == 'yes' and getv('u2DupUndo') == '0',
        "U2 复制粘贴生成副本": getv('u2PasteCount') == '1' and getv('u2PasteOffset') == 'yes',
        "U2 剪切移除块(状态含剪切)且可撤销": getv('u2CutRemoved') == 'true' and '剪切' in getv('u2CutStatus') and getv('u2CutUndo') == 'true',
        "U2 左对齐至选区左缘 0.05": getv('u2AlignLeft') == 'yes',
        "U2 垂直等距分布(中间块 y=0.185)": getv('u2DistMid') == 'yes',
        "U2 置于顶层后成为末块": getv('u2ZFront') == 'b1',
        "U2 锁定块渲染锁标且不可拖动": getv('u2Locked') == 'true' and getv('u2LockedNoMove') == 'true',
        "U2 撤销解锁恢复": getv('u2UnlockUndo') == 'true',
        "U2 拖动吸附到 0.1 并显示参考线(结束后消失)": getv('u2SnapX') == 'yes' and getv('u2GuideV') == 'true' and int(getv('u2GuideCount') or 0) >= 1 and getv('u2GuideGone') == 'true' and getv('u2SnapUndo') == 'true',
        "U2 se 手柄拖大宽度并可撤销": getv('u2ResizeGrow') == 'yes',
        "U2 方向键微调生效且 3 连按合并为 1 步撤销": getv('u2NudgeMoved') == 'yes' and getv('u2NudgeUndoOne') == 'yes',
        "U2 右键菜单(图表含刷新/数据窗格，Esc 关闭)": getv('u2CtxVisible') == 'true' and getv('u2CtxChartItems') == 'true' and getv('u2CtxEscClosed') == 'true',
        "U2 右键菜单锁定生效": getv('u2CtxHasLock') == 'true' and getv('u2CtxLockDone') == 'true',
        "U2 IME 组合期间 Enter 不提交，结束后提交": getv('u2ImeEditing') == 'true' and getv('u2ImeStayEditing') == 'true' and getv('u2ImeCommitted') == 'yes',
        "U2 Esc 取消就地编辑不改模型": getv('u2EscCancel') == 'yes',
        "U2 缩略图 3 张含块与图表图": getv('u2ThumbCount') == '3' and int(getv('u2ThumbBlocks') or 0) >= 10 and getv('u2ThumbHasChart') == 'true',
        "U2 拖拽重排页面并可撤销": getv('u2SlideOrder') == 's1,s2,s3__s2,s1,s3' and getv('u2SlideDropHint') == 'true' and getv('u2SlideOrderUndo') == 's1,s2,s3',
        "U2 左栏右键菜单与复制页": getv('u2SlideCtx') == 'true:7' and getv('u2SlideCtxDup') == '4',
        "U2 大纲点击选中文本块": getv('u2OutlineSel') == 'yes',
        # ---- U2+ 功能区自定义 ----
        "U2+ 设置打开功能区自定义对话框(7 选项卡)": getv('rcOpen') == 'true' and getv('rcTabsBefore') == 'start,insert,data,annot,design,view,help',
        "U2+ 选项卡上移(insert 移到 start 前)": getv('rcTabMoved') == 'yes',
        "U2+ 隐藏选项卡(help)": getv('rcTabHidden') == 'true',
        "U2+ 隐藏命令(导出 PDF)": getv('rcItemHidden') == 'true',
        "U2+ 组内命令上移(演示 移到 新页 前)": getv('rcItemMoved') == 'yes',
        "U2+ 隐藏分组(剪贴板)": getv('rcGroupHidden') == 'true',
        "U2+ 父项取消联动子项全隐且可恢复/部分半选": getv('rcGroupChildrenHidden') == '4:4' and getv('rcGroupChildrenRestored') == '4' and getv('rcParentIndeterminate') == 'true',
        "U2+ 自定义落盘 app_state(顺序 + 显隐)": getv('rcPersisted') == 'moved/hidden',
        "U2+ 恢复默认还原顺序与显隐": getv('rcReset') == 'yes',
        "U2+ 对话框可关闭": getv('rcClosed') == 'true',
        # ---- U3 + WPS 顶栏 ----
        "WPS 顶栏: 快速访问与选项卡同行且在功能带上方(不额外占行)": getv('u3WpsRow') == 'yes',
        "WPS 顶栏: 文件菜单/保存/撤销/重做+脏标并入快速访问": getv('u3WpsBtns') == 'yes',
        "WPS 顶栏: 标题栏只保留多文档标签+新建标签": getv('u3TitlebarTabsOnly') == 'yes',
        "WPS 顶栏: 文档标题移入设置对话框": getv('u3DocTitleMoved') == 'yes',
        "多标签: 新建标签生成空白内存文档(已保存/1页0块)": getv('u3NewTabCount') == 'yes' and getv('u3NewTabBlank') == 'yes',
        "多标签: 新标签编辑标脏且撤销键可用": getv('u3NewTabDirty') == 'yes',
        "多标签: 切换标签激活对应文档与路径(独立撤销栈)": getv('u3TabSwitch') == 'yes' and getv('u3TabBack') == 'yes',
        "多标签: 双击标签重命名写回标题并标脏": getv('u3TabRenameInput') == 'yes' and getv('u3TabRenamed') == 'yes',
        "多标签: 关闭脏标签先确认(取消不关/确认关闭切到邻签)": getv('u3CloseCancelled') == 'yes' and getv('u3CloseDirty') == 'yes',
        "多标签: 重复打开同路径激活既有标签不新增": getv('u3Dedup') == 'yes',
        "多标签: 全部关闭显示欢迎层，重新打开恢复": getv('u3CloseAll') == 'yes' and getv('u3Reopened') == 'yes',
        "数据工作台: 空态提示与添加数据源向导打开": getv('u3WbEmpty') == 'yes' and getv('u3WizardOpen') == 'yes',
        "数据工作台: 向导选文件→解析预览(3行/可确认)": getv('u3WizardPicked') == 'yes' and getv('u3WizardPreview') == 'yes',
        "数据工作台: 导入为数据源(src1/名称/写缓存)并渲染卡片与预览": getv('u3WizardImported') == 'yes' and getv('u3WbCard') == 'yes',
        "表格块: 内置表格插入并选中(4行×2列/属性窗格)": getv('u3TableAdded') == 'yes' and getv('u3TableOptBuiltin') == 'yes',
        "表格块: 选列/排序联动重渲染(降序华东/升序西南)": getv('u3TableSortDesc') == 'yes' and getv('u3TableSortAsc') == 'yes',
        "表格块: 取消/恢复展示列(表头 1↔2)": getv('u3TableColsOff') == 'yes' and getv('u3TableColsOn') == 'yes',
        "表格块: 切静态表(内联 4 行/隐藏脚本行)": getv('u3TableStatic') == 'yes',
        "表格块: 切脚本表格(自动绑定 table_blank 并刷新快照 3行×3列)": getv('u3TableScript') == 'yes',
        "表格标注: 模板填入 cell 作用域并自动选表目标": getv('u3AnTplFill') == 'yes',
        "表格标注: cell 高亮命中 1 处(命中计数显示)": getv('u3CellHigh') == 'yes',
        "表格标注: cell 标签命中 3 处(文本标签 分类)": getv('u3CellTag') == 'yes',
        "表格标注: 停用规则跳过求值(高亮消失/标签保留/已停用)": getv('u3RuleDisabled') == 'yes',
        "表格标注: 重新启用规则恢复命中": getv('u3RuleEnabled') == 'yes',
        "表格脚本失败: 保留上次快照并提示错误条": getv('u3TableErrKeep') == 'yes',
        "表格脚本恢复: 刷新成功后清除错误条": getv('u3TableErrRecover') == 'yes',
        "导出模型: table 块含列/行/cell 高亮 fill 与标签 tag + 表格标题": getv('u3ExportTable') == 'yes' and getv('u3ExportTitle') == 'yes',
        "数据工作台: 卡片刷新源调 source_import(路径/状态)": getv('u3SrcRefresh') == 'yes',
        "数据工作台: 固化快照清空外部路径并保留缓存预览": getv('u3SrcSnapshot') == 'yes',
        "数据工作台: 监听开关切换写回文档": getv('u3SrcWatch') == 'yes',
        "数据工作台: 固化源不再刷新并给出提示": getv('u3SrcSnapshotRefresh') == 'yes',
        # ---- U4：模板中心 / 文档主题 / 空页占位 / 首次引导 ----
        "U4 欢迎页模板卡片(4 套 + 空白 + A4 禁用)": getv('u4TplCards') == '5/1',
        "U4 首次引导显示并可完成关闭": getv('u4ObVisible') == 'true' and getv('u4ObClosed') == 'true',
        "U4 四套模板实例化(冻结数据/预渲染 SVG/标注/导出)": getv('u4TplResults') == (
            'sales-weekly:3p/frozen/svg/4a/3x,'
            'quarter-review:3p/frozen/svg/1a/3x,'
            'project-progress:2p/frozen/svg/2a/2x,'
            'data-glance:1p/frozen/svg/1a/1x'),
        "U4 主题切换写回画布 CSS 与文档": getv('u4ThemePrimary') == '#1F5FBF' and getv('u4ThemeTitleFont') == 'sans' and getv('u4ThemeSaved') == 'true',
        "U4 主题同步导出(PPTX 背景/标题色/标题字体)": getv('u4ThemeExport') == 'brief-blue/FFFFFF/1F5FBF/Microsoft YaHei UI',
        "U4 画布背景与 12 列网格": getv('u4BgGrid') == '#FBF9F4/true',
        "U4 空页占位与一键插入标题正文": getv('u4EmptyPh') == 'true' and getv('u4EmptyPhInserted') == '2/true',
        # ---- U5 ----
        "U5 脚本文件列表与语法高亮": getv('u5FileListCount') == '1' and getv('u5HlTokens') == 'yes',
        "U5 脚本运行状态/输出折叠/绑定提示": getv('u5RunStateOk') == '成功' and getv('u5LogCount') == '2'
            and getv('u5OutputFold') == 'true/false' and '已绑定' in getv('u5BindHint'),
        "U5 脚本错误行定位与输出展开": getv('u5ErrLine') == '7' and getv('u5ErrBtn') == 'true'
            and getv('u5ErrState') == '失败' and getv('u5ErrOutputOpen') == 'true',
        "U5 导出中心页范围解析": getv('u5RangeCustom') == '0,1,2,4' and getv('u5RangeBad') == 'yes',
        "U5 导出中心格式切换": getv('u5ExOpen') == 'true' and getv('u5FmtPdf') == 'true' and getv('u5FmtPng') == 'true',
        "U5 导出中心 PPTX 页范围与备注选项": getv('u5PptxPages') == '2/--' and getv('u5PptxProgress') == '100%',
        "U5 导出中心 PNG 逐页落盘与结果": getv('u5PngFiles') == '2/demo_p01.png,demo_p02.png'
            and getv('u5PngProgress') == '100%' and getv('u5PngReveal') == 'true',
        "U5 演示 HUD 计时与单屏回退": getv('u5Hud') == 'true' and getv('u5SpeakerFallback') == 'true',
        "U5 演示黑屏/白屏/跳页/备注字号": getv('u5BlankBlack') == 'true' and getv('u5BlankWhite') == 'true'
            and getv('u5BlankOff') == 'true' and getv('u5JumpOpen') == 'true' and getv('u5JumpPage') == '3'
            and getv('u5NotesSize') == '19',
        "U5 演讲者视图双屏创建与状态同步": getv('u5SpeakerOn') == 'true' and getv('u5PresentClosed') == 'true',
    }
    print("\n--- 断言 ---")
    for k, v in checks.items():
        print(f"  [{'PASS' if v else 'FAIL'}] {k}")
    print("\n结论:", "PASS" if all(checks.values()) else "FAIL")
    if not all(checks.values()):
        raise SystemExit(1)
finally:
    server.shutdown()
    diag_path.unlink(missing_ok=True)
    try:
        tdom.unlink(missing_ok=True)
    except OSError:
        pass
