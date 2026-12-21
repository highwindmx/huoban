// U3：表格块统一中间结构（table JSON）。
// 内置渲染器（数据源视图 + 选列/排序/行数上限）、脚本表格快照、静态表
// 三条路径都归一到 { title, columns:[{key,title,type}], rows:[{key:value}], total_rows, shown_rows, truncated }，
// 渲染、cell 标注与导出只消费这一结构（V4 §17.2）。

export function parseExtraJson(doc, name) {
  const bytes = doc?.extras?.[name];
  if (bytes === undefined || bytes === null) return null;
  try {
    const text = new TextDecoder('utf-8').decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

/** 读取某个数据源的数据视图（cache/<sourceId>.json；缺省回退任意缓存），跳过 cache/tables/ 快照。 */
export function readDataView(doc, sourceId) {
  const extras = doc?.extras || {};
  const names = Object.keys(extras);
  const prefer = sourceId ? `cache/${sourceId}.json` : '';
  const ordered = prefer && names.includes(prefer)
    ? [prefer, ...names.filter((n) => n !== prefer)]
    : names;
  for (const name of ordered) {
    if (!name.startsWith('cache/') || !name.endsWith('.json') || name.startsWith('cache/tables/')) continue;
    const j = parseExtraJson(doc, name);
    if (j && Array.isArray(j.columns) && Array.isArray(j.rows)) return j;
  }
  return null;
}

export function colKey(c) {
  if (typeof c === 'string') return c;
  if (c && typeof c === 'object') return String(c.key ?? c.name ?? c.title ?? '');
  return String(c ?? '');
}

function inferType(values) {
  let total = 0;
  let nums = 0;
  for (const v of values) {
    if (v === null || v === undefined || v === '') continue;
    total++;
    if (typeof v === 'number' || Number.isFinite(Number(v))) nums++;
  }
  return total > 0 && nums === total ? 'number' : 'text';
}

function normalizeColumns(cols, rowsObj) {
  const seen = new Set();
  const out = [];
  for (const c of cols || []) {
    const key = colKey(c);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const title = (c && typeof c === 'object' && (c.title ?? c.label)) || key;
    const explicit = c && typeof c === 'object' ? c.type : '';
    const type = explicit === 'number' || explicit === 'text' || explicit === 'date'
      ? explicit
      : inferType(rowsObj.map((r) => r[key]));
    out.push({ key, title: String(title), type });
  }
  return out;
}

function normStaticRows(rawRows, keys) {
  return (Array.isArray(rawRows) ? rawRows : []).map((r) => {
    const obj = {};
    if (Array.isArray(r)) keys.forEach((k, i) => { obj[k] = r[i] ?? ''; });
    else if (r && typeof r === 'object') keys.forEach((k) => { obj[k] = r[k] ?? ''; });
    return obj;
  });
}

function sortObjects(rows, sort) {
  if (!sort?.column) return rows;
  const dir = sort.order === 'desc' ? -1 : 1;
  const col = sort.column;
  return rows.slice().sort((a, b) => {
    const av = a[col];
    const bv = b[col];
    const an = Number(av);
    const bn = Number(bv);
    if (Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * dir;
    return String(av ?? '').localeCompare(String(bv ?? ''), 'zh-CN') * dir;
  });
}

function clampMaxRows(v, fallback = 20) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, 200);
}

/** 内置渲染器：数据源视图 → table JSON（选列 / 排序 / 行数上限）。 */
export function buildSourceTable(block, doc, viewOverride = null) {
  const c = block.content || {};
  const view = viewOverride || readDataView(doc, block.binding?.source || c.source_id);
  if (!view) return { table: null, error: '数据源尚未刷新：请先在「数据」窗格添加/刷新数据源' };
  const allCols = view.columns.map(colKey).filter(Boolean);
  const rowsObj = view.rows.map((r) => {
    const obj = {};
    allCols.forEach((k, i) => { obj[k] = Array.isArray(r) ? r[i] : r?.[k]; });
    return obj;
  });
  const wanted = Array.isArray(c.columns) && c.columns.length
    ? c.columns.map(colKey).filter((k) => allCols.includes(k))
    : allCols;
  const cols = wanted.length ? wanted : allCols;
  let rows = sortObjects(rowsObj, c.sort);
  const total = rows.length;
  const maxRows = clampMaxRows(c.max_rows, 20);
  const shown = rows.slice(0, maxRows);
  const columns = normalizeColumns(cols.map((k) => ({
    key: k, title: k, type: inferType(rowsObj.map((r) => r[k])),
  })), rowsObj);
  return {
    table: {
      title: c.title || '',
      columns,
      rows: shown.map((r) => { const o = {}; columns.forEach((cc) => { o[cc.key] = r[cc.key]; }); return o; }),
      total_rows: total,
      shown_rows: shown.length,
      truncated: total > shown.length,
    },
    error: '',
  };
}

/** 静态表（content.mode === 'static'）：columns + 内联 rows。 */
export function buildStaticTable(block) {
  const c = block.content || {};
  const rawCols = Array.isArray(c.columns) ? c.columns : [];
  const keys = rawCols.map(colKey).filter(Boolean);
  let rows = normStaticRows(c.rows, keys);
  rows = sortObjects(rows, c.sort);
  const total = rows.length;
  const maxRows = clampMaxRows(c.max_rows, 20);
  const shown = rows.slice(0, maxRows);
  const columns = normalizeColumns(rawCols.length ? rawCols : keys.map((k) => ({ key: k })), rows);
  return {
    table: {
      title: c.title || '',
      columns,
      rows: shown.map((r) => { const o = {}; columns.forEach((cc) => { o[cc.key] = r[cc.key] ?? ''; }); return o; }),
      total_rows: total,
      shown_rows: shown.length,
      truncated: total > shown.length,
    },
    error: '',
  };
}

/** 所有表格来源的统一入口：返回 { table, error }。 */
export function getTableData(block, doc, viewOverride = null) {
  const c = block.content || {};
  // #12：统一内容来源——script 来源优先（content.source.kind）
  const src = c.source && typeof c.source === 'object' ? c.source : null;
  if (src && src.kind === 'script') {
    const name = src.output || block.binding?.output || `cache/tables/${block.id}.json`;
    const j = parseExtraJson(doc, name);
    if (!j || !Array.isArray(j.columns) || !Array.isArray(j.rows)) {
      return { table: null, error: `脚本表格快照缺失：${name}（请点「刷新表格」运行脚本）` };
    }
    const rowsIn = j.rows.map((r) => {
      if (Array.isArray(r)) {
        const o = {};
        (j.columns || []).forEach((cc, i) => { o[colKey(cc)] = r[i] ?? ''; });
        return o;
      }
      return r && typeof r === 'object' ? r : {};
    });
    const columns = normalizeColumns(j.columns, rowsIn);
    const maxRows = clampMaxRows(c.max_rows, 20);
    const shown = rowsIn.slice(0, maxRows);
    return {
      table: {
        title: c.title || j.title || '',
        columns,
        rows: shown.map((r) => { const o = {}; columns.forEach((cc) => { o[cc.key] = r[cc.key]; }); return o; }),
        total_rows: rowsIn.length,
        shown_rows: shown.length,
        truncated: rowsIn.length > shown.length,
      },
      error: '',
    };
  }
  if (src && src.kind === 'data' && src.sourceId) {
    const view = viewOverride || readDataView(doc, src.sourceId);
    if (!view) return { table: null, error: '数据源尚未刷新：请先在「数据」窗格添加/刷新数据源' };
    return buildSourceTable(block, doc, view);
  }
  if (c.mode === 'static') return buildStaticTable(block);
  if (block.binding?.script) {
    const name = block.binding.output || `cache/tables/${block.id}.json`;
    const j = parseExtraJson(doc, name);
    if (!j || !Array.isArray(j.columns) || !Array.isArray(j.rows)) {
      return { table: null, error: `脚本表格快照缺失：${name}（请点「刷新表格」运行脚本）` };
    }
    const rowsIn = j.rows.map((r) => {
      if (Array.isArray(r)) {
        const o = {};
        (j.columns || []).forEach((cc, i) => { o[colKey(cc)] = r[i] ?? ''; });
        return o;
      }
      return r && typeof r === 'object' ? r : {};
    });
    const columns = normalizeColumns(j.columns, rowsIn);
    const maxRows = clampMaxRows(c.max_rows, 20);
    const shown = rowsIn.slice(0, maxRows);
    return {
      table: {
        title: c.title || j.title || '',
        columns,
        rows: shown.map((r) => { const o = {}; columns.forEach((cc) => { o[cc.key] = r[cc.key] ?? ''; }); return o; }),
        total_rows: rowsIn.length,
        shown_rows: shown.length,
        truncated: rowsIn.length > shown.length,
      },
      error: '',
    };
  }
  return buildSourceTable(block, doc, viewOverride);
}

export function formatCellValue(v, type) {
  if (v === null || v === undefined) return '';
  if (type === 'number') {
    const n = Number(v);
    if (Number.isFinite(n)) return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
  }
  return String(v);
}
