// P5 公式化标注层：按 annotations.rules 对当前 data_view 求值，在目标块上叠加几何。
// 数据刷新后 canvas.render() 重建块 DOM，本层随之重算 —— 标注是规则而非死坐标，天然跟随数据。
// 坐标映射：与 sidecar svg-native 布局一致（默认 1600×900，边距 70/30/50/60），
// 再从 SVG 像素换算到块内百分比（考虑 object-fit: contain 的留白）。

import { parse, evalNode, DslError } from '../dsl/parser.js';

const DEFAULT_SVG_W = 1600;
const DEFAULT_SVG_H = 900;
const PAD_L = 70;
const PAD_R = 30;
const PAD_T = 50;
const PAD_B = 60;

/**
 * 渲染当前页的标注层。
 * @returns {{applied:number, errors:Array<{ruleId:string,message:string}>}}
 */
export function renderAnnotations(slideEl, doc, dataView) {
  const result = { applied: 0, errors: [] };
  if (!slideEl) return result;
  slideEl.querySelectorAll('.hb-annot-layer').forEach((n) => n.remove());
  if (!doc || !dataView || !Array.isArray(dataView.rows)) return result;

  const rules = doc.annotations?.rules || [];
  const blocks = collectCurrentBlocks(slideEl);

  for (const rule of rules) {
    const block = blocks.get(rule.target);
    if (!block || !block.el) continue; // 目标块不在本页
    if (block.type !== 'chart') {
      result.errors.push({ ruleId: rule.id, message: '目前标注仅支持图表块（表格块在后续版本）' });
      continue;
    }
    let ast;
    try {
      ast = parse(rule.when);
    } catch (e) {
      result.errors.push({ ruleId: rule.id, message: `表达式错误：${e.message}` });
      continue;
    }
    try {
      result.applied += applyRuleToChart(block, rule, ast, doc, dataView);
    } catch (e) {
      const msg = e instanceof DslError ? e.message : String(e?.message || e);
      result.errors.push({ ruleId: rule.id, message: `求值失败：${msg}` });
    }
  }
  return result;
}

function collectCurrentBlocks(slideEl) {
  const map = new Map();
  slideEl.querySelectorAll('.hb-block').forEach((el) => {
    map.set(el.dataset.blockId, { el, type: el.dataset.blockType, id: el.dataset.blockId });
  });
  return map;
}

/** 读取 chart SVG 尺寸（优先从包内 SVG 的 viewBox 解析，失败回落默认 1600×900） */
function svgSize(doc, asset) {
  const bytes = doc?.extras?.[asset];
  if (bytes) {
    try {
      const text = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
      const m = /viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"/.exec(text);
      if (m) return { w: Number(m[1]), h: Number(m[2]) };
    } catch (_) { /* ignore */ }
  }
  return { w: DEFAULT_SVG_W, h: DEFAULT_SVG_H };
}

/** 构造数据集行（含图表列、x/label/y/value/i 别名） */
function buildDataset(blockDef, dataView) {
  const cols = dataView.columns || [];
  const labelCol = blockDef.content?.label_column || cols[0];
  const valueCol = blockDef.content?.value_column || cols[1] || cols[0];
  const li = cols.indexOf(labelCol);
  const vi = cols.indexOf(valueCol);
  const rows = [];
  for (let i = 0; i < dataView.rows.length; i++) {
    const raw = dataView.rows[i];
    const obj = { i };
    cols.forEach((c, ci) => { obj[c] = raw[ci]; });
    const label = li >= 0 ? String(raw[li]) : String(i + 1);
    const num = vi >= 0 ? Number(raw[vi]) : NaN;
    const value = Number.isFinite(num) ? num : 0;
    obj.label = label;
    obj.x = label;
    obj.y = value;
    obj.value = value;
    rows.push(obj);
  }
  return { rows, labelCol, valueCol };
}

/** 与 sidecar svg-native 一致的数据点像素坐标 */
function computePoints(rows, chartType, svgW, svgH) {
  const values = rows.map((r) => r.y);
  const n = Math.max(values.length, 1);
  const cw = svgW - PAD_L - PAD_R;
  const ch = svgH - PAD_T - PAD_B;
  const pts = [];
  if ((chartType || 'bar').toLowerCase() === 'line') {
    let vmax = values.length ? Math.max(...values) : 1;
    let vmin = values.length ? Math.min(...values) : 0;
    if (vmax === vmin) { vmax += 1; vmin -= 1; }
    const span = vmax - vmin;
    for (let i = 0; i < n; i++) {
      const x = PAD_L + (i * cw / Math.max(n - 1, 1));
      const y = PAD_T + ch - ((values[i] - vmin) / span) * ch;
      pts.push({ x, y });
    }
    return pts;
  }
  // bar
  const vmax = values.length && Math.max(...values) > 0 ? Math.max(...values) : 1;
  const vmin = values.length ? Math.min(0, Math.min(...values)) : 0;
  const span = vmax > vmin ? vmax - vmin : 1;
  const slot = cw / n;
  for (let i = 0; i < n; i++) {
    const x = PAD_L + i * slot + slot / 2;
    const y = PAD_T + ch - ((values[i] - vmin) / span) * ch;
    pts.push({ x, y });
  }
  return pts;
}

/** SVG 像素 → 块内百分比（考虑 object-fit: contain 留白；块逻辑基准 1920×1080） */
function svgToBlockPct(rect, svgW, svgH, x, y) {
  const boxAspect = (rect.w * 1920) / (rect.h * 1080);
  const imgAspect = svgW / svgH;
  if (boxAspect > imgAspect) {
    // 块更宽：图按高度占满，左右留白
    const dispW = imgAspect / boxAspect;
    const offX = (1 - dispW) / 2;
    return { left: (offX + (x / svgW) * dispW) * 100, top: (y / svgH) * 100 };
  }
  const dispH = boxAspect / imgAspect;
  const offY = (1 - dispH) / 2;
  return { left: (x / svgW) * 100, top: (offY + (y / svgH) * dispH) * 100 };
}

function applyRuleToChart(hit, rule, ast, doc, dataView) {
  // 找到块定义（按 include 该块的 slide 查找）
  const pageIdx = doc.content.slides.findIndex((sl) => sl.blocks?.some((b) => b.id === rule.target));
  const blockDef = pageIdx >= 0 ? doc.content.slides[pageIdx].blocks.find((b) => b.id === rule.target) : null;
  if (!blockDef) return 0;

  const { rows } = buildDataset(blockDef, dataView);
  const dataset = rows;
  const metricColumn = 'y';
  const svg = svgSize(doc, blockDef.content?.asset);
  const pts = computePoints(rows, blockDef.content?.chart_type, svg.w, svg.h);
  const scope = rule.scope || 'point';
  const action = rule.do || {};
  const kind = action.kind || 'marker';

  const layer = ensureLayer(hit.el);
  let applied = 0;

  if (scope === 'point' || scope === 'cell') {
    // cell 作用域在图表上等价于逐数据点；表格块的 cell 高亮留待表格块实现
    for (let i = 0; i < rows.length; i++) {
      const ctx = { row: rows[i], dataset, metricColumn };
      let matched = false;
      try {
        matched = Boolean(evalNode(ast, ctx));
      } catch (e) {
        throw e; // 交给外层统一记为该规则异常
      }
      if (!matched) continue;
      const p = svgToBlockPct(blockDef.rect, svg.w, svg.h, pts[i].x, pts[i].y);
      layer.appendChild(buildAnnotationEl(kind, action, p, rows[i]));
      applied++;
    }
    return applied;
  }

  // series / whole：整份数据求值一次
  const ctx = { row: {}, dataset, metricColumn };
  if (Boolean(evalNode(ast, ctx))) {
    const badge = document.createElement('div');
    badge.className = 'hb-annot hb-annot-badge';
    badge.textContent = action.label || rule.note || '标注';
    if (action.fill) { badge.style.background = action.fill; }
    layer.appendChild(badge);
    applied++;
  }
  return applied;
}

function ensureLayer(blockEl) {
  let layer = blockEl.querySelector(':scope > .hb-annot-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'hb-annot-layer';
    blockEl.appendChild(layer);
  }
  return layer;
}

function buildAnnotationEl(kind, action, pct, row) {
  const el = document.createElement('div');
  el.className = `hb-annot hb-annot-${kind}`;
  el.style.left = `${pct.left.toFixed(3)}%`;
  el.style.top = `${pct.top.toFixed(3)}%`;
  const label = action.label || action.note || '';

  if (kind === 'highlight') {
    el.classList.add('hb-annot-highlight');
    el.style.background = action.fill || '#FFD166';
    el.title = label || `高亮: ${row.label}`;
    return el;
  }
  if (kind === 'label') {
    el.classList.add('hb-annot-pill');
    el.textContent = label || String(row.y);
    if (action.fill) el.style.background = action.fill;
    return el;
  }
  // marker（默认）：箭头 + 标签
  const arrow = document.createElement('span');
  arrow.className = 'hb-annot-arrow';
  arrow.textContent = action.shape === 'dot' ? '●' : '▼';
  if (action.fill) arrow.style.color = action.fill;
  el.appendChild(arrow);
  if (label) {
    const text = document.createElement('span');
    text.className = 'hb-annot-label';
    text.textContent = label;
    if (action.fill) text.style.background = action.fill;
    el.appendChild(text);
  }
  return el;
}
