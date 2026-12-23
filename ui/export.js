// P7 导出层：
//   · PPTX —— 把文档归一化成版面模型（文字按画布同一套规则编译、图表/图片栅格化为 PNG），
//     交给 Rust → sidecar（纯标准库 OOXML）写成可编辑幻灯片（含演讲者备注页）。
//   · PDF  —— 由打印视图承接：把所有页按 13.333in×7.5in 横向排进 #print-root，
//     调起系统打印（WebView2 / 浏览器打印对话框里选「另存为 PDF」），文字与图表保持矢量。

import { invoke } from './ipc.js';
import { compileTemplate } from './render/blocks/layout-common.js';
import { captionOrdinal } from './render/blocks/caption.js';
import { renderBlock } from './render/blocks/index.js';
import { renderAnnotations } from './render/annotation.js';
import { inkSvgMarkup, renderInkLayer } from './ink.js';
import { resolveTextColor } from './render/blocks/text.js';
import { getTableData, formatCellValue } from './table-model.js';
import { resolveTheme, hexNoHash, fontFace } from './theme.js';
import { pageSizeOf, isA4 } from './deck.js';
import { compileCitations, buildCitationIndex, resolveRefsItems } from './references.js';
import { hasRuns, normalizeRuns } from './runs.js';
import { normalizeShape } from './shapes.js';

// 与 index.html 中画布文字样式保持一致：h1 76px / h2 56px / body 38px（1920×1080 基准）
const STYLE_PX = { h1: 76, h2: 56, body: 38, note: 28, quote: 34, caption: 26 };
const C_TEXT = '24292F';
const C_MUTED = '57606A';
const C_RULE = 'D0D7DE';
const C_ERR = 'CF222E';
let themeCtx = null;
let themeFonts = { title: 'sans', body: 'sans' };
const CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

function CT(key, fallback) { return hexNoHash(themeCtx?.palette?.[key], fallback); }
/** V5 W4：中英分设字体按 run 文本语言取单值字体名；空文本默认中文字体。 */
function fontFor(style, text = '') {
  const kind = (style === 'h1' || style === 'h2') ? themeFonts.title : themeFonts.body;
  const lang = text && !CJK_RE.test(String(text)) ? 'en' : 'zh';
  return fontFace(kind, lang);
}

function pickRect(r) {
  return {
    x: Number(r?.x) || 0,
    y: Number(r?.y) || 0,
    w: Math.max(0.001, Number(r?.w) || 0),
    h: Math.max(0.001, Number(r?.h) || 0),
  };
}

function run(text, fontPx, extra = {}) {
  return { text: String(text ?? ''), fontPx, color: CT('text', C_TEXT), ...extra };
}

function para(runs, align = 'l', extra = {}) {
  return { align, runs, ...extra };
}

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function svgIntrinsicSize(text) {
  const vb = /viewBox="\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(text);
  if (vb) return { w: Number(vb[3]) || 1600, h: Number(vb[4]) || 900 };
  const wm = /\bwidth="([\d.]+)/.exec(text);
  const hm = /\bheight="([\d.]+)/.exec(text);
  return { w: wm ? Number(wm[1]) : 1600, h: hm ? Number(hm[1]) : 900 };
}

async function rasterizeSvgText(text, opts = {}) {
  const { w, h } = svgIntrinsicSize(text);
  // 适当放大一倍左右，PPT 里放大查看仍清晰；控制在 1920 宽以内避免包过大
  const scale = Math.min(2, Math.max(1, 1920 / w));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
  if (img.decode) await img.decode();
  else await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; });
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const g = canvas.getContext('2d');
  if (opts.background !== false) {
    g.fillStyle = '#FFFFFF';
    g.fillRect(0, 0, cw, ch);
  }
  g.drawImage(img, 0, 0, cw, ch);
  return canvas.toDataURL('image/png');
}

/** 把包内资源转成 PPTX 媒体：位图原样保留，SVG 用 canvas 栅格化为 PNG。 */
async function rasterizeAsset(doc, asset, cache) {
  if (!asset) return null;
  if (cache.has(asset)) return cache.get(asset);
  let out = null;
  try {
    if (asset.startsWith('data:')) {
      const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(asset);
      if (m) out = { data: m[2], ext: /jpe?g/i.test(m[1]) ? 'jpeg' : 'png' };
    } else if (!/^https?:/i.test(asset)) {
      const raw = doc?.extras?.[asset];
      if (raw) {
        const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
        const ext = (asset.split('.').pop() || '').toLowerCase();
        const imgExt = ext === 'jpg' ? 'jpeg' : ext;
        if (imgExt === 'png' || imgExt === 'jpeg') {
          out = { data: bytesToBase64(bytes), ext: imgExt };
        } else {
          const text = new TextDecoder('utf-8').decode(bytes);
          const png = await rasterizeSvgText(text);
          if (png) out = { data: png.split(',')[1], ext: 'png' };
        }
      }
    }
  } catch (_) {
    out = null;
  }
  cache.set(asset, out);
  return out;
}

/** 文档 → PPTX 版面模型（文字已编译、图表/图片已栅格化）。
 *  U5 可选 opts：{pages:number[], includeNotes:boolean, onProgress, shouldCancel}。 */
export async function buildPptxModel(doc, dataView, opts = {}) {
  themeCtx = resolveTheme(doc);
  themeFonts = { title: themeCtx.fonts?.title ?? themeCtx.title_font, body: themeCtx.fonts?.body ?? themeCtx.body_font };
  const background = hexNoHash(themeCtx.background, 'FFFFFF');
  const slidesIn = doc?.content?.slides || [];
  const total = slidesIn.length;
  const pageListAll = Array.isArray(opts.pages) ? opts.pages : slidesIn.map((_, i) => i);
  // V5 W6：隐藏页默认不导出（除非显式 includeHidden）
  const pageList = opts.includeHidden ? pageListAll : pageListAll.filter((i) => slidesIn[i]?.hidden !== true);
  const includeNotes = opts.includeNotes !== false;
  const rasterCache = new Map();
  const slides = [];
  const citeIndex = buildCitationIndex(doc);

  for (let k = 0; k < pageList.length; k++) {
    if (opts.shouldCancel && opts.shouldCancel()) throw new Error('EXPORT_CANCELLED');
    const pageIndex = pageList[k];
    const slide = slidesIn[pageIndex];
    if (!slide) continue;
    const ctx = { slideId: slide.id, pageIndex, total, slide, doc, dataView, citeIndex };
    const blocks = [];
    for (const b of slide.blocks || []) {
      if (b.hidden === true) continue; // V5 W4：隐藏块不进入导出
      const before = blocks.length;
      await pushBlock(blocks, b, ctx, doc, rasterCache);
      // W2：几何变换随块带到 PPTX 模型（组块内部子块由 pushBlock 递归处理）
      for (let i = before; i < blocks.length; i++) {
        Object.assign(blocks[i], {
          rotate: b.rotate || 0, flip_h: b.flip_h === true, flip_v: b.flip_v === true,
          opacity: b.opacity == null ? 1 : b.opacity,
        });
      }
    }
    // 审阅画笔：按页栅格化为透明 PNG 叠在块上方
    if (Array.isArray(slide.ink) && slide.ink.length) {
      try {
        const svg = inkSvgMarkup(doc, slide);
        if (svg) {
          const png = await rasterizeSvgText(svg, { background: false });
          if (png) blocks.push({ kind: 'image', rect: { x: 0, y: 0, w: 1, h: 1 }, data: png.split(',')[1], ext: 'png', alt: '手写批注' });
        }
      } catch (_) { /* 笔迹栅格化失败不阻塞导出 */ }
    }
    slides.push({ notes: includeNotes ? (slide.notes || '') : '', background, blocks });
    if (opts.onProgress) opts.onProgress({ done: k + 1, count: pageList.length, page: pageIndex + 1 });
  }
  return { title: doc?.manifest?.title || '', theme: themeCtx.id, slides };
}

/** U7a：文本 → PPTX runs（引用编译为上标 run：baseline="30000"；缺失键用错误红色）。 */
function citeRuns(text, fontPx, base = {}, citeIndex = null) {
  const pick = (b, txt) => (b.fontKind && !b.font ? { ...b, font: fontFor(b.fontKind, txt) } : b);
  const runs = compileCitations(text, citeIndex).map((p) => {
    if (p.type === 'sup') return run(p.text, fontPx, { ...pick(base, p.text), baseline: '30000' });
    if (p.type === 'missing') return run(p.text, fontPx, { ...pick(base, p.text), color: C_ERR });
    return run(p.text, fontPx, pick(base, p.text));
  }).filter((r) => r.text !== '');
  return runs.length ? runs : [run('', fontPx, pick(base, ''))];
}

/** W3：run 标记 → PPTX run 附加属性（块级 base 之上覆盖）。 */
function markExtras(m = {}, doc = null) {
  const x = {};
  if (m.b) x.bold = true;
  if (m.i) x.italic = true;
  if (m.u) x.underline = true;
  if (m.strike) x.strike = true;
  if (m.color) x.color = hexNoHash(resolveTextColor(m.color, doc));
  if (m.bg) x.highlight = hexNoHash(m.bg);
  if (m.size) x.fontPx = Number(m.size) || 0;
  if (m.font) x.font = String(m.font);
  if (m.sup) x.baseline = '30000';
  if (m.sub) x.baseline = '-25000';
  if (m.link) x.link = { ...m.link };
  return x;
}

/** W3：把 content.text/runs 编成段落数组；每行一个段落，引用逐 run 编译。 */
function richParagraphs(content, fontPx, base, ctx, align = 'l', transform = null) {
  const list = hasRuns(content) ? normalizeRuns(content) : [{ t: String(content?.text ?? '') }];
  const lines = [[]];
  for (const r of list) {
    const chunk = String(r?.t ?? '');
    const parts = chunk.split(/\r?\n/);
    const extra = markExtras(r?.m, ctx.doc);
    const merged = { ...base, ...extra };
    const size = extra.fontPx || fontPx;
    parts.forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines[lines.length - 1].push(...citeRuns(transform ? transform(part) : part, size, merged, ctx.citeIndex));
    });
  }
  const lh = Number(content?.lineHeight);
  const lhPct = lh > 0 ? Math.round(Math.max(0.8, Math.min(3, lh)) * 100) : 0;
  return lines.map((runs) => para(runs.length ? runs : citeRuns('', fontPx, base, ctx.citeIndex), align,
    lhPct ? { lineSpacingPct: lhPct } : {}));
}

async function pushBlock(out, b, ctx, doc, rasterCache) {
  const rect = pickRect(b.rect);
  const c = b.content || {};

  if (b.type === 'table') {
    const { table, error } = getTableData(b, doc, ctx.dataView || null);
    if (!table) {
      out.push({
        kind: 'text', rect, anchor: 'ctr',
        paragraphs: [para([run(`表格暂无数据：${error || ''}`, 24, { color: C_ERR })], 'l')],
      });
      return;
    }
    // 复用渲染 + 标注层求值，抓取 cell 命中（高亮底色 / 文字标签）供 PPTX 单元格填色
    const marks = { hl: {}, tags: {} };
    try {
      const host = document.createElement('div');
      renderBlock(host, b, { ...ctx, doc, dataView: ctx.dataView || null });
      renderAnnotations(host, doc, ctx.dataView || null);
      host.querySelectorAll('.hb-table td[data-col]').forEach((td) => {
        const key = `${td.dataset.rowIndex}:${td.dataset.col}`;
        const tag = td.querySelector('.hb-cell-tag');
        if (td.classList.contains('hb-cell-hl')) {
          marks.hl[key] = td.style.getPropertyValue('--cell-fill').trim() || 'rgba(255, 209, 102, 0.34)';
        }
        if (tag && tag.textContent) marks.tags[key] = tag.textContent;
      });
    } catch (_) { /* 标注失败不阻塞导出 */ }
    const totalRows = table.total_rows ?? table.rows.length;
    const shown = table.rows.length;
    const truncated = totalRows > shown;
    if (table.title || c.title) {
      out.push({
        kind: 'text',
        rect: { x: rect.x, y: Math.max(0, rect.y - 0.065), w: rect.w, h: Math.max(0.02, Math.min(0.06, rect.y)) },
        anchor: 'b',
        paragraphs: richParagraphs({ text: table.title || c.title }, 30,
        { bold: true, color: CT('text', C_TEXT), fontKind: 'h2' }, ctx, 'l'),
      });
    }
    out.push({
      kind: 'table', rect,
      columns: table.columns.map((col) => ({ key: col.key, title: col.title || col.key, type: col.type })),
      rows: table.rows.map((row, ri) => table.columns.map((col) => ({
        text: formatCellValue(row[col.key], col.type),
        num: col.type === 'number',
        color: CT('text', C_TEXT),
        font: fontFor('body', formatCellValue(row[col.key], col.type)),
        fill: marks.hl[`${ri}:${col.key}`] || '',
        tag: marks.tags[`${ri}:${col.key}`] || '',
      }))),
      showHeader: c.show_header !== false,
      zebra: c.zebra !== false,
      density: ['compact', 'normal', 'loose'].includes(c.density) ? c.density : 'normal',
      totalRows, truncated, shownRows: shown,
    });
    return;
  }

  if (b.type === 'text') {
    const fontPx = Number(c.size) > 0 ? Number(c.size) : (STYLE_PX[c.style] || STYLE_PX.body);
    const alignCode = c.align === 'center' ? 'c' : c.align === 'right' ? 'r' : 'l';
    const hex = hexNoHash(resolveTextColor(c.color, doc));
    const base = { bold: c.bold === true || c.style === 'h1' || c.style === 'h2', fontKind: c.style || 'body' };
    if (c.font) base.font = String(c.font);
    if (c.italic === true) base.italic = true;
    if (c.underline === true) base.underline = true;
    if (c.strike === true) base.strike = true;
    if (c.sup === true) base.baseline = '30000';
    if (c.sub === true) base.baseline = '-25000';
    if (hex) base.color = hex;
    if (c.bg) base.highlight = hexNoHash(c.bg);
    else if (c.style === 'h1') base.color = CT('primary', C_TEXT);
    else if (c.style === 'note' || c.style === 'quote' || c.style === 'caption') base.color = CT('muted', C_MUTED);
    const paragraphs = richParagraphs(c, fontPx, base, ctx, alignCode);
    out.push({ kind: 'text', rect, anchor: 'ctr', paragraphs });
    return;
  }

  const cMuted = CT('muted', C_MUTED);
  const cRule = CT('rule', C_RULE);
  const cText = CT('text', C_TEXT);
  const cPrimary = CT('primary', 'B4372A');
  if (b.type === 'header') {
    const showPage = c.show_page === true;
    const mainW = showPage ? rect.w * 0.72 : rect.w;
    out.push({
      kind: 'text', rect: { ...rect, w: mainW }, anchor: 'ctr',
      paragraphs: richParagraphs(c, 24, { color: cMuted, fontKind: 'body' }, ctx, 'l', (t) => compileTemplate(t, ctx)),
    });
    if (showPage) {
      out.push({
        kind: 'text',
        rect: { x: rect.x + rect.w * 0.72, y: rect.y, w: rect.w * 0.28, h: rect.h },
        anchor: 'ctr',
        paragraphs: [para([run(`第 ${ctx.pageIndex + 1} / ${ctx.total} 页`, 24, { color: cMuted })], 'r')],
      });
    }
    out.push({ kind: 'rect', rect: { x: rect.x, y: rect.y + rect.h - 0.002, w: rect.w, h: 0.0035 }, fill: cRule });
    return;
  }

  if (b.type === 'footer') {
    out.push({
      kind: 'text', rect, anchor: 'ctr',
      paragraphs: richParagraphs(c, 22, { color: cMuted }, ctx, 'ctr', (t) => compileTemplate(t, ctx)),
    });
    out.push({ kind: 'rect', rect: { x: rect.x, y: rect.y, w: rect.w, h: 0.0035 }, fill: cRule });
    return;
  }

  if (b.type === 'pagenum') {
    const alignCode = c.align === 'center' ? 'c' : c.align === 'left' ? 'l' : 'r';
    out.push({
      kind: 'text', rect, anchor: 'ctr',
      paragraphs: richParagraphs(c, 22, { color: cMuted }, ctx, alignCode, (t) => compileTemplate(t, ctx)),
    });
    return;
  }

  if (b.type === 'caption') {
    const prefix = c.prefix ?? '图';
    const n = captionOrdinal(ctx.slide, b);
    const runs = [];
    if (prefix && n > 0) runs.push(run(`${prefix} ${n}  `, 26, { bold: true, color: cPrimary }));
    runs.push(...richParagraphs(c, 26, { color: cMuted }, ctx, 'ctr', (t) => compileTemplate(t, ctx))
      .reduce((acc, p) => acc.concat(p.runs), []));
    out.push({ kind: 'text', rect, anchor: 'ctr', paragraphs: [para(runs, 'ctr')] });
    return;
  }

  if (b.type === 'refs') {
    const paragraphs = [para([run(c.title || '参考文献', 26, { bold: true, color: cMuted })], 'l')];
    const entries = resolveRefsItems(b, doc, ctx.citeIndex);
    entries.forEach((entry, i) => {
      const n = entry.num || i + 1;
      paragraphs.push(para([run(`[${n}] ${entry.text}`, 21, { color: cText })], 'l', { lineSpacingPct: 150, spaceBeforePt: 3 }));
    });
    out.push({ kind: 'text', rect, anchor: 't', paragraphs });
    out.push({ kind: 'rect', rect: { x: rect.x, y: rect.y, w: rect.w, h: 0.0035 }, fill: cRule });
    return;
  }

  if (b.type === 'shape') {
    const n = normalizeShape(c);
    const textContent = typeof c.text === 'string' ? { text: c.text } : (c.text || null);
    const base = { color: CT('text', C_TEXT), fontKind: 'body' };
    const paragraphs = textContent ? richParagraphs(textContent, 30, base, ctx, 'ctr') : [];
    // V5.1 R13：自定义 SVG 形状 → 栅格化为 PNG 嵌入（PPTX 预设几何无法承载任意路径）
    if (n.kind === 'custom' && n.shapeRef?.svg) {
      try {
        const color = n.fill || n.stroke.color || '#57606A';
        const svg = String(n.shapeRef.svg).replace(/currentColor/gi, color);
        const png = await rasterizeSvgText(svg);
        if (png) {
          out.push({ kind: 'image', rect, data: png.split(',')[1], ext: 'png', alt: n.shapeRef.name || '自定义形状' });
          if (paragraphs.length) out.push({ kind: 'text', rect, anchor: 'ctr', paragraphs });
          return;
        }
      } catch (_) { /* 降级为矩形导出 */ }
    }
    out.push({
      kind: 'shape', rect,
      shape: n.isLegacy ? n.raw : (n.kind === 'custom' ? 'rect' : n.kind),
      fill: n.fill || null,
      stroke: { color: n.stroke.color, width: n.stroke.width, style: n.stroke.style },
      radius: n.kind === 'rect' ? (n.radius || 0) : 0,
      lineStart: n.lineStart || 'none',
      lineEnd: n.lineEnd || 'none',
      paragraphs,
    });
    return;
  }

  if (b.type === 'group') {
    const children = [];
    for (const child of c.children || []) {
      const before = children.length;
      await pushBlock(children, child, ctx, doc, rasterCache);
      for (let i = before; i < children.length; i++) {
        Object.assign(children[i], {
          rotate: child.rotate || 0, flip_h: child.flip_h === true, flip_v: child.flip_v === true,
          opacity: child.opacity == null ? 1 : child.opacity,
        });
      }
    }
    out.push({ kind: 'group', rect, children });
    return;
  }

  if (b.type === 'image' || b.type === 'chart') {
    const asset = c.asset || c.src || '';
    const img = await rasterizeAsset(doc, asset, rasterCache);
    if (img) {
      const imgStroke = (c.stroke && c.stroke.color && Number(c.stroke.width) > 0)
        ? { color: c.stroke.color, width: Number(c.stroke.width) || 2, style: c.stroke.style === 'dashed' ? 'dashed' : 'solid' }
        : null;
      out.push({ kind: 'image', rect, data: img.data, ext: img.ext, alt: c.alt || asset || b.type,
        crop: c.crop || null, stroke: imgStroke });
    } else {
      out.push({
        kind: 'text', rect, anchor: 'ctr',
        paragraphs: [para([run(`图片缺失：${asset || '(未指定)'}`, 24, { color: C_ERR })], 'ctr')],
      });
    }
    return;
  }

  out.push({
    kind: 'text', rect, anchor: 'ctr',
    paragraphs: [para([run(`[未支持的块类型: ${b.type}]`, 24, { color: C_ERR })], 'l')],
  });
}

/** 从文档路径推导默认导出路径：demo.hb → demo.pptx */
export function defaultExportPath(docPath, ext = 'pptx') {
  const p = String(docPath || '').trim();
  if (!p) return `export.${ext}`;
  return p.replace(/\.hb$/i, '') + `.${ext}`;
}

/** 导出 PPTX（调用 Rust export_pptx）。 */
export async function exportPptx(doc, dataView, path, opts = {}) {
  const model = await buildPptxModel(doc, dataView, opts);
  return invoke('export_pptx', { path, payload: model });
}

/** 构造打印视图（#print-root）：选中页按 1920×1080 渲染后缩放到 13.333in×7.5in。 */
export function buildPrintRoot(doc, dataView, opts = {}) {
  const root = document.getElementById('print-root');
  if (!root) return 0;
  root.replaceChildren();
  const slides = doc?.content?.slides || [];
  const total = slides.length;
  const citeIndex = buildCitationIndex(doc);
  const pageListAll = Array.isArray(opts.pages) ? opts.pages : slides.map((_, i) => i);
  const pageList = opts.includeHidden ? pageListAll : pageListAll.filter((i) => slides[i]?.hidden !== true);
  // V5 W6：A4 形态（纵向 210×297mm / 横向 297×210mm）与动态 @page
  const ps = pageSizeOf(doc);
  const a4 = isA4(doc);
  const landscape = ps.width_px > ps.height_px;
  const pageCssW = a4 ? (landscape ? '297mm' : '210mm') : '13.333in';
  const pageCssH = a4 ? (landscape ? '210mm' : '297mm') : '7.5in';
  const pxW = a4 ? (landscape ? 1123 : 794) : 1280;
  const pxH = a4 ? (landscape ? 794 : 1123) : 720;
  const pageScale = a4 ? prefixPageScale(pxW, pxH, ps) : 0.6666667;
  let pageStyle = document.getElementById('hb-page-style');
  if (!pageStyle) {
    pageStyle = document.createElement('style');
    pageStyle.id = 'hb-page-style';
    document.head.appendChild(pageStyle);
  }
  pageStyle.textContent = `@page { size: ${pageCssW} ${pageCssH}; margin: 0; }`;
  let done = 0;
  pageList.forEach((pageIndex, k) => {
    const slide = slides[pageIndex];
    if (!slide) return;
    done++;
    const page = document.createElement('div');
    page.className = 'print-page';
    if (a4) { page.style.width = pageCssW; page.style.height = pageCssH; }
    const stage = document.createElement('div');
    stage.className = 'print-stage';
    if (a4) {
      stage.style.width = `${ps.width_px}px`;
      stage.style.height = `${ps.height_px}px`;
      stage.style.transform = `scale(${pageScale})`;
    }
    const slideEl = document.createElement('div');
    slideEl.className = 'hb-slide';
    if (a4) { slideEl.style.width = `${ps.width_px}px`; slideEl.style.height = `${ps.height_px}px`; }
    const ctx = { slideId: slide.id, pageIndex, total, slide, doc, citeIndex };
    for (const b of slide.blocks || []) renderBlock(slideEl, b, ctx);
    try { renderAnnotations(slideEl, doc, dataView); } catch (_) { /* 标注失败不阻塞导出 */ }
    try { renderInkLayer(slideEl, doc, slide); } catch (_) { /* 笔迹失败不阻塞导出 */ }
    stage.appendChild(slideEl);
    page.appendChild(stage);
    root.appendChild(page);
    if (opts.onProgress) opts.onProgress({ done, count: pageList.length, page: pageIndex + 1 });
  });
  return root.querySelectorAll('.print-page').length;
}

function prefixPageScale(pxW, pxH, ps) {
  return Math.min(pxW / ps.width_px, pxH / ps.height_px);
}

/** 导出 PDF：构造打印视图 → 等图片解码 → 调起打印（另存为 PDF）。 */
export async function exportPdf(doc, dataView, opts = {}) {
  const pages = buildPrintRoot(doc, dataView, opts);
  const imgs = Array.from(document.querySelectorAll('#print-root img'));
  await Promise.all(imgs.map((im) => (im.decode ? im.decode().catch(() => {}) : Promise.resolve())));
  // 用定时器让出两个事件循环（无头/后台标签页下 rAF 可能不触发）
  await new Promise((resolve) => setTimeout(resolve, 30));
  if (opts.beforePrint && opts.beforePrint() === false) return 0;
  window.print();
  return pages;
}

/**
 * W8：无头 PDF 直出。构造打印视图后调用 Rust `export_pdf_headless`（WebView2 PrintToPdf），
 * 按 @media print 只输出 #print-root；失败返回 `{ ok:false, error }` 由调用方回退 `exportPdf()`。
 */
export async function exportPdfHeadless(doc, dataView, path, opts = {}) {
  const pages = buildPrintRoot(doc, dataView, opts);
  const imgs = Array.from(document.querySelectorAll('#print-root img'));
  await Promise.all(imgs.map((im) => (im.decode ? im.decode().catch(() => {}) : Promise.resolve())));
  await new Promise((resolve) => setTimeout(resolve, 30));
  if (opts.beforePrint && opts.beforePrint() === false) return { ok: false, error: 'EXPORT_CANCELLED', cancelled: true };
  try {
    const r = await invoke('export_pdf_headless', { path });
    if (!r?.ok) return { ok: false, error: r?.error || '无头 PDF 未生成' };
    return { ...r, ok: true, pages: r.pages ?? pages, path: r.path || path };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
