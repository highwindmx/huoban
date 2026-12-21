// P5 公式化标注层：按 annotations.rules 对当前 data_view 求值，在目标块上叠加几何。
// 数据刷新后 canvas.render() 重建块 DOM，本层随之重算 —— 标注是规则而非死坐标，天然跟随数据。
// 坐标映射：与 sidecar svg-native 布局一致（默认 1600×900，边距 70/30/50/60），
// 再从 SVG 像素换算到块内百分比（考虑 object-fit: contain 的留白）。
// v0.0.3 扩展：rule.apply ∈ data|text|image（缺省 data，旧包零迁移）。
//   - data：原 chart/table 数据求值规则（DSL）
//   - text：match 通配符/正则匹配文字块 content.text → 套用命名样式 class
//   - image：match 匹配图片块属性（alt/asset/src）→ 施加变换（rotate/flip/scale/fit）

import { parse, evalNode, DslError } from '../dsl/parser.js';
import { getTableData } from '../table-model.js';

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
  const result = { applied: 0, errors: [], hits: {} };
  if (!slideEl) return result;
  slideEl.querySelectorAll('.hb-annot-layer').forEach((n) => n.remove());
  clearTableMarks(slideEl);
  clearRichMarks(slideEl); // v0.0.3：清理上轮文字样式 class / 图片变换，避免规则改条件后残留
  if (!doc) return result;
  const hasView = !!dataView && Array.isArray(dataView.rows);

  const rules = doc.annotations?.rules || [];
  const blocks = collectCurrentBlocks(slideEl);

  // V5.1 R34：数组顺序 = 从上到下，上方规则优先（覆盖下方）
  // 由列表底部向上依次应用，上方规则最后应用从而覆盖下方冲突属性
  for (let ri = rules.length - 1; ri >= 0; ri--) {
    const rule = rules[ri];
    if (rule.enabled === false) continue; // U3：停用的规则跳过求值
    const block = blocks.get(rule.target);
    if (!block || !block.el) continue; // 目标块不在本页
    const apply = rule.apply || 'data';
    try {
      let applied = 0;
      if (apply === 'text' || apply === 'image') {
        // 文字 / 图片块规则：match 匹配 → 套样式 / 施加变换
        const pageIdx = doc.content.slides.findIndex((sl) => (sl.blocks || []).some((b) => b.id === rule.target));
        const blockDef = pageIdx >= 0 ? doc.content.slides[pageIdx].blocks.find((b) => b.id === rule.target) : null;
        if (!blockDef) continue;
        applied = apply === 'text'
          ? applyRuleToText(block, blockDef, rule)
          : applyRuleToImage(block, blockDef, rule);
      } else {
        // data 规则：原 chart/table 数据求值
        if (block.type !== 'chart' && block.type !== 'table') {
          result.errors.push({ ruleId: rule.id, message: `目标块 ${rule.target} 类型 ${block.type} 暂不支持标注` });
          continue;
        }
        if (block.type === 'chart' && !hasView) continue;
        let ast;
        try {
          ast = parse(rule.when);
        } catch (e) {
          result.errors.push({ ruleId: rule.id, message: `表达式错误：${e.message}` });
          continue;
        }
        if (block.type === 'table') {
          const pageIdx = doc.content.slides.findIndex((sl) => (sl.blocks || []).some((b) => b.id === rule.target));
          const blockDef = pageIdx >= 0 ? doc.content.slides[pageIdx].blocks.find((b) => b.id === rule.target) : null;
          if (!blockDef) continue;
          applied = applyRuleToTable(block, blockDef, rule, ast, doc, dataView);
        } else {
          applied = applyRuleToChart(block, rule, ast, doc, dataView);
        }
      }
      result.applied += applied;
      result.hits[rule.id] = (result.hits[rule.id] || 0) + applied;
    } catch (e) {
      const msg = e instanceof DslError ? e.message : String(e?.message || e);
      result.errors.push({ ruleId: rule.id, message: `求值失败：${msg}` });
    }
  }
  return result;
}

function clearTableMarks(slideEl) {
  slideEl.querySelectorAll('.hb-table td.hb-cell-hl').forEach((td) => {
    td.classList.remove('hb-cell-hl');
    td.style.removeProperty('--cell-fill');
  });
  slideEl.querySelectorAll('.hb-table .hb-cell-tag').forEach((n) => n.remove());
}

/** v0.0.3：清理文字块样式 class + 图片块变换，供规则重算时还原初始态。 */
function clearRichMarks(slideEl) {
  slideEl.querySelectorAll('.hb-text-inner.hb-ann-text').forEach((inner) => {
    const styleClasses = Array.from(inner.classList).filter((c) => c.startsWith('hb-ann-style-'));
    styleClasses.forEach((c) => inner.classList.remove(c));
    inner.classList.remove('hb-ann-text');
  });
  slideEl.querySelectorAll('.hb-block-image.hb-ann-image').forEach((block) => {
    block.classList.remove('hb-ann-image');
    const img = block.querySelector('.hb-img');
    if (img) { img.style.removeProperty('transform'); img.style.removeProperty('object-fit'); }
  });
}

function hexToRgba(hex, alpha) {
  const s = String(hex || '').trim().replace('#', '');
  const h = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return `rgba(255, 209, 102, ${alpha})`;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function applyTableCell(td, kind, action) {
  if (!td) return;
  const fill = action.fill ? hexToRgba(action.fill, 0.34) : '';
  if (kind === 'highlight' || kind === 'marker') {
    td.classList.add('hb-cell-hl');
    if (fill) td.style.setProperty('--cell-fill', fill);
  }
  if (kind === 'label' || kind === 'marker') {
    const old = td.querySelector('.hb-cell-tag');
    if (old) old.remove();
    const tag = document.createElement('span');
    tag.className = 'hb-cell-tag';
    if (kind === 'marker') {
      tag.textContent = action.label ? `▲ ${action.label}` : '●';
      tag.title = action.label || '标注命中';
    } else {
      tag.textContent = action.label || '';
      if (!tag.textContent) return;
    }
    if (action.fill && kind === 'label') tag.style.background = action.fill;
    td.appendChild(tag);
  }
}

/** U3：表格块 cell 标注（highlight 填色 / label 文字标签 / marker 降级为高亮+角标）。 */
function applyRuleToTable(hit, blockDef, rule, ast, doc, dataView) {
  const { table, error } = getTableData(blockDef, doc, dataView);
  if (!table || !hit.el) return 0;
  const action = rule.do || {};
  const kind = action.kind || 'highlight';
  const scope = rule.scope || 'cell';
  let applied = 0;
  let evaluated = 0;
  let firstErr = null;

  if (scope === 'cell' || scope === 'point') {
    const tds = new Map();
    hit.el.querySelectorAll('.hb-table td[data-col]').forEach((td) => {
      tds.set(`${td.dataset.rowIndex}:${td.dataset.col}`, td);
    });
    const rows = table.rows.map((r, i) => {
      const o = {};
      table.columns.forEach((c) => {
        const raw = r[c.key];
        o[c.key] = c.type === 'number' && raw !== '' && raw != null ? Number(raw) : raw;
      });
      return o;
    });
    for (let i = 0; i < table.rows.length; i++) {
      const baseRow = rows[i];
      for (const c of table.columns) {
        const raw = table.rows[i][c.key];
        const value = c.type === 'number' && raw !== '' && raw != null && Number.isFinite(Number(raw)) ? Number(raw) : raw;
        const rowCtx = { ...baseRow, value, col: c.key, row_index: i };
        const ctx = { row: rowCtx, dataset: rows, metricColumn: 'value' };
        let matched = false;
        try {
          matched = Boolean(evalNode(ast, ctx));
          evaluated++;
        } catch (e) {
          // 单元格值类型不参与比较（如文本列遇到 `value > 400`）按不命中跳过；
          // 若所有单元格都求值异常（例如表达式引用了不存在的字段）则整体报错。
          if (!firstErr) firstErr = e;
          continue;
        }
        if (!matched) continue;
        const td = tds.get(`${i}:${c.key}`) || hit.el.querySelector(`.hb-table td[data-col="${cssEscape(c.key)}"][data-row-index="${i}"]`);
        applyTableCell(td, kind, action);
        applied++;
      }
    }
    if (evaluated === 0 && firstErr) throw firstErr;
    return applied;
  }

  // series / whole：整表求值一次 → 全表高亮或角标
  const ctx = { row: {}, dataset: table.rows, metricColumn: 'value' };
  if (!Boolean(evalNode(ast, ctx))) return 0;
  const cells = hit.el.querySelectorAll('.hb-table td[data-col]');
  if (kind === 'label') {
    const layer = ensureLayer(hit.el);
    const badge = document.createElement('div');
    badge.className = 'hb-annot hb-annot-badge';
    badge.textContent = action.label || '标注';
    layer.appendChild(badge);
    return 1;
  }
  cells.forEach((td) => applyTableCell(td, kind, action));
  return cells.length;
}

function cssEscape(v) {
  return String(v).replace(/["\\]/g, '\\$&');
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

// ---------- v0.0.3：文字块 / 图片块规则 ----------

/** 把 match.pattern 编译为 RegExp；mode=regex 原样，否则按通配符（* → .*，? → .）转义。 */
function compileMatch(match) {
  const mode = (match?.mode || 'wildcard').toLowerCase();
  const src = String(match?.pattern ?? '');
  if (!src) return null;
  if (mode === 'regex') {
    try { return new RegExp(src); } catch (e) { throw new DslError(`正则无效：${e.message}`); }
  }
  // wildcard：逐字符转义正则元字符，仅 * / ? 放行
  let out = '';
  for (const ch of src) {
    if (ch === '*') out += '.*';
    else if (ch === '?') out += '.';
    else out += /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
  }
  return new RegExp(out);
}

/** 文字块：按 content.text 匹配 → 套用命名样式 class（不写回模型，纯渲染层）。 */
function applyRuleToText(hit, blockDef, rule) {
  const inner = hit.el.querySelector('.hb-text-inner');
  if (!inner) return 0;
  const re = compileMatch(rule.match);
  if (!re) return 0;
  const text = String(blockDef.content?.text ?? inner.textContent ?? '');
  if (!re.test(text)) return 0;
  const action = rule.do || {};
  const style = String(action.style || 'note');
  // 白名单：只接受 styles.js 中的 text 类预设 id，避免注入任意 class
  const allowed = new Set(['title', 'subtitle', 'body', 'note', 'quote', 'caption']);
  const cls = allowed.has(style) ? `hb-ann-style-${style}` : 'hb-ann-style-note';
  inner.classList.add('hb-ann-text');
  inner.classList.add(cls);
  const layer = ensureLayer(hit.el);
  if (action.label) {
    const badge = document.createElement('div');
    badge.className = 'hb-annot hb-annot-badge';
    badge.textContent = action.label;
    if (action.fill) badge.style.background = action.fill;
    layer.appendChild(badge);
  }
  return 1;
}

/** 图片块：按属性匹配 → 施加变换（写 hit.el 的 data 属性 + class，由 CSS 呈现）。 */
function applyRuleToImage(hit, blockDef, rule) {
  const img = hit.el.querySelector('.hb-img');
  if (!img) return 0;
  const re = compileMatch(rule.match);
  if (re) {
    const field = String(rule.match?.field || 'alt');
    const value = field === 'asset' ? String(blockDef.content?.asset || '')
      : field === 'src' ? String(blockDef.content?.src || '')
      : String(blockDef.content?.alt || img.alt || '');
    if (!re.test(value)) return 0;
  }
  const t = rule.do?.transform || {};
  const transforms = [];
  if (t.rotate) transforms.push(`rotate(${Number(t.rotate) || 0}deg)`);
  if (t.flip_h) transforms.push('scaleX(-1)');
  if (t.flip_v) transforms.push('scaleY(-1)');
  if (t.scale && Number(t.scale) !== 1) transforms.push(`scale(${Number(t.scale)})`);
  if (transforms.length) {
    img.style.transform = (img.style.transform || '') + ' ' + transforms.join(' ');
  }
  if (t.auto_fit) {
    img.style.objectFit = 'contain';
  }
  hit.el.classList.add('hb-ann-image');
  return 1;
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
