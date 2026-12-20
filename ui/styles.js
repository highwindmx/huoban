// V5 W4：文本 / 形状样式库、默认样式与格式刷（样式快照）。
// 样式只写块级默认值；文字内容、位置尺寸、绑定数据不被覆盖。

export const TEXT_STYLE_KEYS = ['style', 'bold', 'italic', 'underline', 'strike', 'color', 'align'];
export const SHAPE_STYLE_KEYS = ['shape', 'fill', 'stroke', 'radius', 'textAlign'];
const RUN_MARK_KEYS = ['b', 'i', 'u', 'strike', 'code', 'color', 'size', 'font', 'sub', 'sup'];

export const STYLE_PRESETS = [
  { id: 'title', cat: 'text', name: '标题', content: { style: 'h1', bold: true, italic: false, underline: false, strike: false } },
  { id: 'subtitle', cat: 'text', name: '副标题', content: { style: 'h2', bold: false, italic: false, underline: false, strike: false } },
  { id: 'body', cat: 'text', name: '正文', content: { style: 'body', bold: false, italic: false, underline: false, strike: false, color: '' } },
  { id: 'note', cat: 'text', name: '说明', content: { style: 'note', bold: false, italic: false, underline: false, strike: false, color: 'gray' } },
  { id: 'quote', cat: 'text', name: '引用', content: { style: 'quote', bold: false, italic: true, underline: false, strike: false, color: 'gray' } },
  { id: 'caption', cat: 'text', name: '图注', content: { style: 'caption', bold: false, italic: false, underline: false, strike: false, color: 'gray' } },
  { id: 'shape-accent', cat: 'shape', name: '强调红', content: { fill: '#B4372A', stroke: { color: '#FFFFFF', width: 2 }, radius: 12 }, block: { shadow: 'soft' } },
  { id: 'shape-ocean', cat: 'shape', name: '海蓝', content: { fill: '#2F5DA8', stroke: { color: '#FFFFFF', width: 2 }, radius: 12 }, block: { shadow: '' } },
  { id: 'shape-mint', cat: 'shape', name: '青绿', content: { fill: '#2E7D5B', stroke: { color: '#FFFFFF', width: 2 }, radius: 18 }, block: { shadow: 'soft' } },
  { id: 'shape-paper', cat: 'shape', name: '纸卡', content: { fill: '#FBF9F4', stroke: { color: '#D0D7DE', width: 1.5 }, radius: 10 }, block: { shadow: 'lift' } },
];

export function presetById(id) {
  return STYLE_PRESETS.find((p) => p.id === id) || null;
}

export function presetsFor(kind) {
  return STYLE_PRESETS.filter((p) => p.cat === kind);
}

export function defaultStyleFor(doc, kind) {
  const id = doc?.layout?.defaultStyles?.[kind];
  return presetById(id) || presetById(kind === 'shape' ? 'shape-accent' : 'body');
}

export function setDefaultStyle(doc, id) {
  const preset = presetById(id);
  if (!preset || !doc) return null;
  if (!doc.layout) doc.layout = {};
  doc.layout.defaultStyles = { ...(doc.layout.defaultStyles || {}), [preset.cat]: preset.id };
  return preset;
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

function clone(v) {
  return v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
}

/** 应用命名样式到单个块；返回是否命中。 */
export function applyPresetToBlock(block, id) {
  const preset = presetById(id);
  if (!block || !preset) return false;
  const c = block.content && typeof block.content === 'object' ? block.content : (block.content = {});
  if (preset.cat === 'text') {
    if (!['text', 'header', 'footer', 'caption', 'shape'].includes(block.type)) return false;
    Object.assign(c, clone(preset.content));
    delete c.runDefaults;
    return true;
  }
  if (block.type !== 'shape') return false;
  Object.assign(c, clone(preset.content));
  if (preset.block) Object.assign(block, clone(preset.block));
  return true;
}

/** 格式刷：复制块级样式与 run 默认标记（不复制文字/位置/数据）。 */
export function snapshotStyle(block) {
  if (!block) return null;
  const c = block.content || {};
  const snap = {
    type: block.type,
    block: pick(block, ['shadow', 'opacity']),
  };
  if (['text', 'header', 'footer', 'caption'].includes(block.type)) {
    snap.content = pick(c, TEXT_STYLE_KEYS);
    const m = c.runDefaults || (Array.isArray(c.runs) && c.runs.find((r) => r?.m)?.m) || null;
    snap.runDefaults = m ? pick(m, RUN_MARK_KEYS) : null;
  } else if (block.type === 'shape') {
    snap.content = pick(c, SHAPE_STYLE_KEYS);
    const m = c.runDefaults || (c.text && Array.isArray(c.text.runs) && c.text.runs.find((r) => r?.m)?.m) || null;
    snap.runDefaults = m ? pick(m, RUN_MARK_KEYS) : null;
  }
  return snap;
}

/** 格式刷：把样式快照套到目标块；跨块类型拒绝。 */
export function applyStyleSnapshot(block, snap) {
  if (!block || !snap) return false;
  if (snap.type !== block.type) return false;
  const c = block.content && typeof block.content === 'object' ? block.content : (block.content = {});
  if (snap.block) Object.assign(block, clone(snap.block));
  if (snap.content) Object.assign(c, clone(snap.content));
  if (snap.runDefaults && Object.keys(snap.runDefaults).length) c.runDefaults = clone(snap.runDefaults);
  else delete c.runDefaults;
  return true;
}
