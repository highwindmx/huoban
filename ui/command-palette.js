// U6 命令面板（Ctrl+K）：检索并执行全部功能区/文件菜单命令，以及页面、块、规则、脚本、模板。
// 只做导航与命令执行，不直接执行脚本或规则表达式。模糊匹配支持子序列与拼音首字母（如 sx → 刷新）。
// 最近使用的命令置顶（落 app_state.paletteRecent，不写进 .hb）。

import { getState, patchState } from './store.js';

const $ = (id) => document.getElementById(id);

const CATS = [
  { id: 'all', label: '全部' },
  { id: 'cmd', label: '命令' },
  { id: 'page', label: '页面' },
  { id: 'block', label: '块' },
  { id: 'rule', label: '规则' },
  { id: 'script', label: '脚本' },
  { id: 'template', label: '模板' },
];

const TYPE_LABELS = {
  text: '文本', image: '图片', chart: '图表', table: '表格',
  header: '页眉', footer: '页脚', caption: '图题', refs: '参考文献',
};

// 显式快捷键（与 app.js / shell.js / present.js 绑定一致）
const SHORTCUT_BY_CMD = {
  new: 'Ctrl+N', open: 'Ctrl+O', demo: '', save: 'Ctrl+S', 'save-as': 'Ctrl+Shift+S',
  'export-center': 'Ctrl+Shift+E', present: 'F5', 'refresh-data': 'Ctrl+Alt+R',
  'add-slide': 'Ctrl+M', prev: 'PageUp', next: 'PageDown',
};
const SHORTCUT_BY_ID = {
  'btn-save': 'Ctrl+S', 'btn-undo': 'Ctrl+Z', 'btn-redo': 'Ctrl+Y',
  'btn-new-tab': 'Ctrl+N', 'btn-export-center': 'Ctrl+Shift+E',
  'btn-refresh-data': 'Ctrl+Alt+R', 'btn-bold': 'Ctrl+B',
  'btn-add-slide': 'Ctrl+M', 'btn-present': 'F5',
};
const RECENT_MAX = 6;

// ---------- 拼音首字母（Intl.Collator pinyin 排序，按声母边界反查） ----------
const PY_BOUNDS = [
  ['a', '阿'], ['b', '八'], ['c', '擦'], ['d', '搭'], ['e', '蛾'], ['f', '发'], ['g', '噶'],
  ['h', '哈'], ['j', '击'], ['k', '咔'], ['l', '拉'], ['m', '妈'], ['n', '拿'], ['o', '哦'],
  ['p', '趴'], ['q', '七'], ['r', '然'], ['s', '撒'], ['t', '他'], ['w', '挖'], ['x', '夕'],
  ['y', '压'], ['z', '匝'],
];
let pinyinCollator = null;
let pinyinCollatorTried = false;
const pyCache = new Map();

function getCollator() {
  if (pinyinCollatorTried) return pinyinCollator;
  pinyinCollatorTried = true;
  try { pinyinCollator = new Intl.Collator('zh-Hans-CN-u-co-pinyin'); } catch (_) { pinyinCollator = null; }
  return pinyinCollator;
}
function initialOf(ch) {
  if (pyCache.has(ch)) return pyCache.get(ch);
  let out = ch.toLowerCase();
  if (/[\u3400-\u9fff]/.test(ch)) {
    const col = getCollator();
    out = '';
    if (col) {
      for (const [k, b] of PY_BOUNDS) {
        try { if (col.compare(ch, b) >= 0) out = k; } catch (_) { /* 忽略比较失败 */ }
      }
    }
  }
  pyCache.set(ch, out);
  return out;
}
function initialsOf(s) {
  let out = '';
  for (const ch of String(s || '')) if (ch.trim()) out += initialOf(ch);
  return out;
}

function esc(s) {
  return String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}

function cleanTitle(s) {
  return String(s || '').replace(/（[^（）]*）/g, '').replace(/\([^()]*\)/g, '').trim();
}

function shortcutFromTitle(title) {
  const m = String(title || '').match(/[（(]([^（）()]*(?:Ctrl|Alt|Shift|F\d)[^（）()]*)[）)]/);
  return m ? m[1].trim() : '';
}

function ribbonTabLabel(panel) {
  const id = panel?.dataset?.panel || '';
  const tab = document.querySelector(`.tab[data-tab="${id}"]`);
  const raw = (tab?.textContent || '').trim();
  return raw ? raw.replace(/^开始$/, '开始') : id;
}

function isRibbonItemHidden(btn) {
  if (!btn) return true;
  if (btn.hidden || btn.style.display === 'none') return true;
  const g = btn.closest('.rgroup');
  if (g && (g.hidden || g.style.display === 'none')) return true;
  return false;
}

function labelOf(btn) {
  if (btn.dataset.label) return btn.dataset.label.trim();
  // 去掉图标/kbd 子元素后再取文本，避免前缀符号影响标题与拼音首字母
  const clone = btn.cloneNode(true);
  clone.querySelectorAll('.ico, kbd').forEach((n) => n.remove());
  const txt = (clone.textContent || '').replace(/\s+/g, ' ').trim();
  const title = cleanTitle(btn.title);
  if (txt && /[\u4e00-\u9fff]/.test(txt) && txt.length <= 10) return txt;
  if (title) return title;
  return txt || btn.id || '命令';
}

function baseItem(partial) {
  const label = String(partial.label || '');
  const sub = String(partial.sub || '');
  const initials = partial.initials || initialsOf(label);
  return {
    uid: partial.uid,
    category: partial.category || 'cmd',
    label,
    sub,
    hint: partial.hint || '',
    keywords: partial.keywords || '',
    initials,
    labelLower: label.toLowerCase(),
    subLower: sub.toLowerCase(),
    run: partial.run,
    disabled: !!partial.disabled,
    reason: partial.reason || '',
  };
}

/** 扫描 DOM + 文档动态内容，构建全部可检索条目 */
function collectItems(ctx) {
  const items = [];
  const seen = new Map(); // actionKey → item
  const fileKbd = {};
  document.querySelectorAll('#file-menu [data-cmd]').forEach((el) => {
    const k = el.querySelector('kbd')?.textContent?.trim();
    if (k) fileKbd[el.dataset.cmd] = k;
  });

  function addCommand({ key, label, sub, hint, keywords, run, disabled, reason }) {
    if (!label) return null;
    const ex = seen.get(key);
    if (ex) {
      if (hint && !ex.hint) ex.hint = hint;
      if (sub && !ex.sub) { ex.sub = sub; ex.subLower = sub.toLowerCase(); }
      if (keywords) ex.keywords += ' ' + keywords;
      return ex;
    }
    const it = baseItem({ uid: `cmd:${key}`, category: 'cmd', label, sub, hint, keywords, run, disabled, reason });
    seen.set(key, it);
    items.push(it);
    return it;
  }

  // 1) 功能区按钮
  document.querySelectorAll('.ribbon .ribbon-panel[data-panel] .rbtn').forEach((btn) => {
    if (isRibbonItemHidden(btn)) return;
    const cmd = btn.dataset.cmd || '';
    const id = btn.id || '';
    if (!cmd && !id) return;
    const key = cmd || id;
    const tab = ribbonTabLabel(btn.closest('.ribbon-panel'));
    const group = (btn.closest('.rgroup')?.querySelector('.rgroup-title')?.textContent || '').trim();
    const label = labelOf(btn);
    const hint = (cmd && SHORTCUT_BY_CMD[cmd]) || (id && SHORTCUT_BY_ID[id]) || shortcutFromTitle(btn.title);
    const run = cmd
      ? () => window.__shell?.runCommand?.(cmd, null)
      : () => document.getElementById(id)?.click();
    addCommand({
      key, label, sub: group ? `${tab} · ${group}` : tab, hint,
      keywords: `${tab} ${group} ${id} ${cmd}`.trim(), run, disabled: !!btn.disabled,
      reason: btn.disabled ? (btn.title || '当前不可用') : '',
    });
  });

  // 2) 文件菜单项
  document.querySelectorAll('#file-menu .menu-item[data-cmd]').forEach((el) => {
    const cmd = el.dataset.cmd;
    const label = (el.textContent || '').replace(/\s+/g, ' ').replace(/Ctrl\+[A-Z+]+|F5/g, '').trim();
    const hint = fileKbd[cmd] || SHORTCUT_BY_CMD[cmd] || '';
    addCommand({
      key: cmd, label, sub: '文件', hint,
      keywords: `文件菜单 ${cmd}`, run: () => window.__shell?.runCommand?.(cmd, null),
    });
  });

  // 3) 快速访问 / 顶栏图标按钮（撤销、重做、主题、设置、新标签）
  document.querySelectorAll('#quick-row .qa-btn[id], .titlebar .tb-icon[data-cmd], #btn-new-tab, #btn-theme-toggle').forEach((btn) => {
    const cmd = btn.dataset.cmd || '';
    const id = btn.id || '';
    if (!cmd && !id) return;
    const key = cmd || id;
    const label = labelOf(btn);
    const hint = (cmd && SHORTCUT_BY_CMD[cmd]) || (id && SHORTCUT_BY_ID[id]) || shortcutFromTitle(btn.title);
    addCommand({
      key, label, sub: '全局', hint,
      keywords: `全局 快速访问 ${id} ${cmd}`.trim(),
      run: cmd ? () => window.__shell?.runCommand?.(cmd, null) : () => document.getElementById(id)?.click(),
      disabled: !!btn.disabled, reason: btn.disabled ? (btn.title || '当前不可用') : '',
    });
  });

  // 4) 平台级命令（不在功能区按钮里）
  const extra = [
    { key: 'u6-shortcuts', label: '快捷键总表', hint: 'F1', run: () => window.__shell?.openShortcuts?.() },
    { key: 'u6-focus', label: '专注模式', hint: 'Ctrl+Shift+H', run: () => window.__shell?.toggleFocusMode?.() },
    { key: 'u6-ribbon-collapse', label: '折叠功能区', hint: 'Ctrl+F1', run: () => window.__shell?.toggleRibbonCollapsed?.() },
    { key: 'save-as', label: '另存为…', hint: 'Ctrl+Shift+S', run: () => window.dispatchEvent(new CustomEvent('hb:save-as')) },
    { key: 'print-pdf', label: '打印 / 导出 PDF', hint: 'Ctrl+P', run: () => document.getElementById('btn-export-pdf')?.click() },
  ];
  for (const e of extra) {
    if (seen.has(e.key)) continue;
    // 按标签去重（例如「另存为…」已由文件菜单收录）
    if (items.some((it) => it.category === 'cmd' && it.label === e.label)) continue;
    addCommand({ ...e, sub: '全局', keywords: `全局 ${e.key}` });
  }

  // 5) 动态条目：页面 / 块 / 规则 / 脚本 / 模板
  const doc = ctx.getDoc?.();
  if (doc?.content?.slides?.length) {
    const slides = doc.content.slides;
    const curPage = ctx.getSlideIndex?.() ?? -1;
    slides.forEach((s, i) => {
      const title = (s.blocks || []).find((b) => b.type === 'text' && b.content?.text)?.content?.text || s.name || `第 ${i + 1} 页`;
      items.push(baseItem({
        uid: `page:${s.id || i}`, category: 'page',
        label: `第 ${i + 1} 页 · ${String(title).slice(0, 28)}`,
        sub: `${slides.length} 页 · ${(s.blocks || []).length} 块${i === curPage ? ' · 当前页' : ''}`,
        hint: i === curPage ? '当前' : '跳转',
        keywords: `页面 幻灯片 slide ${i + 1}`,
        run: () => ctx.gotoSlide?.(i),
      }));
    });
    slides.forEach((s, i) => {
      for (const b of s.blocks || []) {
        const c = b.content || {};
        const kind = TYPE_LABELS[b.type] || b.type;
        let summary = '';
        if (b.type === 'text') summary = String(c.text || '').slice(0, 30);
        else if (b.type === 'image') summary = String(c.alt || c.asset || '').split('/').pop();
        else if (b.type === 'chart') summary = String(c.title || c.chart_type || c.asset || '').replace(/^assets\//, '');
        else if (b.type === 'table') summary = String(c.title || c.source_id || '表格');
        else summary = String(c.text || c.title || '').slice(0, 24);
        items.push(baseItem({
          uid: `block:${i}:${b.id}`, category: 'block',
          label: `${kind}：${summary || b.id}`,
          sub: `第 ${i + 1} 页 · ${b.id} · ${b.layer || 'layout'}`,
          hint: '切页并选中',
          keywords: `块 ${b.id} ${b.type} ${kind} ${summary}`,
          run: () => { ctx.gotoSlide?.(i); ctx.selectBlock?.(b.id); },
        }));
      }
    });
  }
  if (doc?.annotations?.rules?.length) {
    for (const r of doc.annotations.rules) {
      const label = r.do?.label || r.do?.kind || r.when || r.id;
      items.push(baseItem({
        uid: `rule:${r.id}`, category: 'rule',
        label: `规则「${label}」· ${r.target || '—'}`,
        sub: `标注 · ${r.scope || 'point'} · when ${String(r.when || '').slice(0, 24)}`,
        hint: '打开标注窗格',
        keywords: `规则 标注 rule ${r.id} ${r.target} ${r.when} ${label}`,
        run: () => {
          ctx.setPane?.('annot');
          const el = document.querySelector(`#rule-list [data-rule-id="${String(r.id).replace(/"/g, '\\"')}"]`);
          if (el?.scrollIntoView) { try { el.scrollIntoView({ block: 'nearest' }); } catch (_) {} }
        },
      }));
    }
  }
  const scriptNames = ctx.getScripts?.() || [];
  for (const name of scriptNames) {
    items.push(baseItem({
      uid: `script:${name}`, category: 'script',
      label: `脚本 ${name}`,
      sub: '计算脚本 · 打开脚本窗格',
      hint: '打开',
      keywords: `脚本 script ${name}`,
      run: () => { ctx.setPane?.('script'); ctx.openScript?.(name); },
    }));
  }
  for (const t of ctx.getTemplates?.() || []) {
    items.push(baseItem({
      uid: `template:${t.id}`, category: 'template',
      label: `模板：${t.name || t.id}`,
      sub: t.desc ? `${t.desc}${t.pages ? ` · ${t.pages} 页` : ''}` : '新建文档',
      hint: '新建',
      keywords: `模板 template ${t.id} ${t.name || ''}`,
      run: () => ctx.openTemplate?.(t.id),
    }));
  }
  return items;
}

// ---------- 模糊匹配 ----------
function subseqScore(tok, text) {
  if (!tok || !text) return -1;
  let ti = 0;
  let first = -1;
  let prev = -1;
  let gaps = 0;
  for (let i = 0; i < text.length && ti < tok.length; i++) {
    if (text[i] === tok[ti]) {
      if (first < 0) first = i;
      if (prev >= 0) gaps += i - prev - 1;
      prev = i;
      ti++;
    }
  }
  if (ti < tok.length) return -1;
  return Math.max(8, 50 - first * 2 - gaps);
}

function scoreToken(tok, it) {
  const L = it.labelLower;
  const S = it.subLower;
  const K = it.keywords.toLowerCase();
  if (L === tok) return 220;
  if (L.startsWith(tok)) return 180;
  const idx = L.indexOf(tok);
  if (idx >= 0) return 140 - Math.min(idx, 20);
  if (it.initials && it.initials.startsWith(tok)) return 130;
  if (S.includes(tok)) return 90;
  if (it.initials && it.initials.includes(tok)) return 85;
  if (K.includes(tok)) return 70;
  const sq = subseqScore(tok, L);
  if (sq > 0) return sq;
  const si = subseqScore(tok, it.initials);
  if (si > 0) return Math.min(si, 44);
  return -1;
}

function scoreItem(tokens, it, recentMap) {
  let total = 0;
  if (!tokens.length) {
    total = 10;
  } else {
    for (const tok of tokens) {
      const s = scoreToken(tok, it);
      if (s < 0) return -1;
      total += s;
    }
  }
  const ri = recentMap.get(it.uid);
  if (ri !== undefined) total += 35 - ri * 3;
  if (it.category === 'cmd' && tokens.length) total += 5;
  return total;
}

// ---------- 面板控制器 ----------
export function initCommandPalette(ctx = {}) {
  const root = $('cmd-palette');
  const input = $('cp-input');
  const listEl = $('cp-list');
  const catsEl = $('cp-cats');
  const emptyEl = $('cp-empty');
  const box = root?.querySelector('.cp-box');

  let open = false;
  let lastFocus = null;
  let allItems = [];
  let visible = [];
  let category = 'all';
  let activeIdx = 0;

  function recentList() {
    const st = getState() || {};
    return Array.isArray(st.paletteRecent) ? st.paletteRecent.slice(0, RECENT_MAX) : [];
  }
  function pushRecent(uid) {
    const cur = recentList().filter((x) => x !== uid);
    cur.unshift(uid);
    patchState({ paletteRecent: cur.slice(0, RECENT_MAX) });
  }

  function renderCats() {
    if (!catsEl) return;
    catsEl.innerHTML = CATS.map((c) => `<button type="button" class="cp-cat${c.id === category ? ' active' : ''}" data-cp-cat="${c.id}" role="tab" aria-selected="${c.id === category}">${c.label}</button>`).join('');
  }

  function applyFilter() {
    const q = (input?.value || '').trim().toLowerCase();
    const tokens = q.split(/\s+/).filter(Boolean);
    const recents = recentList();
    const recentMap = new Map(recents.map((u, i) => [u, i]));
    const scored = [];
    for (const it of allItems) {
      if (category !== 'all' && it.category !== category) continue;
      const sc = scoreItem(tokens, it, recentMap);
      if (sc >= 0) scored.push({ it, sc, order: scored.length });
    }
    scored.sort((a, b) => (b.sc - a.sc) || (a.it.disabled - b.it.disabled) || (a.order - b.order));
    visible = scored.slice(0, 100).map((x) => x.it);
    activeIdx = visible.findIndex((it) => !it.disabled);
    if (activeIdx < 0) activeIdx = 0;
    renderList();
  }

  function renderList() {
    if (!listEl) return;
    const q = (input?.value || '').trim();
    if (!visible.length) {
      listEl.innerHTML = '';
      if (emptyEl) emptyEl.hidden = false;
      return;
    }
    if (emptyEl) emptyEl.hidden = true;
    const catLabel = Object.fromEntries(CATS.map((c) => [c.id, c.label]));
    listEl.innerHTML = visible.map((it, i) => {
      const badges = [];
      if (it.category !== 'cmd') badges.push(`<span class="cp-badge cat-${it.category}">${catLabel[it.category] || it.category}</span>`);
      else if (it.uid && recentList().includes(it.uid)) badges.push('<span class="cp-badge recent">最近</span>');
      return `<div class="cp-item${i === activeIdx ? ' active' : ''}${it.disabled ? ' disabled' : ''}" data-cp-idx="${i}" role="option" aria-selected="${i === activeIdx}" aria-disabled="${it.disabled}">
        <span class="cp-item-main">${badges.join('')}<span class="cp-label">${esc(it.label)}</span>${it.disabled && it.reason ? `<span class="cp-reason">${esc(it.reason)}</span>` : ''}</span>
        <span class="cp-item-side">${it.sub ? `<span class="cp-sub">${esc(it.sub)}</span>` : ''}${it.hint ? `<kbd class="cp-kbd">${esc(it.hint)}</kbd>` : ''}</span>
      </div>`;
    }).join('');
    const activeEl = listEl.querySelector('.cp-item.active');
    if (activeEl?.scrollIntoView) { try { activeEl.scrollIntoView({ block: 'nearest' }); } catch (_) {} }
    if (q && emptyEl) emptyEl.textContent = '没有匹配结果 · 试试「保存」「第 2 页」「刷新」';
  }

  function setActive(i) {
    if (!visible.length) return;
    let n = i;
    for (let tries = 0; tries < visible.length; tries++) {
      n = ((n % visible.length) + visible.length) % visible.length;
      if (!visible[n].disabled) break;
      n += i >= activeIdx ? 1 : -1;
    }
    activeIdx = n;
    listEl.querySelectorAll('.cp-item').forEach((el, idx) => {
      el.classList.toggle('active', idx === activeIdx);
      el.setAttribute('aria-selected', String(idx === activeIdx));
    });
    const activeEl = listEl.querySelector('.cp-item.active');
    if (activeEl?.scrollIntoView) { try { activeEl.scrollIntoView({ block: 'nearest' }); } catch (_) {} }
  }

  function moveActive(delta) {
    if (!visible.length) return;
    let n = activeIdx;
    for (let step = 0; step < visible.length; step++) {
      n = ((n + delta) % visible.length + visible.length) % visible.length;
      if (!visible[n].disabled) break;
    }
    activeIdx = n;
    listEl.querySelectorAll('.cp-item').forEach((el, idx) => {
      el.classList.toggle('active', idx === activeIdx);
      el.setAttribute('aria-selected', String(idx === activeIdx));
    });
    listEl.querySelector('.cp-item.active')?.scrollIntoView?.({ block: 'nearest' });
  }

  function setCategory(id) {
    if (!CATS.some((c) => c.id === id)) return;
    category = id;
    renderCats();
    applyFilter();
  }

  function cycleCategory(dir = 1) {
    const idx = CATS.findIndex((c) => c.id === category);
    const next = (idx + dir + CATS.length) % CATS.length;
    setCategory(CATS[next].id);
  }

  function close() {
    if (!open) return;
    open = false;
    if (root) root.hidden = true;
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus(); } catch (_) { /* 已移除 */ }
    }
    lastFocus = null;
  }

  function openPalette(initialQuery = '') {
    if (!root) return;
    if (!open) lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    open = true;
    root.hidden = false;
    category = 'all';
    allItems = collectItems(ctx);
    renderCats();
    if (input) input.value = initialQuery;
    applyFilter();
    if (input) {
      input.focus();
      try { input.select(); } catch (_) {}
    }
  }

  function executeIndex(i) {
    const it = visible[i];
    if (!it) return false;
    if (it.disabled) return false;
    if (it.category === 'cmd') pushRecent(it.uid);
    close();
    try { it.run?.(); } catch (e) { console.error('command palette execute failed', e); }
    return true;
  }

  function executeActive() { return executeIndex(activeIdx); }

  function bind() {
    if (!root) return;
    root.addEventListener('mousedown', (e) => { if (e.target === root) { e.preventDefault(); close(); } });
    catsEl?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cp-cat]');
      if (b) { e.preventDefault(); setCategory(b.dataset.cpCat); input?.focus(); }
    });
    listEl?.addEventListener('mousedown', (e) => {
      const row = e.target.closest('[data-cp-idx]');
      if (!row) return;
      e.preventDefault();
      const i = Number(row.dataset.cpIdx);
      if (!executeIndex(i)) { activeIdx = i; renderList(); }
    });
    input?.addEventListener('input', () => applyFilter());
    input?.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); moveActive(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveActive(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); executeActive(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'Tab') { e.preventDefault(); cycleCategory(e.shiftKey ? -1 : 1); }
    });
  }
  bind();

  return {
    open: openPalette,
    close,
    isOpen: () => open,
    setCategory,
    cycleCategory,
    getCategory: () => category,
    getItems: () => allItems.slice(),
    getVisible: () => visible.slice(),
    getVisibleLabels: () => visible.map((it) => it.label),
    getActiveIndex: () => activeIdx,
    query: (q) => { if (input) input.value = q; applyFilter(); },
    executeActive,
    executeIndex,
    moveActive,
  };
}
