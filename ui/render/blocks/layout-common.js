// P6 版式件共用：归一化 rect 定位、占位符编译、可编辑文本框。
// 占位符：{page} 当前页（1 起）/ {total} 总页数 / {title} 文档标题。
// 编辑约定：inner.dataset.raw 保存原始文本（含占位符/引用标记），展示时写编译值；
// 双击编辑时 editor 先把 inner 还原为 raw，避免把「第 1 页」这类展示值写回模型。
// U7a：编译后的文本再过引用编译（[@key] → 上标 [n]，缺失 [?key] 红）。

import { paintCites, buildCitationIndex } from '../../references.js';
import { renderRunsInto, serializeRunsFromDom, normalizeRuns, hasRuns, runsToContent } from '../../runs.js';

export function applyRect(el, rect) {
  if (!rect) return;
  el.style.left = `${rect.x * 100}%`;
  el.style.top = `${rect.y * 100}%`;
  el.style.width = `${rect.w * 100}%`;
  el.style.height = `${rect.h * 100}%`;
}

export function compileTemplate(text, ctx = {}) {
  const page = Number(ctx?.pageIndex ?? 0) + 1;
  const total = Number(ctx?.total ?? ctx?.doc?.content?.slides?.length ?? 1);
  const title = String(ctx?.doc?.manifest?.title ?? '');
  return String(text ?? '')
    .replace(/\{page\}/g, String(page))
    .replace(/\{total\}/g, String(total))
    .replace(/\{title\}/g, title);
}

/** 构造可编辑文本框（textContent=编译值；data-raw=原始文本）。 */
export function makeInner(block, ctx, placeholder) {
  const inner = document.createElement('div');
  inner.className = 'hb-text-inner';
  inner.dataset.ph = placeholder || '双击编辑';
  inner.spellcheck = false;
  const raw = String(block.content?.text ?? '');
  inner.dataset.raw = raw;
  if (hasRuns(block.content)) {
    renderRunsInto(inner, normalizeRuns(block.content), ctx, { transform: (t) => compileTemplate(t, ctx) });
  } else {
    paintCites(inner, compileTemplate(raw, ctx), ctx?.citeIndex || buildCitationIndex(ctx?.doc));
  }
  return inner;
}

/** 提交文本编辑：写回 raw 到 content.text，并原地刷新为编译后的展示值。 */
export function commitInner(block, el, ctx) {
  const inner = el.querySelector('.hb-text-inner');
  if (!inner) return;
  if (hasRuns(block.content) || Boolean(inner.querySelector('.hb-run[data-run-m]'))) {
    const runs = serializeRunsFromDom(inner);
    block.content = runsToContent(block.content, runs);
    inner.dataset.raw = block.content.text;
    renderRunsInto(inner, normalizeRuns(block.content), ctx, { transform: (t) => compileTemplate(t, ctx) });
    return;
  }
  const raw = inner.textContent ?? '';
  block.content = block.content || {};
  block.content.text = raw;
  inner.dataset.raw = raw;
  paintCites(inner, compileTemplate(raw, ctx), ctx?.citeIndex || buildCitationIndex(ctx?.doc));
}
