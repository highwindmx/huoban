// U1 外壳交互：文件菜单 / 功能区选项卡 / 左侧导航分段 / 右侧图标栏与任务窗格 / 设置对话框
// 外观主题、最近文档渲染、界面状态持久化（app_state.json / recent.json，不写进 .hb）。
// 零构建：直接操作 DOM；业务动作通过 id 委托给既有按钮（app.js 负责绑定），不重复实现业务逻辑。

import { loadState, patchState, flushStateNow, loadRecent, removeRecent, onRecentChange, getRecent } from './store.js';
import { initRibbonCustom } from './ribbon.js';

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
  'add-image': 'btn-add-image',
  'import-image': 'btn-import-image',
  'add-slide': 'btn-add-slide',
  'add-header': 'btn-add-header',
  'add-footer': 'btn-add-footer',
  'add-caption': 'btn-add-caption',
  'add-refs': 'btn-add-refs',
  'apply-chrome': 'btn-apply-chrome',
  'refresh-data': 'btn-refresh-data',
  'refresh-side': 'btn-refresh-data-side',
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
  if (cmd === 'pane-data') { setPane('data'); return; }
  if (cmd === 'pane-annot') { setPane('annot'); return; }
  if (cmd === 'pane-script') { setPane('script'); return; }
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
  tabs.forEach((t) => {
    const on = t.dataset.tab === name;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  panels.forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
  if (stateReady) patchState({ ribbonTab: name });
}
tabs.forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));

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
}
leftTabs.forEach((t) => t.addEventListener('click', () => showLeft(t.dataset.left)));

// ---------- 右侧图标栏 + 任务窗格 ----------
const railBtns = Array.from(document.querySelectorAll('.rail-btn[data-pane]'));
const paneWrap = $('pane-wrap');
const taskPanes = Array.from(document.querySelectorAll('.task-pane[data-pane]'));
let activePane = 'props';

function setPane(name) {
  activePane = name;
  if (paneWrap) paneWrap.classList.remove('collapsed');
  railBtns.forEach((b) => {
    const on = b.dataset.pane === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  taskPanes.forEach((p) => p.classList.toggle('active', p.dataset.pane === name));
  if (stateReady) patchState({ pane: name });
}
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
function openSettings() {
  if (!settingsDialog) return;
  settingsDialog.hidden = false;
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
  if (typeof st.pane === 'string' && st.pane !== 'props') {
    if (st.pane === '') collapsePane(); else setPane(st.pane);
  }
  if (st.leftTab && st.leftTab !== 'slides') showLeft(st.leftTab);
  if (st.ribbonTab && st.ribbonTab !== 'start') showTab(st.ribbonTab);
  stateReady = true;
  // U2+：功能区自定义（排序 / 显隐）在状态就绪后应用，改动写入 app_state.json
  window.__ribbonCustom = initRibbonCustom(st.ribbonCustom || null, {
    onPersist: (m) => patchState({ ribbonCustom: m }),
    onTabHidden: (id) => showTab(id),
  });
  await loadRecent();
}
initShell();

// 供无头断言与后续阶段使用
window.__shell = {
  showTab, showLeft, setPane, collapsePane, openSettings, closeSettings, runCommand,
  renderRecent, reloadRecent: loadRecent, applyThemeMode, toggleTheme,
};
