// V5 W4 / V5.1 R33：查找与替换（Ctrl+F / Ctrl+H），左栏任务面板。
// 匹配 content.text（含形状文字对象）、页眉/页脚/图题、演讲者备注与表格单元格（只读展示）。
import { getTableData } from './table-model.js';

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 文本块正在就地编辑时，Esc 应优先让编辑器取消本次编辑，不被查找面板吞掉。
function isTextEditing() {
  return !!document.querySelector('.hb-text-inner[contenteditable="true"]');
}

function fieldText(doc, slide, hit) {
  if (hit.field === 'notes') return String(slide.notes ?? '');
  const b = (slide.blocks || []).find((x) => x.id === hit.blockId);
  return String(b?.content?.text ?? '');
}

function setFieldText(slide, hit, value) {
  if (hit.field === 'notes') { slide.notes = value; return { hadRich: false }; }
  const b = (slide.blocks || []).find((x) => x.id === hit.blockId);
  if (!b) return { hadRich: false };
  b.content = b.content || {};
  const hadRich = Boolean(b.content.runs || b.content.runDefaults);
  b.content.text = value;
  if (hadRich) { delete b.content.runs; delete b.content.runDefaults; }
  return { hadRich };
}

export function collectHits(doc, query, scope = 'all', current = 0) {
  const q = String(query || '');
  if (!q || !doc?.content?.slides) return [];
  const low = q.toLowerCase();
  const slides = doc.content.slides;
  const out = [];
  const add = (slideIndex, slide, field, blockId, text) => {
    const s = String(text ?? '');
    const lo = s.toLowerCase();
    let at = 0;
    while (at <= lo.length - q.length) {
      const i = lo.indexOf(low, at);
      if (i < 0) break;
      out.push({
        slideIndex, slideName: slide.name || `第 ${slideIndex + 1} 页`, field, blockId,
        start: i, end: i + q.length,
        snippet: s.slice(Math.max(0, i - 14), Math.min(s.length, i + q.length + 18)).replace(/\s+/g, ' '),
      });
      at = i + Math.max(1, q.length);
    }
  };
  const indices = scope === 'current' ? [current] : slides.map((_, i) => i);
  for (const i of indices) {
    const slide = slides[i];
    if (!slide) continue;
    if (scope === 'notes') { add(i, slide, 'notes', '', slide.notes || ''); continue; }
    for (const b of slide.blocks || []) {
      if (!b || !['text', 'header', 'footer', 'pagenum', 'caption', 'shape', 'table'].includes(b.type)) continue;
      const c = b.content || {};
      if (b.type === 'table') {
        try {
          const td = getTableData(b, doc, null);
          const tb = td?.table;
          if (tb && Array.isArray(tb.rows)) {
            const cols = tb.columns || [];
            tb.rows.forEach((row, ri) => {
              for (const col of cols) {
                const val = row?.[col.key];
                if (val === null || val === undefined) continue;
                const text = String(val);
                if (text.toLowerCase().includes(low) && q) {
                  let at = text.toLowerCase().indexOf(low);
                  out.push({
                    slideIndex: i, slideName: slide.name || `第 ${i + 1} 页`, field: 'cell', blockId: b.id,
                    row: ri, col: col.key, start: at, end: at + q.length,
                    snippet: `${col.title || col.key}: ${text.slice(0, 40)}`,
                  });
                }
              }
            });
          }
        } catch (_) { /* 表格快照缺失忽略 */ }
        continue;
      }
      if (typeof c.text === 'string') add(i, slide, 'text', b.id, c.text);
      else if (c.text && typeof c.text === 'object' && typeof c.text.text === 'string') add(i, slide, 'text', b.id, c.text.text);
    }
    if (scope === 'all') add(i, slide, 'notes', '', slide.notes || '');
  }
  return out;
}

export function initFindReplace(hooks = {}) {
  const host = document.getElementById('find-panel-host') || document.body;
  const overlay = document.createElement('div');
  overlay.className = 'fr-panel';
  overlay.id = 'find-replace-dialog';
  overlay.hidden = true;
  overlay.setAttribute('role', 'region');
  overlay.setAttribute('aria-label', '查找与替换');
  overlay.innerHTML = `
    <div class="fr-grid">
      <label for="fr-query">查找</label><input type="text" id="fr-query" placeholder="输入要查找的文本" />
      <label for="fr-replace">替换为</label><input type="text" id="fr-replace" placeholder="替换文本（可留空）" />
      <label for="fr-scope">范围</label><select id="fr-scope"><option value="current">当前页</option><option value="all" selected>全部页（含备注）</option><option value="notes">仅备注</option></select>
    </div>
    <div class="fr-actions">
      <button type="button" id="fr-find">查找</button>
      <button type="button" id="fr-replace-one">替换当前</button>
      <button type="button" id="fr-replace-all">全部替换</button>
      <span class="fr-status" id="fr-status" role="status"></span>
    </div>
    <div class="fr-results" id="fr-results"></div>`;
  host.appendChild(overlay);

  const q = overlay.querySelector('#fr-query');
  const rep = overlay.querySelector('#fr-replace');
  const scope = overlay.querySelector('#fr-scope');
  const status = overlay.querySelector('#fr-status');
  const results = overlay.querySelector('#fr-results');
  let hits = [];
  let active = -1;
  let open = false;
  let debounceTimer = null;
  let prevLeft = null;

  const slideIndex = () => (typeof hooks.getCurrentIndex === 'function' ? hooks.getCurrentIndex() : 0);
  const doc = () => (typeof hooks.getDoc === 'function' ? hooks.getDoc() : null);

  function setStatus(text, cls = '') {
    status.textContent = text;
    status.className = `fr-status ${cls}`;
  }

  function clearMark() {
    document.querySelectorAll('.hb-fr-hit-mark').forEach((n) => {
      const parent = n.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(n.textContent || ''), n);
      parent.normalize?.();
    });
  }

  function markHit() {
    clearMark();
    const h = hits[active];
    if (!h || !h.blockId) return;
    const el = document.querySelector(`.hb-block[data-block-id="${h.blockId}"]`);
    if (!el) return;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
      const txt = node.nodeValue || '';
      const at = txt.toLowerCase().indexOf(String(q.value || '').toLowerCase());
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, Math.min(txt.length, at + q.value.length));
      const mark = document.createElement('span');
      mark.className = 'hb-fr-hit-mark';
      try { range.surroundContents(mark); } catch (_) { /* 跨节点忽略 */ }
      break;
    }
  }

  function renderResults() {
    if (!hits.length) {
      results.innerHTML = q.value.trim() ? '<div class="fr-empty">没有匹配结果</div>' : '<div class="fr-empty">输入关键词开始查找</div>';
      return;
    }
    results.innerHTML = hits.map((h, i) => `<button type="button" class="fr-hit${i === active ? ' active' : ''}" data-i="${i}">
      <span class="fr-loc">第 ${h.slideIndex + 1} 页 · ${h.field === 'notes' ? '备注' : h.field === 'cell' ? '表格' : h.field === 'chrome' ? '页眉页脚' : esc(h.blockId)}</span>
      <span class="fr-snip">${esc(h.snippet)}</span></button>`).join('');
    results.querySelector('.fr-hit.active')?.scrollIntoView({ block: 'nearest' });
  }

  function jumpToHit(i) {
    const h = hits[i];
    if (!h) return;
    active = i;
    hooks.gotoSlide?.(h.slideIndex);
    if (h.blockId) hooks.selectBlock?.(h.blockId);
    renderResults();
    markHit();
    setStatus(`第 ${i + 1} / ${hits.length} 个命中`, 'ok');
  }

  function search({ keep = false } = {}) {
    const d = doc();
    clearMark();
    if (!d) { hits = []; active = -1; renderResults(); setStatus('请先打开文档', 'err'); return; }
    hits = collectHits(d, q.value, scope.value, slideIndex());
    if (!keep) active = hits.length ? 0 : -1;
    if (active >= hits.length) active = hits.length - 1;
    renderResults();
    if (q.value.trim()) setStatus(hits.length ? `共 ${hits.length} 个命中` : '没有匹配结果', hits.length ? 'ok' : 'muted');
  }

  function replaceCurrent() {
    if (!hits.length || active < 0) { setStatus('没有可替换的命中', 'err'); return; }
    const hit = hits[active];
    if (hit.field === 'cell') { setStatus('表格单元格命中只读展示，请在表格中直接编辑', 'warn'); return; }
    const d = doc();
    if (!d) return;
    const replacement = rep.value;
    let cleared = false;
    hooks.commit?.('替换文本', () => {
      const slide = d.content.slides[hit.slideIndex];
      if (!slide) return;
      const text = fieldText(d, slide, hit);
      const next = text.slice(0, hit.start) + replacement + text.slice(hit.end);
      cleared = setFieldText(slide, hit, next).hadRich;
    });
    search();
    if (cleared) setStatus('已替换；原行内格式已清除为纯文本', 'warn');
  }

  function replaceAll() {
    if (!hits.length) { setStatus('没有可替换的命中', 'err'); return; }
    const d = doc();
    if (!d) return;
    hits = hits.filter((h) => h.field !== 'cell');
    if (!hits.length) { setStatus('表格单元格命中只读展示，没有可替换的文本命中', 'warn'); return; }
    const count = hits.length;
    if (hits.length > 1 && typeof hooks.confirm === 'function' && !hooks.confirm(`将替换 ${count} 处，继续？`)) return;
    const groups = new Map();
    for (const h of hits) {
      const key = `${h.slideIndex}:${h.field}:${h.blockId}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(h);
    }
    let clearedCount = 0;
    hooks.commit?.('全部替换', () => {
      for (const list of groups.values()) {
        const first = list[0];
        const slide = d.content.slides[first.slideIndex];
        if (!slide) continue;
        let text = fieldText(d, slide, first);
        for (let i = list.length - 1; i >= 0; i--) {
          const h = list[i];
          text = text.slice(0, h.start) + rep.value + text.slice(h.end);
        }
        if (setFieldText(slide, first, text).hadRich) clearedCount++;
      }
    });
    search();
    setStatus(clearedCount ? `已替换 ${count} 处；${clearedCount} 个块/备注的行内格式已清除为纯文本` : `已替换 ${count} 处`, clearedCount ? 'warn' : 'ok');
  }

  function show(replaceMode = false) {
    if (!open) prevLeft = window.__shell?.getLeft?.() || 'slides';
    open = true;
    overlay.hidden = false;
    if ((window.__shell?.getLeft?.() || '') !== 'find') hooks.showFind?.();
    const d = doc();
    if (d && q.value.trim()) search({ keep: true });
    else renderResults();
    setTimeout(() => { q.focus(); q.select(); }, 0);
    if (replaceMode) setTimeout(() => rep.focus(), 0);
  }

  function hide() {
    const wasOpen = open;
    open = false;
    overlay.hidden = true;
    clearMark();
    if (wasOpen) hooks.hideFind?.(prevLeft || 'slides');
  }

  overlay.addEventListener('click', (e) => {
    const hit = e.target.closest('.fr-hit');
    if (hit) jumpToHit(Number(hit.dataset.i));
  });
  overlay.querySelector('#fr-find').addEventListener('click', () => { search(); if (hits.length) jumpToHit(active < 0 ? 0 : active); });
  overlay.querySelector('#fr-replace-one').addEventListener('click', replaceCurrent);
  overlay.querySelector('#fr-replace-all').addEventListener('click', replaceAll);
  q.addEventListener('input', () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => search(), 120);
  });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (!hits.length) search(); else jumpToHit((active + 1) % hits.length); }
    if (e.key === 'Escape' && !isTextEditing()) { e.preventDefault(); hide(); }
  });
  rep.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !isTextEditing()) { e.preventDefault(); hide(); } });
  scope.addEventListener('change', () => search());
  document.getElementById('btn-find-close')?.addEventListener('click', () => hide());

  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && open) {
      if (isTextEditing()) return; // 让位给编辑器的 Esc 取消编辑
      e.preventDefault(); e.stopImmediatePropagation();
      hide();
      return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'f') { e.preventDefault(); e.stopImmediatePropagation(); show(false); }
    else if (k === 'h') { e.preventDefault(); e.stopImmediatePropagation(); show(true); }
  }, true);

  return {
    open: show,
    close: hide,
    search,
    replaceCurrent,
    replaceAll,
    isOpen: () => open,
    getHits: () => hits.slice(),
    getActive: () => active,
    setQuery: (v) => { q.value = v; },
    setReplace: (v) => { rep.value = v; },
    setScope: (v) => { scope.value = v; },
    clearMark,
  };
}
