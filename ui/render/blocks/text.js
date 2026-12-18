// 文本块渲染：DOM 文本 + contenteditable 承载就地编辑。
// rect 归一化 → 画布百分比定位；样式由 content.style 映射到 CSS class。
// U2 文本格式（块级）：content.align（left/center/right）、content.bold、content.color（主题色名或 #RRGGBB）。
//   style 枚举：h1 标题 / h2 副标题 / body 正文 / note 说明（U2 新增 note）。

export const TEXT_COLORS = {
  primary: '#B4372A',
  info: '#2F5DA8',
  success: '#1E7B4D',
  warning: '#B7791F',
  danger: '#CF222E',
  purple: '#6B4C9A',
  gray: '#57606A',
};

export function resolveTextColor(name, doc = null) {
  const s = String(name || '').trim();
  if (!s) return '';
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  if (s === 'primary' && doc?.layout?.theme) {
    const raw = doc.layout.theme;
    const pal = typeof raw === 'object' && raw ? (raw.palette || {}) : {};
    if (pal.primary) return pal.primary;
  }
  return TEXT_COLORS[s] || '';
}

export function render(block, ctx) {
  const el = document.createElement('div');
  const c = block.content || {};
  el.className = `hb-block-text style-${c.style || 'body'}`;
  applyRect(el, block.rect);

  const inner = document.createElement('div');
  inner.className = 'hb-text-inner';
  inner.textContent = c.text ?? '';
  inner.spellcheck = false;
  applyTextFormat(el, inner, c);
  el.appendChild(inner);
  return el;
}

/** 应用块级文本格式（渲染与格式修改共用） */
export function applyTextFormat(el, inner, c = {}) {
  const align = c.align === 'center' || c.align === 'right' ? c.align : '';
  inner.style.textAlign = align;
  inner.style.color = resolveTextColor(c.color);
  el.classList.toggle('tb-bold', c.bold === true);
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
