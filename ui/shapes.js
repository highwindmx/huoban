// V5.1 R13/R14：形状系统工具——类型收敛、SVG 白名单清洗、自定义形状库（应用级 app_state + 会话级文档形状 + 块内快照）。
// 数据约定：
//   · 基础类型只保留 rect / ellipse / line；旧 roundRect / arrow / chevron 读时归一化（渲染兼容、不主动改写旧包）。
//   · rect 可用 radius（px，默认 0）；line 可用 lineStart / lineEnd（none|arrow|triangle|circle|diamond）。
//   · 自定义 SVG：content.shape = 'custom' + content.shapeRef = { id, name, svg, viewBox? }（svg 快照保证换机可显示）。
//   · 自定义形状库：app_state.customShapes[] = { id, name, svg, viewBox?, createdAt, updatedAt }。

import { getState, patchState } from './store.js';

export const BASIC_SHAPES = [
  { kind: 'rect', name: '矩形' },
  { kind: 'ellipse', name: '椭圆' },
  { kind: 'line', name: '线形' },
];
export const LINE_ENDS = [
  { value: 'none', name: '无' },
  { value: 'arrow', name: '箭头' },
  { value: 'triangle', name: '三角' },
  { value: 'circle', name: '圆点' },
  { value: 'diamond', name: '菱形' },
];
export const LEGACY_SHAPES = ['roundRect', 'arrow', 'chevron'];
export const SVG_MAX_BYTES = 256 * 1024;

const FALLBACK_STROKE = { color: '#57606A', width: 2 };

/** 归一化形状类型与参数（只读兼容：不修改原 content）。 */
export function normalizeShape(c = {}) {
  const raw = String(c.shape || 'rect');
  let kind = raw;
  let radius = Number(c.radius);
  let lineStart = c.lineStart || 'none';
  let lineEnd = c.lineEnd || 'none';
  if (raw === 'roundRect') { kind = 'rect'; if (!(radius > 0)) radius = 12; }
  else if (raw === 'arrow') { kind = 'line'; if (lineEnd === 'none') lineEnd = 'arrow'; }
  else if (raw === 'chevron') { kind = 'chevron'; }
  else if (!['rect', 'ellipse', 'line', 'custom'].includes(raw)) { kind = 'rect'; }
  const fillRaw = c.fill;
  const fill = (fillRaw == null || fillRaw === '' || fillRaw === 'transparent') ? '' : String(fillRaw);
  let stroke = c.stroke;
  if (typeof stroke === 'string') stroke = { color: stroke, width: 2 };
  stroke = stroke && typeof stroke === 'object' ? stroke : {};
  const strokeColor = stroke.color ? String(stroke.color) : '';
  const strokeWidth = Math.max(0, Number(stroke.width ?? (strokeColor ? 2 : 0)) || 0);
  const strokeStyle = stroke.style === 'dashed' ? 'dashed' : 'solid';
  return {
    raw, kind, radius: Number.isFinite(radius) && radius > 0 ? radius : 0,
    lineStart: LINE_ENDS.some((e) => e.value === lineStart) ? lineStart : 'none',
    lineEnd: LINE_ENDS.some((e) => e.value === lineEnd) ? lineEnd : 'none',
    fill, stroke: { color: strokeColor, width: strokeWidth, style: strokeStyle },
    shapeRef: c.shapeRef && typeof c.shapeRef === 'object' ? c.shapeRef : null,
    isLegacy: LEGACY_SHAPES.includes(raw),
  };
}

// ---------- SVG 白名单清洗 ----------
const ALLOWED_TAGS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath',
  'title', 'desc', 'symbol', 'marker', 'mask',
]);
const DROP_TAGS = new Set(['script', 'foreignobject', 'iframe', 'image', 'use', 'style', 'animate', 'set', 'animateTransform'.toLowerCase(), 'handler', 'listener', 'object', 'embed']);

function cleanElement(el) {
  if (el.nodeType !== 1) return;
  const tag = el.tagName.toLowerCase();
  if (DROP_TAGS.has(tag) || !ALLOWED_TAGS.has(tag)) {
    el.remove();
    return;
  }
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    const val = String(attr.value || '');
    if (name.startsWith('on')) { el.removeAttribute(attr.name); continue; }
    if (name === 'href' || name === 'xlink:href') {
      if (!val.trim().startsWith('#')) el.removeAttribute(attr.name);
      continue;
    }
    const compact = val.replace(/\s+/g, '').toLowerCase();
    if (compact.includes('javascript:') || compact.includes('vbscript:') || compact.includes('data:text/html')) {
      el.removeAttribute(attr.name);
      continue;
    }
    if (/url\(\s*['"]?(https?:|\/\/|data:)/.test(compact) && !compact.includes('url(#')) {
      el.removeAttribute(attr.name);
      continue;
    }
  }
  for (const child of Array.from(el.children)) cleanElement(child);
}

/** 清洗自定义 SVG：返回安全 SVG 字符串；非法/超长抛错。 */
export function sanitizeSvg(svgText) {
  const text = String(svgText || '').trim();
  if (!text) throw new Error('SVG 内容为空');
  if (text.length > SVG_MAX_BYTES) throw new Error(`SVG 超过 ${Math.round(SVG_MAX_BYTES / 1024)}KB 上限`);
  let doc = null;
  try {
    doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  } catch (_) { doc = null; }
  if (!doc || !doc.documentElement) throw new Error('SVG 解析失败');
  const err = doc.querySelector('parsererror');
  const rootTag = doc.documentElement.tagName.toLowerCase();
  if (err || rootTag !== 'svg') throw new Error('SVG 解析失败：不是合法 <svg> 根元素');
  cleanElement(doc.documentElement);
  // 移除显式尺寸使容器自适应，保留 viewBox
  doc.documentElement.removeAttribute('width');
  doc.documentElement.removeAttribute('height');
  if (!doc.documentElement.getAttribute('viewBox')) {
    doc.documentElement.setAttribute('viewBox', '0 0 100 100');
  }
  doc.documentElement.setAttribute('preserveAspectRatio', 'none');
  const out = new XMLSerializer().serializeToString(doc.documentElement);
  if (!out || !/<svg/i.test(out)) throw new Error('SVG 清洗失败');
  return out;
}

// ---------- 自定义形状库 ----------
let sessionShapes = []; // 文档级形状（打开文档时从 extras/shapes 读入，不写回全局）

export function getCustomShapes() {
  let appShapes = [];
  try {
    const st = getState() || {};
    appShapes = Array.isArray(st.customShapes) ? st.customShapes : [];
  } catch (_) { appShapes = []; }
  const seen = new Set();
  const out = [];
  for (const s of [...appShapes, ...sessionShapes]) {
    if (!s || !s.id || seen.has(s.id) || !s.svg) continue;
    seen.add(s.id);
    out.push(s);
  }
  return out;
}

export function findCustomShape(id) {
  return getCustomShapes().find((s) => s.id === id) || null;
}

/** 打开文档时收集包内自定义形状（extras: shapes/<id>.svg 或 scripts/shapes/<id>.svg）到会话库。 */
export function collectDocShapes(doc) {
  sessionShapes = [];
  const extras = doc?.extras || {};
  for (const name of Object.keys(extras)) {
    const m = /^(?:shapes|scripts\/shapes)\/(.+)\.svg$/i.exec(name);
    if (!m) continue;
    let text = '';
    try {
      const raw = extras[name];
      text = typeof raw === 'string' ? raw : new TextDecoder('utf-8').decode(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
    } catch (_) { continue; }
    try {
      const svg = sanitizeSvg(text);
      sessionShapes.push({ id: m[1], name: m[1], svg, source: 'doc' });
    } catch (_) { /* 非法 SVG 忽略 */ }
  }
}

export async function addCustomShape({ id, name, svg, saveToDoc = false }) {
  const clean = sanitizeSvg(svg);
  const stamp = Date.now().toString(36);
  const sid = id || `cs-${stamp}`;
  const entry = { id: sid, name: String(name || '自定义形状').trim() || '自定义形状', svg: clean, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  await patchState({ customShapes: [...getCustomShapes().filter((s) => s.source !== 'doc'), entry] });
  return { entry, clean, saveToDoc };
}

export async function removeCustomShape(id) {
  let appShapes = [];
  try { appShapes = Array.isArray(getState()?.customShapes) ? getState().customShapes : []; } catch (_) {}
  await patchState({ customShapes: appShapes.filter((s) => s.id !== id) });
  sessionShapes = sessionShapes.filter((s) => s.id !== id);
}

export async function renameCustomShape(id, name) {
  let appShapes = [];
  try { appShapes = Array.isArray(getState()?.customShapes) ? getState().customShapes.slice() : []; } catch (_) {}
  const next = appShapes.map((s) => (s.id === id ? { ...s, name: String(name || '').trim() || s.name, updatedAt: new Date().toISOString() } : s));
  await patchState({ customShapes: next });
}

/** 把内置形状或自定义形状做成缩略图 SVG（形状面板卡片用）。 */
export function shapeThumbSvg(kind) {
  if (kind === 'rect') return '<svg viewBox="0 0 64 40" aria-hidden="true"><rect x="6" y="8" width="52" height="24" rx="2" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
  if (kind === 'ellipse') return '<svg viewBox="0 0 64 40" aria-hidden="true"><ellipse cx="32" cy="20" rx="24" ry="13" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
  if (kind === 'line') return '<svg viewBox="0 0 64 40" aria-hidden="true"><line x1="8" y1="20" x2="54" y2="20" stroke="currentColor" stroke-width="2"/><path d="M48 14 L58 20 L48 26 Z" fill="currentColor"/></svg>';
  return '';
}

export function defaultStrokeForNew() { return { ...FALLBACK_STROKE }; }
