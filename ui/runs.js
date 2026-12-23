// V5 W3：行内富文本 runs 纯函数与 DOM 序列化。
// 数据约定：content.text 始终是 runs 拼接的纯文本镜像（供搜索/大纲/占位符/旧版降级），
// content.runs 仅在有标记时写出；无 runs 等同单 run 纯文本。
// 标记 m：b 粗体 / i 斜体 / u 下划线 / strike / code / color / size(设计 px) /
// font / link({type,target}) / sub / sup。

import { paintCites } from './references.js';

const MARK_KEYS = ['b', 'i', 'u', 'strike', 'code', 'color', 'bg', 'size', 'font', 'link', 'sub', 'sup'];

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

/** 在 [start,end) 上设置指定标记键的值（非切换：即使区间已同值也保持不变） */
export function setMarkRange(runs, start, end, mark) {
  const text = plainText(runs);
  const s = Math.max(0, Math.min(text.length, start));
  const e = Math.max(s, Math.min(text.length, end));
  const keys = Object.keys(mark || {});
  if (s === e || !keys.length) return runs;
  const chars = [];
  for (const r of runs || []) {
    for (const ch of String(r?.t ?? '')) chars.push({ ch, m: r?.m ? { ...r.m } : {} });
  }
  for (let i = s; i < e; i++) Object.assign(chars[i].m, mark);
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
    const m0 = r?.m && Object.keys(r.m).length ? { ...r.m } : null;
    if (hi <= s || lo >= e) { if (seg) out.push(m0 ? { t: seg, m: m0 } : { t: seg }); pos = hi; continue; }
    const a = Math.max(lo, s), b = Math.min(hi, e);
    // 区间内只去标记、保留文字（修复整段清除格式时把内容一并清空的问题）
    if (a > lo) { const t = seg.slice(0, a - lo); if (t) out.push(m0 ? { t, m: m0 } : { t }); }
    if (b > a) { const t = seg.slice(a - lo, b - lo); if (t) out.push({ t }); }
    if (b < hi) { const t = seg.slice(b - lo); if (t) out.push(m0 ? { t, m: m0 } : { t }); }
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

/** 判断列表行/占位标记节点：分析 DOM 文本流时忽略标记、块级行之间补换行。 */
function isMarkerEl(n) { return !!(n && n.nodeType === 1 && n.dataset && n.dataset.hbMarker === '1'); }
function isBlockEl(n) {
  if (!n || n.nodeType !== 1) return false;
  if (n.classList && n.classList.contains('hb-list-line')) return true;
  return n.tagName === 'DIV' || n.tagName === 'P' || n.tagName === 'LI';
}
function hasFollowingContent(kids, idx) {
  for (let j = idx + 1; j < kids.length; j++) {
    const n = kids[j];
    if (n.nodeType === 3) { if (n.nodeValue) return true; continue; }
    if (n.nodeType === 1) {
      if (isMarkerEl(n)) continue;
      return true;
    }
  }
  return false;
}

/** 分析 DOM 文本流：events 用于序列化；nodes 记录各节点在行内文本流中的起止偏移（列表行间含换行）。 */
function analyzeDom(root) {
  const events = [];
  const nodes = new Map();
  let pos = 0;
  const pushText = (node, text, mark) => {
    const start = pos;
    events.push({ type: 'text', node, text, mark, start, end: start + text.length });
    nodes.set(node, { start, end: start + text.length });
    pos += text.length;
  };
  const pushBreak = (mark) => {
    events.push({ type: 'break', mark, start: pos, end: pos + 1 });
    pos += 1;
  };
  function walkChildren(parent, inherited) {
    const kids = Array.from(parent.childNodes);
    let emitted = false;
    let prevBlock = false;
    for (let i = 0; i < kids.length; i++) {
      const n = kids[i];
      if (isMarkerEl(n)) { nodes.set(n, { start: pos, end: pos }); continue; }
      if (n.nodeType === 3) {
        const text = n.nodeValue || '';
        if (!text) { nodes.set(n, { start: pos, end: pos }); continue; }
        if (prevBlock && emitted) pushBreak(inherited);
        pushText(n, text, inherited);
        emitted = true; prevBlock = false;
        continue;
      }
      if (n.nodeType !== 1) continue;
      if (n.tagName === 'BR') {
        nodes.set(n, { start: pos, end: pos });
        if (!hasFollowingContent(kids, i)) continue; // 行尾占位 <br> 不产生换行
        if (prevBlock && emitted) pushBreak(inherited);
        pushBreak(inherited);
        emitted = true; prevBlock = false;
        continue;
      }
      let m = inherited;
      if (n.dataset && n.dataset.runM) {
        try { m = { ...inherited, ...JSON.parse(n.dataset.runM) }; } catch (_) { /* 坏标记忽略 */ }
      }
      if (isBlockEl(n)) {
        if (emitted) pushBreak(inherited);
        nodes.set(n, { start: pos, end: pos });
        walkChildren(n, m);
        const rec = nodes.get(n); if (rec) rec.end = pos;
        emitted = true; prevBlock = true;
      } else {
        if (prevBlock && emitted) pushBreak(inherited);
        nodes.set(n, { start: pos, end: pos });
        walkChildren(n, m);
        const rec = nodes.get(n); if (rec) rec.end = pos;
        emitted = true; prevBlock = false;
      }
    }
  }
  nodes.set(root, { start: 0, end: 0 });
  walkChildren(root, {});
  const rootRec = nodes.get(root); if (rootRec) rootRec.end = pos;
  return { events, nodes, length: pos };
}

/** 从编辑态 DOM 序列化回 runs：文本节点继承祖先 span[data-run-m] 的标记；列表行之间写回 \n。 */
export function serializeRunsFromDom(inner) {
  const out = [];
  const push = (t, m) => {
    if (!t) return;
    const prev = out[out.length - 1];
    if (prev && sameMark(prev.m, m)) prev.t += t;
    else out.push(m && Object.keys(m).length ? { t, m: { ...m } } : { t });
  };
  const info = analyzeDom(inner);
  for (const ev of info.events) {
    if (ev.type === 'break') push('\n', ev.mark);
    else push(ev.text, ev.mark);
  }
  return compactRuns(out);
}

/** 光标/选区在 root 内的字符偏移（兼容文本节点、元素容器与列表行间换行）。 */
export function selectionOffsets(root) {
  const sel = window.getSelection && window.getSelection();
  if (!sel || !sel.rangeCount || !root) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const info = analyzeDom(root);
  const offsetOf = (node, off) => {
    if (!node) return 0;
    if (node.nodeType === Node.TEXT_NODE) {
      const rec = info.nodes.get(node);
      if (!rec) return info.length;
      return rec.start + Math.max(0, Math.min(String(node.nodeValue || '').length, off));
    }
    const kids = Array.from(node.childNodes);
    if (off <= 0) { const rec = info.nodes.get(node); return rec ? rec.start : 0; }
    if (off >= kids.length) { const rec = info.nodes.get(node); return rec ? rec.end : info.length; }
    for (let i = off; i < kids.length; i++) {
      const c = kids[i];
      if (isMarkerEl(c)) continue;
      const rec = info.nodes.get(c);
      if (rec) return rec.start;
    }
    const rec = info.nodes.get(node);
    return rec ? rec.end : info.length;
  };
  const a = offsetOf(range.startContainer, range.startOffset);
  const b = offsetOf(range.endContainer, range.endOffset);
  return range.collapsed ? { start: a, end: a } : { start: Math.min(a, b), end: Math.max(a, b) };
}

/** 按字符偏移恢复选区（格式化重绘 DOM 后保持光标）；列表行间换行占位由偏移映射跳过。 */
export function restoreSelection(root, start, end) {
  if (!root || start == null) return;
  const info = analyzeDom(root);
  const texts = info.events.filter((ev) => ev.type === 'text');
  if (!texts.length) return;
  const locate = (pos) => {
    for (const ev of texts) {
      if (pos <= ev.end) {
        const off = Math.max(0, Math.min(ev.text.length, pos - ev.start));
        return { node: ev.node, offset: off };
      }
    }
    const last = texts[texts.length - 1];
    return { node: last.node, offset: last.text.length };
  };
  try {
    const a = locate(start);
    const b = locate(end == null ? start : end);
    const r = document.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset);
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
  if (m.bg) s.backgroundColor = m.bg;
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


/** 有任一 run 标记或默认 run 标记时返回 true（用于编辑器选择渲染路径）。 */
export function hasRuns(content) {
  if (content?.runDefaults && typeof content.runDefaults === 'object' && Object.keys(content.runDefaults).length) return true;
  return Array.isArray(content?.runs) && content.runs.some((r) => r?.m && Object.keys(r.m).length);
}

export { MARK_KEYS };
