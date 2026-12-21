// V5.1 P4 形状块渲染：基础类型收敛为 rect / ellipse / line（旧 roundRect/arrow/chevron 只读兼容），
// 支持透明填充（默认）、描边粗细/线型、圆角、线形端点样式与自定义 SVG 形状。
// 形状文本复用 W3 runs（content.text 可为字符串或 {text,runs}）。

import { renderRunsInto, normalizeRuns, hasRuns } from '../../runs.js';
import { applyBlockTransform } from './geometry.js';
import { normalizeShape, sanitizeSvg, findCustomShape } from '../../shapes.js';

function escAttr(s) { return String(s ?? '').replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[c])); }

function endMarkerSvg(type, color) {
  const c = escAttr(color || 'currentColor');
  if (type === 'circle') return `<svg viewBox="0 0 12 12" width="100%" height="100%"><circle cx="6" cy="6" r="5" fill="${c}"/></svg>`;
  if (type === 'diamond') return `<svg viewBox="0 0 12 12" width="100%" height="100%"><path d="M6 0 L12 6 L6 12 L0 6 Z" fill="${c}"/></svg>`;
  if (type === 'triangle') return `<svg viewBox="0 0 12 12" width="100%" height="100%"><path d="M2 0 L11 6 L2 12 Z" fill="${c}"/></svg>`;
  return `<svg viewBox="0 0 12 12" width="100%" height="100%"><path d="M0 0 L12 6 L0 12 Z" fill="${c}"/></svg>`;
}

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-shape';
  applyRect(el, block.rect);
  const c = block.content || {};
  const norm = normalizeShape(c);
  const kind = norm.kind;
  el.dataset.shape = norm.isLegacy ? norm.raw : kind;
  const fill = norm.fill;
  const stroke = norm.stroke;
  const strokeOn = !!(stroke.color && stroke.width > 0);

  const body = document.createElement('div');
  body.className = 'hb-shape-body';
  el.appendChild(body);

  if (kind === 'custom') {
    // 自定义 SVG：块内快照优先，其次会话/全局库
    const ref = norm.shapeRef || {};
    const svgRaw = ref.svg || findCustomShape(ref.id)?.svg || '';
    let svg = '';
    try { svg = sanitizeSvg(svgRaw); } catch (_) { svg = ''; }
    body.classList.add('hb-shape-custom');
    body.style.background = 'transparent';
    body.style.color = fill || (stroke.color || '');
    if (svg) {
      body.innerHTML = svg;
      const svgEl = body.querySelector('svg');
      if (svgEl) {
        svgEl.style.width = '100%';
        svgEl.style.height = '100%';
        svgEl.style.display = 'block';
        if (fill) body.querySelectorAll('[data-part="fill"]').forEach((n) => n.setAttribute('fill', fill));
        if (strokeOn) body.querySelectorAll('[data-part="stroke"]').forEach((n) => { n.setAttribute('stroke', stroke.color); n.setAttribute('stroke-width', String(stroke.width)); });
      }
    } else if (ctx?.editable !== false) {
      body.classList.add('is-ghost');
      body.textContent = ref.name ? `自定义形状：${ref.name}` : '自定义形状（SVG 缺失）';
    }
  } else if (kind === 'line') {
    const color = stroke.color || fill || '#57606A';
    const w = Math.max(1, stroke.width || 2);
    body.style.background = 'transparent';
    body.style.border = 'none';
    const line = document.createElement('div');
    line.className = 'hb-line-body';
    line.style.background = stroke.style === 'dashed'
      ? `repeating-linear-gradient(to right, ${color} 0 10px, transparent 10px 18px)`
      : color;
    line.style.height = `${w}px`;
    body.appendChild(line);
    const mkSize = Math.max(10, w * 4);
    const addEnd = (which, type) => {
      if (!type || type === 'none') return;
      const d = document.createElement('div');
      d.className = `hb-line-end ${which}`;
      d.style.width = `${mkSize}px`;
      d.style.height = `${mkSize}px`;
      d.style[which === 'start' ? 'left' : 'right'] = `-${Math.round(mkSize * 0.35)}px`;
      d.style.color = color;
      d.innerHTML = endMarkerSvg(type, color);
      if (which === 'start') d.style.transform = 'translateY(-50%) rotate(180deg)';
      body.appendChild(d);
    };
    addEnd('start', norm.lineStart);
    addEnd('end', norm.lineEnd);
  } else if (norm.raw === 'chevron') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.style.width = '100%';
    svg.style.height = '100%';
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M0 10 L45 50 L0 90 L22 90 L67 50 L22 10 Z');
    path.setAttribute('fill', fill || 'none');
    if (strokeOn) { path.setAttribute('stroke', stroke.color); path.setAttribute('stroke-width', String(stroke.width)); path.setAttribute('vector-effect', 'non-scaling-stroke'); }
    svg.appendChild(path);
    body.replaceChildren(svg);
    body.style.background = 'transparent';
  } else {
    // rect / ellipse
    body.style.background = fill || 'transparent';
    if (kind === 'ellipse') body.style.borderRadius = '50%';
    else if (norm.radius > 0) body.style.borderRadius = `${norm.radius}px`;
    if (strokeOn) {
      body.style.border = `${stroke.width}px ${stroke.style === 'dashed' ? 'dashed' : 'solid'} ${stroke.color}`;
      body.style.boxSizing = 'border-box';
    } else {
      body.style.border = 'none';
    }
    if (!fill && !strokeOn && ctx?.editable !== false) {
      // R11：无填充且无描边的形状在编辑态显示淡色虚线占位，不进入导出/演示
      body.classList.add('is-ghost');
    }
  }

  const text = c.text;
  if (text != null && (typeof text === 'string' ? text : String(text.text || ''))) {
    const inner = document.createElement('div');
    inner.className = 'hb-text-inner hb-shape-text';
    inner.spellcheck = false;
    const content = typeof text === 'string' ? { text } : text;
    inner.dataset.raw = String(content.text || '');
    if (hasRuns(content)) renderRunsInto(inner, normalizeRuns(content), ctx);
    else inner.textContent = String(content.text || '');
    if (c.font) {
      const f = String(c.font).trim();
      inner.style.fontFamily = /^["']/.test(f) ? `${f}, var(--doc-body-font)` : `"${f.replace(/"/g, '\\"')}", var(--doc-body-font)`;
    }
    if (Number(c.size) > 0) inner.style.fontSize = `${Number(c.size)}px`;
    el.appendChild(inner);
  }
  applyBlockTransform(el, block);
  return el;
}

export function commitEdit(block, el, ctx = {}) {
  const inner = el.querySelector('.hb-shape-text');
  if (!inner) return;
  const c = block.content || {};
  const text = typeof c.text === 'object' && c.text ? c.text : { text: '' };
  text.text = inner.textContent || '';
  c.text = text;
  block.content = c;
}

function applyRect(el, r) {
  if (!r) return;
  el.style.left = `${r.x * 100}%`;
  el.style.top = `${r.y * 100}%`;
  el.style.width = `${r.w * 100}%`;
  el.style.height = `${r.h * 100}%`;
}
