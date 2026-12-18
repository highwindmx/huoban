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
import { resolveTextColor } from './render/blocks/text.js';
import { getTableData, formatCellValue } from './table-model.js';
import { resolveTheme, hexNoHash, fontStack } from './theme.js';

// 与 index.html 中画布文字样式保持一致：h1 76px / h2 56px / body 38px（1920×1080 基准）
const STYLE_PX = { h1: 76, h2: 56, body: 38, note: 28 };
const C_TEXT = '24292F';
const C_MUTED = '57606A';
const C_RULE = 'D0D7DE';
const C_ERR = 'CF222E';
let themeCtx = null;
let themeFonts = { title: '', body: '' };

function CT(key, fallback) { return hexNoHash(themeCtx?.palette?.[key], fallback); }
function fontFor(style) {
  const stack = (style === 'h1' || style === 'h2') ? themeFonts.title : themeFonts.body;
  if (!stack) return undefined;
  return stack.split(',')[0].replace(/["']/g, '').trim();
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

async function rasterizeSvgText(text) {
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
  g.fillStyle = '#FFFFFF';
  g.fillRect(0, 0, cw, ch);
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
  themeFonts = { title: fontStack(themeCtx.title_font), body: fontStack(themeCtx.body_font) };
  const background = hexNoHash(themeCtx.background, 'FFFFFF');
  const slidesIn = doc?.content?.slides || [];
  const total = slidesIn.length;
  const pageList = Array.isArray(opts.pages) ? opts.pages : slidesIn.map((_, i) => i);
  const includeNotes = opts.includeNotes !== false;
  const rasterCache = new Map();
  const slides = [];

  for (let k = 0; k < pageList.length; k++) {
    if (opts.shouldCancel && opts.shouldCancel()) throw new Error('EXPORT_CANCELLED');
    const pageIndex = pageList[k];
    const slide = slidesIn[pageIndex];
    if (!slide) continue;
    const ctx = { slideId: slide.id, pageIndex, total, slide, doc, dataView };
    const blocks = [];
    for (const b of slide.blocks || []) {
      await pushBlock(blocks, b, ctx, doc, rasterCache);
    }
    slides.push({ notes: includeNotes ? (slide.notes || '') : '', background, blocks });
    if (opts.onProgress) opts.onProgress({ done: k + 1, count: pageList.length, page: pageIndex + 1 });
  }
  return { title: doc?.manifest?.title || '', theme: themeCtx.id, slides };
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
        paragraphs: [para([run(table.title || c.title, 30, { bold: true, color: CT('text', C_TEXT), font: fontFor('h2') })], 'l')],
      });
    }
    out.push({
      kind: 'table', rect,
      columns: table.columns.map((col) => ({ key: col.key, title: col.title || col.key, type: col.type })),
      rows: table.rows.map((row, ri) => table.columns.map((col) => ({
        text: formatCellValue(row[col.key], col.type),
        num: col.type === 'number',
        color: CT('text', C_TEXT),
        font: fontFor('body'),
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
    const fontPx = STYLE_PX[c.style] || STYLE_PX.body;
    const alignCode = c.align === 'center' ? 'c' : c.align === 'right' ? 'r' : 'l';
    const hex = hexNoHash(resolveTextColor(c.color, doc));
    const base = { bold: c.bold === true || c.style === 'h1' || c.style === 'h2', font: fontFor(c.style) };
    if (hex) base.color = hex;
    else if (c.style === 'h1') base.color = CT('primary', C_TEXT);
    else if (c.style === 'note') base.color = CT('muted', C_MUTED);
    const paragraphs = String(c.text ?? '').split(/\r?\n/).map((line) =>
      para([run(line, fontPx, base)], alignCode));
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
      paragraphs: [para([run(compileTemplate(c.text, ctx), 24, { color: cMuted, font: fontFor('body') })], 'l')],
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
      paragraphs: [para([run(compileTemplate(c.text, ctx), 22, { color: cMuted })], 'ctr')],
    });
    out.push({ kind: 'rect', rect: { x: rect.x, y: rect.y, w: rect.w, h: 0.0035 }, fill: cRule });
    return;
  }

  if (b.type === 'caption') {
    const prefix = c.prefix ?? '图';
    const n = captionOrdinal(ctx.slide, b);
    const runs = [];
    if (prefix && n > 0) runs.push(run(`${prefix} ${n}  `, 26, { bold: true, color: cPrimary }));
    runs.push(run(compileTemplate(c.text, ctx), 26, { color: cMuted }));
    out.push({ kind: 'text', rect, anchor: 'ctr', paragraphs: [para(runs, 'ctr')] });
    return;
  }

  if (b.type === 'refs') {
    const paragraphs = [para([run(c.title || '参考文献', 26, { bold: true, color: cMuted })], 'l')];
    (Array.isArray(c.items) ? c.items : []).forEach((item, i) => {
      paragraphs.push(para([run(`[${i + 1}] ${item}`, 21, { color: cText })], 'l', { lineSpacingPct: 150, spaceBeforePt: 3 }));
    });
    out.push({ kind: 'text', rect, anchor: 't', paragraphs });
    out.push({ kind: 'rect', rect: { x: rect.x, y: rect.y, w: rect.w, h: 0.0035 }, fill: cRule });
    return;
  }

  if (b.type === 'image' || b.type === 'chart') {
    const asset = c.asset || c.src || '';
    const img = await rasterizeAsset(doc, asset, rasterCache);
    if (img) {
      out.push({ kind: 'image', rect, data: img.data, ext: img.ext, alt: c.alt || asset || b.type });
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
  const pageList = Array.isArray(opts.pages) ? opts.pages : slides.map((_, i) => i);
  pageList.forEach((pageIndex, k) => {
    const slide = slides[pageIndex];
    if (!slide) return;
    const page = document.createElement('div');
    page.className = 'print-page';
    const stage = document.createElement('div');
    stage.className = 'print-stage';
    const slideEl = document.createElement('div');
    slideEl.className = 'hb-slide';
    const ctx = { slideId: slide.id, pageIndex, total, slide, doc };
    for (const b of slide.blocks || []) renderBlock(slideEl, b, ctx);
    try { renderAnnotations(slideEl, doc, dataView); } catch (_) { /* 标注失败不阻塞导出 */ }
    stage.appendChild(slideEl);
    page.appendChild(stage);
    root.appendChild(page);
    if (opts.onProgress) opts.onProgress({ done: k + 1, count: pageList.length, page: pageIndex + 1 });
  });
  return root.querySelectorAll('.print-page').length;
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
