// 审阅画笔：自由手写批注。笔迹按页保存在 slide.ink（归一化坐标 0..1），随 .hb 持久化；
// 画布、演示、PDF/PNG 与 PPTX 导出共用同一份渲染逻辑。
import { pageSizeOf } from './deck.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const INK_DEFAULT_COLOR = '#CF222E';
export const INK_DEFAULT_WIDTH = 8; // 逻辑像素（1920×1080 画布基准）

function safeColor(v) {
  const s = String(v || '').trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : INK_DEFAULT_COLOR;
}
function safeWidth(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(1, Math.min(48, n)) : INK_DEFAULT_WIDTH;
}

function normalizeStroke(stroke) {
  if (!stroke || !Array.isArray(stroke.points)) return null;
  const points = stroke.points
    .filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [Number(p[0]), Number(p[1])]);
  if (!points.length) return null;
  return { color: safeColor(stroke.color), width: safeWidth(stroke.width), points };
}

export function inkStrokesOf(slide) {
  return Array.isArray(slide?.ink) ? slide.ink.map(normalizeStroke).filter(Boolean) : [];
}

function dimsOf(doc) {
  const ps = pageSizeOf(doc);
  return {
    w: Number(ps?.width_px) > 0 ? Number(ps.width_px) : 1920,
    h: Number(ps?.height_px) > 0 ? Number(ps.height_px) : 1080,
  };
}

/** 生成画笔层 SVG 标记（给演示 innerHTML / PPTX 栅格化复用）；无笔迹且未 force 时返回空串。 */
export function inkSvgMarkup(doc, slide, opts = {}) {
  const strokes = inkStrokesOf(slide);
  if (!strokes.length && !opts.force) return '';
  const { w, h } = dimsOf(doc);
  const body = strokes.map((st) => {
    const pts = st.points;
    if (pts.length === 1) {
      const [x, y] = pts[0];
      return `<circle cx="${(x * w).toFixed(2)}" cy="${(y * h).toFixed(2)}" r="${st.width / 2}" fill="${st.color}"/>`;
    }
    const pointText = pts.map(([x, y]) => `${(x * w).toFixed(2)},${(y * h).toFixed(2)}`).join(' ');
    return `<polyline points="${pointText}" fill="none" stroke="${st.color}" stroke-width="${st.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');
  return `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" class="hb-ink-layer" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${body}</svg>`;
}

/** 把当前页笔迹层挂到指定 .hb-slide DOM 上（此前的层会被替换）。 */
export function renderInkLayer(slideEl, doc, slide, opts = {}) {
  if (!slideEl) return null;
  slideEl.querySelectorAll(':scope > .hb-ink-layer').forEach((n) => n.remove());
  const markup = inkSvgMarkup(doc, slide, opts);
  if (!markup) return null;
  const holder = document.createElement('div');
  holder.innerHTML = markup;
  const svg = holder.firstElementChild;
  if (svg) slideEl.appendChild(svg);
  return svg || null;
}

/**
 * 画笔交互工具：在画布上按下拖动即可书写。
 * hooks: { getDoc, getSlide, onStroke(stroke), onStatus(text, cls), onActivate() }
 */
export function createInkTool({ canvas, hooks = {} }) {
  const { getDoc, getSlide, onStroke, onStatus, onActivate } = hooks;
  let active = false;
  let color = INK_DEFAULT_COLOR;
  let drawing = null;
  let strokeSeq = 0;

  function setActive(on) {
    const next = !!on;
    if (active === next) return active;
    active = next;
    cancelDrawing();
    canvas.slide.classList.toggle('ink-mode', active);
    document.body.classList.toggle('ink-tool-active', active);
    const btn = document.getElementById('btn-ink-pen');
    if (btn) {
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (active) {
      try { onActivate?.(); } catch (_) {}
      onStatus?.('画笔已开启：在当前页拖动书写 / 圈画（Esc 退出，Ctrl+Z 撤销）', 'ok');
    } else {
      onStatus?.('已退出画笔', 'muted');
    }
    return active;
  }

  function cancelDrawing() {
    if (drawing?.shape?.parentElement) drawing.shape.remove();
    drawing = null;
  }

  function pointOf(e) {
    const slideEl = canvas.slide;
    const r = slideEl.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    return [
      Math.round(Math.max(0, Math.min(1, x)) * 10000) / 10000,
      Math.round(Math.max(0, Math.min(1, y)) * 10000) / 10000,
    ];
  }

  function liveLayer() {
    let svg = canvas.slide.querySelector(':scope > .hb-ink-layer');
    if (svg) return svg;
    const doc = getDoc?.();
    svg = renderInkLayer(canvas.slide, doc, getSlide?.() || canvas.currentSlide(), { force: true });
    return svg;
  }

  function makeShape(stroke, dims) {
    const svg = liveLayer();
    if (!svg) return null;
    let shape;
    if (stroke.points.length === 1) {
      shape = document.createElementNS(SVG_NS, 'circle');
      shape.setAttribute('r', String(stroke.width / 2));
      shape.setAttribute('fill', stroke.color);
    } else {
      shape = document.createElementNS(SVG_NS, 'polyline');
      shape.setAttribute('fill', 'none');
      shape.setAttribute('stroke', stroke.color);
      shape.setAttribute('stroke-width', String(stroke.width));
      shape.setAttribute('stroke-linecap', 'round');
      shape.setAttribute('stroke-linejoin', 'round');
    }
    shape.dataset.inkLive = String(++strokeSeq);
    svg.appendChild(shape);
    drawing = { stroke, shape, dims, lastX: 0, lastY: 0 };
    syncShape();
    return shape;
  }

  function syncShape() {
    if (!drawing) return;
    const { stroke, shape, dims } = drawing;
    const pts = stroke.points;
    const scaled = pts.map(([x, y]) => [x * dims.w, y * dims.h]);
    if (pts.length === 1) {
      shape.setAttribute('cx', scaled[0][0].toFixed(2));
      shape.setAttribute('cy', scaled[0][1].toFixed(2));
      return;
    }
    if (shape.tagName.toLowerCase() !== 'polyline') {
      const poly = document.createElementNS(SVG_NS, 'polyline');
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', stroke.color);
      poly.setAttribute('stroke-width', String(stroke.width));
      poly.setAttribute('stroke-linecap', 'round');
      poly.setAttribute('stroke-linejoin', 'round');
      shape.replaceWith(poly);
      drawing.shape = poly;
      syncShape();
      return;
    }
    shape.setAttribute('points', scaled.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' '));
  }

  function onDown(e) {
    if (!active || e.button !== 0) return;
    if (!e.target?.closest?.('.hb-slide')) return;
    const doc = getDoc?.();
    const slide = getSlide?.() || canvas.currentSlide();
    const pt = pointOf(e);
    if (!doc || !slide || !pt) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const dims = dimsOf(doc);
    const stroke = { color, width: INK_DEFAULT_WIDTH, points: [pt] };
    if (!makeShape(stroke, dims)) return;
    drawing.lastX = e.clientX;
    drawing.lastY = e.clientY;
  }

  function onMove(e) {
    if (!active || !drawing) return;
    if (Math.hypot(e.clientX - drawing.lastX, e.clientY - drawing.lastY) < 2) return;
    const pt = pointOf(e);
    if (!pt) return;
    const pts = drawing.stroke.points;
    const last = pts[pts.length - 1];
    if (Math.abs(pt[0] - last[0]) < 0.0005 && Math.abs(pt[1] - last[1]) < 0.0005) return;
    pts.push(pt);
    drawing.lastX = e.clientX;
    drawing.lastY = e.clientY;
    syncShape();
  }

  function onUp(e) {
    if (!drawing) return;
    const stroke = drawing.stroke;
    if (drawing.shape?.parentElement) drawing.shape.remove();
    drawing = null;
    if (e) {
      // 拖动结束点补一个采样，避免末段被截断
      const pt = pointOf(e);
      if (pt) {
        const last = stroke.points[stroke.points.length - 1];
        if (!last || Math.abs(pt[0] - last[0]) > 0.0005 || Math.abs(pt[1] - last[1]) > 0.0005) stroke.points.push(pt);
      }
    }
    onStroke?.(stroke);
  }

  canvas.viewport.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  // 画笔模式下吞掉双击（避免进入文本编辑）
  canvas.viewport.addEventListener('dblclick', (e) => {
    if (active) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); }
  }, true);
  window.addEventListener('keydown', (e) => {
    if (active && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      setActive(false);
    }
  }, true);

  return {
    isActive: () => active,
    setActive,
    toggle: () => setActive(!active),
    setColor: (v) => { color = safeColor(v); return color; },
    getColor: () => color,
    setWidth: (v) => { /* 预留：后续可接粗细选择 */ return safeWidth(v); },
  };
}
