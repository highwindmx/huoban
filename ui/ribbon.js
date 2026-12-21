// U2+ 功能区（顶部菜单）自定义：选项卡 / 组 / 命令的显隐与排序。
// 设计：不重建功能区 DOM（业务监听按 id 绑定），只对既有节点设置 CSS order / display，
// 因此所有既有按钮行为、tooltip、headless 断言保持不变。
// 模型存入 app_state.json 的 ribbonCustom（不写进 .hb 文档）：
//   { tabs:[{id,hidden}], groups:{ tabId:[{id,hidden,items:[{id,hidden}]}] } }
// 缺省/未知项按默认 DOM 顺序合并（旧存档向前兼容）。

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

function itemId(el) { return el.id || `cmd:${el.dataset.cmd || ''}`; }
function itemLabel(el) {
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
      bodyEl.querySelectorAll('.rbtn').forEach((btn) => {
        const iid = itemId(btn);
        btn.dataset.itemId = iid;
        items.push({ id: iid, el: btn });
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
      items: g.items.map((it) => ({ id: it.id, label: itemLabel(it.el) })),
    }));
  }
  return { tabs, groups };
}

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
  for (const di of defG.items) if (!seen.has(di.id)) items.push({ id: di.id, hidden: false });
  return { id: defG.id, hidden: !!savedG?.hidden, items };
}

/** 合并存档与默认结构：保留存档顺序/显隐，补入新增项 */
function normalize(saved) {
  const out = { tabs: [], groups: {} };
  const defTabs = new Map(defaults.tabs.map((t) => [t.id, t]));
  const sTabs = Array.isArray(saved?.tabs) ? saved.tabs : [];
  const seen = new Set();
  for (const st of sTabs) {
    const dt = defTabs.get(st?.id);
    if (!dt || seen.has(dt.id)) continue;
    seen.add(dt.id);
    out.tabs.push({ id: dt.id, hidden: !!st.hidden });
  }
  for (const dt of defaults.tabs) if (!seen.has(dt.id)) out.tabs.push({ id: dt.id, hidden: false });

  for (const dt of defaults.tabs) {
    const defGroups = defaults.groups[dt.id] || [];
    const dMap = new Map(defGroups.map((g) => [g.id, g]));
    const sGroups = Array.isArray(saved?.groups?.[dt.id]) ? saved.groups[dt.id] : [];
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
  return { tabs: model.tabs.map((t) => ({ id: t.id, hidden: !!t.hidden })), groups };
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
    gList.forEach((g, gi) => {
      const gDom = p.groups.find((x) => x.id === g.id);
      if (!gDom) return;
      gDom.el.style.order = String(gi);
      const visibleItems = g.items.filter((it) => !it.hidden);
      // 原本就没有按钮的组（如纯输入框/说明）始终可见，除非整组隐藏
      gDom.el.style.display = (g.hidden || (gDom.items.length > 0 && visibleItems.length === 0)) ? 'none' : '';
      g.items.forEach((it, ii) => {
        const iDom = gDom.items.find((x) => x.id === it.id);
        if (!iDom) return;
        iDom.el.style.order = String(ii);
        iDom.el.style.display = it.hidden ? 'none' : '';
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

/** 入口：saved 为 app_state.ribbonCustom（可为空） */
export function initRibbonCustom(saved, opts = {}) {
  hooks = opts || {};
  defaults = buildDefaults();
  model = normalize(saved);
  initialized = true;
  bindDialog();
  apply();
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
  reset: resetRibbon,
  getModel: () => serialize(),
  toggleTabVis,
  moveTab,
  toggleGroupVis,
  moveGroup,
  toggleItemVis,
  moveItem,
  selectTab: (id) => { selectedTabId = id; if (api.isOpen()) renderDialog(); },
};

export { api as ribbonCustom };
