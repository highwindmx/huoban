// U4 文档主题与画布外观（V4 §9.3 / §14.1）。
// 与编辑器界面亮/暗主题（app_state.uiTheme）独立：这里只影响画布渲染与导出。
// 主题预设内置于前端；layout.theme 仅持久化 id 与用户覆盖项，旧字符串主题兼容。

const SERIF = '"Noto Serif SC", "SimSun", "Songti SC", Georgia, serif';
const SANS = '"Microsoft YaHei UI", "Segoe UI Variable Text", system-ui, sans-serif';

export const THEMES = [
  {
    id: 'paper-ink',
    name: '墨纸',
    desc: '活字印刷 · 纸墨克制',
    title_font: 'serif',
    body_font: 'sans',
    background: '#FFFFFF',
    palette: {
      primary: '#B4372A',
      text: '#1F2328',
      muted: '#57606A',
      rule: '#D0D7DE',
      series: ['#B4372A', '#2F5DA8', '#2E7D5B', '#B7791F', '#6B4C9A', '#5B6B7F'],
    },
  },
  {
    id: 'brief-blue',
    name: '简报蓝',
    desc: '商务汇报 · 明亮清晰',
    title_font: 'sans',
    body_font: 'sans',
    background: '#FFFFFF',
    palette: {
      primary: '#1F5FBF',
      text: '#1F2328',
      muted: '#57606A',
      rule: '#CBD5E1',
      series: ['#1F5FBF', '#0E7C86', '#C2410C', '#2E7D32', '#6D4AA6', '#64748B'],
    },
  },
  {
    id: 'cinnabar',
    name: '朱砂',
    desc: '印章批注 · 强对比',
    title_font: 'serif',
    body_font: 'sans',
    background: '#FFFDF9',
    palette: {
      primary: '#A8321F',
      text: '#1F2328',
      muted: '#5C6066',
      rule: '#D9CFC2',
      series: ['#A8321F', '#1F2328', '#9A6B16', '#3F6B6B', '#6B4C9A', '#6B7280'],
    },
  },
];

export const BACKGROUNDS = [
  { label: '白', value: '#FFFFFF' },
  { label: '浅纸', value: '#FBF9F4' },
  { label: '深色', value: '#1C1E22' },
];

export function themeById(id) {
  return THEMES.find((t) => t.id === String(id || '').trim()) || THEMES[0];
}

/** 合并文档显式覆盖项，返回可直接用于渲染/导出的主题对象。 */
export function resolveTheme(doc) {
  const raw = doc?.layout?.theme;
  const cfg = typeof raw === 'string' ? { id: raw } : (raw || {});
  const base = themeById(cfg.id);
  const palette = { ...base.palette, ...(cfg.palette || {}) };
  if (!Array.isArray(palette.series) || palette.series.length < 6) palette.series = base.palette.series.slice();
  return {
    id: cfg.id || base.id,
    name: base.name,
    desc: base.desc,
    title_font: cfg.title_font || base.title_font,
    body_font: cfg.body_font || base.body_font,
    background: doc?.layout?.canvas?.background || base.background,
    show_grid: doc?.layout?.canvas?.show_grid === true,
    palette,
  };
}

export function fontStack(kind) {
  return kind === 'serif' ? SERIF : SANS;
}

/** 返回文档主题的 CSS 变量文本（供 PNG 导出注入离屏 foreignObject）。 */
export function docThemeVars(doc) {
  const t = resolveTheme(doc);
  const pairs = [
    ['--doc-bg', t.background],
    ['--doc-text', t.palette.text],
    ['--doc-primary', t.palette.primary],
    ['--doc-muted', t.palette.muted],
    ['--doc-rule', t.palette.rule],
    ['--doc-title-font', fontStack(t.title_font)],
    ['--doc-body-font', fontStack(t.body_font)],
  ];
  t.palette.series.forEach((c, i) => pairs.push([`--doc-series-${i + 1}`, c]));
  return pairs.map(([k, v]) => `${k}:${v}`).join(';');
}

/** 把文档主题写成 CSS 变量（挂 html，画布与打印视图共享）。 */
export function applyDocTheme(doc) {
  const t = resolveTheme(doc);
  const root = document.documentElement;
  if (!root) return t;
  const set = (k, v) => root.style.setProperty(k, v);
  set('--doc-bg', t.background);
  set('--doc-text', t.palette.text);
  set('--doc-primary', t.palette.primary);
  set('--doc-muted', t.palette.muted);
  set('--doc-rule', t.palette.rule);
  set('--doc-title-font', fontStack(t.title_font));
  set('--doc-body-font', fontStack(t.body_font));
  t.palette.series.forEach((c, i) => set(`--doc-series-${i + 1}`, c));
  root.classList.toggle('doc-show-grid', t.show_grid);
  return t;
}

/** 设置文档主题（保留其他布局字段），供 withHistory 调用。 */
export function setDocTheme(doc, id) {
  const preset = themeById(id);
  if (!doc.layout) doc.layout = {};
  doc.layout.theme = { id: preset.id };
  if (doc.layout.colors) {
    doc.layout.colors.primary = preset.palette.primary;
    doc.layout.colors.text = preset.palette.text;
  }
  return preset;
}

/** 设置画布背景（null/空值恢复主题默认）。 */
export function setDocBackground(doc, color) {
  if (!doc.layout) doc.layout = {};
  if (!doc.layout.canvas) doc.layout.canvas = {};
  const hex = /^#[0-9a-fA-F]{6}$/.test(String(color || '').trim()) ? color.trim() : '';
  doc.layout.canvas.background = hex || undefined;
  if (!hex) delete doc.layout.canvas.background;
}

export function hexNoHash(hex, fallback = '') {
  const s = String(hex || '').replace('#', '').trim();
  return /^[0-9a-fA-F]{6}$/.test(s) ? s.toUpperCase() : fallback;
}
