// 页脚块：居中文本（支持 {page}/{total}/{title} 占位符）。
// content: { text: string }

import { applyRect, makeInner, commitInner } from './layout-common.js';

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-footer';
  applyRect(el, block.rect);

  const inner = makeInner(block, ctx, '页脚文本（双击编辑）');
  inner.classList.add('hb-footer-text');
  el.appendChild(inner);
  return el;
}

export function commitEdit(block, el, ctx) {
  commitInner(block, el, ctx);
}
