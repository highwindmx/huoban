// U3 表格块渲染：只消费 table-model 产出的统一 table JSON。
// 三种来源：内置渲染（数据源视图 + 选列/排序/限行）、脚本表格（cache/tables/<id>.json 快照）、静态表。
import { getTableData, formatCellValue } from '../../table-model.js';
import { paintCites, buildCitationIndex } from '../../references.js';

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-table';
  const c = block.content || {};
  const doc = ctx?.doc;

  const citeIdxForTable = () => ctx?.citeIndex || buildCitationIndex(ctx?.doc);
  const { table, error } = getTableData(block, doc);
  if (!table) {
    if (c.title) {
      const t = document.createElement('div');
      t.className = 'hb-table-title';
      paintCites(t, c.title, citeIdxForTable());
      el.appendChild(t);
    }
    const box = document.createElement('div');
    box.className = 'hb-table-empty';
    box.textContent = error || '表格暂无数据';
    el.appendChild(box);
    return el;
  }

  const hasStaleError = !!block._tableError;
  if (hasStaleError) {
    const bar = document.createElement('div');
    bar.className = 'hb-table-err-bar';
    bar.textContent = `脚本出错，显示上次结果：${block._tableError}`;
    el.appendChild(bar);
  }

  if (table.title) {
    const t = document.createElement('div');
    t.className = 'hb-table-title';
    paintCites(t, table.title, citeIdxForTable());
    el.appendChild(t);
  }

  const wrap = document.createElement('div');
  wrap.className = 'hb-table-wrap';
  const tbl = document.createElement('table');
  tbl.className = 'hb-table';
  const density = ['compact', 'normal', 'loose'].includes(c.density) ? c.density : 'normal';
  tbl.classList.add(`density-${density}`);
  if (c.zebra !== false) tbl.classList.add('zebra');

  if (c.show_header !== false) {
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');
    for (const col of table.columns) {
      const th = document.createElement('th');
      th.textContent = col.title ?? col.key;
      th.dataset.col = col.key;
      if (col.type === 'number') th.classList.add('num');
      tr.appendChild(th);
    }
    thead.appendChild(tr);
    tbl.appendChild(thead);
  }

  // V5 W5：静态表 / 内嵌数据表可直接编辑单元格（无排序、未截断、未只读、未绑定脚本）
  const srcId = block.binding?.source || c.source_id || '';
  const src = (doc?.sources?.sources || []).find((s) => s.id === srcId);
  const inlineSrc = Boolean(src && src.type === 'inline');
  const editable = c.readonly !== true && !block.binding?.script && !c.sort?.column
    && !(table.total_rows > table.rows.length) && (c.mode === 'static' || inlineSrc);

  const tbody = document.createElement('tbody');
  table.rows.forEach((row, ri) => {
    const tr = document.createElement('tr');
    for (const col of table.columns) {
      const td = document.createElement('td');
      const val = row[col.key];
      td.textContent = formatCellValue(val, col.type);
      td.dataset.col = col.key;
      td.dataset.rowIndex = String(ri);
      if (col.type === 'number') td.classList.add('num');
      if (editable) {
        td.classList.add('hb-cell-edit');
        td.contentEditable = 'true';
        td.spellcheck = false;
        td.title = '双击编辑';
      }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  });
  tbl.appendChild(tbody);
  wrap.appendChild(tbl);
  el.appendChild(wrap);

  const total = table.total_rows ?? table.rows.length;
  if (total > table.rows.length) {
    const foot = document.createElement('div');
    foot.className = 'hb-table-foot';
    foot.textContent = `共 ${total} 行，仅展示前 ${table.rows.length} 行`;
    el.appendChild(foot);
  }
  return el;
}
