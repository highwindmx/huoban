import { invoke, listen } from './ipc.js';
import { createCanvas } from './render/canvas.js';
import { renderBlock } from './render/blocks/index.js';
import { renderAnnotations } from './render/annotation.js';
import { createEditor } from './editor.js';
import { createPresenter } from './present.js';
import { pageSizeOf, isA4, visibleIndexes, sectionsOf, setSlideHidden, setSlideSection, setSlideTransition, setBlockAnimations, nextVisible, PAGE_SIZES } from './deck.js';
import { createScriptPanel } from './script-editor.js';
import { exportPptx, exportPdf, defaultExportPath, buildPptxModel } from './export.js';
import { pickOpen, pickSave, pickFolder, FILTER_HB, FILTER_DATA, FILTER_PPTX } from './dialogs.js';
import { createExportCenter } from './export-center.js';
import { loadState, patchState, addRecent, getState } from './store.js';
import { toast, showBanner, removeBanner } from './feedback.js';
import { createRulers } from './ruler.js';
import { initCommandPalette } from './command-palette.js';
import { createRefsPane } from './refs-pane.js';
import { buildCitationIndex, compilePlain, resolveRefsItems } from './references.js';
import { createHistory } from './history.js';
import { alignRects, distributeRects, equalizeRects, unionRect } from './arrange.js';
import { TEXT_COLORS, resolveTextColor } from './render/blocks/text.js';
import { colKey, readDataView, getTableData, formatCellValue } from './table-model.js';
import { ensureTemplates, uniqueScriptName } from './templates.js';
import { TEMPLATES, instantiateTemplate, templateById } from './templates-hb.js';
import { THEMES, BACKGROUND_PRESETS, FONT_LABELS, resolveTheme, applyDocTheme, setDocTheme, setDocBackground, setThemePalette, setThemeFonts, resetDocTheme, themeById } from './theme.js';
import { modelOf, ensureModel, layoutOf, masterOf, effectiveBlock, applyLayoutToSlide, emptyPlaceholders, blockFromPlaceholder } from './layouts.js';
import { groupFromBlocks, ungroupChildren, cropStyle, normToUnit, unitToNorm } from './render/blocks/geometry.js';
import { STYLE_PRESETS, presetById, defaultStyleFor, setDefaultStyle, applyPresetToBlock, snapshotStyle, applyStyleSnapshot } from './styles.js';
import { initFindReplace } from './find-replace.js';
import { initGuides } from './guides.js';

const $ = (id) => document.getElementById(id);

let currentDoc = null;
let currentDataView = null;  // 当前数据视图（来自 data_refresh 或包内 cache/*.json）
let dirty = false;
let noteTimer = null;
let refreshing = false;      // 数据管线进行中（防重入）
let chartRefreshCtx = null;  // V5 W5：单次图表刷新携带的 options / valueColumns

// V5 W8：包内脚本安全提示（内置模板命名的脚本视为可信；其它来源首次运行前确认）
const BUILTIN_SCRIPT_RE = /^scripts\/(bar|line|scatter|waterfall|table_summary|table_pivot|table_derived|table_blank)(_\d+)?\.py$/;
const scriptConsent = new Set();
// v0.0.3 #8-B3：脚本源码敏感调用扫描（仅提示，非沙箱——子进程以本机权限执行无法真正拦截）
const SCRIPT_SENSITIVE_RE = /(\bimport\s+(requests|urllib|socket|subprocess|os)\b|\bfrom\s+(requests|urllib|socket|subprocess)\b|\b(subprocess\.(run|Popen|call)|os\.system|eval\s*\(|exec\s*\(|open\s*\(\s*['"][A-Za-z]:[\\/])|\b__import__\s*\()/g;
function scanScriptRisks(scriptRel) {
  const bytes = currentDoc?.extras?.[String(scriptRel || '')];
  if (!bytes) return [];
  let text = '';
  try { text = new TextDecoder('utf-8').decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); } catch (_) { return []; }
  const found = new Set();
  SCRIPT_SENSITIVE_RE.lastIndex = 0;
  let m;
  while ((m = SCRIPT_SENSITIVE_RE.exec(text)) !== null) { found.add(m[1].slice(0, 24)); if (found.size >= 6) break; }
  return Array.from(found);
}
function confirmScriptRun(scriptRel) {
  const key = String(scriptRel || '').trim();
  if (!key || BUILTIN_SCRIPT_RE.test(key) || scriptConsent.has(key)) return true;
  let src = '';
  for (const s of currentDoc?.sources?.sources || []) if (s && s.script === key) src = s.name || s.id || '';
  const risks = scanScriptRisks(key);
  const msg = `即将运行包内脚本「${key}」（文档「${currentDoc?.manifest?.title || '未命名'}」${src ? `，来源：${src}` : ''}）。`
    + '脚本以本机 Python 执行，可能读写本机文件；请确认来源可信，否则点「取消」。'
    + (risks.length ? `\n\n静态扫描发现敏感调用：${risks.join('、')}（仅提示，无法拦截；请人工核对脚本内容）。` : '');
  let ok = false;
  try { ok = typeof window.confirm === 'function' ? window.confirm(msg) : false; } catch (_) { ok = false; }
  if (ok) scriptConsent.add(key);
  else setStatus(`已取消运行包内脚本 ${key}（来源未确认）`, 'muted');
  return ok;
}
let watchPath = null;        // 当前监听中的 CSV 路径
let watchSpec = null;        // 当前监听的 (sourceId|path) 标识，用于判断是否需要重挂
let pendingAuto = false;     // 管线忙时又收到监听事件 → 完成后补一次
let editingRuleId = null;    // 标注规则表单当前编辑的规则 id
let lastAnErrors = [];       // 最近一次标注求值的规则异常
let lastAnHits = {};         // U3：每条规则最近一次命中的元素数（预览）

// ---- U2/U3：撤销/重做、剪贴板、微调合并、上次保存签名 + 多文档标签 ----
const docTabs = [];          // [{ id, path, title, doc, dataView, dirty, savedSig, history, page }]
let activeTabId = null;
let tabSeq = 0;
function makeHistory() {
  let h = null;
  h = createHistory({
    limit: 100,
    onChange: () => {
      const at = activeTab();
      if (at && at.history === h) { updateUndoButtons(); renderHistory(); }
    },
  });
  return h;
}
let history = makeHistory();
let savedSig = '';           // 上次打开/保存时的文档签名（不含 extras）
let pendingSnap = null;      // 当前手势/编辑开始前的快照（提交或取消后清空）
let nudgeActive = false;     // 方向键连续微调进行中（800ms 空闲后合并为一条历史）
let nudgeTimer = null;
let clipboardBlocks = null;  // 块级剪贴板（深拷贝块数组，不含资产字节）
let nextDeleteLabel = '';    // 剪切时让删除记录显示「剪切」
let miniBarSync = false;     // 同步迷你工具栏控件时避免触发 change

function setStatus(text, cls = 'muted') {
  const el = $('doc-status');
  el.className = cls;
  el.textContent = text;
}
function setDirty(v) {
  dirty = v;
  const el = $('dirty-state');
  if (el) {
    el.className = v ? 'save-state dirty' : 'save-state clean';
    el.textContent = v ? '● 未保存' : '✓ 已保存';
  }
  const at = activeTab();
  if (at) {
    at.dirty = v;
    const tabEl = activeTabId ? document.querySelector(`.doc-tab[data-tab-id="${activeTabId}"]`) : null;
    if (tabEl) tabEl.classList.toggle('dirty', v);
  }
}
// ---- U6：无障碍（块 aria-label / 屏幕阅读器状态朗读） ----
const A11Y_BLOCK_TYPES = {
  text: '文本', image: '图片', chart: '图表', table: '表格',
  header: '页眉', footer: '页脚', caption: '图题', refs: '参考文献',
  shape: '形状', group: '组合',
};
let lastSrText = '';
function blockA11yLabel(b) {
  if (!b) return '块';
  const kind = A11Y_BLOCK_TYPES[b.type] || b.type || '块';
  const c = b.content || {};
  let summary = '';
  if (b.type === 'text') summary = String(c.text || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  else if (b.type === 'image') summary = String(c.alt || c.asset || '').split('/').pop();
  else if (b.type === 'chart') summary = String(c.title || c.asset || c.chart_type || '').replace(/^assets\//, '');
  else if (b.type === 'table') summary = String(c.title || c.source_id || '');
  else summary = String(c.text || c.title || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return summary ? `${kind}：${summary}` : kind;
}
function decorateBlocksA11y() {
  if (!canvas?.slide) return;
  const blocks = canvas.currentSlide()?.blocks || [];
  const byId = new Map(blocks.map((b) => [b.id, b]));
  canvas.slide.querySelectorAll('.hb-block[data-block-id]').forEach((el) => {
    const b = byId.get(el.dataset.blockId);
    if (!b) return;
    el.setAttribute('role', 'group');
    el.setAttribute('aria-roledescription', '幻灯片块');
    el.setAttribute('aria-label', blockA11yLabel(b));
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
  });
}
function setSrStatus(text) {
  const t = String(text || '');
  if (!t || t === lastSrText) return;
  lastSrText = t;
  const el = $('sr-status');
  if (el) el.textContent = t;
}
function updateSrStatus() {
  if (!currentDoc) return;
  const total = currentDoc.content?.slides?.length || 0;
  const page = (canvas?.getPageIndex?.() ?? 0) + 1;
  const blocks = canvas?.currentSlide?.()?.blocks || [];
  const ids = editor?.getSelectedIds?.() || [];
  let msg;
  if (ids.length === 1) {
    const b = blocks.find((x) => x.id === ids[0]);
    msg = `已选中：${b ? blockA11yLabel(b) : ids[0]}（第 ${page}/${total} 页）`;
  } else if (ids.length > 1) {
    msg = `已选中 ${ids.length} 个块（第 ${page}/${total} 页）`;
  } else {
    msg = `未选中块 · 第 ${page}/${total} 页`;
  }
  setSrStatus(msg);
}
function esc(s) {
  return String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}
function normPath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/\/\?\//, '').toLowerCase();
}

// ---- U1 路径与最近文档辅助 ----
function docPathValue() { return $('doc-path').value.trim(); }
function dirOf(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  return i > 0 ? s.slice(0, i) : '';
}
function baseNameOf(p) {
  const s = String(p || '').replace(/\\/g, '/');
  return s.slice(s.lastIndexOf('/') + 1) || s;
}
function ensureExt(path, ext) {
  return new RegExp(`\\.${ext}$`, 'i').test(path) ? path : `${path}.${ext}`;
}
/** 更新路径输入并同步导出默认路径（仅路径变化时重置导出路径） */
function setDocPath(p) {
  const prev = docPathValue();
  $('doc-path').value = p || '';
  if (p && normPath(p) !== normPath(prev)) $('export-path').value = defaultExportPath(p, 'pptx');
  const at = activeTab();
  if (at && (p || '') !== at.path) { at.path = p || ''; renderDocTabs(); }
  syncDataFilePill();
}
/** 数据面板只读展示当前 CSV 文件名（完整路径在「设置 → 高级」） */
function syncDataFilePill() {
  const el = $('ds-file-name');
  if (!el) return;
  const p = $('ds-csv').value.trim();
  el.textContent = p ? baseNameOf(p) : '未选择';
  el.title = p || '未选择 CSV';
  el.classList.toggle('empty', !p);
}
function rememberRecent(path, title) {
  if (!path) return;
  addRecent(path, title || baseNameOf(path));
}

// ---- U3：多文档标签管理（每个标签独立 doc/path/撤销栈/脏状态/页码） ----
function activeTab() { return activeTabId ? docTabs.find((t) => t.id === activeTabId) || null : null; }
function tabTitle(t) {
  if (!t) return '';
  return t.doc?.manifest?.title || t.title || (t.path ? baseNameOf(t.path) : '未命名');
}
function pageSizeForCanvas(canvasType) {
  if (canvasType === 'print-a4' || canvasType === 'a4-portrait') return { id: 'a4-portrait', width_px: 1240, height_px: 1754 };
  if (canvasType === 'a4-landscape') return { id: 'a4-landscape', width_px: 1754, height_px: 1240 };
  return { id: 'slide-16x9', width_px: 1920, height_px: 1080 };
}

// ---- V5 W6：隐藏页 / 节 / 切换 / 浏览视图 / 多窗口入口 ----
function toggleSlideHidden(idx) {
  if (!currentDoc) return false;
  const s = currentDoc.content.slides[idx];
  if (!s) return false;
  const next = s.hidden !== true;
  withHistory(next ? '隐藏本页' : '取消隐藏本页', () => {
    setSlideHidden(currentDoc, idx, next);
    canvas.render();
    renderSlides();
    renderOutline();
    setDirty(true);
  });
  setStatus(next ? `第 ${idx + 1} 页已隐藏（演示/导出跳过）` : `第 ${idx + 1} 页已取消隐藏`, 'ok');
  return true;
}

function setSlideSectionName(idx, name) {
  if (!currentDoc || !currentDoc.content.slides[idx]) return false;
  withHistory('设置节', () => {
    setSlideSection(currentDoc, idx, name);
    canvas.render();
    renderSlides();
    renderOutline();
    setDirty(true);
  });
  const v = String(name ?? '').trim();
  setStatus(v ? `第 ${idx + 1} 页归入节「${v}」` : `第 ${idx + 1} 页已取消分节`, 'ok');
  return true;
}

function promptSlideSection(idx) {
  if (!currentDoc || !currentDoc.content.slides[idx]) return;
  const cur = currentDoc.content.slides[idx].section || '';
  let name = null;
  try { name = typeof window.prompt === 'function' ? window.prompt('节名称（留空取消分节）', cur) : null; } catch (_) { name = null; }
  if (name === null) { setStatus('当前环境不支持输入对话框：可用 API setSlideSectionName', 'muted'); return; }
  setSlideSectionName(idx, name);
}

function setSlideTransitionProps(idx, patch) {
  if (!currentDoc || !currentDoc.content.slides[idx]) return false;
  withHistory('设置切换', () => {
    setSlideTransition(currentDoc, idx, patch);
    setDirty(true);
  });
  const tr = currentDoc.content.slides[idx].transition || {};
  setStatus(tr.type ? `第 ${idx + 1} 页切换：${tr.type}` : `第 ${idx + 1} 页已取消切换`, 'ok');
  return true;
}

function cycleSlideTransition(idx) {
  const order = ['none', 'fade', 'push', 'wipe'];
  const cur = currentDoc?.content?.slides?.[idx]?.transition?.type || 'none';
  const next = order[(order.indexOf(cur) + 1) % order.length];
  return setSlideTransitionProps(idx, { type: next });
}

let browseEl = null;
function buildBrowseDom() {
  if (browseEl) return browseEl;
  const el = document.createElement('div');
  el.className = 'browse-overlay';
  el.id = 'browse-view';
  el.hidden = true;
  el.innerHTML = `<div class="browse-head"><strong>幻灯片浏览视图</strong>
      <span class="browse-hint">点击卡片打开 · 隐藏页不参与演示/导出</span>
      <button type="button" id="browse-close">关闭（Esc）</button></div>
    <div class="browse-grid" id="browse-grid"></div>`;
  document.body.appendChild(el);
  el.querySelector('#browse-close').addEventListener('click', closeBrowseView);
  el.querySelector('#browse-grid').addEventListener('click', (e) => {
    const card = e.target.closest('.browse-card');
    if (!card || !currentDoc) return;
    const idx = Number(card.dataset.bidx);
    const btn = e.target.closest('[data-bact]');
    if (btn) {
      e.stopPropagation();
      const act = btn.dataset.bact;
      if (act === 'goto') { canvas.goto(idx); closeBrowseView(); return; }
      if (act === 'up') withHistory('上移页', () => { reorderSlide(idx, idx - 1); setDirty(true); renderSlides(); renderBrowseView(); });
      else if (act === 'down') withHistory('下移页', () => { reorderSlide(idx, idx + 1); setDirty(true); renderSlides(); renderBrowseView(); });
      else if (act === 'hide') { toggleSlideHidden(idx); renderBrowseView(); }
      else if (act === 'del' && withHistory('删除页', () => { canvas.deleteSlide(idx); setDirty(true); renderSlides(); updatePageChrome(); syncNotes(); renderTree(); renderOutline(); })) renderBrowseView();
      return;
    }
    canvas.goto(idx);
    closeBrowseView();
  });
  browseEl = el;
  return el;
}

function renderBrowseView() {
  const el = buildBrowseDom();
  const grid = el.querySelector('#browse-grid');
  if (!currentDoc) { grid.innerHTML = '<div class="hint">无文档</div>'; return; }
  const slides = currentDoc.content.slides || [];
  const active = canvas.getPageIndex();
  grid.innerHTML = slides.map((s, i) => {
    const title = s.blocks?.find((b) => b.type === 'text')?.content?.text || s.name || `第 ${i + 1} 页`;
    const thumb = (s.blocks || []).map((b) => thumbBlockHtml(b, currentDoc, i, slides.length)).join('');
    return `<div class="browse-card${i === active ? ' active' : ''}${s.hidden === true ? ' hidden-slide' : ''}" data-bidx="${i}">
      <div class="browse-thumb"><div class="thumb-stage">${thumb}</div></div>
      <div class="browse-meta"><span class="browse-no">${i + 1}</span><span class="browse-name">${esc(title)}</span>
        ${s.section ? `<span class="browse-badge sec">${esc(s.section)}</span>` : ''}
        ${s.hidden === true ? '<span class="browse-badge">隐藏</span>' : ''}</div>
      <div class="browse-ops">
        <button type="button" data-bact="goto">打开</button>
        <button type="button" data-bact="up" ${i === 0 ? 'disabled' : ''}>上移</button>
        <button type="button" data-bact="down" ${i === slides.length - 1 ? 'disabled' : ''}>下移</button>
        <button type="button" data-bact="hide">${s.hidden === true ? '取消隐藏' : '隐藏'}</button>
        <button type="button" data-bact="del" ${slides.length <= 1 ? 'disabled' : ''}>删除</button>
      </div>
    </div>`;
  }).join('');
  grid.querySelectorAll('.browse-thumb').forEach((t) => {
    const st = t.querySelector('.thumb-stage');
    if (st) st.style.transform = `scale(${(t.clientWidth || 240) / 1920})`;
  });
}

function openBrowseView() {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return false; }
  const el = buildBrowseDom();
  el.hidden = false;
  renderBrowseView();
  setStatus('幻灯片浏览视图（Esc 关闭）', 'muted');
  return true;
}

function closeBrowseView() {
  if (browseEl) browseEl.hidden = true;
  return true;
}

function openInNewWindow() {
  try {
    const w = window.open(window.location.href, '_blank', 'width=1440,height=900');
    if (w) { setStatus('已在新窗口打开当前应用', 'ok'); return true; }
    setStatus('新窗口被宿主拦截：可在外部浏览器打开该地址', 'wait');
    return false;
  } catch (_) {
    setStatus('当前环境不支持新窗口', 'fail');
    return false;
  }
}

function makeBlankDocument(title, canvasType) {
  const now = new Date().toISOString();
  const docId = 'doc-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  return {
    manifest: {
      format: 'hb', format_version: 1, doc_id: docId, title: title || '未命名',
      canvas: canvasType || 'slide-16x9', cache_format: 'json',
      created_at: now, updated_at: now, app_version: '0.1.0',
      page_size: pageSizeForCanvas(canvasType),
    },
    content: { slides: [{ id: 's1', name: '第 1 页', notes: '', blocks: [] }] },
    annotations: { rules: [] },
    sources: { sources: [] },
    layout: {
      theme: 'paper-ink', font: { family: 'system-ui', h1: 48, body: 24 },
      grid: { cols: 12, gap: 0.02 }, colors: { primary: '#B4372A', text: '#1F2328' },
      header: { text: '', show_page: false }, footer: { text: '' },
    },
    extras: {},
  };
}
function renderDocTabs() {
  const box = $('doc-tabs');
  if (!box) return;
  if (!docTabs.length) {
    box.innerHTML = '<span class="doc-tabs-empty">还没有打开的文档</span>';
  } else {
    box.innerHTML = docTabs.map((t) => {
      const active = t.id === activeTabId;
      const title = tabTitle(t);
      const tip = t.path ? `${title}\n${t.path}` : `${title}（未保存到磁盘）`;
      return `<div class="doc-tab${active ? ' active' : ''}${t.dirty ? ' dirty' : ''}" data-tab-id="${esc(t.id)}" title="${esc(tip)}" role="tab" aria-selected="${active}">
        <span class="doc-tab-ico">▤</span>
        <span class="doc-tab-title">${esc(title)}</span>
        <span class="doc-tab-dirty" aria-hidden="true"></span>
        <button class="doc-tab-close" data-tab-close="${esc(t.id)}" title="关闭标签">×</button>
      </div>`;
    }).join('');
    const activeEl = box.querySelector('.doc-tab.active');
    if (activeEl && activeEl.scrollIntoView) {
      try { activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (_) {}
    }
  }
  const qa = $('qa-doc-title');
  if (qa) {
    const at = activeTab();
    qa.textContent = at ? tabTitle(at) : '';
    qa.title = at ? (at.path || '未保存到磁盘') : '';
  }
}
function snapshotActiveTab() {
  const at = activeTab();
  if (!at) return;
  at.doc = currentDoc;
  at.dataView = currentDataView;
  at.dirty = dirty;
  at.savedSig = savedSig;
  at.history = history;
  at.page = currentDoc ? canvas.getPageIndex() : 0;
  at.path = docPathValue();
  if (currentDoc?.manifest?.title) at.title = currentDoc.manifest.title;
}
function syncActiveTabData() {
  const at = activeTab();
  if (!at) return;
  at.doc = currentDoc;
  at.dataView = currentDataView;
  at.dirty = dirty;
  at.savedSig = savedSig;
  if (currentDoc?.manifest?.title) at.title = currentDoc.manifest.title;
}
function loadActiveTabToWorkspace(action) {
  const tab = activeTab();
  if (!tab || !tab.doc) { showNoDocWorkspace(); return; }
  currentDoc = tab.doc;
  currentDataView = tab.dataView || deriveDataView(tab.doc);
  dirty = !!tab.dirty;
  history = tab.history || makeHistory();
  savedSig = tab.savedSig || '';
  pendingSnap = null;
  nudgeActive = false; clearTimeout(nudgeTimer); nudgeTimer = null;
  editingRuleId = null; resetRuleForm();
  $('doc-path').value = tab.path || '';
  $('doc-title').value = currentDoc.manifest?.title || '';
  $('doc-canvas').value = currentDoc.manifest?.canvas || 'slide-16x9';
  $('export-path').value = tab.path ? defaultExportPath(tab.path, 'pptx') : '';
  const welcome = $('welcome');
  if (welcome) welcome.hidden = true;
  applyDocTheme(currentDoc);
  syncDocThemePanel();
  editor.setDocument(currentDoc);
  canvas.setDocument(currentDoc, true);
  if (tab.page) canvas.goto(tab.page);
  const src = (currentDoc.sources?.sources || [])[0];
  if (src) {
    selectedSourceId = src.id;
    if ($('ds-source')) $('ds-source').value = src.id;
    if (src.path) $('ds-csv').value = resolveDocRelative(tab.path, src.path);
  }
  syncDataFilePill();
  syncLayoutPanel();
  updatePageChrome();
  syncNotes();
  renderSlides();
  renderOutline();
  renderTree();
  renderRules();
  renderBlockOptions();
  renderSourceWorkbench();
  scripts.syncDoc(currentChartScript());
  updateDataHealth();
  updateMiniToolbar();
  updateTextControls();
  setDirty(dirty);
  updateUndoButtons();
  renderHistory();
  renderDocTabs();
  syncDrawerTop();
  refsPane?.render?.();
  if (action) setStatus(`${action}成功`, 'ok');
  // 切换标签时让监听跟随当前文档的 CSV
  if ($('ds-watch').checked && $('ds-csv').value.trim()) startWatch();
  else stopWatch();
}
function showNoDocWorkspace() {
  currentDoc = null;
  currentDataView = null;
  dirty = false;
  savedSig = '';
  pendingSnap = null;
  nudgeActive = false; clearTimeout(nudgeTimer); nudgeTimer = null;
  $('doc-path').value = '';
  $('doc-title').value = '';
  $('export-path').value = '';
  const welcome = $('welcome');
  if (welcome) welcome.hidden = false;
  applyDocTheme(null);
  editor.setDocument(null);
  canvas.setDocument(null, true);
  setDirty(false);
  syncNotes();
  renderSlides();
  renderOutline();
  renderTree();
  renderRules();
  renderBlockOptions();
  renderSourceWorkbench();
  updateDataHealth();
  updateMiniToolbar();
  updateUndoButtons();
  renderHistory();
  renderDocTabs();
  refsPane?.render?.();
  setStatus('就绪：新建、打开文档或选择最近文件', 'muted');
}
function createTabForDoc(doc, path, action) {
  snapshotActiveTab();
  const tab = {
    id: `tab${++tabSeq}`, path: path || '', title: doc?.manifest?.title || (path ? baseNameOf(path) : '未命名'),
    doc, dataView: deriveDataView(doc), dirty: false, savedSig: '', history: makeHistory(), page: 0,
  };
  tab.savedSig = tab.history.signature(doc);
  docTabs.push(tab);
  activeTabId = tab.id;
  loadActiveTabToWorkspace(action);
  rememberRecent(path, tab.title);
  return tab;
}
function activateTab(id) {
  const tab = docTabs.find((t) => t.id === id);
  if (!tab) return false;
  if (tab.id === activeTabId) { renderDocTabs(); return true; }
  snapshotActiveTab();
  activeTabId = tab.id;
  loadActiveTabToWorkspace();
  setStatus(`已切换到标签：${tabTitle(tab)}`, 'muted');
  return true;
}
function closeTab(id, force = false) {
  const idx = docTabs.findIndex((t) => t.id === id);
  if (idx < 0) return false;
  const tab = docTabs[idx];
  if (tab.id === activeTabId) snapshotActiveTab();
  if (tab.dirty && !force) {
    const ok = typeof window.confirm === 'function' ? window.confirm(`「${tabTitle(tab)}」有未保存更改，确定关闭标签？`) : true;
    if (!ok) return false;
  }
  if (tab.dirty && tab.doc?.manifest?.doc_id) {
    try { invoke('recover_discard', { docId: tab.doc.manifest.doc_id }).catch(() => {}); } catch (_) {}
  }
  docTabs.splice(idx, 1);
  if (activeTabId === id) {
    activeTabId = null;
    const next = docTabs[Math.min(idx, docTabs.length - 1)];
    if (next) { activeTabId = next.id; loadActiveTabToWorkspace(); }
    else showNoDocWorkspace();
  } else {
    renderDocTabs();
  }
  setStatus(`已关闭标签：${tabTitle(tab)}`, 'muted');
  return true;
}
function startRenameTab(tabEl) {
  const id = tabEl?.dataset?.tabId;
  const tab = docTabs.find((t) => t.id === id);
  if (!tab) return;
  const titleEl = tabEl.querySelector('.doc-tab-title');
  if (!titleEl) return;
  const input = document.createElement('input');
  input.className = 'doc-tab-rename';
  input.value = tabTitle(tab);
  titleEl.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const commit = (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v && v !== tabTitle(tab)) {
      if (tab.id === activeTabId) {
        withHistory('重命名文档', () => {
          currentDoc.manifest.title = v;
          $('doc-title').value = v;
          tab.title = v;
          setDirty(true);
          canvas.render();
          renderSlides();
          renderTree();
        });
      } else {
        tab.doc.manifest.title = v;
        tab.title = v;
        tab.dirty = true;
      }
    }
    renderDocTabs();
  };
  input.addEventListener('blur', () => commit(true));
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); commit(false); }
  });
}

// ---- 画布 + 编辑器 ----
let editor = null;
let rulers = null;
let guides = null;
let findReplace = null;
let formatClip = null;
let refsPane = null;          // U7a：文献任务窗格控制器
let lastTextBlockId = '';     // U7a：最近获得焦点的可编辑文本块（插入 [@key] 的目标）
const canvas = createCanvas($('stage-wrap'), {
  renderBlock,
  extraCtx: () => ({ groupEditId, cropModeId }),
  onPlaceholderClick: (def, slide) => onPlaceholderClick(def, slide),
  onNavigate: () => {
    updatePageChrome();
    syncNotes();
    renderTree();
    renderOutline();
    renderSlides();
    applyAnnotations();
  },
  onAfterRender: () => {
    // 画布重绘后重新贴回选中态（手柄/多选框），并刷新属性与迷你工具栏
    if (editor) editor.refreshSelection();
    renderEmptyPlaceholder();
    renderBlockOptions();
    updateMiniToolbar();
    decorateBlocksA11y();
    updateSrStatus();
    rulers?.sync();
    guides?.render();
  },
  onZoom: (z) => {
    const el = $('zoom-label');
    if (el) el.textContent = `${Math.round(z * 100)}%`;
    rulers?.sync();
  },
});
rulers = createRulers(canvas, { onCreateGuide: (axis, pos) => guides?.add(axis, pos) });
guides = initGuides(canvas, {
  getDoc: () => currentDoc,
  commit: (label, fn) => withHistory(label, () => {
    fn();
    guides?.render();
    canvas.render();
    setDirty(true);
    setStatus(`${label}（未保存）`, 'wait');
  }),
  status: (text, cls) => setStatus(text, cls),
});

const EDIT_LABELS = { move: '移动块', resize: '缩放块', text: '编辑文本', delete: '删除块' };

editor = createEditor(canvas, {
  onDirty: () => setDirty(true),
  onBeginChange: () => beginHistory(),
  onCancelChange: () => cancelHistory(),
  onChange: (kind, id) => {
    const label = kind === 'delete' && nextDeleteLabel ? nextDeleteLabel : (EDIT_LABELS[kind] || '编辑');
    if (kind === 'delete') nextDeleteLabel = '';
    commitHistory(label);
    renderTree();
    renderOutline();
    if (kind !== 'delete') renderSlides(); // 文本/移动变化更新缩略图
    setStatus(`已修改：${kind}（未保存）`, 'wait');
    updateMiniToolbar();
    refsPane?.render?.(); // 文本变化 → 被引次数/缺失引用刷新
  },
  onSelect: (id) => { renderBlockOptions(); updateMiniToolbar(); updateSrStatus(); rememberTextBlockFocus(id); },
  isSnapEnabled: () => { const el = $('chk-snap'); return !el || el.checked; },
  extraSnapTargets: () => {
    const out = guides ? guides.snapTargets() : { xs: [], ys: [] };
    const gridOn = $('chk-snap-grid')?.checked === true;
    if (gridOn) {
      for (let i = 1; i < 12; i++) {
        out.xs.push(i / 12);
        out.ys.push(i / 12);
      }
    }
    return out;
  },
  extraBlocks: () => {
    if (!groupEditId || !currentDoc) return [];
    const g = canvas.currentSlide()?.blocks.find((b) => b.id === groupEditId && b.type === 'group');
    return g?.content?.children || [];
  },
  onDblClickBlock: (type, block) => {
    if (type === 'chart') { window.__shell?.setPane?.('data'); setStatus('已打开数据窗格（图表绑定）', 'muted'); }
    else if (type === 'image') { toggleCrop(block.id); }
    else if (type === 'group') { enterGroup(block.id); }
  },
});

// ---- U2：历史提交 / 取消 / 脏状态 ----
function beginHistory() {
  if (!currentDoc) return;
  if (nudgeActive) commitHistory('微调位置');
  if (!pendingSnap) pendingSnap = history.snapshot(currentDoc);
}
function cancelHistory() {
  if (!nudgeActive) pendingSnap = null;
}
function commitHistory(label, explicitSnap = null) {
  const snap = explicitSnap || pendingSnap;
  if (!explicitSnap) pendingSnap = null;
  if (nudgeActive) { nudgeActive = false; clearTimeout(nudgeTimer); nudgeTimer = null; }
  if (!snap || !currentDoc) return false;
  return history.record(label, snap, currentDoc);
}
function withHistory(label, fn) {
  if (!currentDoc) { fn(); return; }
  if (nudgeActive) commitHistory('微调位置');
  const before = history.snapshot(currentDoc);
  const res = fn();
  history.record(label, before, currentDoc);
  return res;
}
function updateUndoButtons() {
  const u = $('btn-undo'), r = $('btn-redo');
  if (u) {
    u.disabled = !history.canUndo();
    u.title = history.canUndo() ? `撤销：${history.peekUndo()}（Ctrl+Z）` : '没有可撤销的操作';
  }
  if (r) {
    r.disabled = !history.canRedo();
    r.title = history.canRedo() ? `重做：${history.peekRedo()}（Ctrl+Y）` : '没有可重做的操作';
  }
}

// v0.0.3 #6：右侧历史记录时间线
function renderHistory() {
  const list = $('history-list');
  if (!list) return;
  if (!currentDoc || !history) { list.innerHTML = '<div class="history-empty">打开文档后显示操作历史</div>'; return; }
  const { items, cursor } = history.entries();
  list.innerHTML = items.map((it) => {
    const cls = ['history-item'];
    if (it.index === cursor) cls.push('is-current');
    else if (it.index > cursor) cls.push('is-future');
    const when = it.index === cursor ? '当前状态' : it.index < cursor ? '撤销至此' : '重做至此';
    return `<button class="${cls.join(' ')}" data-hist-index="${it.index}" title="${esc(when)}">`
      + `<span class="hist-idx">${it.index}</span>`
      + `<span class="hist-label">${esc(it.label)}</span>`
      + (it.index === cursor ? '<span class="hist-cur">当前</span>' : '')
      + '</button>';
  }).join('');
}
$('history-list')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-hist-index]');
  if (!btn || !currentDoc) return;
  const target = Number(btn.dataset.histIndex);
  if (nudgeActive) commitHistory('微调位置');
  pendingSnap = null;
  const cursorBefore = history.entries().cursor;
  const r = history.jumpTo(target, currentDoc);
  if (!r) { setStatus('已在该状态', 'muted'); return; }
  applyHistoryDoc(r.doc, r.label || '跳转到历史状态', target < cursorBefore);
  setStatus(`已跳转：${r.label || '历史状态'}（第 ${target} 步）`, 'wait');
});
$('btn-history-clear')?.addEventListener('click', () => {
  if (!currentDoc) return;
  history.clear();
  setStatus('历史记录已清空', 'muted');
});
function isDocAtSavedPoint() {
  return !!currentDoc && history.signature(currentDoc) === savedSig;
}

// U5 演示模式：独立覆盖层 + HUD（计时/黑屏/跳页）+ 双屏演讲者视图（失败回退单屏）
let notesFontSize = 17;
loadState().then((st) => {
  if (st && Number(st.notesFontSize) >= 12 && Number(st.notesFontSize) <= 34) {
    notesFontSize = Number(st.notesFontSize);
  }
}).catch(() => {});
const presenter = createPresenter({
  getDoc: () => currentDoc,
  getDataView: () => currentDataView,
  getStartIndex: () => canvas.getPageIndex(),
  renderBlock,
  renderAnnotations,
  onNotice: (text, cls) => setStatus(text, cls || 'wait'),
  getNotesSize: () => notesFontSize,
  setNotesSize: (v) => { notesFontSize = v; patchState({ notesFontSize: v }); },
  speakerHooks: {
    open: () => invoke('presenter_open').catch((e) => ({ ok: false, reason: String(e?.message || e) })),
    update: (payload) => invoke('presenter_update', { payload }).catch(() => {}),
    close: () => invoke('presenter_close').catch(() => {}),
    listenCommands: async (handler) => {
      const tauriEvent = window.__TAURI__?.event;
      if (!tauriEvent?.listen) return null;
      return tauriEvent.listen('hb-presenter-cmd', (ev) => {
        handler(ev?.payload?.action);
      });
    },
  },
});
window.__hbPresenter = presenter;

// P7a 可折叠脚本编辑器 + 模板/脚本下拉（数据管线刷新时使用 scripts 下拉选中的脚本）
const scripts = createScriptPanel({
  getDoc: () => currentDoc,
  onMutated: () => { setDirty(true); renderTree(); },
  setStatus,
  onRun: async () => {
    const name = scripts.getEditingScript();
    if (name) $('ds-script').value = name;
    return onRefreshData({ fromScript: true });
  },
});
window.__hbScripts = scripts;

// ================= U7a：文献任务窗格（第五个图标，Alt+5） =================
const CITE_TEXT_TYPES = ['text', 'caption', 'header', 'footer'];
function rememberTextBlockFocus(id) {
  if (!id || !currentDoc) return;
  const s = canvas.currentSlide();
  const b = s?.blocks.find((x) => x.id === id);
  if (b && CITE_TEXT_TYPES.includes(b.type)) lastTextBlockId = id;
}
function lastTextBlock() {
  if (!currentDoc) return null;
  const s = canvas.currentSlide();
  const selId = editor?.getSelectedId?.();
  const selB = selId ? s?.blocks.find((x) => x.id === selId) : null;
  if (selB && CITE_TEXT_TYPES.includes(selB.type)) { lastTextBlockId = selB.id; return selB; }
  const b = s?.blocks.find((x) => x.id === lastTextBlockId);
  return b && CITE_TEXT_TYPES.includes(b.type) ? b : null;
}
function insertCitationIntoText(key) {
  if (!currentDoc || !key) return false;
  const marker = `[@${key}]`;
  const b = lastTextBlock();
  if (!b) {
    if (refsPane?.copyText) refsPane.copyText(marker);
    else { window.__hbCopied = marker; try { navigator.clipboard?.writeText?.(marker)?.catch?.(() => {}); } catch (_) {} }
    toast(`未选中文本块：已复制 ${marker}（粘贴到正文即可）`, { type: 'info' });
    setStatus(`已复制引用标记 ${marker}（未选中文本块）`, 'wait');
    return false;
  }
  const selId = editor.getSelectedId();
  withHistory('插入引用', () => {
    b.content = b.content || {};
    const cur = String(b.content.text ?? '');
    b.content.text = cur && !/\s$/.test(cur) ? `${cur} ${marker}` : `${cur}${marker}`;
    setDirty(true);
    canvas.render();
    renderSlides();
    renderTree();
  });
  if (selId && selId === b.id) { try { editor.selectBlock(b.id); } catch (_) {} }
  refsPane?.render?.();
  setStatus(`已插入引用 ${marker}（未保存）`, 'wait');
  return true;
}
refsPane = createRefsPane({
  getDoc: () => currentDoc,
  setStatus,
  commitRefs: (nextRefs, label) => {
    if (!currentDoc) return false;
    withHistory(label || '同步文献', () => {
      currentDoc.references = nextRefs;
      const caps = Array.isArray(currentDoc.manifest.capabilities) ? currentDoc.manifest.capabilities.slice() : [];
      if (!caps.includes('refs-zotero')) caps.push('refs-zotero');
      currentDoc.manifest.capabilities = caps;
      setDirty(true);
      canvas.render();
      renderSlides();
      renderTree();
      renderOutline();
      renderBlockOptions();
    });
    refsPane?.render?.();
    return true;
  },
  insertCitation: (key) => insertCitationIntoText(key),
  locateMissing: ({ page, blockId }) => {
    if (!currentDoc) return false;
    const total = currentDoc.content?.slides?.length || 1;
    if (page >= 1 && page <= total) canvas.goto(page - 1);
    if (blockId) editor.selectBlock(blockId);
    setStatus(`已定位缺失引用位置：第 ${page} 页 · ${blockId}`, 'wait');
    return true;
  },
  copyText: (t) => {
    window.__hbCopied = String(t ?? '');
    try { if (navigator.clipboard?.writeText) navigator.clipboard.writeText(String(t ?? '')).catch(() => {}); } catch (_) {}
  },
  getLastTextBlock: () => lastTextBlock(),
});
window.__hbRefs = refsPane;

// U5 导出中心：PPTX / PDF / PNG 统一入口与按页进度 / 取消
const exportCenter = createExportCenter({
  getDoc: () => currentDoc,
  getDataView: () => currentDataView,
  getDocPath: docPathValue,
  getPageIndex: () => canvas.getPageIndex(),
  pickSave,
  pickFolder,
  renderBlock,
  renderAnnotations,
  setStatus,
  setBusy: (busy) => setBusy($('btn-export-center'), busy, busy ? '导出中…' : ''),
});
exportCenter.init();

/** 当前页图表块绑定的脚本（用于打开文档时自动选中） */
function currentChartScript() {
  const s = canvas.currentSlide();
  const b = s?.blocks?.find((x) => x.type === 'chart' && x.binding?.script);
  const name = b?.binding?.script || '';
  return currentDoc?.extras?.[name] !== undefined ? name : '';
}

/** 相对路径按文档所在目录解析（sources.json 的 path 相对 .hb 文件所在目录） */
function resolveDocRelative(docPath, relPath) {
  const p = String(relPath || '').replace(/\\/g, '/');
  if (!p || /^[a-zA-Z]:\//.test(p) || p.startsWith('/')) return relPath;
  const d = String(docPath || '').replace(/\\/g, '/');
  const dir = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
  if (!dir) return p;
  const parts = dir.split('/');
  for (const seg of p.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  return parts.join('/');
}

// adoptDocument（单文档时代）已由 U3 多标签管理器替换：createTabForDoc / loadActiveTabToWorkspace。
// ---- 页导航 ----
function updatePageChrome() {
  const total = currentDoc ? currentDoc.content.slides.length : 0;
  const idx = canvas.getPageIndex();
  $('page-info').textContent = total ? `${idx + 1} / ${total}` : '— / —';
  $('btn-prev').disabled = total < 2;
  $('btn-next').disabled = total < 2;
  renderLayoutSelect();
}

// ---- W1：母版 / 版式 / 占位符 ----
let masterView = false;
let selectedMasterPhId = null;
let groupEditId = null;      // V5 W2：正在组内编辑的组块 id
let cropModeId = null;       // V5 W2：正在裁剪的图片块 id

function renderLayoutSelect() {
  const sel = $('layout-select');
  if (!sel) return;
  const layouts = modelOf(currentDoc).layouts || [];
  const html = layouts.map((l) => `<option value="${l.id}">${l.name || l.id}</option>`).join('');
  if (sel.innerHTML !== html) sel.innerHTML = html;
  const cur = currentDoc ? (canvas.currentSlide()?.layout_id || 'layout-blank') : 'layout-blank';
  sel.value = Array.from(sel.options).some((o) => o.value === cur) ? cur : 'layout-blank';
  sel.disabled = !currentDoc || masterView;
}

function changeLayout(layoutId) {
  if (!currentDoc || masterView) return false;
  const slide = canvas.currentSlide();
  if (!slide) return false;
  const before = history.snapshot(currentDoc);
  if (!applyLayoutToSlide(currentDoc, slide, layoutId)) return false;
  canvas.render();
  editor.refreshSelection();
  setDirty(true);
  setStatus(`已切换版式：${layoutOf(currentDoc, slide)?.name || layoutId}（未保存）`, 'wait');
  renderSlides(); renderTree(); renderOutline(); renderLayoutSelect();
  commitHistory('切换版式', before);
  return true;
}

function onPlaceholderClick(def, slide) {
  if (!currentDoc || masterView) return;
  const stamp = Date.now().toString(36);
  const b = { ...blockFromPlaceholder(def), id: `ph${stamp}${Math.floor(Math.random() * 1000)}` };
  withHistory('填充占位符', () => {
    slide.blocks.push(b);
    canvas.render();
    editor.selectBlock(b.id);
    setDirty(true);
    setStatus(`已添加${def.label || '占位内容'}（未保存）`, 'wait');
    renderSlides(); renderOutline(); renderBlockOptions();
  });
  if (b.type === 'text') editor.editBlock(b.id);
}

function renderMasterView() {
  const stage = canvas.slide;
  if (!stage || !currentDoc) return;
  const master = masterOf(currentDoc, layoutOf(currentDoc, canvas.currentSlide()));
  stage.innerHTML = '';
  const bg = master?.background || '';
  stage.style.background = bg;
  const sel = $('master-ph-select');
  if (sel) {
    sel.innerHTML = (master?.placeholders || []).map((p) =>
      `<option value="${p.id}">${p.label || p.id}</option>`).join('');
    if (selectedMasterPhId) sel.value = selectedMasterPhId;
  }
  for (const p of master?.placeholders || []) {
    const el = document.createElement('div');
    el.className = `master-ph${p.id === selectedMasterPhId ? ' active' : ''}`;
    el.dataset.phId = p.id;
    el.textContent = `${p.label || p.id} · ${p.type || 'body'}`;
    const r = p.rect || {};
    el.style.left = `${(r.x ?? 0.05) * 100}%`;
    el.style.top = `${(r.y ?? 0.2) * 100}%`;
    el.style.width = `${(r.w ?? 0.9) * 100}%`;
    el.style.height = `${(r.h ?? 0.2) * 100}%`;
    el.addEventListener('click', (ev) => { ev.stopPropagation(); selectMasterPh(p.id); });
    stage.appendChild(el);
  }
}

function selectMasterPh(id) {
  selectedMasterPhId = id;
  const master = masterOf(currentDoc, layoutOf(currentDoc, canvas.currentSlide()));
  const def = (master?.placeholders || []).find((p) => p.id === id);
  if (!def) return;
  const r = def.rect || {};
  const set = (elId, v) => { const e = $(elId); if (e) e.value = v; };
  set('master-ph-x', Math.round((r.x ?? 0.05) * 100));
  set('master-ph-y', Math.round((r.y ?? 0.2) * 100));
  set('master-ph-w', Math.round((r.w ?? 0.9) * 100));
  set('master-ph-h', Math.round((r.h ?? 0.2) * 100));
  set('master-ph-style', def.style || 'body');
  renderMasterView();
}

function updateMasterPh() {
  if (!masterView || !currentDoc || !selectedMasterPhId) return;
  const master = masterOf(currentDoc, layoutOf(currentDoc, canvas.currentSlide()));
  const def = (master?.placeholders || []).find((p) => p.id === selectedMasterPhId);
  if (!def) return;
  const num = (id, lo, hi, dflt) => {
    const v = Number($(id)?.value);
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) / 100 : dflt;
  };
  const before = history.snapshot(currentDoc);
  def.rect = {
    x: num('master-ph-x', 0, 100, def.rect?.x ?? 0.05),
    y: num('master-ph-y', 0, 100, def.rect?.y ?? 0.2),
    w: num('master-ph-w', 2, 100, def.rect?.w ?? 0.9),
    h: num('master-ph-h', 2, 100, def.rect?.h ?? 0.2),
  };
  def.style = $('master-ph-style')?.value || def.style || 'body';
  setDirty(true);
  setStatus('母版占位符已改（未保存）', 'wait');
  renderMasterView();
  commitHistory('修改母版占位符', before);
}

function enterMasterView() {
  if (!currentDoc || masterView) return false;
  ensureModel(currentDoc);
  masterView = true;
  document.body.classList.add('master-view');
  const bar = $('master-bar');
  if (bar) bar.hidden = false;
  selectedMasterPhId = masterOf(currentDoc)?.placeholders?.[0]?.id || null;
  renderMasterView();
  if (selectedMasterPhId) selectMasterPh(selectedMasterPhId);
  setStatus('母版视图：修改占位符后所有使用该母版的页同步变化', 'muted');
  return true;
}

function exitMasterView() {
  if (!masterView) return false;
  masterView = false;
  document.body.classList.remove('master-view');
  const bar = $('master-bar');
  if (bar) bar.hidden = true;
  canvas.render();
  editor.refreshSelection();
  return true;
}

// ---- W2：组合 / 取消组合 / 组内编辑 / 图片裁剪 ----
function groupSelected() {
  if (!currentDoc || masterView) return false;
  const s = canvas.currentSlide();
  const ids = editor.getSelectedIds();
  const blocks = (s?.blocks || []).filter((b) => ids.includes(b.id) && !b.locked);
  if (blocks.length < 2) { setStatus('请选中至少 2 个未锁定块', 'muted'); return false; }
  const g = groupFromBlocks(blocks, newId('g'));
  const keep = new Set(ids);
  const before = history.snapshot(currentDoc);
  s.blocks = s.blocks.filter((b) => !keep.has(b.id));
  s.blocks.push(g);
  canvas.render();
  editor.selectBlock(g.id);
  setDirty(true);
  setStatus(`已组合 ${blocks.length} 个块（未保存）`, 'wait');
  renderSlides(); renderTree(); renderOutline(); renderBlockOptions();
  commitHistory('组合块', before);
  return true;
}

function ungroupSelected() {
  if (!currentDoc || masterView) return false;
  const s = canvas.currentSlide();
  const id = editor.getSelectedId();
  const g = (s?.blocks || []).find((b) => b.id === id && b.type === 'group');
  if (!g) { setStatus('请先选中一个组', 'muted'); return false; }
  const before = history.snapshot(currentDoc);
  const children = ungroupChildren(g);
  const at = s.blocks.indexOf(g);
  s.blocks.splice(at, 1, ...children);
  if (groupEditId === g.id) groupEditId = null;
  canvas.render();
  editor.selectMany(children.map((c) => c.id));
  setDirty(true);
  setStatus(`已取消组合（${children.length} 个块，未保存）`, 'wait');
  renderSlides(); renderTree(); renderOutline(); renderBlockOptions();
  commitHistory('取消组合', before);
  return true;
}

function enterGroup(id) {
  if (!currentDoc || !id) return false;
  const g = canvas.currentSlide()?.blocks.find((b) => b.id === id && b.type === 'group');
  if (!g) return false;
  groupEditId = id;
  canvas.render();
  setStatus('组内编辑：子块可直接拖动；Esc 退出组', 'muted');
  return true;
}

function exitGroup() {
  if (!groupEditId) return false;
  groupEditId = null;
  canvas.render();
  editor.refreshSelection();
  return true;
}

function toggleCrop(id) {
  if (!currentDoc) return false;
  const s = canvas.currentSlide();
  const b = (s?.blocks || []).find((x) => x.id === id && x.type === 'image');
  if (!b) return false;
  cropModeId = cropModeId === id ? null : id;
  // 进入裁剪时确保属性窗格指向该图片，否则 crop-* 会改到上一个选中块。
  if (cropModeId) editor.selectBlock(id);
  canvas.render();
  renderBlockOptions();
  if (cropModeId) setStatus('裁剪模式：在属性窗格调四边；Esc 退出', 'muted');
  return true;
}

// ---- 左侧幻灯片栏（U2：真实缩略图 + 拖拽重排） ----
const THUMB_MIME = {
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
};
function thumbAssetSrc(name, doc) {
  if (!name) return '';
  if (name.startsWith('data:') || /^https?:\/\//.test(name)) return name;
  const bytes = doc?.extras?.[name];
  if (!bytes || bytes.length > 400000) return '';
  const ext = (name.split('.').pop() || '').toLowerCase();
  const mime = THUMB_MIME[ext] || 'application/octet-stream';
  try {
    if (mime === 'image/svg+xml') {
      const text = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
    }
    let bin = '';
    const arr = new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i += 0x8000) bin += String.fromCharCode.apply(null, arr.slice(i, i + 0x8000));
    return `data:${mime};base64,${btoa(bin)}`;
  } catch (_) { return ''; }
}
function thumbBlockHtml(b, doc, pageIndex, total) {
  const r = b.rect || { x: 0, y: 0, w: 0.1, h: 0.1 };
  const pos = `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`;
  const c = b.content || {};
  if (b.type === 'text') {
    const st = ['h1', 'h2', 'note'].includes(c.style) ? c.style : 'body';
    const citeTxt = compilePlain(c.text || '', buildCitationIndex(doc));
    const extra = [
      c.bold === true ? 'font-weight:700' : '',
      c.align ? `text-align:${c.align}` : '',
      resolveTextColor(c.color) ? `color:${resolveTextColor(c.color)}` : '',
    ].filter(Boolean).join(';');
    return `<div class="th-blk th-${st}" style="${pos}${extra ? ';' + extra : ''}">${esc(citeTxt)}</div>`;
  }
  if (b.type === 'chart' || b.type === 'image') {
    const src = thumbAssetSrc(c.asset, doc);
    return src ? `<div class="th-blk th-img" style="${pos}"><img src="${src}" alt="" /></div>`
      : `<div class="th-blk th-missing" style="${pos}"></div>`;
  }
  if (b.type === 'header') {
    const ht = String(c.text || '').replace(/\{title\}/g, doc.manifest?.title || '').replace(/\{page\}/g, pageIndex + 1).replace(/\{total\}/g, total);
    return `<div class="th-blk th-chrome" style="${pos}">${esc(compilePlain(ht, buildCitationIndex(doc)))}</div>`;
  }
  if (b.type === 'footer') {
    const ft = String(c.text || '').replace(/\{title\}/g, doc.manifest?.title || '').replace(/\{page\}/g, pageIndex + 1).replace(/\{total\}/g, total);
    return `<div class="th-blk th-chrome" style="${pos};border-bottom:none;border-top:2px solid #D0D7DE;align-items:flex-start">${esc(compilePlain(ft, buildCitationIndex(doc)))}</div>`;
  }
  if (b.type === 'caption') {
    const pre = c.prefix === '' || c.number === false ? '' : `${c.prefix || '图'} `;
    return `<div class="th-blk th-caption" style="${pos}">${esc(pre + compilePlain(c.text || '', buildCitationIndex(doc)))}</div>`;
  }
  if (b.type === 'refs') {
    return `<div class="th-blk th-refs" style="${pos}">${esc(c.title || '参考文献')}</div>`;
  }
  return `<div class="th-blk th-missing" style="${pos}"></div>`;
}
// U6 性能：大文档（>40 页）缩略图虚拟滚动，仅渲染视口附近 ±3 项 + 上下占位撑高
const SLIDE_VIRTUAL_MIN = 40;
const SLIDE_ITEM_FALLBACK_H = 140;
let slideVirtual = { start: -1, end: -1, active: -1, itemH: SLIDE_ITEM_FALLBACK_H };
let slideScrollRaf = 0;

function slideItemHtml(s, i, slides, active) {
  const title = s.blocks.find((b) => b.type === 'text')?.content?.text || s.name || `第 ${i + 1} 页`;
  const thumb = s.blocks.map((b) => thumbBlockHtml(b, currentDoc, i, slides.length)).join('');
  return `<div class="slide-item ${i === active ? 'active' : ''}${s.hidden === true ? ' is-hidden' : ''}" data-idx="${i}" title="拖动重排页面 · 右键更多操作">
    <div class="slide-thumb"><div class="thumb-stage">${thumb}</div></div>
    <div class="slide-meta">
      <span class="slide-no">${i + 1}</span>
      <span class="name">${esc(title)}</span>
      <span class="cnt">${s.blocks.length} 块</span>${s.hidden === true ? '<span class="slide-badge">隐藏</span>' : ''}
    </div>
    ${slides.length > 1 ? `<button class="slide-del" data-del="${i}" title="删除本页" aria-label="删除第 ${i + 1} 页">×</button>` : ''}
  </div>`;
}

function scaleThumbs(root) {
  // 缩略图按实际容器宽度精确缩放（1920 → thumb 宽）
  root.querySelectorAll('.slide-thumb').forEach((t) => {
    const st = t.querySelector('.thumb-stage');
    const w = t.clientWidth || 170;
    if (st) st.style.transform = `scale(${w / 1920})`;
  });
}

function measureSlideItemH(root) {
  const first = root.querySelector('.slide-item');
  if (first) {
    const h = first.getBoundingClientRect().height + 8; // + margin-bottom
    if (h > 20) return h;
  }
  return SLIDE_ITEM_FALLBACK_H;
}

function slideVirtualRange(root, slides, itemH) {
  const viewH = Math.max(root.clientHeight || 0, 400);
  const scrollTop = root.scrollTop || 0;
  const start = Math.max(0, Math.floor(scrollTop / itemH) - 3);
  const end = Math.min(slides.length, Math.ceil((scrollTop + viewH) / itemH) + 3);
  return { start, end };
}

function renderSlides() {
  const root = $('slide-list');
  if (!root) return;
  if (!currentDoc) { root.innerHTML = '<div class="hint">新建或打开文档后显示</div>'; slideVirtual = { start: -1, end: -1, active: -1, itemH: SLIDE_ITEM_FALLBACK_H }; return; }
  const slides = currentDoc.content.slides;
  const active = canvas.getPageIndex();
  if (slides.length <= SLIDE_VIRTUAL_MIN) {
    root.innerHTML = slides.map((s, i) => slideItemHtml(s, i, slides, active)).join('');
    scaleThumbs(root);
    slideVirtual = { start: 0, end: slides.length, active, itemH: SLIDE_ITEM_FALLBACK_H };
    return;
  }
  const itemH = measureSlideItemH(root);
  let range = slideVirtualRange(root, slides, itemH);
  // 仅当当前页发生变化且滚出渲染窗口时，自动把滚动位置对齐到当前页（用户手动滚动不被拉回）
  if (active !== slideVirtual.active && (active < range.start || active >= range.end)) {
    const viewH = Math.max(root.clientHeight || 0, 400);
    const target = Math.max(0, Math.min(active * itemH - viewH / 2 + itemH / 2, Math.max(0, slides.length * itemH - viewH)));
    root.scrollTop = target;
    range = slideVirtualRange(root, slides, itemH);
  }
  const start = range.start;
  const end = range.end;
  slideVirtual = { start, end, active, itemH };
  root.innerHTML = `<div class="slide-spacer" style="height:${Math.round(start * itemH)}px"></div>`
    + slides.slice(start, end).map((s, k) => slideItemHtml(s, start + k, slides, active)).join('')
    + `<div class="slide-spacer" style="height:${Math.round((slides.length - end) * itemH)}px"></div>`;
  scaleThumbs(root);
}

function onSlideListScroll() {
  if (!currentDoc || currentDoc.content.slides.length <= SLIDE_VIRTUAL_MIN) return;
  if (slideScrollRaf) return;
  slideScrollRaf = requestAnimationFrame(() => {
    slideScrollRaf = 0;
    const root = $('slide-list');
    if (!root || !currentDoc) return;
    const slides = currentDoc.content.slides;
    if (slides.length <= SLIDE_VIRTUAL_MIN) return;
    const itemH = slideVirtual.itemH || SLIDE_ITEM_FALLBACK_H;
    const { start, end } = slideVirtualRange(root, slides, itemH);
    const active = canvas.getPageIndex();
    if (start === slideVirtual.start && end === slideVirtual.end && active === slideVirtual.active) return;
    renderSlides();
  });
}

// 拖拽重排页面（Pointer Events，规避 WebView2 下 HTML5 原生拖放失效）
const slideListEl = $('slide-list');
let slideDrag = null;
let suppressSlideClickUntil = 0;
slideListEl.addEventListener('scroll', onSlideListScroll, { passive: true });

function clearSlideDragUI() {
  slideListEl.querySelectorAll('.slide-item.dragging, .slide-item.drop-before, .slide-item.drop-after')
    .forEach((n) => n.classList.remove('dragging', 'drop-before', 'drop-after'));
  document.body.classList.remove('slide-dragging');
}
function slideInsertIndexAt(y) {
  const items = Array.from(slideListEl.querySelectorAll('.slide-item'));
  for (let i = 0; i < items.length; i++) {
    const r = items[i].getBoundingClientRect();
    if (y < r.top + r.height / 2) return i;
  }
  return items.length;
}
slideListEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !currentDoc) return;
  const item = e.target.closest('.slide-item');
  if (!item || e.target.closest('[data-del]')) return;
  slideDrag = { from: Number(item.dataset.idx), x: e.clientX, y: e.clientY, pointerId: e.pointerId, active: false, insertAt: null };
  try { slideListEl.setPointerCapture(e.pointerId); } catch (_) {}
});
slideListEl.addEventListener('pointermove', (e) => {
  if (!slideDrag || e.pointerId !== slideDrag.pointerId) return;
  if (!slideDrag.active) {
    if (Math.hypot(e.clientX - slideDrag.x, e.clientY - slideDrag.y) < 5) return;
    slideDrag.active = true;
    document.body.classList.add('slide-dragging');
  }
  e.preventDefault();
  const insertAt = slideInsertIndexAt(e.clientY);
  slideDrag.insertAt = insertAt;
  const items = Array.from(slideListEl.querySelectorAll('.slide-item'));
  items.forEach((n) => n.classList.add('dragging'));
  items.forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  if (insertAt < items.length) items[insertAt].classList.add('drop-before');
  else if (items.length) items[items.length - 1].classList.add('drop-after');
});
function finishSlideDrag(e, cancel) {
  if (!slideDrag || (e && e.pointerId !== slideDrag.pointerId)) return;
  const st = slideDrag;
  slideDrag = null;
  try { slideListEl.releasePointerCapture(st.pointerId); } catch (_) {}
  const insertAt = cancel ? st.from : (st.insertAt ?? slideInsertIndexAt(e ? e.clientY : st.y));
  const to = insertAt > st.from ? insertAt - 1 : insertAt;
  clearSlideDragUI();
  if (st.active) {
    suppressSlideClickUntil = Date.now() + 250;
    if (to !== st.from) reorderSlide(st.from, to);
  }
}
slideListEl.addEventListener('pointerup', (e) => finishSlideDrag(e, false));
slideListEl.addEventListener('pointercancel', (e) => finishSlideDrag(e, true));

function reorderSlide(from, to) {
  if (!currentDoc) return false;
  const slides = currentDoc.content.slides;
  if (!Number.isInteger(from) || !Number.isInteger(to)) return false;
  if (from < 0 || from >= slides.length || to < 0 || to >= slides.length || from === to) return false;
  return withHistory(from < to ? '下移页面' : '上移页面', () => {
    const activeSlide = canvas.currentSlide();
    const [moved] = slides.splice(from, 1);
    slides.splice(to, 0, moved);
    const newIndex = activeSlide ? Math.max(0, slides.indexOf(activeSlide)) : 0;
    canvas.setDocument(currentDoc, true);
    canvas.goto(newIndex);
    setDirty(true);
    updatePageChrome();
    renderSlides();
    setStatus(`已重排页面：第 ${from + 1} 页 → 第 ${to + 1} 页（未保存）`, 'wait');
    return true;
  });
}

$('slide-list').addEventListener('click', (e) => {
  if (Date.now() < suppressSlideClickUntil) return;
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    const idx = Number(del.dataset.del);
    if (!currentDoc || currentDoc.content.slides.length <= 1) return;
    withHistory('删除页', () => {
      if (canvas.deleteSlide(idx)) {
        setDirty(true);
        setStatus('已删除本页（未保存）', 'wait');
        renderSlides(); updatePageChrome(); syncNotes(); renderTree(); renderOutline();
      }
    });
    return;
  }
  const item = e.target.closest('.slide-item');
  if (item) canvas.goto(Number(item.dataset.idx));
});

function addSlide() {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
  withHistory('新建页', () => {
    const n = currentDoc.content.slides.length + 1;
    const stamp = Date.now().toString(36);
    canvas.addSlide({
      id: `s${stamp}`, name: `第 ${n} 页`, notes: '',
      blocks: [{
        id: `t${stamp}`, type: 'text', layer: 'layout',
        rect: { x: 0.06, y: 0.06, w: 0.88, h: 0.12 },
        content: { text: `新幻灯片 ${n}`, style: 'h1' },
      }],
    });
    setDirty(true);
    setStatus(`已新增第 ${n} 页（未保存）`, 'wait');
    renderSlides(); updatePageChrome(); syncNotes(); renderTree(); renderOutline();
  });
}

// ---- 本页大纲 ----
function renderOutline() {
  const root = $('outline-list');
  const s = canvas.currentSlide();
  if (!s) { root.innerHTML = '<span class="muted">—</span>'; return; }
  const texts = s.blocks.filter((b) => b.type === 'text');
  root.innerHTML = texts.length
    ? texts.map((b, i) => `<div class="outline-item" data-block="${esc(b.id)}">${i + 1}. ${esc(b.content?.text || '(空)')}</div>`).join('')
    : '<span class="muted">本页无文本块</span>';
}

$('outline-list').addEventListener('click', (e) => {
  const item = e.target.closest('[data-block]');
  if (!item) return;
  const id = item.dataset.block;
  if (editor.selectBlock(id)) {
    const el = Array.from(canvas.slide.querySelectorAll('.hb-block')).find((n) => n.dataset.blockId === id);
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    setStatus('已从大纲选中文本块', 'muted');
  }
});

// ---- 备注（画布下方）----
function syncNotes() {
  const s = canvas.currentSlide();
  $('notes').value = s?.notes || '';
  $('notes').disabled = !s;
  $('notes-mark').textContent = s
    ? `第 ${canvas.getPageIndex() + 1} 页 · 保存在 content.json`
    : '按页保存在 content.json';
}
$('notes').addEventListener('focus', () => beginHistory());
$('notes').addEventListener('input', () => {
  const s = canvas.currentSlide();
  if (!s) return;
  s.notes = $('notes').value;
  setDirty(true);
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => setStatus('备注已改（未保存）', 'wait'), 100);
});
$('notes').addEventListener('blur', () => {
  if (pendingSnap) { commitHistory('编辑备注'); updateMiniToolbar(); }
});

// ---- 结构树 ----
function renderTree() {
  const sp = window.__hbScripts;
  if (sp) { sp.renderFileList(); sp.renderBindHint(); }
  const root = $('tree');
  if (!currentDoc) { root.innerHTML = '<span class="muted">无文档</span>'; return; }
  const s = canvas.currentSlide();
  const lines = [];
  lines.push(`<div>画布 <code>${esc(currentDoc.manifest.canvas)}</code></div>`);
  lines.push(`<div>数据源 ${currentDoc.sources.sources.length} · 规则 ${currentDoc.annotations.rules.length} · 资源 ${Object.keys(currentDoc.extras).length}</div>`);
  lines.push(`<div>本页 <code>${esc(s?.id || '—')}</code> · ${s?.blocks.length || 0} 块</div>`);
  for (const b of s?.blocks || []) {
    const r = b.rect;
    const tag = (b.type === 'image' || b.type === 'chart') ? String(b.content?.asset || '未导入').split('/').pop()
      : b.type === 'refs' ? `参考文献 ${resolveRefsItems(b, currentDoc).length} 条`
      : String(b.content?.text || '').slice(0, 12);
    lines.push(`<div class="item">${esc(b.id)} · ${esc(b.type)} · (${r.x.toFixed(2)},${r.y.toFixed(2)}) ${r.w.toFixed(2)}×${r.h.toFixed(2)} ${esc(tag)}</div>`);
  }
  root.innerHTML = lines.join('');
}

// ---- 数据视图（供标注求值） ----
function deriveDataView(doc) {
  if (!doc?.extras) return null;
  for (const [name, bytes] of Object.entries(doc.extras)) {
    if (!name.startsWith('cache/') || !name.endsWith('.json') || name.startsWith('cache/tables/')) continue;
    try {
      const text = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
      const j = JSON.parse(text);
      if (j && Array.isArray(j.columns) && j.columns.every((c) => typeof c === 'string') && Array.isArray(j.rows)) return j;
    } catch (_) { /* 忽略损坏缓存 */ }
  }
  return null;
}

// ---- P5 标注层 ----
function setAnStatus(text, cls = 'muted') {
  const el = $('an-status');
  if (!el) return;
  el.className = cls;
  el.textContent = text;
}

function applyAnnotations() {
  if (!currentDoc) { setAnStatus('—'); return; }
  const res = renderAnnotations(canvas.slide, currentDoc, currentDataView);
  lastAnErrors = res.errors || [];
  lastAnHits = res.hits || {};
  if (!currentDataView) {
    setAnStatus(lastAnErrors.length ? `规则异常 ${lastAnErrors.length} 条：${lastAnErrors[0].message}` : '等待数据视图（刷新数据后生效）',
      lastAnErrors.length ? 'fail' : 'muted');
  } else if (lastAnErrors.length) {
    setAnStatus(`已应用 ${res.applied} 处 · 规则异常 ${lastAnErrors.length} 条：${lastAnErrors[0].message}`, 'fail');
  } else {
    setAnStatus(`已应用 ${res.applied} 处标注`, 'ok');
  }
  renderRules();
  updateDataHealth();
}

/** 状态栏数据健康徽标（左侧圆点 + 文案，随数据/规则状态联动） */
function updateDataHealth() {
  const wrap = document.querySelector('.status-health');
  const label = $('status-data');
  if (!wrap || !label) return;
  if (!currentDoc) {
    wrap.className = 'status-health';
    label.textContent = '数据 —';
    wrap.title = '';
    return;
  }
  const rows = currentDataView?.row_count ?? (Array.isArray(currentDataView?.rows) ? currentDataView.rows.length : '?');
  const rules = (currentDoc.annotations?.rules || []).length;
  const srcs = (currentDoc.sources?.sources || []).length;
  if (lastAnErrors.length) {
    wrap.className = 'status-health fail';
    label.textContent = `数据 ${rows} 行 · 规则异常 ${lastAnErrors.length}`;
    wrap.title = lastAnErrors[0].message || '';
  } else if (currentDataView) {
    wrap.className = 'status-health ok';
    label.textContent = `数据 ${rows} 行${rules ? ` · ${rules} 规则` : ''}`;
    wrap.title = '数据快照已载入';
  } else if (srcs) {
    wrap.className = 'status-health wait';
    label.textContent = '数据 待刷新';
    wrap.title = '已有数据源但尚未生成数据视图';
  } else {
    wrap.className = 'status-health';
    label.textContent = `数据 未接入${rules ? ` · ${rules} 规则` : ''}`;
    wrap.title = '尚未配置数据源';
  }
}

function targetBlocksOfDoc(apply) {
  const out = [];
  if (!currentDoc) return out;
  const kinds = apply === 'text' ? ['text']
    : apply === 'image' ? ['image']
    : ['chart', 'table'];
  currentDoc.content.slides.forEach((s, si) => {
    for (const b of s.blocks || []) {
      if (kinds.includes(b.type)) out.push({ id: b.id, slide: si + 1, type: b.type });
    }
  });
  return out;
}
function chartBlocksOfDoc() { return targetBlocksOfDoc('data').filter((x) => x.type === 'chart'); }

const BLOCK_TYPE_LABEL = { chart: '图表', table: '表格', text: '文字', image: '图片' };
/** 切换「应用于」类型：显示对应字段行、重建目标下拉。 */
function onApplyChange() {
  const apply = $('an-apply')?.value || 'data';
  document.querySelectorAll('.an-only-data, .an-only-text, .an-only-image').forEach((row) => {
    row.style.display = row.classList.contains(`an-only-${apply}`) ? '' : 'none';
  });
  const targetSel = $('an-target');
  if (!targetSel) return;
  const blocks = targetBlocksOfDoc(apply);
  const prev = targetSel.value;
  targetSel.innerHTML = blocks.length
    ? blocks.map((b) => `<option value="${esc(b.id)}">${esc(b.id)} · ${BLOCK_TYPE_LABEL[b.type] || b.type}（第 ${b.slide} 页）</option>`).join('')
    : `<option value="">（暂无可标注的${apply === 'text' ? '文字' : apply === 'image' ? '图片' : '图表/表格'}块）</option>`;
  if (blocks.some((b) => b.id === prev)) targetSel.value = prev;
}

function renderRules() {
  const doc = currentDoc;
  const list = $('rule-list');
  const targetSel = $('an-target');
  if (!doc || !list || !targetSel) return;

  // 目标块下拉（按当前「应用于」类型过滤；保留当前选择）
  const apply = $('an-apply')?.value || 'data';
  const blocks = targetBlocksOfDoc(apply);
  const prevTarget = targetSel.value;
  targetSel.innerHTML = blocks.length
    ? blocks.map((b) => `<option value="${esc(b.id)}">${esc(b.id)} · ${BLOCK_TYPE_LABEL[b.type] || b.type}（第 ${b.slide} 页）</option>`).join('')
    : `<option value="">（暂无可标注的${apply === 'text' ? '文字' : apply === 'image' ? '图片' : '图表/表格'}块）</option>`;
  if (blocks.some((b) => b.id === prevTarget)) targetSel.value = prevTarget;

  const errById = new Map(lastAnErrors.map((e) => [e.ruleId, e.message]));
  const rules = doc.annotations?.rules || [];
  if (!rules.length) {
    list.innerHTML = '<div class="hint">暂无规则。可用上方模板快速填写，例如 when 填 <code>y == max(y)</code>，do 选 marker，标签填「峰值」。</div>';
    return;
  }
  list.innerHTML = rules.map((r, i) => {
    const err = errById.get(r.id);
    const apply = r.apply || 'data';
    const doTxt = apply === 'text' ? `样式「${r.do?.style || 'note'}」`
      : apply === 'image' ? `变换${r.do?.transform?.rotate ? ` ${r.do.transform.rotate}°` : ''}${r.do?.transform?.flip_h ? ' 水平翻' : ''}${r.do?.transform?.flip_v ? ' 垂直翻' : ''}`
      : `${r.do?.kind || 'marker'}${r.do?.label ? `「${r.do.label}」` : ''}`;
    const cond = apply === 'data' ? esc(r.when) : esc(`${r.match?.mode || 'wildcard'}:${r.match?.pattern || ''}`);
    const hits = lastAnHits[r.id] || 0;
    const disabled = r.enabled === false;
    return `<div class="rule-item ${editingRuleId === r.id ? 'active' : ''} ${err ? 'err' : ''} ${disabled ? 'disabled' : ''}" data-rule="${esc(r.id)}">
      <button class="rule-del" data-del="${esc(r.id)}" title="删除规则">×</button>
      <div><input type="checkbox" class="rule-enable" data-toggle-rule="${esc(r.id)}" ${disabled ? '' : 'checked'} title="启用 / 停用规则" /> <b>${esc(r.id)}</b> · <span class="rule-apply-tag">${apply === 'text' ? '文字' : apply === 'image' ? '图片' : '数据'}</span> · 目标 <code>${esc(r.target)}</code>${apply === 'data' ? ` · ${esc(r.scope)}` : ''} · <span class="rule-hit">${disabled ? '已停用' : err ? '异常' : `命中 ${hits} 处`}</span></div>
      <div><code>${cond}</code> → ${esc(doTxt)}</div>
      <div class="rule-layer-ops"><button data-rule-up="${esc(r.id)}" ${i === 0 ? 'disabled' : ''} title="上移（图层顺序）">↑</button><button data-rule-down="${esc(r.id)}" ${i === rules.length - 1 ? 'disabled' : ''} title="下移（图层顺序）">↓</button></div>
      ${err ? `<div style="color:#CF222E">异常：${esc(err)}</div>` : ''}
    </div>`;
  }).join('');
}

function resetRuleForm() {
  editingRuleId = null;
  const tpl = $('an-template'); if (tpl) tpl.value = '';
  if ($('an-apply')) $('an-apply').value = 'data';
  $('an-when').value = '';
  $('an-label').value = '';
  $('an-fill').value = '';
  if ($('an-match')) $('an-match').value = '';
  if ($('an-match-mode')) $('an-match-mode').value = 'wildcard';
  if ($('an-match-field')) $('an-match-field').value = 'alt';
  if ($('an-style')) $('an-style').value = 'note';
  if ($('an-rotate')) $('an-rotate').value = '0';
  if ($('an-scale')) $('an-scale').value = '1';
  if ($('an-flip-h')) $('an-flip-h').checked = false;
  if ($('an-flip-v')) $('an-flip-v').checked = false;
  if ($('an-auto-fit')) $('an-auto-fit').checked = false;
  $('btn-add-rule').textContent = '添加规则';
  $('btn-add-rule').classList.add('primary');
  onApplyChange();
}

function loadRuleToForm(rule) {
  editingRuleId = rule.id;
  const apply = rule.apply || 'data';
  if ($('an-apply')) $('an-apply').value = apply;
  onApplyChange();
  const blocks = targetBlocksOfDoc(apply);
  if (blocks.some((b) => b.id === rule.target)) $('an-target').value = rule.target;
  else { const opt = document.createElement('option'); opt.value = rule.target; opt.textContent = rule.target; $('an-target').appendChild(opt); $('an-target').value = rule.target; }
  $('an-scope').value = rule.scope || 'point';
  $('an-when').value = rule.when || '';
  if ($('an-match-mode')) $('an-match-mode').value = rule.match?.mode || 'wildcard';
  if ($('an-match')) $('an-match').value = rule.match?.pattern || '';
  if ($('an-match-field')) $('an-match-field').value = rule.match?.field || 'alt';
  if ($('an-style')) $('an-style').value = rule.do?.style || 'note';
  if ($('an-rotate')) $('an-rotate').value = rule.do?.transform?.rotate || 0;
  if ($('an-scale')) $('an-scale').value = rule.do?.transform?.scale || 1;
  if ($('an-flip-h')) $('an-flip-h').checked = !!rule.do?.transform?.flip_h;
  if ($('an-flip-v')) $('an-flip-v').checked = !!rule.do?.transform?.flip_v;
  if ($('an-auto-fit')) $('an-auto-fit').checked = !!rule.do?.transform?.auto_fit;
  $('an-kind').value = rule.do?.kind || 'marker';
  $('an-label').value = rule.do?.label || '';
  $('an-fill').value = rule.do?.fill || '';
  $('btn-add-rule').textContent = '更新规则';
  renderRules();
}

function nextRuleId() {
  const rules = currentDoc?.annotations?.rules || [];
  let i = 1;
  while (rules.some((r) => r.id === `r${i}`)) i++;
  return `r${i}`;
}

function onSaveRule() {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
  const target = $('an-target').value;
  const apply = $('an-apply')?.value || 'data';
  if (!target) { setAnStatus(`没有可标注的${apply === 'text' ? '文字' : apply === 'image' ? '图片' : '图表/表格'}块`, 'fail'); return; }

  // 按应用类型组装规则：data 保持原结构（旧断言依赖），text/image 新增字段
  let extra = {};
  if (apply === 'data') {
    const when = $('an-when').value.trim();
    if (!when) { setAnStatus('when 表达式不能为空', 'fail'); return; }
    extra = {
      scope: $('an-scope').value,
      when,
      do: { kind: $('an-kind').value, label: $('an-label').value.trim() || undefined, fill: $('an-fill').value.trim() || undefined },
    };
  } else if (apply === 'text') {
    const pattern = $('an-match').value.trim();
    if (!pattern) { setAnStatus('匹配表达式不能为空', 'fail'); return; }
    extra = {
      match: { mode: $('an-match-mode').value, pattern },
      do: { style: $('an-style').value, label: $('an-label').value.trim() || undefined },
    };
  } else {
    const pattern = $('an-match').value.trim();
    if (!pattern) { setAnStatus('匹配表达式不能为空', 'fail'); return; }
    const transform = {
      rotate: Number($('an-rotate').value) || 0,
      scale: Number($('an-scale').value) || 1,
      flip_h: $('an-flip-h').checked,
      flip_v: $('an-flip-v').checked,
      auto_fit: $('an-auto-fit').checked,
    };
    extra = {
      match: { mode: $('an-match-mode').value, pattern, field: $('an-match-field').value },
      do: { transform },
    };
  }

  const isEdit = !!editingRuleId;
  withHistory(isEdit ? '更新规则' : '添加规则', () => {
    const rules = currentDoc.annotations.rules || (currentDoc.annotations.rules = []);
    if (editingRuleId) {
      const r = rules.find((x) => x.id === editingRuleId);
      if (r) { Object.assign(r, { target, apply }, extra); }
    } else {
      rules.push({ id: nextRuleId(), target, apply, note: '', enabled: true, ...extra });
    }
    setDirty(true);
    setStatus(isEdit ? '规则已更新（未保存）' : '规则已添加（未保存）', 'wait');
    resetRuleForm();
    applyAnnotations();
  });
}

function onDeleteRule(id) {
  if (!currentDoc) return;
  const rules = currentDoc.annotations.rules || [];
  const idx = rules.findIndex((r) => r.id === id);
  if (idx < 0) return;
  withHistory('删除规则', () => {
    rules.splice(idx, 1);
    if (editingRuleId === id) resetRuleForm();
    setDirty(true);
    setStatus('规则已删除（未保存）', 'wait');
    applyAnnotations();
  });
}

// ================= U2：撤销/重做、剪贴板、对齐分布、层级、锁定、文本格式 =================
function applyHistoryDoc(nextDoc, label, isUndo) {
  if (!nextDoc) return;
  currentDoc = nextDoc;
  currentDataView = deriveDataView(nextDoc);
  const at = activeTab();
  if (at) { at.doc = nextDoc; at.dataView = currentDataView; }
  pendingSnap = null;
  nudgeActive = false; clearTimeout(nudgeTimer); nudgeTimer = null;
  editingRuleId = null; resetRuleForm();
  const welcome = $('welcome'); if (welcome) welcome.hidden = true;
  editor.setDocument(nextDoc);
  canvas.setDocument(nextDoc, true); // 触发重绘 + 标注重算 + 缩略图/大纲刷新
  $('doc-title').value = nextDoc.manifest?.title || '';
  $('doc-canvas').value = nextDoc.manifest?.canvas || 'slide-16x9';
  const src = (nextDoc.sources?.sources || [])[0];
  if (src) {
    selectedSourceId = src.id;
    if ($('ds-source')) $('ds-source').value = src.id;
    if (src.path) $('ds-csv').value = resolveDocRelative(docPathValue(), src.path);
  }
  syncDataFilePill();
  syncLayoutPanel();
  updatePageChrome();
  syncNotes();
  renderSlides();
  renderOutline();
  renderTree();
  renderBlockOptions();
  renderSourceWorkbench();
  updateDataHealth();
  updateMiniToolbar();
  scripts.syncDoc(currentChartScript());
  refsPane?.render?.();
  const atSaved = isDocAtSavedPoint();
  setDirty(!atSaved);
  setStatus(`${isUndo ? '已撤销' : '已重做'}：${label}${atSaved ? '（已回到保存点）' : '（未保存）'}`, 'wait');
  updateUndoButtons();
}

function onUndo() {
  if (!currentDoc) return;
  if (nudgeActive) commitHistory('微调位置');
  pendingSnap = null;
  const r = history.undo(currentDoc);
  if (!r) { setStatus('没有可撤销的操作', 'muted'); return; }
  applyHistoryDoc(r.doc, r.label, true);
}
function onRedo() {
  if (!currentDoc) return;
  if (nudgeActive) commitHistory('微调位置');
  pendingSnap = null;
  const r = history.redo(currentDoc);
  if (!r) { setStatus('没有可重做的操作', 'muted'); return; }
  applyHistoryDoc(r.doc, r.label, false);
}

// ---- 块级剪贴板 ----
const ID_PREFIX = { text: 't', image: 'img', chart: 'chart', header: 'hd', footer: 'ft', caption: 'cap', refs: 'ref', table: 'tbl' };
function selectedBlocksList() {
  const s = canvas.currentSlide();
  if (!s) return [];
  const set = new Set(editor.getSelectedIds());
  return s.blocks.filter((b) => set.has(b.id));
}
function copyPlainTextOf(blocks) {
  const texts = blocks.filter((b) => typeof b.content?.text === 'string' && b.content.text).map((b) => b.content.text);
  if (texts.length && navigator.clipboard?.writeText) {
    try { navigator.clipboard.writeText(texts.join('\n')).catch(() => {}); } catch (_) {}
  }
}
function copySelected() {
  const blocks = selectedBlocksList();
  if (!blocks.length) { setStatus('请先选中要复制的块', 'muted'); return false; }
  clipboardBlocks = JSON.parse(JSON.stringify(blocks));
  copyPlainTextOf(blocks);
  setStatus(`已复制 ${blocks.length} 个块`, 'ok');
  return true;
}
function cutSelected() {
  const blocks = selectedBlocksList();
  if (!blocks.length) { setStatus('请先选中要剪切的块', 'muted'); return false; }
  clipboardBlocks = JSON.parse(JSON.stringify(blocks));
  copyPlainTextOf(blocks);
  nextDeleteLabel = '剪切';
  const ok = editor.deleteSelected();
  if (!ok) nextDeleteLabel = '';
  setStatus(ok ? `已剪切 ${blocks.length} 个块` : '选中的块已锁定，无法剪切', ok ? 'ok' : 'muted');
  return ok;
}
function cloneBlocksForInsert(srcBlocks, offset) {
  const allIds = new Set(currentDoc.content.slides.flatMap((sl) => (sl.blocks || []).map((b) => b.id)));
  return srcBlocks.map((src) => {
    const b = JSON.parse(JSON.stringify(src));
    const prefix = ID_PREFIX[b.type] || 'b';
    let i = 1;
    while (allIds.has(`${prefix}${i}`)) i++;
    b.id = `${prefix}${i}`;
    allIds.add(b.id);
    b.rect = { ...b.rect, x: b.rect.x + offset, y: b.rect.y + offset };
    return b;
  });
}
function insertClonedBlocks(srcBlocks, offset, label) {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return false; }
  const s = canvas.currentSlide();
  if (!s) return false;
  const before = history.snapshot(currentDoc);
  const clones = cloneBlocksForInsert(srcBlocks, offset);
  let replacedChrome = 0;
  for (const c of clones) {
    if (c.type === 'header' || c.type === 'footer') {
      const oldIdx = s.blocks.findIndex((b) => b.type === c.type);
      if (oldIdx >= 0) { s.blocks.splice(oldIdx, 1); replacedChrome++; }
    }
    s.blocks.push(c);
  }
  canvas.render();
  editor.selectMany(clones.map((c) => c.id));
  setDirty(true);
  commitHistory(label, before);
  renderTree(); renderOutline(); renderSlides();
  setStatus(`${label} ${clones.length} 个块${replacedChrome ? '（已替换本页原有页眉/页脚）' : ''}（未保存）`, 'wait');
  return true;
}
function pasteBlocks() {
  if (!clipboardBlocks?.length) { setStatus('剪贴板为空：先用 Ctrl+C 复制块', 'muted'); return false; }
  return insertClonedBlocks(clipboardBlocks, 0.02, '粘贴块');
}
function duplicateSelected() {
  const blocks = selectedBlocksList();
  if (!blocks.length) { setStatus('请先选中要复制的块', 'muted'); return false; }
  return insertClonedBlocks(blocks, 0.02, '快速复制');
}

// ---- 对齐 / 分布 / 等宽等高 ----
const ARRANGE_LABELS = {
  left: '左对齐', hcenter: '水平居中', right: '右对齐',
  top: '顶对齐', vcenter: '垂直居中', bottom: '底对齐',
};
function movableSelectedBlocks() {
  return selectedBlocksList().filter((b) => !b.locked);
}
function alignSelected(mode) {
  const blocks = movableSelectedBlocks();
  if (!blocks.length) { setStatus('请先选中要排列的块（已锁定的块不参与）', 'muted'); return false; }
  const bounds = blocks.length > 1 ? unionRect(blocks.map((b) => b.rect)) : { x: 0, y: 0, w: 1, h: 1 };
  return withHistory(ARRANGE_LABELS[mode] || '对齐', () => {
    alignRects(blocks, mode, bounds);
    canvas.render();
    setDirty(true);
    setStatus(`已${ARRANGE_LABELS[mode]} ${blocks.length} 个块（未保存）`, 'wait');
    return true;
  });
}
function distributeSelected(axis) {
  const blocks = movableSelectedBlocks();
  if (blocks.length < 3) { setStatus('分布需要选中至少 3 个未锁定块', 'fail'); return false; }
  const label = axis === 'h' ? '水平等距分布' : '垂直等距分布';
  return withHistory(label, () => {
    distributeRects(blocks, axis);
    canvas.render();
    setDirty(true);
    setStatus(`已${label}（未保存）`, 'wait');
    return true;
  });
}
function equalizeSelected(dim) {
  const blocks = movableSelectedBlocks();
  if (blocks.length < 2) { setStatus('等宽/等高需要选中至少 2 个未锁定块', 'fail'); return false; }
  const label = dim === 'w' ? '统一宽度' : '统一高度';
  return withHistory(label, () => {
    equalizeRects(blocks, dim);
    canvas.render();
    setDirty(true);
    setStatus(`已${label}（未保存）`, 'wait');
    return true;
  });
}

// ---- 层级 / 锁定 ----
function reorderZ(action) {
  const ids = editor.getSelectedIds();
  if (!ids.length) { setStatus('请先选中块', 'muted'); return false; }
  const s = canvas.currentSlide();
  if (!s) return false;
  const set = new Set(ids);
  const label = { front: '置于顶层', back: '置于底层', raise: '上移一层', lower: '下移一层' }[action] || '调整层级';
  return withHistory(label, () => {
    if (action === 'front') {
      const sel = s.blocks.filter((b) => set.has(b.id));
      s.blocks = s.blocks.filter((b) => !set.has(b.id)).concat(sel);
    } else if (action === 'back') {
      const sel = s.blocks.filter((b) => set.has(b.id));
      s.blocks = sel.concat(s.blocks.filter((b) => !set.has(b.id)));
    } else if (action === 'raise') {
      for (let i = s.blocks.length - 2; i >= 0; i--) {
        if (set.has(s.blocks[i].id) && !set.has(s.blocks[i + 1].id)) {
          [s.blocks[i], s.blocks[i + 1]] = [s.blocks[i + 1], s.blocks[i]];
        }
      }
    } else if (action === 'lower') {
      for (let i = 1; i < s.blocks.length; i++) {
        if (set.has(s.blocks[i].id) && !set.has(s.blocks[i - 1].id)) {
          [s.blocks[i], s.blocks[i - 1]] = [s.blocks[i - 1], s.blocks[i]];
        }
      }
    }
    canvas.render();
    setDirty(true);
    setStatus(`已${label}（未保存）`, 'wait');
    return true;
  });
}
function toggleLockSelected() {
  const blocks = selectedBlocksList();
  if (!blocks.length) { setStatus('请先选中块', 'muted'); return false; }
  const toLock = !blocks.every((b) => b.locked === true);
  return withHistory(toLock ? '锁定块' : '解锁块', () => {
    for (const b of blocks) {
      if (toLock) b.locked = true; else delete b.locked;
    }
    canvas.render();
    setDirty(true);
    setStatus(toLock ? '已锁定选中块（不可拖动/缩放/编辑，可解锁）' : '已解锁选中块', 'wait');
    renderBlockOptions();
    return true;
  });
}

// ---- 文本格式（块级：样式 / 加粗 / 对齐 / 颜色） ----
function selectedTextBlocks() {
  return selectedBlocksList().filter((b) => b.type === 'text' && !b.locked);
}
function currentPrimaryTextBlock() {
  const ids = editor.getSelectedIds();
  if (ids.length !== 1) return null;
  const b = canvas.currentSlide()?.blocks.find((x) => x.id === ids[0]);
  return b && b.type === 'text' ? b : null;
}
function applyTextFormat(patch, label, { removeKeys = [] } = {}) {
  const blocks = selectedTextBlocks();
  if (!blocks.length) { setStatus('请先选中一个未锁定的文本块', 'muted'); return false; }
  return withHistory(label, () => {
    for (const b of blocks) {
      b.content = b.content || {};
      Object.assign(b.content, patch);
      for (const k of removeKeys) delete b.content[k];
    }
    canvas.render();
    setDirty(true);
    setStatus(`${label}（未保存）`, 'wait');
    renderBlockOptions();
    updateMiniToolbar();
    return true;
  });
}
function setTextStyle(style) {
  if (!selectedTextBlocks().length) return false;
  return applyTextFormat({ style }, `文本样式：${({ h1: '标题', h2: '副标题', body: '正文', note: '说明' })[style] || style}`);
}
function toggleBold() {
  const b = currentPrimaryTextBlock();
  if (!b) { setStatus('请先选中一个文本块', 'muted'); return false; }
  return applyTextFormat({ bold: b.content?.bold === true ? false : true }, b.content?.bold === true ? '取消加粗' : '加粗');
}
function setTextAlign(align) {
  const map = { left: '左对齐', center: '居中', right: '右对齐' };
  return applyTextFormat({ align }, `文本${map[align] || align}`);
}
function setTextColor(name) {
  if (!selectedTextBlocks().length) return false;
  const label = name ? `文字颜色：${name}` : '文字颜色：默认';
  if (!name) return applyTextFormat({}, '文字颜色：默认', { removeKeys: ['color'] });
  return applyTextFormat({ color: name }, label);
}

function updateTextControls() {
  const b = currentPrimaryTextBlock();
  const has = !!b;
  const styleSel = $('text-style'), colorSel = $('text-color');
  if (styleSel) { styleSel.disabled = !has; if (has) styleSel.value = ['h1', 'h2', 'note'].includes(b.content?.style) ? b.content.style : 'body'; }
  if (colorSel) {
    colorSel.disabled = !has;
    if (has) colorSel.value = TEXT_COLORS[b.content?.color] ? b.content.color : '';
  }
  for (const id of ['btn-bold', 'btn-align-left', 'btn-align-center', 'btn-align-right']) {
    const el = $(id);
    if (el) el.disabled = !has;
  }
  const boldBtn = $('btn-bold');
  if (boldBtn) boldBtn.classList.toggle('active', !!(has && b.content?.bold === true));
  const al = has ? (b.content?.align || 'left') : '';
  for (const [id, mode] of [['btn-align-left', 'left'], ['btn-align-center', 'center'], ['btn-align-right', 'right']]) {
    const el = $(id);
    if (el) el.classList.toggle('active', al === mode);
  }
}

// ---- 选中文本块迷你工具栏 ----
const TEXT_LIKE = ['text', 'header', 'footer', 'caption', 'refs'];
function updateMiniToolbar() {
  const bar = $('mini-toolbar');
  if (!bar) return;
  const ids = editor.getSelectedIds();
  const s = canvas.currentSlide();
  const b = ids.length === 1 && s ? s.blocks.find((x) => x.id === ids[0]) : null;
  if (!b || !TEXT_LIKE.includes(b.type) || b.locked) { bar.hidden = true; return; }
  const isText = b.type === 'text';
  bar.hidden = false;
  bar.dataset.blockId = b.id;
  const set = (id, fn) => { const el = $(id); if (el) fn(el); };
  set('mini-style', (el) => {
    el.disabled = !isText; el.style.display = isText ? '' : 'none';
    if (isText) el.value = ['h1', 'h2', 'note'].includes(b.content?.style) ? b.content.style : 'body';
  });
  set('mini-color', (el) => {
    el.disabled = !isText; el.style.display = isText ? '' : 'none';
    if (isText) el.value = TEXT_COLORS[b.content?.color] ? b.content.color : '';
  });
  for (const id of ['mini-bold', 'mini-italic', 'mini-underline', 'mini-strike', 'mini-clear', 'mini-size',
    'mini-align-left', 'mini-align-center', 'mini-align-right']) {
    set(id, (el) => { el.disabled = !isText; el.style.display = isText ? '' : 'none'; });
  }
  set('mini-bold', (el) => el.classList.toggle('active', !!(isText && b.content?.bold === true)));
  const firstMark = (b.content?.runs || [])[0]?.m || {};
  set('mini-italic', (el) => el.classList.toggle('active', !!(isText && firstMark.i)));
  set('mini-underline', (el) => el.classList.toggle('active', !!(isText && firstMark.u)));
  set('mini-strike', (el) => el.classList.toggle('active', !!(isText && firstMark.strike)));
  set('mini-size', (el) => { el.value = firstMark.size ? String(Math.round(firstMark.size / 2)) : ''; });
  const al = b.content?.align || 'left';
  for (const [id, mode] of [['mini-align-left', 'left'], ['mini-align-center', 'center'], ['mini-align-right', 'right']]) {
    set(id, (el) => el.classList.toggle('active', isText && al === mode));
  }
  const el = Array.from(canvas.slide.querySelectorAll('.hb-block')).find((n) => n.dataset.blockId === b.id);
  const r = el ? el.getBoundingClientRect() : null;
  const bw = bar.offsetWidth || 280, bh = bar.offsetHeight || 32;
  let left = r ? r.left + r.width / 2 - bw / 2 : 24;
  let top = r ? r.top - bh - 8 : 24;
  left = Math.max(6, Math.min(((window.innerWidth || 1280) - bw - 6), left));
  if (top < 6) top = r ? r.bottom + 8 : 6;
  bar.style.left = `${Math.round(left)}px`;
  bar.style.top = `${Math.round(top)}px`;
}

// ---- 方向键微调（连续按键 800ms 合并为一条历史） ----
function nudgeSelection(dxPx, dyPx) {
  if (!currentDoc || !editor.hasSelection()) return;
  if (!nudgeActive) { beginHistory(); nudgeActive = true; }
  const d = canvas.pxToNorm(dxPx, dyPx);
  const moved = editor.nudgeSelected(d.dx, d.dy);
  if (!moved) return;
  clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(() => { if (nudgeActive) commitHistory('微调位置'); }, 800);
  setStatus('已微调选中块（未保存）', 'wait');
}

// ---- 块选择循环（Tab / Shift+Tab） ----
function cycleSelection(dir) {
  if (!currentDoc) return;
  const s = canvas.currentSlide();
  if (!s || !s.blocks.length) return;
  const ids = s.blocks.map((b) => b.id);
  let i = ids.indexOf(editor.getSelectedId() || editor.getSelectedIds()[0]);
  i = i < 0 ? (dir > 0 ? 0 : ids.length - 1) : (i + dir + ids.length) % ids.length;
  editor.selectBlock(ids[i]);
  const el = Array.from(canvas.slide.querySelectorAll('.hb-block')).find((n) => n.dataset.blockId === ids[i]);
  if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---- 右键菜单 ----
const ctxMenu = $('ctx-menu');
function closeContextMenu() { if (ctxMenu) ctxMenu.hidden = true; }
let ctxSlideIdx = null;
function buildSlideContextItems(idx, blank) {
  const count = currentDoc?.content.slides.length || 0;
  if (blank || idx === null || idx < 0 || idx >= count) {
    return [
      { action: 'slide-add', label: '新建页' },
      { action: 'demo', label: '打开示例' },
    ];
  }
  return [
    { title: `第 ${idx + 1} 页` },
    { action: 'slide-goto', label: '转到本页' },
    { sep: true },
    { action: 'slide-insert-before', label: '在上方插入新页' },
    { action: 'slide-insert-after', label: '在下方插入新页' },
    { action: 'slide-duplicate', label: '复制本页' },
    { action: 'slide-layout', label: '更改版式…' },
    { action: 'slide-toggle-hidden', label: currentDoc?.content.slides[idx]?.hidden === true ? '取消隐藏本页' : '隐藏本页（演示跳过）' },
    { action: 'slide-set-section', label: '设置节…' },
    { action: 'slide-cycle-transition', label: '循环切换效果' },
    { action: 'slide-browse-view', label: '幻灯片浏览视图' },
    { sep: true },
    { action: 'slide-move-up', label: '上移', disabled: idx === 0 },
    { action: 'slide-move-down', label: '下移', disabled: idx === count - 1 },
    { action: 'slide-delete', label: '删除本页', disabled: count <= 1 },
  ];
}
function buildContextItems(block, scope = 'canvas', slideIdx = null) {
  if (scope === 'slide') return buildSlideContextItems(slideIdx, false);
  if (scope === 'slides-blank') return buildSlideContextItems(slideIdx, true);
  const ids = editor.getSelectedIds();
  const multi = ids.length > 1;
  const items = [];
  const sep = { sep: true };
  if (!block) {
    items.push({ action: 'paste', label: '粘贴', kbd: 'Ctrl+V', disabled: !(clipboardBlocks && clipboardBlocks.length) });
    items.push({ action: 'select-all', label: '全选', kbd: 'Ctrl+A' });
    items.push(sep);
    items.push({ action: 'add-text', label: '插入文本块' });
    items.push({ action: 'insert-image', label: '插入图片…' });
    items.push({ action: 'open-data', label: '打开数据窗格' });
    return items;
  }
  if (multi) {
    items.push({ title: `已选中 ${ids.length} 个块` });
    items.push({ action: 'arr-left', label: '左对齐' });
    items.push({ action: 'arr-hcenter', label: '水平居中' });
    items.push({ action: 'arr-right', label: '右对齐' });
    items.push({ action: 'arr-top', label: '顶对齐' });
    items.push({ action: 'arr-vcenter', label: '垂直居中' });
    items.push({ action: 'arr-bottom', label: '底对齐' });
    items.push({ action: 'dist-h', label: '水平等距分布' });
    items.push({ action: 'dist-v', label: '垂直等距分布' });
    items.push(sep);
    items.push({ action: 'copy', label: '复制', kbd: 'Ctrl+C' });
    items.push({ action: 'duplicate', label: '快速复制', kbd: 'Ctrl+D' });
    items.push({ action: 'delete', label: '删除', kbd: 'Delete' });
    items.push({ action: 'lock', label: blocksAllLocked() ? '解锁' : '锁定' });
    items.push({ action: 'group', label: '组合', kbd: 'Ctrl+G' });
    return items;
  }
  const t = block.type;
  if (t === 'text') {
    items.push({ action: 'edit', label: '编辑文字', kbd: 'F2' });
    items.push({ action: 'bold', label: block.content?.bold === true ? '取消加粗' : '加粗', kbd: 'Ctrl+B' });
    items.push({ action: 'align-left', label: '左对齐' });
    items.push({ action: 'align-center', label: '居中' });
    items.push({ action: 'align-right', label: '右对齐' });
  } else if (t === 'image') {
    items.push({ action: 'replace-image', label: '替换图片…' });
    items.push({ action: 'crop-image', label: cropModeId === block.id ? '退出裁剪' : '裁剪图片' });
  } else if (t === 'group') {
    items.push({ action: 'edit-group', label: '组内编辑' });
    items.push({ action: 'ungroup', label: '取消组合', kbd: 'Ctrl+Shift+G' });
  } else if (t === 'chart') {
    items.push({ action: 'refresh-chart', label: '刷新图表', kbd: 'Ctrl+Alt+R' });
    items.push({ action: 'open-data', label: '数据绑定（数据窗格）' });
    items.push({ action: 'open-script', label: '编辑计算脚本' });
    items.push({ action: 'open-annot', label: '标注规则' });
  } else if (TEXT_LIKE.includes(t)) {
    items.push({ action: 'edit', label: '编辑文字', kbd: 'F2' });
    if (t === 'header' || t === 'footer') items.push({ action: 'apply-chrome', label: '应用到所有页' });
  } else {
    items.push({ action: 'edit', label: '编辑文字' });
  }
  items.push(sep);
  items.push({ action: 'copy', label: '复制', kbd: 'Ctrl+C' });
  items.push({ action: 'cut', label: '剪切', kbd: 'Ctrl+X' });
  items.push({ action: 'duplicate', label: '快速复制', kbd: 'Ctrl+D' });
  items.push({ action: 'delete', label: '删除', kbd: 'Delete' });
  items.push(sep);
  items.push({ action: 'front', label: '置于顶层' });
  items.push({ action: 'back', label: '置于底层' });
  items.push({ action: 'raise', label: '上移一层' });
  items.push({ action: 'lower', label: '下移一层' });
  items.push(sep);
  items.push({ action: 'lock', label: block.locked ? '解锁' : '锁定' });
  return items;
}
function blocksAllLocked() {
  const bl = selectedBlocksList();
  return bl.length > 0 && bl.every((b) => b.locked === true);
}
function openContextMenu(x, y, block, scope = 'canvas', slideIdx = null) {
  if (!ctxMenu) return;
  ctxSlideIdx = slideIdx;
  ctxMenu.innerHTML = buildContextItems(block, scope, slideIdx).map((it) => {
    if (it.sep) return '<div class="ctx-sep"></div>';
    if (it.title) return `<div class="ctx-title">${esc(it.title)}</div>`;
    return `<button class="ctx-item" data-ctx="${it.action}" ${it.disabled ? 'disabled' : ''}><span>${esc(it.label)}</span>${it.kbd ? `<kbd>${esc(it.kbd)}</kbd>` : ''}</button>`;
  }).join('');
  ctxMenu.hidden = false;
  const w = ctxMenu.offsetWidth || 200;
  const h = ctxMenu.offsetHeight || 240;
  ctxMenu.style.left = `${Math.max(4, Math.min((window.innerWidth || 1280) - w - 4, x))}px`;
  ctxMenu.style.top = `${Math.max(4, Math.min((window.innerHeight || 800) - h - 4, y))}px`;
}
function insertSlideAt(idx, source = null) {
  if (!currentDoc) return;
  const n = currentDoc.content.slides.length + 1;
  const stamp = Date.now().toString(36);
  let slide;
  if (source) {
    slide = JSON.parse(JSON.stringify(source));
    slide.id = `s${stamp}`;
    slide.name = `${source.name || '幻灯片'} 副本`;
    slide.blocks = slide.blocks.map((b, j) => ({ ...b, id: `${(b.type || 'b').slice(0, 2)}${stamp}_${j}` }));
  } else {
    slide = {
      id: `s${stamp}`, name: `第 ${n} 页`, notes: '',
      blocks: [{
        id: `t${stamp}`, type: 'text', layer: 'layout',
        rect: { x: 0.06, y: 0.06, w: 0.88, h: 0.12 },
        content: { text: `新幻灯片 ${n}`, style: 'h1' },
      }],
    };
  }
  withHistory(source ? '复制页' : '插入页', () => {
    currentDoc.content.slides.splice(idx, 0, slide);
    canvas.setDocument(currentDoc, true);
    canvas.goto(idx);
    setDirty(true);
    renderSlides(); updatePageChrome(); syncNotes(); renderTree(); renderOutline();
    setStatus(source ? `已复制第 ${ctxSlideIdx + 1} 页（未保存）` : `已插入第 ${idx + 1} 页（未保存）`, 'wait');
  });
}
function runCtxAction(action) {
  const idx = ctxSlideIdx;
  switch (action) {
    case 'slide-goto': if (idx !== null) canvas.goto(idx); break;
    case 'slide-add': addSlide(); break;
    case 'demo': onDemo(); break;
    case 'slide-insert-before': if (idx !== null) insertSlideAt(idx); break;
    case 'slide-insert-after': if (idx !== null) insertSlideAt(idx + 1); break;
    case 'slide-duplicate': if (idx !== null) insertSlideAt(idx + 1, currentDoc?.content.slides[idx]); break;
    case 'slide-layout': {
      document.querySelector('.tab[data-tab="start"]')?.click();
      const sel = $('layout-select');
      if (sel) { sel.disabled = false; sel.focus(); }
      setStatus('在「开始 → 版式」选择当前页版式', 'muted');
      break;
    }
    case 'slide-toggle-hidden': if (idx !== null) toggleSlideHidden(idx); break;
    case 'slide-set-section': if (idx !== null) promptSlideSection(idx); break;
    case 'slide-cycle-transition': if (idx !== null) cycleSlideTransition(idx); break;
    case 'slide-browse-view': openBrowseView(); break;
    case 'slide-move-up': if (idx !== null && idx > 0) reorderSlide(idx, idx - 1); break;
    case 'slide-move-down': if (idx !== null && idx < (currentDoc?.content.slides.length || 0) - 1) reorderSlide(idx, idx + 1); break;
    case 'slide-delete': if (idx !== null) withHistory('删除页', () => {
      if (canvas.deleteSlide(idx)) {
        setDirty(true); setStatus('已删除本页（未保存）', 'wait');
        renderSlides(); updatePageChrome(); syncNotes(); renderTree(); renderOutline();
      }
    }); break;
    case 'edit': editor.editSelected(); break;
    case 'bold': toggleBold(); break;
    case 'align-left': setTextAlign('left'); break;
    case 'align-center': setTextAlign('center'); break;
    case 'align-right': setTextAlign('right'); break;
    case 'replace-image': if (currentDoc) $('file-image').click(); break;
    case 'crop-image': { const id = editor.getSelectedId(); if (id) toggleCrop(id); break; }
    case 'edit-group': { const id = editor.getSelectedId(); if (id) enterGroup(id); break; }
    case 'ungroup': ungroupSelected(); break;
    case 'group': groupSelected(); break;
    case 'insert-image': if (currentDoc) $('file-image').click(); break;
    case 'add-text': addBlock('text'); break;
    case 'refresh-chart': onRefreshData(); break;
    case 'open-data': window.__shell?.setPane?.('data'); break;
    case 'open-script': window.__shell?.setPane?.('script'); break;
    case 'open-annot': window.__shell?.setPane?.('annot'); break;
    case 'apply-chrome': applyChromeToAll(); break;
    case 'copy': copySelected(); break;
    case 'cut': cutSelected(); break;
    case 'paste': pasteBlocks(); break;
    case 'duplicate': duplicateSelected(); break;
    case 'delete': editor.deleteSelected(); break;
    case 'select-all': editor.selectAll(); break;
    case 'front': reorderZ('front'); break;
    case 'back': reorderZ('back'); break;
    case 'raise': reorderZ('raise'); break;
    case 'lower': reorderZ('lower'); break;
    case 'lock': toggleLockSelected(); break;
    case 'arr-left': alignSelected('left'); break;
    case 'arr-hcenter': alignSelected('hcenter'); break;
    case 'arr-right': alignSelected('right'); break;
    case 'arr-top': alignSelected('top'); break;
    case 'arr-vcenter': alignSelected('vcenter'); break;
    case 'arr-bottom': alignSelected('bottom'); break;
    case 'dist-h': distributeSelected('h'); break;
    case 'dist-v': distributeSelected('v'); break;
    default: break;
  }
}
if (ctxMenu) {
  ctxMenu.addEventListener('click', (e) => {
    const it = e.target.closest('[data-ctx]');
    if (!it || it.disabled) return;
    const action = it.dataset.ctx;
    closeContextMenu();
    runCtxAction(action);
  });
  document.addEventListener('click', (e) => {
    if (!ctxMenu.hidden && !e.target.closest('#ctx-menu')) closeContextMenu();
  });
  canvas.slide.addEventListener('contextmenu', (e) => {
    if (!currentDoc) return;
    e.preventDefault();
    const el = e.target.closest('.hb-block');
    let block = null;
    if (el) {
      const id = el.dataset.blockId;
      if (!editor.getSelectedIds().includes(id)) editor.selectBlock(id);
      block = canvas.currentSlide()?.blocks.find((b) => b.id === id) || null;
    } else {
      editor.clearSelection();
    }
    openContextMenu(e.clientX, e.clientY, block, 'canvas');
  });
  slideListEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!currentDoc) return;
    const item = e.target.closest('.slide-item');
    const idx = item ? Number(item.dataset.idx) : null;
    openContextMenu(e.clientX, e.clientY, null, item ? 'slide' : 'slides-blank', idx);
  });
  $('outline-list')?.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!currentDoc) return;
    openContextMenu(e.clientX, e.clientY, null, 'slides-blank', null);
  });
}

// ---- 文档命令（U1：原生文件对话框优先，不可用时回退到「设置 → 高级」路径框） ----
async function onNew() {
  try {
    const canvasArg = $('doc-canvas').value === 'print-a4' ? 'print-a4' : 'slide-16x9';
    const doc = makeBlankDocument('未命名', canvasArg);
    createTabForDoc(doc, '', '');
    setStatus('已新建空白文档标签（未保存）', 'ok');
  } catch (e) { setStatus(`新建异常：${e}`, 'fail'); }
}

/** 按已知路径打开文档（已打开则激活对应标签；否则新开标签） */
async function openDocAt(path) {
  const p = String(path || '').trim();
  if (!p) { setStatus('打开失败：未选择文档', 'fail'); return false; }
  const existing = docTabs.find((t) => t.path && normPath(t.path) === normPath(p));
  if (existing) {
    activateTab(existing.id);
    setStatus(`已切换到已打开的标签：${tabTitle(existing)}`, 'muted');
    return true;
  }
  try {
    setStatus('正在打开…', 'wait');
    const r = await invoke('doc_open', { path: p });
    if (r?.ok) {
      createTabForDoc(r.document, p, '打开');
      return true;
    }
    setStatus(`打开失败：${r?.error || '未知'}`, 'fail');
  } catch (e) { setStatus(`打开异常：${e}`, 'fail'); }
  return false;
}

async function onOpen() {
  try {
    const picked = await pickOpen({ title: '打开活板文档', filters: [FILTER_HB], defaultPath: dirOf(docPathValue()) || undefined });
    if (picked.supported) {
      if (!picked.path) { setStatus('已取消打开', 'muted'); return; }
      await openDocAt(picked.path);
      return;
    }
    await openDocAt(docPathValue()); // 回退：设置 → 高级 的文档路径
  } catch (e) { setStatus(`打开异常：${e}`, 'fail'); }
}

/** U6：保存失败横幅（可操作错误：重试 / 另存为，不静默失败） */
function showSaveErrorBanner(path, msg) {
  showBanner({
    id: 'save-error', type: 'fail',
    text: `保存失败：${msg || '未知原因'}${path ? `（${path}）` : '（未设置路径）'}`,
    actions: [
      { label: '重试', primary: true, onClick: () => onSave() },
      { label: '另存为…', onClick: () => onSaveAs() },
    ],
  });
}

/** 写入指定路径（不做对话框）；成功后更新最近文档与脏标记 */
async function saveDocTo(path, okMsg) {
  try {
    setStatus('正在保存…', 'wait');
    currentDoc.manifest.title = $('doc-title').value.trim() || currentDoc.manifest.title;
    const r = await invoke('doc_save', { path, document: currentDoc });
    if (r?.ok) {
      savedSig = history.signature(currentDoc); // U2：撤销回到保存点时可自动显示「已保存」
      syncActiveTabData();
      setDirty(false);
      renderDocTabs();
      setStatus(okMsg || '保存成功（原子写）', 'ok');
      rememberRecent(path, currentDoc.manifest.title);
      // U6：保存成功即清除草稿恢复快照与保存失败横幅
      removeBanner('save-error');
      try { invoke('recover_discard', { docId: currentDoc.manifest.doc_id || 'doc' }).catch(() => {}); } catch (_) {}
      toast('已保存', { type: 'ok' });
      return true;
    }
    setStatus(`保存失败：${r?.error || '未知'}`, 'fail');
    showSaveErrorBanner(path, r?.error || '未知');
  } catch (e) { setStatus(`保存异常：${e}`, 'fail'); showSaveErrorBanner(path, String(e?.message || e)); }
  return false;
}

async function onSave() {
  if (!currentDoc) { setStatus('没有可保存的文档', 'fail'); return; }
  let path = docPathValue();
  if (!path) {
    const picked = await pickSave({ title: '保存活板文档', defaultPath: `${currentDoc.manifest.title || '未命名'}.hb`, filters: [FILTER_HB] });
    if (picked.supported) {
      if (!picked.path) { setStatus('已取消保存', 'muted'); return; }
      path = ensureExt(picked.path, 'hb');
    } else {
      setStatus('保存失败：未设置文档路径（设置 → 高级）', 'fail');
      return;
    }
  }
  const changed = normPath(path) !== normPath(docPathValue());
  if (await saveDocTo(path, '保存成功（原子写）') && changed) setDocPath(path);
}

async function onSaveAs() {
  if (!currentDoc) { setStatus('没有可保存的文档', 'fail'); return; }
  const def = docPathValue() || `${currentDoc.manifest.title || '未命名'}.hb`;
  const picked = await pickSave({ title: '另存为', defaultPath: def, filters: [FILTER_HB] });
  if (!picked.supported) {
    setStatus('另存为需要系统文件对话框（当前不可用）：可改用「保存」或设置 → 高级 路径框', 'wait');
    return;
  }
  if (!picked.path) { setStatus('已取消另存为', 'muted'); return; }
  const path = ensureExt(picked.path, 'hb');
  if (await saveDocTo(path, '已另存为（原子写）')) setDocPath(path);
}

function newId(prefix) {
  const all = currentDoc.content.slides.flatMap((s) => s.blocks);
  let i = 1;
  while (all.some((b) => b.id === `${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

function addBlock(type) {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
  const s = canvas.currentSlide();
  if (!s) return;
  withHistory(type === 'text' ? '插入文本块' : '插入图片块', () => {
    let block;
    if (type === 'text') {
      block = {
        id: newId('t'), type: 'text', layer: 'layout',
        rect: { x: 0.1, y: 0.1 + 0.12 * (s.blocks.length % 6), w: 0.5, h: 0.1 },
        content: { text: '双击编辑文字', style: 'body' },
      };
      s.blocks.push(block);
      setStatus('已添加文本块（未保存）', 'wait');
    } else if (type === 'shape') {
      block = {
        id: newId('sh'), type: 'shape', layer: 'layout',
        rect: { x: 0.3, y: 0.35, w: 0.4, h: 0.25 },
        content: { shape: 'roundRect', fill: '#B4372A', stroke: { color: '#FFFFFF', width: 2 }, radius: 12,
          text: { text: '双击编辑文字' } },
      };
      s.blocks.push(block);
      setStatus('已添加形状块（未保存）', 'wait');
    } else {
      block = {
        id: newId('img'), type: 'image', layer: 'layout',
        rect: { x: 0.5, y: 0.35, w: 0.35, h: 0.35 },
        content: { asset: '', alt: '待导入图片' },
      };
      s.blocks.push(block);
      setStatus('已添加图片块 · 点「导入图片」选本地文件', 'wait');
    }
    // V5 W4：应用样式库默认样式（保留文本/形状内容）
    if (type === 'text' || type === 'shape') {
      const def = defaultStyleFor(currentDoc, type === 'shape' ? 'shape' : 'text');
      if (def) applyPresetToBlock(block, def.id);
    }
    canvas.render();
    editor.selectBlock(block.id); // 新块自动选中，选中框与缩放手柄立即可见
    setDirty(true);
    renderTree(); renderOutline(); renderSlides();
  });
}

// ---- P6 版式件：页眉 / 页脚 / 图题 / 参考文献（layout 层，不受数据刷新影响）----
const LAYOUT_NAMES = { header: '页眉', footer: '页脚', caption: '图题', refs: '参考文献' };

/** layout.json 的默认页眉/页脚 → 右侧面板（新增页眉页脚块时作为默认值） */
function syncLayoutPanel() {
  const lay = currentDoc?.layout || {};
  $('layout-header-text').value = lay.header?.text || '';
  $('layout-header-page').checked = !!lay.header?.show_page;
  $('layout-footer-text').value = lay.footer?.text || '';
}

function onLayoutDefaultChange() {
  if (!currentDoc) return;
  const before = history.snapshot(currentDoc);
  currentDoc.layout = currentDoc.layout || {};
  currentDoc.layout.header = currentDoc.layout.header || { text: '', show_page: false };
  currentDoc.layout.footer = currentDoc.layout.footer || { text: '' };
  currentDoc.layout.header.text = $('layout-header-text').value;
  currentDoc.layout.header.show_page = $('layout-header-page').checked;
  currentDoc.layout.footer.text = $('layout-footer-text').value;
  setDirty(true);
  setStatus('版式默认值已改（未保存）', 'wait');
  commitHistory('修改版式默认值', before);
}

function addLayoutBlock(type) {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
  const s = canvas.currentSlide();
  if (!s) return;

  // 页眉/页脚每页至多一个：已存在则直接选中，避免重复叠放
  if (type === 'header' || type === 'footer') {
    const found = s.blocks.find((b) => b.type === type);
    if (found) {
      editor.selectBlock(found.id);
      setStatus(`本页已有${LAYOUT_NAMES[type]}，已选中（双击改字）`, 'muted');
      return;
    }
  }

  const before = history.snapshot(currentDoc);
  const lay = currentDoc.layout || {};
  let block;
  if (type === 'header') {
    block = {
      id: newId('hd'), type: 'header', layer: 'layout',
      rect: { x: 0.05, y: 0.02, w: 0.9, h: 0.05 },
      content: { text: lay.header?.text || '页眉文本 · {title}', show_page: !!lay.header?.show_page },
    };
  } else if (type === 'footer') {
    block = {
      id: newId('ft'), type: 'footer', layer: 'layout',
      rect: { x: 0.05, y: 0.935, w: 0.9, h: 0.045 },
      content: { text: lay.footer?.text || '页脚文本 · 第 {page} / {total} 页' },
    };
  } else if (type === 'caption') {
    // 有图表则贴在图表正下方，否则按已有图题数量向下排
    const chart = s.blocks.find((b) => b.type === 'chart');
    const n = s.blocks.filter((b) => b.type === 'caption').length;
    const rect = chart
      ? { x: chart.rect.x, y: Math.min(0.93, chart.rect.y + chart.rect.h + 0.008), w: chart.rect.w, h: 0.05 }
      : { x: 0.1, y: Math.min(0.85, 0.32 + 0.065 * n), w: 0.6, h: 0.05 };
    block = {
      id: newId('cap'), type: 'caption', layer: 'layout', rect,
      content: { text: '图题说明（双击编辑）', prefix: '图', number: true },
    };
  } else {
    const n = s.blocks.filter((b) => b.type === 'refs').length;
    block = {
      id: newId('ref'), type: 'refs', layer: 'layout',
      rect: { x: 0.05, y: Math.max(0.5, 0.78 - 0.02 * n), w: 0.9, h: 0.12 },
      content: { title: '参考文献', items: [] },
    };
  }
  s.blocks.push(block);
  canvas.render();
  editor.selectBlock(block.id); // 新块自动选中：手柄可见 + 面板显示选项
  setDirty(true);
  setStatus(`已添加${LAYOUT_NAMES[type]}块（未保存）· 双击可改字`, 'wait');
  renderBlockOptions();
  commitHistory(`插入${LAYOUT_NAMES[type]}`, before);
}

/** 把当前页的页眉/页脚块复制到其余所有页（覆盖各页原有页眉页脚；内容/位置/选项一并复制） */
function applyChromeToAll() {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
  const s = canvas.currentSlide();
  if (!s) return;
  const hdr = s.blocks.find((b) => b.type === 'header');
  const ftr = s.blocks.find((b) => b.type === 'footer');
  if (!hdr && !ftr) { setStatus('本页没有页眉/页脚块：先添加再应用', 'fail'); return; }
  const cloneWithNewId = (b, id) => JSON.parse(JSON.stringify({ ...b, id }));
  withHistory('应用到所有页', () => {
    let touched = 0;
    for (const sl of currentDoc.content.slides) {
      if (sl === s) continue;
      const keep = sl.blocks.filter((b) => b.type !== 'header' && b.type !== 'footer');
      if (hdr) keep.push(cloneWithNewId(hdr, newId('hd')));
      if (ftr) keep.push(cloneWithNewId(ftr, newId('ft')));
      sl.blocks = keep;
      touched++;
    }
    setDirty(true);
    setStatus(`已把本页页眉页脚应用到其余 ${touched} 页（未保存）`, 'ok');
    canvas.render();
    renderBlockOptions();
  });
}

// ================= U3：属性窗格（选中块类型化选项 + 精确位置） =================
const BLOCK_TYPE_NAMES = {
  text: '文本', image: '图片', chart: '图表', table: '表格',
  caption: '图题', header: '页眉', footer: '页脚', refs: '参考文献',
};

function selectedBlocksInSlide() {
  const ids = new Set(editor.getSelectedIds());
  const s = canvas.currentSlide();
  return s ? s.blocks.filter((b) => ids.has(b.id)) : [];
}
function displayOf(el, on) { if (el) el.style.display = on ? '' : 'none'; }

function fillSelectOptions(sel, items, placeholder) {
  if (!sel) return;
  const opts = items.map((it) => `<option value="${esc(it.value)}">${esc(it.label)}</option>`).join('');
  sel.innerHTML = (placeholder != null ? `<option value="">${esc(placeholder)}</option>` : '') + opts;
}

function syncTextOptBox(b) {
  const c = b.content || {};
  const styleSel = $('opt-text-style');
  if (styleSel) styleSel.value = ['h1', 'h2', 'note'].includes(c.style) ? c.style : 'body';
  const colorSel = $('opt-text-color');
  if (colorSel) colorSel.value = TEXT_COLORS[c.color] ? c.color : '';
  const bold = $('opt-text-bold');
  if (bold) bold.classList.toggle('active', c.bold === true);
  const al = c.align || 'left';
  for (const [id, mode] of [['opt-align-left', 'left'], ['opt-align-center', 'center'], ['opt-align-right', 'right']]) {
    const el = $(id); if (el) el.classList.toggle('active', al === mode);
  }
}

function syncImageOptBox(b) {
  const c = b.content || {};
  const pill = $('opt-image-asset');
  if (pill) {
    pill.textContent = c.asset || (c.src ? '内联/外链图片' : '未导入');
    pill.title = c.asset || c.src || '';
  }
  const alt = $('opt-image-alt');
  if (alt) alt.value = c.alt || '';
}

function chartColumnsFor(block) {
  const sid = block.binding?.source || $('opt-chart-source')?.value || '';
  const view = readDataView(currentDoc, sid) || currentDataView;
  return (view?.columns || []).map(colKey).filter(Boolean);
}

function syncChartOptBox(b) {
  const c = b.content || {};
  const srcs = currentDoc?.sources?.sources || [];
  const srcSel = $('opt-chart-source');
  if (srcSel) {
    srcSel.innerHTML = srcs.length
      ? srcs.map((s) => `<option value="${esc(s.id)}">${esc(s.name || s.id)}</option>`).join('')
      : '<option value="">（无数据源）</option>';
    const curSrc = b.binding?.source || srcs[0]?.id || '';
    if (Array.from(srcSel.options).some((o) => o.value === curSrc)) srcSel.value = curSrc;
  }
  const cols = chartColumnsFor(b);
  const colItems = cols.map((k) => ({ value: k, label: k }));
  fillSelectOptions($('opt-chart-label'), colItems, cols.length ? null : '（暂无列）');
  fillSelectOptions($('opt-chart-value'), colItems, cols.length ? null : '（暂无列）');
  const lsel = $('opt-chart-label'), vsel = $('opt-chart-value');
  if (lsel) {
    const want = [c.label_column, cols[0]].find((k) => k && cols.includes(k)) || '';
    lsel.value = want;
  }
  if (vsel) {
    const want = [c.value_column, cols[1], cols[0]].find((k) => k && cols.includes(k)) || '';
    vsel.value = want;
  }
  const typeSel = $('opt-chart-type');
  if (typeSel) {
    const want = c.chart_type || 'bar';
    typeSel.value = Array.from(typeSel.options).some((o) => o.value === want) ? want : 'bar';
  }
  const titleEl = $('opt-chart-title');
  if (titleEl) titleEl.value = c.title || '';
  const conf = c.options || {};
  const v2sel = $('opt-chart-value2');
  if (v2sel) {
    fillSelectOptions(v2sel, [{ value: '', label: '（无）' }].concat(colItems), null);
    const want2 = conf.second_column || '';
    v2sel.value = cols.includes(want2) ? want2 : '';
  }
  const lg = $('opt-chart-legend'); if (lg) lg.checked = conf.legend !== false;
  const lb = $('opt-chart-labels'); if (lb) lb.checked = conf.data_labels === true;
  const gr = $('opt-chart-grid'); if (gr) gr.checked = conf.grid !== false;
  const rf = $('opt-chart-ref');
  if (rf) {
    const rv = conf.ref_line && typeof conf.ref_line === 'object' ? conf.ref_line.value : conf.ref_line;
    rf.value = (rv === undefined || rv === null || rv === '') ? '' : rv;
  }
  const ax = $('opt-chart-axis-x'); if (ax) ax.value = conf.axis_x || '';
  const ay = $('opt-chart-axis-y'); if (ay) ay.value = conf.axis_y || '';
  const st = $('opt-chart-status');
  if (st) {
    const boundScript = b.binding?.script || '';
    if (b._chartError) { st.className = 'hint fail'; st.textContent = `刷新失败：${b._chartError}`; }
    else if (boundScript) { st.className = 'hint'; st.textContent = `脚本：${boundScript}`; }
    else { st.className = 'hint'; st.textContent = '内置渲染（数据源 → 图表）'; }
  }
}

function syncTableOptBox(b) {
  const c = b.content || {};
  const producer = c.mode === 'static' ? 'static' : (b.binding?.script ? 'script' : 'builtin');
  const pSel = $('opt-table-producer');
  if (pSel) pSel.value = producer;

  const srcs = currentDoc?.sources?.sources || [];
  const srcSel = $('opt-table-source');
  if (srcSel) {
    srcSel.innerHTML = srcs.length
      ? srcs.map((s) => `<option value="${esc(s.id)}">${esc(s.name || s.id)}</option>`).join('')
      : '<option value="">（无数据源）</option>';
    const curSrc = b.binding?.source || srcs[0]?.id || '';
    if (Array.from(srcSel.options).some((o) => o.value === curSrc)) srcSel.value = curSrc;
  }

  const scriptsList = Object.keys(currentDoc?.extras || {})
    .filter((n) => n.startsWith('scripts/') && n.endsWith('.py')).sort();
  const scrSel = $('opt-table-script');
  if (scrSel) {
    fillSelectOptions(scrSel, scriptsList.map((n) => ({ value: n, label: n })), '（未绑定脚本）');
    scrSel.value = scriptsList.includes(b.binding?.script || '') ? b.binding.script : '';
  }
  displayOf($('opt-table-script-row'), producer === 'script');

  const { table, error } = getTableData(b, currentDoc);
  let allKeys = [];
  if (producer === 'static') {
    allKeys = (c.columns || []).map(colKey).filter(Boolean);
  } else if (producer === 'script') {
    const snapCols = (table?.columns || []).map((x) => x.key);
    allKeys = snapCols.length ? snapCols : (readDataView(currentDoc, b.binding?.source)?.columns || []).map(colKey);
  } else {
    allKeys = (readDataView(currentDoc, b.binding?.source || srcSel?.value)?.columns || []).map(colKey).filter(Boolean);
  }
  const chosen = Array.isArray(c.columns) && c.columns.length ? c.columns.map(colKey) : allKeys;
  const colsBox = $('opt-table-cols');
  if (colsBox) {
    colsBox.innerHTML = allKeys.length
      ? allKeys.map((k) => `<label class="field-chip"><input type="checkbox" data-tbl-col="${esc(k)}" ${chosen.includes(k) ? 'checked' : ''} /> ${esc(k)}</label>`).join('')
      : '<span class="muted">—</span>';
  }
  const sortItems = allKeys.map((k) => ({ value: k, label: k }));
  fillSelectOptions($('opt-table-sort-col'), sortItems, '（不排序）');
  const sortSel = $('opt-table-sort-col');
  if (sortSel) sortSel.value = allKeys.includes(c.sort?.column || '') ? c.sort.column : '';
  const orderSel = $('opt-table-sort-order');
  if (orderSel) orderSel.value = c.sort?.order === 'desc' ? 'desc' : 'asc';
  const maxSel = $('opt-table-maxrows');
  if (maxSel) {
    const want = String(c.max_rows ?? 20);
    maxSel.value = Array.from(maxSel.options).some((o) => o.value === want) ? want : '20';
  }
  const hdr = $('opt-table-header'); if (hdr) hdr.checked = c.show_header !== false;
  const zebra = $('opt-table-zebra'); if (zebra) zebra.checked = c.zebra !== false;
  const dens = $('opt-table-density');
  if (dens) dens.value = ['compact', 'normal', 'loose'].includes(c.density) ? c.density : 'normal';
  const tit = $('opt-table-title'); if (tit) tit.value = c.title || '';
  const editBtn = $('opt-table-edit-script');
  if (editBtn) editBtn.disabled = !(b.binding?.script || scrSel?.value);
  const editable = isTableEditable(b);
  const roBox = $('opt-table-readonly'); if (roBox) roBox.checked = c.readonly === true;
  const editRow = $('opt-table-edit-row');
  if (editRow) editRow.style.display = (c.mode === 'static' || inlineSourceIdOf(b)) ? '' : 'none';
  const ops = $('opt-table-grid-ops'); if (ops) ops.style.display = editable ? '' : 'none';
  const st = $('opt-table-status');
  if (st) {
    if (b._tableError) { st.className = 'hint fail'; st.textContent = `脚本出错，显示上次结果：${b._tableError}`; }
    else if (error) { st.className = 'hint fail'; st.textContent = error; }
    else if (table) {
      st.className = 'hint';
      st.textContent = `共 ${table.total_rows} 行 · 展示 ${table.shown_rows ?? table.rows.length} 行${table.truncated ? '（已截断）' : ''}`;
    } else { st.className = 'hint'; st.textContent = '—'; }
  }
}

/** 选中块时显示对应类型的属性与选项（U3：属性 / 多选排列 / 文本 / 图片 / 图表 / 表格 / 版式件） */
function renderBlockOptions() {
  const hint = $('block-opt-hint');
  if (!hint) return;
  const boxes = {
    prop: $('prop-ctx'), multi: $('opt-multi'), text: $('opt-text'), image: $('opt-image'),
    chart: $('opt-chart'), table: $('opt-table'), caption: $('opt-caption'),
    header: $('opt-header'), refs: $('opt-refs'), shape: $('opt-shape'),
  };
  for (const el of Object.values(boxes)) if (el) el.style.display = 'none';
  const blocks = selectedBlocksInSlide();
  const b = blocks.length === 1 ? blocks[0] : null;
  hint.style.display = blocks.length ? 'none' : '';
  if (blocks.length > 1) {
    displayOf(boxes.multi, true);
    updateTextControls();
    return;
  }
  if (!b) { updateTextControls(); return; }
  displayOf(boxes.prop, true);
  $('prop-ctx-title').textContent = `${BLOCK_TYPE_NAMES[b.type] || b.type}属性`;
  $('prop-ctx-id').textContent = b.id;
  const r = b.rect || {};
  const unit = $('prop-unit')?.value || 'pct';
  const fmt = (v, axis, dflt) => unit === 'pct' ? (Number(v ?? dflt) * 100).toFixed(1)
    : normToUnit(v ?? dflt, axis, unit, currentDoc).toFixed(2);
  $('prop-x').value = fmt(r.x, 'x', 0);
  $('prop-y').value = fmt(r.y, 'y', 0);
  $('prop-w').value = fmt(r.w, 'x', 0.1);
  $('prop-h').value = fmt(r.h, 'y', 0.1);
  $('prop-rotate').value = Number(b.rotate) || 0;
  $('prop-opacity').value = b.opacity == null ? 1 : b.opacity;
  $('prop-flip-h').checked = b.flip_h === true;
  $('prop-flip-v').checked = b.flip_v === true;
  $('prop-shadow').value = b.shadow || '';
  $('prop-lock').checked = b.locked === true;

  if (b.type === 'text') { displayOf(boxes.text, true); syncTextOptBox(b); }
  else if (b.type === 'image') {
    displayOf(boxes.image, true); syncImageOptBox(b);
    const cropBox = $('opt-image-crop-fields');
    if (cropBox) cropBox.style.display = cropModeId === b.id ? '' : 'none';
    const crop = b.content?.crop || {};
    for (const k of ['l', 't', 'r', 'b']) { const el = $(`crop-${k}`); if (el) el.value = Number(crop[k]) || 0; }
  }
  else if (b.type === 'shape') {
    displayOf(boxes.shape, true);
    const c = b.content || {};
    if ($('opt-shape-kind')) $('opt-shape-kind').value = c.shape || 'rect';
    if ($('opt-shape-fill')) $('opt-shape-fill').value = c.fill || '';
    if ($('opt-shape-stroke')) $('opt-shape-stroke').value = c.stroke?.color || '';
    if ($('opt-shape-text')) $('opt-shape-text').value = typeof c.text === 'string' ? c.text : (c.text?.text || '');
  }
  else if (b.type === 'chart') { displayOf(boxes.chart, true); syncChartOptBox(b); }
  else if (b.type === 'table') { displayOf(boxes.table, true); syncTableOptBox(b); }
  else if (b.type === 'caption') {
    displayOf(boxes.caption, true);
    $('opt-cap-prefix').value = b.content?.prefix ?? '图';
    $('opt-cap-number').checked = b.content?.number !== false;
  } else if (b.type === 'header') {
    displayOf(boxes.header, true);
    $('opt-header-page').checked = b.content?.show_page === true;
  } else if (b.type === 'refs') {
    displayOf(boxes.refs, true);
    $('opt-refs-title').value = b.content?.title ?? '参考文献';
  }
  updateTextControls();
}

/** 统一改块：记录历史 → 重绘 → 重算标注 → 刷新面板 */
function mutateSelectedBlock(label, fn) {
  const id = editor.getSelectedId();
  const s = canvas.currentSlide();
  const b = id && s ? s.blocks.find((x) => x.id === id) : null;
  if (!b || !currentDoc) return null;
  let out = null;
  withHistory(label, () => {
    out = fn(b);
    canvas.render();
    editor.selectBlock(id);
    setDirty(true);
    setStatus(`${label}（未保存）`, 'wait');
  });
  applyAnnotations();
  renderTree(); renderSlides(); renderOutline();
  renderBlockOptions();
  updateMiniToolbar();
  return out;
}

function onPropRectChange() {
  const unit = $('prop-unit')?.value || 'pct';
  const conv = (id, axis) => {
    const v = Number($(id)?.value);
    return Number.isFinite(v) ? (unit === 'pct' ? v / 100 : unitToNorm(v, axis, unit, currentDoc)) : NaN;
  };
  const x = conv('prop-x', 'x'), y = conv('prop-y', 'y');
  const w = conv('prop-w', 'x'), h = conv('prop-h', 'y');
  if (![x, y, w, h].every(Number.isFinite)) { renderBlockOptions(); return; }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const rect = {
    x: clamp(x, 0, 1), y: clamp(y, 0, 1),
    w: clamp(w, 0.02, 1), h: clamp(h, 0.02, 1),
  };
  mutateSelectedBlock('调整位置尺寸', (b) => {
    const r0 = b.rect || rect;
    if (b.type === 'group') transformGroupChildren(b, r0, rect);
    b.rect = { ...b.rect, ...rect };
  });
}

function onPropLockChange() {
  const lock = $('prop-lock').checked;
  mutateSelectedBlock(lock ? '锁定块' : '解锁块', (b) => {
    if (lock) b.locked = true; else delete b.locked;
  });
}

function onBlockOptionChange() {
  const id = editor.getSelectedId();
  const s = canvas.currentSlide();
  const b = id && s ? s.blocks.find((x) => x.id === id) : null;
  if (!b) return;
  const before = history.snapshot(currentDoc);
  b.content = b.content || {};
  if (b.type === 'caption') {
    b.content.prefix = $('opt-cap-prefix').value;
    b.content.number = $('opt-cap-number').checked;
  } else if (b.type === 'header') {
    b.content.show_page = $('opt-header-page').checked;
  } else if (b.type === 'refs') {
    b.content.title = $('opt-refs-title').value.trim() || '参考文献';
  }
  canvas.render();
  editor.selectBlock(id);
  setDirty(true);
  setStatus('版式选项已改（未保存）', 'wait');
  renderBlockOptions();
  commitHistory('修改版式选项', before);
}

// ---- 图片导入：webview 直接读文件字节 → 包内 extras（Tauri 2 的 File 没有 .path） ----
const MIME = {
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
};
function mimeOfName(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}

$('btn-import-image').addEventListener('click', () => {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
  $('file-image').click();
});

/** 把一张图片（字节 + 名称 + mime）写入包内 extras 并落到当前页图片块。文件导入与剪贴板粘贴共用。 */
async function placeImageAsset(bytes, fileName, mimeHint) {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return false; }
  const safe = String(fileName || 'image').replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_') || 'image';
  const assetName = `assets/${safe}`;
  const mime = mimeHint || mimeOfName(safe);
  const s = canvas.currentSlide();
  if (!s) return false;
  let block = s.blocks.find((b) => b.id === editor.getSelectedId() && b.type === 'image');
  if (!block) {
    // 未选中图片块时，复用当前页最后一个空占位图片块（避免残留「图片缺失」占位）
    for (let i = s.blocks.length - 1; i >= 0; i--) {
      const b = s.blocks[i];
      if (b.type === 'image' && !b.content?.asset && !b.content?.src) { block = b; break; }
    }
  }
  const before = history.snapshot(currentDoc);
  if (!block) {
    block = {
      id: newId('img'), type: 'image', layer: 'layout',
      rect: { x: 0.5, y: 0.35, w: 0.35, h: 0.35 },
      content: { asset: assetName, alt: safe, mime },
    };
    s.blocks.push(block);
  } else {
    block.content.asset = assetName;
    block.content.alt = safe;
    block.content.mime = mime;
  }
  currentDoc.extras[assetName] = Array.from(bytes); // serde Vec<u8> ↔ JS number[]
  canvas.render();
  editor.selectBlock(block.id); // 保持选中，便于继续拖动/缩放
  setDirty(true);
  setStatus(`已导入 ${safe}（${bytes.length} 字节）→ ${assetName}（未保存）`, 'ok');
  renderTree(); renderSlides();
  commitHistory('导入图片', before);
  return true;
}

$('file-image').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file || !currentDoc) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    await placeImageAsset(bytes, file.name, file.type || mimeOfName(file.name));
  } catch (err) {
    setStatus(`导入异常：${err}`, 'fail');
  }
});

// 剪贴板图片粘贴：支持从截图工具 / 浏览器直接 Ctrl+V 生成图片块
document.addEventListener('paste', async (e) => {
  const ae = document.activeElement;
  const tag = ae?.tagName || '';
  if (ae?.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(tag)) return; // 文本编辑态交给原生
  if (!currentDoc || presenter.isOpen()) return;
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const it of Array.from(items)) {
    if (it && it.type && it.type.indexOf('image/') === 0) {
      const file = it.getAsFile();
      if (!file) continue;
      e.preventDefault();
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const ext = (it.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
        await placeImageAsset(bytes, `pasted-${Date.now()}.${ext}`, it.type);
      } catch (err) {
        setStatus(`图片粘贴失败：${err}`, 'fail');
      }
      return;
    }
  }
});

// ---- 数据管线刷新（异步；带阶段提示） ----
function setBusy(btn, busy, label) {
  if (!btn) return;
  btn.disabled = busy;
  if (busy) {
    btn.dataset.label = btn.textContent;
    btn.textContent = label || '处理中…';
  } else if (btn.dataset.label) {
    btn.textContent = btn.dataset.label;
    delete btn.dataset.label;
  }
}

function setPipelineStatus(text, cls = 'muted', busy = false) {
  const dvStatus = $('dv-status');
  dvStatus.className = `${cls}${busy ? ' busy' : ''}`;
  dvStatus.textContent = text;
}

async function onRefreshData(opts = {}) {
  const auto = !!opts.auto;
  if (!currentDoc) {
    if (!auto) setStatus('请先新建或打开文档', 'fail');
    return;
  }
  if (refreshing) {
    if (auto) pendingAuto = true;
    return;
  }
  refreshing = true;
  const beforeSnap = auto ? null : history.snapshot(currentDoc);
  if (!auto && nudgeActive) commitHistory('微调位置');
  setBusy($('btn-refresh-data'), true);
  setBusy($('btn-refresh-data-side'), true, '处理中…');
  setPipelineStatus(auto ? '检测到 CSV 变化，自动刷新中…' : '正在处理…', 'wait', true);
  try {
    const script = $('ds-script')?.value || '';
    if (script && !confirmScriptRun(script)) {
      if (!opts.fromScript) scripts.recordRun({ ok: false, error: '用户取消' });
      return { ok: false, cancelled: true, error: '已取消运行未确认来源的脚本' };
    }
    const args = {
      document: currentDoc,
      sourcePath: $('ds-csv').value.trim(),
      assetName: $('ds-asset').value.trim() || 'assets/chart1.svg',
      chartType: $('ds-chart-type').value,
      labelColumn: $('ds-label').value.trim() || 'site',
      valueColumn: $('ds-value').value.trim() || 'patients',
      sourceId: $('ds-source').value.trim() || 'src1',
      script,
      onlyIfChanged: auto,
    };
    // v0.0.3：内嵌数据表直接把 extras 里的 cache JSON 传给管线，跳过外部文件 ingest
    const inlineSrc = sourceById(args.sourceId);
    if (inlineSrc && inlineSrc.type === 'inline') {
      const name = `cache/${args.sourceId}.json`;
      const bytes = currentDoc.extras?.[name];
      if (bytes) {
        args.inlineCacheJson = new TextDecoder('utf-8').decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
        args.sourcePath = '';
      } else {
        if (!auto) setStatus('内嵌数据表缺少缓存，无法出图', 'fail');
        return { ok: false, error: 'inline cache missing' };
      }
    }
    if (chartRefreshCtx?.chartOptions) args.chartOptions = chartRefreshCtx.chartOptions;
    if (chartRefreshCtx?.valueColumns) args.valueColumns = chartRefreshCtx.valueColumns;
    const r = await invoke('data_refresh', args);
    if (!r?.ok) {
      setPipelineStatus(`失败：${r?.error || '未知'}`, 'fail');
      setStatus(`数据刷新失败：${r?.error || '未知'}`, 'fail');
      if (!opts.fromScript) scripts.recordRun({ ok: false, error: r?.error || '未知' });
      return { ok: false, error: r?.error || '未知' };
    }
    if (!r.changed) {
      setPipelineStatus('数据未变化，跳过刷新（sha256 一致）', 'muted');
      if (!auto) setStatus('数据未变化，未重新出图', 'muted');
      if (!opts.fromScript) scripts.recordRun({ ok: true, changed: false });
      return { ok: true, changed: false };
    }
    currentDoc = r.document;
    currentDataView = r.data_view || deriveDataView(r.document);
    { const at = activeTab(); if (at) { at.doc = currentDoc; at.dataView = currentDataView; } }
    // 确保当前页有一个绑定该 asset 的 chart 块（本身是普通块，可拖动/缩放）
    const s = canvas.currentSlide();
    const chartMeta = {
      chart_type: args.chartType,
      label_column: args.labelColumn,
      value_column: args.valueColumn,
    };
    if (args.chartOptions) chartMeta.options = args.chartOptions;
    let chartBlock = s?.blocks.find((b) => b.type === 'chart' && b.content?.asset === args.assetName);
    if (s && !chartBlock) {
      chartBlock = {
        id: newId('chart'), type: 'chart', layer: 'data',
        rect: { x: 0.08, y: 0.2, w: 0.84, h: 0.7 },
        content: { asset: args.assetName, alt: '数据图表', ...chartMeta },
        binding: { source: args.sourceId, script, output: args.assetName, refresh: 'watch' },
      };
      s.blocks.push(chartBlock);
    } else if (chartBlock) {
      Object.assign(chartBlock.content, chartMeta); // 记住图表列配置，供标注坐标映射使用
    }
    // 记住本次计算用的脚本，下次打开/自动刷新沿用（P7a）
    if (chartBlock && script) {
      chartBlock.binding = chartBlock.binding || { source: args.sourceId, script: '', output: args.assetName, refresh: 'watch' };
      chartBlock.binding.source = args.sourceId;
      chartBlock.binding.script = script;
      chartBlock.binding.output = args.assetName;
      chartBlock.binding.refresh = chartBlock.binding.refresh || 'watch';
    }
    editor.setDocument(currentDoc);
    canvas.setDocument(currentDoc, true);
    renderBlockOptions();
    setDirty(true);
    if (!auto) commitHistory('刷新数据', beforeSnap);
    const rows = r.data_view?.row_count ?? '?';
    setPipelineStatus(`✓ ${rows} 行 → ${args.assetName}${script ? `（脚本 ${script.split('/').pop()}）` : ''}`, 'ok');
    setStatus(`${auto ? '自动刷新' : '数据刷新'}成功：${rows} 行（未保存）`, 'ok');
    renderTree(); renderSlides(); renderOutline(); renderRules();
    selectedSourceId = args.sourceId;
    if ($('ds-source')) $('ds-source').value = args.sourceId;
    renderSourceWorkbench();
    if ($('ds-watch').checked && args.sourcePath && !args.inlineCacheJson) {
      const spec = `${normPath(args.sourcePath)}|${args.sourceId}`;
      if (watchSpec !== spec) startWatch();
    }
    if (!opts.fromScript) scripts.recordRun({ ok: true, changed: true, rows: r.data_view?.row_count });
    return { ok: true, changed: true, rows: r.data_view?.row_count };
  } catch (e) {
    setPipelineStatus(`异常：${e}`, 'fail');
    setStatus(`数据刷新异常：${e}`, 'fail');
    if (!opts.fromScript) scripts.recordRun({ ok: false, error: String(e?.message || e) });
    return { ok: false, error: String(e?.message || e) };
  } finally {
    refreshing = false;
    setBusy($('btn-refresh-data'), false);
    setBusy($('btn-refresh-data-side'), false);
    if (pendingAuto) {
      pendingAuto = false;
      onRefreshData({ auto: true });
    }
  }
}

// ================= U3：表格块、属性选项联动、数据工作台与添加数据源向导 =================
let selectedSourceId = null;
let srcWizard = { path: '', preview: null };

function findBlockById(doc, id) {
  if (!doc || !id) return null;
  for (const s of doc.content?.slides || []) {
    const b = (s.blocks || []).find((x) => x.id === id);
    if (b) return b;
  }
  return null;
}
function currentSourceId() {
  const srcs = currentDoc?.sources?.sources || [];
  if (selectedSourceId && srcs.some((s) => s.id === selectedSourceId)) return selectedSourceId;
  const typed = $('ds-source')?.value.trim();
  if (typed && srcs.some((s) => s.id === typed)) return typed;
  return srcs[0]?.id || typed || 'src1';
}
function nextSourceId() {
  const used = new Set((currentDoc?.sources?.sources || []).map((s) => s.id));
  let i = 1;
  while (used.has(`src${i}`)) i++;
  return `src${i}`;
}
function sourceById(id) {
  return (currentDoc?.sources?.sources || []).find((s) => s.id === id) || null;
}

// ---- U3 表格块：内置渲染 / 脚本计算 / 静态表 ----
function newTableBlock(sourceId) {
  return {
    id: newId('tbl'), type: 'table', layer: 'data',
    rect: { x: 0.08, y: 0.22, w: 0.84, h: 0.56 },
    content: { mode: 'source', columns: [], sort: null, max_rows: 20, show_header: true, zebra: true, density: 'normal', title: '' },
    binding: { source: sourceId || currentSourceId(), script: '', output: '', refresh: 'on_source_change' },
  };
}

function bindTableTemplate(block, tplId = 'table_blank') {
  return ensureTemplates().then(async (tpls) => {
    const tpl = tpls.find((t) => t.id === tplId) || tpls.find((t) => t.kind === 'table');
    if (!tpl) { setStatus('未找到表格脚本模板', 'fail'); return false; }
    const name = uniqueScriptName(currentDoc, tpl.id);
    withHistory('绑定表格脚本', () => {
      currentDoc.extras = currentDoc.extras || {};
      currentDoc.extras[name] = Array.from(new TextEncoder().encode(tpl.code));
      block.binding = block.binding || { source: currentSourceId(), script: '', output: '', refresh: 'on_source_change' };
      block.binding.script = name;
      block.binding.output = `cache/tables/${block.id}.json`;
      setDirty(true);
    });
    renderTree();
    renderBlockOptions();
    scripts.syncDoc(currentChartScript());
    await refreshTableBlock(block);
    return true;
  }).catch((e) => {
    setStatus(`表格模板加载失败：${e?.message || e}`, 'fail');
    return false;
  });
}

async function addTableBlock(kind = 'builtin') {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return null; }
  const s = canvas.currentSlide();
  if (!s) return null;
  let tpl = null;
  if (kind === 'script') {
    try {
      const tpls = await ensureTemplates();
      tpl = tpls.find((t) => t.id === 'table_blank') || tpls.find((t) => t.kind === 'table') || null;
    } catch (e) {
      setStatus(`表格模板加载失败：${e?.message || e}`, 'fail');
      return null;
    }
  }
  const block = newTableBlock(currentSourceId());
  withHistory(kind === 'script' ? '插入脚本表格' : '插入表格块', () => {
    if (tpl) {
      const name = uniqueScriptName(currentDoc, tpl.id);
      currentDoc.extras = currentDoc.extras || {};
      currentDoc.extras[name] = Array.from(new TextEncoder().encode(tpl.code));
      block.binding.script = name;
      block.binding.output = `cache/tables/${block.id}.json`;
    }
    s.blocks.push(block);
    canvas.render();
    editor.selectBlock(block.id);
    setDirty(true);
  });
  applyAnnotations();
  renderTree(); renderSlides(); renderOutline(); renderRules(); renderBlockOptions(); updateMiniToolbar();
  setStatus(kind === 'script'
    ? `已添加脚本表格 ${block.id}（脚本 ${block.binding.script || '未绑定'}，未保存）`
    : `已添加表格块 ${block.id}（未保存）· 右键或属性窗格选列/排序`, 'wait');
  if (kind === 'script') await refreshTableBlock(block);
  return block;
}

/** 运行脚本表格（data_refresh_table）：失败保留上次快照，只在块上记 _tableError 供界面提示 */
async function refreshTableBlock(block) {
  if (!currentDoc || !block) return { ok: false, error: '无文档或块不存在' };
  const bid = block.id;
  const script = block.binding?.script || '';
  if (!script) {
    // 内置/静态：直接重绘（消费已有数据缓存视图）
    canvas.render();
    applyAnnotations();
    renderBlockOptions();
    return { ok: true, local: true };
  }
  if (!confirmScriptRun(script)) return { ok: false, cancelled: true, error: '已取消运行未确认来源的脚本' };
  const sid = block.binding?.source || currentSourceId();
  const src = sourceById(sid) || (currentDoc.sources?.sources || [])[0];
  const sourcePath = src?.path ? resolveDocRelative(docPathValue(), src.path) : ($('ds-csv').value.trim() || '');
  const beforeSnap = history.snapshot(currentDoc);
  setStatus(`正在运行表格脚本 ${script.split('/').pop()}…`, 'wait');
  try {
    const r = await invoke('data_refresh_table', { document: currentDoc, blockId: bid, sourcePath, sourceId: sid, script });
    if (!r?.ok) {
      const b2 = findBlockById(currentDoc, bid);
      if (b2) b2._tableError = r?.error || '未知错误';
      canvas.render(); applyAnnotations(); renderBlockOptions();
      setStatus(`表格脚本失败（保留上次结果）：${r?.error || '未知'}`, 'fail');
      return { ok: false, error: r?.error || '未知' };
    }
    currentDoc = r.document || currentDoc;
    const b2 = findBlockById(currentDoc, bid);
    if (b2) delete b2._tableError;
    syncActiveTabData();
    editor.setDocument(currentDoc);
    canvas.setDocument(currentDoc, true);
    if (findBlockById(currentDoc, bid)) editor.selectBlock(bid); // 刷新后保持表格块选中
    setDirty(true);
    commitHistory('刷新表格', beforeSnap);
    renderBlockOptions();
    applyAnnotations();
    renderTree(); renderSlides(); renderOutline(); renderRules();
    const cols = r.table?.columns?.length ?? '?';
    const rows = r.table?.rows?.length ?? '?';
    setStatus(`✓ 表格 ${bid} 已刷新（${cols} 列 × ${rows} 行，未保存）`, 'ok');
    return { ok: true, table: r.table };
  } catch (e) {
    const b2 = findBlockById(currentDoc, bid);
    if (b2) b2._tableError = String(e?.message || e);
    canvas.render(); applyAnnotations(); renderBlockOptions();
    setStatus(`表格脚本异常（保留上次结果）：${e}`, 'fail');
    return { ok: false, error: String(e?.message || e) };
  }
}

// ---- 表格属性窗格选项联动 ----
function onTableProducerChange() {
  return (async () => {
    const producer = $('opt-table-producer').value;
    mutateSelectedBlock('切换表格计算方式', (b) => {
      if (b.type !== 'table') return;
      b.content = b.content || {};
      b.binding = b.binding || { source: currentSourceId(), script: '', output: '', refresh: 'on_source_change' };
      if (producer === 'static') {
        if (b.content.mode !== 'static' || !Array.isArray(b.content.rows)) {
          const view = readDataView(currentDoc, b.binding.source) || currentDataView;
          const cols = (view?.columns || []).map(colKey);
          const rows = (view?.rows || []).slice(0, 20).map((r) => {
            const o = {};
            cols.forEach((k, i) => { o[k] = Array.isArray(r) ? r[i] : r?.[k]; });
            return o;
          });
          if (cols.length) b.content.columns = cols;
          if (rows.length) b.content.rows = rows;
        }
        b.content.mode = 'static';
        b.binding.script = '';
        b.binding.output = '';
      } else if (producer === 'script') {
        if (b.content.mode === 'static') b.content.mode = 'source';
        if (!b.binding.script) {
          const names = Object.keys(currentDoc.extras || {}).filter((n) => n.startsWith('scripts/') && n.endsWith('.py')).sort();
          const pick = names.find((n) => /table/i.test(n)) || names[names.length - 1] || '';
          if (pick) { b.binding.script = pick; b.binding.output = `cache/tables/${b.id}.json`; }
        }
      } else {
        b.content.mode = 'source';
        b.binding.script = '';
        b.binding.output = '';
      }
    });
    const b = findBlockById(currentDoc, editor.getSelectedId());
    if (!b || b.type !== 'table') return;
    if (producer === 'script') {
      if (!b.binding?.script) await bindTableTemplate(b, 'table_blank');
      else await refreshTableBlock(b);
    }
    renderBlockOptions();
  })();
}

function onTableSourceChange() {
  const sid = $('opt-table-source').value || '';
  mutateSelectedBlock('切换表格数据源', (b) => {
    if (b.type !== 'table') return;
    b.binding = b.binding || { source: '', script: '', output: '', refresh: 'on_source_change' };
    b.binding.source = sid;
  });
}

function onTableScriptChange() {
  const val = $('opt-table-script').value || '';
  mutateSelectedBlock('选择表格脚本', (b) => {
    if (b.type !== 'table') return;
    b.binding = b.binding || { source: currentSourceId(), script: '', output: '', refresh: 'on_source_change' };
    b.binding.script = val;
    b.binding.output = val ? `cache/tables/${b.id}.json` : '';
    if (b.content?.mode === 'static') b.content.mode = 'source';
  });
  const b = findBlockById(currentDoc, editor.getSelectedId());
  if (b && b.type === 'table' && val) return refreshTableBlock(b);
  return null;
}

function onTableColsChange() {
  const keys = Array.from($('opt-table-cols').querySelectorAll('input[data-tbl-col]:checked')).map((n) => n.dataset.tblCol);
  mutateSelectedBlock('选择表格展示列', (b) => {
    if (b.type !== 'table') return;
    b.content = b.content || {};
    b.content.columns = keys;
  });
}

function onTableSortChange() {
  const column = $('opt-table-sort-col').value || '';
  const order = $('opt-table-sort-order').value === 'desc' ? 'desc' : 'asc';
  mutateSelectedBlock('表格排序', (b) => {
    if (b.type !== 'table') return;
    b.content = b.content || {};
    if (!column) delete b.content.sort;
    else b.content.sort = { column, order };
  });
}

function onTableMaxRowsChange() {
  const n = Number($('opt-table-maxrows').value) || 20;
  mutateSelectedBlock('表格行数上限', (b) => {
    if (b.type !== 'table') return;
    b.content = b.content || {};
    b.content.max_rows = n;
  });
}

function onTableFlagChange() {
  const showHeader = $('opt-table-header').checked;
  const zebra = $('opt-table-zebra').checked;
  mutateSelectedBlock('表格外观', (b) => {
    if (b.type !== 'table') return;
    b.content = b.content || {};
    b.content.show_header = showHeader;
    b.content.zebra = zebra;
  });
}

function onTableDensityChange() {
  const density = $('opt-table-density').value;
  mutateSelectedBlock('表格密度', (b) => {
    if (b.type !== 'table') return;
    b.content = b.content || {};
    b.content.density = density;
  });
}

function onTableTitleChange() {
  const title = $('opt-table-title').value.trim();
  mutateSelectedBlock('表格标题', (b) => {
    if (b.type !== 'table') return;
    b.content = b.content || {};
    b.content.title = title;
  });
}

// ---- 图表属性窗格选项联动 ----
function onChartOptionChange() {
  const type = $('opt-chart-type').value;
  const srcId = $('opt-chart-source').value;
  const labelCol = $('opt-chart-label').value;
  const valueCol = $('opt-chart-value').value;
  const title = $('opt-chart-title').value.trim();
  mutateSelectedBlock('修改图表选项', (b) => {
    if (b.type !== 'chart') return;
    b.content = b.content || {};
    b.content.chart_type = type;
    b.content.label_column = labelCol;
    b.content.value_column = valueCol;
    b.content.title = title;
    const opts = {
      legend: $('opt-chart-legend')?.checked !== false,
      data_labels: $('opt-chart-labels')?.checked === true,
      grid: $('opt-chart-grid')?.checked !== false,
      axis_x: ($('opt-chart-axis-x')?.value || '').trim(),
      axis_y: ($('opt-chart-axis-y')?.value || '').trim(),
    };
    const refRaw = $('opt-chart-ref')?.value;
    if (refRaw !== undefined && refRaw !== '' && Number.isFinite(Number(refRaw))) opts.ref_line = Number(refRaw);
    const v2 = $('opt-chart-value2')?.value || '';
    if (v2 && v2 !== valueCol) opts.second_column = v2;
    b.content.options = opts;
    b.binding = b.binding || { source: '', script: '', output: b.content.asset || '', refresh: 'watch' };
    if (srcId) b.binding.source = srcId;
  });
}

async function refreshChartBlock(block) {
  if (!currentDoc || !block) return { ok: false, error: '无文档' };
  const c = block.content || {};
  const srcId = block.binding?.source || currentSourceId();
  const src = sourceById(srcId);
  if (src?.path) {
    $('ds-csv').value = resolveDocRelative(docPathValue(), src.path);
    syncDataFilePill();
  }
  $('ds-source').value = srcId;
  const kinds = ['bar', 'hbar', 'line', 'area', 'pie', 'stacked-bar', 'combo', 'scatter', 'waterfall'];
  $('ds-chart-type').value = kinds.includes(c.chart_type) ? c.chart_type : 'bar';
  $('ds-label').value = c.label_column || '';
  $('ds-value').value = c.value_column || '';
  $('ds-asset').value = c.asset || $('ds-asset').value || 'assets/chart1.svg';
  // v0.0.3：内嵌数据表（type=inline）也可出图——onRefreshData 会走 inlineCacheJson 路径
  const opts = c.options && typeof c.options === 'object' ? c.options : {};
  const vcols = [c.value_column, opts.second_column].filter(Boolean);
  // 图表块绑定的脚本优先作为本次刷新脚本（同时接受 W8 脚本来源确认）
  const scriptSel = $('ds-script');
  if (scriptSel) {
    const sc = block.binding?.script || '';
    if (sc && !Array.from(scriptSel.options).some((o) => o.value === sc)) {
      const opt = document.createElement('option');
      opt.value = sc;
      opt.textContent = sc;
      scriptSel.appendChild(opt);
    }
    scriptSel.value = sc;
  }
  chartRefreshCtx = { chartOptions: Object.keys(opts).length ? opts : null, valueColumns: vcols.length > 1 ? vcols : null };
  let r;
  try { r = await onRefreshData(); } finally { chartRefreshCtx = null; }
  const b2 = findBlockById(currentDoc, block.id);
  if (b2) {
    if (r?.ok) delete b2._chartError; else b2._chartError = r?.error || '刷新失败';
  }
  renderBlockOptions();
  return r;
}

// ---- V5 W5：内嵌数据表 + 表格就地编辑 ----
function inlineSourceIdOf(block) {
  const sid = block?.binding?.source || '';
  if (!sid) return '';
  const src = sourceById(sid);
  return src && src.type === 'inline' ? sid : '';
}

function isTableEditable(block) {
  if (!block || block.type !== 'table' || block.content?.readonly === true) return false;
  if (block.binding?.script) return false;
  const c = block.content || {};
  if (c.mode === 'static') return true;
  return Boolean(inlineSourceIdOf(block));
}

function tableEditModel(block) {
  if (!block || block.type !== 'table') return null;
  const c = block.content || {};
  if (c.mode === 'static') {
    const cols = (c.columns || []).map(colKey).filter(Boolean);
    const rows = (Array.isArray(c.rows) ? c.rows : []).map((r) => {
      if (Array.isArray(r)) { const o = {}; cols.forEach((k, i) => { o[k] = r[i] ?? ''; }); return o; }
      return r && typeof r === 'object' ? { ...r } : {};
    });
    return { kind: 'static', block, cols, rows };
  }
  const sid = inlineSourceIdOf(block);
  if (!sid) return null;
  const view = readDataView(currentDoc, sid);
  if (!view) return null;
  const cols = (view.columns || []).map(colKey).filter(Boolean);
  const rows = (view.rows || []).map((r) => {
    const o = {};
    cols.forEach((k, i) => { o[k] = Array.isArray(r) ? r[i] : r?.[k]; });
    return o;
  });
  return { kind: 'inline', sid, block, cols, rows };
}

function commitTableEditModel(m) {
  if (m.kind === 'static') {
    m.block.content.columns = m.cols.slice();
    m.block.content.rows = m.rows.map((r) => {
      const o = {};
      m.cols.forEach((k) => { o[k] = r[k] ?? ''; });
      return o;
    });
    return;
  }
  const rows = m.rows.map((r) => m.cols.map((k) => r[k] ?? ''));
  const cache = {
    source_id: m.sid, columns: m.cols.slice(),
    schema: m.cols.map((k) => ({ name: k, type: 'str' })),
    rows, row_count: rows.length,
  };
  currentDoc.extras = currentDoc.extras || {};
  currentDoc.extras[`cache/${m.sid}.json`] = Array.from(new TextEncoder().encode(JSON.stringify(cache)));
}

function tableMutation(blockId, label, fn) {
  if (!currentDoc) return false;
  const s = canvas.currentSlide();
  const b = s?.blocks.find((x) => x.id === blockId);
  if (!isTableEditable(b)) return false;
  const m = tableEditModel(b);
  if (!m) return false;
  let changed = false;
  withHistory(label, () => {
    if (fn(m) === false) return;
    changed = true;
    commitTableEditModel(m);
    canvas.render();
    applyAnnotations();
    setDirty(true);
  });
  if (changed) { renderBlockOptions(); renderTree(); renderSlides(); }
  return changed;
}

function tableSetCell(blockId, rowIndex, col, value) {
  return tableMutation(blockId, '编辑表格单元格', (m) => {
    if (!m.rows[rowIndex] || !m.cols.includes(col)) return false;
    m.rows[rowIndex][col] = String(value ?? '');
  });
}

function tableAddRow(blockId) {
  return tableMutation(blockId, '表格加行', (m) => {
    const row = {};
    m.cols.forEach((k) => { row[k] = ''; });
    m.rows.push(row);
  });
}

function tableRemoveRow(blockId) {
  return tableMutation(blockId, '删除表格末行', (m) => {
    if (m.rows.length <= 1) return false;
    m.rows.pop();
  });
}

function tableAddColumn(blockId) {
  return tableMutation(blockId, '表格加列', (m) => {
    let n = m.cols.length + 1;
    const used = new Set(m.cols);
    let key = `列${n}`;
    while (used.has(key)) { n++; key = `列${n}`; }
    m.cols.push(key);
    m.rows.forEach((r) => { r[key] = ''; });
  });
}

function tableRemoveColumn(blockId) {
  return tableMutation(blockId, '删除表格末列', (m) => {
    if (m.cols.length <= 1) return false;
    const key = m.cols.pop();
    m.rows.forEach((r) => { delete r[key]; });
  });
}

function tableSetReadonly(blockId, on) {
  const s = canvas.currentSlide();
  const b = s?.blocks.find((x) => x.id === blockId);
  if (!b || b.type !== 'table') return false;
  withHistory('切换表格只读', () => {
    b.content = b.content || {};
    if (on) b.content.readonly = true; else delete b.content.readonly;
    canvas.render();
    setDirty(true);
  });
  renderBlockOptions();
  return true;
}

async function addInlineSource() {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return null; }
  const beforeSnap = history.snapshot(currentDoc);
  const used = new Set((currentDoc.sources?.sources || []).map((s) => s.id));
  let n = 1;
  while (used.has(`inline${n}`)) n++;
  const sid = `inline${n}`;
  const columns = ['项目', '数值', '备注'];
  const rows = [['项目A', 120, ''], ['项目B', 80, ''], ['项目C', 60, '']];
  const cache = {
    source_id: sid, columns,
    schema: columns.map((k) => ({ name: k, type: 'str' })),
    rows, row_count: rows.length,
  };
  currentDoc.sources = currentDoc.sources || { sources: [] };
  currentDoc.sources.sources.push({
    id: sid, name: `内嵌表 ${n}`, type: 'inline', path: '', encoding: 'utf-8-sig',
    checksum_sha256: '', watch: false, last_loaded: '', cache: `cache/${sid}.json`,
  });
  currentDoc.extras = currentDoc.extras || {};
  currentDoc.extras[`cache/${sid}.json`] = Array.from(new TextEncoder().encode(JSON.stringify(cache)));
  setDirty(true);
  commitHistory('添加内嵌数据表', beforeSnap);
  selectedSourceId = sid;
  renderSourceWorkbench();
  renderTree();
  setStatus(`已添加内嵌数据表 ${sid}（未保存）`, 'ok');
  return sid;
}

// ---- 数据工作台（源卡片 / 预览 / 字段 / 错误恢复） ----
function showSourceError(msg) {
  const el = $('source-error');
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || '';
}

function renderSourcePreview(src, view) {
  const box = $('source-preview');
  const meta = $('source-preview-meta');
  const fields = $('source-fields');
  if (!box) return;
  if (!view || !Array.isArray(view.columns)) {
    box.innerHTML = `<div class="hint">${src ? '该数据源还没有缓存，点「刷新」读取 CSV。' : '暂无数据视图。'}</div>`;
    if (meta) meta.textContent = '—';
    if (fields) fields.innerHTML = '';
    return;
  }
  const cols = view.columns.map(colKey).filter(Boolean);
  const allRows = Array.isArray(view.rows) ? view.rows : [];
  const rows = allRows.slice(0, 50);
  if (meta) meta.textContent = `${view.row_count ?? allRows.length} 行 × ${cols.length} 列 · 显示前 ${rows.length} 行`;
  const head = cols.map((k) => `<th>${esc(k)}</th>`).join('');
  const body = rows.map((r) => `<tr>${cols.map((k, i) => {
    const v = Array.isArray(r) ? r[i] : r?.[k];
    return `<td>${esc(v ?? '')}</td>`;
  }).join('')}</tr>`).join('');
  box.innerHTML = `<table class="hb-table density-compact"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  if (fields) {
    fields.innerHTML = cols.map((k) => {
      const vals = rows.map((r) => (Array.isArray(r) ? r[cols.indexOf(k)] : r?.[k])).filter((x) => x !== '' && x != null);
      const isNum = vals.length > 0 && vals.every((x) => typeof x === 'number' || Number.isFinite(Number(x)));
      return `<span class="field-chip" title="${esc(k)}"><b>${esc(k)}</b><i>${isNum ? 'number' : 'text'}</i></span>`;
    }).join('');
  }
}

/** v0.0.3 #8-B2：脚本管理器——脚本列表 + 产物（按 binding.script 关联的图/表/文本块）。 */
function renderScriptManager() {
  const sl = $('sm-script-list');
  const ol = $('sm-output-list');
  const cnt = $('sm-output-count');
  if (!sl || !ol) return;
  const doc = currentDoc;
  const names = doc && typeof scripts?.listScripts === 'function' ? scripts.listScripts() : [];
  // 脚本列表
  sl.innerHTML = names.length
    ? names.map((n) => {
      const builtin = /^scripts\/(bar|line|scatter|waterfall|table_|table_blank)/.test(n);
      return `<div class="sm-item" data-sm-script="${esc(n)}"><span class="sm-kind">${builtin ? '内置' : '脚本'}</span><span class="sm-name">${esc(n)}</span></div>`;
    }).join('')
    : '<div class="hint">暂无脚本 · 点「新建」或在「脚本」标签插入模板。</div>';
  // 产物：遍历所有块，按 binding.script / content.script 归类；无脚本绑定的图/表也列出（内置产物）
  const outputs = [];
  const typeLabel = { chart: '图', table: '表', text: '文', image: '图' };
  for (const s of doc?.content?.slides || []) {
    for (const b of s.blocks || []) {
      if (!['chart', 'table', 'text', 'image'].includes(b.type)) continue;
      const script = b.binding?.script || b.content?.script || '';
      outputs.push({ id: b.id, type: b.type, script, label: b.content?.title || b.content?.alt || b.content?.text || b.id });
    }
  }
  if (cnt) cnt.textContent = String(outputs.length);
  ol.innerHTML = outputs.length
    ? outputs.map((o) => {
      const src = o.script ? esc(o.script.split('/').pop()) : '内置';
      return `<div class="sm-item" data-sm-output="${esc(o.id)}"><span class="sm-kind">${typeLabel[o.type] || '块'}</span><span class="sm-name">${esc(String(o.label).slice(0, 18))}</span><span class="sm-meta">${src}</span></div>`;
    }).join('')
    : '<div class="hint">暂无产物 · 运行脚本生成图 / 表 / 文本后在此列出。</div>';
}

function renderSourceWorkbench() {
  renderScriptManager();
  const list = $('source-list');
  if (!list) return;
  const doc = currentDoc;
  const srcs = doc?.sources?.sources || [];
  if (!doc) {
    list.innerHTML = '<div class="hint">新建或打开文档后管理数据源。</div>';
    showSourceError('');
    renderSourcePreview(null, null);
    return;
  }
  if (!srcs.length) {
    list.innerHTML = '<div class="hint">还没有数据源。点「添加数据源」选择 CSV 开始。</div>';
  } else {
    const activeId = currentSourceId();
    list.innerHTML = srcs.map((s) => {
      const active = s.id === activeId;
      const view = readDataView(doc, s.id);
      const rows = view?.row_count ?? (Array.isArray(view?.rows) ? view.rows.length : '?');
      const cols = view?.columns?.length ?? '?';
      const name = s.name || (s.path ? baseNameOf(s.path) : s.id);
      const hasCache = !!view;
      const dot = hasCache ? (s.path ? 'ok' : 'warn') : 'fail';
      const dotTip = hasCache ? (s.path ? '缓存就绪' : '已固化（无外部路径）') : '无缓存：请刷新';
      const meta = `${rows} 行 × ${cols} 列 · ${s.path ? esc(s.path) : '已固化快照'}${s.checksum_sha256 ? ` · sha256 ${esc(String(s.checksum_sha256).slice(0, 8))}…` : ''}`;
      return `<div class="source-card${active ? ' active' : ''}" data-source-id="${esc(s.id)}">
        <div class="source-top">
          <span class="source-dot ${dot}" title="${dotTip}"></span>
          <span class="source-name" data-src-action="select" title="${esc(s.id)}">${esc(name)}</span>
          <span class="source-id muted">${esc(s.id)}</span>
        </div>
        <div class="source-meta">${meta}</div>
        <div class="source-actions">
          <button class="pane-mini" data-src-action="refresh" title="重新读取 CSV 更新缓存">刷新</button>
          <button class="pane-mini" data-src-action="preview" title="预览前 50 行">预览</button>
          <button class="pane-mini" data-src-action="relocate" title="重新选择 CSV 文件">重新定位</button>
          <button class="pane-mini" data-src-action="snapshot" title="脱离外部文件，保留当前缓存">固化</button>
          <button class="pane-mini" data-src-action="watch" title="监听外部 CSV 变化">${s.watch ? '监听中' : '未监听'}</button>
        </div>
      </div>`;
    }).join('');
  }
  const src = sourceById(currentSourceId());
  showSourceError('');
  renderSourcePreview(src, src ? readDataView(doc, src.id) : null);
}

function selectSource(id) {
  selectedSourceId = id || null;
  if ($('ds-source')) $('ds-source').value = id || 'src1';
  if (currentDoc) {
    const src = sourceById(id);
    if (src?.path && $('ds-csv')) $('ds-csv').value = resolveDocRelative(docPathValue(), src.path);
    syncDataFilePill();
  }
  renderSourceWorkbench();
}

/** 导入/刷新数据源（source_import）：成功后替换文档、标脏并记历史 */
async function importSource({ sourceId, path, encoding = 'utf-8-sig', watch = true, name = '', label = '添加数据源' }) {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return false; }
  const beforeSnap = history.snapshot(currentDoc);
  setStatus(`正在解析数据文件并导入数据源 ${sourceId}…`, 'wait');
  try {
    const r = await invoke('source_import', { document: currentDoc, sourceId, path, encoding, watch, name });
    if (!r?.ok) { setStatus(`${label}失败：${r?.error || '未知'}`, 'fail'); return false; }
    currentDoc = r.document || currentDoc;
    currentDataView = r.data_view || deriveDataView(currentDoc);
    syncActiveTabData();
    editor.setDocument(currentDoc);
    canvas.setDocument(currentDoc, true);
    setDirty(true);
    commitHistory(label, beforeSnap);
    selectedSourceId = sourceId;
    if ($('ds-source')) $('ds-source').value = sourceId;
    if ($('ds-csv')) $('ds-csv').value = path;
    syncDataFilePill();
    renderSourceWorkbench();
    renderBlockOptions();
    renderTree(); renderSlides(); renderOutline();
    setStatus(`${label}成功：${sourceId}（${currentDataView?.row_count ?? '?'} 行，未保存）`, 'ok');
    return true;
  } catch (e) {
    setStatus(`${label}异常：${e}`, 'fail');
    return false;
  }
}

async function refreshSource(id) {
  const src = sourceById(id);
  if (!src) return;
  if (!src.path) { setStatus(`数据源 ${id} 已固化：没有外部路径可刷新`, 'muted'); return; }
  await importSource({
    sourceId: src.id, path: resolveDocRelative(docPathValue(), src.path),
    encoding: src.encoding || 'utf-8-sig', watch: src.watch !== false, name: src.name || '', label: '刷新数据源',
  });
}

async function relocateSource(id) {
  const src = sourceById(id);
  if (!src) return;
  const picked = await pickOpen({ title: '重新定位数据源', filters: [FILTER_DATA], defaultPath: src.path ? dirOf(resolveDocRelative(docPathValue(), src.path)) : undefined });
  if (picked.supported) {
    if (!picked.path) return;
    await importSource({
      sourceId: src.id, path: picked.path, encoding: src.encoding || 'utf-8-sig',
      watch: src.watch !== false, name: src.name || '', label: '重新定位数据源',
    });
    return;
  }
  showSourceError('系统文件对话框不可用：请在「添加数据源」向导解析预览后导入，或重试定位');
  setStatus('重新定位需要系统文件对话框（当前不可用）', 'wait');
}

function snapshotSource(id) {
  const src = sourceById(id);
  if (!src) return;
  if (!src.path && !readDataView(currentDoc, id)) { setStatus('该数据源没有可固化的内容', 'fail'); return; }
  const before = history.snapshot(currentDoc);
  src.path = '';
  src.watch = false;
  if ($('ds-source')?.value === id) { $('ds-csv').value = ''; syncDataFilePill(); }
  setDirty(true);
  commitHistory('固化数据源快照', before);
  renderSourceWorkbench();
  renderBlockOptions();
  setStatus(`已固化数据源 ${id} 的缓存快照（不再依赖外部 CSV，未保存）`, 'ok');
}

function toggleSourceWatch(id) {
  const src = sourceById(id);
  if (!src) return;
  const before = history.snapshot(currentDoc);
  src.watch = !src.watch;
  setDirty(true);
  commitHistory(src.watch ? '开启数据源监听' : '关闭数据源监听', before);
  renderSourceWorkbench();
  setStatus(`数据源 ${id}：${src.watch ? '监听中' : '未监听'}（未保存）`, 'wait');
}

// ---- 添加数据源向导（选文件 → 解析预览 → 导入为数据源） ----
function updateSourceDialogHint() {
  const hint = $('src-hint');
  if (hint) hint.textContent = srcWizard.path ? '确认后写入文档包内 cache/<源 ID>.json' : '';
}

function openSourceDialog() {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
  srcWizard = { path: '', preview: null };
  $('src-file-pill').textContent = '未选择';
  $('src-file-pill').classList.add('empty');
  $('src-name').value = '';
  $('src-encoding').value = 'utf-8-sig';
  $('src-watch').checked = true;
  $('src-preview-status').textContent = '选择文件后点「解析预览」';
  $('src-preview-status').className = 'muted';
  $('src-preview-table').innerHTML = '';
  $('btn-src-confirm').disabled = true;
  $('src-hint').textContent = '';
  const dlg = $('source-dialog');
  if (dlg) dlg.hidden = false;
}

function closeSourceDialog() {
  const dlg = $('source-dialog');
  if (dlg) dlg.hidden = true;
}

function setWizardPath(path) {
  srcWizard.path = path;
  srcWizard.preview = null;
  const pill = $('src-file-pill');
  pill.textContent = baseNameOf(path);
  pill.title = path;
  pill.classList.remove('empty');
  const nameInput = $('src-name');
  if (nameInput) nameInput.placeholder = baseNameOf(path).replace(/\.[^.]+$/, '') || '默认取文件名';
  $('btn-src-confirm').disabled = true;
  $('src-preview-status').textContent = '已选择文件，点「解析预览」';
  $('src-preview-status').className = 'muted';
  updateSourceDialogHint();
}

async function wizardPick() {
  const picked = await pickOpen({ title: '选择数据文件', filters: [FILTER_DATA] });
  if (!picked.supported) {
    setStatus('系统文件对话框不可用：可在设置 → 高级 填写 CSV 路径后重试', 'wait');
    return;
  }
  if (!picked.path) return;
  setWizardPath(picked.path);
}

function renderWizardPreview(r) {
  const box = $('src-preview-table');
  const cols = (r.columns || []).map(colKey).filter(Boolean);
  const rows = (r.rows || []).slice(0, 8);
  if (!cols.length) { box.innerHTML = '<div class="hint">无列</div>'; return; }
  const head = cols.map((c) => `<th>${esc(c)}</th>`).join('');
  const body = rows.map((row) => `<tr>${cols.map((c, i) => `<td>${esc((Array.isArray(row) ? row[i] : row?.[c]) ?? '')}</td>`).join('')}</tr>`).join('');
  box.innerHTML = `<table class="hb-table density-compact"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

async function wizardPreview() {
  if (!srcWizard.path) {
    $('src-preview-status').textContent = '请先选择 CSV 文件';
    $('src-preview-status').className = 'fail';
    return;
  }
  $('src-preview-status').textContent = '正在解析预览…';
  $('src-preview-status').className = 'wait';
  try {
    const r = await invoke('source_preview', { path: srcWizard.path, encoding: $('src-encoding').value });
    if (!r?.ok) {
      srcWizard.preview = null;
      $('src-preview-status').textContent = `预览失败：${r?.error || '未知'}`;
      $('src-preview-status').className = 'fail';
      $('btn-src-confirm').disabled = true;
      $('src-preview-table').innerHTML = '';
      return;
    }
    srcWizard.preview = r;
    $('src-preview-status').textContent = `解析成功：${r.row_count ?? (r.rows || []).length} 行 × ${(r.columns || []).length} 列（预览前 ${(r.rows || []).length} 行）`;
    $('src-preview-status').className = 'ok';
    $('src-hint').textContent = '确认后写入文档包内 cache/<源 ID>.json';
    renderWizardPreview(r);
    $('btn-src-confirm').disabled = false;
  } catch (e) {
    $('src-preview-status').textContent = `预览异常：${e}`;
    $('src-preview-status').className = 'fail';
    $('btn-src-confirm').disabled = true;
  }
}

async function wizardConfirm() {
  if (!currentDoc || !srcWizard.path) return;
  const sourceId = nextSourceId();
  const name = $('src-name').value.trim() || baseNameOf(srcWizard.path).replace(/\.[^.]+$/, '');
  const btn = $('btn-src-confirm');
  setBusy(btn, true, '导入中…');
  const ok = await importSource({
    sourceId, path: srcWizard.path, encoding: $('src-encoding').value,
    watch: $('src-watch').checked, name, label: '添加数据源',
  });
  setBusy(btn, false);
  if (ok) {
    closeSourceDialog();
    window.__shell?.setPane?.('data');
  }
}

// ---- P4 监听 ----
function setWatchStatus(text, cls = 'muted') {
  const el = $('watch-status');
  if (!el) return;
  el.className = cls;
  el.textContent = text;
}

async function startWatch() {
  const path = $('ds-csv').value.trim();
  const sid = $('ds-source').value.trim() || 'src1';
  if (!path) { setWatchStatus('未监听（未填 CSV 路径）', 'muted'); return; }
  try {
    const r = await invoke('watch_set', { entries: [{ sourceId: sid, path }] });
    if (r?.ok) {
      watchPath = path;
      watchSpec = `${normPath(path)}|${sid}`;
      setWatchStatus(`监听中：${path.split(/[\\/]/).pop()}`, 'ok');
    } else {
      watchPath = null;
      watchSpec = null;
      setWatchStatus(`监听失败：${r?.error || '未知'}`, 'fail');
    }
  } catch (e) {
    watchPath = null;
    watchSpec = null;
    setWatchStatus(`监听异常：${e}`, 'fail');
  }
}

async function stopWatch() {
  watchPath = null;
  watchSpec = null;
  try { await invoke('watch_stop', {}); } catch (_) {}
  setWatchStatus('未监听', 'muted');
}

// 事件订阅：进度提示 + 数据变化自动刷新
listen('data-progress', (ev) => {
  const p = ev?.payload || {};
  if (p.stage === 'done' || p.stage === 'error') {
    // 终态由 onRefreshData 的返回值统一展示
    return;
  }
  if (p.message) setPipelineStatus(p.message, 'wait', true);
});

listen('data-changed', (ev) => {
  const p = ev?.payload || {};
  if (!currentDoc) return;
  if (!$('ds-watch').checked) return;
  if (normPath(p.path) !== normPath($('ds-csv').value)) return;
  setStatus('检测到 CSV 变化 → 自动刷新…', 'wait');
  onRefreshData({ auto: true });
});

$('ds-watch').addEventListener('change', () => {
  if ($('ds-watch').checked) startWatch();
  else stopWatch();
});

// ---- 缩放 ----
$('btn-zoom-in').addEventListener('click', () => canvas.zoomBy(1.15));
$('btn-zoom-out').addEventListener('click', () => canvas.zoomBy(1 / 1.15));
$('btn-zoom-fit').addEventListener('click', () => canvas.resetZoom());
$('stage-wrap').addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  canvas.zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
}, { passive: false });

// ---- P7 导出（PPTX / PDF）与演示模式 ----
async function onExportPptx() {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
  let path = $('export-path').value.trim() || defaultExportPath($('doc-path').value, 'pptx');
  const picked = await pickSave({ title: '导出 PPTX', defaultPath: path, filters: [FILTER_PPTX] });
  if (picked.supported) {
    if (!picked.path) { setStatus('已取消导出', 'muted'); return; }
    path = ensureExt(picked.path, 'pptx');
    $('export-path').value = path;
  }
  setStatus('正在导出 PPTX（编译文字 → 栅格化图表 → 生成可编辑幻灯片）…', 'wait');
  setBusy($('btn-export-pptx'), true, '导出中…');
  try {
    const r = await exportPptx(currentDoc, currentDataView, path);
    if (r?.ok) {
      setStatus(`✓ PPTX 已导出：${r.path}（${r.slides} 页${r.notes ? ` · 备注 ${r.notes} 页` : ''}${r.media ? ` · 图片 ${r.media}` : ''} · ${Math.max(1, Math.round((r.bytes || 0) / 1024))} KB）`, 'ok');
    } else {
      setStatus(`导出 PPTX 失败：${r?.error || '未知'}`, 'fail');
    }
  } catch (e) {
    setStatus(`导出 PPTX 异常：${e}`, 'fail');
  } finally {
    setBusy($('btn-export-pptx'), false);
  }
}

async function onExportPdf() {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
  try {
    setStatus('正在生成打印视图（每页 13.333×7.5in 横向）…', 'wait');
    const pages = await exportPdf(currentDoc, currentDataView);
    setStatus(`已调起打印：共 ${pages} 页 · 在打印对话框选「另存为 PDF」（PDF 不含演讲者备注）`, 'ok');
  } catch (e) {
    setStatus(`导出 PDF 异常：${e}`, 'fail');
  }
}

// ---- P7 备注栏折叠（U1：折叠状态存 app_state.json） ----
let notesCollapsed = false;
function toggleNotesBar(persist = true) {
  notesCollapsed = !notesCollapsed;
  const bar = document.querySelector('.notes-bar');
  if (bar) bar.classList.toggle('collapsed', notesCollapsed);
  $('btn-notes-toggle').textContent = notesCollapsed ? '展开' : '收起';
  if (persist) patchState({ notesCollapsed });
}

/** 脚本抽屉顶部跟随顶栏实际高度（U1 外壳：标题栏 + 选项卡 + 功能区） */
function syncDrawerTop() {
  const top = document.querySelector('.shell-top');
  const drawer = $('script-drawer');
  if (top && drawer) drawer.style.top = `${Math.round(top.getBoundingClientRect().bottom)}px`;
}
window.addEventListener('resize', syncDrawerTop);

// ---- 回归探针 ----
async function probePing() {
  try {
    const r = await invoke('ping');
    $('ping-status').className = 'badge ok'; $('ping-status').textContent = '✓';
    $('probe-detail').textContent = `ping: pong=${r.pong} ts=${r.ts}`;
  } catch (e) {
    $('ping-status').className = 'badge fail'; $('ping-status').textContent = '✗';
    $('probe-detail').textContent = String(e);
  }
}
async function probeSidecar() {
  try {
    const r = await invoke('sidecar_hello');
    $('sidecar-status').className = r.ok ? 'badge ok' : 'badge fail';
    $('sidecar-status').textContent = r.ok ? '✓' : '✗';
    $('probe-detail').textContent += r.ok ? `\nsidecar: ${JSON.stringify(r.payload)}` : `\nsidecar 错误: ${r.error}`;
  } catch (e) {
    $('sidecar-status').className = 'badge fail'; $('sidecar-status').textContent = '✗';
    $('probe-detail').textContent += `\nsidecar 异常: ${e}`;
  }
}

// ================= U7b/U7c：导入 PowerPoint / Word（sidecar 近似还原 + 降级报告） =================
const FILTER_DOCX = { name: 'Word 文档', extensions: ['docx'] };
let importBusy = false;
let importReportTabId = null;
let lastImportReport = null;

function closeImportReport() {
  const d = $('import-report-dialog');
  if (d) d.hidden = true;
}

function reportChip(label, value) {
  return `<span class="ir-chip">${esc(label)} ${esc(String(value ?? 0))}</span>`;
}

function showImportReport(report, tabId) {
  const dlg = $('import-report-dialog');
  if (!dlg) return;
  importReportTabId = tabId || null;
  const r = report && typeof report === 'object' ? report : {};
  lastImportReport = r;
  const counts = r.counts && typeof r.counts === 'object' ? r.counts : {};
  const kind = r.kind === 'docx' ? 'Word（.docx）' : 'PowerPoint（.pptx）';
  const pages = r.pages ?? counts.pages ?? counts.slides ?? 0;
  const sum = $('import-report-summary');
  if (sum) {
    sum.textContent = `已导入 ${r.file || '文档'}（${kind}）：共 ${pages} 页${r.truncated ? '（超出上限已截断）' : ''}。`
      + (r.kind === 'docx' ? '按内容流重排为 16:9，不保留原版面。' : '近似还原为可编辑块，不承诺版面保真。');
  }
  const chips = $('import-report-counts');
  if (chips) {
    const rows = [reportChip('页', pages), reportChip('文本块', counts.text ?? 0), reportChip('图片', counts.image ?? 0), reportChip('表格', counts.table ?? 0)];
    if (r.kind !== 'docx') rows.splice(4, 0, reportChip('备注', counts.notes ?? 0));
    if (r.truncated) rows.push('<span class="ir-chip" style="color:var(--warning)">已截断</span>');
    chips.innerHTML = rows.join('');
  }
  const deg = $('import-report-degraded');
  if (deg) {
    const list = Array.isArray(r.degraded) ? r.degraded : [];
    const warns = Array.isArray(r.warnings) ? r.warnings : [];
    let html = '';
    if (list.length) {
      const totalDeg = list.reduce((n, x) => n + (Number(x.count) || 0), 0);
      html += `<div class="import-degraded"><div style="font-weight:600;color:var(--warning)">降级清单（${totalDeg} 项）</div><ul>${list.map((x) => `<li>${esc(x.type || '项目')} × ${esc(String(x.count ?? 0))}：${esc(x.reason || '已跳过')}</li>`).join('')}</ul></div>`;
    } else {
      html += '<div class="import-degraded">无降级项（全部元素已映射为可编辑块）</div>';
    }
    if (warns.length) html += `<div class="import-degraded"><ul>${warns.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>`;
    deg.innerHTML = html;
  }
  dlg.hidden = false;
  $('btn-import-open')?.focus();
}

async function runImport(path, kind) {
  if (importBusy) { setStatus('正在导入中，请稍候…', 'wait'); return false; }
  if (!path) return false;
  const k = kind === 'docx' ? 'docx' : 'pptx';
  if (k === 'docx') {
    const ok = typeof window.confirm === 'function'
      ? window.confirm('Word 文档将按内容流重排为 16:9 幻灯片，不保留原版面。继续导入？')
      : true;
    if (!ok) { setStatus('已取消导入', 'muted'); return false; }
  }
  importBusy = true;
  setStatus(`正在导入 ${k === 'docx' ? 'Word' : 'PowerPoint'}：${baseNameOf(path)}…`, 'wait');
  try {
    const r = await invoke('import_document', { path, kind: k });
    if (!r?.ok || !r.document) {
      const msg = r?.error || '未知错误';
      setStatus(`导入失败：${msg}`, 'fail');
      toast(`导入失败：${msg}`, { type: 'fail' });
      return false;
    }
    const doc = r.document;
    doc.extras = doc.extras || {};
    if (!doc.annotations) doc.annotations = { rules: [] };
    if (!doc.sources) doc.sources = { sources: [] };
    if (!Array.isArray(doc.content?.slides)) { setStatus('导入失败：生成的文档缺少幻灯片', 'fail'); return false; }
    const rep = r.report || {};
    const tab = createTabForDoc(doc, '', '导入');
    tab.dirty = true;
    setDirty(true);
    renderDocTabs();
    showImportReport(rep, tab.id);
    toast(`已导入 ${doc.content.slides.length} 页（${k === 'pptx' ? 'PowerPoint' : 'Word'}）`, { type: 'ok' });
    setStatus(`已导入${k === 'pptx' ? ' PowerPoint' : ' Word'} 文档：${doc.content.slides.length} 页（未保存，可另存为 .hb）`, 'ok');
    return true;
  } catch (e) {
    const msg = String(e?.message || e);
    setStatus(`导入异常：${msg}`, 'fail');
    toast(`导入失败：${msg}`, { type: 'fail' });
    return false;
  } finally {
    importBusy = false;
  }
}

async function onImportKind(kind) {
  const k = kind === 'docx' ? 'docx' : 'pptx';
  const picked = await pickOpen({
    title: k === 'docx' ? '导入 Word 文档（.docx）' : '导入 PowerPoint（.pptx）',
    filters: [k === 'docx' ? FILTER_DOCX : FILTER_PPTX],
  });
  if (!picked.supported) { setStatus('系统文件对话框不可用：无法选择导入文件', 'wait'); return false; }
  if (!picked.path) { setStatus('已取消导入', 'muted'); return false; }
  return runImport(picked.path, k);
}

async function onWelcomeImport() {
  const picked = await pickOpen({
    title: '导入文档（PowerPoint .pptx / Word .docx）',
    filters: [FILTER_PPTX, FILTER_DOCX],
  });
  if (!picked.supported) { setStatus('系统文件对话框不可用：无法选择导入文件', 'wait'); return; }
  if (!picked.path) return;
  const lower = String(picked.path).toLowerCase();
  if (lower.endsWith('.docx')) return runImport(picked.path, 'docx');
  if (lower.endsWith('.pptx')) return runImport(picked.path, 'pptx');
  setStatus('仅支持导入 .pptx / .docx 文件', 'fail');
}

// ---- 事件绑定 ----
$('btn-welcome-import')?.addEventListener('click', () => onWelcomeImport());
window.addEventListener('hb:import', (e) => { onImportKind(e.detail?.kind); });
$('btn-import-open')?.addEventListener('click', () => closeImportReport());
$('btn-import-report-close')?.addEventListener('click', () => closeImportReport());
$('import-report-dialog')?.addEventListener('click', (e) => { if (e.target === $('import-report-dialog')) closeImportReport(); });
$('btn-import-discard')?.addEventListener('click', () => {
  const tabId = importReportTabId;
  closeImportReport();
  importReportTabId = null;
  if (tabId) closeTab(tabId, true);
  toast('已丢弃导入的文档', { type: 'info' });
});
$('btn-add-rule').addEventListener('click', onSaveRule);
$('an-apply')?.addEventListener('change', onApplyChange);
// v0.0.3 #8-B2：脚本管理器交互
$('btn-sm-new')?.addEventListener('click', () => { scripts.newBlank(); });
$('sm-script-list')?.addEventListener('click', (e) => {
  const item = e.target.closest('[data-sm-script]');
  if (item) scripts.openScript(item.dataset.smScript, { expand: true });
});
$('sm-output-list')?.addEventListener('click', (e) => {
  const item = e.target.closest('[data-sm-output]');
  if (!item) return;
  const id = item.dataset.smOutput;
  // 找到块所在页并切过去，再选中
  const doc = currentDoc;
  if (!doc) return;
  doc.content.slides.forEach((s, i) => {
    if ((s.blocks || []).some((b) => b.id === id)) canvas.goto(i);
  });
  editor.selectBlock(id);
  setStatus(`已定位产物 ${id}`, 'muted');
});
/** 图层顺序：上移/下移规则（决定叠加顺序），存回 rules 数组顺序。 */
function moveRule(id, dir) {
  if (!currentDoc) return;
  const rules = currentDoc.annotations.rules || [];
  const i = rules.findIndex((r) => r.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= rules.length) return;
  withHistory(dir < 0 ? '上移标注图层' : '下移标注图层', () => {
    [rules[i], rules[j]] = [rules[j], rules[i]];
    setDirty(true);
    renderRules();
    applyAnnotations();
  });
}
$('rule-list').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (del) { e.stopPropagation(); onDeleteRule(del.dataset.del); return; }
  const up = e.target.closest('[data-rule-up]');
  if (up) { e.stopPropagation(); moveRule(up.dataset.ruleUp, -1); return; }
  const down = e.target.closest('[data-rule-down]');
  if (down) { e.stopPropagation(); moveRule(down.dataset.ruleDown, 1); return; }
  const item = e.target.closest('[data-rule]');
  if (!item || !currentDoc) return;
  const rule = (currentDoc.annotations.rules || []).find((r) => r.id === item.dataset.rule);
  if (rule) loadRuleToForm(rule);
});
$('rule-list').addEventListener('change', (e) => {
  const tgl = e.target.closest('[data-toggle-rule]');
  if (!tgl || !currentDoc) return;
  const rule = (currentDoc.annotations.rules || []).find((r) => r.id === tgl.dataset.toggleRule);
  if (!rule) return;
  const enable = tgl.checked;
  withHistory(enable ? '启用规则' : '停用规则', () => {
    rule.enabled = enable;
    setDirty(true);
    applyAnnotations();
    setStatus(enable ? `已启用规则 ${rule.id}` : `已停用规则 ${rule.id}`, 'wait');
  });
});
function applyRuleTemplate() {
  const sel = $('an-template');
  const v = sel ? sel.value : '';
  if (!v) return;
  const map = {
    peak: { scope: 'point', kind: 'marker', when: 'y == max(y)', label: '峰值', fill: '' },
    above_avg: { scope: 'point', kind: 'highlight', when: 'y > avg(y)', label: '', fill: '#FFD166' },
    below: { scope: 'point', kind: 'highlight', when: 'y < 200', label: '低于阈值', fill: '#FFD166' },
    between: { scope: 'point', kind: 'highlight', when: 'y >= 200 and y <= 400', label: '区间内', fill: '#FFE5E5' },
    cell_high: { scope: 'cell', kind: 'highlight', when: 'value > 400', label: '', fill: '#FFD166' },
    cell_label: { scope: 'cell', kind: 'label', when: 'col == "region"', label: '分类', fill: '' },
  };
  const t = map[v];
  if (!t) return;
  if ($('an-scope')) $('an-scope').value = t.scope;
  if ($('an-kind')) $('an-kind').value = t.kind;
  $('an-when').value = t.when;
  $('an-label').value = t.label;
  $('an-fill').value = t.fill;
  // 表格模板自动选第一个 table 目标；图表模板优先保留当前目标
  if (v.startsWith('cell_')) {
    const tb = targetBlocksOfDoc().filter((b) => b.type === 'table')[0];
    if (tb) $('an-target').value = tb.id;
  } else {
    const ch = targetBlocksOfDoc().filter((b) => b.type === 'chart')[0];
    if (ch && !$('an-target').value) $('an-target').value = ch.id;
  }
  setAnStatus(`已填入模板：${sel.options[sel.selectedIndex].textContent}（点「添加规则」生效）`, 'muted');
}
/** P8：打开内置示例（打包后在 resources/examples/demo.hb，开发期在项目 examples/） */
async function onDemo() {
  try {
    setStatus('正在打开示例…', 'wait');
    const p = await invoke('demo_path');
    if (!p) { setStatus('打开示例失败：未找到内置示例文档', 'fail'); return; }
    await openDocAt(p);
  } catch (e) { setStatus(`打开示例异常：${e}`, 'fail'); }
}
$('btn-new').addEventListener('click', onNew);
$('btn-open').addEventListener('click', onOpen);
$('btn-demo').addEventListener('click', onDemo);
$('btn-save').addEventListener('click', onSave);
$('btn-add-slide').addEventListener('click', addSlide);
$('btn-add-text').addEventListener('click', () => addBlock('text'));
$('btn-add-image').addEventListener('click', () => addBlock('image'));
$('btn-add-shape')?.addEventListener('click', () => addBlock('shape'));
$('btn-add-header').addEventListener('click', () => addLayoutBlock('header'));
$('btn-add-footer').addEventListener('click', () => addLayoutBlock('footer'));
$('btn-add-caption').addEventListener('click', () => addLayoutBlock('caption'));
$('btn-add-refs').addEventListener('click', () => addLayoutBlock('refs'));
$('btn-apply-chrome').addEventListener('click', applyChromeToAll);
$('layout-header-text').addEventListener('input', onLayoutDefaultChange);
$('layout-header-page').addEventListener('change', onLayoutDefaultChange);
$('layout-footer-text').addEventListener('input', onLayoutDefaultChange);
$('opt-cap-prefix').addEventListener('change', onBlockOptionChange);
$('opt-cap-number').addEventListener('change', onBlockOptionChange);
$('opt-header-page').addEventListener('change', onBlockOptionChange);
$('opt-refs-title').addEventListener('change', onBlockOptionChange);
$('btn-delete').addEventListener('click', () => editor.deleteSelected());
$('btn-prev').addEventListener('click', () => canvas.prev());
$('btn-next').addEventListener('click', () => canvas.next());
$('btn-refresh-data').addEventListener('click', () => onRefreshData());
$('btn-refresh-data-side').addEventListener('click', () => onRefreshData());
$('btn-present').addEventListener('click', () => presenter.open());
$('btn-present-speaker')?.addEventListener('click', () => presenter.open({ speaker: true }));
$('btn-export-center').addEventListener('click', () => exportCenter.open());
$('btn-export-pptx').addEventListener('click', onExportPptx);
$('btn-export-pdf').addEventListener('click', onExportPdf);
$('btn-notes-toggle').addEventListener('click', toggleNotesBar);
$('doc-path').addEventListener('change', () => {
  const cur = $('export-path').value.trim();
  if (!cur || /\.pptx$/i.test(cur)) $('export-path').value = defaultExportPath($('doc-path').value, 'pptx');
});
window.addEventListener('afterprint', () => {
  const root = $('print-root');
  if (root) root.replaceChildren();
});
$('rerun').addEventListener('click', () => { $('probe-detail').textContent = ''; probePing(); probeSidecar(); });

// ---- U1：数据文件选择（原生对话框）+ 路径回退 ----
async function onPickCsv() {
  const picked = await pickOpen({ title: '选择数据文件', filters: [FILTER_DATA], defaultPath: dirOf($('ds-csv').value) || undefined });
  if (!picked.supported) {
    setStatus('系统文件对话框不可用：请在 设置 → 高级 填写 CSV 路径', 'wait');
    return;
  }
  if (!picked.path) return;
  $('ds-csv').value = picked.path;
  syncDataFilePill();
  setStatus(`已选择 CSV：${baseNameOf(picked.path)}`, 'ok');
  if ($('ds-watch').checked) startWatch();
}
const pickCsvBtn = $('btn-pick-csv');
if (pickCsvBtn) pickCsvBtn.addEventListener('click', onPickCsv);
$('ds-csv').addEventListener('change', syncDataFilePill);

// ---- U1：外壳 → 文档动作（最近文档打开 / 另存为） ----
window.addEventListener('hb:open-path', (e) => { openDocAt(e.detail?.path); });
window.addEventListener('hb:save-as', () => { onSaveAs(); });

// ---- U2：新增按钮 / 控件绑定（功能区 + 迷你工具栏 + 标题栏撤销重做） ----
function bindClick(id, fn) { const el = $(id); if (el) el.addEventListener('click', fn); }
bindClick('btn-undo', onUndo);
bindClick('btn-redo', onRedo);
bindClick('btn-copy', copySelected);
bindClick('btn-cut', cutSelected);
bindClick('btn-paste', pasteBlocks);
bindClick('btn-duplicate', duplicateSelected);
bindClick('btn-bold', toggleBold);
bindClick('btn-align-left', () => setTextAlign('left'));
bindClick('btn-align-center', () => setTextAlign('center'));
bindClick('btn-align-right', () => setTextAlign('right'));
const styleSel = $('text-style');
if (styleSel) styleSel.addEventListener('change', () => setTextStyle(styleSel.value));
const colorSel = $('text-color');
if (colorSel) colorSel.addEventListener('change', () => setTextColor(colorSel.value));

const ARRANGE_BIND = {
  'btn-arr-left': () => alignSelected('left'),
  'btn-arr-hcenter': () => alignSelected('hcenter'),
  'btn-arr-right': () => alignSelected('right'),
  'btn-arr-top': () => alignSelected('top'),
  'btn-arr-vcenter': () => alignSelected('vcenter'),
  'btn-arr-bottom': () => alignSelected('bottom'),
  'btn-dist-h': () => distributeSelected('h'),
  'btn-dist-v': () => distributeSelected('v'),
  'btn-same-w': () => equalizeSelected('w'),
  'btn-same-h': () => equalizeSelected('h'),
  'btn-z-front': () => reorderZ('front'),
  'btn-z-back': () => reorderZ('back'),
  'btn-z-raise': () => reorderZ('raise'),
  'btn-z-lower': () => reorderZ('lower'),
  'btn-lock': toggleLockSelected,
};
for (const [id, fn] of Object.entries(ARRANGE_BIND)) bindClick(id, fn);

// W1：版式下拉 / 母版视图
const layoutSelectEl = $('layout-select');
if (layoutSelectEl) layoutSelectEl.addEventListener('change', () => changeLayout(layoutSelectEl.value));
bindClick('btn-master-view', enterMasterView);
bindClick('btn-master-close', exitMasterView);
const masterPhSelectEl = $('master-ph-select');
if (masterPhSelectEl) masterPhSelectEl.addEventListener('change', () => selectMasterPh(masterPhSelectEl.value));
for (const id of ['master-ph-x', 'master-ph-y', 'master-ph-w', 'master-ph-h', 'master-ph-style']) {
  const el = $(id);
  if (el) el.addEventListener('change', updateMasterPh);
}

// 迷你工具栏：W3 行内格式（编辑态作用于选区，非编辑态进入编辑后作用于全文）
function inlineFormat(mark, clear = false) {
  if (!editor.isEditing() && !editor.editSelected()) { setStatus('请先选中文本块', 'muted'); return false; }
  const ok = editor.applyInlineMark(mark, clear);
  updateMiniToolbar();
  return ok;
}
const miniBarEl = $('mini-toolbar');
if (miniBarEl) miniBarEl.addEventListener('mousedown', (e) => {
  // 不让按钮抢焦点，否则 contenteditable 先失焦提交、选区丢失
  if (e.target.closest('button')) e.preventDefault();
});
bindClick('mini-bold', () => inlineFormat({ b: true }));
bindClick('mini-italic', () => inlineFormat({ i: true }));
bindClick('mini-underline', () => inlineFormat({ u: true }));
bindClick('mini-strike', () => inlineFormat({ strike: true }));
bindClick('mini-clear', () => inlineFormat(null, true));
const miniSize = $('mini-size');
if (miniSize) miniSize.addEventListener('change', () => {
  const pt = Number(miniSize.value);
  if (miniSize.value && Number.isFinite(pt)) inlineFormat({ size: Math.round(pt * 2) });
  else inlineFormat(null, true);
});
bindClick('mini-align-left', () => setTextAlign('left'));
bindClick('mini-align-center', () => setTextAlign('center'));
bindClick('mini-align-right', () => setTextAlign('right'));
bindClick('mini-copy', copySelected);
bindClick('mini-delete', () => editor.deleteSelected());
const miniStyle = $('mini-style');
if (miniStyle) miniStyle.addEventListener('change', () => setTextStyle(miniStyle.value));
const miniColor = $('mini-color');
if (miniColor) miniColor.addEventListener('change', () => {
  if (editor.isEditing() && miniColor.value) inlineFormat({ color: miniColor.value });
  else setTextColor(miniColor.value);
});

// ---- U3：多文档标签 / 属性窗格 / 数据工作台 / 表格块绑定 ----
const docTabsBox = $('doc-tabs');
if (docTabsBox) {
  docTabsBox.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-tab-close]');
    if (closeBtn) { e.stopPropagation(); closeTab(closeBtn.dataset.tabClose); return; }
    const tabEl = e.target.closest('.doc-tab');
    if (tabEl?.dataset.tabId) activateTab(tabEl.dataset.tabId);
  });
  docTabsBox.addEventListener('dblclick', (e) => {
    const tabEl = e.target.closest('.doc-tab');
    if (tabEl && !e.target.closest('[data-tab-close]')) startRenameTab(tabEl);
  });
}
bindClick('btn-new-tab', onNew);

// 属性：位置 / 锁定
for (const id of ['prop-x', 'prop-y', 'prop-w', 'prop-h']) {
  const el = $(id);
  if (el) el.addEventListener('change', onPropRectChange);
}
const propLockEl = $('prop-lock');
if (propLockEl) propLockEl.addEventListener('change', onPropLockChange);
const propUnitEl = $('prop-unit');
if (propUnitEl) propUnitEl.addEventListener('change', renderBlockOptions);
for (const [id, key] of [['prop-rotate', 'rotate'], ['prop-opacity', 'opacity'], ['prop-shadow', 'shadow'],
  ['prop-flip-h', 'flip_h'], ['prop-flip-v', 'flip_v']]) {
  const el = $(id);
  if (!el) continue;
  el.addEventListener('change', () => {
    const v = el.type === 'checkbox' ? el.checked : el.value;
    mutateSelectedBlock('调整几何', (b) => {
      if (v === '' || v === false || v === 0 && key === 'rotate') delete b[key];
      else b[key] = key === 'rotate' || key === 'opacity' ? Number(v) : v;
    });
  });
}
for (const [id, key] of [['opt-shape-kind', 'shape'], ['opt-shape-fill', 'fill'], ['opt-shape-stroke', 'stroke'], ['opt-shape-text', 'text']]) {
  const el = $(id);
  if (!el) continue;
  el.addEventListener('change', () => {
    mutateSelectedBlock('修改形状', (b) => {
      b.content = b.content || {};
      if (key === 'stroke') b.content.stroke = el.value ? { ...(b.content.stroke || {}), color: el.value } : {};
      else if (key === 'text') b.content.text = el.value;
      else b.content[key] = el.value;
    });
  });
}
bindClick('opt-image-crop', () => { const id = editor.getSelectedId(); if (id) toggleCrop(id); });
for (const k of ['l', 't', 'r', 'b']) {
  const el = $(`crop-${k}`);
  if (!el) continue;
  el.addEventListener('change', () => {
    const id = editor.getSelectedId();
    const s = canvas.currentSlide();
    const b = id && s ? s.blocks.find((x) => x.id === id) : null;
    if (!b) return;
    mutateSelectedBlock('调整裁剪', (blk) => {
      blk.content = blk.content || {};
      blk.content.crop = { ...(blk.content.crop || {}), [k]: Math.min(0.45, Math.max(0, Number(el.value) || 0)) };
    });
  });
}

// 属性：多选排列
bindClick('opt-arr-left', () => alignSelected('left'));
bindClick('opt-arr-hcenter', () => alignSelected('hcenter'));
bindClick('opt-arr-right', () => alignSelected('right'));
bindClick('opt-arr-top', () => alignSelected('top'));
bindClick('opt-arr-vcenter', () => alignSelected('vcenter'));
bindClick('opt-arr-bottom', () => alignSelected('bottom'));
bindClick('opt-dist-h', () => distributeSelected('h'));
bindClick('opt-dist-v', () => distributeSelected('v'));
bindClick('opt-same-w', () => equalizeSelected('w'));
bindClick('opt-same-h', () => equalizeSelected('h'));

// 属性：文本
const optTextStyle = $('opt-text-style');
if (optTextStyle) optTextStyle.addEventListener('change', () => setTextStyle(optTextStyle.value));
const optTextColor = $('opt-text-color');
if (optTextColor) optTextColor.addEventListener('change', () => setTextColor(optTextColor.value));
bindClick('opt-text-bold', toggleBold);
bindClick('opt-align-left', () => setTextAlign('left'));
bindClick('opt-align-center', () => setTextAlign('center'));
bindClick('opt-align-right', () => setTextAlign('right'));

// 属性：图片
bindClick('opt-image-replace', () => { if (currentDoc) $('file-image').click(); });
const optImageAlt = $('opt-image-alt');
if (optImageAlt) optImageAlt.addEventListener('change', () => {
  const alt = optImageAlt.value.trim();
  mutateSelectedBlock('修改替代文字', (b) => { b.content = b.content || {}; b.content.alt = alt; });
});

// 属性：图表
for (const id of ['opt-chart-source', 'opt-chart-type', 'opt-chart-label', 'opt-chart-value', 'opt-chart-value2', 'opt-chart-title', 'opt-chart-legend', 'opt-chart-labels', 'opt-chart-grid', 'opt-chart-ref', 'opt-chart-axis-x', 'opt-chart-axis-y']) {
  const el = $(id);
  if (el) el.addEventListener('change', onChartOptionChange);
}
bindClick('opt-chart-refresh', async () => {
  const b = findBlockById(currentDoc, editor.getSelectedId());
  if (b?.type === 'chart') await refreshChartBlock(b);
});
bindClick('opt-chart-script-open', () => {
  const b = findBlockById(currentDoc, editor.getSelectedId());
  const name = b?.binding?.script || scripts.getSelectedScript();
  if (name && currentDoc?.extras?.[name] !== undefined) {
    window.__shell?.setPane?.('script');
    scripts.openScript(name, { expand: true });
  } else {
    window.__shell?.setPane?.('script');
    setStatus('该图表未绑定脚本：先在脚本窗格插入模板并选择计算脚本', 'muted');
  }
});

// 属性：表格
const optTableProducer = $('opt-table-producer');
if (optTableProducer) optTableProducer.addEventListener('change', onTableProducerChange);
const optTableSource = $('opt-table-source');
if (optTableSource) optTableSource.addEventListener('change', onTableSourceChange);
const optTableScript = $('opt-table-script');
if (optTableScript) optTableScript.addEventListener('change', onTableScriptChange);
const optTableCols = $('opt-table-cols');
if (optTableCols) optTableCols.addEventListener('change', onTableColsChange);
const optTableSortCol = $('opt-table-sort-col');
if (optTableSortCol) optTableSortCol.addEventListener('change', onTableSortChange);
const optTableSortOrder = $('opt-table-sort-order');
if (optTableSortOrder) optTableSortOrder.addEventListener('change', onTableSortChange);
const optTableMaxRows = $('opt-table-maxrows');
if (optTableMaxRows) optTableMaxRows.addEventListener('change', onTableMaxRowsChange);
const optTableHeader = $('opt-table-header');
if (optTableHeader) optTableHeader.addEventListener('change', onTableFlagChange);
const optTableZebra = $('opt-table-zebra');
if (optTableZebra) optTableZebra.addEventListener('change', onTableFlagChange);
const optTableDensity = $('opt-table-density');
if (optTableDensity) optTableDensity.addEventListener('change', onTableDensityChange);
const optTableTitle = $('opt-table-title');
if (optTableTitle) optTableTitle.addEventListener('change', onTableTitleChange);
bindClick('opt-table-refresh', async () => {
  const b = findBlockById(currentDoc, editor.getSelectedId());
  if (b?.type === 'table') await refreshTableBlock(b);
});
// V5 W5：表格编辑（静态表 / 内嵌数据表）
bindClick('opt-table-add-row', () => { const id = editor.getSelectedId(); if (id) tableAddRow(id); });
bindClick('opt-table-del-row', () => { const id = editor.getSelectedId(); if (id) tableRemoveRow(id); });
bindClick('opt-table-add-col', () => { const id = editor.getSelectedId(); if (id) tableAddColumn(id); });
bindClick('opt-table-del-col', () => { const id = editor.getSelectedId(); if (id) tableRemoveColumn(id); });
const optTableReadonly = $('opt-table-readonly');
if (optTableReadonly) optTableReadonly.addEventListener('change', () => {
  const id = editor.getSelectedId();
  if (id) tableSetReadonly(id, optTableReadonly.checked);
});
canvas.slide.addEventListener('focusout', (e) => {
  const td = e.target?.closest?.('td[contenteditable="true"]');
  if (!td) return;
  const wrap = td.closest('[data-block-id]');
  const bid = wrap?.dataset.blockId;
  const ri = Number(td.dataset.rowIndex);
  const col = td.dataset.col;
  if (!bid || !Number.isFinite(ri) || !col) return;
  const s = canvas.currentSlide();
  const b = s?.blocks.find((x) => x.id === bid);
  const m = tableEditModel(b);
  const cur = m?.rows?.[ri]?.[col];
  const next = td.textContent ?? '';
  if (String(cur ?? '') === next) return;
  tableSetCell(bid, ri, col, next);
});
canvas.slide.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const td = e.target?.closest?.('td[contenteditable="true"]');
  if (!td) return;
  e.preventDefault();
  td.blur();
});
bindClick('opt-table-edit-script', () => {
  const b = findBlockById(currentDoc, editor.getSelectedId());
  const name = b?.binding?.script || $('opt-table-script')?.value || '';
  if (name && currentDoc?.extras?.[name] !== undefined) {
    window.__shell?.setPane?.('script');
    scripts.openScript(name, { expand: true });
  } else {
    setStatus('该表格未绑定脚本：先把计算方式切到「脚本计算」', 'muted');
  }
});

// 插入表格 / 添加数据源
bindClick('btn-add-table', () => addTableBlock('builtin'));
bindClick('btn-add-table-script', () => addTableBlock('script'));
bindClick('btn-add-table-script-ribbon', () => addTableBlock('script'));
bindClick('btn-add-table-from-data', () => addTableBlock('builtin'));
bindClick('btn-add-source', openSourceDialog);
bindClick('btn-add-source-ribbon', openSourceDialog);
bindClick('btn-add-inline-source', () => { addInlineSource(); });
bindClick('btn-browse-view', () => openBrowseView());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && browseEl && !browseEl.hidden) { e.preventDefault(); e.stopPropagation(); closeBrowseView(); }
}, true);
if (docTabsBox) {
  docTabsBox.addEventListener('dblclick', (e) => {
    if (e.target.closest('.doc-tab')) openInNewWindow();
  });
}

// 数据工作台源卡片操作
const sourceListBox = $('source-list');
if (sourceListBox) {
  sourceListBox.addEventListener('click', async (e) => {
    const card = e.target.closest('[data-source-id]');
    if (!card) return;
    const id = card.dataset.sourceId;
    const actEl = e.target.closest('[data-src-action]');
    const action = actEl ? actEl.dataset.srcAction : 'select';
    if (action === 'select' || action === 'preview') { selectSource(id); return; }
    if (action === 'refresh') { selectSource(id); await refreshSource(id); return; }
    if (action === 'relocate') { selectSource(id); await relocateSource(id); return; }
    if (action === 'snapshot') { selectSource(id); snapshotSource(id); return; }
    if (action === 'watch') { selectSource(id); toggleSourceWatch(id); return; }
  });
}

// 添加数据源向导
bindClick('btn-src-pick', wizardPick);
bindClick('btn-src-preview', wizardPreview);
bindClick('btn-src-confirm', wizardConfirm);
bindClick('btn-src-cancel', closeSourceDialog);
bindClick('btn-source-close', closeSourceDialog);
const srcEncoding = $('src-encoding');
if (srcEncoding) srcEncoding.addEventListener('change', () => {
  if (srcWizard.path) { srcWizard.preview = null; $('btn-src-confirm').disabled = true; $('src-preview-status').textContent = '编码已改，请重新「解析预览」'; $('src-preview-status').className = 'muted'; }
});

// 标注模板下拉
const anTemplateSel = $('an-template');
if (anTemplateSel) anTemplateSel.addEventListener('change', applyRuleTemplate);

// ---- 键盘：U2 撤销/重做、剪贴板、多选、微调、编辑态保护 ----
document.addEventListener('keydown', (e) => {
  if (presenter.isOpen()) return;
  if (e.isComposing || e.keyCode === 229) return; // IME 组合态不触发全局快捷键
  const ctrl = e.ctrlKey || e.metaKey;
  const k = (e.key || '').toLowerCase();
  if (e.key === 'F5') {
    e.preventDefault();
    if (currentDoc && !presenter.isOpen()) presenter.open({ fromStart: !e.shiftKey, speaker: e.altKey });
    return;
  }
  if (ctrl && !e.altKey && k === 'o') { e.preventDefault(); onOpen(); return; }
  if (ctrl && !e.altKey && k === 'n') { e.preventDefault(); onNew(); return; }
  if (e.key === 'Escape' && ctxMenu && !ctxMenu.hidden) { closeContextMenu(); e.preventDefault(); e.stopPropagation(); return; }
  if (!currentDoc) return;
  const ae = document.activeElement;
  const aeTag = ae?.tagName || '';
  const editing = ae?.isContentEditable || /INPUT|TEXTAREA/.test(aeTag);
  if (editing) return; // 输入框/脚本编辑器/就地文本编辑交给原生行为
  // 焦点在按钮/下拉时仍放行 Ctrl 组合键（Ctrl+Z 等），其余按键交给控件自身
  const controlFocused = /SELECT|BUTTON/.test(aeTag);

  if (ctrl && !e.altKey && k === 'z') { e.preventDefault(); if (e.shiftKey) onRedo(); else onUndo(); return; }
  if (ctrl && !e.altKey && k === 'y') { e.preventDefault(); onRedo(); return; }
  if (ctrl && !e.altKey && k === 's') { e.preventDefault(); if (e.shiftKey) onSaveAs(); else onSave(); return; }
  if (ctrl && !e.altKey && k === 'm') { e.preventDefault(); addSlide(); return; }
  if (ctrl && e.altKey && k === 'r') { e.preventDefault(); onRefreshData(); return; }
  if (ctrl && !e.altKey && k === 'a') { e.preventDefault(); editor.selectAll(); return; }
  if (ctrl && !e.altKey && k === 'c') { if (editor.hasSelection()) { e.preventDefault(); copySelected(); } return; }
  if (ctrl && !e.altKey && k === 'x') { if (editor.hasSelection()) { e.preventDefault(); cutSelected(); } return; }
  // 剪贴板含图片时放行给 paste 事件（图片粘贴），否则维持块粘贴
  const clipItems = (e.clipboardData && e.clipboardData.items) ? Array.from(e.clipboardData.items) : [];
  const hasImage = clipItems.some((it) => it && it.type && it.type.indexOf('image/') === 0);
  if (ctrl && !e.altKey && k === 'v') {
    if (hasImage) return; // 交给 paste 事件处理图片块
    e.preventDefault(); pasteBlocks(); return;
  }
  if (ctrl && !e.altKey && k === 'd') { if (editor.hasSelection()) { e.preventDefault(); duplicateSelected(); } return; }
  if (ctrl && !e.altKey && k === 'g') { e.preventDefault(); if (e.shiftKey) ungroupSelected(); else groupSelected(); return; }
  if (ctrl && !e.altKey && k === 'b') { if (selectedTextBlocks().length) { e.preventDefault(); toggleBold(); } return; }
  if (ctrl && !e.altKey && k === 'i') { e.preventDefault(); inlineFormat({ i: true }); return; }
  if (ctrl && !e.altKey && k === 'u') { e.preventDefault(); inlineFormat({ u: true }); return; }
  if (ctrl && !e.altKey && !e.shiftKey && k === 'p') { e.preventDefault(); onExportPdf(); return; }
  if (ctrl && !e.altKey && e.key === '0') { e.preventDefault(); canvas.resetZoom(); return; }
  if (ctrl && !e.altKey && (e.key === '=' || e.key === '+')) { e.preventDefault(); canvas.zoomBy(1.15); return; }
  if (ctrl && !e.altKey && (e.key === '-' || e.key === '_')) { e.preventDefault(); canvas.zoomBy(1 / 1.15); return; }
  if (ctrl && e.shiftKey && !e.altKey && (e.key === ']' || e.key === '}')) { e.preventDefault(); reorderZ('front'); return; }
  if (ctrl && e.shiftKey && !e.altKey && (e.key === '[' || e.key === '{')) { e.preventDefault(); reorderZ('back'); return; }
  if (ctrl && e.shiftKey && !e.altKey && k === 'e') { e.preventDefault(); exportCenter.open(); return; }

  if (controlFocused) return;
  // 页面重排：Alt+↑ / Alt+↓ 移动当前页
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    const cur = canvas.getPageIndex();
    reorderSlide(cur, cur + (e.key === 'ArrowUp' ? -1 : 1));
    return;
  }
  if (e.key === 'PageUp') { e.preventDefault(); canvas.prev(); return; }
  if (e.key === 'PageDown') { e.preventDefault(); canvas.next(); return; }

  if (e.key === 'Escape') {
    if (masterView) { e.preventDefault(); exitMasterView(); return; }
    if (cropModeId) { e.preventDefault(); toggleCrop(cropModeId); return; }
    if (groupEditId) { e.preventDefault(); exitGroup(); return; }
    if (editor.isEditing()) return; // 编辑态由编辑器处理
    if (editor.hasSelection()) { e.preventDefault(); editor.clearSelection(); return; }
    return;
  }
  if (e.key === 'Tab') {
    e.preventDefault();
    cycleSelection(e.shiftKey ? -1 : 1);
    return;
  }
  if (e.key === 'F2' || (e.key === 'Enter' && editor.hasSelection())) {
    if (editor.hasSelection()) { e.preventDefault(); editor.editSelected(); }
    return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (editor.hasSelection()) { e.preventDefault(); editor.deleteSelected(); }
    return;
  }
  // 方向键：有选中 → 微调（Shift 10px）；无选中 → 左右翻页
  if (e.key.startsWith('Arrow')) {
    if (editor.hasSelection()) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      nudgeSelection(dx, dy);
    } else if (e.key === 'ArrowLeft') canvas.prev();
    else if (e.key === 'ArrowRight') canvas.next();
  }
});

// ================= U4：模板中心 / 文档主题 / 空页占位 / 首次引导 =================
function renderTemplateCards() {
  const root = $('template-cards');
  if (!root) return;
  root.innerHTML = TEMPLATES.map((t) => {
    const max = Math.max(...t.bars, 1);
    const primary = themeById(t.theme).palette.primary;
    const bars = t.bars.length
      ? `<div class="tc-bars">${t.bars.map((v) => `<i style="height:${Math.max(8, Math.round(v / max * 100))}%;background:${primary}"></i>`).join('')}</div>`
      : '<div class="tc-bars"></div>';
    const preview = `<div class="tc-preview"><div class="tc-title-line" style="background:${primary}"></div>${bars}</div>`;
    if (t.id === 'blank') {
      return `<button class="template-card" data-template="blank" title="新建空白 16:9 文档">${preview}<span class="tc-name">空白 16:9</span><span class="tc-desc">从空白开始</span></button>`;
    }
    return `<button class="template-card" data-template="${t.id}" title="从「${esc(t.name)}」模板新建">${preview}<span class="tc-name">${esc(t.name)}</span><span class="tc-desc">${t.pages} 页 · ${esc(t.desc)}</span></button>`;
  }).join('') + `<button class="template-card" data-template="a4" title="新建空白 A4 纵向文档">
    <div class="tc-preview"><div class="tc-title-line" style="background:#9AA4B2"></div></div>
    <span class="tc-name">空白 A4</span><span class="tc-desc">纵向打印</span></button>`;
}

function renderThemeCards() {
  const root = $('theme-cards');
  if (!root) return;
  const cur = currentDoc ? resolveTheme(currentDoc).id : 'paper-ink';
  root.innerHTML = THEMES.map((t) => `<button class="theme-card${t.id === cur ? ' active' : ''}" data-theme="${t.id}" title="${esc(t.desc)}">
    <span class="theme-swatch" style="background:${t.palette.primary}"></span>${esc(t.name)}</button>`).join('');
}

function backgroundValueOf(doc) {
  const c = doc?.layout?.canvas || {};
  if (c.backgroundSpec) {
    const match = BACKGROUND_PRESETS.find((p) => {
      if (p.type !== c.backgroundSpec.type) return false;
      if (p.type === 'solid') return p.color === c.backgroundSpec.color;
      if (p.type === 'gradient') return JSON.stringify(p.stops) === JSON.stringify(c.backgroundSpec.stops) && Number(p.angle) === Number(c.backgroundSpec.angle);
      if (p.type === 'texture') return p.pattern === c.backgroundSpec.pattern;
      return false;
    });
    if (match) return match.id;
    if (c.backgroundSpec.type === 'image') return '__image__';
    return '';
  }
  if (c.background) {
    const m = BACKGROUND_PRESETS.find((p) => p.type === 'solid' && p.color === c.background);
    return m ? m.id : '';
  }
  return '';
}

function syncDocThemePanel() {
  renderThemeCards();
  const t = currentDoc ? resolveTheme(currentDoc) : null;
  const bg = $('doc-bg-select');
  if (bg) {
    if (bg.options.length !== BACKGROUND_PRESETS.length + 2) {
      bg.innerHTML = `<option value="">主题默认</option>${BACKGROUND_PRESETS.map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join('')}<option value="__image__" hidden>自定义图片</option>`;
    }
    const val = backgroundValueOf(currentDoc);
    bg.value = Array.from(bg.options).some((o) => o.value === val) ? val : '';
  }
  const setColor = (id, v) => { const el = $(id); if (el && /^#[0-9a-fA-F]{6}$/.test(String(v || ''))) el.value = String(v); };
  if (t) {
    setColor('theme-color-primary', t.palette.primary);
    setColor('theme-color-text', t.palette.text);
    setColor('theme-color-muted', t.palette.muted);
    setColor('theme-color-rule', t.palette.rule);
    const f = t.fonts || { title: t.title_font, body: t.body_font };
    const zh = (v) => (v && typeof v === 'object' ? v.zh : v) === 'serif' ? 'serif' : 'sans';
    const en = (v) => (v && typeof v === 'object' ? v.en : v) === 'serif' ? 'serif' : 'sans';
    const setSel = (id, v) => { const el = $(id); if (el) el.value = v; };
    setSel('theme-font-title-zh', zh(f.title));
    setSel('theme-font-title-en', en(f.title));
    setSel('theme-font-body-zh', zh(f.body));
    setSel('theme-font-body-en', en(f.body));
  }
  const grid = $('chk-doc-grid');
  if (grid) grid.checked = t ? t.show_grid : false;
  const vgrid = $('chk-view-grid');
  if (vgrid) vgrid.checked = grid ? grid.checked : false;
}

function setTheme(id) {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
  withHistory('切换文档主题', () => {
    const p = setDocTheme(currentDoc, id);
    applyDocTheme(currentDoc);
    syncDocThemePanel();
    renderSlides();
    setDirty(true);
    setStatus(`已应用主题：${p.name}（未保存）`, 'ok');
  });
}

function setThemePaletteField(kind, color) {
  if (!currentDoc) return;
  withHistory('调整主题配色', () => {
    setThemePalette(currentDoc, { [kind]: color });
    applyDocTheme(currentDoc);
    syncDocThemePanel();
    renderSlides();
    setDirty(true);
  });
}

function setThemeFontField() {
  if (!currentDoc) return;
  const v = (id) => $(id)?.value === 'serif' ? 'serif' : 'sans';
  withHistory('调整主题字体', () => {
    setThemeFonts(currentDoc, {
      title: { zh: v('theme-font-title-zh'), en: v('theme-font-title-en') },
      body: { zh: v('theme-font-body-zh'), en: v('theme-font-body-en') },
    });
    applyDocTheme(currentDoc);
    syncDocThemePanel();
    renderSlides();
    setDirty(true);
  });
}

function resetThemeDefaults() {
  if (!currentDoc) return;
  withHistory('恢复主题默认', () => {
    resetDocTheme(currentDoc);
    applyDocTheme(currentDoc);
    syncDocThemePanel();
    renderSlides();
    setDirty(true);
    setStatus('已恢复当前主题默认（未保存）', 'ok');
  });
}

function setBackground(value) {
  if (!currentDoc) return;
  withHistory('设置画布背景', () => {
    if (!value) setDocBackground(currentDoc, '');
    else if (value.startsWith('#')) setDocBackground(currentDoc, value);
    else {
      const p = BACKGROUND_PRESETS.find((x) => x.id === value);
      if (p) {
        const { id: _id, label: _label, ...spec } = p;
        setDocBackground(currentDoc, spec);
      }
    }
    applyDocTheme(currentDoc);
    syncDocThemePanel();
    setDirty(true);
  });
}

function applyBackgroundImage() {
  if (!currentDoc) return;
  const src = ($('doc-bg-image-url')?.value || '').trim();
  if (!src) { setStatus('请输入背景图片 URL', 'fail'); return; }
  withHistory('设置图片背景', () => {
    setDocBackground(currentDoc, { type: 'image', src, color: '#FFFFFF' });
    applyDocTheme(currentDoc);
    syncDocThemePanel();
    setDirty(true);
    setStatus('已设置图片背景（未保存）', 'ok');
  });
}

// ---- V5 W4：样式库 / 格式刷 / 隐藏块 / 参考线 ----
function renderStyleLibrary() {
  const sel = $('style-lib');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = `<optgroup label="文本样式">${STYLE_PRESETS.filter((p) => p.cat === 'text').map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</optgroup>
    <optgroup label="形状样式">${STYLE_PRESETS.filter((p) => p.cat === 'shape').map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</optgroup>`;
  if (prev && presetById(prev)) sel.value = prev;
}

function applyStyleFromLibrary() {
  if (!currentDoc) return false;
  const id = $('style-lib')?.value;
  const blocks = selectedBlocksList();
  if (!id || !blocks.length) { setStatus('请先选中块并选择样式', 'muted'); return false; }
  let hit = 0;
  withHistory('应用样式', () => {
    for (const b of blocks) if (applyPresetToBlock(b, id)) hit++;
    canvas.render();
    setDirty(true);
  });
  if (hit) setStatus(`已应用样式到 ${hit} 个块（未保存）`, 'ok');
  else setStatus('当前选中块类型不适用该样式', 'fail');
  return hit > 0;
}

function setStyleAsDefault() {
  if (!currentDoc) return false;
  const id = $('style-lib')?.value;
  const p = presetById(id);
  if (!p) return false;
  withHistory('设为默认样式', () => {
    setDefaultStyle(currentDoc, id);
    setDirty(true);
  });
  setStatus(`已设为新增${p.cat === 'shape' ? '形状' : '文本'}块的默认样式`, 'ok');
  return true;
}

function copyFormat() {
  const blocks = selectedBlocksList();
  if (blocks.length !== 1) { setStatus('请先选中一个块复制格式', 'muted'); return false; }
  formatClip = snapshotStyle(blocks[0]);
  setStatus(`已复制${blocks[0].type}块格式（Ctrl+Shift+V 应用）`, 'ok');
  return true;
}

function pasteFormat() {
  const blocks = selectedBlocksList();
  if (!formatClip || !blocks.length) { setStatus('请先复制格式并选中目标块', 'muted'); return false; }
  let hit = 0;
  withHistory('粘贴格式', () => {
    for (const b of blocks) if (applyStyleSnapshot(b, formatClip)) hit++;
    canvas.render();
    setDirty(true);
  });
  setStatus(hit ? `已应用格式到 ${hit} 个块（未保存）` : '目标块类型与已复制格式不一致', hit ? 'ok' : 'fail');
  return hit > 0;
}

function hideSelectedBlocks() {
  const blocks = selectedBlocksList();
  if (!blocks.length) { setStatus('请先选中要隐藏的块', 'muted'); return false; }
  withHistory('隐藏所选块', () => {
    for (const b of blocks) b.hidden = true;
    editor.clearSelection?.();
    canvas.render();
    setDirty(true);
  });
  setStatus(`已隐藏 ${blocks.length} 个块（不渲染/不导出，可在视图→显示全部恢复）`, 'ok');
  return true;
}

function showAllBlocks() {
  if (!currentDoc) return false;
  const s = canvas.currentSlide();
  if (!s) return false;
  let n = 0;
  withHistory('显示全部隐藏块', () => {
    for (const b of s.blocks || []) {
      if (b.hidden === true) { delete b.hidden; n++; }
    }
    canvas.render();
    setDirty(true);
  });
  setStatus(n ? `已恢复 ${n} 个隐藏块` : '当前页没有隐藏块', 'muted');
  return n > 0;
}

function addGuideAtCenter(axis) {
  if (!currentDoc) return false;
  guides?.add(axis, 0.5);
  return true;
}

function clearGuides() {
  if (!currentDoc) return false;
  const arr = currentDoc.layout?.guides;
  if (!Array.isArray(arr) || !arr.length) { setStatus('当前文档没有参考线', 'muted'); return false; }
  withHistory('清空参考线', () => {
    currentDoc.layout.guides = [];
    guides?.render();
    canvas.render();
    setDirty(true);
  });
  return true;
}

function setGrid(show) {
  if (!currentDoc) return;
  const on = !!show;
  withHistory('切换画布网格', () => {
    if (!currentDoc.layout) currentDoc.layout = {};
    if (!currentDoc.layout.canvas) currentDoc.layout.canvas = {};
    currentDoc.layout.canvas.show_grid = on;
    applyDocTheme(currentDoc);
    setDirty(true);
  });
  const g = $('chk-doc-grid'); if (g) g.checked = on;
  const v = $('chk-view-grid'); if (v) v.checked = on;
  setStatus(on ? '已显示网格（仅编辑态，不导出）' : '已隐藏网格', 'muted');
}

function renderEmptyPlaceholder() {
  if (!canvas.slide) return;
  canvas.slide.querySelector('.hb-empty-page')?.remove();
  const s = canvas.currentSlide();
  if (!currentDoc || !s || (s.blocks && s.blocks.length)) return;
  const el = document.createElement('div');
  el.className = 'hb-empty-page';
  el.innerHTML = `<h3>这一页还是空的</h3><p>选择一个起点，或按下方按钮插入</p>
    <div class="ep-btns"><button data-ep="title-body">标题与正文</button><button data-ep="text">文本</button><button data-ep="image">图片</button><button data-ep="chart">数据图表</button></div>
    <div class="ep-hint">也可以从左侧切页，或在右侧数据窗格刷新</div>`;
  canvas.slide.appendChild(el);
}

const ONBOARD_STEPS = [
  '① 左侧切换页面，拖动缩略图可重排顺序',
  '② 拖动块改位置，双击文本块就地改字',
  '③ 右侧「数据」窗格刷新或替换 CSV 数据',
];
let onboardStep = 0;
function showOnboard(step = 0) {
  const box = $('onboard');
  if (!box) return;
  onboardStep = Math.max(0, Math.min(ONBOARD_STEPS.length - 1, step));
  $('ob-step').textContent = ONBOARD_STEPS[onboardStep];
  $('ob-next').textContent = onboardStep === ONBOARD_STEPS.length - 1 ? '完成' : '下一步';
  box.hidden = false;
}
function closeOnboard() {
  const box = $('onboard');
  if (box) box.hidden = true;
  patchState({ onboardDone: true });
}
function nextOnboard() {
  if (onboardStep >= ONBOARD_STEPS.length - 1) closeOnboard();
  else showOnboard(onboardStep + 1);
}

function openTemplate(id) {
  if (id === 'blank') { onNew(); return; }
  const doc = instantiateTemplate(id);
  if (!doc) { setStatus(`未知模板：${id}`, 'fail'); return; }
  const tpl = templateById(id);
  createTabForDoc(doc, '', '模板');
  setStatus(`已从「${tpl?.name || id}」模板新建 · 首次保存可另存为 .hb`, 'ok');
}

if ($('template-cards')) {
  $('template-cards').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-template]');
    if (!btn || btn.disabled) return;
    if (btn.dataset.template === 'a4') {
      createTabForDoc(makeBlankDocument('未命名', 'print-a4'), '', '');
      setStatus('已新建 A4 纵向文档（未保存）', 'ok');
      return;
    }
    openTemplate(btn.dataset.template);
  });
}
if ($('theme-cards')) {
  $('theme-cards').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme]');
    if (btn) setTheme(btn.dataset.theme);
  });
}
$('doc-bg-select')?.addEventListener('change', (e) => setBackground(e.target.value));
$('chk-doc-grid')?.addEventListener('change', (e) => setGrid(e.target.checked));
$('btn-theme-reset')?.addEventListener('click', resetThemeDefaults);
for (const [id, field] of [['theme-color-primary', 'primary'], ['theme-color-text', 'text'], ['theme-color-muted', 'muted'], ['theme-color-rule', 'rule']]) {
  $(id)?.addEventListener('change', (e) => setThemePaletteField(field, e.target.value));
}
for (const id of ['theme-font-title-zh', 'theme-font-title-en', 'theme-font-body-zh', 'theme-font-body-en']) {
  $(id)?.addEventListener('change', setThemeFontField);
}
$('btn-doc-bg-image')?.addEventListener('click', applyBackgroundImage);
$('btn-style-apply')?.addEventListener('click', applyStyleFromLibrary);
$('btn-style-default')?.addEventListener('click', setStyleAsDefault);
$('btn-format-copy')?.addEventListener('click', copyFormat);
$('btn-format-paste')?.addEventListener('click', pasteFormat);
$('btn-hide-block')?.addEventListener('click', hideSelectedBlocks);
$('btn-show-all')?.addEventListener('click', showAllBlocks);
$('btn-guide-v')?.addEventListener('click', () => { if (addGuideAtCenter('v')) setStatus('已添加垂直参考线（未保存）', 'ok'); });
$('btn-guide-h')?.addEventListener('click', () => { if (addGuideAtCenter('h')) setStatus('已添加水平参考线（未保存）', 'ok'); });
$('btn-guides-clear')?.addEventListener('click', clearGuides);
$('ruler-unit')?.addEventListener('change', (e) => {
  rulers?.setUnit?.(e.target.value);
  patchState({ rulerUnit: e.target.value });
});
$('btn-replay-onboard')?.addEventListener('click', () => showOnboard(0));
$('ob-skip')?.addEventListener('click', closeOnboard);
$('ob-next')?.addEventListener('click', nextOnboard);
canvas.slide.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-ep]');
  if (!btn) return;
  const kind = btn.dataset.ep;
  if (kind === 'text') { addBlock('text'); return; }
  if (kind === 'image') { addBlock('image'); return; }
  withHistory(kind === 'chart' ? '插入数据图表' : '插入标题与正文', () => {
    const s = canvas.currentSlide();
    if (!s) return;
    if (kind === 'title-body') {
      s.blocks.push({ id: newId('t'), type: 'text', layer: 'layout', rect: { x: 0.06, y: 0.08, w: 0.88, h: 0.11 }, content: { text: '页面标题', style: 'h1' } });
      s.blocks.push({ id: newId('t'), type: 'text', layer: 'layout', rect: { x: 0.06, y: 0.24, w: 0.88, h: 0.32 }, content: { text: '双击编辑正文内容', style: 'body' } });
    } else if (kind === 'chart') {
      s.blocks.push({ id: newId('ch'), type: 'chart', layer: 'data', rect: { x: 0.08, y: 0.2, w: 0.84, h: 0.55 }, binding: { source: 'src1', refresh: 'watch' }, content: { asset: '', chart_type: 'bar', label_column: '', value_column: '' } });
      window.__shell?.setPane?.('data');
    }
    canvas.render();
    setDirty(true);
    renderTree(); renderOutline(); renderSlides();
  });
});

// ================= U6：命令面板 / 标尺与网格 / 草稿恢复 =================
const palette = initCommandPalette({
  getDoc: () => currentDoc,
  getSlideIndex: () => (currentDoc ? canvas.getPageIndex() : 0),
  gotoSlide: (i) => { if (currentDoc) canvas.goto(i); },
  selectBlock: (id) => { if (currentDoc) editor.selectBlock(id); },
  setPane: (name) => window.__shell?.setPane?.(name),
  getScripts: () => Object.keys(currentDoc?.extras || {}).filter((n) => n.startsWith('scripts/') && n.endsWith('.py')).sort(),
  openScript: (name) => scripts.openScript(name, { expand: true }),
  getTemplates: () => TEMPLATES,
  openTemplate: (id) => openTemplate(id),
});
window.__hbPalette = palette;
try { window.__shell?.attachPalette?.(palette); } catch (_) { /* 外壳尚未就绪 */ }

// V5 W4：查找替换（Ctrl+F / Ctrl+H）
findReplace = initFindReplace({
  getDoc: () => currentDoc,
  getCurrentIndex: () => canvas.getPageIndex(),
  gotoSlide: (i) => { if (currentDoc) canvas.goto(i); },
  selectBlock: (id) => { if (currentDoc) editor.selectBlock(id); },
  commit: (label, fn) => {
    if (!currentDoc) return;
    withHistory(label, () => {
      fn();
      canvas.render();
      renderSlides();
      renderOutline();
      renderTree();
      setDirty(true);
    });
  },
});
window.__hbFindReplace = findReplace;

// 标尺开关（显隐落 app_state.json；仅编辑态可见，不导出）
const chkRulers = $('chk-rulers');
if (chkRulers) {
  chkRulers.addEventListener('change', () => {
    const on = chkRulers.checked;
    rulers.setVisible(on);
    patchState({ showRulers: on });
    setStatus(on ? '已显示标尺（仅编辑态，不导出）' : '已隐藏标尺', 'muted');
  });
}
$('chk-view-grid')?.addEventListener('change', (e) => setGrid(e.target.checked));

// 草稿恢复：每 60 秒对未保存标签写 recover/<doc_id>.hb；正常保存 / 关闭时清除
const RECOVER_INTERVAL_MS = 60000;
let recoverBusy = false;
const recoverHandled = new Set();

function cloneDocForRecover(doc) {
  if (!doc) return null;
  try { return JSON.parse(JSON.stringify(doc)); } catch (_) { return null; }
}

async function recoverTick() {
  if (recoverBusy) return 0;
  const st = getState() || {};
  if (st.autoRecover === false) return 0;
  const targets = [];
  for (const tab of docTabs) {
    const active = tab.id === activeTabId;
    const isDirty = active ? dirty : !!tab.dirty;
    const doc = active ? currentDoc : tab.doc;
    if (!isDirty || !doc?.manifest?.doc_id) continue;
    const copy = cloneDocForRecover(doc);
    if (copy) targets.push({ docId: doc.manifest.doc_id, doc: copy, path: tab.path || '' });
  }
  if (!targets.length) return 0;
  recoverBusy = true;
  let saved = 0;
  try {
    for (const t of targets) {
      try {
        const r = await invoke('recover_save', { docId: t.docId, document: t.doc, path: t.path });
        if (r?.ok !== false) saved++;
      } catch (_) { /* 单份草稿失败不影响其他标签 */ }
    }
  } finally { recoverBusy = false; }
  return saved;
}

function fmtRecoverTime(iso) {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function checkRecoverDrafts() {
  let list = [];
  try { list = await invoke('recover_list'); } catch (_) { list = []; }
  if (!Array.isArray(list)) return 0;
  const pending = list.filter((x) => x && x.doc_id && !recoverHandled.has(x.doc_id));
  if (!pending.length) { removeBanner('recover-draft'); return 0; }
  const first = pending[0];
  const more = pending.length > 1 ? `等 ${pending.length} 份` : '';
  showBanner({
    id: 'recover-draft', type: 'wait',
    text: `检测到未保存的恢复草稿：${first.title || first.doc_id}${more}${first.updated_at ? `（${fmtRecoverTime(first.updated_at)}）` : ''}`,
    actions: [
      { label: '恢复', primary: true, onClick: () => recoverDraft(first) },
      { label: '丢弃', onClick: () => discardDraft(first) },
    ],
  });
  return pending.length;
}

async function recoverDraft(entry) {
  if (!entry?.doc_id) return false;
  removeBanner('recover-draft');
  recoverHandled.add(entry.doc_id);
  try {
    const r = await invoke('recover_load', { docId: entry.doc_id });
    if (!r?.ok || !r.document) {
      setStatus(`恢复失败：${r?.error || '未知'}`, 'fail');
      toast('恢复草稿失败', { type: 'fail' });
      return false;
    }
    createTabForDoc(r.document, entry.path || '', '恢复');
    setDirty(true);
    renderDocTabs();
    setStatus('已从恢复草稿载入（未保存）', 'ok');
    toast('已恢复草稿', { type: 'ok' });
    checkRecoverDrafts();
    return true;
  } catch (e) {
    setStatus(`恢复异常：${e}`, 'fail');
    return false;
  }
}

async function discardDraft(entry) {
  if (!entry?.doc_id) return false;
  removeBanner('recover-draft');
  recoverHandled.add(entry.doc_id);
  try { await invoke('recover_discard', { docId: entry.doc_id }); } catch (_) {}
  setStatus('已丢弃恢复草稿', 'muted');
  checkRecoverDrafts();
  return true;
}

window.setInterval(() => { recoverTick(); }, RECOVER_INTERVAL_MS);

// ---- 调试 / 无头断言入口 ----
window.__hb = {
  getDoc: () => currentDoc,
  getDataView: () => currentDataView,
  renderHistory,
  placeImageAsset,
  buildPptxModel: (opts) => buildPptxModel(currentDoc, currentDataView, opts),
  get history() { return history; },
  editor,
  canvas,
  undo: onUndo,
  redo: onRedo,
  reorderSlide,
  alignSelected,
  distributeSelected,
  equalizeSelected,
  reorderZ,
  toggleLockSelected,
  copySelected,
  cutSelected,
  pasteBlocks,
  duplicateSelected,
  setTextStyle,
  setTextAlign,
  setTextColor,
  toggleBold,
  nudgeSelection,
  openContextMenu,
  closeContextMenu,
  runCtxAction,
  selectAll: () => editor.selectAll(),
  // U3：多文档标签 / 数据工作台 / 表格块
  docTabs,
  getActiveTabId: () => activeTabId,
  activateTab,
  closeTab,
  renderDocTabs,
  openDocAt,
  saveDocTo,
  onSave,
  onNew,
  makeBlankDocument,
  renderBlockOptions,
  renderSourceWorkbench,
  addTableBlock,
  refreshTableBlock,
  refreshSource,
  importSource,
  currentSourceId,
  selectSource,
  openSourceDialog,
  closeSourceDialog,
  applyRuleTemplate,
  applyAnnotations,
  onRefreshData,
  // U4：模板中心 / 文档主题 / 引导
  TEMPLATES,
  openTemplate,
  setTheme,
  setBackground,
  setGrid,
  renderTemplateCards,
  renderThemeCards,
  showOnboard,
  closeOnboard,
  // U6：命令面板 / 标尺 / 草稿恢复 / 反馈
  palette,
  rulers,
  recoverTick,
  checkRecoverDrafts,
  recoverDraft,
  discardDraft,
  showSaveErrorBanner,
  updateSrStatus,
  setStatus,
  // U7a：文献窗格 / 引用
  refsPane,
  insertCitation: insertCitationIntoText,
  lastTextBlock,
  // V5 W1：母版/版式/占位符
  layouts: {
    model: () => modelOf(currentDoc),
    effectiveBlock: (b) => (currentDoc && canvas.currentSlide() ? effectiveBlock(b, currentDoc, canvas.currentSlide()) : b),
    changeLayout,
    enterMasterView,
    exitMasterView,
    selectMasterPh,
    updateMasterPh,
    isMasterView: () => masterView,
    emptyPlaceholders: () => (currentDoc && canvas.currentSlide() ? emptyPlaceholders(currentDoc, canvas.currentSlide()) : []),
  },
  // V5 W2：形状/组合/变换/裁剪
  groupSelected,
  ungroupSelected,
  enterGroup,
  exitGroup,
  toggleCrop,
  isGroupEditing: () => groupEditId,
  isCropping: () => cropModeId,
  // V5 W4：主题扩展 / 样式库 / 格式刷 / 查找替换 / 参考线 / 隐藏块
  theme: {
    resolve: () => (currentDoc ? resolveTheme(currentDoc) : null),
    palette: (patch) => { if (currentDoc) { withHistory('调整主题配色', () => { setThemePalette(currentDoc, patch); applyDocTheme(currentDoc); syncDocThemePanel(); renderSlides(); setDirty(true); }); } },
    fonts: (fonts) => { if (currentDoc) { withHistory('调整主题字体', () => { setThemeFonts(currentDoc, fonts); applyDocTheme(currentDoc); syncDocThemePanel(); renderSlides(); setDirty(true); }); } },
    background: (spec) => { if (currentDoc) { withHistory('设置画布背景', () => { setDocBackground(currentDoc, spec); applyDocTheme(currentDoc); syncDocThemePanel(); renderSlides(); setDirty(true); }); } },
    reset: resetThemeDefaults,
  },
  styleLibrary: {
    apply: applyStyleFromLibrary,
    setDefault: setStyleAsDefault,
    presets: () => STYLE_PRESETS.map((p) => ({ ...p })),
  },
  formatPainter: { copy: copyFormat, paste: pasteFormat, hasClip: () => Boolean(formatClip) },
  findReplace: () => findReplace,
  guides: {
    add: addGuideAtCenter,
    clear: clearGuides,
    list: () => (currentDoc?.layout?.guides || []).slice(),
    layer: () => guides?.layer || null,
  },
  hideSelectedBlocks,
  showAllBlocks,
  // V5 W6：文档形态与导航
  presenter,
  browse: { open: openBrowseView, close: closeBrowseView, render: renderBrowseView, el: () => browseEl },
  slideOps: {
    pageSize: () => pageSizeOf(currentDoc),
    isA4: () => isA4(currentDoc),
    visibleIndexes: () => visibleIndexes(currentDoc?.content?.slides || []),
    sections: () => sectionsOf(currentDoc?.content?.slides || []),
    nextVisible: (from, dir) => nextVisible(currentDoc?.content?.slides || [], from, dir, true),
    toggleHidden: (idx) => toggleSlideHidden(Number(idx)),
    setHidden: (idx, hidden) => { if (!currentDoc) return false; withHistory('切换隐藏页', () => { setSlideHidden(currentDoc, Number(idx), !!hidden); canvas.render(); renderSlides(); setDirty(true); }); return true; },
    setSection: (idx, name) => setSlideSectionName(Number(idx), name),
    setTransition: (idx, patch) => setSlideTransitionProps(Number(idx), patch || {}),
    cycleTransition: (idx) => cycleSlideTransition(Number(idx)),
    setBlockAnimations: (blockId, list) => {
      const s = canvas.currentSlide();
      const b = s?.blocks.find((x) => x.id === blockId);
      if (!b) return false;
      withHistory('设置块动画', () => { setBlockAnimations(b, list); setDirty(true); });
      return true;
    },
    openInNewWindow,
  },
  // V5 W5：图表选项 / 表格编辑 / 内嵌数据源
  refreshChartBlock,
  addInlineSource,
  tableEdit: {
    isEditable: isTableEditable,
    model: (id) => tableEditModel(findBlockById(currentDoc, id)),
    setCell: tableSetCell,
    addRow: tableAddRow,
    removeRow: tableRemoveRow,
    addColumn: tableAddColumn,
    removeColumn: tableRemoveColumn,
    setReadonly: tableSetReadonly,
  },
  // U7b/U7c：导入
  runImport,
  onImportKind,
  onWelcomeImport,
  closeImportReport,
  getLastImportReport: () => lastImportReport,
};

// ---- 初始化：先让首帧绘制，再后台跑探针（避免启动卡顿） ----
renderDocTabs();
renderTree();
updatePageChrome();
updateDataHealth();
syncDataFilePill();
renderBlockOptions();
renderSourceWorkbench();
scripts.init();
refsPane.init();
syncDrawerTop();
updateUndoButtons();
updateMiniToolbar();
updateTextControls();
renderTemplateCards();
renderThemeCards();
renderStyleLibrary();
loadState().then((st) => {
  if (st && st.notesCollapsed && !notesCollapsed) toggleNotesBar(false);
  if (!(st && st.onboardDone)) showOnboard(0);
  // U6：恢复标尺开关 + V5 W4 标尺单位 + 检查未保存的恢复草稿
  if (st && st.showRulers) {
    rulers?.setVisible?.(true);
    const cr = $('chk-rulers');
    if (cr) cr.checked = true;
  }
  if (st && st.rulerUnit === 'cm') {
    rulers?.setUnit?.('cm');
    const ru = $('ruler-unit');
    if (ru) ru.value = 'cm';
  }
  checkRecoverDrafts();
});
window.__hbReady = true; // 供无头诊断等待模块初始化完成
setTimeout(() => {
  probePing();
  probeSidecar();
  syncDrawerTop();
}, 400);
