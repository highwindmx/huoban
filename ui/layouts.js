// V5 W1：母版 / 版式 / 占位符。layouts.json 为可选部件；旧包缺省内置单母版 + 5 套版式。
// 继承优先级：块显式样式 > 页内块覆盖（placeholder_rect_set） > 版式占位符 > 母版占位符 > 主题样式。
// 本模块只做纯函数与内置模板，不直接操作 DOM（DOM 提示由 canvas.js 调用）。

export const BUILTIN_LAYOUTS = {
  schema: 1,
  masters: [{
    id: 'master-default', name: '默认母版', background: '#FFFFFF',
    placeholders: [
      { id: 'ph-title', type: 'title', label: '标题', style: 'h1', rect: { x: 0.06, y: 0.07, w: 0.88, h: 0.16 } },
      { id: 'ph-subtitle', type: 'subtitle', label: '副标题', style: 'h2', rect: { x: 0.08, y: 0.26, w: 0.84, h: 0.12 } },
      { id: 'ph-body', type: 'body', label: '正文', style: 'body', rect: { x: 0.08, y: 0.24, w: 0.84, h: 0.62 } },
      { id: 'ph-left', type: 'body', label: '左栏', style: 'body', rect: { x: 0.05, y: 0.24, w: 0.43, h: 0.62 } },
      { id: 'ph-right', type: 'body', label: '右栏', style: 'body', rect: { x: 0.52, y: 0.24, w: 0.43, h: 0.62 } },
      { id: 'ph-image', type: 'picture', label: '图片', style: 'body', rect: { x: 0.46, y: 0.18, w: 0.48, h: 0.64 } },
    ],
  }],
  layouts: [
    { id: 'layout-title', name: '标题页', master_id: 'master-default', placeholders: ['ph-title', 'ph-subtitle'] },
    { id: 'layout-content', name: '标题和内容', master_id: 'master-default', placeholders: ['ph-title', 'ph-body'] },
    { id: 'layout-two-col', name: '两栏', master_id: 'master-default', placeholders: ['ph-title', 'ph-left', 'ph-right'] },
    { id: 'layout-image', name: '图文', master_id: 'master-default', placeholders: ['ph-title', 'ph-body', 'ph-image'] },
    { id: 'layout-blank', name: '空白', master_id: 'master-default', placeholders: [] },
  ],
};

const clone = (v) => JSON.parse(JSON.stringify(v));

export function modelOf(doc) {
  const m = doc?.layouts;
  if (!m || !Array.isArray(m.layouts) || !Array.isArray(m.masters)) return BUILTIN_LAYOUTS;
  return m;
}

export function ensureModel(doc) {
  if (!doc) return null;
  if (!doc.layouts || !Array.isArray(doc.layouts.layouts) || !Array.isArray(doc.layouts.masters)) {
    doc.layouts = clone(BUILTIN_LAYOUTS);
  }
  return doc.layouts;
}

export function masterOf(doc, layout = null) {
  const m = modelOf(doc);
  return m.masters.find((x) => x.id === (layout?.master_id || m.masters[0]?.id)) || m.masters[0] || null;
}

export function layoutOf(doc, slide) {
  const m = modelOf(doc);
  return m.layouts.find((x) => x.id === slide?.layout_id) || m.layouts.find((x) => x.id === 'layout-blank') || m.layouts[0] || null;
}

export function masterBackground(doc, slide = null) {
  return masterOf(doc, layoutOf(doc, slide))?.background || '';
}

/** 版式/母版两级占位符定义（版式只列出 id，本体存母版）。 */
export function placeholderDefs(doc, slide) {
  const layout = layoutOf(doc, slide);
  const master = masterOf(doc, layout);
  const ids = layout?.placeholders || [];
  return ids.map((id) => (master?.placeholders || []).find((p) => p.id === id)).filter(Boolean);
}

export function findDef(doc, slide, placeholderId) {
  if (!placeholderId) return null;
  const master = masterOf(doc, layoutOf(doc, slide));
  return (master?.placeholders || []).find((p) => p.id === placeholderId) || null;
}

/** 渲染用：把占位符的位置/默认样式并入块视图，不改模型。 */
export function effectiveBlock(block, doc, slide) {
  const def = findDef(doc, slide, block?.placeholder);
  if (!def) return block;
  const rect = block.placeholder_rect_set === true ? block.rect : (def.rect || block.rect);
  const content = { ...(def.style ? { style: def.style } : {}), ...(block.content || {}) };
  return { ...block, rect, content };
}

/** 切换版式：同名 placeholder 保留内容与显式覆盖标记；不再匹配的转为普通块。 */
export function applyLayoutToSlide(doc, slide, layoutId) {
  if (!doc || !slide) return false;
  const m = ensureModel(doc);
  const next = m.layouts.find((x) => x.id === layoutId);
  if (!next) return false;
  const defs = placeholderDefs(doc, { ...slide, layout_id: layoutId });
  const ids = new Set(defs.map((d) => d.id));
  for (const b of slide.blocks || []) {
    if (!b.placeholder) continue;
    if (ids.has(b.placeholder)) {
      b.placeholder_rect_set = false;
      delete b.placeholder_rect_set; // 继承新占位符位置（显式覆盖需在切换后重新设置）
    } else {
      // 不再匹配：保留原位与内容，转为普通块
      const def = findDef(doc, slide, b.placeholder);
      if (def && !b.placeholder_rect_set) b.rect = clone(def.rect);
      delete b.placeholder;
    }
  }
  slide.layout_id = layoutId;
  return true;
}

/** 占位符空提示：仅编辑态使用；返回该页仍需填充的占位符定义。 */
export function emptyPlaceholders(doc, slide) {
  const defs = placeholderDefs(doc, slide);
  const used = new Set((slide?.blocks || []).map((b) => b.placeholder).filter(Boolean));
  return defs.filter((d) => !used.has(d.id));
}

/** 由占位符生成新块（点击「单击此处添加…」）。 */
export function blockFromPlaceholder(def) {
  const base = { id: '', type: def.type === 'picture' ? 'image' : 'text', layer: 'layout',
    rect: clone(def.rect || { x: 0.08, y: 0.24, w: 0.84, h: 0.2 }),
    content: def.type === 'picture' ? { alt: def.label || '图片' } : { text: '', style: def.style || 'body' },
    placeholder: def.id };
  return base;
}
