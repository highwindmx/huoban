// U1 外壳交互：文件菜单 / 功能区选项卡 / 左侧导航分段 / 右侧图标栏与任务窗格 / 设置对话框
// 外观主题、最近文档渲染、界面状态持久化（app_state.json / recent.json，不写进 .hb）。
// 零构建：直接操作 DOM；业务动作通过 id 委托给既有按钮（app.js 负责绑定），不重复实现业务逻辑。

import { loadState, patchState, flushStateNow, loadRecent, removeRecent, onRecentChange, getRecent } from './store.js';
import { initRibbonCustom } from './ribbon.js';
import { initShortcuts, openShortcuts, closeShortcuts, isShortcutsOpen } from './shortcuts.js';
import { toast } from './feedback.js';

const $ = (id) => document.getElementById(id);

// data-cmd → 既有按钮 id（同一动作在功能区/菜单多处出现时复用同一实现）
const CMD_TARGET = {
  new: 'btn-new',
  open: 'btn-open',
  demo: 'btn-demo',
  save: 'btn-save',
  'export-center': 'btn-export-center',
  'export-pptx': 'btn-export-pptx',
  'export-pdf': 'btn-export-pdf',
  present: 'btn-present',
  'add-text': 'btn-add-text',
  'add-table': 'btn-add-table',
  'refs-pick': 'btn-refs-pick',
  'refs-local': 'btn-refs-local',
  'refs-sync': 'btn-refs-sync',
  'history-clear': 'btn-history-clear',
  'add-image': 'btn-add-image',
  'add-shape': 'btn-add-shape',
  'master-view': 'btn-master-view',
  'import-image': 'btn-import-image',
  'add-slide': 'btn-add-slide',
  'add-header': 'btn-add-header',
  'add-footer': 'btn-add-footer',
  'add-caption': 'btn-add-caption',
  'add-refs': 'btn-add-refs',
  'apply-chrome': 'btn-apply-chrome',
  'refresh-data': 'btn-refresh-data',
  delete: 'btn-delete',
  'zoom-in': 'btn-zoom-in',
  'zoom-out': 'btn-zoom-out',
  'zoom-fit': 'btn-zoom-fit',
  'notes-toggle': 'btn-notes-toggle',
  prev: 'btn-prev',
  next: 'btn-next',
  'tpl-insert': 'btn-tpl-insert',
  'script-edit': 'btn-script-edit',
  'script-new': 'btn-script-new',
  'script-run': 'btn-script-run',
  'script-save': 'btn-script-save',
};

let stateReady = false; // 初始状态加载完成前不落盘（避免默认值覆盖已存状态）

function runCommand(cmd, sourceEl) {
  if (!cmd) return;
  if (cmd === 'settings') { openSettings(); return; }
  if (cmd === 'save-as') { window.dispatchEvent(new CustomEvent('hb:save-as')); return; } // 由 app.js 提供实现
  if (cmd === 'pane-props') { setPane('props'); return; }
  if (cmd === 'pane-data') { setPane('code'); return; }
  if (cmd === 'pane-annot') { setPane('annot'); return; }
  if (cmd === 'pane-annot-rule') {
    // v0.0.4：原「标注规则」窗格并入「标注」窗格；该入口打开标注并切到「本页」规则范围
    setPane('annot');
    window.dispatchEvent(new CustomEvent('hb:annot-filter', { detail: { filter: 'page' } }));
    return;
  }
  if (cmd === 'pane-script') {
    // V5.1 §4.2：脚本命令打开可拖动脚本浮窗，并定位到代码栏
    setPane('code');
    window.__hbScripts?.expand?.();
    return;
  }
  if (cmd === 'pane-refs') { setPane('refs'); return; }
  if (cmd === 'pane-structure') { window.__hb?.openStructureDialog?.(); return; }
  if (cmd === 'pane-history') {
    if (document.querySelector('.left-tab[data-left="history"]')) { showLeft('history'); return; }
    setPane('history'); return;
  }
  if (cmd === 'pane-review') {
    if (document.querySelector('.left-tab[data-left="review"]')) { showLeft('review'); return; }
    setPane('review'); return;
  }
  if (cmd === 'import-pptx' || cmd === 'import-docx') {
    window.dispatchEvent(new CustomEvent('hb:import', { detail: { kind: cmd === 'import-pptx' ? 'pptx' : 'docx' } }));
    return;
  }
  if (cmd === 'tab-design') { showTab('design'); return; }
  if (cmd === 'tab-help') { showTab('help'); return; }
  const id = CMD_TARGET[cmd];
  if (!id) return;
  const el = $(id);
  if (!el || el === sourceEl) return; // 自身即带 id 的按钮：原生 click 已触发业务监听
  el.click();
}

// ---------- 文件菜单 ----------
const fileBtn = $('btn-file-menu');
const fileMenu = $('file-menu');

function closeFileMenu() {
  if (!fileMenu || fileMenu.hidden) return;
  fileMenu.hidden = true;
  if (fileBtn) fileBtn.setAttribute('aria-expanded', 'false');
}
function toggleFileMenu() {
  if (!fileMenu) return;
  const open = fileMenu.hidden;
  fileMenu.hidden = !open;
  if (fileBtn) fileBtn.setAttribute('aria-expanded', String(open));
}

if (fileBtn && fileMenu) {
  fileBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleFileMenu(); });
  fileMenu.addEventListener('click', (e) => {
    if (e.target.closest('[data-cmd], [data-open-path], [data-remove-path]')) closeFileMenu();
  });
}
document.addEventListener('click', (e) => {
  if (!fileMenu || fileMenu.hidden) return;
  if (e.target.closest('#file-menu') || e.target.closest('#btn-file-menu')) return;
  closeFileMenu();
});

// ---------- 功能区选项卡 ----------
const tabs = Array.from(document.querySelectorAll('.tab[data-tab]'));
const panels = Array.from(document.querySelectorAll('.ribbon-panel[data-panel]'));

function showTab(name) {
  // V5.1 R25：旧 ribbonTab（data / annot）与未知值回落到「开始」
  if (!tabs.some((x) => x.dataset.tab === name)) name = 'start';
  tabs.forEach((t) => {
    const on = t.dataset.tab === name;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  panels.forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
  if (stateReady) patchState({ ribbonTab: name });
  requestAnimationFrame(syncRibbonOverflow);
}
tabs.forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));

// V5.1 R3 二次：窄窗口下功能区面板横向滚动兜底（组宽不收缩、不越界）。
// 滚轮上下滚动在面板可横向滚动时转为横向，并标记左右渐隐提示。
function syncRibbonOverflow() {
  panels.forEach((p) => {
    if (!p.classList.contains('active')) return;
    const max = p.scrollWidth - p.clientWidth;
    if (max <= 1) p.dataset.overflow = '';
    else if (p.scrollLeft <= 1) p.dataset.overflow = 'right';
    else if (p.scrollLeft >= max - 1) p.dataset.overflow = 'left';
    else p.dataset.overflow = 'both';
  });
}
panels.forEach((p) => {
  p.addEventListener('scroll', syncRibbonOverflow, { passive: true });
  p.addEventListener('wheel', (e) => {
    if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    if (p.scrollWidth <= p.clientWidth + 1) return;
    const step = e.deltaMode === 1 ? e.deltaY * 24 : e.deltaY;
    if ((step < 0 && p.scrollLeft <= 0) || (step > 0 && p.scrollLeft >= p.scrollWidth - p.clientWidth)) return;
    p.scrollLeft += step;
    e.preventDefault();
    syncRibbonOverflow();
  }, { passive: false });
});
window.addEventListener('resize', syncRibbonOverflow);

// ---------- 左侧导航分段（幻灯片 / 大纲） ----------
const leftTabs = Array.from(document.querySelectorAll('.left-tab[data-left]'));
function showLeft(name) {
  leftTabs.forEach((t) => {
    const on = t.dataset.left === name;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.left-body[data-left-body]').forEach((b) => {
    b.hidden = b.dataset.leftBody !== name;
  });
  if (stateReady) patchState({ leftTab: name });
  window.dispatchEvent(new CustomEvent('hb:left-change', { detail: { name } }));
}
leftTabs.forEach((t) => t.addEventListener('click', () => showLeft(t.dataset.left)));

// ---------- 右侧图标栏 + 任务窗格 ----------
const railBtns = Array.from(document.querySelectorAll('.rail-btn[data-pane]'));
const paneWrap = $('pane-wrap');
const taskPanes = Array.from(document.querySelectorAll('.task-pane[data-pane]'));
let activePane = 'props';

function setPane(name) {
  // V5.1 R31/R32：历史与审阅已迁到左栏，旧调用自动转左栏标签
  if (name === 'history' || name === 'review') { showLeft(name); return; }
  // V5.1 R31：旧 pane id 兼容（data / script → code；annot-rule → annot）
  if (name === 'data' || name === 'script') name = 'code';
  if (name === 'annot-rule') name = 'annot';
  activePane = name;
  if (paneWrap) paneWrap.classList.remove('collapsed');
  railBtns.forEach((b) => {
    const on = b.dataset.pane === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  taskPanes.forEach((p) => p.classList.toggle('active', p.dataset.pane === name && !p.hidden));
  if (stateReady) patchState({ pane: name });
  window.dispatchEvent(new CustomEvent('hb:pane-change', { detail: { pane: name } }));
}
// #5：分段条点击 → 切换到对应子窗格
document.querySelectorAll('.ds-subtab').forEach((b) => b.addEventListener('click', () => setPane(b.dataset.dsSub)));
function collapsePane() {
  activePane = '';
  if (paneWrap) paneWrap.classList.add('collapsed');
  railBtns.forEach((b) => { b.classList.remove('active'); b.setAttribute('aria-pressed', 'false'); });
  taskPanes.forEach((p) => p.classList.remove('active'));
  if (stateReady) patchState({ pane: '' });
}
railBtns.forEach((b) => b.addEventListener('click', () => {
  const name = b.dataset.pane;
  if (!paneWrap.classList.contains('collapsed') && activePane === name) collapsePane();
  else setPane(name);
}));
document.querySelectorAll('[data-pane-close]').forEach((b) => b.addEventListener('click', collapsePane));

// ---------- 外观主题（亮色纸白 / 暗色墨夜 / 跟随系统；只切外壳，不动文档画布） ----------
const THEME_MODES = ['light', 'dark', 'system'];
let themeMode = 'light';
const darkMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function resolveTheme(mode) {
  if (mode === 'system') return darkMedia && darkMedia.matches ? 'dark' : 'light';
  return mode === 'dark' ? 'dark' : 'light';
}
function applyThemeMode(mode, persist = true) {
  themeMode = THEME_MODES.includes(mode) ? mode : 'light';
  const actual = resolveTheme(themeMode);
  document.documentElement.setAttribute('data-ui-theme', actual);
  document.documentElement.setAttribute('data-ui-theme-mode', themeMode);
  const sel = $('ui-theme-mode');
  if (sel) sel.value = themeMode;
  const btn = $('btn-theme-toggle');
  if (btn) {
    btn.textContent = actual === 'dark' ? '☀' : '☾';
    btn.title = actual === 'dark' ? '切换到亮色外观' : '切换到暗色外观';
  }
  if (persist && stateReady) patchState({ uiTheme: themeMode });
}
function toggleTheme() {
  const next = resolveTheme(themeMode) === 'dark' ? 'light' : 'dark';
  applyThemeMode(next, true);
}
if (darkMedia && darkMedia.addEventListener) {
  darkMedia.addEventListener('change', () => {
    if (themeMode === 'system') applyThemeMode('system', false);
  });
}
const themeToggle = $('btn-theme-toggle');
if (themeToggle) themeToggle.addEventListener('click', toggleTheme);
const themeSelect = $('ui-theme-mode');
if (themeSelect) themeSelect.addEventListener('change', () => applyThemeMode(themeSelect.value, true));

// ---------- 最近文档渲染 ----------
function esc(s) {
  return String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}
function baseName(p) {
  const s = String(p || '').replace(/\\/g, '/');
  return s.slice(s.lastIndexOf('/') + 1) || s;
}
function relTime(iso) {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const sec = Math.max(0, (Date.now() - t) / 1000);
  if (sec < 60) return '刚刚';
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时前`;
  if (sec < 86400 * 7) return `${Math.floor(sec / 86400)} 天前`;
  const d = new Date(t);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

function renderRecent(items) {
  const list = Array.isArray(items) ? items : getRecent();

  // 文件菜单内的最近文档段
  const sep = $('file-menu-recent-sep');
  const box = $('file-menu-recent');
  if (sep && box) {
    if (!list.length) {
      sep.hidden = true;
      box.hidden = true;
      box.innerHTML = '';
    } else {
      sep.hidden = false;
      box.hidden = false;
      box.innerHTML = '<div class="menu-recent-head">最近文档</div>' + list.map((it) => {
        const missing = it.exists === false;
        const title = it.title || baseName(it.path);
        return `<div class="menu-recent-row">
          <button class="menu-recent-item${missing ? ' missing' : ''}" data-open-path="${esc(it.path)}" title="${esc(it.path)}">
            <span class="mr-name">${esc(title)}</span>
            <span class="mr-meta">${missing ? '文件已移动' : esc(relTime(it.openedAt))}</span>
          </button>
          <button class="menu-recent-del" data-remove-path="${esc(it.path)}" title="从列表移除">×</button>
        </div>`;
      }).join('');
    }
  }

  // 欢迎页（无文档时）的最近文件
  const wbox = $('welcome-recent-list');
  if (wbox) {
    if (!list.length) {
      wbox.innerHTML = '<div class="hint">暂无最近文件</div>';
    } else {
      wbox.innerHTML = list.map((it) => {
        const missing = it.exists === false;
        const title = it.title || baseName(it.path);
        return `<div class="welcome-recent-row${missing ? ' missing' : ''}">
          <button class="welcome-recent-open" data-open-path="${esc(it.path)}" title="${esc(it.path)}">
            <span class="wr-name">${esc(title)}</span>
            <span class="wr-path">${esc(it.path)}</span>
          </button>
          <span class="wr-time">${missing ? '文件已移动' : esc(relTime(it.openedAt))}</span>
          <button class="wr-del" data-remove-path="${esc(it.path)}" title="从列表移除">×</button>
        </div>`;
      }).join('');
    }
  }
}
onRecentChange(renderRecent);

// ---------- 设置对话框 ----------
const settingsDialog = $('settings-dialog');
function showSetPage(name) {
  document.querySelectorAll('.set-nav-item').forEach((b) => {
    const on = b.dataset.setPage === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.set-page').forEach((p) => p.classList.toggle('active', p.dataset.setPage === name));
  if (stateReady) patchState({ settingsPage: name });
}
document.querySelectorAll('.set-nav-item').forEach((b) => b.addEventListener('click', () => showSetPage(b.dataset.setPage)));
function openSettings() {
  if (!settingsDialog) return;
  settingsDialog.hidden = false;
  window.dispatchEvent(new CustomEvent('hb:settings-open'));
  const first = settingsDialog.querySelector('input, select, button');
  if (first) first.focus();
}
function closeSettings() {
  if (settingsDialog) settingsDialog.hidden = true;
}
if (settingsDialog) {
  settingsDialog.addEventListener('click', (e) => {
    if (e.target === settingsDialog) closeSettings();
  });
  const closeBtn = $('btn-settings-close');
  if (closeBtn) closeBtn.addEventListener('click', closeSettings);
  const openBtns = Array.from(document.querySelectorAll('[data-open-settings]'));
  openBtns.forEach((b) => b.addEventListener('click', openSettings));
}

// ---------- 全局委托：最近文档打开 / 移除 + data-cmd ----------
document.addEventListener('click', (e) => {
  const openEl = e.target.closest('[data-open-path]');
  if (openEl) {
    e.preventDefault();
    const path = openEl.dataset.openPath;
    closeFileMenu();
    window.dispatchEvent(new CustomEvent('hb:open-path', { detail: { path } }));
    return;
  }
  const rmEl = e.target.closest('[data-remove-path]');
  if (rmEl) {
    e.preventDefault();
    e.stopPropagation();
    removeRecent(rmEl.dataset.removePath);
    return;
  }
  const el = e.target.closest('[data-cmd]');
  if (!el || el.disabled) return;
  runCommand(el.dataset.cmd, el);
});

// ---------- U6：命令面板 / F1 快捷键总表 / 专注模式 / 功能区折叠 / 自绘标题栏 ----------
let paletteRef = null;
function attachPalette(p) { paletteRef = p; }

function toggleRibbonCollapsed(force) {
  const next = typeof force === 'boolean' ? force : !document.documentElement.classList.contains('ribbon-collapsed');
  document.documentElement.classList.toggle('ribbon-collapsed', next);
  document.body.classList.toggle('ribbon-collapsed', next);
  if (stateReady) patchState({ ribbonCollapsed: next });
  return next;
}

function toggleFocusMode(force) {
  const next = typeof force === 'boolean' ? force : !document.body.classList.contains('focus-mode');
  document.body.classList.toggle('focus-mode', next);
  const hint = $('focus-exit');
  if (hint) hint.hidden = !next;
  const btn = $('btn-focus-mode');
  if (btn) btn.setAttribute('aria-pressed', String(next));
  try { window.__hb?.canvas?.applyScale?.(); } catch (_) { /* 画布尚未初始化 */ }
  if (next) {
    const exitBtn = $('focus-exit');
    if (exitBtn) exitBtn.focus();
  }
  return next;
}

async function applyCustomTitlebar(enabled, persist = true) {
  const on = !!enabled;
  let r = null;
  try { r = await invokeWindow('set_custom_titlebar', { enabled: on }); } catch (_) { r = { ok: false, error: '命令不可用' }; }
  // 无头/不支持环境：mock 返回 {ok:true} 正常生效；显式失败则回退
  if (r && r.ok === false) {
    document.documentElement.classList.remove('custom-titlebar');
    const controls = $('win-controls');
    if (controls) controls.hidden = true;
    const chk = $('chk-custom-titlebar');
    if (chk) chk.checked = false;
    toast(`自绘标题栏不可用：${r.error || '当前环境不支持'}`, { type: 'fail' });
    return false;
  }
  document.documentElement.classList.toggle('custom-titlebar', on);
  const controls = $('win-controls');
  if (controls) controls.hidden = !on;
  const chk = $('chk-custom-titlebar');
  if (chk) chk.checked = on;
  if (persist && stateReady) patchState({ customTitlebar: on });
  return true;
}

async function invokeWindow(cmd, args) {
  if (window.__TAURI__?.core?.invoke) return window.__TAURI__.core.invoke(cmd, args || {});
  return { ok: true };
}

function bindU6Shell() {
  initShortcuts();

  // 标题栏搜索框（占位文案「搜索命令、页面、块、模板」，点击打开命令面板）
  $('cmd-search-box')?.addEventListener('click', () => paletteRef?.open());

  // 帮助按钮
  $('btn-help-shortcuts')?.addEventListener('click', () => openShortcuts());
  $('btn-shortcuts-ribbon')?.addEventListener('click', () => openShortcuts());
  $('btn-focus-mode')?.addEventListener('click', () => toggleFocusMode());
  $('focus-exit')?.addEventListener('click', () => toggleFocusMode(false));

  // 设置：自绘标题栏 / 草稿恢复
  const chkTitlebar = $('chk-custom-titlebar');
  if (chkTitlebar) chkTitlebar.addEventListener('change', () => applyCustomTitlebar(chkTitlebar.checked, true));
  const chkRecover = $('chk-auto-recover');
  if (chkRecover) chkRecover.addEventListener('change', () => patchState({ autoRecover: chkRecover.checked }));

  // 自绘标题栏的窗口控制
  $('btn-win-min')?.addEventListener('click', () => invokeWindow('win_minimize'));
  $('btn-win-max')?.addEventListener('click', () => invokeWindow('win_toggle_maximize'));
  $('btn-win-close')?.addEventListener('click', () => invokeWindow('win_close'));
  const titlebar = document.querySelector('.titlebar');
  if (titlebar) {
    titlebar.addEventListener('dblclick', (e) => {
      if (!document.documentElement.classList.contains('custom-titlebar')) return;
      if (e.target.closest('button, input')) return;
      invokeWindow('win_toggle_maximize');
    });
  }

  // 捕获阶段：先于 app.js 的 document keydown 处理全局快捷键，避免编辑态/选中态抢先响应
  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = (e.key || '').toLowerCase();
    if (ctrl && !e.altKey && !e.shiftKey && k === 'k') {
      e.preventDefault(); e.stopPropagation();
      if (paletteRef?.isOpen()) paletteRef.close(); else paletteRef?.open();
      return;
    }
    if (e.key === 'F1' && !ctrl && !e.altKey) {
      e.preventDefault(); e.stopPropagation();
      openShortcuts();
      return;
    }
    if (ctrl && e.key === 'F1') {
      e.preventDefault(); e.stopPropagation();
      toggleRibbonCollapsed();
      return;
    }
    if (ctrl && e.shiftKey && !e.altKey && k === 'h') {
      e.preventDefault(); e.stopPropagation();
      toggleFocusMode();
      return;
    }
    if (ctrl && e.shiftKey && !e.altKey && (k === 'c' || k === 'v')) {
      const fp = window.__hb?.formatPainter;
      const ae = document.activeElement;
      if (fp && !(ae && (ae.isContentEditable || /^(INPUT|TEXTAREA)$/.test(ae.tagName || '')))) {
        e.preventDefault(); e.stopPropagation();
        if (k === 'c') fp.copy(); else fp.paste();
        return;
      }
    }
    if (e.altKey && e.shiftKey && !ctrl && ['1', '2', '3', '4', '5'].includes(e.key)) {
      e.preventDefault(); e.stopPropagation();
      // V5.1 R32：Alt+Shift+1..5 切左栏（幻灯片 / 大纲 / 历史 / 审阅 / 查找）
      const leftMap = { 1: 'slides', 2: 'outline', 3: 'history', 4: 'review', 5: 'find' };
      if (leftMap[e.key]) showLeft(leftMap[e.key]);
      return;
    }
    if (e.altKey && !ctrl && !e.shiftKey && ['1', '2', '3', '4', '5'].includes(e.key)) {
      e.preventDefault(); e.stopPropagation();
      // V5.1 §4.1：Alt+1 属性 / Alt+2 代码 / Alt+3 标注 / Alt+4 标注（本页规则）/ Alt+5 文献
      if (e.key === '4') {
        setPane('annot');
        window.dispatchEvent(new CustomEvent('hb:annot-filter', { detail: { filter: 'page' } }));
        return;
      }
      const paneMap = { 1: 'props', 2: 'code', 3: 'annot', 5: 'refs' };
      if (paneMap[e.key]) setPane(paneMap[e.key]);
      return;
    }
    if (e.key === 'Escape') {
      if (isShortcutsOpen()) { e.preventDefault(); e.stopPropagation(); closeShortcuts(); return; }
      if (paletteRef?.isOpen()) { e.preventDefault(); e.stopPropagation(); paletteRef.close(); return; }
      if (window.__hbRefs?.handleEscape?.()) { e.preventDefault(); e.stopPropagation(); return; }
      const ird = $('import-report-dialog');
      if (ird && !ird.hidden) { e.preventDefault(); e.stopPropagation(); ird.hidden = true; return; }
      if (document.body.classList.contains('focus-mode')) { e.preventDefault(); e.stopPropagation(); toggleFocusMode(false); return; }
    }
  }, true);
}
bindU6Shell();

// ---------- 键盘：Esc 关闭浮层（挂 window：覆盖真实按键与无头脚本派发到 window 的事件） ----------
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const rc = window.__ribbonCustom;
    if (rc && rc.isOpen && rc.isOpen()) { rc.close(); e.stopPropagation(); return; }
    const rd = $('ribbon-dialog');
    if (rd && !rd.hidden) { rd.hidden = true; e.stopPropagation(); return; }
    if (settingsDialog && !settingsDialog.hidden) { closeSettings(); e.stopPropagation(); return; }
    const exd = $('export-dialog');
    if (exd && !exd.hidden && !window.__hbExport?.isRunning()) { exd.hidden = true; e.stopPropagation(); return; }
    if (fileMenu && !fileMenu.hidden) { closeFileMenu(); e.stopPropagation(); return; }
  }
  if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'f' || e.key === 'F')) {
    e.preventDefault();
    toggleFileMenu();
  }
});

// 卸载前立即落盘未保存的界面状态
window.addEventListener('beforeunload', flushStateNow);

// ---------- 初始状态（先应用默认值，再异步覆盖为已持久化状态） ----------
showTab('start');
showLeft('slides');
setPane('props');
applyThemeMode('light', false);

async function initShell() {
  const st = await loadState();
  applyThemeMode(st.uiTheme || 'light', false);
  // V5.1 R31：旧状态容错（data/script → code；structure 收起；history/review 转左栏）
  let savedPane = typeof st.pane === 'string' ? st.pane : 'props';
  if (savedPane === 'structure') savedPane = '';
  if (savedPane === 'data' || savedPane === 'script') savedPane = 'code';
  if (savedPane === 'annot-rule') savedPane = 'annot';
  if (savedPane === 'history' || savedPane === 'review') { showLeft(savedPane); savedPane = 'props'; }
  if (savedPane !== 'props') {
    if (savedPane === '') collapsePane(); else setPane(savedPane);
  }
  const LEFT_VALID = ['slides', 'outline', 'history', 'review', 'find'];
  if (st.leftTab && st.leftTab !== 'slides' && LEFT_VALID.includes(st.leftTab)) showLeft(st.leftTab);
  if (st.ribbonTab && st.ribbonTab !== 'start') showTab(st.ribbonTab);
  if (st.ribbonCollapsed) toggleRibbonCollapsed(true);
  if (st.customTitlebar) applyCustomTitlebar(true, false);
  if (st.settingsPage) showSetPage(st.settingsPage);
  const chkRecover = $('chk-auto-recover');
  if (chkRecover) chkRecover.checked = st.autoRecover !== false;
  stateReady = true;
  // U2+：功能区自定义（排序 / 显隐）在状态就绪后应用，改动写入 app_state.json
  window.__ribbonCustom = initRibbonCustom(st.ribbonCustom || null, {
    onPersist: (m) => patchState({ ribbonCustom: m }),
    onTabHidden: (id) => showTab(id),
    onApplied: () => requestAnimationFrame(syncRibbonOverflow),
  });
  await loadRecent();
}
initShell();

// 供无头断言与后续阶段使用
window.__shell = {
  showTab, showLeft, setPane, collapsePane, openSettings, closeSettings, runCommand, showSetPage,
  getLeft: () => document.querySelector('.left-tab.active[data-left]')?.dataset.left || 'slides',
  renderRecent, reloadRecent: loadRecent, applyThemeMode, toggleTheme,
  // U6
  attachPalette,
  getPalette: () => paletteRef,
  openShortcuts, closeShortcuts,
  toggleFocusMode,
  isFocusMode: () => document.body.classList.contains('focus-mode'),
  toggleRibbonCollapsed,
  isRibbonCollapsed: () => document.documentElement.classList.contains('ribbon-collapsed'),
  syncRibbonOverflow,
  applyCustomTitlebar,
};
// app.js 若先于外壳完成初始化，可通过 window.__hbPalette 补挂命令面板
if (window.__hbPalette) attachPalette(window.__hbPalette);
