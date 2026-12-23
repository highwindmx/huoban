"""P2–P7a 零构建前端无头验证：从 ui/index.html 派生诊断页，Edge headless 检查。

不修改源文件。起本地 HTTP 服务（ESM 需同源），注入 __TAURI__ mock（doc_open/doc_save/
data_refresh/export_pptx + print/fullscreen mock），验证：
  · P2/P4：画布居中(scale 贴合且舞台不溢出)、缩放、多页缩略图、备注在画布下方、图片导入、拖出画布
  · P5/P6：标注层、版式件（渲染、占位符、编号、编辑提交与取消、落盘、应用到所有页）
  · P7：备注栏折叠、导出 PDF 打印视图、导出 PPTX 模型（文字已编译/图表已栅格化/备注）、演示模式（翻页/N 备注/Esc）
  · P7a：模板加载、插入模板、可折叠脚本编辑器、编辑保存落盘、运行脚本、新建空白脚本
  · U1：外壳（顶栏/文件菜单/7 选项卡功能区/左侧导航分段/右侧图标栏+任务窗格/状态栏/设置对话框）
  · U7：文献窗格（Alt+5）/引用编号与缺失/refs 自动块/右键菜单/插入与编辑原文/导出上标/导入报告对话框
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
      if (cmd === 'doc_open') { window.__docOpenPath = args.path; return Promise.resolve({ ok: true, document: JSON.parse(JSON.stringify(window.__docOpenDoc || __DOC_JSON__)) }); }
      if (cmd === 'ping') return Promise.resolve({ pong: true, ts: 'diag' });
      if (cmd === 'sidecar_hello') return Promise.resolve({ ok: true, payload: { hello: 'diag' } });
      if (cmd === 'doc_save') { window.__savedDoc = JSON.parse(JSON.stringify(args.document)); window.__docSavePath = args.path; return Promise.resolve({ ok: true }); }
      if (cmd === 'export_pdf_headless') {
        window.__pdfArgs = args;
        if (window.__pdfFail) return Promise.resolve({ ok: false, error: window.__pdfFail });
        return Promise.resolve({ ok: true, path: args.path, bytes: 8192, engine: 'webview2-print-to-pdf' });
      }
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
      if (cmd === 'presenter_self_close') { window.__presenterSelfCloses = (window.__presenterSelfCloses || 0) + 1; return Promise.resolve({ ok: true }); }
      if (cmd === 'present_fullscreen') {
        window.__nativeFs = !!args.enabled;
        (window.__nativeFsCalls = window.__nativeFsCalls || []).push(!!args.enabled);
        return Promise.resolve({ ok: true, fullscreen: !!args.enabled });
      }
      // U6：草稿恢复 / 自绘标题栏 / 窗口控制
      if (cmd === 'recover_save') {
        (window.__recoverCalls = window.__recoverCalls || []).push({ cmd: cmd, args: args });
        return Promise.resolve({ ok: true, doc_id: args.docId, updated_at: '2026-12-18T10:00:00+08:00' });
      }
      if (cmd === 'recover_list') return Promise.resolve(window.__recoverList || []);
      if (cmd === 'recover_load') {
        (window.__recoverCalls = window.__recoverCalls || []).push({ cmd: cmd, args: args });
        if (window.__recoverLoadFail) return Promise.resolve({ ok: false, error: '草稿损坏' });
        return Promise.resolve({ ok: true, document: JSON.parse(JSON.stringify(window.__recoverDoc || {})) });
      }
      if (cmd === 'recover_discard') {
        (window.__recoverCalls = window.__recoverCalls || []).push({ cmd: cmd, args: args });
        return Promise.resolve({ ok: true, removed: true });
      }
      if (cmd === 'set_custom_titlebar') {
        (window.__winCalls = window.__winCalls || []).push({ cmd: cmd, args: args });
        if (window.__titlebarFail) return Promise.resolve({ ok: false, error: '模拟失败' });
        return Promise.resolve({ ok: true, custom: args.enabled });
      }
      if (cmd === 'win_minimize' || cmd === 'win_toggle_maximize' || cmd === 'win_close') {
        (window.__winCalls = window.__winCalls || []).push({ cmd: cmd, args: args });
        return Promise.resolve({ ok: true, maximized: true });
      }
      // U7：文献库文件读取 / Zotero 本机 API（实验）/ 文档导入（PPTX·DOCX）
      if (cmd === 'read_refs_file') {
        window.__refsReadArgs = args;
        if (window.__refsReadFail) return Promise.resolve({ ok: false, error: window.__refsReadFail });
        var rt = window.__refsText || '';
        return Promise.resolve({ ok: true, path: args.path, text: rt, size: rt.length, mtime_ms: window.__refsMtime || 1700000000000 });
      }
      if (cmd === 'zotero_local_fetch') {
        window.__zoteroFetches = (window.__zoteroFetches || 0) + 1;
        if (window.__zoteroFail) return Promise.resolve({ ok: false, error: window.__zoteroFail });
        var zi = window.__zoteroItems || [];
        return Promise.resolve({ ok: true, items: zi, total: zi.length });
      }
      if (cmd === 'import_document') {
        window.__importCalls = window.__importCalls || [];
        window.__importCalls.push({ path: args.path, kind: args.kind });
        if (window.__importFail) return Promise.resolve({ ok: false, error: window.__importFail });
        return Promise.resolve({ ok: true, document: JSON.parse(JSON.stringify(window.__importDoc || {})), report: JSON.parse(JSON.stringify(window.__importReport || {})) });
      }
      // V5.1 P2/P5/P6：内容脚本 / 窗口注册表 / 新窗口 / 合并
      if (cmd === 'run_content_script') {
        window.__contentArgs = args;
        if (window.__contentFail) return Promise.resolve({ ok: false, document: null, output: '', error: window.__contentFail });
        var cd = JSON.parse(JSON.stringify(args.document));
        var co = args.output || ('cache/script-output/chart-' + args.blockId + '.json');
        cd.extras = cd.extras || {};
        cd.extras[co] = Array.from(new TextEncoder().encode(window.__contentOutput || '{"text":"脚本产物示例"}'));
        return Promise.resolve({ ok: true, document: cd, output: co, error: null });
      }
      if (cmd === 'window_register') { window.__winRegArgs = args; return Promise.resolve({ ok: true }); }
      if (cmd === 'window_unregister') return Promise.resolve({ ok: true });
      if (cmd === 'window_boot_doc') return Promise.resolve({ ok: true, path: window.__bootDocPath || '' });
      if (cmd === 'window_list') return Promise.resolve({ ok: true, windows: window.__windowsList || [] });
      if (cmd === 'window_send_doc') { window.__sendDocArgs = args; return Promise.resolve({ ok: true }); }
      if (cmd === 'window_focus') return Promise.resolve({ ok: true });
      if (cmd === 'doc_open_window') { window.__openWindowArgs = args; return Promise.resolve({ ok: true, label: 'doc-win-1' }); }
      return Promise.resolve({ ok: true });
    }
  },
  window: (function () {
    var winMock = {
      label: 'main',
      destroy: function () {
        window.__winDestroyCalls = (window.__winDestroyCalls || 0) + 1;
        return Promise.resolve();
      },
      onCloseRequested: function (cb) {
        window.__closeRequestedCb = cb;
        // 复刻 Tauri API 行为：回调未 preventDefault 时由框架自动 destroy
        window.__triggerWindowClose = async function () {
          var ev = { prevented: false, preventDefault: function () { this.prevented = true; } };
          await cb(ev);
          if (!ev.prevented) { await winMock.destroy(); }
          return ev;
        };
        return Promise.resolve(function () {});
      }
    };
    return { getCurrentWindow: function () { return winMock; } };
  })()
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
  var p6 = {}, p6b = {}, p7 = {}, p7a = {}, v06 = {}, v07 = {}, v08 = {}, v09 = {};
  await waitFor(function () { return !!window.__hbReady; }, 20000);
  await sleep(120);
  var v06Def = window.__ribbonCustom.defaultLayout;
  var v06Cur = window.__ribbonCustom.getModel();
  function v06Canon(o) { return JSON.stringify(o, Object.keys(o).sort()); }
  v06.defaultMatch = String(v06Canon(v06Cur) === v06Canon(v06Def));
  v06.defaultTabOrder = v06Cur.tabs.map(function (t) { return t.id; }).join(',');
  // 追加#2：批注气泡默认开启
  var v07BubbleBtn = document.getElementById('btn-toggle-comment-bubbles');
  v07.bubbleDefaultOn = String(!document.body.classList.contains('comments-hidden') &&
    v07BubbleBtn && v07BubbleBtn.classList.contains('active') && v07BubbleBtn.getAttribute('aria-pressed') === 'true');
  // 追加#4：左栏查找/替换为/范围标签与输入框同行
  document.querySelector('.left-tab[data-left="find"]')?.click();
  await sleep(70);
  var v07Grid = document.querySelector('#find-replace-dialog .fr-grid');
  function v07RowOk(sel, inp) {
    var lb = document.querySelector(sel), ib = document.getElementById(inp);
    if (!lb || !ib) return false;
    var lr = lb.getBoundingClientRect(), ir = ib.getBoundingClientRect();
    return lr.right <= ir.left + 1 && Math.abs((lr.top + lr.height / 2) - (ir.top + ir.height / 2)) < 8;
  }
  var v07Panel = document.getElementById('find-replace-dialog');
  v07.findRows = String(!!v07Grid && !!v07Panel && getComputedStyle(v07Panel).display !== 'none' &&
    getComputedStyle(v07Grid).display === 'grid' && document.getElementById('fr-query').getBoundingClientRect().width > 80 &&
    v07RowOk('label[for="fr-query"]', 'fr-query') && v07RowOk('label[for="fr-replace"]', 'fr-replace') && v07RowOk('label[for="fr-scope"]', 'fr-scope'));
  document.getElementById('btn-find-close')?.click();
  await sleep(30);
  document.querySelector('.left-tab[data-left="slides"]')?.click();
  await sleep(30);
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
  p7.presentFs = (window.__nativeFsCalls || []).filter(Boolean).length;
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
  p7.presentFsExited = String(window.__nativeFs === false && window.__fsEl === null);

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
  p7a.gutterLines = document.querySelectorAll('#sd-lines .sd-gutter-line').length;
  var gutterBefore = p7a.gutterLines;
  ta.value += '\n# gutter-live-check\n';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  p7a.gutterLive = document.querySelectorAll('#sd-lines .sd-gutter-line').length === gutterBefore + 2 ? 'yes' : 'no';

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
  p7a.dvStatus = txt('#doc-status');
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
  // 右侧图标栏 + 任务窗格切换 / 收起（V5.1 R31：data/script → code）
  clickSel('.rail-btn[data-pane="code"]');
  u1.paneData = String(document.querySelector('.task-pane[data-pane="code"]').classList.contains('active') &&
    !document.getElementById('pane-wrap').classList.contains('collapsed'));
  u1.paneMergedRail = String(!document.querySelector('.rail-btn[data-pane="data"]') &&
    !document.querySelector('.rail-btn[data-pane="script"]') &&
    !!document.querySelector('.task-pane[data-pane="code"] #cm-source-kind') &&
    !!document.querySelector('.task-pane[data-pane="code"] #cm-output-form'));
  clickSel('.task-pane[data-pane="code"] #btn-manage-inputs');
  await sleep(20);
  u1.paneScript = String(!!document.getElementById('input-manager-dialog') && !document.getElementById('input-manager-dialog').hidden);
  clickSel('#btn-inputs-close');
  await sleep(20);
  clickSel('.rail-btn[data-pane="code"]');
  u1.paneCollapsed = String(document.getElementById('pane-wrap').classList.contains('collapsed'));
  clickSel('.rail-btn[data-pane="props"]');
  u1.paneProps = String(!document.getElementById('pane-wrap').classList.contains('collapsed') &&
    document.querySelector('.task-pane[data-pane="props"]').classList.contains('active'));

  // v0.0.3 UI 改造断言
  // #1 新建标签加号紧跟最后一个标签（doc-tabs 不再 flex:1 撑满）
  u1.v030TabAddFollows = String((function () {
    var tabs = document.getElementById('doc-tabs'), add = document.getElementById('btn-new-tab');
    if (!tabs || !add) return false;
    var tr = tabs.getBoundingClientRect(), ar = add.getBoundingClientRect();
    return Math.abs(ar.left - tr.right) < 24; // 加号紧贴标签区右侧
  })());
  // #3 / V5.1 R3 二次：组宽不收缩，组内控件不越过分隔线、相邻组不重叠（窄窗口由面板横向滚动兜底）
  u1.v030RibbonWrap = String((function () {
    var rib = document.querySelector('.ribbon'), panel = document.querySelector('.ribbon-panel.active');
    var body = panel && panel.querySelector('.rgroup-body');
    if (!rib || !panel || !body) return false;
    if (getComputedStyle(rib).overflowX === 'auto') return false;
    if (getComputedStyle(body).display !== 'grid') return false;
    var groups = Array.prototype.slice.call(panel.querySelectorAll(':scope > .rgroup'))
      .sort(function (a, b) { return a.getBoundingClientRect().left - b.getBoundingClientRect().left; });
    var prevR = null;
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i], gr = g.getBoundingClientRect(), b = g.querySelector('.rgroup-body');
      if (!b || gr.width < 1) continue;
      if (prevR !== null && gr.left < prevR - 1) return false;
      var br = b.getBoundingClientRect();
      if (br.left < gr.left - 1 || br.right > gr.right + 1) return false;
      var kids = Array.prototype.slice.call(b.children);
      for (var j = 0; j < kids.length; j++) {
        var kr = kids[j].getBoundingClientRect();
        if (kr.width === 0 && kr.height === 0) continue;
        if (kr.right > gr.right + 1 || kr.left < gr.left - 1) return false;
      }
      prevR = gr.right;
    }
    return prevR !== null;
  })());
  // V5.1 R30：页面结构由右栏改为视图页模式栏按钮弹窗（#structure-dialog 内 #tree）
  clickSel('.tab[data-tab="view"]');
  var sbtn = document.getElementById('btn-structure-dialog');
  if (sbtn) sbtn.click();
  await sleep(30);
  var sdlg = document.getElementById('structure-dialog');
  u1.v030StructPane = String(!!sdlg && !sdlg.hidden && !!sdlg.querySelector('#tree') &&
    sdlg.querySelectorAll('#tree .item').length >= 1 && !document.querySelector('.rail-btn[data-pane="structure"]'));
  var sclose = document.getElementById('btn-structure-close');
  if (sclose) sclose.click();
  u1.v51StructClosed = String(!!sdlg && sdlg.hidden);
  clickSel('.tab[data-tab="start"]');
  clickSel('.rail-btn[data-pane="props"]');
  // V5.1 R29/R32：历史记录迁到左栏标签（倒序时间线 + Alt+Shift+3）
  u1.v030HistPane = String(!!document.querySelector('.left-tab[data-left="history"]') &&
    !document.querySelector('.rail-btn[data-pane="history"]'));
  keyMod('3', { altKey: true, shiftKey: true });
  await sleep(20);
  u1.v030HistAlt7 = String(!document.querySelector('.left-body[data-left-body="history"]').hidden &&
    !!document.getElementById('history-list') && document.querySelectorAll('#history-list .history-item').length >= 1);
  clickSel('.left-tab[data-left="slides"]');
  clickSel('.rail-btn[data-pane="props"]');
  // #12 母版工具条在顶部（非底部）
  u1.v030MasterBarTop = String((function () {
    var bar = document.getElementById('master-bar'), r = bar.getBoundingClientRect();
    return r.top >= 0 && r.top < window.innerHeight / 2;
  })());
  // #2 脚本编辑器为浮窗：关闭按钮存在、拖动把手存在、遮罩存在
  u1.v030ScriptFloat = String(!!document.getElementById('btn-script-close') &&
    !!document.getElementById('sd-head') && !!document.getElementById('sd-mask'));
  // #9 图片粘贴：共用的图片落地函数已暴露（文件导入与剪贴板粘贴共用）
  u1.v030ImagePaste = String(typeof window.__hb.placeImageAsset === 'function');
  // x13 本轮 15 项结构断言（母版条入功能区 / 专注退出 / 审阅窗格 / 颜色选择器 / 右键菜单 / 内容来源 / 设置分页）
  u1.x13MasterInRibbon = String(!!document.querySelector('#shell-top #master-bar') &&
    getComputedStyle(document.getElementById('master-bar')).position !== 'fixed');
  u1.x13FocusExitId = String(!!document.getElementById('focus-exit') && !document.getElementById('btn-focus-exit'));
  u1.x13ReviewPane = String(!!document.querySelector('.left-tab[data-left="review"]') &&
    !!document.querySelector('.left-body[data-left-body="review"] #comment-list'));
  u1.x13ColorPickers = String(document.querySelectorAll('.cp-wrap').length >= 2);
  u1.x13PaneCtx = (function () {
    var pb = document.querySelector('.task-pane[data-pane="props"] .pane-body');
    if (!pb) return 'no-body';
    pb.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    var m = document.getElementById('pane-ctx-menu');
    var ok = !!m && !m.hidden && m.querySelectorAll('.pane-ctx-item').length >= 1;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return String(ok && m.hidden);
  })();
  u1.x13SourceControls = String(!!document.getElementById('opt-source-kind') && !!document.getElementById('opt-source-run'));
  var setNavs = Array.from(document.querySelectorAll('.set-nav-item')).map(function (n) { return n.dataset.setPage; });
  u1.x13SetTabs = (setNavs.length >= 6 && document.querySelectorAll('.set-content .set-page').length === setNavs.length) ? 'yes' : setNavs.join(',');
  clickSel('.titlebar [data-cmd="settings"]');
  await sleep(40);
  var sdlg = document.getElementById('settings-dialog');
  u1.x13SettingsOpen = String(!!sdlg && !sdlg.hidden);
  var navFont = document.querySelector('.set-nav-item[data-set-page="font"]');
  if (navFont) navFont.click();
  await sleep(20);
  u1.x13SetFontPage = String(!!document.querySelector('.set-page[data-set-page="font"]').classList.contains('active') &&
    !!document.getElementById('btn-font-embed') && !!document.getElementById('font-path'));
  clickSel('#btn-settings-close');
  await sleep(20);
  u1.x13SettingsClosed = String(!!sdlg && sdlg.hidden);
  // 功能区 data-cmd 委托（审阅 tab → 本页标注规则 / 规则管理器弹窗）
  clickSel('.tab[data-tab="review"]');
  clickSel('.ribbon-panel[data-panel="review"] [data-cmd="pane-annot-rule"]');
  u1.ribbonCmd = String(document.querySelector('.task-pane[data-pane="annot"]').classList.contains('active') && document.getElementById('an-filter-page').classList.contains('active'));
  clickSel('#btn-rule-manager-open');
  await sleep(20);
  u1.ruleMgrOpen = String(!!document.getElementById('rule-manager-dialog') && !document.getElementById('rule-manager-dialog').hidden);
  clickSel('#btn-rm-close');
  await sleep(20);
  u1.v51Tabs = Array.from(document.querySelectorAll('.tab-row .tab[data-tab]')).sort(function (a, b) { return a.getBoundingClientRect().left - b.getBoundingClientRect().left; }).map(function (t) { return t.dataset.tab; }).join(',');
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
  // v0.0.4：内置数据源管理窗不再设置外部数据源与脚本，外部 CSV 选择入口整体移除
  u1.pickCsvBtnInPane = String(!document.querySelector('#btn-pick-csv') && !document.querySelector('#ds-file-name'));
  u1.pickCsvFallback = 'removed';
  u1.csvPicked = document.getElementById('ds-csv').value;
  u1.csvPill = 'removed';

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

  // v0.0.3 #6 历史列表点击跳转（撤销一步 → 重做一步，相对断言）
  var hbNow = window.__hb.history.entries();
  u2.histItemCount = hbNow.items.length;
  var prevIdx = Math.max(0, hbNow.cursor - 1);
  var btnPrev = document.querySelector('#history-list .history-item[data-hist-index="' + prevIdx + '"]');
  u2.histBtnExists = String(!!btnPrev);
  if (btnPrev) { btnPrev.click(); await sleep(60); }
  u2.histUndoJump = String(window.__hb.history.entries().cursor === prevIdx);
  var btnCur = document.querySelector('#history-list .history-item[data-hist-index="' + hbNow.cursor + '"]');
  if (btnCur) { btnCur.click(); await sleep(60); }
  u2.histRedoJump = String(window.__hb.history.entries().cursor === hbNow.cursor);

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
  // x13-#8：快速复制按钮已移除，改为设置项 copy-mode=quick 时 Ctrl+D 走原位副本
  u2.dupBtnRemoved = String(!document.getElementById('btn-duplicate'));
  var cmSel = document.getElementById('copy-mode');
  u2.copyModeOption = String(!!cmSel && cmSel.options.length === 2 && cmSel.value === 'normal');
  var beforeDup = docBlocks0().length;
  selOne('b1');
  await sleep(30);
  cmSel.value = 'quick';
  cmSel.dispatchEvent(new Event('change', { bubbles: true }));
  keyMod('d', { ctrlKey: true });
  await sleep(50);
  var afterDupBlocks = docBlocks0();
  var dupLast = afterDupBlocks[afterDupBlocks.length - 1];
  u2.dupCount = afterDupBlocks.length - beforeDup;
  u2.dupOffset = (Math.abs(dupLast.rect.x - 0.07) < 1e-6 && Math.abs(dupLast.rect.y - 0.07) < 1e-6) ? 'yes' : JSON.stringify(dupLast.rect);
  u2.dupSelected = (HB.editor.getSelectedIds().length === 1 && HB.editor.getSelectedIds()[0] === dupLast.id) ? 'yes' : 'no';
  keyMod('z', { ctrlKey: true });
  await sleep(50);
  u2.dupUndo = docBlocks0().length - beforeDup;
  cmSel.value = 'normal';
  cmSel.dispatchEvent(new Event('change', { bubbles: true }));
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

  // U2-10 IME 保护 + 文本块多行：组合期间 Enter 不提交不换行；组合结束后 Enter 换行（<br>），Ctrl+Enter 提交；Esc 取消
  selOne('b1');
  HB.editor.editBlock('b1');
  await sleep(30);
  var innerB1 = blkEl('b1').querySelector('.hb-text-inner');
  u2.imeEditing = String(innerB1.isContentEditable);
  innerB1.textContent = 'IME文本';
  (function () {
    var r = document.createRange();
    r.selectNodeContents(innerB1); r.collapse(false);
    var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  })();
  innerB1.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  innerB1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await sleep(20);
  u2.imeStayEditing = String(innerB1.isContentEditable);
  innerB1.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  // 普通 Enter：文本块插入换行，不提交
  innerB1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await sleep(20);
  u2.textEnterBreak = String(innerB1.isContentEditable && !!innerB1.querySelector('br'));
  // 在光标处继续输入第二行
  var selR = window.getSelection().getRangeAt(0);
  selR.insertNode(document.createTextNode('第二行'));
  // Ctrl+Enter：提交多行文本
  innerB1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
  await sleep(40);
  var b1ime = docBlocks0().filter(function (b) { return b.id === 'b1'; })[0];
  u2.imeCommitted = (b1ime.content.text === 'IME文本\n第二行' && !blkEl('b1').querySelector('.hb-text-inner').isContentEditable) ? 'yes' : (b1ime.content.text + '/' + blkEl('b1').querySelector('.hb-text-inner').isContentEditable);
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
  // V5.1 R28：关闭脏标签弹应用内三选一（保存 / 不保存 / 取消）
  var beforeCloseCnt = HB.docTabs.length;
  document.querySelector('.doc-tab[data-tab-id="' + newTabId + '"] .doc-tab-close').click();
  await sleep(70);
  var cdlg = document.getElementById('close-confirm-dialog');
  u3.closeCancelled = (HB.docTabs.length === beforeCloseCnt && cdlg && !cdlg.hidden) ? 'yes' : 'no';
  document.getElementById('btn-close-cancel').click();
  await sleep(40);
  var afterCancel = (HB.docTabs.length === beforeCloseCnt && cdlg.hidden) ? 'yes' : 'no';
  document.querySelector('.doc-tab[data-tab-id="' + newTabId + '"] .doc-tab-close').click();
  await sleep(70);
  var dlgAgain = (cdlg && !cdlg.hidden) ? 'yes' : 'no';
  document.getElementById('btn-close-discard').click();
  await sleep(120);
  u3.closeDirty = (afterCancel === 'yes' && dlgAgain === 'yes' &&
    HB.docTabs.length === beforeCloseCnt - 1 && HB.getActiveTabId() !== newTabId) ? 'yes' : 'no';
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
  document.querySelector('.rail-btn[data-pane="code"]').click();
  await sleep(60);
  u3.wbEmpty = !document.querySelector('#source-list') && !document.querySelector('#il-external-panel') ? 'yes' : 'no';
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
  u3.wbCard = (srcListNow.length === 1 && srcListNow[0].name === '临床数据' &&
    !document.querySelector('#source-list') && !document.querySelector('#il-tabs')) ? 'yes' : 'no';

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

  // ===== v0.0.3 #11：文字块 / 图片块标注规则 + 图层排序 =====
  HB.canvas.goto(0); // s1 封面：含文字块 b1「封面标题」
  await sleep(80);
  // 文字规则：通配符「封面*」匹配 b1 → 套 note 样式
  var anApply = document.getElementById('an-apply');
  anApply.value = 'text'; anApply.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  u3.v030ApplySwitch = (document.getElementById('an-scope').closest('.row').style.display === 'none' &&
    document.getElementById('an-match').closest('.row').style.display !== 'none' &&
    document.getElementById('an-target').querySelector('option[value="b1"]') !== null) ? 'yes' : 'no';
  document.getElementById('an-target').value = 'b1';
  document.getElementById('an-match-mode').value = 'wildcard';
  document.getElementById('an-match').value = '封面*';
  document.getElementById('an-style').value = 'note';
  document.getElementById('btn-add-rule').click();
  await sleep(100);
  var textRule = HB.getDoc().annotations.rules.filter(function (r) { return r.apply === 'text' && r.target === 'b1'; })[0];
  u3.v030TextRule = (!!textRule && textRule.match.pattern === '封面*' && textRule.do.style === 'note' &&
    !!HB.canvas.stage.querySelector('[data-block-id="b1"] .hb-text-inner.hb-ann-style-note')) ? 'yes' : 'no';
  // 正则模式：\d+ 不匹配中文标题 → 不命中
  var reRule = textRule;
  reRule.match = { mode: 'regex', pattern: '\\d+' };
  HB.applyAnnotations();
  await sleep(60);
  u3.v030RegexMiss = (!HB.canvas.stage.querySelector('[data-block-id="b1"] .hb-ann-style-note')) ? 'yes' : 'no';
  reRule.match = { mode: 'wildcard', pattern: '封面*' };
  HB.applyAnnotations();
  await sleep(60);
  // 图片规则：动态注入图片块 → 属性匹配 → 变换
  var vdoc = HB.getDoc();
  vdoc.content.slides[0].blocks.push({ id: 'vimg1', type: 'image', layer: 'layout',
    rect: { x: 0.6, y: 0.3, w: 0.3, h: 0.3 }, content: { asset: 'assets/chart1.svg', alt: '封面图' } });
  HB.canvas.setDocument(vdoc, true);
  await sleep(80);
  anApply.value = 'image'; anApply.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  document.getElementById('an-target').value = 'vimg1';
  document.getElementById('an-match-mode').value = 'wildcard';
  document.getElementById('an-match').value = '封面*';
  document.getElementById('an-match-field').value = 'alt';
  document.getElementById('an-rotate').value = '90';
  document.getElementById('an-flip-h').checked = true;
  document.getElementById('btn-add-rule').click();
  await sleep(100);
  var imgEl = HB.canvas.stage.querySelector('[data-block-id="vimg1"] .hb-img');
  u3.v030ImageRule = (!!imgEl && imgEl.style.transform.indexOf('rotate(90deg)') >= 0 &&
    imgEl.style.transform.indexOf('scaleX(-1)') >= 0 &&
    !!HB.canvas.stage.querySelector('[data-block-id="vimg1"].hb-ann-image')) ? 'yes' : 'no';
  // 图层排序：新增两条规则，上移一条验证顺序变化
  var rulesNow = HB.getDoc().annotations.rules;
  var orderBefore = rulesNow.map(function (r) { return r.id; }).join(',');
  var upBtn = document.querySelector('#rule-list [data-rule-up]:not([disabled])');
  if (upBtn) upBtn.click();
  await sleep(80);
  var orderAfter = HB.getDoc().annotations.rules.map(function (r) { return r.id; }).join(',');
  u3.v030LayerOrder = (orderBefore !== orderAfter) ? 'yes' : 'no';
  // 清理：删除新增的 text/image 规则 + 图片块，恢复原状
  var doc2 = HB.getDoc();
  doc2.annotations.rules = doc2.annotations.rules.filter(function (r) { return r.apply !== 'text' && r.apply !== 'image'; });
  doc2.content.slides[0].blocks = doc2.content.slides[0].blocks.filter(function (b) { return b.id !== 'vimg1'; });
  HB.canvas.setDocument(doc2, true);
  anApply.value = 'data'; anApply.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);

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

  // v0.0.4：内置数据源管理窗移除了「外部数据源与脚本」页签，源卡片操作不再提供
  document.querySelector('.rail-btn[data-pane="code"]').click();
  await sleep(60);
  var srcAfterSnap = HB.getDoc().sources.sources[0];
  u3.srcRefresh = (!document.querySelector('#source-list') && !!srcAfterSnap) ? 'yes' : 'no';
  u3.srcSnapshot = (!document.querySelector('#il-external-panel') && !!srcAfterSnap) ? 'yes' : 'no';
  u3.srcWatch = 'removed';
  u3.srcSnapshotRefresh = 'removed';

  // ===== v0.0.4：代码栏合并后仅保留输入/脚本/输出，脚本管理器移出管理窗 =====
  document.querySelector('.rail-btn[data-pane="code"]').click();
  await sleep(60);
  u3.v030MgrTitle = (document.querySelector('.task-pane[data-pane="code"] .pane-head h2').textContent === '代码') ? 'yes' : 'no';
  u3.v030Outputs = (!document.querySelector('#sm-output-list') && !document.querySelector('#btn-cm-run')) ? 'yes' : 'no';
  HB.editor.selectBlock('c1');
  await sleep(60);
  u3.v030Locate = (HB.editor.getSelectedId() === 'c1') ? 'yes' : 'no';
  var mgrDoc = HB.getDoc();
  mgrDoc.extras = mgrDoc.extras || {};
  mgrDoc.extras['scripts/mgr_test.py'] = Array.from(new TextEncoder().encode('print("x")'));
  HB.canvas.setDocument(mgrDoc, false);
  HB.renderSourceWorkbench();
  await sleep(60);
  u3.v030ScriptList = (!document.querySelector('#sm-script-list') &&
    window.__hbScripts.listScripts().indexOf('scripts/mgr_test.py') >= 0) ? 'yes' : 'no';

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
  u5.outputFold1 = String(!document.getElementById('btn-sp-output-toggle'));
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

  // ================= U6：命令面板 / 快捷键总表 / 标尺与网格 / 专注模式 / 草稿恢复 / 反馈 / 自绘标题栏 / 虚拟滚动 =================
  var u6 = {};
  var fb = await import('./feedback.js');
  var stMod = await import('./store.js');
  document.getElementById('export-dialog').hidden = true;
  document.querySelectorAll('#toast-stack .toast-item').forEach(function (n) { n.remove(); });
  document.querySelectorAll('#banner-stack .banner-item').forEach(function (n) { n.remove(); });
  HB.canvas.goto(0);
  if (HB.editor.hasSelection()) HB.editor.clearSelection();
  await sleep(40);

  // 1) Ctrl+K 打开命令面板：焦点在输入框、条目覆盖命令与动态内容
  keyMod('k', { ctrlKey: true });
  await sleep(50);
  var pal = HB.palette;
  var items0 = pal.getItems();
  u6.open = String(!document.getElementById('cmd-palette').hidden && pal.isOpen());
  u6.inputFocus = String(document.activeElement === document.getElementById('cp-input'));
  u6.itemCount = String(items0.length);
  u6.hasCats = String(pal.getCategory() === 'all' && document.querySelectorAll('#cp-cats [data-cp-cat]').length === 7);
  u6.cmdCount = String(items0.filter(function (i) { return i.category === 'cmd'; }).length);
  u6.kinds = ['page', 'block', 'rule', 'script', 'template'].filter(function (c) {
    return items0.some(function (i) { return i.category === c; });
  }).join(',');

  // 2) 拼音首字母（sx → 刷新 / bc → 保存）
  pal.query('sx');
  u6.pinyin = String(pal.getVisibleLabels().some(function (l) { return l.indexOf('刷新') === 0; }));

  pal.query('bc');
  u6.pinyin2 = String(pal.getVisibleLabels().some(function (l) { return l.indexOf('保存') === 0; }));

  // 3) 页面条目：检索「第 2 页」并 Enter 执行 → 切页并关闭面板
  pal.query('第 2 页');
  var pageLabs = pal.getVisibleLabels();
  u6.pageHit = pageLabs.length ? pageLabs[0] : '';
  var beforePage = HB.canvas.getPageIndex();
  pal.moveActive(1);
  pal.moveActive(-1);
  pal.executeActive();
  await sleep(50);
  u6.pageJump = String(beforePage !== 1 && HB.canvas.getPageIndex() === 1);
  u6.closedByExec = String(document.getElementById('cmd-palette').hidden && !pal.isOpen());

  // 4) Tab 切换分类 / 块条目执行（切页并选中）→ aria-label / 屏幕阅读器状态
  keyMod('k', { ctrlKey: true });
  await sleep(30);
  var cpInput = document.getElementById('cp-input');
  cpInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  u6.tabCat = pal.getCategory();
  cpInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
  u6.tabCatBack = pal.getCategory();
  pal.setCategory('block');
  pal.query('');
  u6.blockHit = String(pal.getVisibleLabels().length);
  pal.executeActive();
  await sleep(60);
  u6.blockSelect = String(HB.editor.getSelectedIds().length === 1);
  var selEl = document.querySelector('.hb-block.selected');
  u6.a11yLabel = selEl ? (selEl.getAttribute('aria-label') || '') : '';
  u6.a11yRole = selEl ? ((selEl.getAttribute('role') || '') + '/' + (selEl.getAttribute('tabindex') || '')) : '';
  u6.srStatus = document.getElementById('sr-status').textContent;

  // 5) 无结果提示 + Esc 关闭
  keyMod('k', { ctrlKey: true });
  await sleep(30);
  pal.query('zzzzqqqq');
  u6.emptyShown = String(!document.getElementById('cp-empty').hidden && pal.getVisible().length === 0);
  key('Escape');
  await sleep(30);
  u6.escClosed = String(document.getElementById('cmd-palette').hidden && !pal.isOpen());

  // 6) F1 快捷键总表：分组/条目齐全，Esc 关闭
  key('F1');
  await sleep(30);
  u6.scOpen = String(!document.getElementById('shortcuts-dialog').hidden);
  u6.scGroups = String(document.querySelectorAll('#shortcuts-body .sc-group').length);
  u6.scRows = String(document.querySelectorAll('#shortcuts-body .sc-row').length);
  key('Escape');
  await sleep(30);
  u6.scClosed = String(document.getElementById('shortcuts-dialog').hidden);

  // 7) Ctrl+F1 折叠 / 展开功能区
  keyMod('F1', { ctrlKey: true });
  await sleep(30);
  u6.ribbonCollapsed = String(document.documentElement.classList.contains('ribbon-collapsed') && getComputedStyle(document.querySelector('.ribbon')).display === 'none');
  keyMod('F1', { ctrlKey: true });
  await sleep(30);
  u6.ribbonRestored = String(!document.documentElement.classList.contains('ribbon-collapsed'));

  // 8) Alt+1…4 切换右侧窗格
  keyMod('3', { altKey: true });
  await sleep(30);
  u6.paneAnnot = String(document.querySelector('.task-pane[data-pane="annot"]').classList.contains('active'));
  keyMod('1', { altKey: true });
  await sleep(20);
  u6.paneProps = String(document.querySelector('.task-pane[data-pane="props"]').classList.contains('active'));

  // 9) 专注模式：Ctrl+Shift+H 进入（隐藏外壳与左右栏），Esc 退出
  keyMod('h', { ctrlKey: true, shiftKey: true });
  await sleep(50);
  var hiddenTop = getComputedStyle(document.querySelector('.shell-top')).display === 'none';
  var hiddenLeft = getComputedStyle(document.querySelector('.left')).display === 'none';
  var hiddenRight = getComputedStyle(document.querySelector('.right')).display === 'none';
  u6.focusOn = String(document.body.classList.contains('focus-mode') && hiddenTop && hiddenLeft && hiddenRight && !document.getElementById('focus-exit').hidden);
  u6.focusCanvasKept = String(getComputedStyle(document.querySelector('.center')).display !== 'none');
  key('Escape');
  await sleep(50);
  u6.focusOff = String(!document.body.classList.contains('focus-mode') && document.getElementById('focus-exit').hidden);

  // 10) 标尺开关：0–100% 每 5% 一刻度（21 条，主刻度 11 条，标签 6 个），对齐画布，显隐落 app_state
  var chkR = document.getElementById('chk-rulers');
  chkR.checked = true; chkR.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  u6.rulerOn = String(HB.rulers.isVisible() && !document.getElementById('hb-rulers').hidden);
  u6.rulerTicks = document.querySelectorAll('#ruler-h .rtick').length + '/' + document.querySelectorAll('#ruler-v .rtick').length;
  u6.rulerMajor = document.querySelectorAll('#ruler-h .rtick.major').length + '/' + document.querySelectorAll('#ruler-v .rtick.major').length;
  u6.rulerLabels = Array.prototype.map.call(document.querySelectorAll('#ruler-h .rlab'), function (n) { return n.textContent; }).join(',');
  var rr = document.getElementById('ruler-h').getBoundingClientRect();
  var srect = HB.canvas.stage.getBoundingClientRect();
  u6.rulerPos = String(Math.abs(rr.left - srect.left) < 3 && rr.bottom <= srect.top + 1 && rr.width > 50);
  await waitFor(function () { return (window.__appState || {}).showRulers === true; }, 3000);
  u6.rulerSaved = String((window.__appState || {}).showRulers === true);
  chkR.checked = false; chkR.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(40);
  u6.rulerOff = String(!HB.rulers.isVisible() && document.getElementById('hb-rulers').hidden);

  // 11) 网格开关（视图面板复选框 → 文档 layout.show_grid + 根类）
  var chkV = document.getElementById('chk-view-grid');
  HB.setGrid(false);
  await sleep(30);
  chkV.checked = true; chkV.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(30);
  u6.gridOn = String(HB.getDoc().layout.canvas.show_grid === true && document.documentElement.classList.contains('doc-show-grid') && chkV.checked);
  chkV.checked = false; chkV.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(30);
  u6.gridOff = String(HB.getDoc().layout.canvas.show_grid === false && !document.documentElement.classList.contains('doc-show-grid'));

  // 12) Toast：右下角堆叠最多 3 条，role=status，可带动作按钮
  var tAct = 0;
  for (var ti = 0; ti < 4; ti++) fb.toast('提示 ' + ti, { type: ti === 1 ? 'fail' : 'ok' });
  fb.toast('可撤销', { type: 'info', action: { label: '撤销', onClick: function () { tAct++; } } });
  var tItems = document.querySelectorAll('#toast-stack .toast-item');
  u6.toastCount = String(tItems.length);
  u6.toastRole = (document.getElementById('toast-stack').getAttribute('role') || '') + '/' + (tItems[0] ? tItems[0].getAttribute('role') : '');
  var tActBtn = document.querySelector('#toast-stack .toast-action');
  if (tActBtn) tActBtn.click();
  u6.toastAction = String(tAct === 1);
  fb.clearToasts();
  u6.toastCleared = String(document.querySelectorAll('#toast-stack .toast-item').length === 0);

  // 13) 保存失败横幅：可操作错误（重试 / 另存为），同 id 替换不重复堆叠
  HB.showSaveErrorBanner('D:/tmp/demo.hb', '磁盘已满');
  await sleep(30);
  var sb = document.querySelector('#banner-stack [data-banner-id="save-error"]');
  u6.saveBanner = String(!!sb && (sb.textContent || '').indexOf('磁盘已满') >= 0 && sb.querySelectorAll('.banner-btn').length === 2);
  HB.showSaveErrorBanner('D:/tmp/demo.hb', '再次失败');
  await sleep(20);
  u6.bannerSingle = String(document.querySelectorAll('#banner-stack [data-banner-id="save-error"]').length === 1);
  fb.removeBanner('save-error');
  u6.bannerRemoved = String(document.querySelectorAll('#banner-stack .banner-item').length === 0);

  // 14) 草稿恢复：定时快照（仅脏标签，开关可控）/ 启动横幅 / 恢复 / 丢弃
  window.__recoverCalls = [];
  window.__recoverList = [];
  HB.setGrid(true);
  await sleep(30);
  var savedN = await HB.recoverTick();
  await sleep(60);
  var rsave = (window.__recoverCalls || []).filter(function (c) { return c.cmd === 'recover_save'; });
  u6.tickSaved = String(savedN);
  u6.tickCalls = String(rsave.length);
  u6.tickDoc = rsave.length ? (rsave.some(function (c) {
    return c.args && c.args.docId === HB.getDoc().manifest.doc_id && c.args.document && c.args.document.manifest;
  }) ? 'yes' : 'no') : 'no';
  stMod.patchState({ autoRecover: false });
  await sleep(30);
  u6.tickOff = String(await HB.recoverTick());
  stMod.patchState({ autoRecover: true });
  await sleep(30);
  HB.setGrid(false);

  var entryRec = { doc_id: 'rc-1', title: '恢复测试', path: '', updated_at: '2026-12-18T10:00:00+08:00', size: 1234 };
  window.__recoverList = [entryRec];
  await HB.checkRecoverDrafts();
  await sleep(20);
  var rb = document.querySelector('#banner-stack [data-banner-id="recover-draft"]');
  u6.recBanner = String(!!rb && (rb.textContent || '').indexOf('恢复测试') >= 0 && rb.querySelectorAll('.banner-btn').length === 2);
  var recDoc = JSON.parse(JSON.stringify(HB.getDoc()));
  recDoc.manifest.doc_id = 'rc-1';
  recDoc.manifest.title = '恢复测试';
  window.__recoverDoc = recDoc;
  window.__recoverCalls = [];
  var tabsBefore = HB.docTabs.length;
  await HB.recoverDraft(entryRec);
  await sleep(60);
  u6.recRestored = String(HB.getDoc().manifest.title === '恢复测试' && HB.docTabs.length === tabsBefore + 1 && HB.getDoc().content.slides.length === recDoc.content.slides.length);
  u6.recDirty = String(document.getElementById('dirty-state').textContent.indexOf('未保存') >= 0);
  u6.recHash = String(document.querySelectorAll('#toast-stack .toast-item').length > 0);
  u6.recBannerGone = String(document.querySelectorAll('#banner-stack [data-banner-id="recover-draft"]').length === 0);

  var entryDiscard = { doc_id: 'rc-2', title: '丢弃测试', path: '', updated_at: '2026-12-18T10:05:00+08:00', size: 99 };
  window.__recoverList = [entryDiscard];
  await HB.checkRecoverDrafts();
  await sleep(20);
  window.__recoverCalls = [];
  await HB.discardDraft(entryDiscard);
  await sleep(40);
  u6.recDiscard = String((window.__recoverCalls || []).some(function (c) { return c.cmd === 'recover_discard' && c.args.docId === 'rc-2'; }) && document.querySelectorAll('#banner-stack [data-banner-id="recover-draft"]').length === 0);
  window.__recoverList = [];

  // 15) 保存成功：Toast「已保存」+ 清除草稿快照（recover_discard）
  window.__recoverCalls = [];
  var savedOk = await HB.saveDocTo('D:/tmp/u6-save.hb', '保存成功');
  await sleep(40);
  u6.saveOk = String(savedOk === true);
  u6.saveToast = String(Array.prototype.some.call(document.querySelectorAll('#toast-stack .toast-item'), function (n) { return (n.textContent || '').indexOf('已保存') >= 0; }));
  u6.saveDiscard = String((window.__recoverCalls || []).some(function (c) { return c.cmd === 'recover_discard' && c.args.docId === 'rc-1'; }));

  // 16) 自绘标题栏开关：成功切类 + 显示窗口控制（最小化/最大化/关闭）；失败回退并提示
  window.__winCalls = [];
  window.__titlebarFail = false;
  var chkT = document.getElementById('chk-custom-titlebar');
  chkT.checked = true; chkT.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  u6.tbOn = String(document.documentElement.classList.contains('custom-titlebar') && !document.getElementById('win-controls').hidden && chkT.checked);
  u6.tbInvoke = String((window.__winCalls || []).some(function (c) { return c.cmd === 'set_custom_titlebar' && c.args.enabled === true; }));
  ['btn-win-min', 'btn-win-max', 'btn-win-close'].forEach(function (id) { document.getElementById(id).click(); });
  await sleep(40);
  u6.tbWinCalls = ['win_minimize', 'win_toggle_maximize', 'win_close'].filter(function (cmd) {
    return (window.__winCalls || []).some(function (c) { return c.cmd === cmd; });
  }).join(',');
  await waitFor(function () { return (window.__appState || {}).customTitlebar === true; }, 3000);
  u6.tbSaved = String((window.__appState || {}).customTitlebar === true);
  window.__titlebarFail = true;
  chkT.checked = true; chkT.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  u6.tbFail = String(!document.documentElement.classList.contains('custom-titlebar') && chkT.checked === false && document.getElementById('win-controls').hidden === true && document.querySelectorAll('#toast-stack .toast-item.fail').length > 0);
  window.__titlebarFail = false;

  // 17) 大文档（>40 页）缩略图虚拟滚动：上下占位 + 仅视口切片；跳页后活动缩略图自动滚入
  var vdoc = HB.getDoc();
  var vbase = vdoc.content.slides[0];
  var vneed = Math.max(0, 46 - vdoc.content.slides.length);
  for (var vi = 0; vi < vneed; vi++) {
    var vs = JSON.parse(JSON.stringify(vbase));
    vs.id = 'vs' + vi;
    vs.blocks.forEach(function (b, bi) { b.id = 'vb' + vi + '_' + bi; });
    vdoc.content.slides.push(vs);
  }
  HB.canvas.setDocument(vdoc, true);
  HB.canvas.goto(0);
  await sleep(90);
  var vlist = document.getElementById('slide-list');
  u6.virtual = vlist.querySelectorAll('.slide-spacer').length + '/' + vlist.querySelectorAll('.slide-item').length + '/' + vdoc.content.slides.length;
  HB.canvas.goto(vdoc.content.slides.length - 1);
  await sleep(120);
  var vAct = vlist.querySelector('.slide-item.active');
  u6.virtualTail = vlist.querySelectorAll('.slide-item').length + '/' + (vAct ? vAct.dataset.idx : 'none');

  // ================= U7：文献 / 引用 / 导入 =================
  var u7 = {};
  var u7ConfirmResult = true;
  window.__confirmMsgs = [];
  window.confirm = function (m) { window.__confirmMsgs.push(String(m)); return u7ConfirmResult; };
  var u7Now = '2026-12-19T09:00:00+00:00';
  function u7Block(bid, type, rect, content) {
    return { id: bid, type: type, layer: 'layout', rect: rect, content: content };
  }
  window.__docOpenDoc = {
    manifest: { format: 'hb', format_version: 1, doc_id: 'u7-doc-0001', title: '文献导入测试', canvas: 'slide-16x9',
      cache_format: 'json', created_at: u7Now, updated_at: u7Now, app_version: '0.0.4' },
    content: { slides: [
      { id: 's1', name: '引用测试', notes: '', blocks: [
        u7Block('t1', 'text', { x: 0.06, y: 0.08, w: 0.88, h: 0.14 },
          { text: 'KRAS G12C 研究进展[@smith2020kras; @chen2021adc] 与联合方案[@lee2022trial, p. 12]，另有缺失[@ghost2024]。', style: 'h1' }),
        u7Block('t2', 'text', { x: 0.06, y: 0.26, w: 0.88, h: 0.1 }, { text: '普通正文未引用。', style: 'body' }),
        u7Block('rf1', 'refs', { x: 0.06, y: 0.42, w: 0.88, h: 0.34 }, { title: '参考文献' })
      ] },
      { id: 's2', name: '第二页', notes: '', blocks: [
        u7Block('t3', 'text', { x: 0.06, y: 0.08, w: 0.88, h: 0.2 },
          { text: '二次引用 [@smith2020kras] 与新增 [@wang2023book]。', style: 'body' })
      ] }
    ] },
    annotations: { rules: [] }, sources: { sources: [] },
    layout: { theme: 'brief-blue', font: { family: 'system-ui', h1: 48, body: 24 }, grid: { cols: 12, gap: 0.02 },
      colors: { primary: '#1F5FBF', text: '#1F2328' }, header: { text: '', show_page: false }, footer: { text: '' } },
    extras: {}
  };
  await HB.openDocAt('D:/tmp/u7-refs.hb');
  await sleep(160);
  u7.opened = String(!!HB.getDoc() && HB.getDoc().manifest.doc_id === 'u7-doc-0001');

  // 1) 空库：Alt+5 打开文献窗格 → 空态；正文 [@key] 原样显示、无上标；refs 块无条目
  keyMod('5', { altKey: true });
  await sleep(60);
  var u7Pane = document.querySelector('.task-pane[data-pane="refs"]');
  var u7Empty = document.getElementById('refs-empty');
  u7.paneRefs = String(!!u7Pane && u7Pane.classList.contains('active'));
  u7.empty = String(!!u7Empty && !u7Empty.hidden && !!document.getElementById('btn-refs-select')
    && document.getElementById('refs-count').textContent.indexOf('0 条') >= 0
    && document.getElementById('btn-refs-sync').disabled === true);
  var u7Stage = HB.canvas.stage;
  var u7SlideA = u7Stage.querySelector('.hb-slide');
  var u7TextInner0 = u7SlideA.querySelector('.hb-block-text .hb-text-inner');
  u7.rawEmpty = String(!!u7TextInner0 && u7TextInner0.textContent.indexOf('[@smith2020kras; @chen2021adc]') >= 0
    && u7SlideA.querySelectorAll('sup.hb-cite').length === 0
    && u7Stage.querySelectorAll('.hb-block-refs.hb-refs-auto').length === 0
    && u7Stage.querySelectorAll('.hb-block-refs .hb-ref-line').length === 0);

  // 2) 选择 Zotero / BBT 导出的 CSL JSON → 写入 references + 标脏 + 能力标记
  var u7Items = [
    { id: 'smith2020kras', 'citation-key': 'smith2020kras', type: 'article-journal',
      title: 'KRAS G12C inhibition in non-small cell lung cancer',
      author: [{ family: 'Smith', given: 'John' }], issued: { 'date-parts': [[2020, 5]] },
      'container-title': 'Journal of Thoracic Oncology', volume: '15', issue: '5', page: '712-724',
      DOI: '10.1016/j.jtho.2020.01.001' },
    { id: 'chen2021adc', type: 'article-journal', title: 'Antibody-drug conjugates in solid tumors',
      author: [{ family: 'Chen', given: 'Li' }, { family: 'Wang', given: 'Fang' }, { family: 'Zhao', given: 'Yan' }, { family: 'Sun', given: 'Wei' }],
      issued: { 'date-parts': [[2021, 3]] }, 'container-title': 'Cancer Cell', volume: '39', issue: '2', page: '88-102' },
    { id: 'lee2022trial', type: 'paper-conference', title: 'Phase I trial of combined inhibition',
      author: [{ family: 'Lee', given: 'Min' }], issued: { 'date-parts': [[2022]] },
      'container-title': 'Proceedings of AACR 2022', publisher: 'AACR', 'publisher-place': 'Philadelphia', page: '101-103' },
    { id: 'wang2023book', type: 'book', title: 'Clinical Oncology Handbook',
      author: [{ family: 'Wang', given: 'Hui' }], issued: { 'date-parts': [[2023]] },
      publisher: 'People Medical Publishing', 'publisher-place': 'Beijing' },
    { id: 'roe2021review', type: 'article-journal', title: 'Uncited review of targeted therapy',
      author: [{ family: 'Roe', given: 'Ann' }], issued: { 'date-parts': [[2021]] }, 'container-title': 'Nature Reviews' }
  ];
  window.__refsText = JSON.stringify(u7Items);
  window.__refsMtime = 1700000000000;
  window.__dialogOpen = 'D:/Zotero/bbt/refs.json';
  document.getElementById('btn-refs-select').click();
  await sleep(180);
  window.__dialogOpen = undefined;
  var u7DocRefs = HB.getDoc().references || {};
  u7.syncOk = String((u7DocRefs.items || []).length === 5 && u7DocRefs.schema === 'huoban-refs-1'
    && u7DocRefs.style === 'gb-t-7714-2015-numeric'
    && !!u7DocRefs.source && u7DocRefs.source.kind === 'zotero-bbt-json'
    && u7DocRefs.source.path === 'D:/Zotero/bbt/refs.json' && u7DocRefs.source.mtime_ms === 1700000000000
    && (HB.getDoc().manifest.capabilities || []).indexOf('refs-zotero') >= 0
    && document.getElementById('refs-count').textContent.indexOf('5 条') >= 0
    && document.getElementById('refs-source').textContent.indexOf('refs.json') >= 0
    && document.getElementById('dirty-state').textContent.indexOf('未保存') >= 0);
  u7.syncToast = String(Array.prototype.some.call(document.querySelectorAll('#toast-stack .toast-item'), function (n) {
    return (n.textContent || '').indexOf('已同步 5 条文献') >= 0 && (n.textContent || '').indexOf('refs.json') >= 0;
  }));

  // 3) 正文引用编译：上标 [1,2] / [3, p. 12]、缺失红色 [?ghost2024]；模型保留原文 [@key]
  u7SlideA = u7Stage.querySelector('.hb-slide');
  u7.sups = Array.prototype.map.call(u7SlideA.querySelectorAll('.hb-block-text sup.hb-cite'), function (n) { return n.textContent; }).join('|');
  var u7MissEl = u7SlideA.querySelector('.hb-block-text .hb-cite-missing');
  u7.missingText = u7MissEl ? u7MissEl.textContent : '';
  var u7RawModel = HB.getDoc().content.slides[0].blocks[0].content.text;
  u7.rawKept = String(u7RawModel.indexOf('[@smith2020kras; @chen2021adc]') >= 0
    && u7RawModel.indexOf('[@lee2022trial, p. 12]') >= 0
    && (u7SlideA.querySelector('.hb-block-text .hb-text-inner').getAttribute('data-raw') || '').indexOf('[@ghost2024]') >= 0);

  // 4) refs 块自动模式：按编号列出全文被引条目（1..4），只读；GB/T 7714 类型标识
  var u7RefsEl = u7SlideA.querySelector('.hb-block-refs');
  var u7RefLines = Array.prototype.map.call(u7RefsEl.querySelectorAll('.hb-ref-line'), function (n) { return n.textContent; });
  var u7RefsInner = u7RefsEl.querySelector('.hb-refs-inner');
  u7.autoRefs = String(u7RefLines.length + '|' + u7RefsEl.classList.contains('hb-refs-auto') + '|' + (u7RefsInner.getAttribute('data-readonly') === '1'));
  u7.refJ = String(!!u7RefLines[0] && u7RefLines[0].indexOf('SMITH J.') === 0 && u7RefLines[0].indexOf('KRAS G12C') >= 0
    && u7RefLines[0].indexOf('[J]') >= 0 && u7RefLines[0].indexOf('2020') >= 0 && u7RefLines[0].indexOf('712-724') >= 0
    && !!u7RefLines[1] && u7RefLines[1].indexOf('CHEN L, WANG F, ZHAO Y, 等.') === 0 && u7RefLines[1].indexOf('Cancer Cell') >= 0);
  u7.refC = String(!!u7RefLines[2] && u7RefLines[2].indexOf('LEE M.') === 0 && u7RefLines[2].indexOf('[C]//') >= 0
    && u7RefLines[2].indexOf('Proceedings of AACR 2022') >= 0);
  u7.refM = String(!!u7RefLines[3] && u7RefLines[3].indexOf('WANG H.') === 0 && u7RefLines[3].indexOf('[M]') >= 0
    && u7RefLines[3].indexOf('Clinical Oncology Handbook') >= 0 && u7RefLines[3].indexOf('Beijing') >= 0);
  var u7AutoBefore = JSON.stringify(HB.getDoc().content.slides[0].blocks[2].content);
  u7RefsInner.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await sleep(50);
  u7.autoReadonly = String(!u7RefsInner.isContentEditable
    && JSON.stringify(HB.getDoc().content.slides[0].blocks[2].content) === u7AutoBefore);

  // 5) 窗格列表：被引次数 / 类型徽标 / 搜索 / 缺失引用定位
  var u7SmithEl = document.querySelector('.refs-item[data-ref-key="smith2020kras"]');
  var u7RoeEl = document.querySelector('.refs-item[data-ref-key="roe2021review"]');
  var u7SmithCited = u7SmithEl ? u7SmithEl.querySelector('.refs-cited') : null;
  var u7RoeCited = u7RoeEl ? u7RoeEl.querySelector('.refs-cited') : null;
  u7.listCount = String(document.querySelectorAll('#refs-list .refs-item').length);
  u7.listCited = String((u7SmithCited ? u7SmithCited.textContent : '') + '/' + (u7SmithCited && u7SmithCited.classList.contains('on') ? 'on' : 'off') + '|'
    + (u7RoeCited ? u7RoeCited.textContent : '') + '/' + (u7RoeCited && u7RoeCited.classList.contains('on') ? 'on' : 'off'));
  u7.listBadges = ['smith2020kras', 'lee2022trial', 'wang2023book'].map(function (k) {
    var el = document.querySelector('.refs-item[data-ref-key="' + k + '"] .refs-badge');
    return el ? el.textContent : '?';
  }).join(',');
  var u7SmithYear = u7SmithEl ? u7SmithEl.querySelector('.refs-year').textContent : '';
  u7.listYear = String(u7SmithYear.indexOf('SMITH') >= 0 && u7SmithYear.indexOf('2020') >= 0);
  var u7SearchEl = document.getElementById('refs-search');
  u7SearchEl.value = 'Handbook';
  u7SearchEl.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(40);
  var u7SearchN = document.querySelectorAll('#refs-list .refs-item').length;
  u7SearchEl.value = '';
  u7SearchEl.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(40);
  u7.search = String(u7SearchN + '|' + document.querySelectorAll('#refs-list .refs-item').length);

  var u7MissBtns = document.querySelectorAll('#refs-missing-list .refs-missing-item');
  var u7MissBtn = u7MissBtns[0];
  u7.missingList = String(u7MissBtns.length === 1 && !document.getElementById('refs-missing-wrap').hidden
    && document.getElementById('refs-missing-title').textContent.indexOf('缺失引用（1）') >= 0
    && !!u7MissBtn && u7MissBtn.textContent.indexOf('[?ghost2024]') >= 0
    && u7MissBtn.textContent.indexOf('文本 t1') >= 0 && u7MissBtn.textContent.indexOf('第 1 页') >= 0);
  HB.canvas.goto(1);
  await sleep(70);
  u7MissBtn.click();
  await sleep(90);
  u7.missingLocate = String(HB.canvas.getPageIndex() === 0 && HB.editor.getSelectedId() === 't1'
    && document.getElementById('doc-status').textContent.indexOf('已定位缺失引用') >= 0);

  // 右键菜单：复制 [@key] / 复制格式化条目 / 查看字段 JSON（Esc 关闭）
  document.querySelector('.refs-item[data-ref-key="smith2020kras"] [data-ref-copy]').click();
  await sleep(30);
  u7.copyKey = String(window.__hbCopied === '[@smith2020kras]');
  window.__hbCopied = '';
  var u7Row = document.querySelector('.refs-item[data-ref-key="smith2020kras"]');
  u7Row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 320, clientY: 260 }));
  await sleep(40);
  var u7Menu = document.getElementById('refs-ctx-menu');
  u7.ctxOpen = String(!!u7Menu && !u7Menu.hidden && u7Menu.querySelectorAll('[data-rm-act]').length === 3);
  u7Menu.querySelector('[data-rm-act="copy-entry"]').click();
  await sleep(40);
  var u7CopiedEntry = String(window.__hbCopied || '');
  u7.copyEntry = String(u7CopiedEntry.indexOf('[1] ') === 0 && u7CopiedEntry.indexOf('KRAS G12C') >= 0
    && u7CopiedEntry.indexOf('Journal of Thoracic Oncology') >= 0 && u7Menu.hidden === true);
  u7Row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 320, clientY: 260 }));
  await sleep(30);
  u7Menu.querySelector('[data-rm-act="view-json"]').click();
  await sleep(40);
  var u7JsonDlg = document.getElementById('refs-json-dialog');
  var u7JsonShown = !u7JsonDlg.hidden && document.getElementById('refs-json-body').textContent.indexOf('"citation-key": "smith2020kras"') >= 0;
  key('Escape');
  await sleep(60);
  u7.jsonDlg = String(u7JsonShown && u7JsonDlg.hidden === true);

  // 6) 插入引用：选中文本块 t2 → 点「插入」追加 [@roe...]；渲染出 [5]；无文本块焦点时复制标记
  HB.editor.selectBlock('t2');
  await sleep(60);
  document.querySelector('.refs-item[data-ref-key="roe2021review"] [data-ref-insert]').click();
  await sleep(90);
  var u7T2 = HB.getDoc().content.slides[0].blocks[1];
  var u7TextBlocks = u7Stage.querySelectorAll('.hb-block-text');
  var u7SupT2 = u7TextBlocks[1] ? Array.prototype.map.call(u7TextBlocks[1].querySelectorAll('sup.hb-cite'), function (n) { return n.textContent; }).join('|') : '';
  u7.insert = String(u7T2.content.text === '普通正文未引用。 [@roe2021review]' && u7SupT2 === '[4]'
    && document.getElementById('dirty-state').textContent.indexOf('未保存') >= 0);
  HB.canvas.goto(1);
  await sleep(70);
  window.__hbCopied = '';
  var u7NoIns = HB.insertCitation('chen2021adc');
  await sleep(40);
  u7.insertNoBlock = String(u7NoIns === false && window.__hbCopied === '[@chen2021adc]'
    && HB.getDoc().content.slides[1].blocks[0].content.text.indexOf('chen2021adc') < 0);
  HB.canvas.goto(0);
  await sleep(70);

  // 7) 就地编辑：进入编辑显示原始 [@key]；提交后模型仍为原文、显示重新编译
  var u7T1Inner = u7Stage.querySelector('.hb-slide .hb-block-text .hb-text-inner');
  u7T1Inner.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await sleep(60);
  var u7EditRawText = u7T1Inner.textContent;
  u7.editRaw = String(u7T1Inner.isContentEditable && u7EditRawText.indexOf('[@smith2020kras; @chen2021adc]') >= 0
    && u7EditRawText.indexOf('[1,2]') < 0);
  u7T1Inner.textContent = u7EditRawText + ' 补充说明';
  u7T1Inner.blur();
  if (u7T1Inner.isContentEditable) u7T1Inner.dispatchEvent(new FocusEvent('blur'));
  await sleep(90);
  var u7T1After = HB.getDoc().content.slides[0].blocks[0];
  var u7SupAfter = Array.prototype.map.call(u7Stage.querySelector('.hb-slide .hb-block-text').querySelectorAll('sup.hb-cite'), function (n) { return n.textContent; }).join('|');
  u7.editCommit = String(u7T1After.content.text.indexOf('[@lee2022trial, p. 12]') >= 0
    && u7T1After.content.text.indexOf('补充说明') >= 0 && u7T1After.content.text.indexOf('[1,2]') < 0
    && u7SupAfter === '[1,2]|[3, p. 12]' && u7T1After.content.text.indexOf('[@ghost2024]') >= 0);

  // 8) 保存落盘：references 进入文档对象；正文保留 [@key] 原文
  await HB.saveDocTo('D:/tmp/u7-refs.hb', '保存文献');
  await sleep(90);
  var u7Saved = window.__savedDoc || {};
  var u7SavedRefs = u7Saved.references || {};
  u7.saved = String((u7SavedRefs.items || []).length === 5 && u7SavedRefs.schema === 'huoban-refs-1'
    && !!u7SavedRefs.source && u7SavedRefs.source.kind === 'zotero-bbt-json'
    && (u7Saved.manifest.capabilities || []).indexOf('refs-zotero') >= 0
    && u7Saved.content.slides[0].blocks[0].content.text.indexOf('[@smith2020kras; @chen2021adc]') >= 0
    && u7Saved.content.slides[0].blocks[2].content.title === '参考文献');
  document.getElementById('export-path').value = 'D:/tmp/u7-export.pptx';

  // 9) 导出 PPTX 模型：引用写为上标 run（baseline=30000）、缺失红、refs 块按编号输出
  window.__exportArgs = null;
  document.getElementById('btn-export-pptx').click();
  await waitFor(function () { return !!window.__exportArgs; }, 8000);
  await sleep(120);
  var u7Pay = (window.__exportArgs || {}).payload || {};
  var u7Sl0 = (u7Pay.slides || [])[0] || { blocks: [] };
  var u7PptxSup = [], u7PptxMissing = [], u7PptxRefsText = [];
  (u7Sl0.blocks || []).forEach(function (bl) {
    if (bl.kind !== 'text') return;
    (bl.paragraphs || []).forEach(function (p) {
      (p.runs || []).forEach(function (ru) {
        if (ru.baseline === '30000') u7PptxSup.push(ru.text);
        if (ru.text === '[?ghost2024]') u7PptxMissing.push(ru.color || '');
        if (ru.text && ru.text.indexOf('[') === 0 && ru.text.indexOf('] ') > 0) u7PptxRefsText.push(ru.text);
      });
    });
  });
  u7.pptx = String(u7PptxSup.slice(0, 2).join('|') === '[1,2]|[3, p. 12]' && u7PptxSup.indexOf('[4]') >= 0
    && u7PptxMissing.length === 1 && u7PptxMissing[0] === 'CF222E'
    && u7PptxRefsText.some(function (t) { return t.indexOf('[5] ') === 0 && t.indexOf('Clinical Oncology Handbook') >= 0; })
    && u7PptxRefsText.some(function (t) { return t.indexOf('[4] ') === 0 && t.indexOf('ROE A.') === 0; }) === false
    && u7PptxRefsText.some(function (t) { return t.indexOf('[4] ') === 0 && t.indexOf('Uncited review') >= 0; })
    && u7Sl0.blocks.some(function (bl) { return bl.kind === 'text' && (bl.paragraphs || []).length === 6; }));

  // 10) Zotero 本机 API（实验）：失败回退错误卡不覆盖旧库；成功合并
  window.__zoteroFail = '连接被拒绝（需 Zotero 7 允许本机 API）';
  document.getElementById('btn-refs-local').click();
  await sleep(180);
  var u7Err = document.getElementById('refs-error');
  var u7Fb = String(!!u7Err && !u7Err.hidden && u7Err.textContent.indexOf('无法从 Zotero 本机 API 读取（实验性）') >= 0
    && u7Err.textContent.indexOf('Better BibTeX') >= 0
    && (HB.getDoc().references.items || []).length === 5);
  window.__zoteroFail = undefined;
  window.__zoteroItems = [{ id: 'zot1', type: 'book', title: 'Zotero 本机条目',
    author: [{ family: 'Zot', given: 'A' }], issued: { 'date-parts': [[2024]] } }];
  document.getElementById('btn-refs-local').click();
  await sleep(220);
  var u7ZDocRefs = HB.getDoc().references || {};
  u7.zotero = String(u7Fb === 'true' && (u7ZDocRefs.items || []).length === 6
    && !!u7ZDocRefs.source && u7ZDocRefs.source.kind === 'zotero-local-api'
    && u7ZDocRefs.source.path === 'http://127.0.0.1:23119/api/users/0/items'
    && u7Err.hidden === true
    && document.getElementById('refs-count').textContent.indexOf('6 条') >= 0);

  // 11) 导入 PowerPoint：文件菜单 → 对话框 → mock 文档 + 报告 → 新标签 + 报告对话框
  function u7ImpDoc(kind) {
    var now = '2026-12-19T10:00:00+00:00';
    return {
      manifest: { format: 'hb', format_version: 1, doc_id: 'imp-' + kind + '-1', title: kind === 'pptx' ? 'demo-3pages' : 'plan',
        canvas: 'slide-16x9', cache_format: 'json', created_at: now, updated_at: now, app_version: '0.0.4', capabilities: ['import-' + kind] },
      content: { slides: [
        { id: 's1', name: '第 1 页', notes: '备注一', blocks: [
          u7Block('b1', 'text', { x: 0.1, y: 0.1, w: 0.8, h: 0.1 }, { text: kind === 'pptx' ? '导入标题' : '文档标题', style: 'h1' }),
          u7Block('b2', 'image', { x: 0.3, y: 0.3, w: 0.4, h: 0.3 }, { asset: 'assets/import_1.png', alt: '导入图片' })
        ] },
        { id: 's2', name: '第 2 页', notes: '', blocks: [
          u7Block('b3', 'table', { x: 0.1, y: 0.2, w: 0.8, h: 0.3 }, { mode: 'static', title: '',
            columns: [{ key: 'c0', title: '区域', type: 'text' }, { key: 'c1', title: '营收', type: 'number' }],
            rows: [{ c0: '华东', c1: '428' }], show_header: true })
        ] }
      ] },
      annotations: { rules: [] }, sources: { sources: [] },
      layout: { theme: { id: 'brief-blue', palette: { primary: '#2563EB' } } },
      extras: { 'assets/import_1.png': [137, 80, 78, 71, 13, 10, 26, 10] }
    };
  }
  window.__importReport = { ok: true, file: 'demo-3pages.pptx', kind: 'pptx', pages: 2,
    counts: { text: 3, image: 1, table: 1, notes: 1 },
    degraded: [{ type: '形状', count: 2, reason: '自选形状/线条/箭头未导入' }],
    warnings: ['原页面比例约 4:3，非 16:9；已等比缩放并居中留白'], truncated: false };
  window.__importDoc = u7ImpDoc('pptx');
  var u7Tabs0 = HB.docTabs.length;
  window.__importCalls = [];
  window.__dialogOpen = 'D:/imports/demo-3pages.pptx';
  document.getElementById('btn-import-pptx').click();
  await waitFor(function () { return !document.getElementById('import-report-dialog').hidden; }, 4000);
  await sleep(140);
  window.__dialogOpen = undefined;
  var u7Rep = document.getElementById('import-report-dialog');
  var u7Chips = document.getElementById('import-report-counts').textContent;
  var u7Degr = document.getElementById('import-report-degraded').textContent;
  var u7ImpArgs = (window.__importCalls || [])[(window.__importCalls || []).length - 1] || {};
  var u7NewDoc = HB.getDoc();
  u7.impPptx = String(u7ImpArgs.path === 'D:/imports/demo-3pages.pptx' && u7ImpArgs.kind === 'pptx'
    && HB.docTabs.length === u7Tabs0 + 1 && !u7Rep.hidden
    && document.getElementById('import-report-summary').textContent.indexOf('共 2 页') >= 0
    && document.getElementById('import-report-summary').textContent.indexOf('PowerPoint') >= 0
    && u7Chips.indexOf('页 2') >= 0 && u7Chips.indexOf('文本块 3') >= 0 && u7Chips.indexOf('图片 1') >= 0
    && u7Chips.indexOf('表格 1') >= 0 && u7Chips.indexOf('备注 1') >= 0
    && u7Degr.indexOf('形状 × 2：自选形状/线条/箭头未导入') >= 0 && u7Degr.indexOf('16:9') >= 0
    && u7NewDoc.manifest.title === 'demo-3pages' && u7NewDoc.content.slides.length === 2
    && u7NewDoc.content.slides[1].blocks[0].type === 'table' && u7NewDoc.content.slides[1].blocks[0].content.mode === 'static'
    && u7Stage.querySelectorAll('.hb-block-image img').length === 1
    && String(u7Stage.querySelector('.hb-block-image img').src).indexOf('data:image/png') === 0
    && document.getElementById('dirty-state').textContent.indexOf('未保存') >= 0);
  document.getElementById('btn-import-open').click();
  await sleep(50);
  u7.impOpen = String(u7Rep.hidden === true && HB.docTabs.length === u7Tabs0 + 1
    && HB.getDoc().manifest.doc_id === 'imp-pptx-1');

  // 12) 导入 Word：先取消确认（不调后端），再确认 → 报告 → 丢弃标签
  window.__importCalls = [];
  window.__dialogOpen = 'D:/imports/plan.docx';
  u7ConfirmResult = false;
  window.__confirmMsgs = [];
  await HB.onImportKind('docx');
  await sleep(70);
  window.__dialogOpen = undefined;
  u7.impCancel = String((window.__importCalls || []).length === 0
    && window.__confirmMsgs.length === 1 && window.__confirmMsgs[0].indexOf('内容流重排') >= 0
    && document.getElementById('doc-status').textContent.indexOf('已取消导入') >= 0
    && document.getElementById('import-report-dialog').hidden === true);
  window.__importReport = { ok: true, file: 'plan.docx', kind: 'docx', pages: 2,
    counts: { text: 3, image: 1, table: 1, notes: 0 },
    degraded: [{ type: '批注', count: 1, reason: '批注未导入（仅保留正文）' }],
    warnings: ['Word 文档按内容流重排为 16:9 幻灯片，不保留原版面（分栏、浮动与字体样式已忽略）'], truncated: false };
  window.__importDoc = u7ImpDoc('docx');
  u7ConfirmResult = true;
  window.__confirmMsgs = [];
  window.__dialogOpen = 'D:/imports/plan.docx';
  await HB.onImportKind('docx');
  await sleep(180);
  window.__dialogOpen = undefined;
  var u7ChipsDoc = document.getElementById('import-report-counts').textContent;
  u7.impDocx = String((window.__importCalls || []).length === 1 && window.__importCalls[0].kind === 'docx'
    && window.__confirmMsgs.length === 1 && window.__confirmMsgs[0].indexOf('内容流重排') >= 0
    && !document.getElementById('import-report-dialog').hidden
    && document.getElementById('import-report-summary').textContent.indexOf('Word（.docx）') >= 0
    && u7ChipsDoc.indexOf('页 2') >= 0 && u7ChipsDoc.indexOf('备注') < 0
    && HB.docTabs.length === u7Tabs0 + 2 && HB.getDoc().manifest.title === 'plan'
    && document.getElementById('import-report-degraded').textContent.indexOf('批注 × 1') >= 0);
  document.getElementById('btn-import-discard').click();
  await sleep(90);
  u7.impDiscard = String(document.getElementById('import-report-dialog').hidden === true
    && HB.docTabs.length === u7Tabs0 + 1 && HB.getDoc().manifest.doc_id === 'imp-pptx-1'
    && Array.prototype.some.call(document.querySelectorAll('#toast-stack .toast-item'), function (n) {
      return (n.textContent || '').indexOf('已丢弃导入的文档') >= 0;
    }));

  // 13) 导入失败：Toast/状态提示，不新建标签、不弹报告
  window.__importCalls = [];
  window.__importFail = '文件超过 50 MB 上限，无法导入';
  window.__dialogOpen = 'D:/imports/big.pptx';
  document.getElementById('btn-import-pptx').click();
  await sleep(200);
  window.__dialogOpen = undefined;
  u7.impFail = String((window.__importCalls || []).length === 1
    && HB.docTabs.length === u7Tabs0 + 1
    && document.getElementById('import-report-dialog').hidden === true
    && document.getElementById('doc-status').textContent.indexOf('导入失败') >= 0
    && Array.prototype.some.call(document.querySelectorAll('#toast-stack .toast-item.fail'), function (n) {
      return (n.textContent || '').indexOf('导入失败：文件超过 50 MB 上限') >= 0;
    }));
  window.__importFail = undefined;

  // 14) 欢迎页「导入文档…」按后缀分派；Esc 关闭报告对话框；关闭标签复原
  window.__importCalls = [];
  window.__confirmMsgs = [];
  window.__importDoc = u7ImpDoc('docx');
  window.__importReport = { ok: true, file: 'welcome.docx', kind: 'docx', pages: 1,
    counts: { text: 1, image: 0, table: 0, notes: 0 }, degraded: [], warnings: [], truncated: false };
  window.__dialogOpen = 'D:/imports/welcome.docx';
  await HB.onWelcomeImport();
  await sleep(180);
  window.__dialogOpen = undefined;
  var u7Wel = String((window.__importCalls || []).length === 1 && window.__importCalls[0].kind === 'docx'
    && !document.getElementById('import-report-dialog').hidden
    && document.getElementById('import-report-degraded').textContent.indexOf('无降级项') >= 0);
  key('Escape');
  await sleep(60);
  var u7Esc = String(document.getElementById('import-report-dialog').hidden === true && HB.docTabs.length === u7Tabs0 + 2);
  HB.closeTab(HB.getActiveTabId(), true);
  await sleep(70);
  u7.welcomeDocx = String(u7Wel === 'true' && u7Esc === 'true' && HB.docTabs.length === u7Tabs0 + 1);



  // ================= V5 P0：W1 母版版式 / W2 形状组合 / W3 行内富文本 =================
  var p0 = {};
  function p0Block(bid, type, rect, content, extra) {
    return Object.assign({ id: bid, type: type, layer: 'layout', rect: rect, content: content }, extra || {});
  }
  var p0Now = '2026-12-19T10:00:00+00:00';
  window.__docOpenDoc = {
    manifest: { format: 'hb', format_version: 1, doc_id: 'p0-doc-0001', title: 'P0 测试', canvas: 'slide-16x9',
      cache_format: 'json', created_at: p0Now, updated_at: p0Now, app_version: '0.0.4',
      page_size: { id: 'slide-16x9', width_px: 1920, height_px: 1080 } },
    content: { slides: [
      { id: 's1', name: 'P0', notes: '', layout_id: 'layout-content', blocks: [
        p0Block('t1', 'text', { x: 0.06, y: 0.08, w: 0.88, h: 0.14 },
          { text: '重点结论', style: 'h1', runs: [{ t: '重点', m: { b: true } }, { t: '结论' }] },
          { placeholder: 'ph-title', rotate: 30, opacity: 0.8 }),
        p0Block('sh1', 'shape', { x: 0.3, y: 0.35, w: 0.4, h: 0.25 },
          { shape: 'roundRect', fill: '#B4372A', stroke: { color: '#FFFFFF', width: 2 }, text: { text: '形状文字' } }),
        p0Block('g1', 'group', { x: 0.1, y: 0.5, w: 0.8, h: 0.3 }, { children: [
          p0Block('gc1', 'text', { x: 0.12, y: 0.52, w: 0.3, h: 0.1 }, { text: '组内文字', style: 'body' }),
          p0Block('gc2', 'shape', { x: 0.5, y: 0.55, w: 0.3, h: 0.2 }, { shape: 'ellipse', fill: '#2F5DA8' })
        ] }),
        p0Block('img1', 'image', { x: 0.6, y: 0.1, w: 0.3, h: 0.2 },
          { asset: 'assets/chart1.svg', alt: '图表', crop: { l: 0.1, t: 0, r: 0, b: 0 } }),
        p0Block('t2', 'text', { x: 0.08, y: 0.24, w: 0.84, h: 0.6 }, { text: '正文占位', style: 'body' }, { placeholder: 'ph-body' })
      ] },
      { id: 's2', name: '空白页', notes: '', layout_id: 'layout-blank', blocks: [] }
    ] },
    annotations: { rules: [] }, sources: { sources: [] },
    layout: { theme: 'paper-ink', font: { family: 'system-ui', h1: 48, body: 24 }, grid: { cols: 12, gap: 0.02 },
      colors: { primary: '#B4372A', text: '#1F2328' }, header: { text: '', show_page: false }, footer: { text: '' } },
    layouts: {
      schema: 1,
      masters: [{ id: 'master-default', name: '默认母版', background: '#FFFFFF', placeholders: [
        { id: 'ph-title', type: 'title', label: '标题', style: 'h1', rect: { x: 0.1, y: 0.07, w: 0.88, h: 0.16 } },
        { id: 'ph-body', type: 'body', label: '正文', style: 'body', rect: { x: 0.08, y: 0.24, w: 0.84, h: 0.62 } },
        { id: 'ph-image', type: 'picture', label: '图片', style: 'body', rect: { x: 0.46, y: 0.18, w: 0.48, h: 0.64 } }
      ] }],
      layouts: [
        { id: 'layout-content', name: '标题和内容', master_id: 'master-default', placeholders: ['ph-title', 'ph-body'] },
        { id: 'layout-image', name: '图文', master_id: 'master-default', placeholders: ['ph-title', 'ph-body', 'ph-image'] },
        { id: 'layout-two-col', name: '两栏', master_id: 'master-default', placeholders: ['ph-title', 'ph-left', 'ph-right'] },
        { id: 'layout-blank', name: '空白', master_id: 'master-default', placeholders: [] }
      ]
    },
    extras: { 'assets/chart1.svg': Array.from(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900"><rect width="1600" height="900" fill="white"/></svg>')) }
  };
  await HB.openDocAt('D:/tmp/p0.hb');
  await sleep(180);
  var p0Stage = HB.canvas.stage;
  var p0S1 = HB.getDoc().content.slides[0];
  p0.opened = String(HB.getDoc().manifest.doc_id === 'p0-doc-0001'
    && HB.getDoc().manifest.page_size.width_px === 1920 && (HB.getDoc().layouts.masters || []).length === 1);
  var p0Eff = HB.layouts.effectiveBlock(p0S1.blocks[0]);
  p0.inherit = String(Math.abs(p0Eff.rect.x - 0.1) < 1e-9 && Math.abs(p0S1.blocks[0].rect.x - 0.06) < 1e-9
    && p0Eff.content.style === 'h1');

  // W3：runs 渲染 → 选区格式 → 提交后 text 镜像与标记一致
  var p0Text = p0Stage.querySelector('.hb-block-text .hb-text-inner');
  var p0Marked = p0Text && p0Text.querySelector('.hb-run[data-run-m]');
  p0.runsDom = String(p0Text && p0Text.querySelectorAll('.hb-run[data-run-m]').length === 1
    && p0Text.textContent === '重点结论' && !!p0Marked
    && JSON.parse(p0Marked.dataset.runM).b === true);
  HB.editor.startEditing('t1');
  await sleep(50);
  var p0Sel = window.getSelection && window.getSelection();
  if (p0Sel && p0Text) {
    var p0Range = document.createRange();
    p0Range.selectNodeContents(p0Text);
    p0Sel.removeAllRanges(); p0Sel.addRange(p0Range);
  }
  p0.inline = String(HB.editor.applyInlineMark({ i: true }));
  p0Text.dispatchEvent(new Event('blur', { bubbles: true }));
  await sleep(80);
  var p0Runs = HB.getDoc().content.slides[0].blocks[0].content.runs;
  p0.runSaved = String(Array.isArray(p0Runs) && p0Runs.length === 2 && p0Runs[0].m.b === true
    && p0Runs[0].m.i === true && HB.getDoc().content.slides[0].blocks[0].content.text === '重点结论');

  // W1：换版式 → 空占位提示；母版占位符改动 → 所有页继承
  p0.change = String(HB.layouts.changeLayout('layout-image')
    && HB.getDoc().content.slides[0].layout_id === 'layout-image'
    && p0Stage.querySelectorAll('.hb-ph-hint[data-ph-id="ph-image"]').length === 1);
  p0.masterEnter = String(HB.layouts.enterMasterView() && !document.getElementById('master-bar').hidden
    && p0Stage.querySelectorAll('.master-ph').length === 3);
  document.getElementById('master-ph-select').value = 'ph-title';
  document.getElementById('master-ph-select').dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('master-ph-x').value = '20';
  document.getElementById('master-ph-x').dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  p0.masterEdit = String(Math.abs(HB.getDoc().layouts.masters[0].placeholders[0].rect.x - 0.2) < 1e-9
    && Math.abs(HB.layouts.effectiveBlock(HB.getDoc().content.slides[0].blocks[0]).rect.x - 0.2) < 1e-9);
  HB.layouts.exitMasterView();
  HB.layouts.changeLayout('layout-content');

  // W2：形状 / 组合 / 取消组合 / 旋转手柄 / 裁剪
  p0.shape = String(!!p0Stage.querySelector('.hb-block-shape[data-shape="roundRect"]')
    && p0Stage.querySelector('.hb-block-shape .hb-shape-text').textContent.indexOf('形状文字') >= 0
    && p0Stage.querySelectorAll('.hb-block-group .hb-group-child').length === 2);
  HB.editor.selectBlock('g1');
  p0.rotateHandle = String(!!p0Stage.querySelector('.hb-block-group.primary > .hb-rotate'));
  p0.ungroup = String(HB.ungroupSelected() && HB.getDoc().content.slides[0].blocks.filter(function (b) { return b.type === 'group'; }).length === 0);
  HB.editor.selectMany(['sh1', 't2']);
  p0.group = String(HB.groupSelected() && HB.getDoc().content.slides[0].blocks.filter(function (b) { return b.type === 'group'; }).length === 1
    && HB.getDoc().content.slides[0].blocks.filter(function (b) { return b.type === 'group'; })[0].content.children.length === 2);
  HB.toggleCrop('img1');
  await sleep(50);
  p0.cropMode = String(!!p0Stage.querySelector('.hb-crop-overlay') && HB.isCropping() === 'img1');
  document.getElementById('crop-l').value = '0.2';
  document.getElementById('crop-l').dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  p0.cropSaved = String(HB.getDoc().content.slides[0].blocks.find(function (b) { return b.id === 'img1'; }).content.crop.l === 0.2);
  HB.toggleCrop('img1');

  // 导出模型：形状 / 组合 / run 标记 / 裁剪 / 旋转
  var p0Model = await HB.buildPptxModel();
  var p0Blocks = p0Model.slides[0].blocks;
  var p0All = p0Blocks.slice();
  p0Blocks.forEach(function (b) { (b.children || []).forEach(function (c) { p0All.push(c); }); });
  p0.export = String(p0All.some(function (b) { return b.kind === 'shape' && b.shape === 'roundRect' && b.rotate === 0; })
    && p0Blocks.some(function (b) { return b.kind === 'group' && b.children.length === 2; })
    && p0Blocks.some(function (b) { return b.kind === 'image' && b.crop && b.crop.l === 0.2; })
    && p0Blocks.some(function (b) {
      return (b.paragraphs || []).some(function (p) {
        return (p.runs || []).some(function (r) { return r.italic === true && r.bold === true; });
      });
    }));
  HB.closeTab(HB.getActiveTabId(), true);
  await sleep(60);

  // 旧用例的当前文档快照（后续 W4–W7 块会切换标签，避免影响旧断言）
  var legacyChartBlock = document.querySelector('.hb-block-chart') ? 'yes' : 'no';
  var legacyChartImg = (function () {
    var im = document.querySelector('.hb-block-chart .hb-img');
    return im && im.src.indexOf('data:image/svg+xml') === 0 ? 'yes' : 'no';
  })();

  // ================= V5 W4：主题扩展 / 样式库 / 格式刷 / 查找替换 / 标尺参考线 / 隐藏块 =================
  var w4 = {};
  var w4Now = '2026-12-19T11:00:00+00:00';
  window.__docOpenDoc = {
    manifest: { format: 'hb', format_version: 1, doc_id: 'w4-doc-0001', title: 'W4 测试', canvas: 'slide-16x9',
      cache_format: 'json', created_at: w4Now, updated_at: w4Now, app_version: '0.0.4',
      page_size: { id: 'slide-16x9', width_px: 1920, height_px: 1080 } },
    content: { slides: [
      { id: 's1', name: '第一页', notes: '备注含关键词', layout_id: 'layout-blank', blocks: [
        p0Block('w1', 'text', { x: 0.08, y: 0.08, w: 0.84, h: 0.14 }, { text: '主题标题 关键词', style: 'h1' }),
        p0Block('w2', 'text', { x: 0.08, y: 0.28, w: 0.84, h: 0.2 }, { text: '正文 关键词 关键词', style: 'body' }),
        p0Block('w3', 'shape', { x: 0.1, y: 0.6, w: 0.3, h: 0.2 }, { shape: 'rect', fill: '#EEEEEE', text: { text: '底色' } })
      ] },
      { id: 's2', name: '第二页', notes: '', layout_id: 'layout-blank', blocks: [
        p0Block('w4', 'text', { x: 0.08, y: 0.1, w: 0.84, h: 0.2 }, { text: '第二页 关键词', style: 'body' })
      ] }
    ] },
    annotations: { rules: [] }, sources: { sources: [] }, extras: {},
    layout: { theme: 'paper-ink', grid: { cols: 12, gap: 0.02 },
      colors: { primary: '#B4372A', text: '#1F2328' }, header: { text: '', show_page: false }, footer: { text: '' } }
  };
  await HB.openDocAt('D:/tmp/w4.hb');
  await sleep(180);
  var w4Root = document.documentElement;
  function w4Block(id) {
    return HB.getDoc().content.slides.reduce(function (acc, sl) { return acc.concat(sl.blocks || []); }, [])
      .find(function (b) { return b.id === id; });
  }

  // 主题扩展：配色覆盖 / 中英分设字体 / 渐变背景 → 导出 → 恢复默认
  HB.theme.palette({ primary: '#123456' });
  var w4R1 = HB.theme.resolve();
  var w4Pal = String(w4R1.palette.primary === '#123456'
    && w4Root.style.getPropertyValue('--doc-primary').trim() === '#123456'
    && HB.getDoc().layout.theme.palette.primary === '#123456');
  HB.theme.fonts({ title: { zh: 'serif', en: 'sans' } });
  var w4R2 = HB.theme.resolve();
  var w4TitleVar = w4Root.style.getPropertyValue('--doc-title-font');
  var w4Fonts = String(w4R2.fonts.title.zh === 'serif' && w4R2.fonts.title.en === 'sans'
    && w4TitleVar.indexOf('Segoe UI') >= 0 && w4TitleVar.indexOf('Noto Serif SC') >= 0);
  HB.theme.background({ type: 'gradient', angle: 135, stops: ['#FFF4E8', '#F6C7A5'] });
  var w4BgVar = w4Root.style.getPropertyValue('--doc-bg').trim();
  var w4BgImg = w4Root.style.getPropertyValue('--doc-bg-image');
  var w4Bg = String(w4BgVar === '#FFF4E8' && w4BgImg.indexOf('linear-gradient') >= 0
    && HB.getDoc().layout.canvas.backgroundSpec.type === 'gradient');
  w4.theme = String(w4Pal === 'true' && w4Fonts === 'true' && w4Bg === 'true');

  var w4Model = await HB.buildPptxModel();
  var w4Run = w4Model.slides[0].blocks.filter(function (b) {
    return b.kind === 'text' && b.paragraphs[0].runs[0].text === '主题标题 关键词';
  })[0].paragraphs[0].runs[0];
  w4.export = String(w4Run.font === 'Noto Serif SC' && w4Run.color === '123456' && w4Model.slides[0].background === 'FFF4E8');

  HB.theme.reset();
  var w4R3 = HB.theme.resolve();
  w4.reset = String(w4R3.id === 'paper-ink' && w4R3.palette.primary === '#B4372A'
    && w4Root.style.getPropertyValue('--doc-bg').trim() === '#FFFFFF'
    && Object.keys(HB.getDoc().layout.theme).length === 1);

  // 样式库：文本预设 / 形状预设 / 设为默认 → 新增文本块套用默认样式
  HB.editor.selectBlock('w2');
  document.getElementById('style-lib').value = 'quote';
  var w4Apply1 = HB.styleLibrary.apply();
  HB.editor.selectBlock('w3');
  document.getElementById('style-lib').value = 'shape-ocean';
  var w4Apply2 = HB.styleLibrary.apply();
  document.getElementById('style-lib').value = 'subtitle';
  var w4Def = HB.styleLibrary.setDefault();
  w4.style = String(w4Apply1 && w4Block('w2').content.style === 'quote' && w4Block('w2').content.italic === true
    && w4Block('w2').content.text === '正文 关键词 关键词'
    && w4Apply2 && w4Block('w3').content.fill === '#2F5DA8'
    && w4Def && HB.getDoc().layout.defaultStyles.text === 'subtitle');
  var w4Count0 = HB.getDoc().content.slides[0].blocks.length;
  document.getElementById('btn-add-text').click();
  await sleep(60);
  var w4Added = HB.getDoc().content.slides[0].blocks[HB.getDoc().content.slides[0].blocks.length - 1];
  w4.defNew = String(HB.getDoc().content.slides[0].blocks.length === w4Count0 + 1
    && w4Added.type === 'text' && w4Added.content.style === 'h2');

  // 格式刷：复制标题块格式到正文块，文本不变
  HB.editor.selectBlock('w1');
  var w4Copy = HB.formatPainter.copy();
  HB.editor.selectBlock('w2');
  var w4Paste = HB.formatPainter.paste();
  w4.painter = String(w4Copy && w4Paste && w4Block('w2').content.style === 'h1'
    && w4Block('w2').content.text === '正文 关键词 关键词');

  // 查找替换：Ctrl+F 打开 → 全部页（含备注）命中 → 全部替换
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
  var w4Fr = HB.findReplace();
  var w4Open = String(w4Fr.isOpen() && !document.getElementById('find-replace-dialog').hidden);
  w4Fr.setQuery('关键词');
  w4Fr.setScope('all');
  w4Fr.search();
  var w4HitCount = w4Fr.getHits().length;
  w4Fr.setReplace('热词');
  w4Fr.replaceAll();
  w4.find = String(w4Open && w4HitCount === 5
    && w4Block('w1').content.text === '主题标题 热词'
    && w4Block('w2').content.text === '正文 热词 热词'
    && w4Block('w4').content.text === '第二页 热词'
    && HB.getDoc().content.slides[0].notes === '备注含热词'
    && document.getElementById('fr-status').textContent.indexOf('已替换 5 处') >= 0);

  // 带 runs 的块替换 → 清除行内格式并提示；Esc 关闭对话框
  w4Block('w1').content.runs = [{ t: '主题标题 热词', m: { b: true } }];
  w4Fr.setQuery('热词');
  w4Fr.setScope('current');
  w4Fr.search();
  w4Fr.setReplace('新词');
  w4Fr.replaceCurrent();
  var w4Status = document.getElementById('fr-status').textContent;
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await sleep(40);
  w4.findRich = String(w4Block('w1').content.text === '主题标题 新词' && !w4Block('w1').content.runs
    && w4Status.indexOf('行内格式已清除') >= 0
    && w4Fr.isOpen() === false && document.getElementById('find-replace-dialog').hidden === true);

  // 参考线：添加 / Shift+双击锁定 / 双击删除 / 清空；标尺换算 cm
  HB.guides.add('v', 0.5);
  HB.guides.add('h', 0.5);
  await sleep(40);
  var w4Layer = HB.guides.layer();
  var w4G0 = String(HB.guides.list().length === 2 && !!w4Layer
    && w4Layer.querySelectorAll('.hb-doc-guide.v').length === 1
    && w4Layer.querySelectorAll('.hb-doc-guide.h').length === 1);
  w4Layer.querySelector('.hb-doc-guide.v').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, shiftKey: true }));
  await sleep(40);
  var w4Locked = HB.guides.list().some(function (g) { return g.axis === 'v' && g.locked === true; });
  w4Layer.querySelector('.hb-doc-guide.h').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  await sleep(40);
  var w4AfterOps = HB.guides.list();
  var w4G1 = String(w4Locked && w4AfterOps.length === 1 && w4AfterOps[0].axis === 'v');
  var w4UnitSel = document.getElementById('ruler-unit');
  w4UnitSel.value = 'cm';
  w4UnitSel.dispatchEvent(new Event('change', { bubbles: true }));
  var w4Cm = String(HB.rulers.getUnit() === 'cm');
  var w4Cleared = HB.guides.clear();
  await sleep(30);
  w4.guides = String(w4G0 === 'true' && w4G1 === 'true' && w4Cleared && HB.guides.list().length === 0);
  w4.ruler = w4Cm;

  // 隐藏块：不渲染 / 不导出；显示全部恢复
  HB.editor.selectBlock('w1');
  var w4HideOk = HB.hideSelectedBlocks();
  await sleep(50);
  var w4HiddenModel = await HB.buildPptxModel();
  var w4StillRendered = !!HB.canvas.stage.querySelector('[data-block-id="w1"]');
  var w4InExport = w4HiddenModel.slides[0].blocks.some(function (b) {
    return b.kind === 'text' && b.paragraphs[0].runs[0].text === '主题标题 新词';
  });
  var w4HiddenFlag = w4Block('w1').hidden === true;
  var w4Restored = HB.showAllBlocks();
  await sleep(50);
  var w4RestoredFlag = w4Block('w1').hidden === undefined;
  var w4BackDom = !!HB.canvas.stage.querySelector('[data-block-id="w1"]');
  w4.hide = String(w4HideOk && w4HiddenFlag && !w4StillRendered && !w4InExport
    && w4Restored && w4RestoredFlag && w4BackDom);
  w4.hideDetail = [w4HideOk, w4HiddenFlag, w4StillRendered, w4InExport, w4Restored, w4RestoredFlag, w4BackDom].join('|');

  HB.closeTab(HB.getActiveTabId(), true);
  await sleep(60);

  // ================= V5 W5：图表类型/选项 / 内嵌数据源 / 表格编辑 =================
  var w5 = {};
  var w5Now = '2026-12-19T12:00:00+00:00';
  function w5Enc(obj) { return Array.from(new TextEncoder().encode(JSON.stringify(obj))); }
  window.__docOpenDoc = {
    manifest: { format: 'hb', format_version: 1, doc_id: 'w5-doc-0001', title: 'W5 测试', canvas: 'slide-16x9',
      cache_format: 'json', created_at: w5Now, updated_at: w5Now, app_version: '0.0.4',
      page_size: { id: 'slide-16x9', width_px: 1920, height_px: 1080 } },
    content: { slides: [
      { id: 's1', name: '第一页', notes: '', layout_id: 'layout-blank', blocks: [
        { id: 'ch1', type: 'chart', layer: 'data', rect: { x: 0.08, y: 0.1, w: 0.84, h: 0.5 },
          content: { asset: 'assets/c1.svg', chart_type: 'bar', label_column: 'region', value_column: 'revenue', title: '' },
          binding: { source: 'src1', script: '', output: 'assets/c1.svg', refresh: 'watch' } },
        { id: 'tblS', type: 'table', layer: 'data', rect: { x: 0.08, y: 0.62, w: 0.84, h: 0.3 },
          content: { mode: 'static', columns: ['名称', '数量'], rows: [{ '名称': '甲', '数量': '1' }, { '名称': '乙', '数量': '2' }],
            max_rows: 20, show_header: true, zebra: true, density: 'normal', title: '' },
          binding: { source: 'src1', script: '', output: '', refresh: 'on_source_change' } }
      ] }
    ] },
    annotations: { rules: [] },
    sources: { sources: [{ id: 'src1', name: '示例', type: 'csv', path: 'D:/data.csv', encoding: 'utf-8-sig',
      checksum_sha256: 'x', watch: false, last_loaded: '', cache: 'cache/src1.json' }] },
    extras: {
      'assets/c1.svg': w5Enc('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900"><rect width="1600" height="900" fill="white"/></svg>'),
      'cache/src1.json': w5Enc({ source_id: 'src1', columns: ['region', 'revenue', 'profit'],
        rows: [['华东', 120, 30], ['华南', 80, 20], ['华北', 60, 15]], row_count: 3 })
    },
    layout: { theme: 'paper-ink', grid: { cols: 12, gap: 0.02 },
      colors: { primary: '#B4372A', text: '#1F2328' }, header: { text: '', show_page: false }, footer: { text: '' } }
  };
  await HB.openDocAt('D:/tmp/w5.hb');
  await sleep(180);

  // 图表选项：类型/次值列/数据标签写入 options 并随刷新传给管线
  HB.editor.selectBlock('ch1');
  await sleep(50);
  document.getElementById('opt-chart-type').value = 'pie';
  document.getElementById('opt-chart-type').dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('opt-chart-value2').value = 'profit';
  document.getElementById('opt-chart-value2').dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('opt-chart-labels').checked = true;
  document.getElementById('opt-chart-labels').dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('opt-chart-ref').value = '90';
  document.getElementById('opt-chart-ref').dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(40);
  var w5Ch = HB.getDoc().content.slides[0].blocks.find(function (b) { return b.id === 'ch1'; });
  window.__refreshArgs = null;
  await HB.refreshChartBlock(w5Ch);
  await sleep(40);
  var w5Args = window.__refreshArgs || {};
  w5.chart = String(HB.getDoc().content.slides[0].blocks.find(function (b) { return b.id === 'ch1'; }).content.chart_type === 'pie'
    && w5Ch.content.options && w5Ch.content.options.data_labels === true
    && w5Ch.content.options.second_column === 'profit'
    && w5Ch.content.options.ref_line === 90
    && w5Args.chartType === 'pie'
    && w5Args.chartOptions && w5Args.chartOptions.data_labels === true
    && Array.isArray(w5Args.valueColumns) && w5Args.valueColumns.join('+') === 'revenue+profit');

  // v0.0.3 #8-B：内嵌数据表（type=inline）可出图——inlineCacheJson 透传给管线、不再被拒
  var inlineDoc = HB.getDoc();
  var src1 = inlineDoc.sources.sources.filter(function (s) { return s.id === 'src1'; })[0];
  var origType = src1.type, origPath = src1.path;
  src1.type = 'inline'; src1.path = '';
  var inlineCh = inlineDoc.content.slides[0].blocks.find(function (b) { return b.id === 'ch1'; });
  window.__refreshArgs = null;
  var inlineRes = await HB.refreshChartBlock(inlineCh);
  await sleep(40);
  var ia = window.__refreshArgs || {};
  w5.inlineChart = (inlineRes && inlineRes.ok !== false &&
    typeof ia.inlineCacheJson === 'string' && ia.inlineCacheJson.indexOf('"region"') >= 0 &&
    ia.sourcePath === '' && ia.sourceId === 'src1') ? 'yes' : 'no';
  src1.type = origType; src1.path = origPath; // 恢复，避免影响后续断言

  // 静态表：单元格 DOM 就地编辑 + 加行/加列/删行/删列/只读
  HB.editor.selectBlock('tblS');
  await sleep(50);
  var w5Td = HB.canvas.stage.querySelector('[data-block-id="tblS"] td[data-col="名称"][data-row-index="0"]');
  var w5CellEditable = !!(w5Td && w5Td.contentEditable === 'true' && w5Td.classList.contains('hb-cell-edit'));
  if (w5Td) {
    w5Td.textContent = '手改';
    w5Td.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  }
  await sleep(40);
  var w5Static = HB.getDoc().content.slides[0].blocks.find(function (b) { return b.id === 'tblS'; });
  var w5CellSaved = w5Static.content.rows[0]['名称'] === '手改';
  var w5AddRow = HB.tableEdit.addRow('tblS') && w5Static.content.rows.length === 3;
  var w5AddCol = HB.tableEdit.addColumn('tblS') && w5Static.content.columns.length === 3
    && w5Static.content.columns[2] === '列3' && Object.prototype.hasOwnProperty.call(w5Static.content.rows[0], '列3');
  var w5DelRow = HB.tableEdit.removeRow('tblS') && w5Static.content.rows.length === 2;
  var w5DelCol = HB.tableEdit.removeColumn('tblS') && w5Static.content.columns.length === 2
    && !Object.prototype.hasOwnProperty.call(w5Static.content.rows[0], '列3');
  HB.tableEdit.setReadonly('tblS', true);
  await sleep(40);
  var w5Readonly = w5Static.content.readonly === true
    && !HB.canvas.stage.querySelector('[data-block-id="tblS"] td[contenteditable="true"]');
  HB.tableEdit.setReadonly('tblS', false);
  await sleep(40);
  w5.table = String(w5CellEditable && w5CellSaved && w5AddRow && w5AddCol && w5DelRow && w5DelCol && w5Readonly
    && !!HB.canvas.stage.querySelector('[data-block-id="tblS"] td[contenteditable="true"]'));

  // 内嵌数据表：新建源 → 表格块绑定 → 编辑单元格写回缓存快照
  var w5Sid = await HB.addInlineSource();
  var w5Doc = HB.getDoc();
  var w5Src = (w5Doc.sources.sources || []).find(function (s) { return s.id === w5Sid; });
  var w5InlineAdded = !!(w5Sid && w5Src && w5Src.type === 'inline' && w5Doc.extras['cache/' + w5Sid + '.json']);
  if (w5Sid) {
    w5Doc.content.slides[0].blocks.push({
      id: 'tblI', type: 'table', layer: 'data', rect: { x: 0.08, y: 0.5, w: 0.5, h: 0.35 },
      content: { mode: 'source', columns: [], max_rows: 20, show_header: true, zebra: true, density: 'normal', title: '' },
      binding: { source: w5Sid, script: '', output: '', refresh: 'on_source_change' }
    });
    HB.canvas.render();
    HB.editor.selectBlock('tblI');
    await sleep(60);
  }
  var w5InlineCell = HB.canvas.stage.querySelector('[data-block-id="tblI"] td[data-col="数值"][data-row-index="0"]');
  var w5InlineEditable = !!(w5InlineCell && w5InlineCell.contentEditable === 'true');
  HB.tableEdit.setCell('tblI', 0, '数值', '999');
  await sleep(40);
  var w5Cache = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(w5Doc.extras['cache/' + w5Sid + '.json'])));
  var w5InlineShown = (HB.canvas.stage.querySelector('[data-block-id="tblI"] td[data-col="数值"][data-row-index="0"]') || {}).textContent === '999';
  w5.inline = String(w5InlineAdded && w5InlineEditable && w5Cache.rows[0][1] === '999' && w5InlineShown);

  HB.closeTab(HB.getActiveTabId(), true);
  await sleep(60);

  // ================= V5 W6/W7：A4 / 隐藏页 / 节 / 浏览视图 / 链接 / 切换与动画 / 排练计时 =================
  var w6 = {};
  var w6Now = '2026-12-19T13:00:00+00:00';
  window.__docOpenDoc = {
    manifest: { format: 'hb', format_version: 1, doc_id: 'w6-doc-0001', title: 'W6 测试', canvas: 'print-a4',
      cache_format: 'json', created_at: w6Now, updated_at: w6Now, app_version: '0.0.4',
      page_size: { id: 'a4-portrait', width_px: 1240, height_px: 1754 } },
    content: { slides: [
      { id: 's1', name: '封面', notes: '', layout_id: 'layout-blank', section: '开场', transition: { type: 'fade', durationMs: 300 },
        blocks: [
          { id: 't1', type: 'text', layer: 'layout', rect: { x: 0.08, y: 0.08, w: 0.84, h: 0.12 },
            content: { text: '标题一', style: 'h1' }, animations: [{ type: 'fade-in', trigger: 'on-click', durationMs: 200 }] },
          { id: 't2', type: 'text', layer: 'layout', rect: { x: 0.08, y: 0.24, w: 0.84, h: 0.2 },
            content: { text: '正文一', style: 'body' }, animations: [{ type: 'zoom-in', trigger: 'on-click', order: 2, durationMs: 200 }] }
        ] },
      { id: 's2', name: '隐藏页', notes: '', layout_id: 'layout-blank', section: '交付', hidden: true,
        blocks: [{ id: 't3', type: 'text', layer: 'layout', rect: { x: 0.08, y: 0.1, w: 0.84, h: 0.2 },
          content: { text: '隐藏页正文', style: 'body' } }] },
      { id: 's3', name: '末页', notes: '', layout_id: 'layout-blank', section: '交付',
        transition: { type: 'fade', durationMs: 250, advanceMs: 220 },
        blocks: [{ id: 't4', type: 'text', layer: 'layout', rect: { x: 0.08, y: 0.1, w: 0.84, h: 0.2 },
          content: { text: '末页正文', style: 'body' } }] }
    ] },
    annotations: { rules: [] }, sources: { sources: [] }, extras: {},
    layout: { theme: 'paper-ink', grid: { cols: 12, gap: 0.02 },
      colors: { primary: '#B4372A', text: '#1F2328' }, header: { text: '', show_page: false }, footer: { text: '' } }
  };
  await HB.openDocAt('D:/tmp/w6.hb');
  await sleep(180);

  // A4 形态：画布逻辑尺寸 / 打印页尺寸与动态 @page / 导出跳过隐藏页
  var w6Page = HB.slideOps.pageSize();
  w6.a4 = String(w6Page.width_px === 1240 && w6Page.height_px === 1754 && HB.slideOps.isA4()
    && HB.canvas.stage.style.width === '1240px'
    && HB.canvas.slide.classList.contains('page-a4'));
  var w6Doc = HB.getDoc();
  var w6Pages = expMod.buildPrintRoot(w6Doc, HB.getDataView(), {});
  var w6PageEl = document.querySelector('#print-root .print-page');
  var w6Style = document.getElementById('hb-page-style');
  w6.print = String(w6Pages === 2 && w6PageEl && w6PageEl.style.width === '210mm'
    && w6Style && w6Style.textContent.indexOf('210mm 297mm') >= 0);
  var w6Model = await HB.buildPptxModel();
  var w6ModelAll = await HB.buildPptxModel({ includeHidden: true });
  w6.export = String(w6Model.slides.length === 2 && w6ModelAll.slides.length === 3);

  // 隐藏页切换 / 节分组
  var w6Vis0 = HB.slideOps.visibleIndexes().join(',') === '0,2' && HB.slideOps.nextVisible(0, 1) === 2;
  HB.slideOps.toggleHidden(1);
  await sleep(40);
  var w6Vis1 = HB.slideOps.visibleIndexes().join(',') === '0,1,2';
  HB.slideOps.toggleHidden(1);
  await sleep(40);
  var w6Vis2 = HB.slideOps.visibleIndexes().join(',') === '0,2';
  var w6Secs = HB.slideOps.sections().map(function (g) { return g.name + ':' + g.indexes.join('.'); }).join('|');
  w6.hidden = String(w6Vis0 && w6Vis1 && w6Vis2 && w6Secs === '开场:0|交付:1.2');

  // 浏览视图：卡片/隐藏徽标/Esc 关闭
  HB.browse.open();
  await sleep(60);
  var w6El = document.getElementById('browse-view');
  var w6Cards = w6El ? w6El.querySelectorAll('.browse-card').length : 0;
  var w6HiddenBadge = w6El ? w6El.querySelectorAll('.browse-card.hidden-slide .browse-badge').length : 0;
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await sleep(40);
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await sleep(40);
  w6.browse = String(w6Cards === 3 && w6HiddenBadge >= 1 && w6El.hidden === true);

  // 演示：切换类 / 点击动画分步 / 跳过隐藏页
  HB.canvas.goto(0);
  await sleep(40);
  HB.presenter.open();
  await sleep(100);
  var w6Pane = document.querySelector('#present-root .present-stage .hb-slide');
  var w6TransOn = !!(w6Pane && w6Pane.classList.contains('trans-fade'));
  var w6A0 = HB.presenter.getState().animClicks;
  HB.presenter.next();
  await sleep(30);
  var w6A1 = HB.presenter.getState().animClicks;
  HB.presenter.next();
  await sleep(30);
  var w6A2 = HB.presenter.getState().animClicks;
  var w6IdxBefore = HB.presenter.getIndex();
  HB.presenter.next();
  await sleep(30);
  var w6IdxAfter = HB.presenter.getIndex();
  w6.anim = String(w6A0 === 2 && w6A1 === 1 && w6A2 === 0 && w6IdxBefore === 0 && w6IdxAfter === 2);
  w6.trans = String(w6TransOn);

  // 链接：slide 跳转 / action 上一页回可见页 / 下一页跳过隐藏页
  var w6L1 = HB.presenter.followLink('slide', '3');
  await sleep(20);
  var w6I1 = HB.presenter.getIndex();
  var w6L2 = HB.presenter.followLink('action', 'prev');
  await sleep(20);
  var w6I2 = HB.presenter.getIndex();
  var w6L3 = HB.presenter.followLink('action', 'next');
  await sleep(20);
  var w6I3 = HB.presenter.getIndex();
  w6.links = String(w6L1 && w6I1 === 2 && w6L2 && w6I2 === 0 && w6L3 && w6I3 === 2);

  // 自动换片（末页 advanceMs=220 → 回到首个可见页）与排练计时
  await sleep(380);
  var w6AutoIdx = HB.presenter.getIndex();
  HB.presenter.startRehearsal();
  await sleep(60);
  var w6Reh = HB.presenter.stopRehearsal();
  w6.auto = String(w6AutoIdx === 0);
  w6.rehearsal = String(w6Reh.ok === true && w6Reh.times && typeof w6Reh.times.s1 === 'number');
  HB.presenter.close();
  await sleep(60);
  w6.closed = String(HB.presenter.isOpen() === false);

  HB.closeTab(HB.getActiveTabId(), true);
  await sleep(60);

  // ================= V5 W8：包内脚本安全提示 =================
  var w8 = {};
  var w8Now = '2026-12-19T14:00:00+00:00';
  function w8Enc(t) { return Array.from(new TextEncoder().encode(t)); }
  window.__docOpenDoc = {
    manifest: { format: 'hb', format_version: 1, doc_id: 'w8-doc-0001', title: 'W8 测试', canvas: 'slide-16x9',
      cache_format: 'json', created_at: w8Now, updated_at: w8Now, app_version: '0.0.4',
      page_size: { id: 'slide-16x9', width_px: 1920, height_px: 1080 } },
    content: { slides: [
      { id: 's1', name: '第一页', notes: '', layout_id: 'layout-blank', blocks: [
        { id: 'chx', type: 'chart', layer: 'data', rect: { x: 0.08, y: 0.1, w: 0.84, h: 0.5 },
          content: { asset: 'assets/cx.svg', chart_type: 'bar', label_column: 'region', value_column: 'revenue', title: '' },
          binding: { source: 'src1', script: 'scripts/custom.py', output: 'assets/cx.svg', refresh: 'watch' } },
        { id: 'chy', type: 'chart', layer: 'data', rect: { x: 0.08, y: 0.62, w: 0.84, h: 0.3 },
          content: { asset: 'assets/cy.svg', chart_type: 'bar', label_column: 'region', value_column: 'revenue', title: '' },
          binding: { source: 'src1', script: 'scripts/bar.py', output: 'assets/cy.svg', refresh: 'watch' } }
      ] }
    ] },
    annotations: { rules: [] },
    sources: { sources: [{ id: 'src1', name: '示例', type: 'csv', path: 'D:/data.csv', encoding: 'utf-8-sig',
      checksum_sha256: 'x', watch: false, last_loaded: '', cache: 'cache/src1.json' }] },
    extras: {
      'assets/cx.svg': w8Enc('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900"></svg>'),
      'assets/cy.svg': w8Enc('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900"></svg>'),
      'cache/src1.json': w8Enc(JSON.stringify({ source_id: 'src1', columns: ['region', 'revenue'], rows: [['华东', 120]], row_count: 1 })),
      'scripts/custom.py': w8Enc('print("custom")'),
      'scripts/bar.py': w8Enc('# builtin bar')
    },
    layout: { theme: 'paper-ink', grid: { cols: 12, gap: 0.02 },
      colors: { primary: '#B4372A', text: '#1F2328' }, header: { text: '', show_page: false }, footer: { text: '' } }
  };
  await HB.openDocAt('D:/tmp/w8.hb');
  await sleep(180);
  var w8Calls = [];
  var w8OrigConfirm = window.confirm;
  var w8Allow = false;
  window.confirm = function (m) { w8Calls.push(String(m)); return w8Allow; };
  function w8Block(id) { return HB.getDoc().content.slides[0].blocks.find(function (b) { return b.id === id; }); }
  window.__refreshArgs = null;
  var w8Deny = await HB.refreshChartBlock(w8Block('chx'));
  await sleep(40);
  var w8DenyOk = !!(w8Deny && w8Deny.cancelled && window.__refreshArgs === null
    && w8Calls.length === 1 && w8Calls[0].indexOf('scripts/custom.py') >= 0
    && document.getElementById('doc-status').textContent.indexOf('取消') >= 0);
  w8Allow = true;
  window.__refreshArgs = null;
  var w8AllowRes = await HB.refreshChartBlock(w8Block('chx'));
  await sleep(40);
  var w8AllowOk = !!(w8AllowRes && w8AllowRes.ok && window.__refreshArgs && window.__refreshArgs.script === 'scripts/custom.py'
    && w8Calls.length === 2 && w8Calls[1].indexOf('scripts/custom.py') >= 0);
  window.__refreshArgs = null;
  var w8BuiltinRes = await HB.refreshChartBlock(w8Block('chy'));
  await sleep(40);
  var w8BuiltinOk = !!(w8BuiltinRes && w8BuiltinRes.ok && window.__refreshArgs && window.__refreshArgs.script === 'scripts/bar.py'
    && w8Calls.length === 2);
  // v0.0.3 #8-B3：非内置脚本含敏感调用 → 确认框追加静态扫描提示
  var secDoc = HB.getDoc();
  secDoc.extras['scripts/risky.py'] = w8Enc('import requests\nopen("D:/secrets.txt", "r")\nsubprocess.run("x")');
  var secBlock = w8Block('chx');
  var secOrigScript = secBlock.binding.script;
  secBlock.binding.script = 'scripts/risky.py';
  w8Calls.length = 0; w8Allow = false;
  await HB.refreshChartBlock(secBlock);
  await sleep(40);
  w8.scanRisk = (w8Calls.length === 1 && w8Calls[0].indexOf('敏感调用') >= 0 &&
    w8Calls[0].indexOf('requests') >= 0) ? 'yes' : 'no';
  secBlock.binding.script = secOrigScript;
  window.confirm = w8OrigConfirm;
  w8.script = String(w8DenyOk && w8AllowOk && w8BuiltinOk);
  w8.detail = [w8DenyOk, w8AllowOk, w8BuiltinOk, w8Calls.length, String(!!w8Deny), String(!!w8AllowRes), String(!!w8BuiltinRes)].join('|');
  // W8 无头 PDF：导出中心优先直出，失败回退 window.print
  window.__pdfFail = '';
  window.__pdfArgs = null;
  window.__hbExport.open();
  window.__hbExport.setFormat('pdf');
  document.getElementById('ex-path').value = 'D:/tmp/w8-out.pdf';
  await window.__hbExport.run();
  await sleep(120);
  var w8PdfStatus = document.getElementById('doc-status').textContent;
  var w8PdfOk = !!(window.__pdfArgs && window.__pdfArgs.path === 'D:/tmp/w8-out.pdf'
    && w8PdfStatus.indexOf('已导出') >= 0 && w8PdfStatus.indexOf('PDF') >= 0);
  var w8Printed = 0;
  var w8OrigPrint = window.print;
  window.print = function () { w8Printed++; };
  window.__pdfFail = '模拟无头失败';
  window.__pdfArgs = null;
  window.__hbExport.open();
  window.__hbExport.setFormat('pdf');
  document.getElementById('ex-path').value = 'D:/tmp/w8-fallback.pdf';
  await window.__hbExport.run();
  await sleep(120);
  var w8FbStatus = document.getElementById('doc-status').textContent;
  var w8FallbackOk = !!(window.__pdfArgs && w8Printed === 1 && w8FbStatus.indexOf('已回退系统打印') >= 0);
  window.print = w8OrigPrint;
  window.__pdfFail = '';
  w8.pdf = String(w8PdfOk && w8FallbackOk);
  w8.pdfDetail = [w8PdfOk, w8FallbackOk, w8Printed, String(!!window.__pdfArgs), w8PdfStatus.slice(0, 40), w8FbStatus.slice(0, 60)].join('|');
  HB.closeTab(HB.getActiveTabId(), true);
  await sleep(60);


  // ================= V5.1：R2/R5/R16–R19/R28/R35 关键路径 =================
  var v51 = {};
  while (HB.docTabs.length) HB.closeTab(HB.docTabs[0].id, true);
  await sleep(50);
  window.__docOpenDoc = undefined;
  await HB.openDocAt('diag.hb');
  await sleep(140);
  var docNow = HB.getDoc();
  var chartBlock = null;
  (docNow.content.slides || []).some(function (s) {
    return (s.blocks || []).some(function (b) { if (b.type === 'chart' && !chartBlock) chartBlock = b; return !!chartBlock; });
  });
  var textBlock = null;
  (docNow.content.slides || []).some(function (s) {
    return (s.blocks || []).some(function (b) { if (b.type === 'text' && !textBlock) textBlock = b; return !!textBlock; });
  });
  document.querySelector('.rail-btn[data-pane="code"]').click();
  await sleep(40);
  HB.editor.clearSelection();
  await sleep(20);
  if (chartBlock) { HB.editor.selectBlock(chartBlock.id); await sleep(80); }
  v51.codeOpen = String(!!document.querySelector('.task-pane[data-pane="code"]').classList.contains('active') &&
    !!document.getElementById('cm-source-kind') && !!document.getElementById('cm-output-form') &&
    !!document.getElementById('cm-input-vars'));
  var dsOpts = Array.from(document.querySelectorAll('#ds-script option')).map(function (o) { return o.value; });
  v51.presetOpts = String(dsOpts.indexOf('scripts/chart-bar.py') >= 0 && dsOpts.indexOf('scripts/chart-pie.py') >= 0);
  // 选择图表预设脚本 → 写入 extras/scripts/chart-bar.py 并绑定 content.source
  var dsSel = document.getElementById('ds-script');
  dsSel.value = 'scripts/chart-bar.py';
  dsSel.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(200);
  var cb2 = null;
  (HB.getDoc().content.slides || []).some(function (s) { return (s.blocks || []).some(function (b) { if (b.id === (chartBlock && chartBlock.id)) cb2 = b; return !!cb2; }); });
  v51.presetBound = String(!!cb2 && !!HB.getDoc().extras['scripts/chart-bar.py'] &&
    cb2.content.source && cb2.content.source.kind === 'script' && cb2.content.source.script === 'scripts/chart-bar.py');
  var ofSel = document.getElementById('cm-output-form');
  ofSel.value = 'image';
  ofSel.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  var dvInput = document.getElementById('cm-display-var');
  dvInput.value = 'data.items';
  dvInput.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  var cb3 = null;
  (HB.getDoc().content.slides || []).some(function (s) { return (s.blocks || []).some(function (b) { if (b.id === (chartBlock && chartBlock.id)) cb3 = b; return !!cb3; }); });
  v51.form = String(!!cb3 && cb3.content.source.form === 'image' && cb3.content.source.displayVar === 'data.items');
  var pathPh = document.getElementById('cm-output-path').placeholder || '';
  v51.pathPh = String(pathPh.indexOf('script-output') >= 0);
  // 文本块绑定包内脚本 → 运行失败透传真实错误 / 成功写回预览文本
  if (textBlock) {
    HB.getDoc().extras = HB.getDoc().extras || {};
    HB.getDoc().extras['scripts/demo.py'] = Array.from(new TextEncoder().encode('# demo script\nprint("ok")\n'));
    HB.editor.selectBlock(textBlock.id);
    await sleep(60);
    HB.refreshCodePane();
    await sleep(40);
    var ds2 = document.getElementById('ds-script');
    ds2.value = 'scripts/demo.py';
    ds2.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(150);
  }
  window.__contentFail = 'SCRIPT_RUNTIME_ERROR: Traceback (most recent call last):\n  File "script.py", line 7, in <module>\nValueError: boom';
  document.getElementById('doc-status').textContent = '';
  document.getElementById('btn-script-run-pane').click();
  await sleep(180);
  var errTxt = document.getElementById('doc-status').textContent || '';
  v51.runErr = String(errTxt.indexOf('ValueError: boom') >= 0 && errTxt.indexOf('未知') < 0 &&
    document.getElementById('sp-run-state').textContent === '失败');
  window.__contentFail = '';
  window.__contentOutput = '{"text":"预览文本ABC"}';
  document.getElementById('doc-status').textContent = '';
  document.getElementById('btn-script-run-pane').click();
  await sleep(220);
  var v51Ex = HB.getDoc().extras || {};
  var v51OutHasText = Object.keys(v51Ex).some(function (k) {
    if (k.indexOf('script-output') < 0) return false;
    try { return new TextDecoder().decode(new Uint8Array(v51Ex[k])).indexOf('预览文本ABC') >= 0; } catch (e) { return false; }
  });
  v51.runOk = String(v51OutHasText && document.getElementById('sp-run-state').textContent === '成功');
  v51.noPreview = String(!document.getElementById('cm-preview') && !document.getElementById('cm-input-source'));
  // 管理输入… 弹窗
  document.getElementById('btn-manage-inputs').click();
  await sleep(40);
  var imOpen = !document.getElementById('input-manager-dialog').hidden;
  keyMod('Escape');
  await sleep(40);
  v51.inputDlg = String(imOpen && document.getElementById('input-manager-dialog').hidden);

  // ===== 本轮 5 项界面/交互改版回归 =====
  var n6 = {};
  // 1) 标尺：有幻灯片可显示；无幻灯片显示（引导层/欢迎层）时隐藏且开关禁用，偏好保留
  var rulersLayer = document.getElementById('hb-rulers');
  var chkR = document.getElementById('chk-rulers');
  chkR.checked = true;
  chkR.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(40);
  n6.rulerOnDoc = String(!!rulersLayer && rulersLayer.hidden === false && chkR.disabled === false);
  HB.showOnboard(0);
  await sleep(40);
  n6.rulerHiddenOnboard = String(!!rulersLayer && rulersLayer.hidden === true && chkR.disabled === true && chkR.checked === true);
  HB.closeOnboard();
  await sleep(40);
  n6.rulerBackAfterOnboard = String(!!rulersLayer && rulersLayer.hidden === false && chkR.disabled === false);
  // 2) 左栏窄宽：裁剪溢出 + 标签不换行（省略号）
  var leftEl = document.querySelector('.left');
  var leftTabs = document.querySelector('.left-tabs');
  var leftTab = document.querySelector('.left-tab');
  var csL = leftEl ? getComputedStyle(leftEl) : null;
  var csLT = leftTabs ? getComputedStyle(leftTabs) : null;
  var csLB = leftTab ? getComputedStyle(leftTab) : null;
  n6.leftNarrowGuard = String(!!csL && csL.overflowX === 'hidden' && csL.minWidth === '0px' &&
    !!csLT && csLT.flexWrap === 'nowrap' && !!csLB && csLB.whiteSpace === 'nowrap' && csLB.textOverflow === 'ellipsis');
  // 4) 右侧代码栏三段式：输入（手动编辑/脚本生成 + 内置数据表）→ 脚本 → 输出；无预览
  document.querySelector('.rail-btn[data-pane="code"]').click();
  await sleep(30);
  if (textBlock) { HB.editor.selectBlock(textBlock.id); await sleep(60); }
  HB.refreshCodePane();
  await sleep(40);
  var paneCode = document.querySelector('.task-pane[data-pane="code"]');
  var kindSel6 = document.getElementById('cm-source-kind');
  n6.codeNoPreview = String(!document.getElementById('cm-preview') && !document.getElementById('cm-input-source') && v51.noPreview === 'true');
  n6.codeSections = String(!!paneCode && paneCode.textContent.indexOf('输入') >= 0 &&
    paneCode.textContent.indexOf('脚本') >= 0 && paneCode.textContent.indexOf('输出') >= 0 &&
    kindSel6.tagName === 'SELECT' && Array.from(kindSel6.options).map(function (o) { return o.value; }).join(',') === 'manual,script');
  // 手动编辑态：不显示脚本/内置表配置
  HB.editor.selectBlock(textBlock.id); await sleep(40);
  var srcManual = null;
  (HB.getDoc().content.slides || []).some(function (s) {
    return (s.blocks || []).some(function (b) { if (b.id === textBlock.id) srcManual = b; return !!srcManual; });
  });
  if (srcManual) { srcManual.content = srcManual.content || {}; srcManual.content.source = { kind: 'manual' }; }
  HB.refreshCodePane(); await sleep(30);
  n6.manualHidesInputOpts = String(document.getElementById('cm-input-options').hidden === true &&
    document.getElementById('cm-script-section').hidden === true &&
    document.getElementById('cm-output-head').hidden === true && document.getElementById('cm-output-section').hidden === true);
  // 切到脚本生成 → 显示「使用内置数据表」与脚本配置、输出区
  kindSel6.value = 'script';
  kindSel6.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  n6.scriptShowsOpts = String(document.getElementById('cm-input-options').hidden === false &&
    document.getElementById('cm-script-section').hidden === false &&
    document.getElementById('cm-output-head').hidden === false && document.getElementById('cm-output-section').hidden === false &&
    document.getElementById('cm-use-inline').checked === false && document.getElementById('cm-inline-row').hidden === true);
  // 勾选使用内置数据表 → 显示管理按钮与摘要
  var useInline6 = document.getElementById('cm-use-inline');
  useInline6.checked = true;
  useInline6.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(60);
  n6.inlineRowShown = String(document.getElementById('cm-inline-row').hidden === false && document.getElementById('cm-inline-summary').hidden === false);
  // 打开内置数据源管理窗：默认「内置数据表」页签
  document.getElementById('btn-manage-inputs').click();
  await sleep(60);
  var imDlg6 = document.getElementById('input-manager-dialog');
  n6.managerOpen = String(!!imDlg6 && imDlg6.hidden === false && document.getElementById('il-inline-panel').hidden === false);
  n6.managerTabs = String(document.querySelectorAll('#input-manager-dialog [data-il-tab]').length === 0 &&
    !document.getElementById('il-external-panel') && !document.getElementById('source-list'));
  // 新增内嵌表 → 自动选中 + 默认变量名 dfN
  var beforeInline6 = document.querySelectorAll('#inline-table-list [data-inline-id]').length;
  document.getElementById('btn-add-inline-source').click();
  await sleep(120);
  var afterInline6 = document.querySelectorAll('#inline-table-list [data-inline-id]').length;
  n6.inlineAdded = String(afterInline6 === beforeInline6 + 1);
  var newItem6 = document.querySelector('#inline-table-list .il-item.active') || document.querySelector('#inline-table-list .il-item');
  var newSid6 = newItem6 ? newItem6.dataset.inlineId : '';
  var newSrc6 = (HB.getDoc().sources.sources || []).filter(function (s) { return s.id === newSid6; })[0];
  n6.inlineVarDefault = String(!!newSrc6 && /^df\d+$/.test(String(newSrc6.variable || '')) &&
    !!document.getElementById('il-name') && !!document.getElementById('il-var'));
  // 编辑变量名：合法名写回；非法名拒绝并回退
  var ilVar6 = document.getElementById('il-var');
  if (ilVar6) { ilVar6.value = 'sales_data'; ilVar6.dispatchEvent(new Event('change', { bubbles: true })); await sleep(60); }
  var newSrc6b = (HB.getDoc().sources.sources || []).filter(function (s) { return s.id === newSid6; })[0];
  n6.inlineVarRenamed = String(!!newSrc6b && newSrc6b.variable === 'sales_data');
  var ilVar6b = document.getElementById('il-var');
  if (ilVar6b) { ilVar6b.value = '1 bad'; ilVar6b.dispatchEvent(new Event('change', { bubbles: true })); await sleep(40); }
  var newSrc6c = (HB.getDoc().sources.sources || []).filter(function (s) { return s.id === newSid6; })[0];
  n6.inlineVarRejectBad = String(!!newSrc6c && newSrc6c.variable === 'sales_data' &&
    document.getElementById('il-var').value === 'sales_data' && document.getElementById('il-status').textContent.indexOf('合法') >= 0);
  // 编辑单元格 / 加行写回 cache/<sid>.json
  var cell6 = document.querySelector('#inline-editor [data-il-cell="0,0"]');
  if (cell6) { cell6.value = '测试格'; cell6.dispatchEvent(new Event('change', { bubbles: true })); await sleep(60); }
  var cache6raw = HB.getDoc().extras['cache/' + newSid6 + '.json'];
  var cache6 = cache6raw ? JSON.parse(new TextDecoder().decode(new Uint8Array(cache6raw))) : null;
  n6.inlineCellEdited = String(!!cache6 && cache6.rows[0][0] === '测试格');
  var rowsBefore6 = cache6 ? cache6.rows.length : -1;
  document.querySelector('#inline-editor [data-il-act="add-row"]').click();
  await sleep(60);
  var cache6b = JSON.parse(new TextDecoder().decode(new Uint8Array(HB.getDoc().extras['cache/' + newSid6 + '.json'])));
  n6.inlineRowAdded = String(rowsBefore6 >= 0 && cache6b.rows.length === rowsBefore6 + 1);
  // 管理窗只有内置数据表，无外部数据源与脚本页签
  n6.managerTabSwitch = String(!document.getElementById('il-tabs') && document.getElementById('il-inline-panel').hidden === false);
  HB.closeInputManager();
  await sleep(30);
  // 新建空白脚本：注释自动列出勾选的内嵌表变量
  document.getElementById('btn-script-new').click();
  await sleep(140);
  var newScript6 = document.getElementById('ds-script').value;
  var taCode6 = document.getElementById('sd-code').value;
  n6.newBlankCommentsVar = String(!!newScript6 && taCode6.indexOf('pandas.read_csv') >= 0 &&
    taCode6.indexOf('sales_data') >= 0 && taCode6.indexOf('空白模板') >= 0);
  // 脚本重命名 + 文档内重名检查
  var origPrompt6 = window.prompt;
  window.prompt = function () { return 'inline_demo'; };
  document.getElementById('btn-script-rename').click();
  await sleep(80);
  var exKeys6 = Object.keys(HB.getDoc().extras || {});
  n6.scriptRenamed = String(exKeys6.indexOf('scripts/inline_demo.py') >= 0 && exKeys6.indexOf(newScript6) < 0 &&
    document.getElementById('ds-script').value === 'scripts/inline_demo.py');
  HB.getDoc().extras['scripts/other_demo.py'] = Array.from(new TextEncoder().encode('# other\n'));
  window.prompt = function () { return 'other_demo'; };
  document.getElementById('btn-script-rename').click();
  await sleep(80);
  var exKeys6b = Object.keys(HB.getDoc().extras || {});
  n6.scriptRenameDupRejected = String(exKeys6b.indexOf('scripts/inline_demo.py') >= 0 &&
    exKeys6b.indexOf('scripts/other_demo.py') >= 0 &&
    document.getElementById('doc-status').textContent.indexOf('已存在同名脚本') >= 0);
  window.prompt = origPrompt6;
  // 删除内嵌表（可撤销、从 sources 与 extras 移除）
  n6.deleteChecked = await (async function () {
    document.getElementById('btn-manage-inputs').click();
    await sleep(60);
    var beforeSids = (HB.getDoc().sources.sources || []).map(function (s) { return s.id; });
    document.querySelector('#inline-editor [data-il-act="delete"]').click();
    await sleep(80);
    var afterSids = (HB.getDoc().sources.sources || []).map(function (s) { return s.id; });
    var removed = beforeSids.indexOf(newSid6) >= 0 && afterSids.indexOf(newSid6) < 0 &&
      !HB.getDoc().extras['cache/' + newSid6 + '.json'];
    HB.closeInputManager();
    return String(removed);
  })();
  await sleep(30);
  window.__hbScripts?.collapse?.();
  await sleep(20);
  // 5) 演讲者视图关闭：副窗改用 Tauri destroy 自关；主窗监听副窗销毁事件
  var pvHtml6 = '';
  var pjText6 = '';
  try { pvHtml6 = await (await fetch('presenter.html')).text(); } catch (e) { pvHtml6 = ''; }
  try { pjText6 = await (await fetch('present.js')).text(); } catch (e) { pjText6 = ''; }
  n6.presenterCloseFixed = String(pvHtml6.indexOf('presenter_self_close') >= 0 &&
    pjText6.indexOf('setFullscreen') >= 0 && pjText6.indexOf('listenClosed') >= 0 &&
    (window.__nativeFsCalls || []).indexOf(true) >= 0 && (window.__nativeFsCalls || []).indexOf(false) >= 0 &&
    document.getElementById('present-root') !== null);

  // ================= v0.0.4 本轮 7 项回归 =================
  var v10 = {};
  // 4) 顶部功能区删除「出图」「缓存」
  v10.ribbonRemoved = String(!document.getElementById('btn-refresh-data-side') &&
    !document.querySelector('[data-cmd="pane-data"]') && !document.querySelector('[data-label="出图"]') &&
    !document.querySelector('[data-label="缓存"]'));
  var defMod10 = await import('./ribbon-default.js');
  var defStr10 = JSON.stringify(defMod10.DEFAULT_RIBBON_CUSTOM);
  v10.ribbonDefaultRemoved = String(defStr10.indexOf('btn-refresh-data-side') < 0 && defStr10.indexOf('field:◫缓存') < 0);
  // 3) 行距阶梯递进 + 自定义数值
  if (textBlock) { HB.editor.selectBlock(textBlock.id); await sleep(60); }
  var lb10 = null;
  (HB.getDoc().content.slides || []).some(function (s) {
    return (s.blocks || []).some(function (b) { if (b.id === textBlock.id) lb10 = b; return !!lb10; });
  });
  var lhSel10 = document.getElementById('text-line-height');
  var lhCustom10 = document.getElementById('text-line-height-custom');
  v10.lineLadder = String(Array.from(lhSel10.options).map(function (o) { return o.value; }).join(',') === ',1,1.5,2,2.5,3,custom');
  lhSel10.value = '1'; lhSel10.dispatchEvent(new Event('change', { bubbles: true }));
  var lhSeq = [String(lb10.content.lineHeight || '')];
  for (var li = 0; li < 5; li++) { document.getElementById('btn-line-inc').click(); lhSeq.push(String(lb10.content.lineHeight || '')); }
  document.getElementById('btn-line-dec').click(); lhSeq.push(String(lb10.content.lineHeight || ''));
  v10.lineStepLadder = String(lhSeq.join('|') === '1|1.5|2|2.5|3|3|2.5');
  lhCustom10.value = '1.8';
  lhCustom10.dispatchEvent(new Event('change', { bubbles: true }));
  v10.lineCustom = String(lb10.content.lineHeight === 1.8 && lhSel10.value === 'custom' && lhCustom10.hidden === false);
  lhSel10.value = ''; lhSel10.dispatchEvent(new Event('change', { bubbles: true }));
  // 6/7) 代码页精简 + 按钮顺序 + 重命名移入脚本编辑器 + 管理按钮按勾选显隐
  document.querySelector('.rail-btn[data-pane="code"]').click();
  await sleep(30);
  if (textBlock) { HB.editor.selectBlock(textBlock.id); await sleep(60); }
  HB.refreshCodePane(); await sleep(30);
  v10.codeBtnsRemoved = String(!document.getElementById('btn-cm-run') && !document.getElementById('btn-cm-rerender') &&
    !document.getElementById('btn-cm-open-script') && !document.getElementById('btn-sp-output-toggle') &&
    !document.querySelector('.task-pane[data-pane="code"] #btn-script-rename'));
  v10.scriptBtnOrder = String(Array.from(document.querySelectorAll('#cm-script-section button')).slice(0, 3)
    .map(function (b) { return b.id; }).join(',') === 'btn-script-new,btn-script-edit,btn-script-run-pane');
  v10.renameInDrawer = String(!!document.querySelector('#script-drawer #btn-script-rename'));
  var src10 = null;
  (HB.getDoc().content.slides || []).some(function (s) {
    return (s.blocks || []).some(function (b) { if (b.id === textBlock.id) src10 = b; return !!src10; });
  });
  src10.content = src10.content || {}; src10.content.source = { kind: 'manual' };
  HB.refreshCodePane(); await sleep(30);
  v10.manualHidesOutput = String(document.getElementById('cm-output-head').hidden === true &&
    document.getElementById('cm-output-section').hidden === true && document.getElementById('cm-script-section').hidden === true);
  document.getElementById('cm-source-kind').value = 'script';
  document.getElementById('cm-source-kind').dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(40);
  var ui10 = document.getElementById('cm-use-inline');
  v10.manageHiddenWhenUnchecked = String(ui10.checked === false && document.getElementById('cm-inline-row').hidden === true &&
    document.getElementById('btn-manage-inputs').closest('#cm-inline-row') !== null);
  ui10.checked = true; ui10.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(40);
  v10.manageShownWhenChecked = String(document.getElementById('cm-inline-row').hidden === false &&
    document.getElementById('cm-output-head').hidden === false);
  // 7) 管理窗无外部数据源与脚本页签
  document.getElementById('btn-manage-inputs').click();
  await sleep(40);
  v10.managerNoExternal = String(!document.getElementById('il-tabs') && !document.getElementById('il-external-panel') &&
    !document.getElementById('source-list') && !document.getElementById('sm-script-list'));
  HB.closeInputManager();

  // R35：批注插入 + 画布气泡 + 显隐开关 + 点击定位
  if (textBlock) { HB.editor.selectBlock(textBlock.id); await sleep(60); }
  var origPrompt = window.prompt;
  window.prompt = function () { return '测试批注气泡'; };
  document.getElementById('btn-add-comment').click();
  await sleep(120);
  window.prompt = origPrompt;
  var bubbles = document.querySelectorAll('.hb-slide .hb-comment-bubble');
  v51.bubbleShown = String(bubbles.length >= 1 && bubbles[0].textContent.indexOf('测试批注气泡') >= 0);
  document.getElementById('btn-toggle-comment-bubbles').click();
  await sleep(40);
  var hiddenOn = document.body.classList.contains('comments-hidden');
  document.getElementById('btn-toggle-comment-bubbles').click();
  await sleep(40);
  v51.bubbleToggle = String(hiddenOn && !document.body.classList.contains('comments-hidden'));
  var bub2 = document.querySelector('.hb-slide .hb-comment-bubble');
  if (bub2) bub2.click();
  await sleep(80);
  v51.bubbleClick = String(!document.querySelector('.left-body[data-left-body="review"]').hidden);
  // 追加#2：气泡加大 + 定位后闪动两下
  var v07Pin = document.querySelector('.hb-slide .hb-comment-pin');
  var v07FlashB = document.querySelector('.hb-slide .hb-comment-bubble.flash');
  var v07FlashP = document.querySelector('.hb-slide .hb-comment-pin.flash');
  var v07Iter = v07FlashB ? getComputedStyle(v07FlashB).animationIterationCount : '';
  v07.bubbleStyle = String(!!bub2 && !!v07Pin && parseFloat(getComputedStyle(bub2).fontSize) >= 14 &&
    parseFloat(getComputedStyle(bub2).maxWidth) >= 300 && parseFloat(getComputedStyle(v07Pin).width) >= 28);
  v07.bubbleFlash = String(!!v07FlashB && !!v07FlashP && v07Iter === '2');
  var v07Locate = document.querySelector('#comment-list [data-cact="locate"]');
  if (v07Locate) v07Locate.click();
  await sleep(80);
  v07.locateFlash = String(!!document.querySelector('.hb-comment-bubble.flash'));
  // R2：标签右键应用菜单（拦截默认菜单）
  var tabEl0 = document.querySelector('.doc-tab');
  var cmEv = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 160, clientY: 90 });
  tabEl0.dispatchEvent(cmEv);
  await sleep(40);
  var cmEl = document.getElementById('ctx-menu');
  v51.tabMenu = String(cmEv.defaultPrevented && !cmEl.hidden &&
    !!cmEl.querySelector('[data-ctx="tab-save"]') && !!cmEl.querySelector('[data-ctx="tab-save-as"]') &&
    !!cmEl.querySelector('[data-ctx="tab-open-window"]') && !!cmEl.querySelector('[data-ctx="tab-merge"]') &&
    !!cmEl.querySelector('[data-ctx="tab-close"]'));
  cmEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await sleep(30);
  v51.tabMenuEsc = String(cmEl.hidden);
  // 追加#3：顶部标签页 / 功能区 / 底部信息栏右键使用自绘菜单
  var v07Menu = document.getElementById('pane-ctx-menu');
  function v07Ctx(el) {
    var ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200 });
    el.dispatchEvent(ev);
    return ev;
  }
  var v07CT = v07Ctx(document.querySelector('.tab-row .tab[data-tab="start"]'));
  var v07TabOk = v07CT.defaultPrevented && !v07Menu.hidden && !!v07Menu.querySelector('[data-action="ribbonEditToggle"]') && !!v07Menu.querySelector('[data-action="ribbonCustom"]');
  var v07CR = v07Ctx(document.getElementById('btn-bold'));
  var v07RibOk = v07CR.defaultPrevented && !v07Menu.hidden && !!v07Menu.querySelector('[data-action="ribbonEditToggle"]') && !!v07Menu.querySelector('[data-action="ribbonReset"]');
  var v07CS = v07Ctx(document.getElementById('page-info'));
  var v07StsOk = v07CS.defaultPrevented && !v07Menu.hidden && !!v07Menu.querySelector('[data-action="copyStatus"]');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await sleep(30);
  v07.chromeMenu = String(v07TabOk && v07RibOk && v07StsOk && v07Menu.hidden);
  // 合并到其他窗口对话框（列出其他窗口）
  window.__windowsList = [{ label: 'doc-win-9', title: '另一个窗口', path: 'D:/other.hb' }];
  HB.openTabContextMenu(120, 120, HB.docTabs[0]);
  await sleep(30);
  var mItem = document.querySelector('#ctx-menu [data-ctx="tab-merge"]');
  if (mItem) mItem.click();
  await sleep(120);
  var mDlg = document.getElementById('merge-dialog');
  v51.mergeDlg = String(mDlg && !mDlg.hidden && document.querySelectorAll('#merge-list .merge-item').length === 1);
  document.getElementById('btn-merge-cancel').click();
  await sleep(30);
  // 在其他窗口打开
  window.__openWindowArgs = null;
  HB.openTabContextMenu(120, 120, HB.docTabs[0]);
  await sleep(30);
  var oItem = document.querySelector('#ctx-menu [data-ctx="tab-open-window"]');
  if (oItem) oItem.click();
  await sleep(200);
  v51.openWin = String(!!window.__openWindowArgs && String(window.__openWindowArgs.path).indexOf('diag.hb') >= 0);
  window.__windowsList = [];
  // V5.1 R3 二次：全选项卡功能区几何回归（组不重叠 / 组内控件不越界；窄窗口允许面板横向滚动）
  v51.ribbonTabs = {};
  var _ribTabs = ['start', 'insert', 'review', 'design', 'view', 'help'];
  for (var _ti = 0; _ti < _ribTabs.length; _ti++) {
    var _rt = _ribTabs[_ti];
    var _rbtn2 = document.querySelector('.tab[data-tab="' + _rt + '"]');
    if (_rbtn2) _rbtn2.click();
    await sleep(30);
    var _rp = document.querySelector('.ribbon-panel[data-panel="' + _rt + '"]');
    var _rok = !!_rp;
    if (_rp) {
      var _rgs = Array.prototype.slice.call(_rp.querySelectorAll(':scope > .rgroup')).filter(function (g) {
        return getComputedStyle(g).display !== 'none';
      }).sort(function (a, b) { return a.getBoundingClientRect().left - b.getBoundingClientRect().left; });
      var _prevR = null;
      for (var _gi2 = 0; _gi2 < _rgs.length; _gi2++) {
        var _g2 = _rgs[_gi2], _gr2 = _g2.getBoundingClientRect(), _b2 = _g2.querySelector('.rgroup-body');
        if (!_b2 || _gr2.width < 1) continue;
        if (_prevR !== null && _gr2.left < _prevR - 1) _rok = false;
        var _br2 = _b2.getBoundingClientRect();
        if (_br2.left < _gr2.left - 1 || _br2.right > _gr2.right + 1) _rok = false;
        var _ks2 = Array.prototype.slice.call(_b2.children);
        for (var _ki2 = 0; _ki2 < _ks2.length; _ki2++) {
          var _kr2 = _ks2[_ki2].getBoundingClientRect();
          if (_kr2.width === 0 && _kr2.height === 0) continue;
          if (_kr2.right > _gr2.right + 1 || _kr2.left < _gr2.left - 1) _rok = false;
        }
        _prevR = _gr2.right;
      }
      // 最后一组右缘必须落在可滚动范围内（scrollWidth 不丢失组）
      if (_prevR !== null && _rp.scrollWidth + _rp.getBoundingClientRect().left + 1 < _prevR) _rok = false;
      // 组内控件全部可见：面板本身不产生纵向溢出
      if (_rp.scrollHeight > _rp.clientHeight + 2) _rok = false;
    }
    v51.ribbonTabs[_rt] = _rok ? 'ok' : 'bad';
  }
  var _rback = document.querySelector('.tab[data-tab="start"]');
  if (_rback) _rback.click();
  await sleep(30);
  v51.ribbonLayout = _ribTabs.every(function (k) { return v51.ribbonTabs[k] === 'ok'; }) ? 'ok' : JSON.stringify(v51.ribbonTabs);
  // V5.1 修复：右上角叉关闭（onCloseRequested：脏标签三选一 → 不保存 → destroy；重复点叉不叠加；干净标签直接放行）
  v51.winClose = 'no';
  if (typeof window.__triggerWindowClose === 'function') {
    document.getElementById('btn-add-text')?.click();
    await sleep(70);
    window.__winDestroyCalls = 0;
    var _wp1 = window.__triggerWindowClose();
    await sleep(90);
    var _wdlg = document.getElementById('close-confirm-dialog');
    var _wOpen = !!_wdlg && !_wdlg.hidden;
    var _wp2 = window.__triggerWindowClose();
    await sleep(40);
    var _wDupBlocked = _wOpen && !!_wdlg && !_wdlg.hidden;
    for (var _wi = 0; _wi < 8 && _wdlg && !_wdlg.hidden; _wi++) {
      document.getElementById('btn-close-discard').click();
      await sleep(90);
    }
    await _wp1; await _wp2;
    await sleep(60);
    var _wDirty = _wOpen && _wDupBlocked && window.__winDestroyCalls === 1 && HB.docTabs.length === 0;
    // 干净标签：不弹确认，回调不 preventDefault（展示交给 Tauri 内部 destroy）
    await HB.openDocAt('diag.hb');
    await sleep(140);
    window.__winDestroyCalls = 0;
    var _wp3 = await window.__triggerWindowClose();
    await sleep(40);
    var _wClean = _wp3.prevented === false && window.__winDestroyCalls === 1 && _wdlg.hidden;
    v51.winClose = (_wDirty && _wClean) ? 'yes' : ('no:' + [_wOpen, _wDupBlocked, _wDirty, _wClean].join(','));
  }
  // 回到起始页/属性窗格，避免影响后续
  document.querySelector('.rail-btn[data-pane="props"]').click();
  document.querySelector('.left-tab[data-left="slides"]').click();
  await sleep(40);

  // ================= v0.0.4：11 项界面/交互调整 =================
  var v04 = {}; var v05 = {};
  try {
    document.querySelectorAll('.dialog-backdrop').forEach(function (d) { d.hidden = true; });
    var rd0 = document.getElementById('ribbon-dialog'); if (rd0) rd0.hidden = true;
    document.getElementById('btn-new-tab').click();
    await sleep(140);
    document.querySelector('.tab[data-tab="start"]').click();
    document.querySelector('.left-tab[data-left="slides"]').click();
    document.querySelector('.rail-btn[data-pane="props"]').click();
    await sleep(70);
    v04.newDoc = String(!!HB.getDoc());
    // #2 左栏标签「幻灯」
    v04.leftLabel = document.querySelector('.left-tab[data-left="slides"]').textContent.trim();
    // #4 点击左栏「查找」标签即显示查找替换框
    document.querySelector('.left-tab[data-left="find"]').click();
    await sleep(90);
    var fr = document.getElementById('find-replace-dialog');
    v04.findShown = String(!!fr && !fr.hidden && fr.getBoundingClientRect().height > 10 && !!fr.querySelector('#fr-query'));
    v04.findLeft = String(document.querySelector('.left-tab[data-left="find"]').classList.contains('active'));
    document.querySelector('.left-tab[data-left="slides"]').click();
    await sleep(40);
    // #7 开始页文本格式按钮（斜体/下划线/删除线/上标/背景色/字号）
    document.getElementById('btn-add-text').click();
    await sleep(100);
    document.getElementById('btn-italic').click();
    document.getElementById('btn-underline').click();
    document.getElementById('btn-strike').click();
    document.getElementById('btn-sup').click();
    var bgSel = document.getElementById('text-bg');
    bgSel.value = '#FFF8C5';
    bgSel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(90);
    var tb0 = HB.getDoc().content.slides[HB.canvas.getPageIndex()].blocks.filter(function (b) { return b.type === 'text'; })[0] || {};
    var ti = document.querySelector('.hb-block-text .hb-text-inner');
    v04.fmtModel = String(!!(tb0.content && tb0.content.italic === true && tb0.content.underline === true && tb0.content.strike === true && tb0.content.sup === true && tb0.content.bg === '#FFF8C5'));
    v04.fmtDom = String(!!ti && ti.style.fontStyle === 'italic' && ti.style.textDecoration.indexOf('underline') >= 0 && ti.style.textDecoration.indexOf('line-through') >= 0 && ti.style.backgroundColor !== '');
    var sz0 = Number(tb0.content && tb0.content.size) || 0;
    document.getElementById('btn-size-inc').click();
    await sleep(60);
    var tb1 = HB.getDoc().content.slides[HB.canvas.getPageIndex()].blocks.filter(function (b) { return b.type === 'text'; })[0] || {};
    v04.sizeInc = String((Number(tb1.content && tb1.content.size) || 0) > sz0);
    document.getElementById('btn-size-dec').click();
    await sleep(50);
    var tb2 = HB.getDoc().content.slides[HB.canvas.getPageIndex()].blocks.filter(function (b) { return b.type === 'text'; })[0] || {};
    v04.sizeBack = String((Number(tb2.content && tb2.content.size) || 0) === sz0);
    // #7 按钮激活态
    v04.fmtActive = String(document.getElementById('btn-italic').classList.contains('active') && document.getElementById('btn-sup').classList.contains('active'));
    // #6 字体置顶（文档用到 SimSun → 下拉首组出现并包含）
    tb2.content.font = 'SimSun';
    HB.canvas.render();
    HB.editor.selectBlock(tb2.id);
    await sleep(80);
    var grp = document.querySelector('#text-font optgroup[label="最近 / 文档字体"]');
    v04.pinFont = String(!!grp && grp.textContent.indexOf('SimSun') >= 0 && !!grp.querySelector('option[value="SimSun"]'));
    // #8 图片块右侧下拉（2 项 / 含导入图片；功能区无独立导入图片按钮）
    document.getElementById('btn-add-image-menu').click();
    await sleep(50);
    var im = document.getElementById('image-add-menu');
    v04.imgMenu = String(!!im && !im.hidden && im.querySelectorAll('.sm-item').length === 2 && !!im.querySelector('#btn-import-image'));
    v04.noImportRibbon = String(!document.querySelector('.ribbon-panel .rbtn[data-cmd="import-image"]'));
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await sleep(30);
    v04.imgMenuClosed = String(!im || im.hidden);
    // #9/#10/#11 设计页仅保留触发按钮；属性在右侧属性栏
    document.querySelector('.tab[data-tab="design"]').click();
    await sleep(60);
    var dp = document.querySelector('.ribbon-panel[data-panel="design"]');
    v04.designCtrls = String(dp.querySelectorAll('input,select').length);
    v04.designNoOld = String(!dp.querySelector('#layout-header-text') && !dp.querySelector('#layout-footer-text') && !dp.querySelector('#layout-header-page') && !dp.querySelector('#doc-bg-select') && !dp.querySelector('#doc-bg-image-url') && !dp.querySelector('input[type="checkbox"]'));
    v04.designBtns = String(!!document.getElementById('btn-insert-pagenum') && !!document.getElementById('btn-doc-bg-props') && !!document.getElementById('btn-open-doc-props'));
    var pd = document.getElementById('prop-doc');
    v04.propDocFields = String(!!pd && !!pd.querySelector('#layout-header-text') && !!pd.querySelector('#layout-footer-text') && !!pd.querySelector('#doc-bg-select') && !!pd.querySelector('#doc-bg-image-url') && !!pd.querySelector('#btn-prop-insert-pagenum') && !!pd.querySelector('#theme-color-primary') && !!pd.querySelector('#btn-theme-reset'));
    // #10 插入页码块
    document.getElementById('btn-insert-pagenum').click();
    await sleep(90);
    var curDoc = HB.getDoc();
    var curSlide = curDoc.content.slides[HB.canvas.getPageIndex()];
    var pn = curSlide.blocks.filter(function (b) { return b.type === 'pagenum'; })[0];
    v04.pagenumBlock = String(!!pn && pn.layer === 'layout');
    v04.pagenumRender = (document.querySelector('.hb-block-pagenum .hb-text-inner') || {}).textContent || '';
    v04.pagenumOpt = String(!!document.getElementById('opt-pagenum') && getComputedStyle(document.getElementById('opt-pagenum')).display !== 'none' && document.getElementById('opt-pagenum-text').value.indexOf('{page}') >= 0);
    // 选中块时只显示块属性；文档级设置（页面/背景/主题）默认隐藏
    v04.blockPropsOnly = String(getComputedStyle(pd).display === 'none' && getComputedStyle(document.getElementById('prop-ctx')).display !== 'none' && getComputedStyle(document.getElementById('opt-pagenum')).display !== 'none');
    v04.pagenumPptx = 'no';
    try {
      var pm = await HB.buildPptxModel({ pages: [HB.canvas.getPageIndex()], includeNotes: false });
      var hasPn = false;
      (pm.slides || []).forEach(function (s) { (s.blocks || []).forEach(function (b) { if (b.kind === 'text' && b.paragraphs && JSON.stringify(b.paragraphs).indexOf('第 1 / 1 页') >= 0) hasPn = true; }); });
      v04.pagenumPptx = hasPn ? 'yes' : 'no';
    } catch (_) { v04.pagenumPptx = 'err'; }
    HB.editor.clearSelection();
    await sleep(70);
    // 未选中块且未从设计页触发：只显示提示，不显示页面版式/画布背景/主题配色/主题字体
    v04.propDocShown = String(getComputedStyle(pd).display === 'none' && getComputedStyle(document.getElementById('opt-pagenum')).display === 'none' && getComputedStyle(document.getElementById('block-opt-hint')).display !== 'none');
    document.getElementById('btn-open-doc-props').click();
    await sleep(90);
    v04.openDocProps = String(document.querySelector('.task-pane[data-pane="props"]').classList.contains('active') && getComputedStyle(pd).display !== 'none' && getComputedStyle(document.getElementById('prop-doc-layout')).display !== 'none' && getComputedStyle(document.getElementById('prop-doc-theme')).display !== 'none' && getComputedStyle(document.getElementById('prop-doc-bg')).display === 'none');
    document.getElementById('btn-doc-bg-props').click();
    await sleep(90);
    v04.bgDocProps = String(getComputedStyle(pd).display !== 'none' && getComputedStyle(document.getElementById('prop-doc-bg')).display !== 'none' && getComputedStyle(document.getElementById('prop-doc-layout')).display === 'none' && getComputedStyle(document.getElementById('prop-doc-theme')).display === 'none');
    document.getElementById('btn-prop-doc-close').click();
    await sleep(60);
    v04.propDocClosed = String(getComputedStyle(pd).display === 'none');
    // #3 标注窗格合并「标注规则」：单窗格 + 本页/全部范围 + 选中块特异
    v04.annotMergeOk = 'no';
    try {
      document.querySelector('.tab[data-tab="insert"]').click();
      await sleep(50);
      document.getElementById('btn-add-slide').click();
      await sleep(110);
      document.getElementById('btn-add-text').click();
      await sleep(110);
      var dA = HB.getDoc();
      var p2idx = HB.canvas.getPageIndex();
      var p2b = ((dA.content.slides[p2idx] || {}).blocks || []).find(function (b) { return b.type === 'text'; });
      HB.canvas.goto(0);
      await sleep(90);
      dA.annotations = dA.annotations || { rules: [] };
      dA.annotations.rules = [
        { id: 'rp1', target: pn.id, apply: 'data', scope: 'point', when: 'y == max(y)', do: { kind: 'marker', label: '峰值' }, enabled: true },
        { id: 'rp2', target: p2b.id, apply: 'text', match: { mode: 'wildcard', pattern: '*' }, do: { style: 'note' }, enabled: true }
      ];
      HB.editor.clearSelection();
      await sleep(50);
      document.querySelector('.rail-btn[data-pane="annot"]').click();
      await sleep(90);
      var pageTxt = document.getElementById('rule-list').textContent;
      var tabCount = document.querySelectorAll('.rail-btn').length;
      var noOldPane = !document.querySelector('.task-pane[data-pane="annot-rule"]') && !document.querySelector('.rail-btn[data-pane="annot-rule"]');
      document.getElementById('an-filter-all').click();
      await sleep(70);
      var allTxt = document.getElementById('rule-list').textContent;
      var filterAllOn = document.getElementById('an-filter-all').classList.contains('active');
      document.getElementById('an-filter-page').click();
      await sleep(70);
      var backPageTxt = document.getElementById('rule-list').textContent;
      HB.editor.selectBlock(pn.id);
      await sleep(90);
      var selTxt = document.getElementById('rule-list').textContent;
      HB.editor.clearSelection();
      await sleep(50);
      dA.annotations.rules = [];
      dA.content.slides.splice(p2idx, 1);
      HB.canvas.render();
      await sleep(40);
      var okMerge = noOldPane && tabCount === 4 && p2b &&
        pageTxt.indexOf('rp1') >= 0 && pageTxt.indexOf('rp2') < 0 &&
        filterAllOn && allTxt.indexOf('rp1') >= 0 && allTxt.indexOf('rp2') >= 0 &&
        backPageTxt.indexOf('rp1') >= 0 && backPageTxt.indexOf('rp2') < 0 &&
        selTxt.indexOf('rp1') >= 0 && selTxt.indexOf('rp2') < 0;
      v04.annotMerge = [noOldPane, tabCount, !!p2b, pageTxt.indexOf('rp1') >= 0, pageTxt.indexOf('rp2') >= 0, filterAllOn, allTxt.indexOf('rp1') >= 0, allTxt.indexOf('rp2') >= 0, backPageTxt.indexOf('rp2') >= 0, selTxt.indexOf('rp1') >= 0, selTxt.indexOf('rp2') >= 0].join(',');
      v04.annotMergeOk = String(okMerge);
    } catch (e4) { v04.annotErr = String((e4 && e4.message) || e4); }
    // #5 功能区 2 行
    document.querySelector('.tab[data-tab="start"]').click();
    await sleep(60);
    var rb = document.querySelector('.ribbon-panel[data-panel="start"] .rgroup-body');
    v04.ribbonRows = String(getComputedStyle(rb).gridTemplateRows.trim().split(/\s+/).length);
    // #5 拖放排序模型（跨组移动 + 组重排 + DOM 迁移）
    v04.dnd = 'no';
    try {
      window.__ribbonCustom.reset();
      await sleep(50);
      var dndOk = window.__ribbonCustom.moveItemTo('start', 'btn-bold', 'g1', null);
      var mAfter = window.__ribbonCustom.getModel();
      var g1Items = mAfter.groups.start[0].items.map(function (x) { return x.id; });
      var boldInG1 = g1Items.indexOf('btn-bold') === g1Items.length - 1;
      var boldDom = document.getElementById('btn-bold');
      var boldMovedDom = boldDom && boldDom.closest('.rgroup').dataset.groupId === mAfter.groups.start[0].id;
      var groupMoved = window.__ribbonCustom.moveGroupTo('start', 'g1', 'g8', false);
      var mAfter2 = window.__ribbonCustom.getModel();
      var g8idx = mAfter2.groups.start.findIndex(function (g) { return g.id === 'g8'; });
      var g1idx = mAfter2.groups.start.findIndex(function (g) { return g.id === 'g1'; });
      v04.dnd = String(!!dndOk && boldInG1 && !!boldMovedDom && !!groupMoved && g1idx === g8idx + 1) + '/' + [!!dndOk, boldInG1, !!boldMovedDom, !!groupMoved, g1idx, g8idx].join(',');
      window.__ribbonCustom.reset();
      await sleep(40);
    } catch (e2) { v04.dndErr = String((e2 && e2.message) || e2); }
    // #1 功能区编辑模式：正常态不可拖；进入编辑模式后指针拖动按钮跨组、拖动标签页重排；完成后退出
    v04.ribbonEditOk = 'no';
    try {
      var noNativeDrag = !document.querySelector('.ribbon [draggable="true"]');
      document.querySelector('.tab[data-tab="view"]').click();
      await sleep(60);
      var reb = document.getElementById('btn-ribbon-edit');
      if (!reb) throw new Error('missing btn-ribbon-edit');
      reb.click();
      await sleep(90);
      var editingOn = document.body.classList.contains('ribbon-editing') && !document.getElementById('ribbon-edit-bar').hidden && window.__ribbonCustom.isEditing();
      document.querySelector('.tab[data-tab="start"]').click();
      await sleep(70);
      // 编辑模式下点击功能区按钮不执行业务
      var nSlides0 = HB.getDoc().content.slides.length;
      document.getElementById('btn-add-slide').click();
      await sleep(70);
      var clickSuppressed = HB.getDoc().content.slides.length === nSlides0;
      function pev(type, el, x, y) {
        el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: Math.round(x), clientY: Math.round(y), pointerId: 1, pointerType: 'mouse' }));
      }
      var src = document.getElementById('btn-bold');
      var dst = document.getElementById('btn-add-text');
      var srcRect = src.getBoundingClientRect(), dstRect = dst.getBoundingClientRect();
      pev('pointerdown', src, srcRect.left + srcRect.width / 2, srcRect.top + srcRect.height / 2);
      pev('pointermove', document.body, dstRect.left + 2, dstRect.top + dstRect.height / 2);
      await sleep(40);
      pev('pointerup', document.body, dstRect.left + 2, dstRect.top + dstRect.height / 2);
      await sleep(110);
      var mDrag = window.__ribbonCustom.getModel();
      var g3 = mDrag.groups.start.find(function (g) { return g.items.some(function (x) { return x.id === 'btn-add-text'; }); });
      var g3Ids = g3 ? g3.items.map(function (x) { return x.id; }) : [];
      var itemDragOk = g3Ids[0] === 'btn-bold' && document.getElementById('btn-bold').closest('.rgroup').dataset.groupId === g3.id;
      var tabSrc = document.querySelector('.tab-row .tab[data-tab="view"]');
      var tabDst = document.querySelector('.tab-row .tab[data-tab="insert"]');
      var tsr = tabSrc.getBoundingClientRect(), tdr = tabDst.getBoundingClientRect();
      pev('pointerdown', tabSrc, tsr.left + tsr.width / 2, tsr.top + tsr.height / 2);
      pev('pointermove', document.body, tdr.left + 2, tdr.top + tdr.height / 2);
      await sleep(40);
      pev('pointerup', document.body, tdr.left + 2, tdr.top + tdr.height / 2);
      await sleep(110);
      var tabIds = window.__ribbonCustom.getModel().tabs.map(function (t) { return t.id; });
      var tabDragOk = tabIds.join(',') === 'start,view,insert,design,review,help';
      document.getElementById('btn-reb-done').click();
      await sleep(80);
      var editOff = !document.body.classList.contains('ribbon-editing') && document.getElementById('ribbon-edit-bar').hidden && !window.__ribbonCustom.isEditing();
      window.__ribbonCustom.reset();
      await sleep(60);
      document.querySelector('.tab[data-tab="start"]').click();
      await sleep(60);
      // #4 旧存档迁移：缺 review 时按默认相对位置插入；review 在 help 右侧时迁回 help 左侧
      var norm1 = window.__ribbonCustom._normalizeTabs({ tabs: [{ id: 'start' }, { id: 'insert' }, { id: 'design' }, { id: 'view' }, { id: 'help' }] });
      var norm2 = window.__ribbonCustom._normalizeTabs({ tabs: [{ id: 'start' }, { id: 'insert' }, { id: 'design' }, { id: 'view' }, { id: 'help' }, { id: 'review' }] });
      var revEl = document.querySelector('.tab-row .tab[data-tab="review"]'), helpEl = document.querySelector('.tab-row .tab[data-tab="help"]');
      var tabVisual = !!(revEl && helpEl && revEl.getBoundingClientRect().left < helpEl.getBoundingClientRect().left);
      var okEdit = noNativeDrag && editingOn && clickSuppressed && itemDragOk && tabDragOk && editOff && norm1 === 'start,insert,review,design,view,help' && norm2 === 'start,insert,design,view,review,help' && tabVisual;
      v04.ribbonEdit = [noNativeDrag, editingOn, clickSuppressed, itemDragOk, tabDragOk, editOff, norm1, norm2, tabVisual].join(',');
      v04.ribbonEditOk = String(okEdit);
    } catch (e3) { v04.ribbonEditErr = String((e3 && e3.message) || e3); }

    // ---- v0.0.4 追加 5 项：控件级自定义 / 批注气泡态 / 字体字号等宽 / 单一编辑焦点 / 行内格式 ----
    v05 = {};
    try {
      // #1 下拉框、勾选框、色块触发器全部纳入自定义模型与对话框显隐
      var v05Ids = ['text-font', 'text-size', 'text-style', 'text-color', 'text-bg', 'style-lib', 'chk-snap', 'chk-rulers', 'ruler-unit', 'theme-cards'];
      var v05AllInModel = v05Ids.every(function (id) {
        var el = document.getElementById(id);
        var node = el && el.classList.contains('cp-select-hidden') ? el._cpTrigger : el;
        return !!(node && (node.dataset.itemId === id || node.closest('[data-item-id]')?.dataset.itemId === id));
      });
      var v05Model = window.__ribbonCustom.getModel();
      var v05StartIds = (v05Model.groups.start || []).reduce(function (a, g) { return a.concat(g.items.map(function (x) { return x.id; })); }, []);
      var v05ViewIds = (v05Model.groups.view || []).reduce(function (a, g) { return a.concat(g.items.map(function (x) { return x.id; })); }, []);
      var v05InModel = ['text-font', 'text-size', 'text-color', 'text-bg'].every(function (id) { return v05StartIds.indexOf(id) >= 0; })
        && ['chk-snap', 'chk-rulers', 'ruler-unit'].every(function (id) { return v05ViewIds.indexOf(id) >= 0; });
      // 对话框显隐勾选
      window.__ribbonCustom.open();
      await sleep(40);
      var v05Cb = document.querySelector('[data-rc-item-vis="text-font"]');
      if (v05Cb) { v05Cb.checked = false; v05Cb.dispatchEvent(new Event('change', { bubbles: true })); }
      await sleep(40);
      var v05HideOk = !!(v05Cb && getComputedStyle(document.getElementById('text-font')).display === 'none');
      v05Cb = document.querySelector('[data-rc-item-vis="text-font"]');
      if (v05Cb) { v05Cb.checked = true; v05Cb.dispatchEvent(new Event('change', { bubbles: true })); }
      await sleep(40);
      var v05ShowOk = !!(v05Cb && getComputedStyle(document.getElementById('text-font')).display !== 'none');
      window.__ribbonCustom.close();
      // 编辑模式拖放下拉框
      document.querySelector('.tab[data-tab="view"]').click();
      await sleep(40);
      document.getElementById('btn-ribbon-edit').click();
      await sleep(60);
      document.querySelector('.tab[data-tab="start"]').click();
      await sleep(60);
      function v05Pev(type, el, x, y) {
        el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: Math.round(x), clientY: Math.round(y), pointerId: 7, pointerType: 'mouse' }));
      }
      var v05Src = document.getElementById('text-size'), v05Dst = document.getElementById('text-font');
      var v05Sr = v05Src.getBoundingClientRect(), v05Dr = v05Dst.getBoundingClientRect();
      v05Pev('pointerdown', v05Src, v05Sr.left + v05Sr.width / 2, v05Sr.top + v05Sr.height / 2);
      v05Pev('pointermove', document.body, v05Dr.left + 2, v05Dr.top + v05Dr.height / 2);
      await sleep(30);
      v05Pev('pointerup', document.body, v05Dr.left + 2, v05Dr.top + v05Dr.height / 2);
      await sleep(90);
      var v05M2 = window.__ribbonCustom.getModel();
      var v05G = (v05M2.groups.start || []).find(function (g) { return g.items.some(function (x) { return x.id === 'text-size'; }); });
      var v05IdxSize = v05G ? v05G.items.findIndex(function (x) { return x.id === 'text-size'; }) : -1;
      var v05IdxFont = v05G ? v05G.items.findIndex(function (x) { return x.id === 'text-font'; }) : -1;
      var v05SelectDragOk = v05IdxSize >= 0 && v05IdxFont >= 0 && v05IdxSize < v05IdxFont;
      document.getElementById('btn-reb-done').click();
      await sleep(50);
      window.__ribbonCustom.reset();
      await sleep(50);
      v05.controls = String(v05AllInModel && v05InModel && v05HideOk && v05ShowOk && v05SelectDragOk);

      // #2 批注气泡按钮按下 / 抬起视觉态
      var v05Bubble = document.getElementById('btn-toggle-comment-bubbles');
      var v05BubbleBg = getComputedStyle(v05Bubble).backgroundColor;
      var v05BubbleOn = v05Bubble.classList.contains('active') && v05Bubble.getAttribute('aria-pressed') === 'true' && v05BubbleBg !== 'rgba(0, 0, 0, 0)' && v05BubbleBg !== 'transparent';
      v05Bubble.click();
      await sleep(40);
      var v05BubbleOff = !v05Bubble.classList.contains('active') && v05Bubble.getAttribute('aria-pressed') === 'false' && document.body.classList.contains('comments-hidden');
      v05Bubble.click();
      await sleep(40);
      v05.bubble = String(v05BubbleOn && v05BubbleOff && v05Bubble.classList.contains('active') && !document.body.classList.contains('comments-hidden'));

      // #3 字体与字号选择框等宽
      var v05Fw = getComputedStyle(document.getElementById('text-font')).width;
      var v05Sw = getComputedStyle(document.getElementById('text-size')).width;
      v05.widths = v05Fw + '/' + v05Sw;
      v05.sameWidth = String(parseFloat(v05Fw) > 0 && v05Fw === v05Sw);

      // #4 单一就地编辑焦点 + I 型光标
      var v05Sl = HB.canvas.currentSlide();
      var v05Texts = v05Sl.blocks.filter(function (b) { return b.type === 'text' && !b.locked; });
      if (v05Texts.length < 2) {
        v05Sl.blocks.push({ id: 'v05t2', type: 'text', layer: 'layout', rect: { x: 0.1, y: 0.1, w: 0.4, h: 0.1 }, content: { text: '第二块', style: 'body' } });
        HB.canvas.render();
        v05Texts = v05Sl.blocks.filter(function (b) { return b.type === 'text' && !b.locked; });
      }
      var v05A = v05Texts[0], v05B = v05Texts[1];
      HB.editor.selectBlock(v05A.id);
      HB.editor.editBlock(v05A.id);
      await sleep(30);
      var v05InnerB = document.querySelector('[data-block-id="' + v05B.id + '"] .hb-text-inner');
      v05InnerB.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await sleep(40);
      var v05Editables = document.querySelectorAll('.hb-text-inner[contenteditable="true"]');
      var v05EdCursor = v05Editables.length ? getComputedStyle(v05Editables[0]).cursor : '';
      v05.focus = String(v05Editables.length === 1 && v05Editables[0] === v05InnerB && v05EdCursor === 'text' && HB.editor.isEditing());
      HB.editor.finishEditing();
      await sleep(30);

      // #5 选中部分文字后改色 / 字体 / 字号 / 加粗（run 级，不整块变色）
      var v05T = v05A;
      v05T.content = { text: 'ABCDEFGH', style: 'body' };
      HB.canvas.render();
      async function v05SelectAndBlur(id, s0, e0) {
        HB.editor.selectBlock(id);
        HB.editor.editBlock(id);
        await sleep(20);
        var inner = document.querySelector('[data-block-id="' + id + '"] .hb-text-inner');
        var walker = document.createTreeWalker(inner, NodeFilter.SHOW_TEXT);
        var nodes = [], n;
        while ((n = walker.nextNode())) nodes.push(n);
        var pos = 0, sn = null, so = 0, en = null, eo = 0;
        for (var i = 0; i < nodes.length; i++) {
          var len = nodes[i].nodeValue.length;
          if (!sn && s0 <= pos + len) { sn = nodes[i]; so = Math.max(0, s0 - pos); }
          if (e0 <= pos + len) { en = nodes[i]; eo = Math.max(0, e0 - pos); break; }
          pos += len;
        }
        if (!sn || !en) return false;
        var rr = document.createRange();
        rr.setStart(sn, so); rr.setEnd(en, eo);
        var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(rr);
        inner.blur();
        if (inner.isContentEditable) inner.dispatchEvent(new FocusEvent('blur'));
        await sleep(20);
        return true;
      }
      function v05Runs() {
        var b = HB.getDoc().content.slides[HB.canvas.getPageIndex()].blocks.find(function (x) { return x.id === v05T.id; });
        return (b && b.content && b.content.runs) || [];
      }
      await v05SelectAndBlur(v05T.id, 1, 3);
      var v05ColorSel = document.getElementById('text-color');
      v05ColorSel.value = 'primary';
      v05ColorSel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(40);
      var v05R1 = v05Runs();
      var v05ColorOk = v05R1.length === 3 && v05R1[0].t === 'A' && !v05R1[0].m && v05R1[1].t === 'BC' && v05R1[1].m && v05R1[1].m.color === 'primary' && v05R1[2].t === 'DEFGH' && !v05R1[2].m;
      await v05SelectAndBlur(v05T.id, 3, 5);
      var v05FontSel = document.getElementById('text-font');
      v05FontSel.value = 'SimSun';
      v05FontSel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(40);
      var v05R2 = v05Runs();
      var v05FontOk = v05R2.some(function (r) { return r.t === 'DE' && r.m && r.m.font === 'SimSun'; }) && v05R2.some(function (r) { return r.t === 'BC' && r.m && r.m.color === 'primary'; });
      await v05SelectAndBlur(v05T.id, 6, 8);
      var v05SizeSel = document.getElementById('text-size');
      v05SizeSel.value = '24';
      v05SizeSel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(40);
      var v05R3 = v05Runs();
      var v05SizeOk = v05R3.some(function (r) { return r.t === 'GH' && r.m && r.m.size === 48; });
      await v05SelectAndBlur(v05T.id, 0, 1);
      document.getElementById('btn-bold').click();
      await sleep(40);
      var v05R4 = v05Runs();
      var v05BoldOk = v05R4.some(function (r) { return r.t === 'A' && r.m && r.m.b === true; });
      v05.inline = String(v05ColorOk && v05FontOk && v05SizeOk && v05BoldOk);
      v05.inlineDetail = [v05ColorOk, v05FontOk, v05SizeOk, v05BoldOk].join(',');
    } catch (e4) { v05.err = String((e4 && e4.stack) || e4); }

    // ---- 追加：Escape 让位 / 色板布局 / 段落符号缩进 / 公式 ----
    try {
      // #1 色板：自动 / 主题颜色 / 标准色 / 其他颜色 / 取色器
      var v08Trig = document.getElementById('text-color')._cpTrigger;
      v08Trig.click();
      await sleep(50);
      var v08Pop = document.querySelector('.cp-pop.open');
      var v08Grid = v08Pop && v08Pop.querySelector('.cp-grid');
      var v08Std = v08Pop && v08Pop.querySelector('.cp-standard');
      v08.palette = String(!!v08Pop && !!v08Pop.querySelector('.cp-auto-row') &&
        !!v08Grid && v08Grid.querySelectorAll('.cp-chip').length === 60 &&
        getComputedStyle(v08Grid).gridAutoFlow.indexOf('column') >= 0 &&
        !!v08Std && v08Std.querySelectorAll('.cp-chip').length === 10 &&
        !!v08Pop.querySelector('.cp-more') && !!v08Pop.querySelector('.cp-eyedropper'));
      var v08StdRed = v08Std && v08Std.querySelector('[data-hex="#FF0000"]');
      if (v08StdRed) v08StdRed.click();
      await sleep(50);
      v08.palettePick = String(document.getElementById('text-color').value === '#FF0000');
      document.body.click();
      await sleep(20);

      // 旧存档迁移：新增控件应插回用户手动布局的对应位置，而非组尾
      var v08OldSaved = JSON.parse(JSON.stringify(window.__ribbonCustom.defaultLayout));
      var v08NewIds = ['btn-bullet', 'btn-number', 'btn-indent-dec', 'btn-indent-inc', 'btn-insert-formula'];
      ['start', 'insert'].forEach(function (t) {
        (v08OldSaved.groups[t] || []).forEach(function (g) {
          g.items = g.items.filter(function (i) { return v08NewIds.indexOf(i.id) < 0; });
        });
      });
      var v08StartItems = window.__ribbonCustom._normalizeGroupItems(v08OldSaved, 'start', 'g6');
      var v08InsertItems = window.__ribbonCustom._normalizeGroupItems(v08OldSaved, 'insert', 'g2');
      v08.migrate = String(v08StartItems.indexOf('btn-bullet,btn-number,btn-indent-dec,btn-indent-inc,btn-align-left') >= 0 &&
        v08InsertItems.indexOf('btn-add-refs,btn-insert-formula') >= 0);
      // #2 查找面板 Escape 让位给文本编辑
      document.querySelector('.left-tab[data-left="find"]').click();
      await sleep(60);
      var v08PT = HB.getDoc().content.slides[HB.canvas.getPageIndex()].blocks.find(function (b) { return b.type === 'text' && !b.locked && !b.content?.formula; });
      if (v08PT) {
          HB.editor.selectBlock(v08PT.id);
        HB.editor.editBlock(v08PT.id);
          await sleep(30);
        var v08Inner = document.querySelector('[data-block-id="' + v08PT.id + '"] .hb-text-inner');
        var v08Fr = document.getElementById('find-replace-dialog');
        var v08OpenBefore = !!v08Inner && !!v08Inner.isContentEditable && !v08Fr.hidden;
          if (v08Inner) v08Inner.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          await sleep(40);
          var v08Yield = v08OpenBefore && !v08Inner.isContentEditable && !v08Fr.hidden;
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await sleep(40);
          v08.escape = String(v08Yield && v08Fr.hidden);
      }
      document.getElementById('btn-find-close')?.click();
      document.querySelector('.left-tab[data-left="slides"]').click();
      await sleep(30);

      // #3 项目符号 / 数字编号 / 左右缩进
      var v08Slide = HB.canvas.currentSlide();
      v08Slide.blocks.push({ id: 'v08para', type: 'text', layer: 'layout', rect: { x: 0.1, y: 0.55, w: 0.5, h: 0.1 }, content: { text: '段落测试', style: 'body' } });
      HB.canvas.render();
      HB.editor.selectBlock('v08para');
      await sleep(40);
      function v08Block() { return HB.getDoc().content.slides[HB.canvas.getPageIndex()].blocks.find(function (b) { return b.id === 'v08para'; }); }
      function v08InnerEl() { return document.querySelector('[data-block-id="v08para"] .hb-text-inner'); }
      document.getElementById('btn-bullet').click();
      await sleep(40);
      var v08Bullet = v08Block().content.list === 'bullet' && v08InnerEl().dataset.list === 'bullet';
      document.getElementById('btn-indent-inc').click();
      await sleep(40);
      var v08Inc = v08Block().content.indent === 1 && v08InnerEl().style.getPropertyValue('--hb-indent-px') === '22px';
      document.getElementById('btn-indent-dec').click();
      await sleep(40);
      var v08Dec = !v08Block().content.indent;
      document.getElementById('btn-number').click();
      await sleep(40);
      var v08Number = v08Block().content.list === 'number' && v08InnerEl().dataset.list === 'number' && Number(v08InnerEl().dataset.listNo) >= 1;
      document.getElementById('btn-bullet').click();
      await sleep(40);
      var v08Switch = v08Block().content.list === 'bullet';
      document.getElementById('btn-bullet').click();
      await sleep(40);
      v08.paragraph = String(v08Bullet && v08Inc && v08Dec && v08Number && v08Switch && !v08Block().content.list);

      // #4 插入公式（含 \frac / ^ 渲染）与双击重开
      document.getElementById('btn-insert-formula').click();
      await sleep(40);
      var v08Dlg = document.getElementById('formula-dialog');
      var v08Opened = !v08Dlg.hidden;
      var v08Input = document.getElementById('formula-input');
      v08Input.value = '\\frac{a}{b}+x^2';
      v08Input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(30);
      var v08Preview = !!document.querySelector('#formula-preview .hb-formula-frac') && !!document.querySelector('#formula-preview .hb-formula-sup');
      document.getElementById('btn-formula-confirm').click();
      await sleep(60);
      var v08Fbs = HB.getDoc().content.slides[HB.canvas.getPageIndex()].blocks.filter(function (b) { return b.content && b.content.formula; });
      var v08Fb = v08Fbs[v08Fbs.length - 1];
      var v08FE = v08Fb && document.querySelector('[data-block-id="' + v08Fb.id + '"] .hb-formula');
      var v08Inserted = v08Fb && v08Fb.content.formula === '\\frac{a}{b}+x^2' && !!v08FE && !!v08FE.querySelector('.hb-formula-frac') && v08Dlg.hidden;
      if (v08FE) {
        v08FE.closest('.hb-block').querySelector('.hb-text-inner').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await sleep(40);
      }
      var v08Reopen = !v08Dlg.hidden && document.getElementById('formula-input').value === '\\frac{a}{b}+x^2';
      document.getElementById('btn-formula-cancel').click();
      v08.formula = String(v08Opened && v08Preview && v08Inserted && v08Reopen);
    } catch (e5) { v08.err = String((e5 && e5.stack) || e5); }

    // ---- v09：颜色/底色按钮变体、色板 10 列纵深、列表间距、块内编号、清除选中文字格式 ----
    try {
      // #1 文字颜色/底色按钮：A/荧光笔图标 + 色条 + 下拉箭头，选色后色条同步
      var v09ColorTrig = document.getElementById('text-color')._cpTrigger;
      var v09BgTrig = document.getElementById('text-bg')._cpTrigger;
      var v09ColorBar = v09ColorTrig && v09ColorTrig.querySelector('.cp-trigger-bar');
      var v09BgBar = v09BgTrig && v09BgTrig.querySelector('.cp-trigger-bar');
      var v09BtnIcons = !!(v09ColorTrig && v09ColorTrig.dataset.variant === 'text' && v09ColorTrig.querySelector('.cp-trigger-a') &&
        v09BgTrig && v09BgTrig.dataset.variant === 'bg' && v09BgTrig.querySelector('svg') && v09ColorBar && v09BgBar);
      var v09Block = HB.getDoc().content.slides[HB.canvas.getPageIndex()].blocks.find(function (b) { return b.type === 'text' && !b.locked && !b.content?.formula; });
      HB.editor.selectBlock(v09Block.id);
      var v09ColorSel = document.getElementById('text-color');
      v09ColorSel.value = 'primary'; v09ColorSel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(40);
      var v09BarSync = getComputedStyle(v09ColorBar).backgroundColor === 'rgb(180, 55, 42)';
      v09.buttons = String(v09BtnIcons && v09BarSync);

      // #5 色板：Office 10 列 × 6 行，列向排列、每列=一种标准色及其浅/深色阶
      v09ColorTrig.click();
      await sleep(50);
      var v09Pop = document.querySelector('.cp-pop.open');
      var v09Grid = v09Pop && v09Pop.querySelector('.cp-grid');
      var v09Cs = v09Grid ? getComputedStyle(v09Grid) : null;
      var v09Chips = v09Grid ? Array.from(v09Grid.querySelectorAll('.cp-chip')) : [];
      var v09TopCols = ['#FFFFFF', '#000000', '#E7E6E6', '#44546A', '#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47'];
      v09.paletteCols = String(!!v09Grid && v09Chips.length === 60 && v09Cs.gridAutoFlow.indexOf('column') >= 0 &&
        v09Chips.filter(function (c, i) { return i % 6 === 0; }).map(function (c) { return c.dataset.hex; }).join(',') === v09TopCols.join(',') &&
        !!v09Grid.querySelector('[data-hex="#DAE3F3"]') && !!v09Grid.querySelector('[data-hex="#843C0B"]'));
      document.body.click();
      await sleep(20);

      // #2/#3 列表按行渲染、间距可调、每个文本块独立计数（不跨块）
      var v09Slide = HB.canvas.currentSlide();
      v09Slide.blocks.push({ id: 'v09list', type: 'text', layer: 'layout', rect: { x: 0.1, y: 0.55, w: 0.5, h: 0.2 }, content: { text: '第一项\n第二项\n第三项', style: 'body' } });
      v09Slide.blocks.push({ id: 'v09list2', type: 'text', layer: 'layout', rect: { x: 0.1, y: 0.75, w: 0.5, h: 0.1 }, content: { text: '另一块', style: 'body' } });
      HB.canvas.render();
      HB.editor.selectBlock('v09list');
      await sleep(40);
      document.getElementById('btn-number').click();
      await sleep(40);
      function v09B(id) { return HB.getDoc().content.slides[HB.canvas.getPageIndex()].blocks.find(function (b) { return b.id === id; }); }
      function v09Inner(id) { return document.querySelector('[data-block-id="' + id + '"] .hb-text-inner'); }
      var v09Lines = v09Inner('v09list').querySelectorAll('.hb-list-line');
      var v09Markers = v09Inner('v09list').querySelectorAll('.hb-list-marker');
      var v09GapInp = document.getElementById('opt-list-gap');
      v09GapInp.value = '16'; v09GapInp.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(40);
      var v09GapSaved = v09B('v09list').content.listGap === 16 && v09Inner('v09list').style.getPropertyValue('--hb-list-gap') === '16px';
      var v09LineGap = getComputedStyle(v09Inner('v09list').querySelector('.hb-list-line')).columnGap;
      HB.editor.selectBlock('v09list2');
      await sleep(30);
      document.getElementById('btn-number').click();
      await sleep(40);
      var v09OwnCounter = getComputedStyle(v09Inner('v09list')).counterReset.indexOf('hb-list-no') >= 0 &&
        getComputedStyle(v09Inner('v09list2')).counterReset.indexOf('hb-list-no') >= 0 &&
        v09Inner('v09list2').querySelectorAll('.hb-list-line').length === 1;
      HB.editor.selectBlock('v09list');
      HB.editor.editBlock('v09list');
      await sleep(30);
      var v09EditInner = v09Inner('v09list');
      v09EditInner.blur();
      v09EditInner.dispatchEvent(new Event('blur'));
      await sleep(40);
      var v09EditOk = v09B('v09list').content.text === '第一项\n第二项\n第三项' &&
        v09Inner('v09list').querySelectorAll('.hb-list-line').length === 3;
      v09.list = String(v09B('v09list').content.list === 'number' && v09Lines.length === 3 && v09Markers.length === 3 &&
        v09GapSaved && v09LineGap === '16px' && v09OwnCounter && v09EditOk);

      // #4 清除行内格式：只清选中文字的格式（保留文字），整段清除也不丢内容
      v09Slide.blocks.push({ id: 'v09clear', type: 'text', layer: 'layout', rect: { x: 0.1, y: 0.88, w: 0.5, h: 0.08 }, content: { text: 'ABCDEF', runs: [{ t: 'ABCDEF', m: { b: true } }] } });
      HB.canvas.render();
      HB.editor.selectBlock('v09clear');
      HB.editor.editBlock('v09clear');
      await sleep(30);
      var v09CI = v09Inner('v09clear');
      var v09Walker = document.createTreeWalker(v09CI, NodeFilter.SHOW_TEXT);
      var v09Nodes = [], vn;
      while ((vn = v09Walker.nextNode())) v09Nodes.push(vn);
      var v09Sel = window.getSelection();
      v09Sel.removeAllRanges();
      var v09Rng = document.createRange();
      v09Rng.setStart(v09Nodes[0], 2); v09Rng.setEnd(v09Nodes[0], 4);
      v09Sel.addRange(v09Rng);
      document.getElementById('mini-clear').click();
      await sleep(40);
      var v09R1 = v09B('v09clear').content.runs || [];
      var v09Partial = v09B('v09clear').content.text === 'ABCDEF' && v09R1.length === 3 &&
        v09R1[0].t === 'AB' && v09R1[0].m && v09R1[0].m.b === true &&
        v09R1[1].t === 'CD' && !v09R1[1].m &&
        v09R1[2].t === 'EF' && v09R1[2].m && v09R1[2].m.b === true;
      var v09CI2 = v09Inner('v09clear');
      v09Sel = window.getSelection();
      v09Sel.removeAllRanges();
      var v09All = document.createRange();
      v09All.selectNodeContents(v09CI2);
      v09Sel.addRange(v09All);
      document.getElementById('mini-clear').click();
      await sleep(40);
      var v09Runs2 = v09B('v09clear').content.runs || [];
      v09.clear = String(v09Partial && v09B('v09clear').content.text === 'ABCDEF' && v09Runs2.length === 0);
      HB.editor.finishEditing();
    } catch (e6) { v09.err = String((e6 && e6.stack) || e6); }
  } catch (e) {
    v04.error = String((e && e.stack) || e);
  }
  r.setAttribute('data-r', [
    'v04NewDoc:' + v04.newDoc,
    'v04LeftLabel:' + v04.leftLabel,
    'v04FindShown:' + v04.findShown,
    'v04FindLeft:' + v04.findLeft,
    'v04FmtModel:' + v04.fmtModel,
    'v04FmtDom:' + v04.fmtDom,
    'v04SizeInc:' + v04.sizeInc,
    'v04SizeBack:' + v04.sizeBack,
    'v04FmtActive:' + v04.fmtActive,
    'v04PinFont:' + v04.pinFont,
    'v04ImgMenu:' + v04.imgMenu,
    'v04NoImportRibbon:' + v04.noImportRibbon,
    'v04ImgMenuClosed:' + v04.imgMenuClosed,
    'v04DesignCtrls:' + v04.designCtrls,
    'v04DesignNoOld:' + v04.designNoOld,
    'v04DesignBtns:' + v04.designBtns,
    'v04PropDocFields:' + v04.propDocFields,
    'v04PagenumBlock:' + v04.pagenumBlock,
    'v04PagenumRender:' + v04.pagenumRender,
    'v04PagenumOpt:' + v04.pagenumOpt,
    'v04PagenumPptx:' + v04.pagenumPptx,
    'v04BlockPropsOnly:' + v04.blockPropsOnly,
    'v04PropDocShown:' + v04.propDocShown,
    'v04OpenDocProps:' + v04.openDocProps,
    'v04BgDocProps:' + v04.bgDocProps,
    'v04PropDocClosed:' + v04.propDocClosed,
    'v04RibbonRows:' + v04.ribbonRows,
    'v04Dnd:' + v04.dnd,
    'v04AnnotMergeOk:' + v04.annotMergeOk,
    'v04AnnotMerge:' + (v04.annotMerge || ''),
    'v04RibbonEditOk:' + v04.ribbonEditOk,
    'v04RibbonEdit:' + (v04.ribbonEdit || ''),
    'v04Err:' + (v04.error || v04.dndErr || v04.annotErr || v04.ribbonEditErr || 'none'),
    'v06DefaultMatch:' + v06.defaultMatch,
    'v06DefaultTabOrder:' + v06.defaultTabOrder,
    'v05Controls:' + v05.controls,
    'v05Bubble:' + v05.bubble,
    'v05SameWidth:' + v05.sameWidth,
    'v05Widths:' + v05.widths,
    'v05Focus:' + v05.focus,
    'v05Inline:' + v05.inline,
    'v05InlineDetail:' + (v05.inlineDetail || ''),
    'v05Err:' + (v05.err || 'none'),
    'v08Palette:' + v08.palette,
    'v08PalettePick:' + v08.palettePick,
    'v08Migrate:' + v08.migrate,
    'v08Escape:' + v08.escape,
    'v08Paragraph:' + v08.paragraph,
    'v08Formula:' + v08.formula,
    'v08Err:' + (v08.err || 'none'),
    'v09Buttons:' + v09.buttons,
    'v09PaletteCols:' + v09.paletteCols,
    'v09List:' + v09.list,
    'v09ListGap:' + v09LineGap,
    'v09Clear:' + v09.clear,
    'v09Err:' + (v09.err || 'none'),
    'w8Script:' + w8.script,
    'v030ScanRisk:' + w8.scanRisk,
    'w8Detail:' + w8.detail,
    'w8Pdf:' + w8.pdf,
    'w8PdfDetail:' + w8.pdfDetail,
    'w6A4:' + w6.a4,
    'w6Print:' + w6.print,
    'w6Export:' + w6.export,
    'w6Hidden:' + w6.hidden,
    'w6Browse:' + w6.browse,
    'w6Anim:' + w6.anim,
    'w6Trans:' + w6.trans,
    'w6Links:' + w6.links,
    'w6Auto:' + w6.auto,
    'w6Reh:' + w6.rehearsal,
    'w6Closed:' + w6.closed,
    'w5Chart:' + w5.chart,
    'v030InlineChart:' + w5.inlineChart,
    'w5Table:' + w5.table,
    'w5Inline:' + w5.inline,
    'w4Theme:' + w4.theme,
    'w4Export:' + w4.export,
    'w4Reset:' + w4.reset,
    'w4Style:' + w4.style,
    'w4DefNew:' + w4.defNew,
    'w4Painter:' + w4.painter,
    'w4Find:' + w4.find,
    'w4FindRich:' + w4.findRich,
    'w4Guides:' + w4.guides,
    'w4Ruler:' + w4.ruler,
    'w4Hide:' + w4.hide,
    'w4HideDetail:' + w4.hideDetail,
    'p0Opened:' + p0.opened,
    'p0Inherit:' + p0.inherit,
    'p0RunsDom:' + p0.runsDom,
    'p0Inline:' + p0.inline,
    'p0RunSaved:' + p0.runSaved,
    'p0Change:' + p0.change,
    'p0MasterEnter:' + p0.masterEnter,
    'p0MasterEdit:' + p0.masterEdit,
    'p0Shape:' + p0.shape,
    'p0RotateHandle:' + p0.rotateHandle,
    'p0Ungroup:' + p0.ungroup,
    'p0Group:' + p0.group,
    'p0CropMode:' + p0.cropMode,
    'p0CropSaved:' + p0.cropSaved,
    'p0Export:' + p0.export,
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
    'chartBlock:' + legacyChartBlock,
    'chartImg:' + legacyChartImg,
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
    'p7aGutterLive:' + p7a.gutterLive,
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
    'u1PaneMergedRail:' + u1.paneMergedRail,
    'u1PaneScript:' + u1.paneScript,
    'u1PaneCollapsed:' + u1.paneCollapsed,
    'u1PaneProps:' + u1.paneProps,
    'u1V030TabAddFollows:' + u1.v030TabAddFollows,
    'u1V030RibbonWrap:' + u1.v030RibbonWrap,
    'u1V030StructPane:' + u1.v030StructPane,
    'u1V51StructClosed:' + u1.v51StructClosed,
    'u1V51Tabs:' + u1.v51Tabs,
    'u1V030HistPane:' + u1.v030HistPane,
    'u1V030HistAlt7:' + u1.v030HistAlt7,
    'u1V030MasterBarTop:' + u1.v030MasterBarTop,
    'u1V030ScriptFloat:' + u1.v030ScriptFloat,
    'u1V030ImagePaste:' + u1.v030ImagePaste,
    'u1X13MasterInRibbon:' + u1.x13MasterInRibbon,
    'u1X13FocusExitId:' + u1.x13FocusExitId,
    'u1X13ReviewPane:' + u1.x13ReviewPane,
    'u1X13ColorPickers:' + u1.x13ColorPickers,
    'u1X13PaneCtx:' + u1.x13PaneCtx,
    'u1X13SourceControls:' + u1.x13SourceControls,
    'u1X13SetTabs:' + u1.x13SetTabs,
    'u1X13SettingsOpen:' + u1.x13SettingsOpen,
    'u1X13SetFontPage:' + u1.x13SetFontPage,
    'u1X13SettingsClosed:' + u1.x13SettingsClosed,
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
    'u2HistItemCount:' + u2.histItemCount,
    'u2HistBtnExists:' + u2.histBtnExists,
    'u2HistUndoJump:' + u2.histUndoJump,
    'u2HistRedoJump:' + u2.histRedoJump,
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
    'v030ApplySwitch:' + u3.v030ApplySwitch,
    'v030TextRule:' + u3.v030TextRule,
    'v030RegexMiss:' + u3.v030RegexMiss,
    'v030ImageRule:' + u3.v030ImageRule,
    'v030LayerOrder:' + u3.v030LayerOrder,
    'u3TableErrKeep:' + u3.tableErrKeep,
    'u3TableErrRecover:' + u3.tableErrRecover,
    'u3ExportTable:' + u3.exportTable,
    'u3ExportTitle:' + u3.exportTitle,
    'u3SrcRefresh:' + u3.srcRefresh,
    'u3SrcSnapshot:' + u3.srcSnapshot,
    'u3SrcWatch:' + u3.srcWatch,
    'u3SrcSnapshotRefresh:' + u3.srcSnapshotRefresh,
    'v030MgrTitle:' + u3.v030MgrTitle,
    'v030Outputs:' + u3.v030Outputs,
    'v030Locate:' + u3.v030Locate,
    'v030ScriptList:' + u3.v030ScriptList,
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
    'u5SpeakerOn:' + u5.speakerOn,
    // ---- U6 ----
    'u6Open:' + u6.open,
    'u6InputFocus:' + u6.inputFocus,
    'u6ItemCount:' + u6.itemCount,
    'u6HasCats:' + u6.hasCats,
    'u6CmdCount:' + u6.cmdCount,
    'u6Kinds:' + u6.kinds,
    'u6Pinyin:' + u6.pinyin,

    'u6Pinyin2:' + u6.pinyin2,
    'u6PageHit:' + u6.pageHit,
    'u6PageJump:' + u6.pageJump,
    'u6ClosedByExec:' + u6.closedByExec,
    'u6TabCat:' + u6.tabCat,
    'u6TabCatBack:' + u6.tabCatBack,
    'u6BlockHit:' + u6.blockHit,
    'u6BlockSelect:' + u6.blockSelect,
    'u6A11yLabel:' + u6.a11yLabel,
    'u6A11yRole:' + u6.a11yRole,
    'u6SrStatus:' + u6.srStatus,
    'u6EmptyShown:' + u6.emptyShown,
    'u6EscClosed:' + u6.escClosed,
    'u6ScOpen:' + u6.scOpen,
    'u6ScGroups:' + u6.scGroups,
    'u6ScRows:' + u6.scRows,
    'u6ScClosed:' + u6.scClosed,
    'u6RibbonCollapsed:' + u6.ribbonCollapsed,
    'u6RibbonRestored:' + u6.ribbonRestored,
    'u6PaneAnnot:' + u6.paneAnnot,
    'u6PaneProps:' + u6.paneProps,
    'u6FocusOn:' + u6.focusOn,
    'u6FocusCanvasKept:' + u6.focusCanvasKept,
    'u6FocusOff:' + u6.focusOff,
    'u6RulerOn:' + u6.rulerOn,
    'u6RulerTicks:' + u6.rulerTicks,
    'u6RulerMajor:' + u6.rulerMajor,
    'u6RulerLabels:' + u6.rulerLabels,
    'u6RulerPos:' + u6.rulerPos,
    'u6RulerSaved:' + u6.rulerSaved,
    'u6RulerOff:' + u6.rulerOff,
    'u6GridOn:' + u6.gridOn,
    'u6GridOff:' + u6.gridOff,
    'u6ToastCount:' + u6.toastCount,
    'u6ToastRole:' + u6.toastRole,
    'u6ToastAction:' + u6.toastAction,
    'u6ToastCleared:' + u6.toastCleared,
    'u6SaveBanner:' + u6.saveBanner,
    'u6BannerSingle:' + u6.bannerSingle,
    'u6BannerRemoved:' + u6.bannerRemoved,
    'u6TickSaved:' + u6.tickSaved,
    'u6TickCalls:' + u6.tickCalls,
    'u6TickDoc:' + u6.tickDoc,
    'u6TickOff:' + u6.tickOff,
    'u6RecBanner:' + u6.recBanner,
    'u6RecRestored:' + u6.recRestored,
    'u6RecDirty:' + u6.recDirty,
    'u6RecHash:' + u6.recHash,
    'u6RecBannerGone:' + u6.recBannerGone,
    'u6RecDiscard:' + u6.recDiscard,
    'u6SaveOk:' + u6.saveOk,
    'u6SaveToast:' + u6.saveToast,
    'u6SaveDiscard:' + u6.saveDiscard,
    'u6TbOn:' + u6.tbOn,
    'u6TbInvoke:' + u6.tbInvoke,
    'u6TbWinCalls:' + u6.tbWinCalls,
    'u6TbSaved:' + u6.tbSaved,
    'u6TbFail:' + u6.tbFail,
    'u6Virtual:' + u6.virtual,
    'u6VirtualTail:' + u6.virtualTail,
    // ---- U7 ----
    'u7Opened:' + u7.opened,
    'u7PaneRefs:' + u7.paneRefs,
    'u7Empty:' + u7.empty,
    'u7RawEmpty:' + u7.rawEmpty,
    'u7SyncOk:' + u7.syncOk,
    'u7SyncToast:' + u7.syncToast,
    'u7Sups:' + u7.sups,
    'u7MissingText:' + u7.missingText,
    'u7RawKept:' + u7.rawKept,
    'u7AutoRefs:' + u7.autoRefs,
    'u7RefJ:' + u7.refJ,
    'u7RefC:' + u7.refC,
    'u7RefM:' + u7.refM,
    'u7AutoReadonly:' + u7.autoReadonly,
    'u7ListCount:' + u7.listCount,
    'u7ListCited:' + u7.listCited,
    'u7ListBadges:' + u7.listBadges,
    'u7ListYear:' + u7.listYear,
    'u7Search:' + u7.search,
    'u7MissingList:' + u7.missingList,
    'u7MissingLocate:' + u7.missingLocate,
    'u7CopyKey:' + u7.copyKey,
    'u7CtxOpen:' + u7.ctxOpen,
    'u7CopyEntry:' + u7.copyEntry,
    'u7JsonDlg:' + u7.jsonDlg,
    'u7Insert:' + u7.insert,
    'u7InsertNoBlock:' + u7.insertNoBlock,
    'u7EditRaw:' + u7.editRaw,
    'u7EditCommit:' + u7.editCommit,
    'u7Saved:' + u7.saved,
    'u7Pptx:' + u7.pptx,
    'u7Zotero:' + u7.zotero,
    'u7ImpPptx:' + u7.impPptx,
    'u7ImpOpen:' + u7.impOpen,
    'u7ImpCancel:' + u7.impCancel,
    'u7ImpDocx:' + u7.impDocx,
    'u7ImpDiscard:' + u7.impDiscard,
    'u7ImpFail:' + u7.impFail,
    'u7WelcomeDocx:' + u7.welcomeDocx,
    // ---- V5.1 ----
    'v51CodeOpen:' + v51.codeOpen,
    'v51PresetOpts:' + v51.presetOpts,
    'v51PresetBound:' + v51.presetBound,
    'v51Form:' + v51.form,
    'v51PathPh:' + v51.pathPh,
    'v51RunErr:' + v51.runErr,
    'v51RunOk:' + v51.runOk,
    'v51InputDlg:' + v51.inputDlg,
    'v51BubbleShown:' + v51.bubbleShown,
    'v51BubbleToggle:' + v51.bubbleToggle,
    'v51BubbleClick:' + v51.bubbleClick,
    'v07BubbleDefaultOn:' + v07.bubbleDefaultOn,
    'v07BubbleStyle:' + v07.bubbleStyle,
    'v07BubbleFlash:' + v07.bubbleFlash,
    'v07LocateFlash:' + v07.locateFlash,
    'v07ChromeMenu:' + v07.chromeMenu,
    'v07FindRows:' + v07.findRows,
    'v51TabMenu:' + v51.tabMenu,
    'v51TabMenuEsc:' + v51.tabMenuEsc,
    'v51MergeDlg:' + v51.mergeDlg,
    'v51OpenWin:' + v51.openWin,
    'v51RibbonLayout:' + v51.ribbonLayout,
    'v51WinClose:' + v51.winClose,
    'v51NoPreview:' + v51.noPreview,
    'u2TextEnterBreak:' + u2.textEnterBreak,
    'n6RulerOnDoc:' + n6.rulerOnDoc,
    'n6RulerHiddenOnboard:' + n6.rulerHiddenOnboard,
    'n6RulerBackAfterOnboard:' + n6.rulerBackAfterOnboard,
    'n6LeftNarrowGuard:' + n6.leftNarrowGuard,
    'n6CodeNoPreview:' + n6.codeNoPreview,
    'n6CodeSections:' + n6.codeSections,
    'n6ManualHidesInputOpts:' + n6.manualHidesInputOpts,
    'n6ScriptShowsOpts:' + n6.scriptShowsOpts,
    'n6InlineRowShown:' + n6.inlineRowShown,
    'n6ManagerOpen:' + n6.managerOpen,
    'n6ManagerTabs:' + n6.managerTabs,
    'n6InlineAdded:' + n6.inlineAdded,
    'n6InlineVarDefault:' + n6.inlineVarDefault,
    'n6InlineVarRenamed:' + n6.inlineVarRenamed,
    'n6InlineVarRejectBad:' + n6.inlineVarRejectBad,
    'n6InlineCellEdited:' + n6.inlineCellEdited,
    'n6InlineRowAdded:' + n6.inlineRowAdded,
    'n6ManagerTabSwitch:' + n6.managerTabSwitch,
    'n6NewBlankCommentsVar:' + n6.newBlankCommentsVar,
    'n6ScriptRenamed:' + n6.scriptRenamed,
    'n6ScriptRenameDupRejected:' + n6.scriptRenameDupRejected,
    'n6DeleteChecked:' + n6.deleteChecked,
    'n6PresenterCloseFixed:' + n6.presenterCloseFixed,
    'v10RibbonRemoved:' + v10.ribbonRemoved,
    'v10RibbonDefaultRemoved:' + v10.ribbonDefaultRemoved,
    'v10LineLadder:' + v10.lineLadder,
    'v10LineStepLadder:' + v10.lineStepLadder,
    'v10LineCustom:' + v10.lineCustom,
    'v10CodeBtnsRemoved:' + v10.codeBtnsRemoved,
    'v10ScriptBtnOrder:' + v10.scriptBtnOrder,
    'v10RenameInDrawer:' + v10.renameInDrawer,
    'v10ManualHidesOutput:' + v10.manualHidesOutput,
    'v10ManageHiddenWhenUnchecked:' + v10.manageHiddenWhenUnchecked,
    'v10ManageShownWhenChecked:' + v10.manageShownWhenChecked,
    'v10ManagerNoExternal:' + v10.managerNoExternal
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
            "--window-size=1400,900", "--virtual-time-budget=90000", "--dump-dom",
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
        "行号渲染多行且编辑换行时实时同步": int(getv('p7aGutterLines') or 0) >= 30 and getv('p7aGutterLive') == 'yes',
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
        "U1 外壳(顶栏/功能区/状态栏)存在": getv('u1HasShell') == 'true' and getv('u1TabCount') == '6' and getv('u1V51Tabs') == 'start,insert,design,view,review,help',
        "U1 文件菜单可开且 Esc 关闭": getv('u1MenuHidden0') == 'true' and getv('u1MenuOpen') == 'true' and getv('u1MenuClosedByEsc') == 'true',
        "U1 功能区选项卡切换(插入↔开始)": getv('u1InsertActive') == 'true' and getv('u1StartBack') == 'true',
        "U1 图标栏切换与收起(数据/脚本/收起/属性)": getv('u1PaneData') == 'true' and getv('u1PaneMergedRail') == 'true' and getv('u1PaneScript') == 'true' and getv('u1PaneCollapsed') == 'true' and getv('u1PaneProps') == 'true',
        "v0.0.3 #1 新建标签加号紧贴标签区": getv('u1V030TabAddFollows') == 'true',
        "v0.0.3 #3 / V5.1 R3 功能区组不越界不重叠": getv('u1V030RibbonWrap') == 'true',
        "V5.1 R3 功能区 6 个选项卡几何不越界(不收缩/不重叠/可滚动)": getv('v51RibbonLayout') == 'ok',
        "v0.0.3 #10 / V5.1 R30 页面结构弹窗与树渲染": getv('u1V030StructPane') == 'true' and getv('u1V51StructClosed') == 'true',
        "V5.1 R29/R32 历史记录迁左栏(Alt+Shift+3/倒序时间线)": getv('u1V030HistPane') == 'true' and getv('u1V030HistAlt7') == 'true',
        "v0.0.3 #6 历史列表点击跳转(撤销一步→重做一步)": getv('u2HistItemCount') != '0' and getv('u2HistBtnExists') == 'true' and getv('u2HistUndoJump') == 'true' and getv('u2HistRedoJump') == 'true',
        "v0.0.3 #12 母版工具条位于顶部": getv('u1V030MasterBarTop') == 'true',
        "v0.0.3 #2 脚本编辑器为浮窗(关闭/拖动/遮罩)": getv('u1V030ScriptFloat') == 'true',
        "v0.0.3 #9 图片粘贴落地函数已就绪": getv('u1V030ImagePaste') == 'true',
        "x13 母版工具条并入功能区顶部(非fixed)": getv('u1X13MasterInRibbon') == 'true',
        "x13 专注模式退出按钮 id 修复": getv('u1X13FocusExitId') == 'true',
        "x13 审阅窗格与批注/修订分区": getv('u1X13ReviewPane') == 'true',
        "x13 颜色输入增强(预设色板)≥2": getv('u1X13ColorPickers') == 'true',
        "x13 右侧窗格自定义右键菜单(Esc关闭)": getv('u1X13PaneCtx') == 'true',
        "x13 内容来源控件(统一绑定)": getv('u1X13SourceControls') == 'true',
        "x13 设置纵向分页(6+类)": getv('u1X13SetTabs') == 'yes',
        "x13 设置打开/字体页/关闭": getv('u1X13SettingsOpen') == 'true' and getv('u1X13SetFontPage') == 'true' and getv('u1X13SettingsClosed') == 'true',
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
        "U1 数据路径/源ID/资产移入设置(外部 CSV 选择入口已移除)": getv('u1DevDataInSettings') == 'true' and getv('u1PickCsvBtnInPane') == 'true',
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
        "U2 左栏右键菜单与复制页": getv('u2SlideCtx') == 'true:12' and getv('u2SlideCtxDup') == '4',
        "U2 大纲点击选中文本块": getv('u2OutlineSel') == 'yes',
        # ---- U2+ 功能区自定义 ----
        "U2+ 设置打开功能区自定义对话框(6 选项卡)": getv('rcOpen') == 'true' and getv('rcTabsBefore') == 'start,insert,design,view,review,help',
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
        "数据源向导: 外部数据源管理窗已移除，添加数据源向导打开": getv('u3WbEmpty') == 'yes' and getv('u3WizardOpen') == 'yes',
        "数据源向导: 向导选文件→解析预览(3行/可确认)": getv('u3WizardPicked') == 'yes' and getv('u3WizardPreview') == 'yes',
        "数据源向导: 导入为数据源(src1/名称/写缓存)": getv('u3WizardImported') == 'yes' and getv('u3WbCard') == 'yes',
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
        "v0.0.3#11 标注应用于切换: 显示匹配字段+目标过滤文字块": getv('v030ApplySwitch') == 'yes',
        "v0.0.3#11 文字块规则: 通配符 封面* 匹配并套 note 样式": getv('v030TextRule') == 'yes',
        "v0.0.3#11 正则不匹配: \\d+ 对中文标题不套样式": getv('v030RegexMiss') == 'yes',
        "v0.0.3#11 图片块规则: alt 匹配施加 rotate+flip 变换": getv('v030ImageRule') == 'yes',
        "v0.0.3#11 图层排序: 上移按钮改变规则叠加顺序": getv('v030LayerOrder') == 'yes',
        "表格脚本失败: 保留上次快照并提示错误条": getv('u3TableErrKeep') == 'yes',
        "表格脚本恢复: 刷新成功后清除错误条": getv('u3TableErrRecover') == 'yes',
        "导出模型: table 块含列/行/cell 高亮 fill 与标签 tag + 表格标题": getv('u3ExportTable') == 'yes' and getv('u3ExportTitle') == 'yes',
        "v0.0.4 外部数据源/脚本管理已从内置数据源管理窗移除": getv('u3SrcRefresh') == 'yes' and getv('u3SrcSnapshot') == 'yes',
        "代码栏: 面板标题与合并后入口": getv('v030MgrTitle') == 'yes',
        "v0.0.4 代码栏冗余按钮(运行并刷新/重新渲染/打开脚本)已删除": getv('v030Outputs') == 'yes',
        "代码栏: 选中块 c1 定位": getv('v030Locate') == 'yes',
        "v0.0.4 脚本列表由脚本编辑器提供，管理窗不再设脚本": getv('v030ScriptList') == 'yes',
        # ---- U4：模板中心 / 文档主题 / 空页占位 / 首次引导 ----
        "U4 欢迎页模板卡片(4 套 + 空白 16:9 + A4 纵向)": getv('u4TplCards') == '6/0',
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
            and getv('u5OutputFold') == 'false/true' and '已绑定' in getv('u5BindHint'),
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
        # ---- U6 ----
        "U6 命令面板 Ctrl+K 打开且输入框聚焦": getv('u6Open') == 'true' and getv('u6InputFocus') == 'true' and getv('u6HasCats') == 'true',
        "U6 命令面板索引全部命令与动态条目(页面/块/规则/脚本/模板)": int(getv('u6ItemCount') or 0) >= 25 and int(getv('u6CmdCount') or 0) >= 15
            and getv('u6Kinds') == 'page,block,rule,script,template',
        "U6 命令面板拼音首字母匹配(sx→刷新 / bc→保存)": getv('u6Pinyin') == 'true' and getv('u6Pinyin2') == 'true',
        "U6 命令面板页面条目执行并关闭(第 2 页)": getv('u6PageHit').startswith('第 2 页') and getv('u6PageJump') == 'true' and getv('u6ClosedByExec') == 'true',
        "U6 命令面板 Tab 切分类 / 块条目选中并同步无障碍信息": getv('u6TabCat') == 'cmd' and getv('u6TabCatBack') == 'all'
            and int(getv('u6BlockHit') or 0) >= 1 and getv('u6BlockSelect') == 'true'
            and '：' in getv('u6A11yLabel') and getv('u6A11yRole') == 'group/0' and getv('u6SrStatus').startswith('已选中：'),
        "U6 命令面板无结果提示 / Esc 关闭": getv('u6EmptyShown') == 'true' and getv('u6EscClosed') == 'true',
        "U6 F1 快捷键总表(6 组 37 条)可开可关": getv('u6ScOpen') == 'true' and getv('u6ScGroups') == '6'
            and int(getv('u6ScRows') or 0) >= 30 and getv('u6ScClosed') == 'true',
        "U6 Ctrl+F1 折叠/展开功能区": getv('u6RibbonCollapsed') == 'true' and getv('u6RibbonRestored') == 'true',
        "U6 Alt+1…4 切换右侧窗格": getv('u6PaneAnnot') == 'true' and getv('u6PaneProps') == 'true',
        "U6 专注模式进入隐藏外壳与左右栏 / Esc 退出": getv('u6FocusOn') == 'true' and getv('u6FocusCanvasKept') == 'true' and getv('u6FocusOff') == 'true',
        "U6 标尺刻度(21/21 条, 主刻度 11/11, 标签 0–100% 每 20%)对齐画布且可关": getv('u6RulerOn') == 'true'
            and getv('u6RulerTicks') == '21/21' and getv('u6RulerMajor') == '11/11'
            and getv('u6RulerLabels') == '0%,20%,40%,60%,80%,100%' and getv('u6RulerPos') == 'true'
            and getv('u6RulerSaved') == 'true' and getv('u6RulerOff') == 'true',
        "U6 网格开关联动文档 show_grid 与根类": getv('u6GridOn') == 'true' and getv('u6GridOff') == 'true',
        "U6 Toast 最多 3 条 / role=status / 动作可点 / 可清空": getv('u6ToastCount') == '3' and getv('u6ToastRole') == 'status/status'
            and getv('u6ToastAction') == 'true' and getv('u6ToastCleared') == 'true',
        "U6 保存失败横幅(重试/另存为)同 id 不重复可移除": getv('u6SaveBanner') == 'true' and getv('u6BannerSingle') == 'true' and getv('u6BannerRemoved') == 'true',
        "U6 草稿快照 60s 定时保存(仅脏标签)且受开关控制": int(getv('u6TickSaved') or 0) >= 1 and getv('u6TickSaved') == getv('u6TickCalls')
            and getv('u6TickDoc') == 'yes' and getv('u6TickOff') == '0',
        "U6 启动发现恢复草稿 → 横幅(恢复/丢弃) → 恢复为新标签并标脏": getv('u6RecBanner') == 'true' and getv('u6RecRestored') == 'true'
            and getv('u6RecDirty') == 'true' and getv('u6RecHash') == 'true' and getv('u6RecBannerGone') == 'true',
        "U6 丢弃草稿调 recover_discard 并消失": getv('u6RecDiscard') == 'true',
        "U6 保存成功 Toast 并清除草稿快照": getv('u6SaveOk') == 'true' and getv('u6SaveToast') == 'true' and getv('u6SaveDiscard') == 'true',
        "U6 自绘标题栏开关(成功切类+窗口控制/失败回退提示)": getv('u6TbOn') == 'true' and getv('u6TbInvoke') == 'true'
            and getv('u6TbWinCalls') == 'win_minimize,win_toggle_maximize,win_close' and getv('u6TbSaved') == 'true' and getv('u6TbFail') == 'true',
        "U6 大文档缩略图虚拟滚动(上下占位+视口切片+跳页跟随)": (lambda p: len(p) == 3 and p[0] == '2' and 1 <= int(p[1] or 0) < int(p[2] or 0) and int(p[2]) >= 46)(getv('u6Virtual').split('/')),
        "U6 虚拟滚动跳末页活动缩略图可见且索引正确": (lambda p: len(p) == 2 and p[1] == '45' and 1 <= int(p[0] or 0) < 46)(getv('u6VirtualTail').split('/')),
        # ---- U7 ----
        "U7 Alt+5 打开文献窗格：空态/同步按钮禁用/无库时 [@key] 原样显示": getv('u7Opened') == 'true'
            and getv('u7PaneRefs') == 'true' and getv('u7Empty') == 'true' and getv('u7RawEmpty') == 'true',
        "U7 选择 BBT CSL JSON 同步：5 条入库/references 结构/来源与 mtime/能力标记/标脏/Toast": getv('u7SyncOk') == 'true'
            and getv('u7SyncToast') == 'true',
        "U7 引用编号：[@a; @b]→[1,2]、[@c, p. 12]→[3, p. 12]、缺失红色 [?ghost2024]，原文保留模型": getv('u7Sups') == '[1,2]|[3, p. 12]'
            and getv('u7MissingText') == '[?ghost2024]' and getv('u7RawKept') == 'true',
        "U7 refs 块自动模式：按编号列出被引 4 条（J/M/C 格式）+ 只读不可编辑": getv('u7AutoRefs') == '4|true|true'
            and getv('u7RefJ') == 'true' and getv('u7RefC') == 'true' and getv('u7RefM') == 'true'
            and getv('u7AutoReadonly') == 'true',
        "U7 文献列表：5 条/被引次数徽标(J/C/M)/作者-年/搜索过滤": getv('u7ListCount') == '5'
            and getv('u7ListCited') == '被引 2/on|被引 0/off' and getv('u7ListBadges') == 'J,C,M'
            and getv('u7ListYear') == 'true' and getv('u7Search') == '1|5',
        "U7 缺失引用列表与点击定位到块": getv('u7MissingList') == 'true' and getv('u7MissingLocate') == 'true',
        "U7 复制 [@key] / 右键菜单三项 / 复制 GB/T 7714 条目 / 查看字段 JSON 且 Esc 关闭": getv('u7CopyKey') == 'true'
            and getv('u7CtxOpen') == 'true' and getv('u7CopyEntry') == 'true' and getv('u7JsonDlg') == 'true',
        "U7 插入引用写入最近文本块并重新渲染上标；无文本块焦点时复制标记": getv('u7Insert') == 'true'
            and getv('u7InsertNoBlock') == 'true',
        "U7 就地编辑显示原始 [@key]，提交后模型存原文、视图重编译": getv('u7EditRaw') == 'true' and getv('u7EditCommit') == 'true',
        "U7 保存落盘：references(5 条 + schema + source) 与原文一起进入文档对象": getv('u7Saved') == 'true',
        "U7 导出 PPTX 模型：上标 run baseline=30000 / 缺失红 CF222E / refs 块按编号 5 段": getv('u7Pptx') == 'true',
        "U7 Zotero 本机 API（实验）：失败错误卡不覆盖旧库，成功合并为 6 条并记来源": getv('u7Zotero') == 'true',
        "U7 导入 PowerPoint：菜单→对话框→新标签+报告对话框（计数/降级清单/提示/未保存）": getv('u7ImpPptx') == 'true',
        "U7 导入报告「打开文档」关闭对话框并保留标签": getv('u7ImpOpen') == 'true',
        "U7 导入 Word 先确认（取消不调后端），确认后报告不含备注项，丢弃移除标签": getv('u7ImpCancel') == 'true'
            and getv('u7ImpDocx') == 'true' and getv('u7ImpDiscard') == 'true',
        "U7 导入失败：Toast+状态提示，不新建标签、不弹报告": getv('u7ImpFail') == 'true',
        "U7 欢迎页导入按后缀分派；Esc 关闭报告对话框并保留标签": getv('u7WelcomeDocx') == 'true',
        # ---- V5 P0 ----
        "W1 layouts.json 可选部件与 page_size 读取": getv('p0Opened') == 'true',
        "W1 占位符继承：渲染取母版 rect，模型 rect 不改": getv('p0Inherit') == 'true',
        "W3 runs 渲染 span 标记与纯文本镜像": getv('p0RunsDom') == 'true',
        "W3 选区行内格式写入 runs 且 text 镜像一致": getv('p0Inline') == 'true' and getv('p0RunSaved') == 'true',
        "W1 切换版式与空占位提示": getv('p0Change') == 'true',
        "W1 母版视图占位符编辑后所有页继承": getv('p0MasterEnter') == 'true' and getv('p0MasterEdit') == 'true',
        "W2 形状/组合渲染与旋转手柄": getv('p0Shape') == 'true' and getv('p0RotateHandle') == 'true',
        "W2 取消组合与重新组合保持子块": getv('p0Ungroup') == 'true' and getv('p0Group') == 'true',
        "W2 图片裁剪模式与四边裁剪写回": getv('p0CropMode') == 'true' and getv('p0CropSaved') == 'true',
        "W2/W3 导出模型含形状/组合/裁剪/run 标记": getv('p0Export') == 'true',
        # ---- V5 W4 ----
        "W4 主题配色/中英分设字体/渐变背景覆盖与恢复默认": getv('w4Theme') == 'true' and getv('w4Reset') == 'true',
        "W4 主题覆盖同步导出（主色/标题字体/背景色）": getv('w4Export') == 'true',
        "W4 样式库应用文本/形状预设、设为默认并套用到新增块": getv('w4Style') == 'true' and getv('w4DefNew') == 'true',
        "W4 格式刷复制粘贴块级样式且保留文本": getv('w4Painter') == 'true',
        "W4 Ctrl+F 打开查找、全部页含备注命中并全部替换": getv('w4Find') == 'true',
        "W4 替换带 runs 的块清除行内格式提示、Esc 关闭": getv('w4FindRich') == 'true',
        "W4 参考线添加/锁定/删除/清空与标尺厘米单位": getv('w4Guides') == 'true' and getv('w4Ruler') == 'true',
        "W4 隐藏块不渲染不导出、显示全部恢复": getv('w4Hide') == 'true',
        # ---- V5 W5 ----
        "W5 图表类型/次值列/数据标签/参考线写入 options 并随刷新传参": getv('w5Chart') == 'true',
        "v0.0.3#8-B 内嵌数据表出图: inlineCacheJson 透传且不再拒绝": getv('v030InlineChart') == 'yes',
        "W5 静态表单元格就地编辑、行列增删与只读保护": getv('w5Table') == 'true',
        "W5 内嵌数据源创建与表格编辑写回缓存快照": getv('w5Inline') == 'true',
        # ---- V5 W6 ----
        "W6 A4 形态：画布逻辑尺寸与打印页尺寸/@page 生效": getv('w6A4') == 'true' and getv('w6Print') == 'true',
        "W6 隐藏页默认不导出、includeHidden 可导出": getv('w6Export') == 'true',
        "W6 隐藏页切换、节分组与可见页步进": getv('w6Hidden') == 'true',
        "W6 幻灯片浏览视图卡片/隐藏徽标/Esc 关闭": getv('w6Browse') == 'true',
        "W6 演示链接：页跳转与动作按钮（跳过隐藏页）": getv('w6Links') == 'true',
        # ---- V5 W7 ----
        "W7 演示切换类、点击动画分步与跳过隐藏页": getv('w6Anim') == 'true' and getv('w6Trans') == 'true',
        "W7 自动换片与排练计时": getv('w6Auto') == 'true' and getv('w6Reh') == 'true',
        # ---- V5 W8 ----
        "W8 非内置脚本首次运行需确认来源：拒绝不执行、同意后同会话免再问、内置模板不提示": getv('w8Script') == 'true',
        "v0.0.3#8-B3 脚本敏感调用扫描: 确认框提示 requests/open 等风险": getv('v030ScanRisk') == 'yes',
        "W8 无头 PDF：导出中心直出到文件，失败时回退 window.print": getv('w8Pdf') == 'true',
        # ---- V5.1 ----
        "V5.1/R16-18 代码栏：内容来源/输入变量/输出形式/产物路径占位": getv('v51CodeOpen') == 'true' and getv('v51PathPh') == 'true',
        "V5.1/R17 图表预设脚本下拉含 bar/pie，选择写入 extras 并绑定 content.source": getv('v51PresetOpts') == 'true' and getv('v51PresetBound') == 'true',
        "V5.1/R16-18 输出形式与展示变量写回 source 并双向同步": getv('v51Form') == 'true',
        "V5.1/R19 内容脚本失败透传真实错误（含 ValueError，非未知错误）并标失败": getv('v51RunErr') == 'true',
        "V5.1/R18 内容脚本成功生成预览文本并标成功": getv('v51RunOk') == 'true',
        "V5.1/R16 管理输入… 弹窗打开并可 Esc 关闭": getv('v51InputDlg') == 'true',
        "V5.1/R35 批注插入后在画布显示气泡，显隐开关生效，点击打开左栏审阅": getv('v51BubbleShown') == 'true' and getv('v51BubbleToggle') == 'true' and getv('v51BubbleClick') == 'true',
        "V5.1/R2 标签右键应用菜单（拦截默认菜单，含保存/另存为/新窗口/合并/关闭），Esc 关闭": getv('v51TabMenu') == 'true' and getv('v51TabMenuEsc') == 'true',
        "V5.1/R2 合并到其他窗口对话框列出其他窗口可取消；在其他窗口打开调用 doc_open_window": getv('v51MergeDlg') == 'true' and getv('v51OpenWin') == 'true',
        "窗口右上角关闭：脏标签弹确认且重复点叉不叠加，确认后 destroy；干净标签直接销毁": getv('v51WinClose') == 'yes',
        # ---- v0.0.4 界面与交互调整 ----
        "v0.0.4 新建空白文档": getv('v04NewDoc') == 'true' and getv('v04Err') == 'none',
        "#2 左栏「幻灯」标签": getv('v04LeftLabel') == '幻灯',
        "#4 点击左栏「查找」显示查找替换框": getv('v04FindShown') == 'true' and getv('v04FindLeft') == 'true',
        "#7 文本框格式：斜体/下划线/删除线/上标/背景色（模型+渲染）": getv('v04FmtModel') == 'true' and getv('v04FmtDom') == 'true',
        "#7 加大/减小字号并恢复": getv('v04SizeInc') == 'true' and getv('v04SizeBack') == 'true' and getv('v04FmtActive') == 'true',
        "#6 文档字体置顶：下拉首组出现 SimSun 且排最前": getv('v04PinFont') == 'true',
        "#8 图片块下拉菜单(2 项含导入图片)且功能区无独立导入按钮": getv('v04ImgMenu') == 'true' and getv('v04NoImportRibbon') == 'true' and getv('v04ImgMenuClosed') == 'true',
        "#9/#10/#11 设计页仅触发按钮(仅样式库下拉，无输入框/旧选项)": getv('v04DesignCtrls') == '1' and getv('v04DesignNoOld') == 'true' and getv('v04DesignBtns') == 'true',
        "#2 属性栏默认不显示文档级设置，选中块仅显示块属性，设计页入口按需展开页面/背景/主题": getv('v04PropDocFields') == 'true' and getv('v04BlockPropsOnly') == 'true' and getv('v04PropDocShown') == 'true' and getv('v04OpenDocProps') == 'true' and getv('v04BgDocProps') == 'true' and getv('v04PropDocClosed') == 'true',
        "#3 标注窗格合并原标注规则：单窗格 4 图标 + 本页/全部范围 + 选中块特异": getv('v04AnnotMergeOk') == 'true',
        "#10 插入页码块：渲染 第 1 / 1 页、属性栏可编辑、导出 PPTX 为编译文本": getv('v04PagenumBlock') == 'true' and getv('v04PagenumRender') == '第 1 / 1 页' and getv('v04PagenumOpt') == 'true' and getv('v04PagenumPptx') == 'yes',
        "#5 功能区 2 行布局 + 拖放排序 API（跨组移动/组重排/DOM 迁移）": getv('v04RibbonRows') == '2' and getv('v04Dnd').split('/')[0] == 'true',
        "#1 功能区编辑模式：正常态不可拖；编辑态指针拖动按钮/标签页重排且不触发业务；可退出": getv('v04RibbonEditOk') == 'true',
        "#4 顶部审阅标签排在帮助左边（含旧存档迁移）": getv('v04RibbonEditOk') == 'true' and "start,insert,design,view,review,help" in getv('v04RibbonEdit'),
        "v0.0.4 追加#1 下拉框/勾选框/色块可拖放且可在设置勾选显隐": getv('v05Controls') == 'true',
        "v0.0.4 追加#2 批注气泡按钮按下/抬起有视觉反馈": getv('v05Bubble') == 'true',
        "v0.0.4 追加#3 字体与字号选择框等宽": getv('v05SameWidth') == 'true',
        "v0.0.4 追加#4 同时仅一个块可编辑且编辑态显示 I 型光标": getv('v05Focus') == 'true',
        "v0.0.4 追加#5 选中文字可单独改颜色/字体/字号/加粗": getv('v05Inline') == 'true',
        "v0.0.4 追加#1 默认工具栏布局定版为用户手动调整形式": getv('v06DefaultMatch') == 'true' and getv('v06DefaultTabOrder') == 'start,insert,design,view,review,help',
        "v0.0.4 再追加#2 批注气泡默认开启且加大、定位后闪动两下": getv('v07BubbleDefaultOn') == 'true' and getv('v07BubbleStyle') == 'true' and getv('v07BubbleFlash') == 'true' and getv('v07LocateFlash') == 'true',
        "v0.0.4 再追加#3 顶部标签页/功能区/信息栏右键为自绘菜单": getv('v07ChromeMenu') == 'true',
        "v0.0.4 再追加#4 查找/替换为/范围标签与输入框同行": getv('v07FindRows') == 'true',
        "追加#1 颜色面板含自动/主题颜色/标准色/更多/取色器且可选色": getv('v08Palette') == 'true' and getv('v08PalettePick') == 'true',
        "追加#1b 旧存档补入新控件时落回手动布局对应位置": getv('v08Migrate') == 'true',
        "追加#2 查找面板 Escape 让位给文本编辑取消": getv('v08Escape') == 'true',
        "追加#3 项目符号/数字编号/增减缩进生效": getv('v08Paragraph') == 'true',
        "追加#4 插入公式并渲染、双击重开编辑": getv('v08Formula') == 'true',
        "追加#1 文字颜色/底色按钮改为图标+色条并随选色同步": getv('v09Buttons') == 'true',
        "追加#5 色板按 Office 10 列 × 6 档纵列展示（含深浅色阶）": getv('v09PaletteCols') == 'true',
        "追加#2/#3 列表按行渲染、间距可调且每块独立编号不跨块": getv('v09List') == 'true',
        "追加#4 清除行内格式仅清选中文字并保留文字内容": getv('v09Clear') == 'true',
        # ---- 本轮 5 项界面/交互改版 ----
        "标尺：有幻灯片可显示；引导层/无幻灯片隐藏且开关禁用，退出引导恢复": getv('n6RulerOnDoc') == 'true' and getv('n6RulerHiddenOnboard') == 'true' and getv('n6RulerBackAfterOnboard') == 'true',
        "左栏窄宽：裁剪溢出 + 标签不换行省略": getv('n6LeftNarrowGuard') == 'true',
        "文本块 Enter 换行（<br>）且 Ctrl+Enter 提交为多行文本": getv('u2TextEnterBreak') == 'true' and getv('u2ImeCommitted') == 'yes',
        "代码栏三段式：输入(手动编辑/脚本生成) → 脚本 → 输出，无预览": getv('n6CodeNoPreview') == 'true' and getv('n6CodeSections') == 'true' and getv('v51NoPreview') == 'true',
        "代码栏脚本来源：显示使用内置数据表 + 脚本配置；勾选后显示管理入口": getv('n6ManualHidesInputOpts') == 'true' and getv('n6ScriptShowsOpts') == 'true' and getv('n6InlineRowShown') == 'true',
        "内置数据源管理窗：仅内置表/新增/选中/默认变量 dfN/改变量名/非法名拒绝/单元格编辑/加行/删除": getv('n6ManagerOpen') == 'true' and getv('n6ManagerTabs') == 'true' and getv('n6InlineAdded') == 'true' and getv('n6InlineVarDefault') == 'true' and getv('n6InlineVarRenamed') == 'true' and getv('n6InlineVarRejectBad') == 'true' and getv('n6InlineCellEdited') == 'true' and getv('n6InlineRowAdded') == 'true' and getv('n6ManagerTabSwitch') == 'true' and getv('n6DeleteChecked') == 'true',
        "新建空白脚本自动注释内嵌表变量；重命名成功且文档内重名被拒": getv('n6NewBlankCommentsVar') == 'true' and getv('n6ScriptRenamed') == 'true' and getv('n6ScriptRenameDupRejected') == 'true',
        "演讲者视图关闭：副窗走 Tauri destroy 自关 + 主窗监听副窗销毁": getv('n6PresenterCloseFixed') == 'true',
        # ---- v0.0.4 本轮 7 项 ----
        "顶部功能区删除「出图」「缓存」按钮（含默认布局）": getv('v10RibbonRemoved') == 'true' and getv('v10RibbonDefaultRemoved') == 'true',
        "行距按 1.0/1.5/2.0/2.5/3.0 阶梯递进且可手输其他数值": getv('v10LineLadder') == 'true' and getv('v10LineStepLadder') == 'true' and getv('v10LineCustom') == 'true',
        "代码页删除冗余输出按钮、手动编辑隐藏输出、脚本按钮顺序为新建/编辑/运行": getv('v10CodeBtnsRemoved') == 'true' and getv('v10ScriptBtnOrder') == 'true' and getv('v10ManualHidesOutput') == 'true',
        "重命名按钮移入脚本编辑器；管理内置数据表按钮仅勾选使用内置数据表时显示": getv('v10RenameInDrawer') == 'true' and getv('v10ManageHiddenWhenUnchecked') == 'true' and getv('v10ManageShownWhenChecked') == 'true',
        "内置数据源管理窗不再设置外部数据源与脚本": getv('v10ManagerNoExternal') == 'true',
    }
    print("\n--- 断言 ---")
    for k, v in checks.items():
        print(f"  [{'PASS' if v else 'FAIL'}] {k}")
    print("\n结论:", "PASS" if all(checks.values()) else "FAIL")
    if not all(checks.values()):
        raise SystemExit(1)
finally:
    server.shutdown()
    if not os.environ.get("HUOBAN_KEEP_DIAG"):
        diag_path.unlink(missing_ok=True)
    try:
        tdom.unlink(missing_ok=True)
    except OSError:
        pass
