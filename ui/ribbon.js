// U2+ 功能区（顶部菜单）自定义：选项卡 / 组 / 命令的显隐与排序。
// 设计：不重建功能区 DOM（业务监听按 id 绑定），只对既有节点设置 CSS order / display，
// 因此所有既有按钮行为、tooltip、headless 断言保持不变。
// 模型存入 app_state.json 的 ribbonCustom（不写进 .hb 文档）：
//   { tabs:[{id,hidden}], groups:{ tabId:[{id,hidden,items:[{id,hidden}]}] } }
// 缺省/未知项按默认 DOM 顺序合并（旧存档向前兼容）。

import { DEFAULT_RIBBON_CUSTOM } from './ribbon-default.js';

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}

let defaults = null;   // { tabs:[{id,label}], groups:{tabId:[{id,title,items:[{id,label}]}]} }
let dom = null;        // { tabs: {id:{tabEl}}, panels:{tabId:{groups:[{id,el,bodyEl,items:[{id,el}]}]}} }
let model = null;      // 当前生效模型（含 hidden 与顺序）
let hooks = {};
let selectedTabId = 'start';
let initialized = false;

/** 颜色下拉被 attachColorSelect 隐藏后，用相邻 select 的 id / data-label 作为稳定标识与名称 */
function colorOwner(el) {
  if (!el?.classList?.contains('cp-trigger')) return null;
  const prev = el.previousElementSibling;
  if (prev?.matches?.('select')) return prev;
  const next = el.nextElementSibling;
  return next?.matches?.('select') ? next : null;
}
function itemId(el) {
  if (el.id) return el.id;
  const owner = colorOwner(el);
  if (owner?.id) return owner.id;
  const ctrl = el.querySelector?.('input,select,button');
  if (ctrl?.id) return ctrl.id;
  return `field:${itemLabel(el)}`;
}
function itemLabel(el) {
  const owner = colorOwner(el);
  if (owner?.dataset?.label) return owner.dataset.label;
  return (el.dataset.label || (el.textContent || '').trim().replace(/\s+/g, ' ') || el.id || '未命名').slice(0, 24);
}

function collectDom() {
  const tabs = {};
  const panels = {};
  document.querySelectorAll('.tab-row .tab[data-tab]').forEach((el) => {
    tabs[el.dataset.tab] = { tabEl: el, label: (el.textContent || '').trim() };
  });
  document.querySelectorAll('.ribbon > .ribbon-panel[data-panel]').forEach((panel) => {
    const tabId = panel.dataset.panel;
    if (!tabs[tabId]) return;
    const groups = [];
    panel.querySelectorAll(':scope > .rgroup').forEach((g, gi) => {
      const gid = `g${gi + 1}`;
      g.dataset.groupId = gid;
      const titleEl = g.querySelector('.rgroup-title');
      const bodyEl = g.querySelector('.rgroup-body');
      if (!bodyEl) return;
      const items = [];
      // 所有栅格直接子项均参与排序 / 显隐 / 拖放：按钮、分裂按钮、下拉框、勾选框、色块触发器、主题卡等
      Array.from(bodyEl.children).forEach((node) => {
        if (node.hidden || node.classList.contains('cp-select-hidden')) return; // 被色块替代的原 select
        const isSplit = node.classList.contains('split-btn');
        const mainEl = isSplit ? (node.querySelector('.rbtn') || node) : node;
        const iid = itemId(mainEl);
        node.dataset.itemId = iid;
        items.push({ id: iid, el: node, mainEl });
      });
      groups.push({ id: gid, el: g, bodyEl, items, title: titleEl ? (titleEl.textContent || '').trim() : '' });
    });
    panels[tabId] = { panelEl: panel, groups };
  });
  return { tabs, panels };
}

function buildDefaults() {
  dom = collectDom();
  const tabs = [];
  const groups = {};
  for (const [tabId, p] of Object.entries(dom.panels)) {
    tabs.push({ id: tabId, label: dom.tabs[tabId].label });
    groups[tabId] = p.groups.map((g) => ({
      id: g.id,
      title: g.title || '未命名组',
      items: g.items.map((it) => ({ id: it.id, label: itemLabel(it.mainEl || it.el) })),
    }));
  }
  return { tabs, groups };
}

// 新增控件在旧存档中的落位：插入到你手动布局的对应位置，而不是一律追加到组尾
const NEW_ITEM_ANCHORS = {
  'btn-bullet': { before: 'btn-align-left' },
  'btn-number': { before: 'btn-align-left' },
  'btn-indent-dec': { before: 'btn-align-left' },
  'btn-indent-inc': { before: 'btn-align-left' },
  'btn-line-dec': { after: 'btn-align-right' },
  'btn-line-inc': { after: 'btn-line-dec' },
  'text-line-height': { after: 'btn-line-inc' },
  'text-line-height-custom': { after: 'text-line-height' },
  'btn-insert-formula': { after: 'btn-add-refs' },
};

function mergeGroup(defG, savedG) {
  const sItems = Array.isArray(savedG?.items) ? savedG.items : [];
  const dMap = new Map(defG.items.map((i) => [i.id, i]));
  const seen = new Set();
  const items = [];
  for (const si of sItems) {
    const di = dMap.get(si?.id);
    if (!di || seen.has(di.id)) continue;
    seen.add(di.id);
    items.push({ id: di.id, hidden: !!si.hidden });
  }
  const added = [];
  for (const di of defG.items) if (!seen.has(di.id)) {
    items.push({ id: di.id, hidden: false });
    added.push(di.id);
  }
  for (const id of added) {
    const anchor = NEW_ITEM_ANCHORS[id];
    if (!anchor) continue;
    const from = items.findIndex((x) => x.id === id);
    if (from < 0) continue;
    const [it] = items.splice(from, 1);
    if (anchor.before) {
      const at = items.findIndex((x) => x.id === anchor.before);
      items.splice(at < 0 ? items.length : at, 0, it);
    } else {
      const at = items.findIndex((x) => x.id === anchor.after);
      items.splice(at < 0 ? items.length : at + 1, 0, it);
    }
  }
  return { id: defG.id, hidden: !!savedG?.hidden, items };
}

/** 合并存档与默认结构：保留存档顺序/显隐，补入新增项（缺失项按默认相对位置插入，不一律追加到末尾） */
function normalize(saved) {
  // 缺省 / 空存档使用定版默认布局（用户手动调整后的形式）；有存档仍以其为准
  const src = (saved && (Array.isArray(saved.tabs) || saved.groups)) ? saved : DEFAULT_RIBBON_CUSTOM;
  const out = { v: 2, tabs: [], groups: {} };
  const defTabs = new Map(defaults.tabs.map((t) => [t.id, t]));
  const sTabs = Array.isArray(src?.tabs) ? src.tabs : [];
  const seen = new Set();
  for (const st of sTabs) {
    const dt = defTabs.get(st?.id);
    if (!dt || seen.has(dt.id)) continue;
    seen.add(dt.id);
    out.tabs.push({ id: dt.id, hidden: !!st.hidden });
  }
  // 默认里有而存档缺失的标签页（如旧版存档无 review）：按默认相对位置插入
  defaults.tabs.forEach((dt, di) => {
    if (out.tabs.some((t) => t.id === dt.id)) return;
    let at = -1;
    for (let k = di + 1; k < defaults.tabs.length && at < 0; k++) {
      const j = out.tabs.findIndex((t) => t.id === defaults.tabs[k].id);
      if (j >= 0) at = j;
    }
    for (let k = di - 1; k >= 0 && at < 0; k--) {
      const j = out.tabs.findIndex((t) => t.id === defaults.tabs[k].id);
      if (j >= 0) at = j + 1;
    }
    if (at < 0) at = out.tabs.length;
    out.tabs.splice(at, 0, { id: dt.id, hidden: false });
  });
  // 旧版（无 v 字段）迁移：审阅必须排在帮助左边
  if (!src?.v) {
    const ri = out.tabs.findIndex((t) => t.id === 'review');
    const hi = out.tabs.findIndex((t) => t.id === 'help');
    if (ri >= 0 && hi >= 0 && ri > hi) {
      const [rv] = out.tabs.splice(ri, 1);
      out.tabs.splice(hi, 0, rv);
    }
  }

  for (const dt of defaults.tabs) {
    const defGroups = defaults.groups[dt.id] || [];
    const dMap = new Map(defGroups.map((g) => [g.id, g]));
    const sGroups = Array.isArray(src?.groups?.[dt.id]) ? src.groups[dt.id] : [];
    const res = [];
    const seenG = new Set();
    for (const sg of sGroups) {
      const dg = dMap.get(sg?.id);
      if (!dg || seenG.has(dg.id)) continue;
      seenG.add(dg.id);
      res.push(mergeGroup(dg, sg));
    }
    for (const dg of defGroups) if (!seenG.has(dg.id)) res.push(mergeGroup(dg, null));
    out.groups[dt.id] = res;
  }
  return out;
}

function serialize() {
  const groups = {};
  for (const t of model.tabs) {
    groups[t.id] = (model.groups[t.id] || []).map((g) => ({
      id: g.id,
      hidden: !!g.hidden,
      items: g.items.map((it) => ({ id: it.id, hidden: !!it.hidden })),
    }));
  }
  return { v: 2, tabs: model.tabs.map((t) => ({ id: t.id, hidden: !!t.hidden })), groups };
}

function visibleTabs() {
  return model.tabs.filter((t) => !t.hidden).map((t) => t.id);
}

/** 把模型映射到 DOM（CSS order / display） */
function apply() {
  if (!model || !dom) return;
  const visible = visibleTabs();
  model.tabs.forEach((t, i) => {
    const tab = dom.tabs[t.id]?.tabEl;
    if (!tab) return;
    tab.style.order = String(i);
    tab.style.display = t.hidden ? 'none' : '';
  });
  for (const t of model.tabs) {
    const p = dom.panels[t.id];
    if (!p) continue;
    const gList = model.groups[t.id] || [];
    // 面板内全部命令节点索引（跨组移动后节点仍在原组的 items 表里，需按全局 id 查找）
    const itemEls = new Map();
    for (const gg of p.groups) for (const it of gg.items) itemEls.set(it.id, it.el);
    gList.forEach((g, gi) => {
      const gDom = p.groups.find((x) => x.id === g.id);
      if (!gDom) return;
      gDom.el.style.order = String(gi);
      const visibleItems = g.items.filter((it) => !it.hidden);
      // 原本就没有按钮的组（如纯输入框/说明）始终可见，除非整组隐藏
      gDom.el.style.display = (g.hidden || (gDom.items.length > 0 && visibleItems.length === 0)) ? 'none' : '';
      // 跨组拖放后把 DOM 节点迁到目标组的栅格容器（保留原事件监听），顺序仍由 CSS order 控制
      for (const it of g.items) {
        const el = itemEls.get(it.id);
        if (el && el.parentElement !== gDom.bodyEl) gDom.bodyEl.appendChild(el);
      }
      g.items.forEach((it, ii) => {
        const el = itemEls.get(it.id);
        if (!el) return;
        el.style.order = String(ii);
        el.style.display = it.hidden ? 'none' : '';
      });
    });
  }
  // 当前激活选项卡被隐藏：切到第一个可见选项卡
  const active = document.querySelector('.tab-row .tab.active');
  if (active && active.style.display === 'none' && visible.length && hooks.onTabHidden) {
    hooks.onTabHidden(visible[0]);
  }
  // 功能区自定义按钮（设置入口）状态
  if (hooks.onApplied) hooks.onApplied();
}

function persist() {
  if (hooks.onPersist) hooks.onPersist(serialize());
}

// ---------- 自定义对话框 ----------
function groupOf(tabId, gid) {
  return (model.groups[tabId] || []).find((g) => g.id === gid) || null;
}

function renderDialog(msg = '') {
  const body = $('rc-body');
  if (!body) return;
  // #3：重建 innerHTML 前记住右侧命令列的滚动位置，调整后恢复，避免跳回顶部
  const oldItems = body.querySelector('.rc-col-items');
  const savedScroll = oldItems ? oldItems.scrollTop : 0;
  const savedTab = selectedTabId;
  if (!model.tabs.some((t) => t.id === selectedTabId)) {
    selectedTabId = (model.tabs.find((t) => !t.hidden) || model.tabs[0])?.id || 'start';
  }
  const tabRows = model.tabs.map((t, i) => {
    const label = dom.tabs[t.id]?.label || t.id;
    return `<div class="rc-row${selectedTabId === t.id ? ' active' : ''}">
      <input type="checkbox" data-rc-tab-vis="${t.id}" ${t.hidden ? '' : 'checked'} title="显示 / 隐藏选项卡" aria-label="显示 ${esc(label)}" />
      <button class="rc-name" data-rc-pick="${t.id}" title="查看该选项卡的命令">${esc(label)}</button>
      <button class="rc-mv" data-rc-tab-up="${t.id}" ${i === 0 ? 'disabled' : ''} title="上移">↑</button>
      <button class="rc-mv" data-rc-tab-down="${t.id}" ${i === model.tabs.length - 1 ? 'disabled' : ''} title="下移">↓</button>
    </div>`;
  }).join('');

  const gList = model.groups[selectedTabId] || [];
  const defGroups = (defaults.groups[selectedTabId] || []);
  const groupHtml = gList.map((g, gi) => {
    const defG = defGroups.find((x) => x.id === g.id);
    const domG = dom.panels[selectedTabId]?.groups.find((x) => x.id === g.id);
    const itemsHtml = g.items.map((it, ii) => {
      const label = defG?.items.find((x) => x.id === it.id)?.label || it.id;
      return `<div class="rc-item">
        <input type="checkbox" data-rc-item-vis="${esc(it.id)}" ${it.hidden ? '' : 'checked'} aria-label="显示 ${esc(label)}" />
        <span class="rc-item-label" title="${esc(label)}">${esc(label)}</span>
        <button class="rc-mv" data-rc-item-up="${esc(it.id)}" ${ii === 0 ? 'disabled' : ''} title="上移">↑</button>
        <button class="rc-mv" data-rc-item-down="${esc(it.id)}" ${ii === g.items.length - 1 ? 'disabled' : ''} title="下移">↓</button>
      </div>`;
    }).join('');
    const empty = domG && domG.items.length === 0;
    return `<div class="rc-group">
      <div class="rc-group-head">
        <input type="checkbox" data-rc-group-vis="${g.id}" ${g.hidden ? '' : 'checked'} aria-label="显示分组" />
        <span class="rc-group-title">${esc(defG?.title || '（未命名组）')}</span>
        <span class="rc-count">${g.items.length} 项</span>
        <button class="rc-mv" data-rc-group-up="${g.id}" ${gi === 0 ? 'disabled' : ''} title="上移分组">↑</button>
        <button class="rc-mv" data-rc-group-down="${g.id}" ${gi === gList.length - 1 ? 'disabled' : ''} title="下移分组">↓</button>
      </div>
      ${itemsHtml ? `<div class="rc-items">${itemsHtml}</div>` : `<div class="rc-items rc-empty">${empty ? '（此组为输入项/说明，跟随分组显隐与排序）' : ''}</div>`}
    </div>`;
  }).join('');

  body.innerHTML = `<div class="rc-col rc-col-tabs">
      <div class="rc-col-title">选项卡（显隐 / 排序）</div>
      ${tabRows}
    </div>
    <div class="rc-col rc-col-items">
      <div class="rc-col-title">「${esc(dom.tabs[selectedTabId]?.label || selectedTabId)}」的分组与命令</div>
      ${groupHtml || '<div class="hint">该选项卡没有可调整的组</div>'}
    </div>`;
  // 父分组复选框三态：全显=勾选 / 部分显=半选 / 全隐=取消
  body.querySelectorAll('[data-rc-group-vis]').forEach((cb) => {
    const g = groupOf(selectedTabId, cb.dataset.rcGroupVis);
    if (!g) return;
    const vis = g.items.filter((it) => !it.hidden).length;
    cb.indeterminate = !g.hidden && vis > 0 && vis < g.items.length;
    cb.title = g.items.length ? '显示 / 隐藏整组命令' : '显示 / 隐藏分组';
  });
  const hint = $('rc-hint');
  if (hint) hint.textContent = msg;
  // #3：同一选项卡内调整才恢复滚动；切换选项卡时从顶部开始
  if (savedTab === selectedTabId) {
    const newItems = body.querySelector('.rc-col-items');
    if (newItems) newItems.scrollTop = savedScroll;
  }
}

function commit(msg = '') {
  apply();
  persist();
  renderDialog(msg);
}

function toggleTabVis(tabId, visible) {
  const t = model.tabs.find((x) => x.id === tabId);
  if (!t) return;
  if (!visible && !t.hidden && visibleTabs().length <= 1) {
    renderDialog('至少保留一个可见选项卡');
    return;
  }
  t.hidden = !visible;
  commit();
}

function moveTab(tabId, delta) {
  const i = model.tabs.findIndex((t) => t.id === tabId);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= model.tabs.length) return;
  [model.tabs[i], model.tabs[j]] = [model.tabs[j], model.tabs[i]];
  commit();
}

function toggleGroupVis(gid, visible) {
  const g = groupOf(selectedTabId, gid);
  if (!g) return;
  if (g.items.length) {
    // 父子联动：取消父选项 → 所有子命令取消勾选；勾选父选项 → 全部恢复
    g.items.forEach((it) => { it.hidden = !visible; });
    g.hidden = false; // 整组显隐由子命令推导（apply 中全隐即隐藏分组）
  } else {
    g.hidden = !visible;
  }
  commit();
}

function moveGroup(gid, delta) {
  const list = model.groups[selectedTabId] || [];
  const i = list.findIndex((g) => g.id === gid);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  commit();
}

function toggleItemVis(iid, visible) {
  for (const g of model.groups[selectedTabId] || []) {
    const it = g.items.find((x) => x.id === iid);
    if (it) { it.hidden = !visible; if (visible) g.hidden = false; commit(); return; }
  }
}

function moveItem(iid, delta) {
  for (const g of model.groups[selectedTabId] || []) {
    const i = g.items.findIndex((x) => x.id === iid);
    if (i < 0) continue;
    const j = i + delta;
    if (j < 0 || j >= g.items.length) return;
    [g.items[i], g.items[j]] = [g.items[j], g.items[i]];
    commit();
    return;
  }
}

function resetRibbon() {
  model = normalize(null);
  selectedTabId = 'start';
  commit('已恢复默认功能区');
}

function bindDialog() {
  const dlg = $('ribbon-dialog');
  if (!dlg || dlg.dataset.bound) return;
  dlg.dataset.bound = '1';
  const body = $('rc-body');
  body.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.rcTabVis !== undefined) toggleTabVis(t.dataset.rcTabVis, t.checked);
    else if (t.dataset.rcGroupVis !== undefined) toggleGroupVis(t.dataset.rcGroupVis, t.checked);
    else if (t.dataset.rcItemVis !== undefined) toggleItemVis(t.dataset.rcItemVis, t.checked);
  });
  body.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    const d = btn.dataset;
    if (d.rcPick !== undefined) { selectedTabId = d.rcPick; renderDialog(); return; }
    if (d.rcTabUp !== undefined) { moveTab(d.rcTabUp, -1); return; }
    if (d.rcTabDown !== undefined) { moveTab(d.rcTabDown, 1); return; }
    if (d.rcGroupUp !== undefined) { moveGroup(d.rcGroupUp, -1); return; }
    if (d.rcGroupDown !== undefined) { moveGroup(d.rcGroupDown, 1); return; }
    if (d.rcItemUp !== undefined) { moveItem(d.rcItemUp, -1); return; }
    if (d.rcItemDown !== undefined) { moveItem(d.rcItemDown, 1); return; }
  });
  $('btn-ribbon-close')?.addEventListener('click', close);
  $('btn-ribbon-done')?.addEventListener('click', close);
  $('btn-ribbon-reset')?.addEventListener('click', resetRibbon);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  $('btn-ribbon-custom')?.addEventListener('click', open);
}

function open() {
  const dlg = $('ribbon-dialog');
  if (!dlg) return;
  if (!initialized) return;
  selectedTabId = (model.tabs.find((t) => !t.hidden) || model.tabs[0])?.id || 'start';
  renderDialog();
  dlg.hidden = false;
}

function close() {
  const dlg = $('ribbon-dialog');
  if (dlg) dlg.hidden = true;
}

// ---------- v0.0.4：功能区编辑模式（显式进入；指针拖放调整标签页 / 分组 / 按钮顺序） ----------
// 设计：正常使用态不挂拖放，按钮点击不受干扰；进入「编辑模式」后通过 pointer 事件拖动，
// 拖动结束把新顺序写回 model（复用 ribbonCustom 持久化，不写进 .hb 文档）。
let editing = false;
let drag = null;
let suppressClick = false;

function editBarEl() { return $('ribbon-edit-bar'); }

function clearMarks() {
  document.querySelectorAll(
    '.tab-row .tab.drop-before, .tab-row .tab.drop-after, .ribbon .rgroup.drop-before, .ribbon .rgroup.drop-after, .ribbon .rgroup-body > .drop-before, .ribbon .rgroup-body > .drop-after'
  ).forEach((n) => n.classList.remove('drop-before', 'drop-after'));
}

function cleanupDrag() {
  if (!drag) return;
  if (drag.ghost && drag.ghost.parentElement) drag.ghost.remove();
  if (drag.sourceEl) drag.sourceEl.classList.remove('dragging');
  drag = null;
  document.body.classList.remove('ribbon-dnd-active');
  clearMarks();
}

function setEditMode(on) {
  const next = !!on;
  if (editing === next) return;
  editing = next;
  document.body.classList.toggle('ribbon-editing', editing);
  const bar = editBarEl();
  if (bar) bar.hidden = !editing;
  suppressClick = false;
  cleanupDrag();
  if (typeof hooks.onEditMode === 'function') hooks.onEditMode(editing);
}

/** 按模型顺序（style.order）取栅格可见子项，避免 DOM 顺序与视觉顺序不一致 */
function orderedGridChildren(bodyEl) {
  if (!bodyEl) return [];
  return Array.from(bodyEl.children)
    .filter((n) => n.dataset && n.dataset.itemId && n.style.display !== 'none')
    .sort((a, b) => (Number(a.style.order) || 0) - (Number(b.style.order) || 0));
}

function pointIn(el, x, y) {
  const r = el.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

function computeDrop(x, y) {
  if (!drag) return null;
  if (drag.kind === 'tab') {
    const tabs = Array.from(document.querySelectorAll('.tab-row .tab[data-tab]')).filter((t) => t.style.display !== 'none');
    for (const tab of tabs) {
      if (!pointIn(tab, x, y)) continue;
      if (tab.dataset.tab === drag.tabId) return null;
      const r = tab.getBoundingClientRect();
      const before = x < r.left + r.width / 2;
      if (before) return { beforeId: tab.dataset.tab, before: true, markEl: tab };
      const i = tabs.indexOf(tab);
      const next = tabs[i + 1];
      return { beforeId: next ? next.dataset.tab : null, before: false, markEl: tab };
    }
    return null;
  }
  const panel = document.querySelector('.ribbon-panel.active');
  if (!panel) return null;
  const groups = Array.from(panel.querySelectorAll(':scope > .rgroup')).filter((g) => g.style.display !== 'none');
  if (drag.kind === 'group') {
    for (const g of groups) {
      if (!pointIn(g, x, y)) continue;
      const gid = g.dataset.groupId;
      if (gid === drag.gid) return null;
      const r = g.getBoundingClientRect();
      return { gid, before: x < r.left + r.width / 2, markEl: g };
    }
    return null;
  }
  // item：拖到分组内按钮上按中点判断前后；拖到组内空白则落到该组末尾
  if (drag.sourceEl && pointIn(drag.sourceEl, x, y)) return null;
  for (const g of groups) {
    const gid = g.dataset.groupId;
    const body = g.querySelector('.rgroup-body');
    if (!body) continue;
    const gr = g.getBoundingClientRect();
    if (x < gr.left || x > gr.right || y < gr.top - 2 || y > gr.bottom + 2) continue;
    const kids = orderedGridChildren(body).filter((n) => !(gid === drag.fromGid && n.dataset.itemId === drag.itemId));
    const host = kids.find((n) => pointIn(n, x, y));
    if (host) {
      const hr = host.getBoundingClientRect();
      const before = x < hr.left + hr.width / 2;
      const i = kids.indexOf(host);
      const next = before ? host : kids[i + 1];
      return { gid, beforeId: next ? next.dataset.itemId : null, before, markEl: host };
    }
    const last = kids[kids.length - 1] || null;
    return { gid, beforeId: null, before: false, markEl: last };
  }
  return null;
}

function onEditPointerDown(e) {
  if (!editing || e.button !== 0) return;
  const t = e.target;
  const tabEl = t.closest?.('.tab-row .tab[data-tab]');
  if (tabEl) {
    drag = { kind: 'tab', tabId: tabEl.dataset.tab, sourceEl: tabEl, x0: e.clientX, y0: e.clientY, active: false };
    return;
  }
  const titleEl = t.closest?.('.ribbon .rgroup-title');
  if (titleEl) {
    const gEl = titleEl.closest('.rgroup');
    const panel = gEl?.closest('.ribbon-panel');
    if (!gEl || !panel || !panel.classList.contains('active')) return;
    drag = { kind: 'group', tabId: panel.dataset.panel, gid: gEl.dataset.groupId, sourceEl: gEl, x0: e.clientX, y0: e.clientY, active: false };
    return;
  }
  const panel = t.closest?.('.ribbon-panel.active');
  if (!panel) return;
  const host = t.closest?.('[data-item-id]');
  if (!host || host.parentElement?.classList?.contains('rgroup-body') !== true) return;
  const gEl = host.closest('.rgroup');
  if (!gEl) return;
  drag = { kind: 'item', tabId: panel.dataset.panel, fromGid: gEl.dataset.groupId, itemId: host.dataset.itemId, sourceEl: host, x0: e.clientX, y0: e.clientY, active: false };
}

function onEditPointerMove(e) {
  if (!drag) return;
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 5) return;
    drag.active = true;
    document.body.classList.add('ribbon-dnd-active');
    const r = drag.sourceEl.getBoundingClientRect();
    drag.ox = drag.x0 - r.left;
    drag.oy = drag.y0 - r.top;
    drag.sourceEl.classList.add('dragging');
    const ghost = drag.sourceEl.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    ghost.classList.add('ribbon-drag-ghost');
    ghost.style.width = Math.max(24, r.width) + 'px';
    ghost.style.height = Math.max(24, r.height) + 'px';
    document.body.appendChild(ghost);
    drag.ghost = ghost;
  }
  e.preventDefault();
  if (drag.ghost) {
    drag.ghost.style.left = (e.clientX - drag.ox) + 'px';
    drag.ghost.style.top = (e.clientY - drag.oy) + 'px';
  }
  clearMarks();
  drag.target = computeDrop(e.clientX, e.clientY);
  if (drag.target?.markEl) {
    drag.target.markEl.classList.add(drag.target.before ? 'drop-before' : 'drop-after');
  }
}

function onEditPointerUp(e) {
  if (!drag) return;
  const d = drag;
  if (d.active) {
    suppressClick = true;
    const target = computeDrop(e.clientX, e.clientY) || d.target;
    if (target) {
      if (d.kind === 'tab') moveTabTo(d.tabId, target.beforeId);
      else if (d.kind === 'group') moveGroupTo(d.tabId, d.gid, target.gid, target.before);
      else if (d.kind === 'item') moveItemTo(d.tabId, d.itemId, target.gid, target.beforeId);
    }
  }
  cleanupDrag();
  if (suppressClick) setTimeout(() => { suppressClick = false; }, 0);
}

function moveTabTo(tabId, beforeTabId) {
  if (beforeTabId === tabId) return false;
  const from = model.tabs.findIndex((t) => t.id === tabId);
  if (from < 0) return false;
  const [t] = model.tabs.splice(from, 1);
  let idx = beforeTabId ? model.tabs.findIndex((x) => x.id === beforeTabId) : -1;
  if (idx < 0) idx = model.tabs.length;
  model.tabs.splice(idx, 0, t);
  commit();
  return true;
}

function moveItemTo(tabId, itemId, toGid, beforeId) {
  if (beforeId === itemId) return false;
  const groups = model.groups[tabId] || [];
  let from = null, item = null, fromIndex = -1;
  for (const g of groups) {
    const i = g.items.findIndex((x) => x.id === itemId);
    if (i >= 0) { from = g; fromIndex = i; item = g.items.splice(i, 1)[0]; break; }
  }
  if (!from || !item) return false;
  const to = groups.find((g) => g.id === toGid);
  if (!to) { from.items.splice(fromIndex, 0, item); return false; }
  let idx = beforeId ? to.items.findIndex((x) => x.id === beforeId) : -1;
  if (idx < 0) idx = to.items.length;
  to.items.splice(idx, 0, item);
  to.hidden = false;
  item.hidden = false;
  commit();
  return true;
}

function moveGroupTo(tabId, gid, targetGid, before) {
  if (gid === targetGid) return false;
  const groups = model.groups[tabId] || [];
  const from = groups.findIndex((g) => g.id === gid);
  if (from < 0) return false;
  const [g] = groups.splice(from, 1);
  let ti = groups.findIndex((x) => x.id === targetGid);
  if (ti < 0) ti = groups.length;
  else if (!before) ti += 1;
  groups.splice(ti, 0, g);
  g.hidden = false;
  commit();
  return true;
}

function bindEditMode() {
  if (document.body.dataset.ribbonEditBound === '1') return;
  document.body.dataset.ribbonEditBound = '1';
  const enter = $('btn-ribbon-edit');
  if (enter) enter.addEventListener('click', () => setEditMode(true));
  $('btn-ribbon-edit-direct')?.addEventListener('click', () => { close(); setEditMode(true); });
  $('btn-reb-done')?.addEventListener('click', () => setEditMode(false));
  $('btn-reb-reset')?.addEventListener('click', () => resetRibbon());
  $('btn-reb-custom')?.addEventListener('click', () => { setEditMode(false); open(); });
  document.addEventListener('pointerdown', onEditPointerDown);
  document.addEventListener('pointermove', onEditPointerMove, { passive: false });
  document.addEventListener('pointerup', onEditPointerUp);
  document.addEventListener('pointercancel', () => cleanupDrag());
  // 编辑模式下抑制功能区按钮的业务点击（标签页点击保留用于切换）；拖放结束后的补发 click 也屏蔽
  document.addEventListener('click', (e) => {
    if (!editing) return;
    const inRibbon = !!e.target.closest?.('.ribbon');
    const inTab = !!e.target.closest?.('.tab-row .tab[data-tab]');
    if (suppressClick && (inRibbon || inTab)) {
      suppressClick = false;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      return;
    }
    if (inRibbon) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); }
  }, true);
  document.addEventListener('keydown', (e) => {
    if (editing && e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      setEditMode(false);
    }
  }, true);
}

/** 重新采集功能区 DOM（如异步挂载的色块触发器），保留当前顺序/显隐并补入新控件 */
function refresh() {
  if (!initialized) return;
  defaults = buildDefaults();
  model = normalize(serialize());
  apply();
}

/** 入口：saved 为 app_state.ribbonCustom（可为空） */
export function initRibbonCustom(saved, opts = {}) {
  hooks = opts || {};
  defaults = buildDefaults();
  model = normalize(saved);
  initialized = true;
  bindDialog();
  bindEditMode();
  apply();
  // 其它模块可能稍后才挂载色块触发器等控件，下一帧补采一次
  requestAnimationFrame(refresh);
  return api;
}

const api = {
  open,
  close,
  isOpen: () => {
    const dlg = $('ribbon-dialog');
    return !!dlg && !dlg.hidden;
  },
  apply,
  refresh,
  reset: resetRibbon,
  getModel: () => serialize(),
  defaultLayout: DEFAULT_RIBBON_CUSTOM,
  toggleTabVis,
  moveTab,
  moveTabTo: (tabId, beforeTabId) => moveTabTo(tabId, beforeTabId),
  toggleGroupVis,
  moveGroup,
  toggleItemVis,
  moveItem,
  // v0.0.4：编辑模式（拖放排序）与跨组移动命令（均落 app_state）
  setEditMode: (on) => setEditMode(on),
  isEditing: () => editing,
  moveItemTo: (tabId, itemId, toGid, beforeId) => moveItemTo(tabId, itemId, toGid, beforeId),
  moveGroupTo: (tabId, gid, targetGid, before) => moveGroupTo(tabId, gid, targetGid, before),
  selectTab: (id) => { selectedTabId = id; if (api.isOpen()) renderDialog(); },
  // 仅测试/诊断用：按存档对象计算归一化后的标签页顺序
  _normalizeTabs: (saved) => normalize(saved).tabs.map((t) => t.id).join(','),
  // 仅测试/诊断用：旧存档补入新增控件后的组内顺序
  _normalizeGroupItems: (saved, tabId, gid) => {
    const g = normalize(saved).groups[tabId]?.find((x) => x.id === gid);
    return g ? g.items.map((x) => x.id).join(',') : '';
  },
};

export { api as ribbonCustom };
