// P7a/U5 脚本任务窗格 + 可折叠 Python 脚本编辑器。
// 脚本正文存放在 document.extras["scripts/*.py"]（随 .hb 保存，离线可运行）；
// 运行走 Rust data_refresh(script=...) → sidecar pipeline(engine=python)。
// U5：包内脚本文件列表、绑定提示、语法高亮、错误行定位、运行状态与输出折叠。
//
// hooks: { getDoc, onMutated(kind), setStatus(text, cls), onRun(name) → {ok, changed, rows, error} }

import { ensureTemplates, BLANK_SCRIPT, uniqueScriptName } from './templates.js';
import { presetsForBlockType, presetTargetName } from './script-presets.js';
import { inlineSourcesOf, inlineVarOf, isValidInlineVar } from './content-source.js';

const PY_KW = new Set([
  'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
  'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
  'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
  'True', 'try', 'while', 'with', 'yield',
]);
const PY_FN = new Set([
  'abs', 'all', 'any', 'dict', 'enumerate', 'filter', 'float', 'format', 'int', 'json',
  'len', 'list', 'map', 'max', 'min', 'open', 'os', 'print', 'range', 'round', 'set',
  'sorted', 'str', 'sum', 'tuple', 'zip',
]);

function escHtml(s) {
  return String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}

/** 轻量 Python 语法着色（零构建，不依赖外部库）：注释 / 字符串 / 关键字 / 数字 / 函数名 / 装饰器 */
export function highlightPy(code) {
  const src = String(code ?? '');
  const tokenRe = /(#.*$)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(@[A-Za-z_]\w*)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_]\w*\b)(?=\s*\()|(\b[A-Za-z_]\w*\b)/gm;
  let out = '';
  let last = 0;
  let m;
  while ((m = tokenRe.exec(src)) !== null) {
    if (m.index > last) out += escHtml(src.slice(last, m.index));
    const [full, com, str, dec, num, fn, word] = m;
    if (com) out += `<span class="tok-com">${escHtml(com)}</span>`;
    else if (str) out += `<span class="tok-str">${escHtml(str)}</span>`;
    else if (dec) out += `<span class="tok-dec">${escHtml(dec)}</span>`;
    else if (num) out += `<span class="tok-num">${escHtml(num)}</span>`;
    else if (fn && (PY_KW.has(fn) || PY_FN.has(fn))) out += `<span class="tok-kw">${escHtml(fn)}</span>`;
    else if (fn) out += `<span class="tok-fn">${escHtml(fn)}</span>`;
    else if (word && PY_KW.has(word)) out += `<span class="tok-kw">${escHtml(word)}</span>`;
    else out += escHtml(full);
    last = tokenRe.lastIndex;
  }
  out += escHtml(src.slice(last));
  return out + (src.endsWith('\n') ? ' ' : '');
}

/** 从 Python Traceback 中定位报错行号（支持 `File "...", line 12` 与 `line 12`）
 *  内嵌表运行经 sidecar 包装器 `_huoban_run.py` 执行时，跳过包装器/第三方库帧，取用户脚本帧 */
export function parseErrorLine(err) {
  const s = String(err || '');
  const frames = [...s.matchAll(/File\s+"([^"]+)",\s*line\s+(\d+)/gi)];
  if (frames.length) {
    const userFrames = frames.filter((m) => {
      const p = String(m[1] || '').replace(/\\/g, '/');
      return !/_huoban_run[^/]*\.py$/i.test(p) && !/site-packages|dist-packages/i.test(p);
    });
    const pick = (userFrames.length ? userFrames[userFrames.length - 1] : frames[frames.length - 1]);
    return Number(pick[2]) || 0;
  }
  const m = s.match(/\bline\s+(\d+)\b/i);
  return m ? Number(m[1]) : 0;
}

export function createScriptPanel(hooks = {}) {
  const getDoc = hooks.getDoc || (() => null);
  const onMutated = hooks.onMutated || (() => {});
  const setStatus = hooks.setStatus || (() => {});
  const onRun = hooks.onRun || (async () => ({ ok: false, error: '未配置运行回调' }));
  const getSelectedBlock = hooks.getSelectedBlock || (() => null);

  const $ = (id) => document.getElementById(id);
  const drawer = $('script-drawer');
  const ta = $('sd-code');
  const hl = $('sd-hl');
  const gutter = $('sd-lines');
  const titleEl = $('sd-title');
  const statusEl = $('sd-status');
  const handle = $('btn-script-toggle');
  const tplSelect = $('tpl-select');
  const dsScript = $('ds-script');
  const scriptStatus = $('script-status');
  const fileList = $('script-file-list');
  const fileCount = $('sp-file-count');
  const bindHint = $('script-bind-hint');
  const runState = $('sp-run-state');
  const outputBody = $('sp-output-body');
  const errorLineBtn = $('sp-error-line');

  let current = null;       // 当前编辑的脚本路径 scripts/xxx.py
  let collapsed = true;
  let dirtyEditor = false;
  let templates = null;
  let errorLine = 0;
  let logLines = [];

  function doc() { return getDoc(); }
  function listScripts() {
    return Object.keys(doc()?.extras || {})
      .filter((n) => n.startsWith('scripts/') && n.endsWith('.py'))
      .sort();
  }
  function countLines(text) { return String(text ?? '').split('\n').length; }

  // ---- 浮窗显隐（保留 collapsed 语义：true=隐藏） ----
  function setCollapsed(v) {
    collapsed = !!v;
    drawer?.classList.toggle('collapsed', collapsed);
    const mask = $('sd-mask');
    if (mask) mask.hidden = collapsed;
    if (handle) handle.title = collapsed ? '展开脚本编辑器' : '收起脚本编辑器';
    const icon = $('script-handle-icon');
    if (icon) icon.textContent = collapsed ? '‹' : '›';
    if (!collapsed && drawer) {
      // 每次打开重新居中，避免上次拖动位置偏出屏幕
      drawer.style.left = '50%';
      drawer.style.top = '18vh';
      drawer.style.transform = 'translateX(-50%)';
    }
  }
  function toggle() { setCollapsed(!collapsed); }

  // ---- 浮窗拖动（标题栏） ----
  function initDrag() {
    const head = $('sd-head');
    if (!head || !drawer) return;
    let dragging = false, dx = 0, dy = 0;
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return; // 关闭/快捷键按钮不触发拖动
      const r = drawer.getBoundingClientRect();
      dragging = true;
      dx = e.clientX - r.left;
      dy = e.clientY - r.top;
      drawer.style.transform = 'none';
      drawer.style.left = `${r.left}px`;
      drawer.style.top = `${r.top}px`;
      head.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    head.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const maxX = Math.max(0, window.innerWidth - drawer.offsetWidth);
      const maxY = Math.max(0, window.innerHeight - drawer.offsetHeight);
      drawer.style.left = `${Math.min(maxX, Math.max(0, e.clientX - dx))}px`;
      drawer.style.top = `${Math.min(maxY, Math.max(0, e.clientY - dy))}px`;
    });
    const stop = () => { dragging = false; };
    head.addEventListener('pointerup', stop);
    head.addEventListener('pointercancel', stop);
  }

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
    for (let i = 1; i <= n; i++) {
      const mark = i === errorLine ? ' class="err-line"' : '';
      out += `<div class="sd-gutter-line"><span${mark}>${i}</span></div>`;
    }
    gutter.innerHTML = out;
    gutter.scrollTop = ta.scrollTop;
  }
  function syncHighlight() {
    if (!hl || !ta) return;
    hl.innerHTML = highlightPy(ta.value);
    hl.scrollTop = ta.scrollTop;
    hl.scrollLeft = ta.scrollLeft;
  }

  function decodeScript(name) {
    const bytes = doc()?.extras?.[name];
    if (!bytes) return '';
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  }

  /** 统计脚本被哪些块绑定（图表 / 表格） */
  function scriptBindings(name) {
    const out = [];
    for (const s of doc()?.content?.slides || []) {
      for (const b of s.blocks || []) {
        if (b.binding?.script === name || b.content?.script === name) out.push(b);
      }
    }
    return out;
  }

  function renderFileList() {
    const scripts = listScripts();
    if (fileCount) fileCount.textContent = String(scripts.length);
    if (!fileList) return;
    if (!scripts.length) {
      fileList.innerHTML = '<div class="sp-file-empty">暂无脚本 · 插入模板或新建空白</div>';
      return;
    }
    fileList.innerHTML = scripts.map((n) => {
      const binds = scriptBindings(n).length;
      const active = n === current ? ' active' : '';
      const dirty = (n === current && dirtyEditor) ? '<span class="sp-file-dirty" title="未保存到包内">●</span>' : '';
      const badge = binds ? `<span class="sp-file-badge" title="被 ${binds} 个块绑定">${binds} 绑定</span>` : '';
      return `<div class="sp-file-item${active}" data-script-name="${escHtml(n)}" title="点击编辑 ${escHtml(n)}">
        <span class="sp-file-name">${escHtml(n.replace(/^scripts\//, ''))}</span>${badge}${dirty}
        <button class="sp-file-del" data-del-script="${escHtml(n)}" title="从包内移除脚本">✕</button>
      </div>`;
    }).join('');
  }

  function renderBindHint() {
    if (!bindHint) return;
    const name = dsScript?.value || '';
    if (!name) {
      bindHint.className = 'sp-bind-hint muted';
      bindHint.textContent = '当前计算：内置图表（svg-native），未绑定脚本';
      return;
    }
    const binds = scriptBindings(name);
    bindHint.className = 'sp-bind-hint' + (binds.length ? '' : ' muted');
    bindHint.textContent = binds.length
      ? `已绑定 ${binds.length} 个块（${binds.map((b) => b.type).slice(0, 3).join('、')}${binds.length > 3 ? '…' : ''}）`
      : '尚未被任何块绑定：运行后将绑定到当前页图表';
  }

  function setRunState(state, text) {
    if (!runState) return;
    runState.className = `badge ${state}`;
    runState.textContent = text;
  }

  function appendOutput(line, cls = 'muted') {
    logLines.push(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${line}`);
    if (logLines.length > 30) logLines = logLines.slice(-30);
    if (outputBody) {
      outputBody.textContent = logLines.join('\n');
      outputBody.className = cls;
    }
  }

  function setErrorLine(n) {
    errorLine = Number(n) || 0;
    if (errorLineBtn) {
      errorLineBtn.hidden = !errorLine;
      errorLineBtn.textContent = errorLine ? `跳到错误行 ${errorLine}` : '';
    }
    syncGutter();
  }

  function jumpToLine(n) {
    if (!ta || !doc()) return;
    const line = Math.max(1, Math.min(countLines(ta.value), Number(n) || 1));
    const lines = ta.value.split('\n');
    let pos = 0;
    for (let i = 0; i < line - 1; i++) pos += lines[i].length + 1;
    setCollapsed(false);
    ta.focus();
    ta.setSelectionRange(pos, pos + (lines[line - 1]?.length || 0));
    const lineH = 19.2; // 12px * 1.6
    ta.scrollTop = Math.max(0, (line - 4) * lineH);
    syncGutter();
    syncHighlight();
    setEditorStatus(`已定位到第 ${line} 行`, 'muted');
  }

  /** 供 app.js 在任意数据刷新路径上同步运行状态与输出 */
  function recordRun(result, name) {
    const label = name || current || dsScript?.value || '(内置图表)';
    if (!result || result.ok === false) {
      const err = result?.error || '（运行失败但未返回错误信息）';
      setRunState('fail', '失败');
      appendOutput(`✗ ${label}：${err}`, 'fail');
      setErrorLine(parseErrorLine(err));
    } else if (result.changed === false) {
      setRunState('muted', '未变化');
      appendOutput(`• ${label}：数据未变化`, 'muted');
      setErrorLine(0);
    } else {
      setRunState('ok', '成功');
      appendOutput(`✓ ${label}${result.rows != null ? `（${result.rows} 行）` : ''}`, 'ok');
      setErrorLine(0);
    }
  }

  // ---- 脚本下拉（数据管线用）----
  function refreshScriptSelectors(prefer) {
    if (!dsScript) return '';
    const scripts = listScripts();
    const want = prefer !== undefined ? prefer : dsScript.value;
    // V5.1 R17/R18：按当前块类型提供预设脚本（图表 / 表格）+ 包内自定义脚本
    const sel = getSelectedBlock();
    const presets = presetsForBlockType(sel?.type || '');
    const presetNames = new Set(presets.map((p) => presetTargetName(p)));
    const presetOpts = presets.map((p) => {
      const name = presetTargetName(p);
      return `<option value="${escHtml(name)}">${escHtml(p.name)}（预设）</option>`;
    }).join('');
    const customOpts = scripts.filter((n) => !presetNames.has(n))
      .map((n) => `<option value="${escHtml(n)}">${escHtml(n)}</option>`).join('');
    dsScript.innerHTML = '<option value="">（不使用脚本 · 内置渲染）</option>' +
      (presetOpts ? `<optgroup label="图表脚本预设">${presetOpts}</optgroup>` : '') +
      (customOpts ? `<optgroup label="包内脚本">${customOpts}</optgroup>` : '');
    const has = (v) => Array.from(dsScript.options).some((o) => o.value === v);
    dsScript.value = (want && has(want)) ? want : '';
    renderBindHint();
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
    setErrorLine(0);
    ta.value = decodeScript(name);
    syncGutter();
    syncHighlight();
    updateTitle();
    renderFileList();
    if (dsScript && Array.from(dsScript.options).some((o) => o.value === name)) dsScript.value = name;
    renderBindHint();
    setEditorStatus(`已打开 ${name}（${countLines(ta.value)} 行）`, 'muted');
    return true;
  }

  function closeScript() {
    current = null;
    dirtyEditor = false;
    if (ta) ta.value = '';
    syncGutter();
    syncHighlight();
    updateTitle();
    renderFileList();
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
    renderFileList();
    refreshScriptSelectors(current);
    onMutated('script');
    setEditorStatus(`已保存到包内 ${current}（${countLines(code)} 行 · 点工具栏「保存」写入 .hb）`, 'ok');
    return true;
  }

  function deleteScript(name) {
    const d = doc();
    if (!d || !name || d.extras?.[name] === undefined) return false;
    delete d.extras[name];
    onMutated('script');
    refreshScriptSelectors(dsScript?.value === name ? '' : undefined);
    if (current === name) closeScript();
    else renderFileList();
    setStatus(`已从包内移除脚本 ${name}`, 'ok');
    return true;
  }

  async function runScript() {
    if (!current) {
      setEditorStatus('未打开脚本：先在「脚本」窗格选一个脚本或新建空白', 'fail');
      setRunState('fail', '未打开');
      return;
    }
    saveScript();
    setEditorStatus(`正在运行 ${current} …`, 'wait');
    setRunState('wait', '运行中…');
    let res;
    try {
      res = await onRun(current);
    } catch (e) {
      res = { ok: false, error: e?.message || String(e) };
    }
    recordRun(res, current);
    if (!res || !res.ok) {
      setEditorStatus(`✗ 运行失败：\n${res?.error || '（运行失败但未返回错误信息）'}`, 'fail');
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

  async   function insertTemplate() {
    const d = doc();
    if (!d) { setStatus('请先新建或打开文档', 'fail'); return; }
    if (!templates) await loadTemplates();
    if (!templates || !templates.length) { setStatus('模板加载失败：见「脚本」提示', 'fail'); return; }
    const id = tplSelect?.value || templates[0].id;
    const tpl = templates.find((t) => t.id === id) || templates[0];
    const name = uniqueScriptName(d, tpl.id);
    d.extras = d.extras || {};
    d.extras[name] = Array.from(new TextEncoder().encode(tpl.code));
    refreshScriptSelectors(name);
    onMutated('script');
    openScript(name, { expand: true });
    if (scriptStatus) { scriptStatus.className = 'ok'; scriptStatus.textContent = `已插入 ${name}`; }
    setStatus(`已插入模板「${tpl.name}」→ ${name}（未保存）· 可改写后点「运行」`, 'ok');
  }

  /** 为「脚本生成 + 使用内置数据表」的块生成注释：列出运行时会自动读入的变量 */
  function inlineVarComment(d, block) {
    const src = block?.content?.source;
    if (!src || src.kind !== 'script' || src.useInline !== true) return '';
    const list = inlineSourcesOf(d);
    const lines = ['# 已勾选「使用内置数据表」：运行时自动读入以下变量（pandas.read_csv）'];
    if (!list.length) {
      lines.push('# （文档内暂无内嵌表：请在代码栏「管理内置数据表…」新增）');
    } else {
      for (const s of list) {
        const v = inlineVarOf(s, d);
        lines.push(`#   ${v} = pandas.read_csv(...)  # ${s.name || s.id}`);
      }
    }
    return lines.join('\n') + '\n';
  }

  function newBlank(opts = {}) {
    const d = doc();
    if (!d) { setStatus('请先新建或打开文档', 'fail'); return ''; }
    const name = uniqueScriptName(d, opts.name || 'custom');
    const block = getSelectedBlock?.();
    const comment = inlineVarComment(d, block);
    d.extras = d.extras || {};
    d.extras[name] = Array.from(new TextEncoder().encode(`${comment}${BLANK_SCRIPT}`));
    // 当前块来源为脚本生成时，新建空白脚本即绑定到该块
    if (block && block.content?.source && block.content.source.kind === 'script') {
      block.content.source.script = name;
      if (!block.binding || typeof block.binding !== 'object') block.binding = {};
      block.binding.script = name;
    }
    onMutated('script-new');
    refreshScriptSelectors(name);
    openScript(name, { expand: true });
    if (scriptStatus) { scriptStatus.className = 'ok'; scriptStatus.textContent = `已新建 ${name}`; }
    setStatus(`已新建空白脚本 ${name}（未保存）· 可改写后点「运行」`, 'ok');
    return name;
  }

  /** 规范化脚本名：接受 foo / foo.py / scripts/foo.py → scripts/foo.py；非法返回 error */
  function normalizeScriptName(input) {
    let base = String(input ?? '').trim();
    if (!base) return { ok: false, error: '脚本名不能为空' };
    base = base.replace(/\\/g, '/');
    if (base.startsWith('scripts/')) base = base.slice('scripts/'.length);
    if (base.toLowerCase().endsWith('.py')) base = base.slice(0, -3);
    if (!base || base.includes('/')) return { ok: false, error: '只能填写脚本名称，不能包含目录' };
    if (/[<>:"|?*\x00-\x1f]/.test(base)) return { ok: false, error: '脚本名不能包含特殊字符' };
    const name = `scripts/${base}.py`;
    return { ok: true, name, base };
  }

  /** 重命名脚本（文档内重名检查；同步更新引用它的块） */
  function renameScript(oldName, rawNew) {
    const d = doc();
    if (!d || !oldName || d.extras?.[oldName] === undefined) return { ok: false, error: `脚本不存在：${oldName || '(未指定)'}` };
    const norm = normalizeScriptName(rawNew);
    if (!norm.ok) return norm;
    const newName = norm.name;
    if (newName === oldName) return { ok: true, name: newName, unchanged: true };
    const lower = newName.toLowerCase();
    const clash = Object.keys(d.extras || {}).find((k) => k !== oldName && k.toLowerCase() === lower);
    if (clash !== undefined) return { ok: false, error: `文档内已存在同名脚本：${newName}` };
    // 若当前正在编辑旧脚本且有未保存改动，一并迁移
    d.extras = d.extras || {};
    const bytes = (current === oldName && dirtyEditor)
      ? Array.from(new TextEncoder().encode(ta.value))
      : d.extras[oldName];
    delete d.extras[oldName];
    d.extras[newName] = bytes;
    for (const s of d.content?.slides || []) {
      for (const b of s.blocks || []) {
        if (b.binding?.script === oldName) b.binding.script = newName;
        if (b.content?.script === oldName) b.content.script = newName;
        if (b.content?.source?.script === oldName) b.content.source.script = newName;
      }
    }
    if (current === oldName) { current = newName; dirtyEditor = false; updateTitle(); }
    onMutated('script-rename');
    refreshScriptSelectors(dsScript?.value === oldName ? newName : undefined);
    renderFileList();
    return { ok: true, name: newName };
  }

  function editSelected() {
    if (!doc()) { setStatus('请先新建或打开文档', 'fail'); return; }
    const name = dsScript?.value;
    if (!name) {
      setStatus('先在「脚本」窗格选一个脚本，或点「插入模板」新建', 'fail');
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
    } else {
      renderFileList();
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
    syncHighlight();
    updateTitle();
    renderFileList();
    renderBindHint();
    refreshScriptSelectors('');

    handle?.addEventListener('click', toggle);
    initDrag();
    $('btn-script-close')?.addEventListener('click', () => setCollapsed(true));
    $('sd-mask')?.addEventListener('click', () => setCollapsed(true));
    $('btn-script-save')?.addEventListener('click', () => {
      if (!current) { setEditorStatus('未打开脚本', 'fail'); return; }
      saveScript();
    });
    $('btn-script-run')?.addEventListener('click', runScript);
    // btn-script-new / btn-script-run-pane 由 app.js 代码栏统一绑定（需读取当前块的内置数据表勾选）
    $('btn-tpl-insert')?.addEventListener('click', insertTemplate);
    $('btn-script-edit')?.addEventListener('click', editSelected);
    errorLineBtn?.addEventListener('click', () => jumpToLine(errorLine));
    fileList?.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-script]');
      if (del) { e.stopPropagation(); deleteScript(del.dataset.delScript); return; }
      const item = e.target.closest('[data-script-name]');
      if (item) openScript(item.dataset.scriptName, { expand: true });
    });
    gutter?.addEventListener('click', (e) => {
      const lines = Array.from(gutter.querySelectorAll('span'));
      const idx = lines.indexOf(e.target.closest('span'));
      if (idx >= 0) jumpToLine(idx + 1);
    });
    tplSelect?.addEventListener('change', () => {
      const t = templates?.find((x) => x.id === tplSelect.value);
      if (t && scriptStatus) { scriptStatus.className = 'muted'; scriptStatus.textContent = `${t.name}：${t.desc}`; }
    });
    dsScript?.addEventListener('change', () => {
      renderBindHint();
      if (!scriptStatus) return;
      scriptStatus.className = dsScript.value ? 'ok' : 'muted';
      scriptStatus.textContent = dsScript.value
        ? `当前计算：${dsScript.value}（点「刷新数据」或「运行」执行）`
        : '当前计算：内置图表（svg-native）';
    });

    ta?.addEventListener('input', () => {
      dirtyEditor = true;
      updateTitle();
      syncGutter();
      syncHighlight();
      renderFileList();
      setEditorStatus('编辑中（改动尚未保存到包内）', 'wait');
    });
    ta?.addEventListener('scroll', () => {
      if (gutter) gutter.scrollTop = ta.scrollTop;
      if (hl) { hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft; }
    });
    ta?.addEventListener('compositionend', () => {
      syncGutter();
      syncHighlight();
    });
    ta?.addEventListener('keydown', (e) => {
      // 中文输入法组合期不拦截 Enter/Esc/Tab，避免吞掉上屏与换行
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') { e.preventDefault(); setCollapsed(true); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        e.stopPropagation();
        if (current) saveScript();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        runScript();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        insertText('    ');
        syncGutter();
        syncHighlight();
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
        syncGutter();
        syncHighlight();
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
    deleteScript,
    renameScript,
    normalizeScriptName,
    runScript,
    insertTemplate,
    newBlank,
    editSelected,
    refreshScriptSelectors,
    syncDoc,
    renderFileList,
    renderBindHint,
    recordRun,
    jumpToLine,
    getSelectedScript: () => dsScript?.value || '',
    getEditingScript: () => current,
    listScripts,
    getErrorLine: () => errorLine,
    getLogs: () => logLines.slice(),
  };
}
