// 文本块渲染：DOM 文本 + contenteditable 承载就地编辑。
// rect 归一化 → 画布百分比定位；样式由 content.style 映射到 CSS class。
// U2 文本格式（块级）：content.align（left/center/right）、content.bold、content.color（主题色名或 #RRGGBB）。
//   style 枚举：h1 标题 / h2 副标题 / body 正文 / note 说明（U2 新增 note）。

import { paintCites, buildCitationIndex } from '../../references.js';
import { renderRunsInto, serializeRunsFromDom, normalizeRuns, hasRuns, runsToContent, plainText } from '../../runs.js';
import { getSource, readScriptPayload, textFromPayload } from '../../content-source.js';
import { createFormulaEl, formulaToPlain } from '../../formula.js';

export const TEXT_COLORS = {
  primary: '#B4372A',
  info: '#2F5DA8',
  success: '#1E7B4D',
  warning: '#B7791F',
  danger: '#CF222E',
  purple: '#6B4C9A',
  gray: '#57606A',
};

export function resolveTextColor(name, doc = null) {
  const s = String(name || '').trim();
  if (!s) return '';
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  if (s === 'primary' && doc?.layout?.theme) {
    const raw = doc.layout.theme;
    const pal = typeof raw === 'object' && raw ? (raw.palette || {}) : {};
    if (pal.primary) return pal.primary;
  }
  return TEXT_COLORS[s] || '';
}

export function render(block, ctx) {
  const el = document.createElement('div');
  const c = block.content || {};
  el.className = `hb-block-text style-${c.style || 'body'}`;
  applyRect(el, block.rect);

  const inner = document.createElement('div');
  inner.className = 'hb-text-inner';
  inner.spellcheck = false;
  // #12：脚本来源的文本块读产物，手写来源读 content.text
  let effectiveText = c.text ?? '';
  const src = getSource(block);
  if (src.kind === 'script') {
    const payload = readScriptPayload(ctx?.doc, src.output);
    const t = textFromPayload(payload);
    if (t != null) effectiveText = t;
  }
  if (c.formula) {
    // 公式块只读：双击由 app.js 打开公式对话框重新编辑
    inner.dataset.raw = String(effectiveText || formulaToPlain(c.formula) || '');
    inner.appendChild(createFormulaEl(c.formula));
    inner.dataset.readonly = '1';
    el.classList.add('hb-formula-block');
  } else {
    const content = effectiveText !== (c.text ?? '') ? { ...c, text: String(effectiveText) } : c;
    inner.dataset.raw = String(content.text ?? '');
    renderTextInner(inner, content, ctx);
  }
  applyTextFormat(el, inner, c);
  // #12：脚本驱动的内容为只读，避免手改与脚本产物冲突
  if (src.kind === 'script') { inner.contentEditable = 'false'; el.classList.add('hb-script-driven'); }
  el.appendChild(inner);
  return el;
}

/** 把 runs 按 \n 切成多行（行内标记保留）。 */
function splitRunsByLines(runs) {
  const lines = [[]];
  for (const r of runs || []) {
    const text = String(r?.t ?? '');
    const parts = text.split('\n');
    const m = r?.m && Object.keys(r.m).length ? r.m : undefined;
    parts.forEach((part, idx) => {
      if (idx > 0) lines.push([]);
      if (part) lines[lines.length - 1].push(m ? { t: part, m: { ...m } } : { t: part });
    });
  }
  return lines;
}

/**
 * 文本内容渲染（块渲染与编辑态行内格式化共用）。
 * 列表模式：每个逻辑行渲染为 .hb-list-line（行首标记由 CSS counter 生成，每个文本块独立从 1 递增）。
 */
export function renderTextInner(inner, content, ctx = {}, opts = {}) {
  if (!inner) return;
  const c = content || {};
  const runs = normalizeRuns(c);
  const list = c.list === 'bullet' || c.list === 'number' ? c.list : '';
  if (!list) {
    if (opts.edit) renderRunsInto(inner, runs, ctx, { edit: true });
    else if (hasRuns(c)) renderRunsInto(inner, runs, ctx);
    else paintCites(inner, plainText(runs), ctx?.citeIndex || buildCitationIndex(ctx?.doc));
    return;
  }
  const citeIndex = ctx?.citeIndex || buildCitationIndex(ctx?.doc);
  const lines = splitRunsByLines(runs);
  const frag = document.createDocumentFragment();
  for (const lineRuns of lines) {
    const line = document.createElement('div');
    line.className = 'hb-list-line';
    const marker = document.createElement('span');
    marker.className = 'hb-list-marker';
    marker.dataset.hbMarker = '1';
    marker.setAttribute('aria-hidden', 'true');
    marker.contentEditable = 'false';
    const body = document.createElement('span');
    body.className = 'hb-list-content';
    const marked = lineRuns.some((r) => r.m && Object.keys(r.m).length);
    if (opts.edit) renderRunsInto(body, lineRuns, ctx, { edit: true });
    else if (marked) renderRunsInto(body, lineRuns, ctx);
    else paintCites(body, plainText(lineRuns), citeIndex);
    if (!body.textContent) body.appendChild(document.createElement('br'));
    line.appendChild(marker);
    line.appendChild(body);
    frag.appendChild(line);
  }
  inner.replaceChildren(frag);
}

/** 提交文本编辑：原始文本（含 [@key]）写回模型，并按当前文献库重绘编译结果（上标/缺失红）。 */
export function commitEdit(block, el, ctx = {}) {
  const inner = el.querySelector('.hb-text-inner');
  if (!inner) return;
  const c = block.content || {};
  const isList = c.list === 'bullet' || c.list === 'number';
  const rich = hasRuns(block.content) || Boolean(inner.querySelector('.hb-run[data-run-m]'));
  if (rich || isList || inner.querySelector('.hb-list-line')) {
    const runs = serializeRunsFromDom(inner);
    block.content = runsToContent(block.content, runs);
    inner.dataset.raw = block.content.text;
    renderTextInner(inner, block.content, ctx);
    return;
  }
  // 多行文本：保留 \n 换行（含 contenteditable 产生的 <br> / 块级行），无标记时仍只写 content.text
  const runs = serializeRunsFromDom(inner);
  block.content = runsToContent(block.content || {}, runs);
  inner.dataset.raw = block.content.text;
  paintCites(inner, block.content.text, ctx?.citeIndex || buildCitationIndex(ctx?.doc));
}

/** 应用块级文本格式（渲染与格式修改共用） */
export function applyTextFormat(el, inner, c = {}) {
  const align = c.align === 'center' || c.align === 'right' ? c.align : '';
  inner.style.textAlign = align;
  const lh = Number(c.lineHeight);
  inner.style.lineHeight = lh > 0 ? String(Math.max(0.5, Math.min(5, lh))) : '';
  inner.style.color = resolveTextColor(c.color);
  inner.style.fontStyle = c.italic === true ? 'italic' : '';
  const deco = [];
  if (c.underline === true) deco.push('underline');
  if (c.strike === true) deco.push('line-through');
  inner.style.textDecoration = deco.join(' ');
  if (c.bg) inner.style.backgroundColor = String(c.bg);
  else inner.style.backgroundColor = '';
  inner.style.verticalAlign = c.sup === true ? 'super' : (c.sub === true ? 'sub' : '');
  // R36：块级字体族 / 字号（缺省继承主题与样式）
  if (c.font) {
    const f = String(c.font).trim();
    inner.style.fontFamily = /^["']/.test(f) ? `${f}, var(--doc-body-font)` : `"${f.replace(/"/g, '\\"')}", var(--doc-body-font)`;
  } else {
    inner.style.fontFamily = '';
  }
  inner.style.fontSize = Number(c.size) > 0 ? `${Number(c.size)}px` : '';
  el.classList.toggle('tb-bold', c.bold === true);
  // 项目符号 / 数字编号 / 左右缩进 / 列表间距（块级段落属性）
  const list = c.list === 'bullet' || c.list === 'number' ? c.list : '';
  inner.dataset.list = list;
  if (list === 'number') inner.dataset.listNo = '1'; // 每块独立计数，首行为 1
  else delete inner.dataset.listNo;
  const gapRaw = c.listGap;
  const gap = gapRaw == null || gapRaw === '' ? 8 : Math.round(Number(gapRaw));
  inner.style.setProperty('--hb-list-gap', `${Math.max(0, Math.min(60, Number.isFinite(gap) ? gap : 8))}px`);
  const indent = Math.max(0, Math.min(6, Number(c.indent) || 0));
  inner.style.setProperty('--hb-indent-px', `${indent * 22}px`);
}

/** 由 editor 在文本写回后调用，同步 DOM 与模型（避免重渲染打断光标）。 */
export function syncText(el, text) {
  const inner = el.querySelector('.hb-text-inner');
  if (inner && inner.textContent !== text) inner.textContent = text;
}

export function applyRect(el, rect) {
  if (!rect) return;
  el.style.left = `${rect.x * 100}%`;
  el.style.top = `${rect.y * 100}%`;
  el.style.width = `${rect.w * 100}%`;
  el.style.height = `${rect.h * 100}%`;
}
