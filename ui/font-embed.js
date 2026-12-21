// #15：字体子集嵌入——收集文档字符 → 调 Rust 子集化 → 写入 extras → 注入 @font-face。
// 子集字体存 extras["fonts/embedded-body.ttf"] / ["fonts/embedded-title.ttf"]，
// 启用标记存 doc.layout.theme.embedded = { body: true, title: false }。

import { invoke } from './ipc.js';

const FONT_KEY = {
  body: 'fonts/embedded-body.ttf',
  title: 'fonts/embedded-title.ttf',
};
const FONT_FAMILY = {
  body: 'HbEmbeddedBody',
  title: 'HbEmbeddedTitle',
};
const STYLE_ID = 'hb-embedded-fonts';

function bytesToDataUrl(name, bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < b.length; i += chunk) {
    bin += String.fromCharCode.apply(null, b.slice(i, i + chunk));
  }
  return `data:font/ttf;base64,${btoa(bin)}`;
}

function isEnabled(doc, slot) {
  const raw = doc?.layout?.theme;
  const cfg = typeof raw === 'string' ? {} : (raw || {});
  return !!(cfg.embedded && cfg.embedded[slot]);
}

function setEnabled(doc, slot, on) {
  if (!doc.layout) doc.layout = {};
  const raw = doc.layout.theme;
  const cfg = typeof raw === 'string' ? { id: raw } : (raw || {});
  cfg.embedded = cfg.embedded || {};
  cfg.embedded[slot] = !!on;
  doc.layout.theme = cfg;
}

/** 收集文档全部文本字符（块文本、富文本 run、表格标题、形状文本、页眉页脚等） */
export function collectChars(doc) {
  const chars = new Set();
  const walk = (v) => {
    if (typeof v === 'string') { for (const c of v) chars.add(c); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  for (const s of (doc?.content?.slides || [])) {
    for (const b of (s.blocks || [])) walk(b.content);
  }
  // 常用符号兜底
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz .,;:!?()[]{}<>/\\-_—￥%#@&*+=·「」『』，。；：！？（）【】《》“”‘' 
    .split('').forEach((c) => chars.add(c));
  return Array.from(chars).join('');
}

/** 子集化并嵌入字体（slot: body | title） */
export async function embedFont(doc, fontPath, slot) {
  const text = collectChars(doc);
  const r = await invoke('font_subset', { fontPath, text, extraChars: '' });
  if (!r?.ok) throw new Error(r?.error || '字体子集化失败');
  doc.extras = doc.extras || {};
  doc.extras[FONT_KEY[slot]] = Array.from(atob(r.ttf_base64), (c) => c.charCodeAt(0));
  setEnabled(doc, slot, true);
  applyEmbeddedFonts(doc);
  return { orig: r.orig_bytes, subset: r.subset_bytes, chars: text.length };
}

/** 移除嵌入字体 */
export function clearEmbeddedFont(doc, slot) {
  if (doc?.extras) delete doc.extras[FONT_KEY[slot]];
  setEnabled(doc, slot, false);
  applyEmbeddedFonts(doc);
}

/** 把嵌入字体的 @font-face 注入主文档，并覆盖 CSS 变量 */
export function applyEmbeddedFonts(doc) {
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  const rules = [];
  for (const slot of ['body', 'title']) {
    if (!isEnabled(doc, slot)) continue;
    const bytes = doc?.extras?.[FONT_KEY[slot]];
    if (!bytes || !bytes.length) continue;
    rules.push(`@font-face{font-family:'${FONT_FAMILY[slot]}';src:url('${bytesToDataUrl(FONT_KEY[slot], bytes)}') format('truetype');font-display:swap;}`);
  }
  style.textContent = rules.join('\n');
  // 覆盖 CSS 变量（主题 applyDocTheme 之后调用，或监听）
  for (const slot of ['body', 'title']) {
    if (!isEnabled(doc, slot)) continue;
    const varName = slot === 'body' ? '--doc-body-font' : '--doc-title-font';
    const fallback = slot === 'body'
      ? '"Microsoft YaHei UI", system-ui, sans-serif'
      : 'Georgia, "SimSun", serif';
    document.documentElement.style.setProperty(varName, `'${FONT_FAMILY[slot]}', ${fallback}`);
  }
}

/** 供导出（PNG foreignObject / PDF）注入的 CSS 变量文本 */
export function embeddedFontVars(doc) {
  const parts = [];
  for (const slot of ['body', 'title']) {
    if (!isEnabled(doc, slot)) continue;
    const bytes = doc?.extras?.[FONT_KEY[slot]];
    if (!bytes || !bytes.length) continue;
    parts.push(`@font-face{font-family:'${FONT_FAMILY[slot]}';src:url('${bytesToDataUrl(FONT_KEY[slot], bytes)}') format('truetype');}`);
    const varName = slot === 'body' ? '--doc-body-font' : '--doc-title-font';
    parts.push(`${varName}:'${FONT_FAMILY[slot]}',sans-serif`);
  }
  return parts.join(';');
}

export function hasEmbeddedFont(doc, slot) {
  return isEnabled(doc, slot) && !!(doc?.extras?.[FONT_KEY[slot]]?.length);
}
