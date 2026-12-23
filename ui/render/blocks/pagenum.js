// 页码块：自动编译 {page}/{total} 占位符（也可含量 {title}）。
// content: { text: string, align?: 'left'|'center'|'right' }
// 位置由块矩形决定（右侧属性栏 X/Y/宽/高 调整），对齐方式随块内对齐显示。

import { applyRect, makeInner, commitInner } from './layout-common.js';

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-pagenum';
  applyRect(el, block.rect);
  const c = block.content || {};
  const align = ['left', 'center', 'right'].includes(c.align) ? c.align : 'right';
  el.style.justifyContent = align === 'left' ? 'flex-start' : align === 'center' ? 'center' : 'flex-end';
  const inner = makeInner(block, ctx, '页码（双击编辑）');
  inner.classList.add('hb-pagenum-text');
  el.appendChild(inner);
  return el;
}

export function commitEdit(block, el, ctx) {
  commitInner(block, el, ctx);
}
