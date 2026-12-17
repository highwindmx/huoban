// 页眉块：左侧文本（支持 {page}/{total}/{title} 占位符），右侧可选「第 N / M 页」。
// content: { text: string, show_page: boolean }

import { applyRect, makeInner, commitInner } from './layout-common.js';

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-header';
  applyRect(el, block.rect);
  const c = block.content || {};

  const inner = makeInner(block, ctx, '页眉文本（双击编辑）');
  inner.classList.add('hb-header-text');
  el.appendChild(inner);

  if (c.show_page === true) {
    const page = Number(ctx?.pageIndex ?? 0) + 1;
    const total = Number(ctx?.total ?? ctx?.doc?.content?.slides?.length ?? 1);
    const pg = document.createElement('div');
    pg.className = 'hb-header-page';
    pg.textContent = `第 ${page} / ${total} 页`;
    el.appendChild(pg);
  }
  return el;
}

export function commitEdit(block, el, ctx) {
  commitInner(block, el, ctx);
}
