// U4 文档主题与画布外观（V4 §9.3 / §14.1）+ V5 W4 主题扩展。
// 与编辑器界面亮/暗主题（app_state.uiTheme）独立：这里只影响画布渲染与导出。
// 主题预设内置于前端；layout.theme 仅持久化 id 与用户覆盖项，旧字符串主题兼容。

const CJK_SERIF = '"Noto Serif SC", "SimSun", "Songti SC", serif';
const CJK_SANS = '"Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif';
const LATIN_SERIF = 'Georgia, "Times New Roman", serif';
const LATIN_SANS = '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
const SERIF = `${LATIN_SERIF}, ${CJK_SERIF}`;
const SANS = `${LATIN_SANS}, ${CJK_SANS}`;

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

/** V5 W4：画布背景预设（纯色 / 渐变 / 纹理 / 图片）。value 为 JSON 字符串，空 = 主题默认。 */
export const BACKGROUND_PRESETS = [
  { id: 'white', label: '白', type: 'solid', color: '#FFFFFF' },
  { id: 'paper', label: '浅纸', type: 'solid', color: '#FBF9F4' },
  { id: 'dark', label: '深色', type: 'solid', color: '#1C1E22' },
  { id: 'grad-sunset', label: '暖橙渐变', type: 'gradient', angle: 135, stops: ['#FFF4E8', '#F6C7A5'] },
  { id: 'grad-ocean', label: '海蓝渐变', type: 'gradient', angle: 135, stops: ['#EAF5FF', '#BDD9F2'] },
  { id: 'grad-ink', label: '墨纸渐变', type: 'gradient', angle: 160, stops: ['#FFFFFF', '#EFE7DC'] },
  { id: 'tex-grid', label: '细网格', type: 'texture', pattern: 'grid', color: '#FFFFFF', ink: 'rgba(31,35,40,.055)' },
  { id: 'tex-dots', label: '点阵', type: 'texture', pattern: 'dots', color: '#FFFFFF', ink: 'rgba(31,35,40,.08)' },
  { id: 'tex-linen', label: '纸纹', type: 'texture', pattern: 'linen', color: '#FBF9F4', ink: 'rgba(120,100,70,.06)' },
];

export const FONT_LABELS = [
  { id: 'serif', label: '宋体 / 衬线' },
  { id: 'sans', label: '黑体 / 无衬线' },
];

export function themeById(id) {
  return THEMES.find((t) => t.id === String(id || '').trim()) || THEMES[0];
}

function isHex(v) {
  return /^#[0-9a-fA-F]{6}$/.test(String(v || '').trim());
}

function textureCss(spec) {
  const ink = spec.ink || 'rgba(31,35,40,.06)';
  if (spec.pattern === 'grid') {
    return `linear-gradient(${ink} 1px, transparent 1px), linear-gradient(90deg, ${ink} 1px, transparent 1px)`;
  }
  if (spec.pattern === 'dots') {
    return `radial-gradient(${ink} 1.2px, transparent 1.2px)`;
  }
  return `repeating-linear-gradient(0deg, transparent 0, transparent 5px, ${ink} 6px), repeating-linear-gradient(90deg, transparent 0, transparent 5px, ${ink} 6px)`;
}

function resolveBackgroundSpec(spec) {
  if (!spec || typeof spec !== 'object') return null;
  if (spec.type === 'solid') {
    const color = isHex(spec.color) ? spec.color : '#FFFFFF';
    return { color, image: 'none', size: 'auto', position: 'center', repeat: 'no-repeat' };
  }
  if (spec.type === 'gradient') {
    const stops = (Array.isArray(spec.stops) ? spec.stops : []).filter(isHex);
    const list = stops.length ? stops : ['#FFFFFF', '#F3F4F6'];
    const angle = Number.isFinite(Number(spec.angle)) ? Number(spec.angle) : 135;
    return {
      color: list[0],
      image: `linear-gradient(${angle}deg, ${list.join(', ')})`,
      size: '100% 100%',
      position: 'center',
      repeat: 'no-repeat',
    };
  }
  if (spec.type === 'texture') {
    const color = isHex(spec.color) ? spec.color : '#FFFFFF';
    const size = spec.pattern === 'dots' ? '18px 18px' : '24px 24px';
    return { color, image: textureCss(spec), size, position: '0 0', repeat: 'repeat' };
  }
  if (spec.type === 'image' && spec.src) {
    return {
      color: isHex(spec.color) ? spec.color : '#FFFFFF',
      image: `url("${String(spec.src).replace(/"/g, '%22')}")`,
      size: spec.size || 'cover',
      position: spec.position || 'center',
      repeat: 'no-repeat',
    };
  }
  return null;
}

function resolveBackground(doc, baseHex) {
  const c = doc?.layout?.canvas || {};
  const themeRaw = doc?.layout?.theme;
  const themeSpec = themeRaw && typeof themeRaw === 'object' ? themeRaw.backgroundSpec : null;
  const spec = c.backgroundSpec || themeSpec;
  const fromSpec = resolveBackgroundSpec(spec);
  if (fromSpec) return fromSpec;
  if (isHex(c.background)) return { color: c.background, image: 'none', size: 'auto', position: 'center', repeat: 'no-repeat' };
  if (isHex(baseHex)) return { color: baseHex, image: 'none', size: 'auto', position: 'center', repeat: 'no-repeat' };
  return { color: '#FFFFFF', image: 'none', size: 'auto', position: 'center', repeat: 'no-repeat' };
}

/** 合并文档显式覆盖项，返回可直接用于渲染/导出的主题对象。 */
export function resolveTheme(doc) {
  const raw = doc?.layout?.theme;
  const cfg = typeof raw === 'string' ? { id: raw } : (raw || {});
  const base = themeById(cfg.id);
  const palette = { ...base.palette, ...(cfg.palette || {}) };
  if (!Array.isArray(palette.series) || palette.series.length < 6) palette.series = base.palette.series.slice();
  const fonts = cfg.fonts || {};
  const titleFont = fonts.title || cfg.title_font || base.title_font;
  const bodyFont = fonts.body || cfg.body_font || base.body_font;
  const bg = resolveBackground(doc, base.background);
  return {
    id: cfg.id || base.id,
    name: base.name,
    desc: base.desc,
    title_font: titleFont,
    body_font: bodyFont,
    fonts: { title: titleFont, body: bodyFont },
    background: bg.color,
    backgroundCss: bg,
    show_grid: doc?.layout?.canvas?.show_grid === true,
    palette,
  };
}

/** V5 W4b：按语言取主题主字体名（PPTX run 的 typeface 只能单值，中文文本取中文字体，纯拉丁文本取拉丁字体）。 */
export function fontFace(kind, lang = 'zh') {
  const pick = kind && typeof kind === 'object' ? kind : { zh: kind, en: kind };
  const slot = pick[lang === 'en' ? 'en' : 'zh'] === 'serif' ? 'serif' : 'sans';
  if (lang === 'en') return slot === 'serif' ? 'Georgia' : 'Segoe UI Variable Text';
  return slot === 'serif' ? 'Noto Serif SC' : 'Microsoft YaHei UI';
}

export function fontStack(kind) {
  if (kind && typeof kind === 'object') {
    const zh = kind.zh === 'serif' ? CJK_SERIF : CJK_SANS;
    const en = kind.en === 'serif' ? LATIN_SERIF : LATIN_SANS;
    return `${en}, ${zh}`;
  }
  return kind === 'serif' ? SERIF : SANS;
}

function themePairs(doc) {
  const t = resolveTheme(doc);
  const bg = t.backgroundCss;
  const pairs = [
    ['--doc-bg', bg.color],
    ['--doc-bg-image', bg.image],
    ['--doc-bg-size', bg.size],
    ['--doc-bg-position', bg.position],
    ['--doc-bg-repeat', bg.repeat],
    ['--doc-text', t.palette.text],
    ['--doc-primary', t.palette.primary],
    ['--doc-muted', t.palette.muted],
    ['--doc-rule', t.palette.rule],
    ['--doc-title-font', fontStack(t.title_font)],
    ['--doc-body-font', fontStack(t.body_font)],
  ];
  t.palette.series.forEach((c, i) => pairs.push([`--doc-series-${i + 1}`, c]));
  return pairs;
}

/** 返回文档主题的 CSS 变量文本（供 PNG 导出注入离屏 foreignObject）。 */
export function docThemeVars(doc) {
  return themePairs(doc).map(([k, v]) => `${k}:${v}`).join(';');
}

/** 把文档主题写成 CSS 变量（挂 html，画布与打印视图共享）。 */
export function applyDocTheme(doc) {
  const t = resolveTheme(doc);
  const root = document.documentElement;
  if (!root) return t;
  for (const [k, v] of themePairs(doc)) root.style.setProperty(k, v);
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

/** V5 W4：自定义主题配色（保存为文档级覆盖）。 */
export function setThemePalette(doc, patch = {}) {
  if (!doc.layout) doc.layout = {};
  const raw = doc.layout.theme;
  const cfg = typeof raw === 'string' ? { id: raw } : { ...(raw || {}) };
  cfg.id = cfg.id || themeById('').id;
  const palette = { ...(cfg.palette || {}) };
  for (const k of ['primary', 'text', 'muted', 'rule']) {
    if (isHex(patch[k])) palette[k] = patch[k];
  }
  if (Array.isArray(patch.series)) {
    const clean = patch.series.filter(isHex);
    if (clean.length >= 6) palette.series = clean.slice(0, 8);
  }
  cfg.palette = palette;
  doc.layout.theme = cfg;
  if (doc.layout.colors) {
    doc.layout.colors.primary = resolveTheme(doc).palette.primary;
    doc.layout.colors.text = resolveTheme(doc).palette.text;
  }
  return resolveTheme(doc);
}

/** V5 W4：中英分设的标题/正文字体覆盖。 */
export function setThemeFonts(doc, fonts = {}) {
  if (!doc.layout) doc.layout = {};
  const raw = doc.layout.theme;
  const cfg = typeof raw === 'string' ? { id: raw } : { ...(raw || {}) };
  cfg.id = cfg.id || themeById('').id;
  const next = { ...(cfg.fonts || {}) };
  for (const slot of ['title', 'body']) {
    if (!fonts[slot] || typeof fonts[slot] !== 'object') continue;
    next[slot] = {
      zh: fonts[slot].zh === 'serif' ? 'serif' : 'sans',
      en: fonts[slot].en === 'serif' ? 'serif' : 'sans',
    };
  }
  cfg.fonts = next;
  doc.layout.theme = cfg;
  return resolveTheme(doc);
}

/** 恢复当前主题默认（清掉配色/字体/背景覆盖，保留主题 id）。 */
export function resetDocTheme(doc) {
  if (!doc.layout) doc.layout = {};
  const raw = doc.layout.theme;
  const id = (typeof raw === 'string' ? raw : raw?.id) || themeById('').id;
  doc.layout.theme = { id: themeById(id).id };
  if (doc.layout.canvas) {
    delete doc.layout.canvas.background;
    delete doc.layout.canvas.backgroundSpec;
  }
  const t = resolveTheme(doc);
  if (doc.layout.colors) {
    doc.layout.colors.primary = t.palette.primary;
    doc.layout.colors.text = t.palette.text;
  }
  return t;
}

/** 设置画布背景：hex 纯色 / 预设对象 / 空值恢复主题默认。 */
export function setDocBackground(doc, value) {
  if (!doc.layout) doc.layout = {};
  if (!doc.layout.canvas) doc.layout.canvas = {};
  const c = doc.layout.canvas;
  if (value && typeof value === 'object') {
    c.backgroundSpec = { ...value };
    delete c.background;
    return;
  }
  delete c.backgroundSpec;
  const hex = isHex(value) ? String(value).trim() : '';
  c.background = hex || undefined;
  if (!hex) delete c.background;
}

export function hexNoHash(hex, fallback = '') {
  const s = String(hex || '').replace('#', '').trim();
  return /^[0-9a-fA-F]{6}$/.test(s) ? s.toUpperCase() : fallback;
}
