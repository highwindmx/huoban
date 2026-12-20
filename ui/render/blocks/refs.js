// 参考文献块：标题 + 每行一条文献，编号 [1] [2] … 由 CSS counter 渲染（不入文本）。
// content: { title: string, items: string[], mode?: 'auto'|'manual', all?: boolean }
// U7a：mode 缺省 auto 且文档带 references.json 时，条目由文献库自动生成（被引顺序 / all:true 全部），
//       只读不可编辑；manual 或旧文档（无 references）沿用 content.items 手动模式。

import { applyRect } from './layout-common.js';
import { resolveRefsItems, hasReferenceLibrary, buildCitationIndex } from '../../references.js';

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-refs';
  applyRect(el, block.rect);
  const c = block.content || {};
  const doc = ctx?.doc;
  const auto = c.mode !== 'manual' && hasReferenceLibrary(doc);

  const title = document.createElement('div');
  title.className = 'hb-refs-title';
  title.textContent = c.title || '参考文献';
  el.appendChild(title);

  const inner = document.createElement('div');
  inner.className = 'hb-text-inner hb-refs-inner';
  inner.spellcheck = false;
  const entries = resolveRefsItems(block, doc, ctx?.citeIndex || buildCitationIndex(doc));
  const lines = entries.map((x) => String(x?.text ?? ''));
  inner.dataset.ph = auto ? '自动生成：在正文写 [@key] 后在此列出' : '参考文献条目，每行一条（双击编辑，Ctrl+Enter 或失焦保存）';
  if (auto) {
    el.classList.add('hb-refs-auto');
    inner.dataset.readonly = '1';
    inner.title = '由文献库自动生成（不可直接编辑；切手动可在属性中改 mode）';
  }
  inner.replaceChildren(...lines.map(makeLine));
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
  if (!inner || inner.dataset.readonly === '1') return;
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
