// 块渲染器注册表：每类块一个渲染器，render(el, block, ctx) 往 slide 元素里挂 DOM。
// 新增块类型只需 register(type, renderer)，不改动画布主流程。
// 可选钩子 commitEdit(block, el, ctx)：就地编辑提交时由 editor 调用（模板编译 / 参考文献拆行）。

import * as text from './text.js';
import * as image from './image.js';
import * as chart from './chart.js';
import * as header from './header.js';
import * as footer from './footer.js';
import * as caption from './caption.js';
import * as refs from './refs.js';
import * as table from './table.js';

const registry = Object.create(null);

export function register(type, renderer) {
  registry[type] = renderer;
}

export function has(type) {
  return Boolean(registry[type]);
}

/** 渲染单块到 slideEl，返回块根元素（供 editor 绑定交互）；未知类型降级为占位。 */
export function renderBlock(slideEl, block, ctx) {
  const renderer = registry[block.type];
  const el = renderer ? renderer.render(block, ctx) : renderFallback(block);
  el.dataset.blockId = block.id;
  el.dataset.blockType = block.type;
  el.classList.add('hb-block');
  if (block.locked === true) el.classList.add('locked');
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
register('caption', caption);
register('refs', refs);
register('table', table);
