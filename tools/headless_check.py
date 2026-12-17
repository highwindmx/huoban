"""P2–P7a 零构建前端无头验证：从 ui/index.html 派生诊断页，Edge headless 检查。

不修改源文件。起本地 HTTP 服务（ESM 需同源），注入 __TAURI__ mock（doc_open/doc_save/
data_refresh/export_pptx + print/fullscreen mock），验证：
  · P2/P4：画布居中(scale 贴合且舞台不溢出)、缩放、多页缩略图、备注在画布下方、图片导入、拖出画布
  · P5/P6：标注层、版式件（渲染、占位符、编号、编辑提交与取消、落盘、应用到所有页）
  · P7：备注栏折叠、导出 PDF 打印视图、导出 PPTX 模型（文字已编译/图表已栅格化/备注）、演示模式（翻页/N 备注/Esc）
  · P7a：模板加载、插入模板、可折叠脚本编辑器、编辑保存落盘、运行脚本、新建空白脚本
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
      if (cmd === 'doc_open') return Promise.resolve({ ok: true, document: __DOC_JSON__ });
      if (cmd === 'ping') return Promise.resolve({ pong: true, ts: 'diag' });
      if (cmd === 'sidecar_hello') return Promise.resolve({ ok: true, payload: { hello: 'diag' } });
      if (cmd === 'doc_save') { window.__savedDoc = JSON.parse(JSON.stringify(args.document)); return Promise.resolve({ ok: true }); }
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
        return Promise.resolve({ ok: true, changed: true, document: args.document, data_view: __CACHE_JSON__, asset: args.assetName });
      }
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

(async function main() {
  var r = document.createElement('div'); r.id = '__r';
  var p6 = {}, p6b = {}, p7 = {}, p7a = {};
  await waitFor(function () { return !!window.__hbReady; }, 20000);
  document.getElementById('doc-path').value = 'diag.hb';
  document.getElementById('btn-open').click();
  await sleep(900);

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
    handlesOnlySelected = (allHandles.length === 1 && visibleHandles === 1 && blk.classList.contains('selected')) ? 'yes' : 'no';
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
    'p7aScriptOptions:' + p7a.scriptOptions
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
