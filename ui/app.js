import { invoke, listen } from './ipc.js';
import { createCanvas } from './render/canvas.js';
import { renderBlock } from './render/blocks/index.js';
import { renderAnnotations } from './render/annotation.js';
import { createEditor } from './editor.js';
import { createPresenter } from './present.js';
import { createScriptPanel } from './script-editor.js';
import { exportPptx, exportPdf, defaultExportPath } from './export.js';

const $ = (id) => document.getElementById(id);

let currentDoc = null;
let currentDataView = null;  // 当前数据视图（来自 data_refresh 或包内 cache/*.json）
let dirty = false;
let noteTimer = null;
let refreshing = false;      // 数据管线进行中（防重入）
let watchPath = null;        // 当前监听中的 CSV 路径
let watchSpec = null;        // 当前监听的 (sourceId|path) 标识，用于判断是否需要重挂
let pendingAuto = false;     // 管线忙时又收到监听事件 → 完成后补一次
let editingRuleId = null;    // 标注规则表单当前编辑的规则 id
let lastAnErrors = [];       // 最近一次标注求值的规则异常

function setStatus(text, cls = 'muted') {
  const el = $('doc-status');
  el.className = cls;
  el.textContent = text;
}
function setDirty(v) {
  dirty = v;
  const el = $('dirty-state');
  el.className = v ? 'dirty' : 'clean';
  el.textContent = v ? '● 未保存' : '✓ 已保存';
}
function esc(s) {
  return String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}
function normPath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/\/\?\//, '').toLowerCase();
}

// ---- 画布 + 编辑器 ----
const canvas = createCanvas($('stage-wrap'), {
  renderBlock,
  onNavigate: () => {
    updatePageChrome();
    syncNotes();
    renderTree();
    renderOutline();
    renderSlides();
    applyAnnotations();
  },
  onZoom: (z) => {
    const el = $('zoom-label');
    if (el) el.textContent = `${Math.round(z * 100)}%`;
  },
});

const editor = createEditor(canvas, {
  onDirty: () => setDirty(true),
  onChange: (kind) => {
    renderTree();
    renderOutline();
    if (kind !== 'delete') renderSlides(); // 文本变化更新缩略图标题
    setStatus(`已修改：${kind}（未保存）`, 'wait');
  },
  onSelect: () => renderBlockOptions(),
});

// P7 演示模式：独立覆盖层渲染当前文档，不改编辑态；N 切换备注、Esc 退出
const presenter = createPresenter({
  getDoc: () => currentDoc,
  getDataView: () => currentDataView,
  getStartIndex: () => canvas.getPageIndex(),
  renderBlock,
  renderAnnotations,
});

// P7a 可折叠脚本编辑器 + 模板/脚本下拉（数据管线刷新时使用 scripts 下拉选中的脚本）
const scripts = createScriptPanel({
  getDoc: () => currentDoc,
  onMutated: () => { setDirty(true); renderTree(); },
  setStatus,
  onRun: async () => {
    const name = scripts.getEditingScript();
    if (name) $('ds-script').value = name;
    return onRefreshData();
  },
});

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

function adoptDocument(doc, action) {
  currentDoc = doc;
  currentDataView = deriveDataView(doc);
  editingRuleId = null;
  canvas.setDocument(doc);
  editor.setDocument(doc);
  setDirty(false);
  $('doc-title').value = doc.manifest.title || '';
  $('doc-canvas').value = doc.manifest.canvas || 'slide-16x9';
  $('export-path').value = defaultExportPath($('doc-path').value, 'pptx');
  // 从 sources 自动带入 CSV 路径（相对 .hb 目录解析），打开示例即可直接刷新
  const src = (doc.sources?.sources || [])[0];
  if (src?.path) $('ds-csv').value = resolveDocRelative($('doc-path').value, src.path);
  syncLayoutPanel();
  updatePageChrome();
  syncNotes();
  renderSlides();
  renderOutline();
  renderTree();
  renderRules();
  renderBlockOptions();
  scripts.syncDoc(currentChartScript());
  setStatus(`${action}成功`, 'ok');
  // 打开/新建后，如果勾选了监听且填了 CSV，自动挂上监听
  if ($('ds-watch').checked && $('ds-csv').value.trim()) startWatch();
}

// ---- 页导航 ----
function updatePageChrome() {
  const total = currentDoc ? currentDoc.content.slides.length : 0;
  const idx = canvas.getPageIndex();
  $('page-info').textContent = total ? `${idx + 1} / ${total}` : '— / —';
  $('btn-prev').disabled = total < 2;
  $('btn-next').disabled = total < 2;
}

// ---- 左侧幻灯片栏 ----
function renderSlides() {
  const root = $('slide-list');
  if (!currentDoc) { root.innerHTML = '<div class="hint">新建或打开文档后显示</div>'; return; }
  const slides = currentDoc.content.slides;
  const active = canvas.getPageIndex();
  root.innerHTML = slides.map((s, i) => {
    const title = s.blocks.find((b) => b.type === 'text')?.content?.text || s.name || `第 ${i + 1} 页`;
    return `<div class="slide-item ${i === active ? 'active' : ''}" data-idx="${i}">
      <span class="slide-no">${i + 1}</span>
      <span class="slide-meta"><span class="name">${esc(title)}</span><br /><span class="cnt">${s.blocks.length} 块</span></span>
      ${slides.length > 1 ? `<button class="slide-del" data-del="${i}" title="删除本页">×</button>` : ''}
    </div>`;
  }).join('');
}

$('slide-list').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    if (canvas.deleteSlide(Number(del.dataset.del))) {
      setDirty(true);
      setStatus('已删除本页（未保存）', 'wait');
      renderSlides(); updatePageChrome(); syncNotes(); renderTree(); renderOutline();
    }
    return;
  }
  const item = e.target.closest('.slide-item');
  if (item) canvas.goto(Number(item.dataset.idx));
});

function addSlide() {
  if (!currentDoc) { setStatus('请先新建或打开文档', 'fail'); return; }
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
  const el = canvas.slide.querySelector(`[data-block-id="${item.dataset.block}"]`);
  if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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
$('notes').addEventListener('input', () => {
  const s = canvas.currentSlide();
  if (!s) return;
  s.notes = $('notes').value;
  setDirty(true);
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => setStatus('备注已改（未保存）', 'wait'), 100);
});

// ---- 结构树 ----
function renderTree() {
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
      : b.type === 'refs' ? `参考文献 ${(b.content?.items || []).length} 条`
      : String(b.content?.text || '').slice(0, 12);
    lines.push(`<div class="item">${esc(b.id)} · ${esc(b.type)} · (${r.x.toFixed(2)},${r.y.toFixed(2)}) ${r.w.toFixed(2)}×${r.h.toFixed(2)} ${esc(tag)}</div>`);
  }
  root.innerHTML = lines.join('');
}

// ---- 数据视图（供标注求值） ----
function deriveDataView(doc) {
  if (!doc?.extras) return null;
  for (const [name, bytes] of Object.entries(doc.extras)) {
    if (!name.startsWith('cache/') || !name.endsWith('.json')) continue;
    try {
      const text = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
      const j = JSON.parse(text);
      if (j && Array.isArray(j.columns) && Array.isArray(j.rows)) return j;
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
  if (!currentDataView) {
    setAnStatus(lastAnErrors.length ? `规则异常 ${lastAnErrors.length} 条：${lastAnErrors[0].message}` : '等待数据视图（刷新数据后生效）',
      lastAnErrors.length ? 'fail' : 'muted');
  } else if (lastAnErrors.length) {
    setAnStatus(`已应用 ${res.applied} 处 · 规则异常 ${lastAnErrors.length} 条：${lastAnErrors[0].message}`, 'fail');
  } else {
    setAnStatus(`已应用 ${res.applied} 处标注`, 'ok');
  }
  renderRules();
}

function chartBlocksOfDoc() {
  const out = [];
  if (!currentDoc) return out;
  currentDoc.content.slides.forEach((s, si) => {
    for (const b of s.blocks || []) {
      if (b.type === 'chart') out.push({ id: b.id, slide: si + 1 });
    }
  });
  return out;
}

function renderRules() {
  const doc = currentDoc;
  const list = $('rule-list');
  const targetSel = $('an-target');
  if (!doc || !list || !targetSel) return;

  // 目标块下拉（文档内所有 chart 块；保留当前选择）
  const blocks = chartBlocksOfDoc();
  const prevTarget = targetSel.value;
  targetSel.innerHTML = blocks.length
    ? blocks.map((b) => `<option value="${esc(b.id)}">${esc(b.id)}（第 ${b.slide} 页）</option>`).join('')
    : '<option value="">（暂无图表块，先刷新数据）</option>';
  if (blocks.some((b) => b.id === prevTarget)) targetSel.value = prevTarget;

  const errById = new Map(lastAnErrors.map((e) => [e.ruleId, e.message]));
  const rules = doc.annotations?.rules || [];
  if (!rules.length) {
    list.innerHTML = '<div class="hint">暂无规则。例如 when 填 <code>y == max(y)</code>，do 选 marker，标签填「峰值」。</div>';
    return;
  }
  list.innerHTML = rules.map((r) => {
    const err = errById.get(r.id);
    const doTxt = `${r.do?.kind || 'marker'}${r.do?.label ? `「${r.do.label}」` : ''}`;
    return `<div class="rule-item ${editingRuleId === r.id ? 'active' : ''} ${err ? 'err' : ''}" data-rule="${esc(r.id)}">
      <button class="rule-del" data-del="${esc(r.id)}" title="删除规则">×</button>
      <div><b>${esc(r.id)}</b> · 目标 <code>${esc(r.target)}</code> · ${esc(r.scope)}</div>
      <div><code>${esc(r.when)}</code> → ${esc(doTxt)}</div>
      ${err ? `<div style="color:#CF222E">异常：${esc(err)}</div>` : ''}
    </div>`;
  }).join('');
}

function resetRuleForm() {
  editingRuleId = null;
  $('an-when').value = '';
  $('an-label').value = '';
  $('an-fill').value = '';
  $('btn-add-rule').textContent = '添加规则';
  $('btn-add-rule').classList.add('primary');
}

function loadRuleToForm(rule) {
  editingRuleId = rule.id;
  const blocks = chartBlocksOfDoc();
  if (blocks.some((b) => b.id === rule.target)) $('an-target').value = rule.target;
  $('an-scope').value = rule.scope || 'point';
  $('an-when').value = rule.when || '';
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
  const when = $('an-when').value.trim();
  if (!target) { setAnStatus('没有可标注的图表块：先刷新数据生成图表', 'fail'); return; }
  if (!when) { setAnStatus('when 表达式不能为空', 'fail'); return; }
  const dto = {
    kind: $('an-kind').value,
    label: $('an-label').value.trim() || undefined,
    fill: $('an-fill').value.trim() || undefined,
  };
  const rules = currentDoc.annotations.rules || (currentDoc.annotations.rules = []);
  if (editingRuleId) {
    const r = rules.find((x) => x.id === editingRuleId);
    if (r) {
      r.target = target;
      r.scope = $('an-scope').value;
      r.when = when;
      r.do = dto;
    }
  } else {
    rules.push({ id: nextRuleId(), target, scope: $('an-scope').value, when, do: dto, note: '' });
  }
  setDirty(true);
  setStatus(editingRuleId ? '规则已更新（未保存）' : '规则已添加（未保存）', 'wait');
  resetRuleForm();
  applyAnnotations();
}

function onDeleteRule(id) {
  if (!currentDoc) return;
  const rules = currentDoc.annotations.rules || [];
  const idx = rules.findIndex((r) => r.id === id);
  if (idx < 0) return;
  rules.splice(idx, 1);
  if (editingRuleId === id) resetRuleForm();
  setDirty(true);
  setStatus('规则已删除（未保存）', 'wait');
  applyAnnotations();
}

// ---- 文档命令 ----
async function onNew() {
  try {
    const path = $('doc-path').value.trim();
    const title = $('doc-title').value.trim() || '未命名';
    const canvasArg = $('doc-canvas').value === 'print-a4' ? 'print-a4' : 'slide-16x9';
    const r = await invoke('doc_new', { path, title, canvas: canvasArg });
    if (r?.ok) adoptDocument(r.document, '新建');
    else setStatus(`新建失败：${r?.error || '未知'}`, 'fail');
  } catch (e) { setStatus(`新建异常：${e}`, 'fail'); }
}
async function onOpen() {
  try {
    setStatus('正在打开…', 'wait');
    const path = $('doc-path').value.trim();
    const r = await invoke('doc_open', { path });
    if (r?.ok) adoptDocument(r.document, '打开');
    else setStatus(`打开失败：${r?.error || '未知'}`, 'fail');
  } catch (e) { setStatus(`打开异常：${e}`, 'fail'); }
}
async function onSave() {
  if (!currentDoc) { setStatus('没有可保存的文档', 'fail'); return; }
  try {
    setStatus('正在保存…', 'wait');
    const path = $('doc-path').value.trim();
    currentDoc.manifest.title = $('doc-title').value.trim() || currentDoc.manifest.title;
    const r = await invoke('doc_save', { path, document: currentDoc });
    if (r?.ok) { setDirty(false); setStatus('保存成功（原子写）', 'ok'); }
    else setStatus(`保存失败：${r?.error || '未知'}`, 'fail');
  } catch (e) { setStatus(`保存异常：${e}`, 'fail'); }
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
  let block;
  if (type === 'text') {
    block = {
      id: newId('t'), type: 'text', layer: 'layout',
      rect: { x: 0.1, y: 0.1 + 0.12 * (s.blocks.length % 6), w: 0.5, h: 0.1 },
      content: { text: '双击编辑文字', style: 'body' },
    };
    s.blocks.push(block);
    setStatus('已添加文本块（未保存）', 'wait');
  } else {
    block = {
      id: newId('img'), type: 'image', layer: 'layout',
      rect: { x: 0.5, y: 0.35, w: 0.35, h: 0.35 },
      content: { asset: '', alt: '待导入图片' },
    };
    s.blocks.push(block);
    setStatus('已添加图片块 · 点「导入图片」选本地文件', 'wait');
  }
  canvas.render();
  editor.selectBlock(block.id); // 新块自动选中，选中框与缩放手柄立即可见
  setDirty(true);
  renderTree(); renderOutline(); renderSlides();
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
  currentDoc.layout = currentDoc.layout || {};
  currentDoc.layout.header = currentDoc.layout.header || { text: '', show_page: false };
  currentDoc.layout.footer = currentDoc.layout.footer || { text: '' };
  currentDoc.layout.header.text = $('layout-header-text').value;
  currentDoc.layout.header.show_page = $('layout-header-page').checked;
  currentDoc.layout.footer.text = $('layout-footer-text').value;
  setDirty(true);
  setStatus('版式默认值已改（未保存）', 'wait');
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
}

/** 选中版式件时显示对应选项（图题前缀/编号、页眉页码开关、参考文献标题） */
function renderBlockOptions() {
  const hint = $('block-opt-hint');
  if (!hint) return;
  const optCap = $('opt-caption'), optHdr = $('opt-header'), optRefs = $('opt-refs');
  const id = editor.getSelectedId();
  const s = canvas.currentSlide();
  const b = id && s ? s.blocks.find((x) => x.id === id) : null;
  const isCap = b?.type === 'caption', isHdr = b?.type === 'header', isRefs = b?.type === 'refs';
  optCap.style.display = isCap ? '' : 'none';
  optHdr.style.display = isHdr ? '' : 'none';
  optRefs.style.display = isRefs ? '' : 'none';
  hint.style.display = (isCap || isHdr || isRefs) ? 'none' : '';
  if (isCap) {
    $('opt-cap-prefix').value = b.content?.prefix ?? '图';
    $('opt-cap-number').checked = b.content?.number !== false;
  }
  if (isHdr) $('opt-header-page').checked = b.content?.show_page === true;
  if (isRefs) $('opt-refs-title').value = b.content?.title ?? '参考文献';
}

function onBlockOptionChange() {
  const id = editor.getSelectedId();
  const s = canvas.currentSlide();
  const b = id && s ? s.blocks.find((x) => x.id === id) : null;
  if (!b) return;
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

$('file-image').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file || !currentDoc) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const safe = file.name.replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_') || 'image';
    const assetName = `assets/${safe}`;
    const mime = file.type || mimeOfName(safe);
    const s = canvas.currentSlide();
    if (!s) return;
    let block = s.blocks.find((b) => b.id === editor.getSelectedId() && b.type === 'image');
    if (!block) {
      // 未选中图片块时，复用当前页最后一个空占位图片块（避免残留「图片缺失」占位）
      for (let i = s.blocks.length - 1; i >= 0; i--) {
        const b = s.blocks[i];
        if (b.type === 'image' && !b.content?.asset && !b.content?.src) { block = b; break; }
      }
    }
    if (!block) {
      block = {
        id: newId('img'), type: 'image', layer: 'layout',
        rect: { x: 0.5, y: 0.35, w: 0.35, h: 0.35 },
        content: { asset: assetName, alt: file.name, mime },
      };
      s.blocks.push(block);
    } else {
      block.content.asset = assetName;
      block.content.alt = file.name;
      block.content.mime = mime;
    }
    currentDoc.extras[assetName] = Array.from(bytes); // serde Vec<u8> ↔ JS number[]
    canvas.render();
    editor.selectBlock(block.id); // 保持选中，便于继续拖动/缩放
    setDirty(true);
    setStatus(`已导入 ${file.name}（${bytes.length} 字节）→ ${assetName}（未保存）`, 'ok');
    renderTree(); renderSlides();
  } catch (err) {
    setStatus(`导入异常：${err}`, 'fail');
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
  setBusy($('btn-refresh-data'), true);
  setBusy($('btn-refresh-data-side'), true, '处理中…');
  setPipelineStatus(auto ? '检测到 CSV 变化，自动刷新中…' : '正在处理…', 'wait', true);
  try {
    const script = $('ds-script')?.value || '';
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
    const r = await invoke('data_refresh', args);
    if (!r?.ok) {
      setPipelineStatus(`失败：${r?.error || '未知'}`, 'fail');
      setStatus(`数据刷新失败：${r?.error || '未知'}`, 'fail');
      return { ok: false, error: r?.error || '未知' };
    }
    if (!r.changed) {
      setPipelineStatus('数据未变化，跳过刷新（sha256 一致）', 'muted');
      if (!auto) setStatus('数据未变化，未重新出图', 'muted');
      return { ok: true, changed: false };
    }
    currentDoc = r.document;
    currentDataView = r.data_view || deriveDataView(r.document);
    // 确保当前页有一个绑定该 asset 的 chart 块（本身是普通块，可拖动/缩放）
    const s = canvas.currentSlide();
    const chartMeta = {
      chart_type: args.chartType,
      label_column: args.labelColumn,
      value_column: args.valueColumn,
    };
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
    canvas.setDocument(currentDoc, true);
    editor.setDocument(currentDoc);
    renderBlockOptions();
    setDirty(true);
    const rows = r.data_view?.row_count ?? '?';
    setPipelineStatus(`✓ ${rows} 行 → ${args.assetName}${script ? `（脚本 ${script.split('/').pop()}）` : ''}`, 'ok');
    setStatus(`${auto ? '自动刷新' : '数据刷新'}成功：${rows} 行（未保存）`, 'ok');
    renderTree(); renderSlides(); renderOutline(); renderRules();
    if ($('ds-watch').checked) {
      const spec = `${normPath(args.sourcePath)}|${args.sourceId}`;
      if (watchSpec !== spec) startWatch();
    }
    return { ok: true, changed: true, rows: r.data_view?.row_count };
  } catch (e) {
    setPipelineStatus(`异常：${e}`, 'fail');
    setStatus(`数据刷新异常：${e}`, 'fail');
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
  const path = $('export-path').value.trim() || defaultExportPath($('doc-path').value, 'pptx');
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

// ---- P7 备注栏折叠 ----
let notesCollapsed = false;
function toggleNotesBar() {
  notesCollapsed = !notesCollapsed;
  const bar = document.querySelector('.notes-bar');
  if (bar) bar.classList.toggle('collapsed', notesCollapsed);
  $('btn-notes-toggle').textContent = notesCollapsed ? '展开' : '收起';
}

/** 脚本抽屉顶部跟随工具栏实际高度（工具栏在窄窗口换行时不遮住按钮） */
function syncDrawerTop() {
  const tb = document.querySelector('.toolbar');
  const drawer = $('script-drawer');
  if (tb && drawer) drawer.style.top = `${Math.round(tb.getBoundingClientRect().bottom)}px`;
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

// ---- 事件绑定 ----
$('btn-add-rule').addEventListener('click', onSaveRule);
$('rule-list').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (del) { e.stopPropagation(); onDeleteRule(del.dataset.del); return; }
  const item = e.target.closest('[data-rule]');
  if (!item || !currentDoc) return;
  const rule = (currentDoc.annotations.rules || []).find((r) => r.id === item.dataset.rule);
  if (rule) loadRuleToForm(rule);
});
/** P8：打开内置示例（打包后在 resources/examples/demo.hb，开发期在项目 examples/） */
async function onDemo() {
  try {
    setStatus('正在打开示例…', 'wait');
    const p = await invoke('demo_path');
    if (!p) { setStatus('打开示例失败：未找到内置示例文档', 'fail'); return; }
    $('doc-path').value = p;
    await onOpen();
  } catch (e) { setStatus(`打开示例异常：${e}`, 'fail'); }
}
$('btn-new').addEventListener('click', onNew);
$('btn-open').addEventListener('click', onOpen);
$('btn-demo').addEventListener('click', onDemo);
$('btn-save').addEventListener('click', onSave);
$('btn-add-slide').addEventListener('click', addSlide);
$('btn-add-text').addEventListener('click', () => addBlock('text'));
$('btn-add-image').addEventListener('click', () => addBlock('image'));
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

document.addEventListener('keydown', (e) => {
  if (presenter.isOpen()) return;
  if (!currentDoc) return;
  const editing = document.activeElement?.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
  if (editing) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && editor.getSelectedId()) {
    e.preventDefault(); editor.deleteSelected();
  }
  if (e.key === 'ArrowLeft') canvas.prev();
  if (e.key === 'ArrowRight') canvas.next();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); onSave(); }
});

// ---- 初始化：先让首帧绘制，再后台跑探针（避免启动卡顿） ----
renderTree();
updatePageChrome();
scripts.init();
syncDrawerTop();
window.__hbReady = true; // 供无头诊断等待模块初始化完成
setTimeout(() => {
  probePing();
  probeSidecar();
  syncDrawerTop();
}, 400);
