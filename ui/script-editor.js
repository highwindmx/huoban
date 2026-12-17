// P7a 可折叠 Python 脚本编辑器 + 脚本/模板面板逻辑。
// 脚本正文存放在 document.extras["scripts/*.py"]（随 .hb 保存，离线可运行）；
// 运行走 Rust data_refresh(script=...) → sidecar pipeline(engine=python)：
// 把脚本写到临时目录、以 HUOBAN_INPUT=数据缓存 / HUOBAN_OUTPUT=SVG 输出路径执行，回读 SVG 写入图表资产。
//
// hooks: { getDoc, onMutated(kind), setStatus(text, cls), onRun(name) → {ok, changed, rows, error} }

import { ensureTemplates, BLANK_SCRIPT, uniqueScriptName } from './templates.js';

function escHtml(s) {
  return String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}

export function createScriptPanel(hooks = {}) {
  const getDoc = hooks.getDoc || (() => null);
  const onMutated = hooks.onMutated || (() => {});
  const setStatus = hooks.setStatus || (() => {});
  const onRun = hooks.onRun || (async () => ({ ok: false, error: '未配置运行回调' }));

  const $ = (id) => document.getElementById(id);
  const drawer = $('script-drawer');
  const ta = $('sd-code');
  const gutter = $('sd-lines');
  const titleEl = $('sd-title');
  const statusEl = $('sd-status');
  const handle = $('btn-script-toggle');
  const tplSelect = $('tpl-select');
  const dsScript = $('ds-script');
  const scriptStatus = $('script-status');

  let current = null;       // 当前编辑的脚本路径 scripts/xxx.py
  let collapsed = true;
  let dirtyEditor = false;
  let templates = null;

  function doc() { return getDoc(); }
  function listScripts() {
    return Object.keys(doc()?.extras || {})
      .filter((n) => n.startsWith('scripts/') && n.endsWith('.py'))
      .sort();
  }
  function countLines(text) { return String(text ?? '').split('\n').length; }

  // ---- 折叠 ----
  function setCollapsed(v) {
    collapsed = !!v;
    drawer?.classList.toggle('collapsed', collapsed);
    if (handle) handle.title = collapsed ? '展开脚本编辑器' : '收起脚本编辑器';
    const icon = $('script-handle-icon');
    if (icon) icon.textContent = collapsed ? '‹' : '›';
  }
  function toggle() { setCollapsed(!collapsed); }

  // ---- 编辑器展示 ----
  function setEditorStatus(text, cls = 'muted') {
    if (!statusEl) return;
    statusEl.className = `sd-status ${cls}`;
    statusEl.textContent = text;
  }
  function updateTitle() {
    if (!titleEl) return;
    titleEl.textContent = current ? `脚本编辑器 · ${current}${dirtyEditor ? ' ●' : ''}` : '脚本编辑器（未打开脚本）';
  }
  function syncGutter() {
    if (!gutter || !ta) return;
    const n = Math.max(1, countLines(ta.value));
    let out = '';
    for (let i = 1; i <= n; i++) out += `${i}${i < n ? '\n' : ''}`;
    gutter.textContent = out;
    gutter.scrollTop = ta.scrollTop;
  }

  function decodeScript(name) {
    const bytes = doc()?.extras?.[name];
    if (!bytes) return '';
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  }

  // ---- 脚本下拉（数据管线用）----
  function refreshScriptSelectors(prefer) {
    if (!dsScript) return '';
    const scripts = listScripts();
    const want = prefer !== undefined ? prefer : dsScript.value;
    dsScript.innerHTML = '<option value="">（不使用脚本 · 内置图表）</option>' +
      scripts.map((n) => `<option value="${escHtml(n)}">${escHtml(n)}</option>`).join('');
    dsScript.value = (want && scripts.includes(want)) ? want : '';
    return dsScript.value;
  }

  function openScript(name, opts = {}) {
    const d = doc();
    if (!d) { setStatus('请先新建或打开文档', 'fail'); return false; }
    if (!name || d.extras?.[name] === undefined) {
      setStatus(`脚本不存在：${name || '(未指定)'}`, 'fail');
      return false;
    }
    if (opts.expand !== false) setCollapsed(false);
    current = name;
    dirtyEditor = false;
    ta.value = decodeScript(name);
    syncGutter();
    updateTitle();
    if (dsScript && Array.from(dsScript.options).some((o) => o.value === name)) dsScript.value = name;
    setEditorStatus(`已打开 ${name}（${countLines(ta.value)} 行）`, 'muted');
    return true;
  }

  function closeScript() {
    current = null;
    dirtyEditor = false;
    if (ta) ta.value = '';
    syncGutter();
    updateTitle();
    setEditorStatus('未打开脚本', 'muted');
  }

  function saveScript() {
    const d = doc();
    if (!d || !current) return false;
    d.extras = d.extras || {};
    const code = ta.value;
    d.extras[current] = Array.from(new TextEncoder().encode(code));
    dirtyEditor = false;
    updateTitle();
    refreshScriptSelectors(current);
    onMutated('script');
    setEditorStatus(`已保存到包内 ${current}（${countLines(code)} 行 · 点工具栏「保存」写入 .hb）`, 'ok');
    return true;
  }

  async function runScript() {
    if (!current) {
      setEditorStatus('未打开脚本：先在「脚本与模板」插入模板或新建空白脚本', 'fail');
      return;
    }
    saveScript();
    setEditorStatus(`正在运行 ${current} …`, 'wait');
    let res;
    try {
      res = await onRun(current);
    } catch (e) {
      setEditorStatus(`✗ 运行失败：\n${e?.message || e}`, 'fail');
      return;
    }
    if (!res || !res.ok) {
      setEditorStatus(`✗ 运行失败：\n${res?.error || '未知错误'}`, 'fail');
      return;
    }
    if (!res.changed) {
      setEditorStatus('✓ 运行完成：数据未变化（sha256 一致），未重新出图', 'muted');
      return;
    }
    setEditorStatus(`✓ 运行成功：${current} 已生成图表${res.rows != null ? `（${res.rows} 行数据）` : ''}`, 'ok');
  }

  // ---- 模板 ----
  async function loadTemplates() {
    try {
      templates = await ensureTemplates();
      if (tplSelect) {
        tplSelect.innerHTML = templates.map((t) => `<option value="${escHtml(t.id)}">${escHtml(t.name)}</option>`).join('');
        tplSelect.title = templates.map((t) => `${t.name}：${t.desc}`).join('\n');
      }
      if (scriptStatus && (!scriptStatus.textContent || scriptStatus.textContent === '—')) {
        scriptStatus.className = 'muted';
        scriptStatus.textContent = `内置 ${templates.length} 个模板`;
      }
      return templates;
    } catch (e) {
      if (tplSelect) tplSelect.innerHTML = '<option value="">模板加载失败</option>';
      if (scriptStatus) { scriptStatus.className = 'fail'; scriptStatus.textContent = String(e?.message || e); }
      return null;
    }
  }

  async function insertTemplate() {
    const d = doc();
    if (!d) { setStatus('请先新建或打开文档', 'fail'); return; }
    if (!templates) await loadTemplates();
    if (!templates || !templates.length) { setStatus('模板加载失败：见「脚本与模板」提示', 'fail'); return; }
    const id = tplSelect?.value || templates[0].id;
    const tpl = templates.find((t) => t.id === id) || templates[0];
    const name = uniqueScriptName(d, tpl.id);
    d.extras = d.extras || {};
    d.extras[name] = Array.from(new TextEncoder().encode(tpl.code));
    refreshScriptSelectors(name);
    onMutated('script');
    openScript(name, { expand: true });
    if (scriptStatus) { scriptStatus.className = 'ok'; scriptStatus.textContent = `已插入 ${name}`; }
    setStatus(`已插入模板「${tpl.name}」→ ${name}（未保存）· 可改写后点「运行并出图」`, 'ok');
  }

  function newBlank() {
    const d = doc();
    if (!d) { setStatus('请先新建或打开文档', 'fail'); return; }
    const name = uniqueScriptName(d, 'custom');
    d.extras = d.extras || {};
    d.extras[name] = Array.from(new TextEncoder().encode(BLANK_SCRIPT));
    refreshScriptSelectors(name);
    onMutated('script');
    openScript(name, { expand: true });
    if (scriptStatus) { scriptStatus.className = 'ok'; scriptStatus.textContent = `已新建 ${name}`; }
    setStatus(`已新建空白脚本 ${name}（未保存）· 可在编辑器中改写并运行`, 'ok');
  }

  function editSelected() {
    if (!doc()) { setStatus('请先新建或打开文档', 'fail'); return; }
    const name = dsScript?.value;
    if (!name) {
      setStatus('先在「脚本与模板」选一个脚本，或点「插入模板」新建', 'fail');
      return;
    }
    openScript(name, { expand: true });
  }

  /** 打开/新建文档后同步：重建脚本下拉、优先选图表绑定的脚本、重载/关闭编辑器内容 */
  function syncDoc(prefer) {
    refreshScriptSelectors(prefer);
    if (current) {
      if (listScripts().includes(current)) openScript(current, { expand: false });
      else closeScript();
    }
    const st = scriptStatus;
    if (st) {
      st.className = 'muted';
      const n = listScripts().length;
      st.textContent = n ? `包内 ${n} 个脚本 · 当前计算：${dsScript?.value || '内置图表'}` : '包内暂无脚本 · 可插入模板或新建';
    }
  }

  // ---- 编辑区交互 ----
  function insertText(text) {
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    ta.setRangeText(text, s, e, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function init() {
    setCollapsed(true);
    syncGutter();
    updateTitle();
    refreshScriptSelectors('');

    handle?.addEventListener('click', toggle);
    $('btn-script-save')?.addEventListener('click', () => {
      if (!current) { setEditorStatus('未打开脚本', 'fail'); return; }
      saveScript();
    });
    $('btn-script-run')?.addEventListener('click', runScript);
    $('btn-tpl-insert')?.addEventListener('click', insertTemplate);
    $('btn-script-new')?.addEventListener('click', newBlank);
    $('btn-script-edit')?.addEventListener('click', editSelected);
    tplSelect?.addEventListener('change', () => {
      const t = templates?.find((x) => x.id === tplSelect.value);
      if (t && scriptStatus) { scriptStatus.className = 'muted'; scriptStatus.textContent = `${t.name}：${t.desc}`; }
    });
    dsScript?.addEventListener('change', () => {
      if (!scriptStatus) return;
      scriptStatus.className = dsScript.value ? 'ok' : 'muted';
      scriptStatus.textContent = dsScript.value
        ? `当前计算：${dsScript.value}（点「刷新数据」或「运行并出图」执行）`
        : '当前计算：内置图表（svg-native）';
    });

    ta?.addEventListener('input', () => {
      dirtyEditor = true;
      updateTitle();
      syncGutter();
      setEditorStatus('编辑中（改动尚未保存到包内）', 'wait');
    });
    ta?.addEventListener('scroll', () => { if (gutter) gutter.scrollTop = ta.scrollTop; });
    ta?.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        e.stopPropagation();
        if (current) saveScript();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        insertText('    ');
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const s = ta.selectionStart;
        const before = ta.value.slice(0, s);
        const line = before.slice(before.lastIndexOf('\n') + 1);
        let indent = (line.match(/^[ \t]*/) || [''])[0];
        if (/:\s*$/.test(line)) indent += '    ';
        insertText(`\n${indent}`);
      }
    });

    loadTemplates();
  }

  return {
    init,
    toggle,
    expand: () => setCollapsed(false),
    collapse: () => setCollapsed(true),
    isCollapsed: () => collapsed,
    openScript,
    closeScript,
    saveScript,
    runScript,
    insertTemplate,
    newBlank,
    editSelected,
    refreshScriptSelectors,
    syncDoc,
    getSelectedScript: () => dsScript?.value || '',
    getEditingScript: () => current,
    listScripts,
  };
}
