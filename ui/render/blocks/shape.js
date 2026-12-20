// V5 W2：形状块。rect / roundRect / ellipse / line / arrow / chevron。
// 形状文本复用 W3 runs（content.text 可为字符串或 {text,runs}）。

import { renderRunsInto, normalizeRuns, hasRuns } from '../../runs.js';
import { applyBlockTransform } from './geometry.js';

const SHAPES = new Set(['rect', 'roundRect', 'ellipse', 'line', 'arrow', 'chevron']);

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-shape';
  applyRect(el, block.rect);
  const c = block.content || {};
  const kind = SHAPES.has(c.shape) ? c.shape : 'rect';
  el.dataset.shape = kind;
  const fill = c.fill || '#E5E7EB';
  const stroke = c.stroke || {};

  const body = document.createElement('div');
  body.className = 'hb-shape-body';
  body.style.background = fill;
  if (kind === 'roundRect') body.style.borderRadius = `${Number(c.radius ?? 12)}px`;
  if (kind === 'ellipse') body.style.borderRadius = '50%';
  if (stroke.color) body.style.border = `${Number(stroke.width || 2)}px solid ${stroke.color}`;
  else body.style.border = 'none';
  if (kind === 'line') {
    body.style.background = stroke.color || fill;
    body.style.height = `${Math.max(2, Number(stroke.width || 3))}px`;
    body.style.position = 'absolute';
    body.style.top = '50%';
    body.style.left = '0';
    body.style.width = '100%';
    body.style.transform = 'translateY(-50%)';
  } else if (kind === 'arrow' || kind === 'chevron') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.style.width = '100%';
    svg.style.height = '100%';
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', kind === 'arrow'
      ? 'M0 35 L65 35 L65 15 L100 50 L65 85 L65 65 L0 65 Z'
      : 'M0 10 L45 50 L0 90 L22 90 L67 50 L22 10 Z');
    path.setAttribute('fill', fill);
    if (stroke.color) {
      path.setAttribute('stroke', stroke.color);
      path.setAttribute('stroke-width', String(stroke.width || 2));
    }
    svg.appendChild(path);
    body.replaceChildren(svg);
    body.style.background = 'transparent';
  }
  el.appendChild(body);

  const text = c.text;
  if (text != null && (typeof text === 'string' ? text : String(text.text || ''))) {
    const inner = document.createElement('div');
    inner.className = 'hb-text-inner hb-shape-text';
    inner.spellcheck = false;
    const content = typeof text === 'string' ? { text } : text;
    inner.dataset.raw = String(content.text || '');
    if (hasRuns(content)) renderRunsInto(inner, normalizeRuns(content), ctx);
    else inner.textContent = String(content.text || '');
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
