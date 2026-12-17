// 参考文献块：标题 + 每行一条文献，编号 [1] [2] … 由 CSS counter 渲染（不入文本）。
// content: { title: string, items: string[] }

import { applyRect } from './layout-common.js';

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-refs';
  applyRect(el, block.rect);
  const c = block.content || {};

  const title = document.createElement('div');
  title.className = 'hb-refs-title';
  title.textContent = c.title || '参考文献';
  el.appendChild(title);

  const inner = document.createElement('div');
  inner.className = 'hb-text-inner hb-refs-inner';
  inner.dataset.ph = '参考文献条目，每行一条（双击编辑，Ctrl+Enter 或失焦保存）';
  inner.spellcheck = false;
  const items = Array.isArray(c.items) ? c.items : [];
  inner.replaceChildren(...items.map(makeLine));
  el.appendChild(inner);
  return el;
}

function makeLine(text) {
  const line = document.createElement('div');
  line.className = 'hb-ref-line';
  line.textContent = String(text ?? '');
  return line;
}

/** 编辑结束：从 contenteditable 里拆行回 items，并把 DOM 重建为标准行（避免浏览器生成的 div/br 混杂）。 */
export function commitEdit(block, el) {
  const inner = el.querySelector('.hb-refs-inner');
  if (!inner) return;
  // 浏览器编辑可能生成「每行一个 div」或「<br> 分隔」或纯文本换行，按实际结构取行
  const kids = Array.from(inner.children).filter((n) => n.tagName === 'DIV' || n.tagName === 'P');
  const hasBr = Boolean(inner.querySelector('br'));
  const raw = kids.length
    ? kids.map((k) => k.textContent ?? '').join('\n')
    : hasBr ? (inner.innerText ?? inner.textContent ?? '') : (inner.textContent ?? '');
  const items = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  block.content = block.content || {};
  block.content.items = items;
  inner.replaceChildren(...items.map(makeLine));
}
