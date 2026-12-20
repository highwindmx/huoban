// V5 W2：组合块。子块存页面归一化坐标，渲染时换算为组内相对百分比；
// 组编辑态（ctx.groupEditId）下子块挂 hb-block 以供编辑器直接选择/拖动。

import { createBlockElement } from './index.js';
import { applyBlockTransform } from './geometry.js';
import { applyRect } from './text.js';

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-group';
  applyRect(el, block.rect);
  const g = block.rect || { x: 0, y: 0, w: 1, h: 1 };
  const editing = ctx?.groupEditId === block.id;
  const children = block.content?.children || [];
  for (const child of children) {
    const childEl = createBlockElement(child, ctx, { childId: child.id });
    childEl.classList.add('hb-group-child');
    if (editing) {
      childEl.classList.add('hb-block');
      childEl.dataset.blockId = child.id;
    }
    const r = child.rect || {};
    childEl.style.left = `${((r.x ?? g.x) - g.x) / Math.max(1e-6, g.w) * 100}%`;
    childEl.style.top = `${((r.y ?? g.y) - g.y) / Math.max(1e-6, g.h) * 100}%`;
    childEl.style.width = `${(r.w ?? 0.1) / Math.max(1e-6, g.w) * 100}%`;
    childEl.style.height = `${(r.h ?? 0.1) / Math.max(1e-6, g.h) * 100}%`;
    el.appendChild(childEl);
  }
  applyBlockTransform(el, block);
  return el;
}
