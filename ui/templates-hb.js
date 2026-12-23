// U4 内置模板中心（V4 §9.2）：4 套开箱即用的 .hb 兼容文档。
// 每套模板自带冻结数据快照（cache/src1.json）与预渲染 SVG 图表，
// sources[0].path 为空、watch=false，点击卡片即实例化为内存新文档（首次保存弹另存为）。
// 数据窗格「重新定位」可把冻结源接到用户自己的 CSV，图表与表格随之刷新。

import { themeById } from './theme.js';

const enc = (s) => new TextEncoder().encode(s);
const json = (o) => enc(JSON.stringify(o, null, 2));
const rect = (x, y, w, h) => ({ x, y, w, h });
const blk = (id, type, layer, r, content, binding) =>
  ({ id, type, layer, rect: r, ...(binding ? { binding } : {}), content });

function esc(s) {
  return String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}

/** 与 sidecar svg-native 同款几何（1600×900，pad 70/30/50/60），保证标注坐标对齐。 */
function svgChart(columns, rows, spec, color, title) {
  const W = 1600, H = 900, padL = 70, padR = 30, padT = 50, padB = 60;
  const cw = W - padL - padR, ch = H - padT - padB;
  const li = columns.indexOf(spec.label_column);
  const vi = columns.indexOf(spec.value_column);
  if (li < 0 || vi < 0) return enc('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"/>');
  const labels = rows.map((r) => String(r[li] ?? ''));
  const values = rows.map((r) => Number(r[vi]) || 0);
  const n = Math.max(values.length, 1);
  const vmax = spec.type === 'line' ? Math.max(...values, 1) : Math.max(...values, 1);
  const vmin = spec.type === 'line' ? Math.min(...values, 0) : Math.min(0, ...values);
  const span = vmax - vmin || 1;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    '<rect width="100%" height="100%" fill="#fff"/>',
    `<text x="${W / 2}" y="30" font-size="26" font-family="sans-serif" text-anchor="middle" fill="#24292F">${esc(title)}</text>`];
  if (spec.type === 'line') {
    const pts = values.map((v, i) => [padL + i * cw / Math.max(n - 1, 1), padT + ch - (v - vmin) / span * ch]);
    out.push(`<line x1="${padL}" y1="${padT + ch}" x2="${W - padR}" y2="${padT + ch}" stroke="#8C959F"/>`);
    if (pts.length > 1) out.push(`<polyline points="${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="3"/>`);
    pts.forEach(([x, y], i) => {
      out.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${color}"/>`);
      out.push(`<text x="${x.toFixed(1)}" y="${H - 24}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#57606A">${esc(labels[i])}</text>`);
      out.push(`<text x="${x.toFixed(1)}" y="${(y - 14).toFixed(1)}" font-size="16" font-family="sans-serif" text-anchor="middle" fill="#24292F">${esc(values[i])}</text>`);
    });
  } else {
    const slot = cw / n, bw = slot * 0.6;
    const zeroY = padT + ch - (0 - vmin) / span * ch;
    out.push(`<line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}" stroke="#8C959F"/>`);
    values.forEach((v, i) => {
      const x = padL + i * slot + (slot - bw) / 2;
      const bh = Math.abs(v) / span * ch;
      const y = v >= 0 ? padT + ch - (v - vmin) / span * ch : zeroY;
      const ty = v >= 0 ? y - 8 : y + bh + 22;
      out.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${color}"/>`);
      out.push(`<text x="${(x + bw / 2).toFixed(1)}" y="${ty.toFixed(1)}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#24292F">${esc(v)}</text>`);
      out.push(`<text x="${(x + bw / 2).toFixed(1)}" y="${H - 24}" font-size="18" font-family="sans-serif" text-anchor="middle" fill="#57606A">${esc(labels[i])}</text>`);
    });
  }
  out.push('</svg>');
  return enc(out.join(''));
}

function chrome(pid, header, footer) {
  return [
    blk(`${pid}-hd`, 'header', 'layout', rect(0.05, 0.018, 0.9, 0.048), { text: header, show_page: true }),
    blk(`${pid}-ft`, 'footer', 'layout', rect(0.05, 0.925, 0.9, 0.045), { text: footer }),
  ];
}
function titleBlk(pid, text, style = 'h1', y = 0.085) {
  return blk(`${pid}-t`, 'text', 'layout', rect(0.05, y, 0.9, style === 'h1' ? 0.09 : 0.07), { text, style });
}
function bodyBlk(pid, text, x, y, w, h, style = 'body') {
  return blk(`${pid}-b`, 'text', 'layout', rect(x, y, w, h), { text, style });
}
function chartBlk(pid, asset, y, h, spec) {
  return blk(`${pid}-c`, 'chart', 'data', rect(0.07, y, 0.86, h),
    { asset, chart_type: spec.type, label_column: spec.label_column, value_column: spec.value_column },
    { source: 'src1', refresh: 'watch' });
}
function tableBlk(pid, y, h, caption, columns, sort = null) {
  return blk(`${pid}-tbl`, 'table', 'data', rect(0.06, y, 0.88, h),
    { mode: 'source', source: 'src1', columns, ...(sort ? { sort } : {}), show_header: true, zebra: true, density: 'normal', title: caption },
    { source: 'src1', refresh: 'watch' });
}
function captionBlk(pid, text, y = 0.755) {
  return blk(`${pid}-cap`, 'caption', 'layout', rect(0.07, y, 0.86, 0.05), { text, prefix: '图', number: true });
}
function rule(id, target, when, kind, extra = {}, note = '') {
  return { id, target, scope: 'point', when, do: { kind, ...extra }, note };
}

function mkDoc(cfg) {
  const now = new Date().toISOString();
  const th = themeById(cfg.theme);
  const uid = `${cfg.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const extras = {
    'cache/src1.json': json({ source_id: 'src1', columns: cfg.columns, rows: cfg.rows, row_count: cfg.rows.length }),
  };
  for (const [asset, spec] of Object.entries(cfg.charts || {})) {
    extras[asset] = svgChart(cfg.columns, cfg.rows, spec, th.palette.primary, spec.title || cfg.title);
  }
  return {
    manifest: {
      format: 'hb', format_version: 1, doc_id: uid, title: cfg.title,
      canvas: 'slide-16x9', cache_format: 'json',
      created_at: now, updated_at: now, app_version: '0.0.4',
    },
    content: { slides: cfg.slides },
    annotations: { rules: cfg.rules || [] },
    sources: {
      sources: [{
        id: 'src1', name: cfg.sourceName, type: 'csv', path: '', encoding: 'utf-8-sig',
        checksum_sha256: '', watch: false, last_loaded: now, cache: 'cache/src1.json',
      }],
    },
    layout: {
      theme: { id: th.id },
      font: { family: th.title_font === 'serif' ? 'serif' : 'system-ui', h1: 48, body: 24 },
      grid: { cols: 12, gap: 0.02 },
      colors: { primary: th.palette.primary, text: th.palette.text },
      header: { text: cfg.header, show_page: true },
      footer: { text: cfg.footer },
    },
    extras,
  };
}

const BUILDERS = {
  'sales-weekly': () => {
    const header = '销售周报 · {title}', footer = '销售周报 · 第 {page} / {total} 页';
    const c = 'assets/chart1.svg';
    return mkDoc({
      id: 'sales-weekly', title: '销售周报', theme: 'paper-ink', sourceName: '本周销售（冻结）',
      header, footer,
      columns: ['region', 'revenue', 'orders', 'growth_rate'],
      rows: [['华东', '428', '1260', '12.4'], ['华北', '356', '1040', '8.1'], ['华南', '312', '980', '6.7'],
        ['西南', '198', '620', '4.2'], ['东北', '124', '410', '-1.5'], ['西北', '96', '310', '2.3']],
      charts: { [c]: { type: 'bar', label_column: 'region', value_column: 'revenue', title: '各区域营收（万元）' } },
      slides: [
        { id: 's1', name: '本周概览', notes: '本周总营收居首的是华东，重点关注高点区域。', blocks: [
          ...chrome('s1', header, footer),
          titleBlk('s1', '本周区域营收概览'),
          chartBlk('s1', c, 0.19, 0.54, { type: 'bar', label_column: 'region', value_column: 'revenue' }),
          captionBlk('s1', '各区域营收（单位：万元）', 0.755),
        ] },
        { id: 's2', name: '明细表格', notes: '表格随数据源刷新，可直接替换成本周 CSV。', blocks: [
          ...chrome('s2', header, footer),
          titleBlk('s2', '区域销售明细'),
          tableBlk('s2', 0.2, 0.62, '各区域营收与订单明细', ['region', 'revenue', 'orders'], { column: 'revenue', order: 'desc' }),
        ] },
        { id: 's3', name: '结论与计划', notes: '', blocks: [
          ...chrome('s3', header, footer),
          titleBlk('s3', '结论与下周计划'),
          bodyBlk('s3', '结论\n· 华东、华北、华南合计贡献超过七成营收\n· 东北出现负增长，需要跟进渠道与库存', 0.07, 0.22, 0.86, 0.26, 'h2'),
          bodyBlk('s3', '下周计划\n1. 复核高增长区域的备货与投放\n2. 与东北区负责人对齐促销节奏\n3. 在数据窗格替换为本周实际 CSV 后重新演示', 0.07, 0.52, 0.86, 0.28, 'body'),
        ] },
      ],
      rules: [
        rule('r1', 's1-c', 'y == max(y)', 'marker', { shape: 'arrow', label: '峰值', fill: '#CF222E' }, '营收最高区域'),
        rule('r2', 's1-c', 'y > 300', 'highlight', { fill: '#FFD166' }, '营收超过 300 万元'),
        rule('r3', 's2-tbl', 'revenue > 300', 'highlight', { fill: '#FFD166' }, '高营收单元格'),
      ],
    });
  },
  'quarter-review': () => {
    const header = '季度复盘 · {title}', footer = '季度复盘 · 第 {page} / {total} 页';
    const c1 = 'assets/trend.svg', c2 = 'assets/growth.svg';
    return mkDoc({
      id: 'quarter-review', title: '季度复盘', theme: 'brief-blue', sourceName: '季度经营（冻结）',
      header, footer,
      columns: ['quarter', 'revenue', 'target', 'growth'],
      rows: [['Q1', '980', '950', '6.2'], ['Q2', '1120', '1050', '9.8'], ['Q3', '1260', '1200', '11.4'], ['Q4', '1410', '1300', '14.1']],
      charts: {
        [c1]: { type: 'line', label_column: 'quarter', value_column: 'revenue', title: '季度营收趋势（万元）' },
        [c2]: { type: 'bar', label_column: 'quarter', value_column: 'growth', title: '同比增长率（%）' },
      },
      slides: [
        { id: 's1', name: '季度趋势', notes: '营收连续四个季度增长。', blocks: [
          ...chrome('s1', header, footer),
          titleBlk('s1', '季度营收趋势'),
          chartBlk('s1', c1, 0.19, 0.54, { type: 'line', label_column: 'quarter', value_column: 'revenue' }),
          captionBlk('s1', '各季度营收（单位：万元）', 0.755),
        ] },
        { id: 's2', name: '增长对比', notes: '四季度同比增速创新高。', blocks: [
          ...chrome('s2', header, footer),
          titleBlk('s2', '同比增长对比'),
          chartBlk('s2', c2, 0.19, 0.54, { type: 'bar', label_column: 'quarter', value_column: 'growth' }),
          captionBlk('s2', '同比增长率（单位：%）', 0.755),
        ] },
        { id: 's3', name: '回顾总结', notes: '', blocks: [
          ...chrome('s3', header, footer),
          titleBlk('s3', '回顾与下季目标'),
          tableBlk('s3', 0.2, 0.42, '季度目标达成', ['quarter', 'revenue', 'target']),
          bodyBlk('s3', '每季均超目标完成；下季继续以增长质量与交付效率为重点。', 0.07, 0.68, 0.86, 0.12, 'note'),
        ] },
      ],
      rules: [
        rule('r1', 's1-c', 'y == max(y)', 'marker', { shape: 'arrow', label: '最高', fill: '#CF222E' }, '营收峰值'),
        rule('r2', 's2-c', 'y > 10', 'highlight', { fill: '#FFD166' }, '同比增速超过 10%'),
      ],
    });
  },
  'project-progress': () => {
    const header = '项目进展 · {title}', footer = '项目进展 · 第 {page} / {total} 页';
    const c = 'assets/milestone.svg';
    return mkDoc({
      id: 'project-progress', title: '项目进展', theme: 'cinnabar', sourceName: '里程碑进度（冻结）',
      header, footer,
      columns: ['milestone', 'progress', 'risk', 'owner'],
      rows: [['立项', '100', '低', '项目办'], ['方案冻结', '100', '中', '研发部'], ['系统联调', '82', '中', '工程部'],
        ['验证确认', '45', '高', '质量部'], ['结项移交', '10', '中', '项目办']],
      charts: { [c]: { type: 'bar', label_column: 'milestone', value_column: 'progress', title: '里程碑完成度（%）' } },
      slides: [
        { id: 's1', name: '里程碑', notes: '当前主要风险集中在验证确认阶段。', blocks: [
          ...chrome('s1', header, footer),
          titleBlk('s1', '里程碑与进度'),
          chartBlk('s1', c, 0.19, 0.54, { type: 'bar', label_column: 'milestone', value_column: 'progress' }),
          captionBlk('s1', '各里程碑完成度（单位：%）', 0.755),
        ] },
        { id: 's2', name: '风险与依赖', notes: '', blocks: [
          ...chrome('s2', header, footer),
          titleBlk('s2', '风险与责任分工'),
          tableBlk('s2', 0.2, 0.62, '里程碑风险清单', ['milestone', 'progress', 'risk', 'owner']),
        ] },
      ],
      rules: [
        rule('r1', 's1-c', 'y == max(y)', 'marker', { shape: 'arrow', label: '已完成', fill: '#CF222E' }, '已完成里程碑'),
      ],
    });
  },
  'data-glance': () => {
    const header = '数据速览 · {title}', footer = '数据速览 · 第 {page} / {total} 页';
    const c = 'assets/glance.svg';
    return mkDoc({
      id: 'data-glance', title: '数据速览', theme: 'paper-ink', sourceName: '速览数据（冻结）',
      header, footer,
      columns: ['region', 'revenue', 'orders'],
      rows: [['华东', '428', '1260'], ['华北', '356', '1040'], ['华南', '312', '980'], ['西南', '198', '620'], ['东北', '124', '410']],
      charts: { [c]: { type: 'bar', label_column: 'region', value_column: 'revenue', title: '区域营收速览（万元）' } },
      slides: [
        { id: 's1', name: '单页速览', notes: '单页汇报：上方三项关键指标 + 主图。', blocks: [
          ...chrome('s1', header, footer),
          titleBlk('s1', '关键指标速览'),
          bodyBlk('s1', '总营收 1418 万元', 0.06, 0.2, 0.28, 0.09, 'h2'),
          bodyBlk('s1', '订单合计 4310 单', 0.36, 0.2, 0.28, 0.09, 'h2'),
          bodyBlk('s1', '覆盖 5 个区域', 0.66, 0.2, 0.28, 0.09, 'h2'),
          chartBlk('s1', c, 0.32, 0.5, { type: 'bar', label_column: 'region', value_column: 'revenue' }),
          captionBlk('s1', '区域营收（单位：万元）', 0.84),
        ] },
      ],
      rules: [
        rule('r1', 's1-c', 'y == max(y)', 'marker', { shape: 'arrow', label: '峰值', fill: '#CF222E' }, '最高区域'),
      ],
    });
  },
};

export const TEMPLATES = [
  { id: 'blank', name: '空白 16:9', desc: '从空白画布开始', pages: 1, theme: 'paper-ink', bars: [] },
  { id: 'sales-weekly', name: '销售周报', desc: '概览 · 明细 · 计划', pages: 3, theme: 'paper-ink', bars: [428, 356, 312, 198] },
  { id: 'quarter-review', name: '季度复盘', desc: '趋势 · 对比 · 总结', pages: 3, theme: 'brief-blue', bars: [980, 1120, 1260, 1410] },
  { id: 'project-progress', name: '项目进展', desc: '里程碑 · 风险分工', pages: 2, theme: 'cinnabar', bars: [100, 100, 82, 45] },
  { id: 'data-glance', name: '数据速览', desc: '单页指标 + 主图', pages: 1, theme: 'paper-ink', bars: [428, 356, 312, 198, 124] },
];

/** 实例化模板：返回全新 .hb 兼容 Document（不共享引用）。 */
export function instantiateTemplate(id) {
  if (id === 'blank') return null;
  const build = BUILDERS[id];
  if (!build) return null;
  return structuredClone ? structuredClone(build()) : JSON.parse(JSON.stringify(build()));
}

export function templateById(id) {
  return TEMPLATES.find((t) => t.id === id) || null;
}
