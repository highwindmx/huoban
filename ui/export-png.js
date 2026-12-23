// U5 PNG 导出：把单页 1920×1080 画布（含主题与标注）经 SVG foreignObject 栅格化为 PNG base64。
// 不引入三方依赖；与 PDF 打印视图共用块渲染器与标注层。

import { docThemeVars } from './theme.js';
import { buildCitationIndex } from './references.js';
import { embeddedFontVars } from './font-embed.js';
import { renderInkLayer } from './ink.js';

let cachedCss = null;

function collectCssText() {
  if (cachedCss !== null) return cachedCss;
  const parts = [];
  for (const sheet of Array.from(document.styleSheets || [])) {
    try {
      for (const rule of Array.from(sheet.cssRules || [])) parts.push(rule.cssText);
    } catch (_) { /* 跨域样式表忽略 */ }
  }
  cachedCss = parts.join('\n').replace(/\]\]>/g, '');
  return cachedCss;
}

/** 单页 → PNG base64（不含 data:image/png;base64, 前缀）。 */
export async function renderSlidePng(doc, dataView, pageIndex, scale, renderBlock, renderAnnotations) {
  const slides = doc?.content?.slides || [];
  const total = slides.length;
  const slide = slides[pageIndex];
  if (!slide) throw new Error(`页码越界：${pageIndex + 1}`);

  const wrap = document.createElement('div');
  wrap.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
  wrap.setAttribute('style', `width:1920px;height:1080px;position:relative;overflow:hidden;background-color:var(--doc-bg,#FFF);background-image:var(--doc-bg-image,none);background-size:var(--doc-bg-size,auto);background-position:var(--doc-bg-position,center);background-repeat:var(--doc-bg-repeat,no-repeat);${docThemeVars(doc)}`);
  const stage = document.createElement('div');
  stage.className = 'hb-slide';
  stage.setAttribute('style', 'position:relative;width:1920px;height:1080px;overflow:hidden;');
  const ctx = { slideId: slide.id, pageIndex, total, slide, doc, dataView, citeIndex: buildCitationIndex(doc) };
  for (const b of slide.blocks || []) renderBlock(stage, b, ctx);
  try { renderAnnotations(stage, doc, dataView); } catch (_) { /* 标注失败不阻塞 PNG */ }
  try { renderInkLayer(stage, doc, slide); } catch (_) { /* 笔迹失败不阻塞 PNG */ }
  wrap.appendChild(stage);

  const xhtml = new XMLSerializer().serializeToString(wrap);
  // #15：嵌入字体子集随 PNG 导出注入（foreignObject 内需自带 @font-face）
  const fontCss = embeddedFontVars(doc);
  const styleXml = `<style xmlns="http://www.w3.org/1999/xhtml"><![CDATA[${collectCssText()}\n${fontCss}]]></style>`;
  const openEnd = xhtml.indexOf('>');
  const xhtmlStyled = xhtml.slice(0, openEnd + 1) + styleXml + xhtml.slice(openEnd + 1);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${1920 * scale}" height="${1080 * scale}">`
    + `<foreignObject x="0" y="0" width="1920" height="1080">${xhtmlStyled}</foreignObject></svg>`;

  const img = new Image();
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = () => reject(new Error('PNG 栅格化失败（浏览器无法解析 SVG foreignObject）'));
    img.src = url;
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(1920 * scale);
  canvas.height = Math.round(1080 * scale);
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) throw new Error('无法创建 Canvas 2D 上下文');
  ctx2d.drawImage(img, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/png');
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}
