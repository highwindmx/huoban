// 图题块：前缀（图/表）+ 页内自动编号 + 说明文字。编号按「同前缀、未关闭编号」的图题块顺序计算。
// content: { text: string, prefix: '图' | '表' | '', number: boolean }

import { applyRect, makeInner, commitInner } from './layout-common.js';

/** 返回该图题在本页的序号（1 起）；不编号（prefix 为空或 number===false）返回 0。 */
export function captionOrdinal(slide, block) {
  const c = block?.content || {};
  const prefix = c.prefix ?? '图';
  if (prefix === '' || c.number === false) return 0;
  let n = 0;
  for (const b of slide?.blocks || []) {
    if (b.type !== 'caption') continue;
    const p = b.content?.prefix ?? '图';
    if (p !== prefix || b.content?.number === false) continue;
    n++;
    if (b.id === block.id) return n;
  }
  return 0;
}

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-caption';
  applyRect(el, block.rect);
  const c = block.content || {};
  const prefix = c.prefix ?? '图';
  const n = captionOrdinal(ctx?.slide, block);
  if (prefix && n > 0) {
    const pre = document.createElement('span');
    pre.className = 'hb-caption-prefix';
    pre.textContent = `${prefix} ${n}`;
    el.appendChild(pre);
  }
  const inner = makeInner(block, ctx, '图题文字（双击编辑）');
  inner.classList.add('hb-caption-text');
  el.appendChild(inner);
  return el;
}

export function commitEdit(block, el, ctx) {
  commitInner(block, el, ctx);
}
