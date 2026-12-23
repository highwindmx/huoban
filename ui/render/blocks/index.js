// 块渲染器注册表：每类块一个渲染器，render(el, block, ctx) 往 slide 元素里挂 DOM。
// 新增块类型只需 register(type, renderer)，不改动画布主流程。
// 可选钩子 commitEdit(block, el, ctx)：就地编辑提交时由 editor 调用（模板编译 / 参考文献拆行）。

import * as text from './text.js';
import * as image from './image.js';
import * as chart from './chart.js';
import * as header from './header.js';
import * as footer from './footer.js';
import * as pagenum from './pagenum.js';
import * as caption from './caption.js';
import * as refs from './refs.js';
import * as table from './table.js';
import * as shape from './shape.js';
import * as group from './group.js';
import { effectiveBlock } from '../../layouts.js';

const registry = Object.create(null);

export function register(type, renderer) {
  registry[type] = renderer;
}

export function has(type) {
  return Boolean(registry[type]);
}

/** 创建块根元素（不挂 hb-block / 不进 slide），供组合子块复用同一渲染器。 */
export function createBlockElement(block, ctx, extra = {}) {
  const view = ctx?.doc && ctx?.slide ? effectiveBlock(block, ctx.doc, ctx.slide) : block;
  const renderer = registry[view.type];
  const el = renderer ? renderer.render(view, ctx) : renderFallback(view);
  el.dataset.blockId = block.id;
  el.dataset.blockType = block.type;
  for (const [k, v] of Object.entries(extra)) el.dataset[k] = v;
  if (block.locked === true) el.classList.add('locked');
  return el;
}

/** 渲染单块到 slideEl，返回块根元素（供 editor 绑定交互）；未知类型降级为占位。 */
export function renderBlock(slideEl, block, ctx) {
  const el = createBlockElement(block, ctx);
  el.classList.add('hb-block');
  slideEl.appendChild(el);
  return el;
}

/** 就地编辑提交：优先用块渲染器的 commitEdit，否则写回 content.text（text 块）。 */
export function commitEdit(block, el, ctx = {}) {
  const renderer = registry[block.type];
  if (renderer && typeof renderer.commitEdit === 'function') {
    renderer.commitEdit(block, el, ctx);
    return;
  }
  const inner = el.querySelector('.hb-text-inner');
  if (!inner) return;
  block.content = block.content || {};
  block.content.text = inner.textContent ?? '';
}

function renderFallback(block) {
  const el = document.createElement('div');
  el.className = 'hb-block-fallback';
  el.textContent = `[未支持的块类型: ${block.type}]`;
  return el;
}

register('text', text);
register('image', image);
register('chart', chart);
register('header', header);
register('footer', footer);
register('pagenum', pagenum);
register('caption', caption);
register('refs', refs);
register('table', table);
register('shape', shape);
register('group', group);
