// #10：右侧任务窗格与外壳（顶部标签页 / 功能区 / 底部信息栏）的规范化右键菜单，替代 WebView2 默认菜单。
// 接管 .pane-body 与 .tab-row / .ribbon / .ribbon-edit-bar / .statusbar；画布/文献窗格仍用各自已有的菜单。
// 菜单项按右键目标智能出现：输入框→剪切/复制/粘贴/全选；文本→复制；颜色框→复制颜色值。

let menu = null;

function ensureMenu() {
  if (menu) return menu;
  menu = document.createElement('div');
  menu.className = 'pane-ctx-menu';
  menu.id = 'pane-ctx-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-action]');
    if (!item || item.classList.contains('disabled')) return;
    hide();
    runAction(item.dataset.action);
  });
  document.addEventListener('click', (e) => {
    if (menu && !menu.hidden && !e.target.closest('#pane-ctx-menu')) hide();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu && !menu.hidden) { hide(); e.stopPropagation(); }
  }, true);
  return menu;
}

function hide() {
  if (menu) menu.hidden = true;
}

let lastTarget = null;
function itemsFor(target) {
  const field = isField(target);
  const isColor = target && target.id && /fill|stroke|-color|color-/.test(target.id);
  const hasText = !!(target && (target.value || target.textContent || '').trim());
  const items = [];
  if (field) {
    items.push({ action: 'cut', label: '剪切', kbd: 'Ctrl+X' });
    items.push({ action: 'copy', label: '复制', kbd: 'Ctrl+C' });
    items.push({ action: 'paste', label: '粘贴', kbd: 'Ctrl+V' });
    items.push({ action: 'selectAll', label: '全选', kbd: 'Ctrl+A' });
  } else {
    items.push({ action: 'copyText', label: '复制文本', disabled: !hasText });
  }
  if (isColor && isHex(target.value)) items.push({ action: 'copyColor', label: '复制颜色值' });
  return items;
}

function isHex(v) { return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(v || '').trim()); }

function isField(target) {
  return !!(target && (target.matches?.('input, textarea, select') || target.isContentEditable));
}

/** 外壳区域：顶部标签页 / 功能区 / 底部信息栏，全部使用自绘菜单 */
function chromeZone(target) {
  if (target?.closest?.('.tab-row, .ribbon, .ribbon-edit-bar')) return 'ribbon';
  if (target?.closest?.('.statusbar')) return 'status';
  return null;
}

function chromeItemsFor(target, zone) {
  const items = [];
  if (isField(target)) {
    items.push({ action: 'cut', label: '剪切', kbd: 'Ctrl+X' });
    items.push({ action: 'copy', label: '复制', kbd: 'Ctrl+C' });
    items.push({ action: 'paste', label: '粘贴', kbd: 'Ctrl+V' });
    items.push({ action: 'selectAll', label: '全选', kbd: 'Ctrl+A' });
  }
  if (zone === 'ribbon') {
    const editing = !!window.__ribbonCustom?.isEditing?.();
    items.push({ sep: true });
    items.push({ action: 'ribbonEditToggle', label: editing ? '退出编辑模式' : '编辑功能区（拖放）' });
    items.push({ action: 'ribbonCustom', label: '自定义功能区…' });
    items.push({ action: 'ribbonReset', label: '恢复默认布局' });
  } else {
    items.push({ action: 'copyStatus', label: '复制状态信息' });
  }
  return items;
}

function renderItems(items) {
  return items.map((it) => {
    if (it.sep) return '<div class="pane-ctx-sep" role="separator"></div>';
    return `<button class="pane-ctx-item${it.disabled ? ' disabled' : ''}" data-action="${it.action}" role="menuitem"><span>${it.label}</span>${it.kbd ? `<kbd>${it.kbd}</kbd>` : ''}</button>`;
  }).join('');
}

function showMenu(m, e) {
  m.hidden = false;
  const w = m.offsetWidth || 160, h = m.offsetHeight || 100;
  m.style.left = `${Math.max(4, Math.min((window.innerWidth || 1280) - w - 4, e.clientX))}px`;
  m.style.top = `${Math.max(4, Math.min((window.innerHeight || 800) - h - 4, e.clientY))}px`;
}

function runAction(action) {
  const t = lastTarget;
  try {
    if (action === 'copy') {
      const v = t?.selectionStart != null ? t.value.slice(t.selectionStart, t.selectionEnd) : (t?.value || t?.textContent || '');
      navigator.clipboard?.writeText(v);
    } else if (action === 'cut') {
      const v = t?.selectionStart != null ? t.value.slice(t.selectionStart, t.selectionEnd) : '';
      navigator.clipboard?.writeText(v);
      if (t?.setRangeText) t.setRangeText('', t.selectionStart, t.selectionEnd, 'end');
    } else if (action === 'paste') {
      navigator.clipboard?.readText().then((v) => {
        if (!t) return;
        if (t.setRangeText) t.setRangeText(v, t.selectionStart ?? t.value.length, t.selectionEnd ?? t.value.length, 'end');
      }).catch(() => {});
    } else if (action === 'selectAll') {
      t?.select?.();
    } else if (action === 'copyText') {
      navigator.clipboard?.writeText((t?.textContent || '').trim());
    } else if (action === 'copyColor') {
      navigator.clipboard?.writeText(t.value.trim());
    } else if (action === 'ribbonEditToggle') {
      window.__ribbonCustom?.setEditMode?.(!window.__ribbonCustom.isEditing());
    } else if (action === 'ribbonCustom') {
      window.__ribbonCustom?.open?.();
    } else if (action === 'ribbonReset') {
      window.__ribbonCustom?.reset?.();
    } else if (action === 'copyStatus') {
      const ids = ['status-data', 'doc-status', 'page-info'];
      const text = ids.map((id) => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' · ');
      navigator.clipboard?.writeText(text);
    }
  } catch (_) { /* 剪贴板不可用时静默 */ }
}

export function initPaneContext() {
  document.addEventListener('contextmenu', (e) => {
    const zone = chromeZone(e.target);
    const pane = e.target.closest?.('.pane-body');
    if (!zone && !pane) return; // 画布/文献等有自己的菜单
    e.preventDefault();
    e.stopPropagation();
    lastTarget = e.target;
    const m = ensureMenu();
    m.innerHTML = renderItems(zone ? chromeItemsFor(e.target, zone) : itemsFor(e.target));
    showMenu(m, e);
  });
}
