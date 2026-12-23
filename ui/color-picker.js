// R8：可复用颜色选择组件（自动 + 主题颜色 + 标准色 + 最近使用 + 更多颜色 + 取色器 + HEX 输入 + 透明度）。
// 两种用法：
//   · initColorPickers(ids)：给文本型颜色输入框（如 #opt-shape-fill）挂触发色块与面板，
//     不改原 input 的 id/value/input/change 语义。
//   · attachColorSelect(selectEl, opts)：给预设 <select>（#text-color / #opt-text-color / #mini-color）
//     挂色块按钮与同款面板；选择后把值写回 select（无对应选项则追加选项）并派发 change，既有监听照常响应。
// 最近使用（8 个）存 app_state.recentColors（跨文档，不进 .hb）。

import { getState, patchState } from './store.js';

const PRESETS = [
  ['墨色', '#24292F'], ['活字朱', '#B4372A'], ['绯红', '#CF222E'], ['绛紫', '#8250DF'],
  ['靛蓝', '#2F5DA8'], ['翠绿', '#1A7F37'], ['琥珀', '#9A6700'], ['灰', '#6E7781'],
  ['浅朱', '#F6E3E0'], ['浅蓝', '#DDEBF7'], ['浅绿', '#DAFBE4'], ['浅黄', '#FFF8C5'],
  ['纯白', '#FFFFFF'], ['纯黑', '#000000'],
];

// 旧语义名 → 色值（用于 select 选项名如 primary/danger 的预览与面板高亮）
const NAME_HEX = {
  primary: '#B4372A', info: '#2F5DA8', success: '#1E7B4D', warning: '#B7791F',
  danger: '#CF222E', purple: '#6B4C9A', gray: '#57606A',
};

// 主题色：Office 风格 10 列 × 6 档（第 1 行基准色，之后浅色 80/60/40% 与深色 25/50%）
const THEME_COLUMNS = ['白', '黑', '灰', '深蓝灰', '蓝', '橙', '银灰', '金', '浅蓝', '绿'];
const THEME_ROWS = [
  ['#FFFFFF', '#000000', '#E7E6E6', '#44546A', '#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47'],
  ['#F2F2F2', '#808080', '#D0CECE', '#D6DCE5', '#DAE3F3', '#FBE5D6', '#EDEDED', '#FFF2CC', '#DEEBF7', '#E2F0D9'],
  ['#D9D9D9', '#595959', '#AFABAB', '#ADB9CA', '#B4C7E7', '#F8CBAD', '#DBDBDB', '#FFE699', '#BDD7EE', '#C5E0B4'],
  ['#BFBFBF', '#404040', '#767171', '#8497B0', '#8FAADC', '#F4B183', '#C9C9C9', '#FFD966', '#9DC3E6', '#A9D18E'],
  ['#A6A6A6', '#262626', '#3B3838', '#333F50', '#2F5597', '#C55A11', '#7C7C7C', '#BF9000', '#2E75B6', '#548235'],
  ['#808080', '#0D0D0D', '#181717', '#222A35', '#203864', '#843C0B', '#535353', '#806000', '#1F4E79', '#385724'],
];
const THEME_SHADE_NAMES = ['', '浅色80%', '浅色60%', '浅色40%', '深色25%', '深色50%'];
// 按列展开：每列一种标准色，自上而下 6 档（与色板 grid-auto-flow: column 对应）
const THEME_SWATCHES = [];
for (let col = 0; col < THEME_COLUMNS.length; col++) {
  for (let row = 0; row < THEME_ROWS.length; row++) {
    const base = THEME_COLUMNS[col];
    const shade = THEME_SHADE_NAMES[row];
    THEME_SWATCHES.push({
      name: shade ? `${base} ${shade}` : base,
      hex: THEME_ROWS[row][col],
    });
  }
}
// 标准色 10 色（Office 常用顺序）
const STANDARD_COLORS = [
  ['深红', '#C00000'], ['红', '#FF0000'], ['橙', '#FFC000'], ['黄', '#FFFF00'], ['浅绿', '#92D050'],
  ['绿', '#00B050'], ['浅蓝', '#00B0F0'], ['蓝', '#0070C0'], ['深蓝', '#002060'], ['紫', '#7030A0'],
];

const ALL_SWATCHES = [...PRESETS.map(([name, hex]) => ({ name, hex })),
  ...THEME_SWATCHES, ...STANDARD_COLORS.map(([name, hex]) => ({ name, hex }))];

const MAX_RECENT_COLORS = 8;

const $ = (id) => document.getElementById(id);

function isHex(v) { return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(v || '').trim()); }
function normHex(v) {
  const s = String(v || '').trim();
  if (!isHex(s)) return null;
  let h = s.slice(1);
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return `#${h.toUpperCase()}`;
}
function hexToRgb(hex) {
  const n = normHex(hex);
  if (!n) return null;
  return [parseInt(n.slice(1, 3), 16), parseInt(n.slice(3, 5), 16), parseInt(n.slice(5, 7), 16)];
}
function withAlpha(hex, alpha) {
  const n = normHex(hex);
  if (!n) return hex;
  if (alpha == null || alpha >= 1) return n;
  const a = Math.max(0, Math.min(1, alpha));
  return `${n}${Math.round(a * 255).toString(16).padStart(2, '0').toUpperCase()}`;
}
function splitAlpha(val) {
  const s = String(val || '').trim();
  if (/^#[0-9a-fA-F]{8}$/.test(s)) return { hex: s.slice(0, 7).toUpperCase(), alpha: parseInt(s.slice(7, 9), 16) / 255 };
  return { hex: normHex(s) || '', alpha: 1 };
}

let recentColors = [];
let recentLoaded = false;
function loadRecentColors() {
  if (recentLoaded) return recentColors;
  recentLoaded = true;
  try {
    const st = getState() || {};
    recentColors = Array.isArray(st.recentColors) ? st.recentColors.filter(isHex).slice(0, MAX_RECENT_COLORS) : [];
  } catch (_) { recentColors = []; }
  return recentColors;
}
function rememberColor(hex) {
  const n = normHex(hex);
  if (!n) return;
  loadRecentColors();
  recentColors = [n, ...recentColors.filter((c) => normHex(c) !== n)].slice(0, MAX_RECENT_COLORS);
  try { patchState({ recentColors }); } catch (_) { /* 状态未就绪忽略 */ }
  document.querySelectorAll('.cp-pop .cp-recent').forEach((box) => renderRecentInto(box, box._cpCommit));
}

function closeAll() {
  document.querySelectorAll('.cp-pop.open').forEach((p) => { p.classList.remove('open'); p.hidden = true; });
}

function renderRecentInto(box, commit) {
  if (!box) return;
  const list = loadRecentColors();
  box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<span class="cp-recent-empty">暂无最近使用</span>'; return; }
  list.forEach((hex) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cp-chip cp-chip-recent';
    b.dataset.hex = hex;
    b.title = hex;
    b.setAttribute('aria-label', `最近使用 ${hex}`);
    b.style.background = hex;
    b.addEventListener('click', () => commit(hex));
    box.appendChild(b);
  });
}

/**
 * 创建颜色面板 DOM。
 * @param {object} o
 *   - allowAlpha: 是否显示透明度滑杆
 *   - allowClear: 是否显示清除按钮
 *   - clearLabel: 清除按钮文案
 *   - onPreview(hexOrEmpty): 实时预览（可空）
 *   - onCommit(hexOrEmpty): 提交
 */
export function createColorPicker(o = {}) {
  const allowAlpha = !!o.allowAlpha;
  const allowClear = o.allowClear !== false;
  const clearLabel = o.clearLabel || '清除';

  const pop = document.createElement('div');
  pop.className = 'cp-pop';
  if (o.wide) pop.classList.add('cp-pop-wide');
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', '颜色选择');

  // 1) 自动 / 清除（文字色＝自动，底色＝无底色）
  const autoRow = document.createElement('div');
  autoRow.className = 'cp-auto-row';
  const autoChip = document.createElement('button');
  autoChip.type = 'button';
  autoChip.className = 'cp-auto-chip';
  autoChip.dataset.empty = '1';
  autoChip.title = clearLabel;
  autoChip.setAttribute('aria-label', clearLabel);
  const autoText = document.createElement('span');
  autoText.className = 'cp-auto-text';
  autoText.textContent = clearLabel;
  autoRow.appendChild(autoChip);
  autoRow.appendChild(autoText);
  if (allowClear) pop.appendChild(autoRow);

  // 2) 主题颜色：顶部浅色条 + 10 列 × 6 档明暗
  const themeHead = document.createElement('div');
  themeHead.className = 'cp-sec-title';
  themeHead.textContent = '主题颜色';
  const grid = document.createElement('div');
  grid.className = 'cp-grid';
  THEME_SWATCHES.forEach(({ name, hex }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cp-chip';
    b.dataset.hex = hex;
    b.title = `${name} ${hex}`;
    b.setAttribute('aria-label', name);
    b.style.background = hex;
    grid.appendChild(b);
  });
  pop.appendChild(themeHead);
  pop.appendChild(grid);

  // 3) 最近使用
  const recentHead = document.createElement('div');
  recentHead.className = 'cp-sec-title';
  recentHead.textContent = '最近使用';
  const recentBox = document.createElement('div');
  recentBox.className = 'cp-recent';
  const commit = (hex) => {
    const h = normHex(hex);
    if (!h) return;
    if (o.onCommit) o.onCommit(h);
    rememberColor(h);
  };
  recentBox._cpCommit = commit;
  pop.appendChild(recentHead);
  pop.appendChild(recentBox);

  // 4) 标准色
  const stdHead = document.createElement('div');
  stdHead.className = 'cp-sec-title';
  stdHead.textContent = '标准色';
  const stdRow = document.createElement('div');
  stdRow.className = 'cp-standard';
  STANDARD_COLORS.forEach(([name, hex]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cp-chip cp-chip-std';
    b.dataset.hex = hex;
    b.title = `${name} ${hex}`;
    b.setAttribute('aria-label', name);
    b.style.background = hex;
    stdRow.appendChild(b);
  });
  pop.appendChild(stdHead);
  pop.appendChild(stdRow);

  // 5) 其他颜色 / 自定义 HEX / 透明度 / 取色器
  const moreBtn = document.createElement('button');
  moreBtn.type = 'button';
  moreBtn.className = 'cp-more';
  moreBtn.innerHTML = '<span class="cp-more-ico">🎨</span>其他颜色(M)…';
  pop.appendChild(moreBtn);

  const sec = document.createElement('div');
  sec.className = 'cp-sec-title';
  sec.textContent = '自定义（HEX）';
  pop.appendChild(sec);

  const custom = document.createElement('div');
  custom.className = 'cp-custom';
  const native = document.createElement('input');
  native.type = 'color';
  native.className = 'cp-native-color';
  native.setAttribute('aria-label', '自定义颜色');
  const hexInput = document.createElement('input');
  hexInput.type = 'text';
  hexInput.className = 'cp-hex-input';
  hexInput.placeholder = '#RRGGBB';
  hexInput.maxLength = 9;
  hexInput.setAttribute('aria-label', '十六进制颜色');
  custom.appendChild(native);
  custom.appendChild(hexInput);
  pop.appendChild(custom);

  let alphaRow = null, alphaInput = null, alphaLabel = null;
  if (allowAlpha) {
    alphaRow = document.createElement('label');
    alphaRow.className = 'cp-alpha-row';
    alphaRow.textContent = '透明 ';
    alphaInput = document.createElement('input');
    alphaInput.type = 'range';
    alphaInput.min = '0';
    alphaInput.max = '1';
    alphaInput.step = '0.05';
    alphaInput.value = '1';
    alphaInput.setAttribute('aria-label', '不透明度');
    alphaLabel = document.createElement('span');
    alphaLabel.className = 'cp-alpha-val';
    alphaLabel.textContent = '100%';
    alphaRow.appendChild(alphaInput);
    alphaRow.appendChild(alphaLabel);
    pop.appendChild(alphaRow);
  }

  const pickerBtn = document.createElement('button');
  pickerBtn.type = 'button';
  pickerBtn.className = 'cp-eyedropper';
  pickerBtn.innerHTML = '<span class="cp-more-ico">💧</span>取色器(E)';
  pop.appendChild(pickerBtn);

  const hexErr = document.createElement('div');
  hexErr.className = 'cp-hex-err';
  hexErr.hidden = true;
  hexErr.textContent = '请输入 3 位或 6 位 HEX（如 #B4372A）';
  pop.appendChild(hexErr);

  let current = '';
  let lastBase = '#24292F';
  let skipInput = false;

  function currentAlpha() { return allowAlpha && alphaInput ? Number(alphaInput.value) : 1; }
  function syncUI() {
    const a = allowAlpha ? splitAlpha(current) : { hex: normHex(current) || '', alpha: 1 };
    const base = a.hex || lastBase;
    if (a.hex) lastBase = a.hex;
    native.value = base;
    skipInput = true;
    hexInput.value = current && normHex(current) ? base : '';
    skipInput = false;
    if (allowAlpha && alphaInput) {
      alphaInput.value = String(current ? a.alpha : 1);
      alphaLabel.textContent = `${Math.round(Number(alphaInput.value) * 100)}%`;
    }
    const curHex = normHex(current) || '';
    pop.querySelectorAll('.cp-chip').forEach((c) => c.classList.toggle('active', curHex === normHex(c.dataset.hex)));
    autoChip.classList.toggle('active', !curHex);
  }
  function emit(hex, commitNow) {
    current = hex;
    syncUI();
    if (o.onPreview) o.onPreview(hex);
    if (commitNow) {
      if (o.onCommit) o.onCommit(hex);
      if (hex) rememberColor(hex);
    }
  }

  function onChipClick(e) {
    const chip = e.target.closest('.cp-chip');
    if (chip) emit(withAlpha(chip.dataset.hex, currentAlpha()), true);
  }
  grid.addEventListener('click', onChipClick);
  stdRow.addEventListener('click', onChipClick);
  autoChip.addEventListener('click', () => emit('', true));
  moreBtn.addEventListener('click', () => { try { native.click(); } catch (_) { /* 无原生取色器时忽略 */ } });
  pickerBtn.addEventListener('click', async () => {
    try {
      if (typeof window.EyeDropper !== 'function') { native.click(); return; }
      const res = await new window.EyeDropper().open();
      emit(withAlpha(res.sRGBHex, currentAlpha()), true);
    } catch (_) { /* 用户取消或环境不支持：保持原值 */ }
  });
  native.addEventListener('input', () => {
    lastBase = native.value.toUpperCase();
    hexErr.hidden = true;
    emit(withAlpha(native.value, currentAlpha()), true);
  });
  hexInput.addEventListener('input', () => {
    if (skipInput) return;
    const raw = hexInput.value.trim();
    if (!raw) { hexErr.hidden = true; return; }
    if (!isHex(raw)) { hexErr.hidden = false; return; }
    hexErr.hidden = true;
    lastBase = normHex(raw);
    emit(withAlpha(lastBase, currentAlpha()), true);
  });
  alphaInput?.addEventListener('input', () => {
    alphaLabel.textContent = `${Math.round(Number(alphaInput.value) * 100)}%`;
    if (lastBase) emit(withAlpha(lastBase, currentAlpha()), true);
  });

  const api = {
    el: pop,
    open(anchor, value) {
      closeAll();
      current = value || '';
      const a = allowAlpha ? splitAlpha(current) : { hex: normHex(current) || '', alpha: 1 };
      if (a.hex) lastBase = a.hex;
      renderRecentInto(recentBox, commit);
      syncUI();
      pop.hidden = false;
      pop.classList.add('open');
      if (anchor && anchor.getBoundingClientRect) {
        const r = anchor.getBoundingClientRect();
        pop.style.position = 'fixed';
        pop.style.left = `${Math.max(6, Math.min((window.innerWidth || 1280) - (pop.offsetWidth || 320) - 6, r.left))}px`;
        pop.style.top = `${r.bottom + 4}px`;
      }
    },
    close() { pop.hidden = true; pop.classList.remove('open'); },
    setValue(v) { current = v || ''; syncUI(); },
    getValue() { return current; },
  };
  return api;
}

// 全局：点击面板外部 / Esc 关闭
document.addEventListener('click', (e) => {
  if (e.target.closest('.cp-pop, .cp-swatch, .cp-trigger')) return;
  closeAll();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const open = document.querySelector('.cp-pop.open');
    if (open) { e.stopPropagation(); closeAll(); }
  }
}, true);

function ensureOption(sel, value, label) {
  if (!value) return '';
  const opt = Array.from(sel.options).find((o) => o.value === value || (o.value && normHex(o.value) && normHex(o.value) === normHex(value)));
  if (opt) return opt.value;
  const o = document.createElement('option');
  o.value = value;
  o.textContent = label || value;
  sel.appendChild(o);
  return value;
}

/**
 * R8：给预设 <select> 挂载色块触发按钮 + 完整面板（保留原 select 的 id / value / change 语义）。
 * opts: { allowAlpha, allowClear, clearLabel }
 */
export function attachColorSelect(sel, opts = {}) {
  if (!sel || sel.dataset.cpSelect) return;
  sel.dataset.cpSelect = '1';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'cp-trigger';
  trigger.title = opts.title || sel.title || '选择颜色';
  trigger.setAttribute('aria-label', trigger.title);
  const variant = opts.variant || '';
  if (variant) {
    trigger.dataset.variant = variant;
    trigger.classList.add('cp-trigger-glyphbtn');
    if (variant === 'bg') {
      trigger.innerHTML = '<span class="cp-trigger-glyph" aria-hidden="true"><svg viewBox="0 0 16 14" width="14" height="12"><path d="M10.6 1.4l4 4-7.2 7.2-4.7.7.7-4.7 7.2-7.2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M2.2 13h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span><span class="cp-trigger-bar"></span><span class="cp-trigger-caret" aria-hidden="true">▾</span>';
    } else {
      trigger.innerHTML = '<span class="cp-trigger-glyph cp-trigger-a" aria-hidden="true">A</span><span class="cp-trigger-bar"></span><span class="cp-trigger-caret" aria-hidden="true">▾</span>';
    }
  } else {
    trigger.innerHTML = '<span class="cp-trigger-swatch"></span><span class="cp-trigger-label"></span>';
  }
  sel.parentNode.insertBefore(trigger, sel.nextSibling);
  sel.classList.add('cp-select-hidden');
  sel.setAttribute('tabindex', '-1');
  sel.hidden = true;

  function curValue() { return sel.value || ''; }
  function resolvedHex(v) {
    if (!v) return '';
    if (isHex(v)) return normHex(v);
    return NAME_HEX[v] || '';
  }
  function syncLabel() {
    const v = curValue();
    const hex = resolvedHex(v);
    const sw = trigger.querySelector('.cp-trigger-swatch');
    const lb = trigger.querySelector('.cp-trigger-label');
    const bar = trigger.querySelector('.cp-trigger-bar');
    if (sw) { sw.style.background = hex || 'transparent'; sw.classList.toggle('empty', !hex); }
    const opt = sel.options[sel.selectedIndex];
    const text = opt ? opt.textContent : (v ? (hex || v) : '默认');
    if (lb) lb.textContent = text;
    if (bar) {
      // 文字颜色图标下方色条：默认显示墨色；背景色无底色时留空（斜纹）
      const barHex = hex || (variant === 'text' ? '#24292F' : '');
      bar.style.background = barHex || '';
      bar.classList.toggle('empty', !barHex);
    }
    trigger.setAttribute('aria-label', `${opts.title || sel.title || '颜色'}：${text}${hex ? ` ${hex}` : ''}`);
    trigger.title = `${opts.title || sel.title || '颜色'}：${text}${hex ? ` ${hex}` : ''}`;
  }
  function applyValue(hex) {
    let val = hex || '';
    let label = '';
    if (hex) {
      const preset = ALL_SWATCHES.find((s) => normHex(s.hex) === normHex(hex));
      // 优先沿用 select 中已有选项（旧语义名 primary/danger 等）；否则用 HEX 值
      const named = Object.keys(NAME_HEX).find((k) => NAME_HEX[k] === normHex(hex));
      const existingNamed = named && Array.from(sel.options).some((o) => o.value === named);
      if (existingNamed) { val = named; label = ALL_SWATCHES.find((s) => normHex(s.hex) === NAME_HEX[named])?.name || named; }
      else { val = ensureOption(sel, hex, preset ? preset.name : hex); label = preset ? preset.name : hex; }
    }
    sel.value = val;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    syncLabel();
  }
  const picker = createColorPicker({
    wide: true,
    allowAlpha: !!opts.allowAlpha,
    allowClear: opts.allowClear !== false,
    clearLabel: opts.clearLabel || (opts.allowClear === false ? '默认' : '清除'),
    onCommit: (hex) => applyValue(hex),
  });
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const openNow = !picker.el.classList.contains('open');
    picker.close();
    if (openNow) {
      const cur = resolvedHex(curValue()) || (isHex(curValue()) ? curValue() : '');
      picker.open(trigger, cur);
      picker.el.style.minWidth = '320px';
    }
  });
  sel.addEventListener('change', syncLabel);
  // 面板挂在受控容器外，跟随 body 定位
  document.body.appendChild(picker.el);
  syncLabel();
  // 外部直接改 select.value（脚本/测试）后同步显示
  Object.defineProperty(sel, '__cpSync', { value: syncLabel, configurable: true });
  sel._cpTrigger = trigger;
  return trigger;
}

function enhance(input) {
  if (!input || input.dataset.cpEnhanced) return;
  input.dataset.cpEnhanced = '1';
  input.classList.add('cp-input');

  const wrap = document.createElement('span');
  wrap.className = 'cp-wrap';
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);

  const swatch = document.createElement('button');
  swatch.type = 'button';
  swatch.className = 'cp-swatch';
  swatch.title = '打开颜色选择器';
  swatch.setAttribute('aria-label', '打开颜色选择器');
  wrap.appendChild(swatch);

  const allowAlpha = input.dataset.colorAlpha === '1' || input.dataset.colorAlpha === 'true';
  const picker = createColorPicker({
    allowAlpha,
    allowClear: true,
    clearLabel: input.dataset.clearLabel || '清除',
    onCommit: (hex) => {
      input.value = hex;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      syncSwatch();
    },
  });
  wrap.appendChild(picker.el);

  function syncSwatch() {
    const v = input.value.trim();
    const hex = isHex(v) ? normHex(v) : '';
    swatch.style.background = hex || 'transparent';
    swatch.classList.toggle('empty', !hex);
  }
  swatch.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = !picker.el.classList.contains('open');
    closeAll();
    if (willOpen) {
      picker.el.style.position = '';
      picker.el.style.left = '';
      picker.el.style.top = '';
      picker.el.style.minWidth = '';
      picker.open(swatch, input.value.trim());
    }
  });
  input.addEventListener('input', syncSwatch);
  input.addEventListener('change', syncSwatch);
  syncSwatch();
}

export function initColorPickers(ids) {
  (ids || []).forEach((id) => enhance($(id)));
}

export { PRESETS };
