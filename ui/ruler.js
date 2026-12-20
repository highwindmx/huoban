// U6 标尺 + V5 W4 双单位（百分比 / 厘米）与拖出参考线。
// 仅编辑态可见（挂在 .hb-sizer 内，演示/打印/PNG/PPTX 使用独立 DOM，不参与导出）。

import { BASE_W, BASE_H } from './render/canvas.js';

const CM_W = 33.867; // 13.333in
const CM_H = 19.05;  // 7.5in

export function createRulers(canvas, hooks = {}) {
  const sizer = canvas.stage?.parentElement;
  if (!sizer) return { sync() {}, setVisible() {}, setUnit() {}, getUnit: () => 'pct', isVisible: () => false };

  const layer = document.createElement('div');
  layer.className = 'hb-rulers';
  layer.id = 'hb-rulers';
  layer.setAttribute('aria-hidden', 'true');
  layer.hidden = true;
  const h = document.createElement('div');
  h.className = 'hb-ruler hb-ruler-h';
  h.id = 'ruler-h';
  const v = document.createElement('div');
  v.className = 'hb-ruler hb-ruler-v';
  v.id = 'ruler-v';
  layer.append(h, v);
  sizer.appendChild(layer);

  let visible = false;
  let unit = 'pct';
  let lastKey = '';

  function labelAt(p, totalCm) {
    if (unit === 'cm') return `${(p / 100 * totalCm).toFixed(1)}`;
    return `${p}%`;
  }

  function build() {
    const ticksH = [];
    const ticksV = [];
    for (let p = 0; p <= 100; p += 5) {
      const major = p % 10 === 0;
      const showLabel = p % 20 === 0;
      const lh = showLabel ? labelAt(p, CM_W) : '';
      const lv = showLabel ? labelAt(p, CM_H) : '';
      ticksH.push(`<i class="rtick${major ? ' major' : ''}" style="left:${p}%"></i>${lh ? `<span class="rlab" style="left:${p}%">${lh}</span>` : ''}`);
      ticksV.push(`<i class="rtick${major ? ' major' : ''}" style="top:${p}%"></i>${lv ? `<span class="rlab" style="top:${p}%">${lv}</span>` : ''}`);
    }
    h.innerHTML = ticksH.join('');
    v.innerHTML = ticksV.join('');
  }

  function startGuideDrag(axis, e) {
    if (e.button !== 0 || !hooks.onCreateGuide) return;
    e.preventDefault();
    e.stopPropagation();
    const r = canvas.stage.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return;
    const bar = e.currentTarget;
    const preview = document.createElement('div');
    preview.className = `hb-doc-guide ${axis === 'v' ? 'v' : 'h'} dragging`;
    preview.style.pointerEvents = 'none';
    canvas.stage.appendChild(preview);
    const posOf = (ev) => (axis === 'v' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height);
    const paint = (pos) => {
      if (axis === 'v') preview.style.left = `${pos * 100}%`;
      else preview.style.top = `${pos * 100}%`;
    };
    const move = (ev) => paint(posOf(ev));
    const end = (ev) => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', end);
      bar.removeEventListener('pointercancel', end);
      preview.remove();
      const pos = posOf(ev);
      if (pos >= 0 && pos <= 1) hooks.onCreateGuide(axis, pos);
    };
    bar.setPointerCapture?.(e.pointerId);
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
    paint(posOf(e));
  }

  h.addEventListener('pointerdown', (e) => startGuideDrag('v', e));
  v.addEventListener('pointerdown', (e) => startGuideDrag('h', e));

  function sync() {
    if (!visible) return;
    const scale = canvas.getScale();
    if (!(scale > 0)) return;
    const left = parseFloat(canvas.stage.style.left) || 96;
    const top = parseFloat(canvas.stage.style.top) || 96;
    const w = BASE_W * scale;
    const hh = BASE_H * scale;
    const key = `${Math.round(w)}x${Math.round(hh)}@${left},${top}:${unit}`;
    if (key === lastKey) return;
    lastKey = key;
    h.style.left = `${left}px`;
    h.style.top = `${Math.max(0, top - 19)}px`;
    h.style.width = `${w}px`;
    v.style.left = `${Math.max(0, left - 21)}px`;
    v.style.top = `${top}px`;
    v.style.height = `${hh}px`;
    if (!h.childElementCount) build();
    else build();
  }

  function setVisible(on) {
    visible = !!on;
    layer.hidden = !visible;
    lastKey = '';
    if (visible) sync();
  }

  function setUnit(next) {
    unit = next === 'cm' ? 'cm' : 'pct';
    lastKey = '';
    if (visible) sync();
  }

  return {
    layer,
    sync,
    setVisible,
    setUnit,
    getUnit: () => unit,
    isVisible: () => visible,
  };
}
