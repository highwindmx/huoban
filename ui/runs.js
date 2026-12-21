// V5 W3：行内富文本 runs 纯函数与 DOM 序列化。
// 数据约定：content.text 始终是 runs 拼接的纯文本镜像（供搜索/大纲/占位符/旧版降级），
// content.runs 仅在有标记时写出；无 runs 等同单 run 纯文本。
// 标记 m：b 粗体 / i 斜体 / u 下划线 / strike / code / color / size(设计 px) /
// font / link({type,target}) / sub / sup。

import { paintCites } from './references.js';

const MARK_KEYS = ['b', 'i', 'u', 'strike', 'code', 'color', 'size', 'font', 'link', 'sub', 'sup'];

export function normalizeRuns(content) {
  const c = content || {};
  const def = c.runDefaults && typeof c.runDefaults === 'object' && Object.keys(c.runDefaults).length
    ? { ...c.runDefaults } : null;
  if (Array.isArray(c.runs) && c.runs.length) {
    const out = [];
    for (const r of c.runs) {
      const t = String(r?.t ?? '');
      if (!t) continue;
      const own = r.m && typeof r.m === 'object' ? r.m : null;
      const m = def || own ? { ...(def || {}), ...(own || {}) } : undefined;
      out.push(m && Object.keys(m).length ? { t, m } : { t });
    }
    return out.length ? out : [{ t: String(c.text ?? '') }];
  }
  if (def) return [{ t: String(c.text ?? ''), m: def }];
  return [{ t: String(c.text ?? '') }];
}

export function plainText(runs) {
  return (runs || []).map((r) => String(r?.t ?? '')).join('');
}

function sameMark(a, b) {
  const ka = a ? Object.keys(a).sort() : [];
  const kb = b ? Object.keys(b).sort() : [];
  if (ka.length !== kb.length) return false;
  return ka.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** 合并相邻同标记 run，去掉空 run；无标记时不写 m。 */
export function compactRuns(runs) {
  const out = [];
  for (const r of runs || []) {
    const t = String(r?.t ?? '');
    if (!t) continue;
    const m = r.m && Object.keys(r.m).length ? r.m : undefined;
    const prev = out[out.length - 1];
    if (prev && sameMark(prev.m, m)) prev.t += t;
    else out.push(m ? { t, m } : { t });
  }
  return out;
}

/** runs → content：写回 text 镜像；无标记时删除 runs，避免字段膨胀。 */
export function runsToContent(content, runs) {
  const c = { ...(content || {}) };
  const compact = compactRuns(runs);
  c.text = plainText(compact);
  const marked = compact.some((r) => r.m && Object.keys(r.m).length);
  if (marked) c.runs = compact.map((r) => (r.m ? { t: r.t, m: r.m } : { t: r.t }));
  else delete c.runs;
  return c;
}

/** 在 [start,end) 上切换标记；若区间内全部已带该标记则移除，否则统一加上。 */
export function applyMarkRange(runs, start, end, mark) {
  const text = plainText(runs);
  const s = Math.max(0, Math.min(text.length, start));
  const e = Math.max(s, Math.min(text.length, end));
  if (s === e) return runs;
  const keys = Object.keys(mark || {});
  if (!keys.length) return runs;
  const chars = [];
  let pos = 0;
  for (const r of runs || []) {
    for (const ch of String(r?.t ?? '')) {
      chars.push({ ch, m: r?.m ? { ...r.m } : {} });
      pos++;
    }
  }
  const covered = chars.slice(s, e);
  const toggleOff = keys.every((k) => covered.length > 0 && covered.every((c) =>
    JSON.stringify(c.m[k]) === JSON.stringify(mark[k])));
  for (let i = s; i < e; i++) {
    for (const k of keys) {
      if (toggleOff) delete chars[i].m[k];
      else chars[i].m[k] = mark[k];
    }
  }
  const out = [];
  for (const c of chars) {
    const m = Object.keys(c.m).length ? c.m : undefined;
    const prev = out[out.length - 1];
    if (prev && sameMark(prev.m, m)) prev.t += c.ch;
    else out.push(m ? { t: c.ch, m } : { t: c.ch });
  }
  return out;
}

/** R36：仅清除区间内指定标记键（保留 b/i/color 等其他标记） */
export function clearMarkKeysRange(runs, start, end, keys) {
  const text = plainText(runs);
  const s = Math.max(0, Math.min(text.length, start));
  const e = Math.max(s, Math.min(text.length, end));
  if (s === e || !Array.isArray(keys) || !keys.length) return runs;
  const out = [];
  let pos = 0;
  for (const r of runs || []) {
    const seg = String(r?.t ?? '');
    const lo = pos, hi = pos + seg.length;
    const m0 = r?.m && Object.keys(r.m).length ? r.m : null;
    const push = (t, m) => { if (t) out.push(m && Object.keys(m).length ? { t, m: { ...m } } : { t }); };
    if (hi <= s || lo >= e) { push(seg, m0); pos = hi; continue; }
    const a = Math.max(lo, s), b = Math.min(hi, e);
    const keepM = m0 ? { ...m0 } : null;
    const cutM = m0 ? { ...m0 } : null;
    if (cutM) for (const k of keys) delete cutM[k];
    if (a > lo) push(seg.slice(0, a - lo), keepM);
    push(seg.slice(a - lo, b - lo), cutM);
    if (b < hi) push(seg.slice(b - lo), keepM);
    pos = hi;
  }
  return compactRuns(out);
}

/** 清除选中区间所有 run 标记（等价于「清除格式」）。 */
export function clearMarksRange(runs, start, end) {
  const text = plainText(runs);
  const s = Math.max(0, Math.min(text.length, start));
  const e = Math.max(s, Math.min(text.length, end));
  if (s === e) return runs;
  const out = [];
  let pos = 0;
  for (const r of runs || []) {
    const seg = String(r?.t ?? '');
    const lo = pos, hi = pos + seg.length;
    if (hi <= s || lo >= e) out.push({ t: seg, ...(r?.m && Object.keys(r.m).length ? { m: { ...r.m } } : {}) });
    else {
      const leftEnd = Math.min(hi, s), rightStart = Math.max(lo, e);
      if (leftEnd > lo) out.push({ t: seg.slice(0, leftEnd - lo), ...(r?.m && Object.keys(r.m).length ? { m: { ...r.m } } : {}) });
      if (rightStart < hi) out.push({ t: seg.slice(rightStart - lo), ...(r?.m && Object.keys(r.m).length ? { m: { ...r.m } } : {}) });
    }
    pos = hi;
  }
  return compactRuns(out);
}

export function markAt(runs, pos) {
  let i = 0;
  for (const r of runs || []) {
    const len = String(r?.t ?? '').length;
    if (pos >= i && pos < i + len) return r.m || {};
    i += len;
  }
  return {};
}

/** 光标/选区在 root 内的字符偏移（兼容文本节点与元素容器，如 Ctrl+A 的 selectNodeContents）。 */
export function selectionOffsets(root) {
  const sel = window.getSelection && window.getSelection();
  if (!sel || !sel.rangeCount || !root) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const textLen = (node) => {
    if (!node) return 0;
    if (node.nodeType === Node.TEXT_NODE) return String(node.nodeValue || '').length;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let sum = 0, n;
    while ((n = walker.nextNode())) sum += String(n.nodeValue || '').length;
    return sum;
  };
  const offset = (node, off) => {
    // 文本节点：累加到该节点；元素节点：先算前 off 个子节点，再累加祖先中位于 node 之前的兄弟文本。
    let sum = 0;
    if (node.nodeType === Node.TEXT_NODE) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        if (n === node) return sum + off;
        sum += String(n.nodeValue || '').length;
      }
      return sum;
    }
    for (let i = 0; i < off && i < node.childNodes.length; i++) sum += textLen(node.childNodes[i]);
    let cur = node;
    while (cur && cur !== root) {
      const parent = cur.parentNode;
      if (!parent) break;
      for (let i = 0; i < parent.childNodes.length && parent.childNodes[i] !== cur; i++) {
        sum += textLen(parent.childNodes[i]);
      }
      cur = parent;
    }
    return sum;
  };
  const a = offset(range.startContainer, range.startOffset);
  const b = offset(range.endContainer, range.endOffset);
  return range.collapsed ? { start: a, end: a } : { start: Math.min(a, b), end: Math.max(a, b) };
}

/** 按字符偏移恢复选区（格式化重绘 DOM 后保持光标）。 */
export function restoreSelection(root, start, end) {
  if (!root || start == null) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let sum = 0, n, sn = null, so = 0, en = null, eo = 0;
  while ((n = walker.nextNode())) {
    const len = n.nodeValue.length;
    if (!sn && start <= sum + len) { sn = n; so = Math.max(0, start - sum); }
    if (end <= sum + len) { en = n; eo = Math.max(0, end - sum); break; }
    sum += len;
  }
  if (!sn || !en) return;
  try {
    const r = document.createRange();
    r.setStart(sn, so);
    r.setEnd(en, eo);
    const sel = window.getSelection && window.getSelection();
    if (sel) { sel.removeAllRanges(); sel.addRange(r); }
  } catch (_) { /* WebView 选区异常时忽略 */ }
}

function markStyle(m) {
  const s = {};
  if (!m) return s;
  if (m.b) s.fontWeight = '700';
  if (m.i) s.fontStyle = 'italic';
  if (m.u) s.textDecoration = (m.strike ? 'underline line-through' : 'underline');
  else if (m.strike) s.textDecoration = 'line-through';
  if (m.color) s.color = m.color;
  if (m.size) s.fontSize = `${m.size}px`;
  if (m.font) {
    const f = String(m.font).trim();
    s.fontFamily = f ? (/^["']/.test(f) ? `${f}, var(--doc-body-font)` : `"${f.replace(/"/g, '\\"')}", var(--doc-body-font)`) : '';
  }
  if (m.sub) s.verticalAlign = 'sub';
  if (m.sup) s.verticalAlign = 'super';
  if (m.code) {
    s.fontFamily = 'ui-monospace, Consolas, monospace';
    s.background = 'rgba(175,184,193,0.24)';
    s.borderRadius = '3px';
    s.padding = '0 2px';
  }
  return s;
}

export function applyMarkToDomStyle(el, m) {
  const s = markStyle(m);
  for (const [k, v] of Object.entries(s)) el.style[k] = v;
  if (m?.link) {
    el.dataset.linkType = m.link.type || 'url';
    el.dataset.linkTarget = m.link.target || '';
    el.classList.add('hb-run-link');
  }
}

/** 渲染 runs：display=true 时逐 run 编译引用；edit=true 时输出原始 [@key] 并带 data-run-m。 */
export function renderRunsInto(inner, runs, ctx, opts = {}) {
  if (!inner) return;
  const display = opts.edit !== true;
  const list = Array.isArray(runs) && runs.length ? runs : [{ t: '' }];
  const frag = document.createDocumentFragment();
  for (const r of list) {
    const text = String(r?.t ?? '');
    const marked = r?.m && Object.keys(r.m).length > 0;
    const host = document.createElement(display && !marked ? 'span' : 'span');
    host.className = 'hb-run';
    if (marked) {
      host.dataset.runM = JSON.stringify(r.m);
      applyMarkToDomStyle(host, r.m);
    }
    if (display) {
      const tmp = document.createElement('span');
      const shown = typeof opts.transform === 'function' ? opts.transform(text) : text;
      paintCites(tmp, shown, ctx?.citeIndex || null);
      host.replaceChildren(...Array.from(tmp.childNodes));
    } else {
      host.textContent = text;
    }
    frag.appendChild(host);
  }
  inner.replaceChildren(frag);
}

/** 从编辑态 DOM 序列化回 runs：文本节点继承祖先 span[data-run-m] 的标记。 */
export function serializeRunsFromDom(inner) {
  const out = [];
  const push = (t, m) => {
    if (!t) return;
    const prev = out[out.length - 1];
    if (prev && sameMark(prev.m, m)) prev.t += t;
    else out.push(m && Object.keys(m).length ? { t, m: { ...m } } : { t });
  };
  const walk = (node, inherited) => {
    if (node.nodeType === Node.TEXT_NODE) {
      push(node.nodeValue || '', inherited);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    let m = inherited;
    if (node.dataset && node.dataset.runM) {
      try { m = { ...inherited, ...JSON.parse(node.dataset.runM) }; } catch (_) { /* 坏标记忽略 */ }
    }
    for (const child of Array.from(node.childNodes)) walk(child, m);
  };
  for (const child of Array.from(inner.childNodes)) walk(child, {});
  return compactRuns(out);
}

/** 有任一 run 标记或默认 run 标记时返回 true（用于编辑器选择渲染路径）。 */
export function hasRuns(content) {
  if (content?.runDefaults && typeof content.runDefaults === 'object' && Object.keys(content.runDefaults).length) return true;
  return Array.isArray(content?.runs) && content.runs.some((r) => r?.m && Object.keys(r.m).length);
}

export { MARK_KEYS };
