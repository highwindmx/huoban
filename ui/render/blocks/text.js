// 文本块渲染：DOM 文本 + contenteditable 承载就地编辑。
// rect 归一化 → 画布百分比定位；样式由 content.style 映射到 CSS class。
// U2 文本格式（块级）：content.align（left/center/right）、content.bold、content.color（主题色名或 #RRGGBB）。
//   style 枚举：h1 标题 / h2 副标题 / body 正文 / note 说明（U2 新增 note）。

import { paintCites, buildCitationIndex } from '../../references.js';
import { renderRunsInto, serializeRunsFromDom, normalizeRuns, hasRuns, runsToContent } from '../../runs.js';
import { getSource, readScriptPayload, textFromPayload } from '../../content-source.js';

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
  const raw = String(effectiveText ?? '');
  inner.dataset.raw = raw;
  if (hasRuns(c)) renderRunsInto(inner, normalizeRuns(c), ctx);
  else paintCites(inner, raw, ctx?.citeIndex || buildCitationIndex(ctx?.doc));
  applyTextFormat(el, inner, c);
  // #12：脚本驱动的内容为只读，避免手改与脚本产物冲突
  if (src.kind === 'script') { inner.contentEditable = 'false'; el.classList.add('hb-script-driven'); }
  el.appendChild(inner);
  return el;
}

/** 提交文本编辑：原始文本（含 [@key]）写回模型，并按当前文献库重绘编译结果（上标/缺失红）。 */
export function commitEdit(block, el, ctx = {}) {
  const inner = el.querySelector('.hb-text-inner');
  if (!inner) return;
  const rich = hasRuns(block.content) || Boolean(inner.querySelector('.hb-run[data-run-m]'));
  if (rich) {
    const runs = serializeRunsFromDom(inner);
    block.content = runsToContent(block.content, runs);
    inner.dataset.raw = block.content.text;
    renderRunsInto(inner, normalizeRuns(block.content), ctx);
    return;
  }
  const raw = inner.textContent ?? '';
  block.content = block.content || {};
  block.content.text = raw;
  inner.dataset.raw = raw;
  paintCites(inner, raw, ctx?.citeIndex || buildCitationIndex(ctx?.doc));
}

/** 应用块级文本格式（渲染与格式修改共用） */
export function applyTextFormat(el, inner, c = {}) {
  const align = c.align === 'center' || c.align === 'right' ? c.align : '';
  inner.style.textAlign = align;
  inner.style.color = resolveTextColor(c.color);
  inner.style.fontStyle = c.italic === true ? 'italic' : '';
  const deco = [];
  if (c.underline === true) deco.push('underline');
  if (c.strike === true) deco.push('line-through');
  inner.style.textDecoration = deco.join(' ');
  // R36：块级字体族 / 字号（缺省继承主题与样式）
  if (c.font) {
    const f = String(c.font).trim();
    inner.style.fontFamily = /^["']/.test(f) ? `${f}, var(--doc-body-font)` : `"${f.replace(/"/g, '\\"')}", var(--doc-body-font)`;
  } else {
    inner.style.fontFamily = '';
  }
  inner.style.fontSize = Number(c.size) > 0 ? `${Number(c.size)}px` : '';
  el.classList.toggle('tb-bold', c.bold === true);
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
