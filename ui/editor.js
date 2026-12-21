// U2 WYSIWYG 编辑：事件委托绑定在 slide 容器上（DOM 重建无需重绑）。
// - 选择：单击单选；Shift+单击加选/减选；空白拖动框选；Ctrl+A 全选；Esc 逐级取消
// - 拖拽：多选整体移动；拖出画布仍可见；吸附到画布/其他块的边与中线（8px 屏幕阈值，Alt 临时关闭）
// - 缩放：8 向手柄（四角 + 四边中点），角手柄 Shift 锁比例；最小 2%
// - 就地编辑：双击文本类块进入 contenteditable；IME 组合期间的 Enter/Esc 不提交/不取消
//   · text / header / footer / caption：单行，Enter 提交、Esc 取消
//   · refs：多行（plaintext-only），Ctrl+Enter 或失焦提交、Esc 取消
// - 选中态：.selected（全部选中）+ .primary（主选中，挂 8 手柄）；多选显示虚线包围框
// - 渲染后由编辑器 refreshSelection() 重新贴回选中态（canvas onAfterRender 调用）

import { applyRect } from './render/blocks/text.js';
import { commitEdit } from './render/blocks/index.js';
import { BASE_W, BASE_H } from './render/canvas.js';
import { hasRuns, normalizeRuns, runsToContent, applyMarkRange, clearMarksRange, clearMarkKeysRange, plainText, renderRunsInto, selectionOffsets, restoreSelection } from './runs.js';
import { applyBlockTransform, transformGroupChildren, snapAngle, angleBetween } from './render/blocks/geometry.js';

const HANDLE_DIRS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const MIN_SIZE = 0.02;
const SNAP_PX = 8;

export function createEditor(canvas, hooks = {}) {
  const onDirty = hooks.onDirty || (() => {});
  const onChange = hooks.onChange || (() => {});
  const onSelect = hooks.onSelect || (() => {});
  const onBeginChange = hooks.onBeginChange || (() => {});
  const onCancelChange = hooks.onCancelChange || (() => {});
  const onDblClickBlock = hooks.onDblClickBlock || (() => {});
  const isSnapEnabled = hooks.isSnapEnabled || (() => true);
  const extraBlocks = hooks.extraBlocks || (() => []);

  const slide = canvas.slide;
  let canvasDoc = null;
  let selectedIds = [];
  let primaryId = null;
  let drag = null;       // { mode, id, startX, startY, ... }
  let marquee = null;    // { startX, startY, base, active }
  let marqueeEl = null;
  let editingId = null;
  let notifiedKey = null;

  function getDoc() { return canvasDoc; }

  function currentBlocks() {
    const s = canvas.currentSlide();
    return s ? [...(s.blocks || []), ...extraBlocks()] : [];
  }

  function findBlock(id) {
    if (!id) return null;
    return currentBlocks().find((b) => b.id === id) || null;
  }

  function blockEl(id) {
    if (!id) return null;
    const all = slide.querySelectorAll('.hb-block');
    for (const el of all) if (el.dataset.blockId === id) return el;
    return null;
  }

  function notifySelect(force = false) {
    const key = `${selectedIds.join(',')}|${primaryId || ''}`;
    if (!force && key === notifiedKey) return;
    notifiedKey = key;
    onSelect(selectedIds.length === 1 ? selectedIds[0] : null, selectedIds.slice(), primaryId);
  }

  // ---------- 选中态 DOM（选中类 / 8 手柄 / 多选包围框） ----------
  function clearSelectionDom() {
    slide.querySelectorAll('.hb-block.selected, .hb-block.primary').forEach((n) => {
      n.classList.remove('selected', 'primary');
      n.querySelectorAll(':scope > .hb-resize').forEach((h) => h.remove());
    });
    const box = slide.querySelector(':scope > .hb-selection-box');
    if (box) box.remove();
  }

  function syncSelectionDom() {
    clearSelectionDom();
    const valid = new Set(currentBlocks().map((b) => b.id));
    selectedIds = selectedIds.filter((id) => valid.has(id));
    if (!selectedIds.includes(primaryId)) primaryId = selectedIds[selectedIds.length - 1] || null;
    if (!selectedIds.length) { primaryId = null; return; }

    for (const id of selectedIds) {
      const el = blockEl(id);
      if (el) el.classList.add('selected');
    }
    if (primaryId) {
      const pel = blockEl(primaryId);
      if (pel) {
        pel.classList.add('primary');
        for (const dir of HANDLE_DIRS) {
          const h = document.createElement('span');
          h.className = 'hb-resize';
          h.dataset.dir = dir;
          h.title = '拖动缩放';
          pel.appendChild(h);
        }
        const rot = document.createElement('span');
        rot.className = 'hb-rotate';
        rot.title = '拖动旋转（15° 吸附，Shift 自由）';
        rot.textContent = '↻';
        pel.appendChild(rot);
      }
    }
    if (selectedIds.length > 1) {
      const rects = selectedIds.map((id) => findBlock(id)?.rect).filter(Boolean);
      if (rects.length > 1) {
        const box = document.createElement('div');
        box.className = 'hb-selection-box';
        const l = Math.min(...rects.map((r) => r.x));
        const t = Math.min(...rects.map((r) => r.y));
        const r = Math.max(...rects.map((q) => q.x + q.w));
        const b = Math.max(...rects.map((q) => q.y + q.h));
        box.style.left = `${l * 100}%`;
        box.style.top = `${t * 100}%`;
        box.style.width = `${(r - l) * 100}%`;
        box.style.height = `${(b - t) * 100}%`;
        slide.appendChild(box);
      }
    }
  }

  /** canvas.render 之后把选中态重新贴回新 DOM（由 onAfterRender 调用） */
  function refreshSelection() {
    syncSelectionDom();
    notifySelect(true);
  }

  function setDocument(doc) {
    canvasDoc = doc;
    selectedIds = [];
    primaryId = null;
    drag = null;
    marquee = null;
    editingId = null;
    removeMarqueeEl();
    notifiedKey = null;
    notifySelect(true);
  }

  function clearOverlays() {
    slide.querySelectorAll(':scope > .hb-guide').forEach((n) => n.remove());
    removeMarqueeEl();
  }

  // ---------- 选择 API ----------
  function selectBlock(id) {
    if (!findBlock(id)) return false;
    selectedIds = [id];
    primaryId = id;
    syncSelectionDom();
    notifySelect(true);
    return true;
  }

  function selectMany(ids) {
    const valid = new Set(currentBlocks().map((b) => b.id));
    const next = [];
    for (const id of ids || []) if (valid.has(id) && !next.includes(id)) next.push(id);
    selectedIds = next;
    primaryId = next[next.length - 1] || null;
    syncSelectionDom();
    notifySelect(true);
    return selectedIds.length > 0;
  }

  function clearSelection() {
    if (!selectedIds.length) return;
    selectedIds = [];
    primaryId = null;
    syncSelectionDom();
    notifySelect(true);
  }

  function selectAll() {
    return selectMany(currentBlocks().map((b) => b.id));
  }

  function getSelectedIds() { return selectedIds.slice(); }
  function getSelectedId() { return selectedIds.length === 1 ? selectedIds[0] : null; }
  function hasSelection() { return selectedIds.length > 0; }

  // ---------- 吸附 ----------
  function snapTargets(excludeIds) {
    const xs = [0, 0.5, 1];
    const ys = [0, 0.5, 1];
    for (const b of currentBlocks()) {
      if (excludeIds.has(b.id) || b.hidden === true) continue;
      const r = b.rect;
      xs.push(r.x, r.x + r.w, r.x + r.w / 2);
      ys.push(r.y, r.y + r.h, r.y + r.h / 2);
    }
    // V5 W4：文档参考线 + 对齐网格线作为额外吸附目标
    const extra = hooks.extraSnapTargets?.();
    if (extra) {
      if (Array.isArray(extra.xs)) xs.push(...extra.xs);
      if (Array.isArray(extra.ys)) ys.push(...extra.ys);
    }
    return { xs, ys };
  }

  function snapOne(value, targets, thr) {
    let best = null;
    for (const t of targets) {
      const diff = t - value;
      if (Math.abs(diff) <= thr && (!best || Math.abs(diff) < Math.abs(best.diff))) best = { diff, at: t };
    }
    return best;
  }

  function computeMoveSnap(dragState, ddx, ddy) {
    const thrX = SNAP_PX / (BASE_W * canvas.getScale());
    const thrY = SNAP_PX / (BASE_H * canvas.getScale());
    const exclude = new Set(dragState.moveIds);
    const targets = snapTargets(exclude);
    const rects = dragState.moveIds.map((id) => dragState.rects0[id]);
    const minX = Math.min(...rects.map((r) => r.x));
    const maxX = Math.max(...rects.map((r) => r.x + r.w));
    const minY = Math.min(...rects.map((r) => r.y));
    const maxY = Math.max(...rects.map((r) => r.y + r.h));
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;

    let bx = null, by = null;
    const candX = [minX + ddx, midX + ddx, maxX + ddx];
    for (const c of candX) {
      const s = snapOne(c, targets.xs, thrX);
      if (s && (!bx || Math.abs(s.diff) < Math.abs(bx.diff))) bx = s;
    }
    const candY = [minY + ddy, midY + ddy, maxY + ddy];
    for (const c of candY) {
      const s = snapOne(c, targets.ys, thrY);
      if (s && (!by || Math.abs(s.diff) < Math.abs(by.diff))) by = s;
    }
    const guides = [];
    if (bx) guides.push({ axis: 'v', at: bx.at });
    if (by) guides.push({ axis: 'h', at: by.at });
    return {
      ddx: ddx + (bx ? bx.diff : 0),
      ddy: ddy + (by ? by.diff : 0),
      guides,
    };
  }

  function showGuides(guides) {
    slide.querySelectorAll(':scope > .hb-guide').forEach((n) => n.remove());
    for (const g of guides || []) {
      const d = document.createElement('div');
      d.className = `hb-guide ${g.axis === 'v' ? 'v' : 'h'}`;
      if (g.axis === 'v') d.style.left = `${g.at * 100}%`;
      else d.style.top = `${g.at * 100}%`;
      slide.appendChild(d);
    }
  }

  // ---------- 指针交互 ----------
  const viewport = canvas.viewport;
  // R1/R9：可交互白名单（空页按钮/占位符/表单/编辑态）与框选起点（空白或画布外围工作区）
  const INTERACTIVE_SEL = '.hb-empty-page, .hb-ph-hint, .hb-grid-overlay, button, a, input, select, textarea, [contenteditable="true"], [data-no-drag]';

  function beginMarquee(e, captureEl) {
    marquee = { startX: e.clientX, startY: e.clientY, base: e.shiftKey ? selectedIds.slice() : [], active: false, captureEl: captureEl || slide };
    try { (captureEl || slide).setPointerCapture(e.pointerId); } catch (_) {}
    e.preventDefault();
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    if (e.target.closest(INTERACTIVE_SEL)) return; // R1：让按钮/占位/表单自己处理点击，不进入框选或拖拽
    if (marquee) { marquee = null; removeMarqueeEl(); }
    const handle = e.target.closest('.hb-resize');
    const rotateHandle = e.target.closest('.hb-rotate');
    const el = e.target.closest('.hb-block');

    // 0) 旋转手柄（中心为轴，15° 吸附；Shift 自由）
    if (rotateHandle && el) {
      const id = el.dataset.blockId;
      const block = findBlock(id);
      if (!block || block.locked) return;
      const r = canvas.stage.getBoundingClientRect();
      const cx = r.left + (block.rect.x + block.rect.w / 2) * r.width;
      const cy = r.top + (block.rect.y + block.rect.h / 2) * r.height;
      if (!selectedIds.includes(id)) { selectedIds = [id]; primaryId = id; }
      syncSelectionDom(); notifySelect();
      onBeginChange();
      drag = {
        mode: 'rotate', id, el, cx, cy,
        startAngle: angleBetween(cx, cy, e.clientX, e.clientY),
        rotate0: Number(block.rotate) || 0, moved: false,
      };
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // 1) 缩放手柄（只挂在主选中块上）
    if (handle && el) {
      const id = el.dataset.blockId;
      const block = findBlock(id);
      if (!block || block.locked) return;
      if (!selectedIds.includes(id)) { selectedIds = [id]; primaryId = id; }
      syncSelectionDom();
      notifySelect();
      onBeginChange();
      drag = {
        mode: 'resize', dir: handle.dataset.dir || 'se', id, el,
        startX: e.clientX, startY: e.clientY, rect0: { ...block.rect }, moved: false,
      };
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // 2) 块上
    if (el) {
      const id = el.dataset.blockId;
      const block = findBlock(id);
      if (!block) return;

      // 已进入就地编辑：不拖拽，只更新主选中
      const inner = el.querySelector('.hb-text-inner');
      if (inner && inner.isContentEditable) {
        if (!selectedIds.includes(id)) { selectedIds = [id]; primaryId = id; syncSelectionDom(); notifySelect(); }
        return;
      }

      // Shift+单击：加选 / 减选
      if (e.shiftKey) {
        if (selectedIds.includes(id)) {
          selectedIds = selectedIds.filter((x) => x !== id);
          if (primaryId === id) primaryId = selectedIds[selectedIds.length - 1] || null;
        } else {
          selectedIds.push(id);
          primaryId = id;
        }
        syncSelectionDom();
        notifySelect();
        e.preventDefault();
        return;
      }

      if (!selectedIds.includes(id)) {
        selectedIds = [id];
        primaryId = id;
      } else {
        primaryId = id; // 在多选中点击已选块：变为该块主选中（保留多选，整体移动）
      }
      syncSelectionDom();
      notifySelect();

      if (block.locked) return; // 锁定块可选中查看属性，但不可拖动

      onBeginChange();
      const moveIds = selectedIds.filter((sid) => {
        const b = findBlock(sid);
        return b && !b.locked;
      });
      const rects0 = {};
      for (const sid of moveIds) rects0[sid] = { ...findBlock(sid).rect };
      drag = {
        mode: 'move', id, el, startX: e.clientX, startY: e.clientY,
        rects0, moveIds, moved: false,
      };
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
      return;
    }

    // 3) 空白：框选
    if (!e.shiftKey && selectedIds.length) {
      selectedIds = [];
      primaryId = null;
      syncSelectionDom();
      notifySelect();
    }
    beginMarquee(e, slide);
  }
  slide.addEventListener('pointerdown', onPointerDown);

  // R9：画布外围工作区（viewport/sizer 空白处）也能起框；块与占位按钮不在此列
  function onViewportPointerDown(e) {
    if (e.button !== 0) return;
    if (e.target.closest('.hb-block, .hb-empty-page, .hb-ph-hint, button, a, input, select, textarea, [data-no-drag]')) return;
    if (e.target.closest('.hb-slide')) return; // 画布内空白由 slide 的监听处理
    if (marquee) { marquee = null; removeMarqueeEl(); }
    if (!e.shiftKey && selectedIds.length) {
      selectedIds = [];
      primaryId = null;
      syncSelectionDom();
      notifySelect();
    }
    beginMarquee(e, viewport);
  }
  viewport.addEventListener('pointerdown', onViewportPointerDown);
  // 在画布外围起框时，指针事件被 viewport 捕获，移动/松开需在 viewport 上收尾
  viewport.addEventListener('pointermove', (e) => { if (marquee && marquee.captureEl === viewport) onPointerMove(e); });
  viewport.addEventListener('pointerup', (e) => { if (marquee && marquee.captureEl === viewport) onPointerUp(e); });
  viewport.addEventListener('pointercancel', (e) => { if (marquee && marquee.captureEl === viewport) onPointerUp(e); });

  function removeMarqueeEl() {
    if (marqueeEl) { marqueeEl.remove(); marqueeEl = null; }
  }

  function updateMarqueeVisual(e) {
    const r = slide.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x1 = Math.min(marquee.startX, e.clientX);
    const x2 = Math.max(marquee.startX, e.clientX);
    const y1 = Math.min(marquee.startY, e.clientY);
    const y2 = Math.max(marquee.startY, e.clientY);
    if (!marqueeEl) {
      marqueeEl = document.createElement('div');
      marqueeEl.className = 'hb-marquee';
      slide.appendChild(marqueeEl);
    }
    marqueeEl.style.left = `${((x1 - r.left) / r.width) * 100}%`;
    marqueeEl.style.top = `${((y1 - r.top) / r.height) * 100}%`;
    marqueeEl.style.width = `${((x2 - x1) / r.width) * 100}%`;
    marqueeEl.style.height = `${((y2 - y1) / r.height) * 100}%`;
  }

  function resizeRect(r0, dir, ddx, ddy, shiftKey, snapOn) {
    let l = r0.x, t = r0.y, r = r0.x + r0.w, b = r0.y + r0.h;
    if (dir.includes('e')) r += ddx;
    if (dir.includes('w')) l += ddx;
    if (dir.includes('s')) b += ddy;
    if (dir.includes('n')) t += ddy;

    if (shiftKey && dir.length === 2) {
      const ratio = r0.w / r0.h;
      let w = r - l, h = b - t;
      if (Math.abs(w) / Math.max(1e-6, Math.abs(h)) > ratio) h = w / ratio; else w = h * ratio;
      if (dir.includes('w')) l = r - w; else r = l + w;
      if (dir.includes('n')) t = b - h; else b = t + h;
    }

    const guides = [];
    if (snapOn) {
      const thrX = SNAP_PX / (BASE_W * canvas.getScale());
      const thrY = SNAP_PX / (BASE_H * canvas.getScale());
      const targets = snapTargets(new Set([drag.id]));
      if (dir.includes('e')) { const s = snapOne(r, targets.xs, thrX); if (s) { r += s.diff; guides.push({ axis: 'v', at: s.at }); } }
      if (dir.includes('w')) { const s = snapOne(l, targets.xs, thrX); if (s) { l += s.diff; guides.push({ axis: 'v', at: s.at }); } }
      if (dir.includes('s')) { const s = snapOne(b, targets.ys, thrY); if (s) { b += s.diff; guides.push({ axis: 'h', at: s.at }); } }
      if (dir.includes('n')) { const s = snapOne(t, targets.ys, thrY); if (s) { t += s.diff; guides.push({ axis: 'h', at: s.at }); } }
    }

    if (r - l < MIN_SIZE) { if (dir.includes('w')) l = r - MIN_SIZE; else r = l + MIN_SIZE; }
    if (b - t < MIN_SIZE) { if (dir.includes('n')) t = b - MIN_SIZE; else b = t + MIN_SIZE; }
    return { rect: { x: l, y: t, w: r - l, h: b - t }, guides };
  }

  function onPointerMove(e) {
    if (marquee) {
      if (!marquee.active && Math.abs(e.clientX - marquee.startX) < 3 && Math.abs(e.clientY - marquee.startY) < 3) return;
      marquee.active = true;
      updateMarqueeVisual(e);
      return;
    }
    if (!drag) return;
    const dxPx = e.clientX - drag.startX;
    const dyPx = e.clientY - drag.startY;
    if (Math.abs(dxPx) < 1 && Math.abs(dyPx) < 1) return;
    const d = canvas.pxToNorm(dxPx, dyPx);
    const snapOn = isSnapEnabled() && !e.altKey;

    if (drag.mode === 'rotate') {
      const block = findBlock(drag.id);
      if (!block) return;
      const a = angleBetween(drag.cx, drag.cy, e.clientX, e.clientY);
      block.rotate = snapAngle(drag.rotate0 + a - drag.startAngle, !e.shiftKey);
      const el = blockEl(drag.id);
      if (el) applyBlockTransform(el, block);
      drag.moved = true;
      onDirty('rotate');
      return;
    }

    if (drag.mode === 'resize') {
      const block = findBlock(drag.id);
      if (!block) return;
      const res = resizeRect(drag.rect0, drag.dir, d.dx, d.dy, e.shiftKey, snapOn);
      if (block.type === 'group') transformGroupChildren(block, drag.rect0, res.rect);
      block.rect = res.rect;
      const el = blockEl(drag.id);
      if (el) applyRect(el, block.rect);
      showGuides(res.guides);
      updateSelectionBoxOnly();
      drag.moved = true;
      onDirty('resize');
      return;
    }

    // move
    let ddx = d.dx, ddy = d.dy;
    if (snapOn) {
      const snap = computeMoveSnap(drag, ddx, ddy);
      ddx = snap.ddx; ddy = snap.ddy;
      showGuides(snap.guides);
    } else {
      showGuides([]);
    }
    for (const sid of drag.moveIds) {
      const r0 = drag.rects0[sid];
      const block = findBlock(sid);
      if (!block) continue;
      const next = { ...r0, x: r0.x + ddx, y: r0.y + ddy };
      if (block.type === 'group') transformGroupChildren(block, r0, next);
      block.rect = next;
      const el = blockEl(sid);
      if (el) applyRect(el, block.rect);
    }
    updateSelectionBoxOnly();
    drag.moved = true;
    onDirty('move');
  }
  slide.addEventListener('pointermove', onPointerMove);

  function updateSelectionBoxOnly() {
    if (selectedIds.length < 2) return;
    const box = slide.querySelector(':scope > .hb-selection-box');
    if (!box) return;
    const rects = selectedIds.map((id) => findBlock(id)?.rect).filter(Boolean);
    if (rects.length < 2) return;
    const l = Math.min(...rects.map((r) => r.x));
    const t = Math.min(...rects.map((r) => r.y));
    const r = Math.max(...rects.map((q) => q.x + q.w));
    const b = Math.max(...rects.map((q) => q.y + q.h));
    box.style.left = `${l * 100}%`;
    box.style.top = `${t * 100}%`;
    box.style.width = `${(r - l) * 100}%`;
    box.style.height = `${(b - t) * 100}%`;
  }

  function finishMarquee(e) {
    const m = marquee;
    marquee = null;
    removeMarqueeEl();
    if (!m || !m.active) return;
    const r = slide.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const nx1 = (Math.min(m.startX, e.clientX) - r.left) / r.width;
    const nx2 = (Math.max(m.startX, e.clientX) - r.left) / r.width;
    const ny1 = (Math.min(m.startY, e.clientY) - r.top) / r.height;
    const ny2 = (Math.max(m.startY, e.clientY) - r.top) / r.height;
    const hit = currentBlocks().filter((b) => {
      const q = b.rect;
      return q.x < nx2 && q.x + q.w > nx1 && q.y < ny2 && q.y + q.h > ny1;
    }).map((b) => b.id);
    const merged = [];
    for (const id of [...m.base, ...hit]) if (!merged.includes(id)) merged.push(id);
    if (merged.length) selectMany(merged);
    else { selectedIds = []; primaryId = null; syncSelectionDom(); notifySelect(true); }
  }

  function onPointerUp(e) {
    if (marquee) {
      try { marquee.captureEl?.releasePointerCapture?.(e.pointerId); } catch (_) {}
      finishMarquee(e);
      return;
    }
    if (!drag) return;
    const d = drag;
    drag = null;
    try { d.el?.releasePointerCapture?.(e.pointerId); } catch (_) {}
    clearOverlays();
    if (d.moved) onChange(d.mode, d.id);
    else onCancelChange();
  }
  slide.addEventListener('pointerup', onPointerUp);
  slide.addEventListener('pointercancel', onPointerUp);

  // ---------- 就地编辑（IME 保护） ----------
  function startEditing(id) {
    const el = blockEl(id);
    const block = findBlock(id);
    if (!el || !block || block.locked) return false;
    const inner = el.querySelector('.hb-text-inner');
    if (!inner || inner.isContentEditable) return false;
    if (inner.dataset.readonly === '1') return false; // U7a：自动生成的参考文献块只读

    selectedIds = [id];
    primaryId = id;
    syncSelectionDom();
    notifySelect();
    editingId = id;
    onBeginChange();

    const multiline = block.type === 'refs';
    const origHTML = inner.innerHTML;
    if (hasRuns(block.content)) {
      renderRunsInto(inner, normalizeRuns(block.content), canvas.getCtx ? canvas.getCtx() : {}, { edit: true });
    } else if (inner.dataset.raw !== undefined) {
      inner.textContent = inner.dataset.raw;
    }

    inner.contentEditable = multiline ? 'plaintext-only' : 'true';
    inner.spellcheck = false;
    inner.focus();
    const sel = window.getSelection && window.getSelection();
    if (sel) {
      try {
        const range = document.createRange();
        range.selectNodeContents(inner);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (_) {}
    }

    let composing = false;
    let cancelled = false;
    let finished = false;
    const onCompStart = () => { composing = true; };
    const onCompEnd = () => { composing = false; };
    const onKey = (ev) => {
      // IME 组合期间（含 keyCode 229）：Enter / Esc 不提交或取消
      if (composing || ev.isComposing || ev.keyCode === 229) return;
      // W3：编辑态行内格式（不打断 IME；组合期上面已放行）
      if (ev.ctrlKey || ev.metaKey) {
        const mk = { b: 'b', i: 'i', u: 'u' }[ev.key.toLowerCase()];
        if (mk && !ev.altKey) {
          ev.preventDefault();
          ev.stopPropagation();
          applyInlineMark({ [mk]: true });
          return;
        }
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        cancelled = true;
        inner.blur();
        return;
      }
      if (!multiline && ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        inner.blur();
      } else if (multiline && ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        ev.stopPropagation();
        inner.blur();
      }
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      inner.removeEventListener('blur', finish);
      inner.removeEventListener('keydown', onKey);
      inner.removeEventListener('compositionstart', onCompStart);
      inner.removeEventListener('compositionend', onCompEnd);
      inner.contentEditable = 'false';
      editingId = null;
      if (cancelled) {
        inner.innerHTML = origHTML;
        onCancelChange();
        return;
      }
      commitEdit(block, el, canvas.getCtx ? canvas.getCtx() : {});
      onDirty('text');
      onChange('text', id);
    };
    inner.addEventListener('compositionstart', onCompStart);
    inner.addEventListener('compositionend', onCompEnd);
    inner.addEventListener('keydown', onKey);
    inner.addEventListener('blur', finish);
    return true;
  }

  slide.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.hb-block');
    if (!el) return;
    const id = el.dataset.blockId;
    const block = findBlock(id);
    if (!block) return;
    const inner = el.querySelector('.hb-text-inner');
    if (!inner) {
      onDblClickBlock(block.type, block, el);
      return;
    }
    if (inner.isContentEditable) return;
    startEditing(id);
  });

  function editSelected() {
    const id = primaryId || selectedIds[0];
    if (!id) return false;
    return startEditing(id);
  }

  function editBlock(id) { return startEditing(id); }

  /** W3：对当前编辑态选区应用行内标记；一次格式操作并入当前编辑历史。 */
  function applyInlineMark(mark, clear = false) {
    if (!editingId) return false;
    const el = blockEl(editingId);
    const inner = el?.querySelector('.hb-text-inner');
    const block = findBlock(editingId);
    if (!inner || !inner.isContentEditable || !block) return false;
    const sel = selectionOffsets(inner);
    if (!sel) return false;
    const base = normalizeRuns(block.content);
    const runs = clear ? clearMarksRange(base, sel.start, sel.end)
      : applyMarkRange(base, sel.start, sel.end, mark);
    block.content = runsToContent(block.content, runs);
    renderRunsInto(inner, normalizeRuns(block.content), canvas.getCtx ? canvas.getCtx() : {}, { edit: true });
    restoreSelection(inner, sel.start, sel.end);
    onDirty('format');
    return true;
  }

  /**
   * R36：设置/清除单个行内标记键（如 size / font）。
   * value=null 时只删除该键（保留 b/i/color 等），不清空整段格式；文本写回前校验不为空。
   */
  function setInlineMarkKey(key, value) {
    if (!editingId || !key) return false;
    const el = blockEl(editingId);
    const inner = el?.querySelector('.hb-text-inner');
    const block = findBlock(editingId);
    if (!inner || !inner.isContentEditable || !block) return false;
    const sel = selectionOffsets(inner);
    const hasSel = !!(sel && sel.end > sel.start);
    const base = normalizeRuns(block.content);
    let runs;
    if (value == null) {
      if (hasSel) {
        runs = clearMarkKeysRange(base, sel.start, sel.end, [key]);
      } else {
        runs = base.map((r) => {
          if (!r.m || !(key in r.m)) return r;
          const m = { ...r.m }; delete m[key];
          return Object.keys(m).length ? { t: r.t, m } : { t: r.t };
        });
        if (block.content.runDefaults && key in block.content.runDefaults) {
          const d = { ...block.content.runDefaults }; delete d[key];
          if (Object.keys(d).length) block.content.runDefaults = d; else delete block.content.runDefaults;
        }
      }
    } else if (hasSel) {
      runs = applyMarkRange(base, sel.start, sel.end, { [key]: value });
    } else {
      runs = base.map((r) => ({ t: r.t, m: { ...(r.m || {}), [key]: value } }));
    }
    // 防文字消失：序列化文本为空而原文非空时回滚
    const text0 = String(block.content.text ?? '');
    if (text0 && !plainText(runs)) return false;
    block.content = runsToContent(block.content, runs);
    renderRunsInto(inner, normalizeRuns(block.content), canvas.getCtx ? canvas.getCtx() : {}, { edit: true });
    if (sel) restoreSelection(inner, sel.start, sel.end);
    onDirty('format');
    return true;
  }

  // ---------- 删除 / 微调 ----------
  function deleteSelected() {
    if (!selectedIds.length) return false;
    const s = canvas.currentSlide();
    if (!s) return false;
    const removable = new Set(selectedIds.filter((id) => {
      const b = findBlock(id);
      return b && !b.locked;
    }));
    if (!removable.size) return false;
    onBeginChange();
    const pageIds = new Set((s.blocks || []).map((b) => b.id));
    const childIds = new Set([...removable].filter((id) => !pageIds.has(id)));
    if (childIds.size) {
      for (const g of s.blocks || []) {
        if (g.type === 'group' && Array.isArray(g.content?.children)) {
          g.content.children = g.content.children.filter((c) => !childIds.has(c.id));
        }
      }
    }
    s.blocks = s.blocks.filter((b) => !removable.has(b.id));
    selectedIds = [];
    primaryId = null;
    canvas.render();
    notifySelect(true);
    onDirty('delete');
    onChange('delete', null);
    return true;
  }

  /** 方向键微调：按归一化增量移动所有选中未锁定块（历史合并由 app 负责） */
  function nudgeSelected(dx, dy) {
    if (!selectedIds.length) return false;
    let any = false;
    for (const id of selectedIds) {
      const b = findBlock(id);
      if (!b || b.locked) continue;
      b.rect = { ...b.rect, x: b.rect.x + dx, y: b.rect.y + dy };
      any = true;
    }
    if (!any) return false;
    syncSelectionDom();
    onDirty('move');
    return true;
  }

  return {
    setDocument,
    refreshSelection,
    selectBlock,
    selectMany,
    clearSelection,
    selectAll,
    getSelectedIds,
    getSelectedId,
    hasSelection,
    editSelected,
    editBlock,
    applyInlineMark,
    setInlineMarkKey,
    startEditing,
    deleteSelected,
    nudgeSelected,
    isEditing: () => editingId !== null,
  };
}
