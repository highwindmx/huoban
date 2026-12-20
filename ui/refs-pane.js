// U7a：右侧第五个任务窗格「文献」。
// 数据流：窗格只读写当前文档的 doc.references（前端内存模型）→ Rust doc_save 落包为 references.json。
// 功能：选择 Better BibTeX 导出的 CSL JSON / 同步（按记录路径重读，mtime 未变提示）/ Zotero 本机 API（实验）、
//       搜索过滤、被引次数徽标、复制 [@key] / 复制格式化条目 / 查看字段（JSON）、插入引用、缺失引用定位。

import { invoke } from './ipc.js';
import { pickOpen } from './dialogs.js';
import { toast } from './feedback.js';
import {
  REFS_SCHEMA, DEFAULT_STYLE, refKey, parseCslJson, mergeReferenceItems,
  buildCitationIndex, formatEntryNumbered, typeBadge, authorYear, searchItems, collectCitedKeys,
} from './references.js';

const FILTER_JSON = { name: 'CSL JSON 文献文件', extensions: ['json'] };
const EDITABLE_TEXT_TYPES = ['text', 'caption', 'header', 'footer'];
const TYPE_LABELS = { text: '文本', caption: '图题', header: '页眉', footer: '页脚', table: '表格' };

const $ = (id) => document.getElementById(id);
function esc(s) {
  return String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}
function baseName(p) {
  const s = String(p || '').replace(/\\/g, '/');
  return s.slice(s.lastIndexOf('/') + 1) || s;
}
function dirOf(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  return i > 0 ? s.slice(0, i) : '';
}
function relTime(iso) {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const sec = Math.max(0, (Date.now() - t) / 1000);
  if (sec < 60) return '刚刚';
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时前`;
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function createRefsPane(hooks = {}) {
  const getDoc = hooks.getDoc || (() => null);
  const setStatus = hooks.setStatus || (() => {});
  const commitRefs = hooks.commitRefs || (() => false);
  const insertCitation = hooks.insertCitation || (() => false);
  const locateMissing = hooks.locateMissing || (() => {});
  const copyText = hooks.copyText || ((t) => { try { navigator.clipboard?.writeText?.(t)?.catch?.(() => {}); } catch (_) {} });
  const getLastTextBlock = hooks.getLastTextBlock || (() => null);

  let query = '';
  let lastIndex = null;
  let ctxKey = null;
  let ctxMenu = null;
  let initialized = false;

  const docRefs = () => {
    const doc = getDoc();
    return doc && doc.references && typeof doc.references === 'object' ? doc.references : null;
  };
  const itemsOf = () => {
    const r = docRefs();
    return r && Array.isArray(r.items) ? r.items : [];
  };

  // ---------- 错误卡（内联，不覆盖旧快照） ----------
  function showError(title, lines, showPick = true) {
    const box = $('refs-error');
    if (!box) return;
    box.hidden = false;
    box.innerHTML = `<div class="refs-error-title">${esc(title)}</div>
      <ul>${(lines || []).slice(0, 3).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
      ${showPick ? '<button type="button" id="btn-refs-repick">重新选择文件</button>' : ''}`;
    const btn = $('btn-refs-repick');
    if (btn) btn.addEventListener('click', () => selectFile());
  }
  function clearError() {
    const box = $('refs-error');
    if (box) { box.hidden = true; box.innerHTML = ''; }
  }

  // ---------- 同步入口 ----------
  function commitLibrary(items, source, label) {
    const doc = getDoc();
    if (!doc) { toast('没有打开的文档', { type: 'fail' }); return false; }
    const next = {
      schema: REFS_SCHEMA,
      style: doc.references?.style || DEFAULT_STYLE,
      source: source || doc.references?.source || null,
      items: Array.isArray(items) ? items : [],
    };
    commitRefs(next, label || '同步文献');
    render();
    return true;
  }

  /** 读取并解析指定路径的 CSL JSON，与旧库合并（被引优先保留）。 */
  async function readFromFile(path, opts = {}) {
    if (!path) return false;
    let r = null;
    try {
      r = await invoke('read_refs_file', { path });
    } catch (e) {
      r = { ok: false, error: String(e?.message || e) };
    }
    if (!r || r.ok === false) {
      showError('无法读取文献文件', [r?.error || '读取失败', path || '']);
      setStatus(`读取文献失败：${r?.error || '未知'}`, 'fail');
      return false;
    }
    const parsed = parseCslJson(r.text);
    if (!parsed.ok) {
      const lines = parsed.errors.slice(0, 3).map((e) => e.message);
      if (parsed.errors.length > 3) lines.push(`…… 共 ${parsed.errors.length} 处问题`);
      showError('CSL JSON 解析失败（旧文献库未被覆盖）', lines);
      setStatus(`文献解析失败：${lines[0] || '未知'}`, 'fail');
      return false;
    }
    const doc = getDoc();
    const oldItems = itemsOf();
    const cited = collectCitedKeys(doc);
    const merged = mergeReferenceItems(oldItems, parsed.items, cited);
    const kept = merged.length - parsed.items.length;
    const source = {
      kind: 'zotero-bbt-json',
      path: String(r.path || path),
      synced_at: new Date().toISOString(),
      mtime_ms: Number(r.mtime_ms) || 0,
      size: Number(r.size) || 0,
    };
    clearError();
    commitLibrary(merged, source, '同步文献');
    const keptNote = kept > 0 ? `（保留仍被引旧条目 ${kept} 条）` : '';
    toast(`已同步 ${parsed.items.length} 条文献${keptNote} · 来源 ${baseName(source.path)}`, { type: 'ok' });
    setStatus(`已同步文献 ${parsed.items.length} 条 · ${baseName(source.path)}`, 'ok');
    if (!opts.silent) render();
    return true;
  }

  async function selectFile() {
    const cur = docRefs()?.source?.path || '';
    const picked = await pickOpen({
      title: '选择 Zotero / Better BibTeX 导出的 CSL JSON',
      filters: [FILTER_JSON],
      defaultPath: cur ? dirOf(cur) : undefined,
    });
    if (!picked.supported) {
      showError('系统文件对话框不可用', ['请改用「同步」或手动把 CSL JSON 放到固定路径后在设置中指定']);
      return false;
    }
    if (!picked.path) return false;
    return readFromFile(picked.path);
  }

  async function sync() {
    const refs = docRefs();
    const source = refs?.source;
    if (!source || !source.path) {
      toast('尚未设置文献来源：先选择 Zotero 导出文件', { type: 'info' });
      return selectFile();
    }
    if (source.kind === 'zotero-local-api') return fetchLocal(true);
    let r = null;
    try {
      r = await invoke('read_refs_file', { path: source.path });
    } catch (e) {
      r = { ok: false, error: String(e?.message || e) };
    }
    if (!r || r.ok === false) {
      showError('来源文件不可读取（旧文献库仍保留）', [r?.error || '读取失败', source.path || '']);
      setStatus(`同步失败：${r?.error || '来源文件不可读取'}`, 'fail');
      return false;
    }
    if (source.mtime_ms && r.mtime_ms && Number(source.mtime_ms) === Number(r.mtime_ms)) {
      toast('来源文件未变化（mtime 相同）', { type: 'info' });
      setStatus('来源文件未变化', 'muted');
      return true;
    }
    return readFromFile(source.path, { silent: false });
  }

  /** U7a 档 2（实验）：Zotero 7 本机只读 API；失败回退到选择导出文件。 */
  async function fetchLocal(fromSync = false) {
    let r = null;
    try {
      r = await invoke('zotero_local_fetch');
    } catch (e) {
      r = { ok: false, error: String(e?.message || e) };
    }
    if (!r || r.ok === false) {
      showError('无法从 Zotero 本机 API 读取（实验性）', [
        r?.error || '连接失败',
        '需 Zotero 7 运行并在「设置 → 高级」允许本机 API；失败请改用 Better BibTeX 导出文件',
      ]);
      setStatus(`Zotero 本机读取失败：${r?.error || '未知'}`, 'fail');
      return false;
    }
    const parsed = parseCslJson(JSON.stringify(Array.isArray(r.items) ? r.items : []));
    if (!parsed.ok) {
      showError('Zotero 返回的条目无法解析（旧文献库未覆盖）', parsed.errors.slice(0, 3).map((e) => e.message));
      return false;
    }
    const doc = getDoc();
    const merged = mergeReferenceItems(itemsOf(), parsed.items, collectCitedKeys(doc));
    const source = {
      kind: 'zotero-local-api',
      path: 'http://127.0.0.1:23119/api/users/0/items',
      synced_at: new Date().toISOString(),
    };
    clearError();
    commitLibrary(merged, source, '读取 Zotero 本机文献');
    toast(`已从 Zotero 本机读取 ${parsed.items.length} 条（实验性）`, { type: 'ok' });
    setStatus(`${fromSync ? '已同步' : '已读取'} Zotero 本机文献 ${parsed.items.length} 条`, 'ok');
    return true;
  }

  // ---------- 列表操作 ----------
  function copyKey(key) {
    copyText(`[@${key}]`);
    toast(`已复制 [@${key}]`, { type: 'ok' });
  }
  function copyFormatted(key) {
    const doc = getDoc();
    const it = itemsOf().find((x) => refKey(x) === key);
    if (!it) return;
    const idx = lastIndex || buildCitationIndex(doc);
    const num = idx.order?.[key] || (itemsOf().findIndex((x) => refKey(x) === key) + 1);
    copyText(formatEntryNumbered(it, num));
    toast(`已复制格式化条目 [${num}]`, { type: 'ok' });
  }
  function showJson(key) {
    const it = itemsOf().find((x) => refKey(x) === key);
    if (!it) return;
    const dlg = $('refs-json-dialog');
    const body = $('refs-json-body');
    if (body) body.textContent = JSON.stringify(it, null, 2);
    if (dlg) dlg.hidden = false;
    $('btn-refs-json-close')?.focus();
  }
  function hideJson() {
    const dlg = $('refs-json-dialog');
    if (dlg) dlg.hidden = true;
  }
  function hideCtxMenu() {
    if (ctxMenu) ctxMenu.hidden = true;
    ctxKey = null;
  }
  function buildCtxMenu() {
    if (ctxMenu) return ctxMenu;
    ctxMenu = document.createElement('div');
    ctxMenu.className = 'refs-ctx-menu';
    ctxMenu.id = 'refs-ctx-menu';
    ctxMenu.setAttribute('role', 'menu');
    ctxMenu.hidden = true;
    ctxMenu.innerHTML = `
      <button type="button" role="menuitem" data-rm-act="copy-key">复制 [@key]</button>
      <button type="button" role="menuitem" data-rm-act="copy-entry">复制格式化条目</button>
      <button type="button" role="menuitem" data-rm-act="view-json">查看字段（JSON）</button>`;
    document.body.appendChild(ctxMenu);
    ctxMenu.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-rm-act]');
      if (!btn || !ctxKey) return;
      const key = ctxKey;
      hideCtxMenu();
      if (btn.dataset.rmAct === 'copy-key') copyKey(key);
      else if (btn.dataset.rmAct === 'copy-entry') copyFormatted(key);
      else if (btn.dataset.rmAct === 'view-json') showJson(key);
    });
    return ctxMenu;
  }
  function openCtxMenu(key, x, y) {
    const menu = buildCtxMenu();
    ctxKey = key;
    menu.hidden = false;
    const w = menu.offsetWidth || 176;
    const h = menu.offsetHeight || 96;
    menu.style.left = `${Math.max(4, Math.min(x, (window.innerWidth || 1200) - w - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, (window.innerHeight || 800) - h - 4))}px`;
  }

  // ---------- 渲染 ----------
  function renderHead() {
    const refs = docRefs();
    const items = itemsOf();
    const countEl = $('refs-count');
    if (countEl) countEl.textContent = `文献 · ${items.length} 条`;
    const srcEl = $('refs-source');
    if (srcEl) {
      const s = refs?.source;
      if (s && s.path) {
        srcEl.textContent = `来源：${baseName(s.path)}${s.synced_at ? ` · ${relTime(s.synced_at)}` : ''}${s.kind === 'zotero-local-api' ? '（本机 API）' : ''}`;
        srcEl.title = s.path;
      } else {
        srcEl.textContent = '来源：未设置';
        srcEl.title = '';
      }
    }
    const syncBtn = $('btn-refs-sync');
    if (syncBtn) {
      const hasSrc = !!(refs?.source?.path);
      syncBtn.disabled = !hasSrc;
      syncBtn.title = hasSrc ? `按记录路径重新读取：${refs.source.path}` : '先选择 Zotero 导出文件';
    }
    const styleSel = $('refs-style');
    if (styleSel) styleSel.value = refs?.style || DEFAULT_STYLE;
    const empty = $('refs-empty');
    if (empty) empty.hidden = items.length > 0;
  }

  function renderList() {
    const doc = getDoc();
    const refs = docRefs();
    const items = itemsOf();
    const index = buildCitationIndex(doc);
    lastIndex = index;
    const list = $('refs-list');
    if (!list) return;
    if (!items.length) {
      list.innerHTML = '';
    } else {
      const filtered = searchItems(items, query);
      if (!filtered.length) {
        list.innerHTML = `<div class="hint">没有匹配「${esc(query)}」的文献</div>`;
      } else {
        list.innerHTML = filtered.map((it) => {
          const key = refKey(it);
          const cnt = index.citedCount[key] || 0;
          return `<div class="refs-item" role="listitem" data-ref-key="${esc(key)}">
            <div class="refs-item-top">
              <span class="refs-key" title="${esc(key)}">${esc(key)}</span>
              <span class="refs-badge" title="类型 ${esc(it.type || '')}">${esc(typeBadge(it))}</span>
              <span class="refs-year">${esc(authorYear(it))}</span>
              <span class="refs-cited${cnt ? ' on' : ''}" title="正文被引次数">被引 ${cnt}</span>
            </div>
            <div class="refs-title">${esc(it.title || '')}</div>
            <div class="refs-item-actions">
              <button type="button" data-ref-copy="${esc(key)}" title="复制 [@key] 到剪贴板">复制引用</button>
              <button type="button" data-ref-insert="${esc(key)}" title="写入最近选中的文本块">插入</button>
            </div>
          </div>`;
        }).join('');
      }
    }
    // 缺失引用列表
    const wrap = $('refs-missing-wrap');
    const mlist = $('refs-missing-list');
    const mtitle = $('refs-missing-title');
    if (wrap && mlist) {
      const missing = index.missing || [];
      wrap.hidden = missing.length === 0;
      if (mtitle) mtitle.textContent = `缺失引用（${missing.length}）`;
      mlist.innerHTML = missing.map((m) => `<button type="button" class="refs-missing-item" data-ref-miss-key="${esc(m.key)}" data-ref-miss-page="${m.page}" data-ref-miss-block="${esc(m.blockId)}" title="点击定位到块">
        <span class="refs-missing-key">[?${esc(m.key)}]</span>
        <span>${esc(TYPE_LABELS[m.blockType] || m.blockType)} ${esc(m.blockId)}</span>
        <span class="refs-missing-loc">第 ${m.page} 页</span>
      </button>`).join('');
    }
    void refs;
  }

  function render() {
    renderHead();
    renderList();
  }

  function handleEscape() {
    if (ctxMenu && !ctxMenu.hidden) { hideCtxMenu(); return true; }
    const dlg = $('refs-json-dialog');
    if (dlg && !dlg.hidden) { hideJson(); return true; }
    return false;
  }

  function init() {
    if (initialized) return;
    initialized = true;
    $('btn-refs-select')?.addEventListener('click', () => selectFile());
    $('btn-refs-pick')?.addEventListener('click', () => selectFile());
    $('btn-refs-sync')?.addEventListener('click', () => sync());
    $('btn-refs-local')?.addEventListener('click', () => fetchLocal(false));
    $('refs-search')?.addEventListener('input', (e) => { query = String(e.target.value || ''); renderList(); });
    $('refs-style')?.addEventListener('change', (e) => {
      const doc = getDoc();
      if (!doc || !doc.references) return;
      commitRefs({ ...doc.references, style: e.target.value || DEFAULT_STYLE }, '切换文献样式');
    });

    const body = $('refs-pane-body');
    if (body) {
      body.addEventListener('click', (e) => {
        const copyBtn = e.target.closest('[data-ref-copy]');
        if (copyBtn) { copyKey(copyBtn.dataset.refCopy); return; }
        const insBtn = e.target.closest('[data-ref-insert]');
        if (insBtn) {
          const key = insBtn.dataset.refInsert;
          const done = insertCitation(key);
          if (done) render();
          return;
        }
        const miss = e.target.closest('[data-ref-miss-key]');
        if (miss) {
          locateMissing({
            key: miss.dataset.refMissKey,
            page: Number(miss.dataset.refMissPage) || 1,
            blockId: miss.dataset.refMissBlock,
          });
          return;
        }
      });
      body.addEventListener('contextmenu', (e) => {
        const item = e.target.closest('.refs-item');
        if (!item) return;
        e.preventDefault();
        openCtxMenu(item.dataset.refKey, e.clientX, e.clientY);
      });
    }
    document.addEventListener('click', (e) => {
      if (ctxMenu && !ctxMenu.hidden && !e.target.closest('#refs-ctx-menu')) hideCtxMenu();
    });
    document.addEventListener('scroll', () => hideCtxMenu(), true);
    $('btn-refs-json-close')?.addEventListener('click', hideJson);
    $('refs-json-dialog')?.addEventListener('click', (e) => { if (e.target === $('refs-json-dialog')) hideJson(); });
    render();
  }

  return {
    init,
    render,
    renderList,
    selectFile,
    readFromFile,
    sync,
    fetchLocal,
    copyKey,
    copyFormatted,
    showJson,
    hideJson,
    hideCtxMenu,
    handleEscape,
    insertKey: (key) => { const ok = insertCitation(key); if (ok) render(); return ok; },
    setQuery: (q) => { query = String(q || ''); const inp = $('refs-search'); if (inp) inp.value = query; renderList(); },
    getQuery: () => query,
    getIndex: () => lastIndex || buildCitationIndex(getDoc()),
    getItems: () => itemsOf(),
    getLastTextBlock,
    isCtxMenuOpen: () => !!(ctxMenu && !ctxMenu.hidden),
    EDITABLE_TEXT_TYPES,
  };
}
