// 文本块渲染：DOM 文本 + contenteditable 承载就地编辑。
// rect 归一化 → 画布百分比定位；样式由 content.style 映射到 CSS class。

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = `hb-block-text style-${block.content?.style || 'body'}`;
  applyRect(el, block.rect);

  const inner = document.createElement('div');
  inner.className = 'hb-text-inner';
  inner.textContent = block.content?.text ?? '';
  inner.spellcheck = false;
  el.appendChild(inner);
  return el;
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
