// P2/P4/P6 WYSIWYG 编辑：事件委托绑定在 slide 容器上（DOM 重建无需重绑）。
// - 拖拽：pointer 事件改 rect，px→归一化反向换算；不限制边界（允许块拖出画布）
// - 缩放：选中块右下角手柄拖拽改 w/h（文本 / 图片 / 图表 / 版式件通用）
// - 就地编辑：dblclick 进入 contenteditable，blur 经块渲染器 commitEdit 写回模型
//   · text / header / footer / caption：单行，Enter 提交、Esc 取消
//   · refs：多行（plaintext-only），Ctrl+Enter 或失焦提交、Esc 取消
// - 选中态：单击高亮，Delete/Backspace 删除（编辑态下不触发）

import { applyRect } from './render/blocks/text.js';
import { commitEdit } from './render/blocks/index.js';

export function createEditor(canvas, hooks = {}) {
  const onDirty = hooks.onDirty || (() => {});
  const onChange = hooks.onChange || (() => {});
  const onSelect = hooks.onSelect || (() => {});

  const slide = canvas.slide;
  let selectedId = null;
  // { id, el, mode: 'move'|'resize', startX, startY, rect0, moved }
  let drag = null;
  let canvasDoc = null;
  let notifiedId = null;

  function getDoc() { return canvasDoc; }
  function setDocument(doc) {
    canvasDoc = doc;
    selectedId = null;
    drag = null;
    notifySelect(null);
  }

  function notifySelect(id) {
    if (notifiedId === id) return;
    notifiedId = id;
    onSelect(id);
  }

  function findBlock(id) {
    const doc = getDoc();
    if (!doc) return null;
    const s = canvas.currentSlide();
    if (!s) return null;
    return s.blocks.find((b) => b.id === id) || null;
  }

  function select(el) {
    // 清掉旧选中块与它上面的缩放手柄，保证手柄只在当前选中块出现
    slide.querySelectorAll('.hb-block.selected').forEach((n) => {
      n.classList.remove('selected');
      n.querySelectorAll(':scope > .hb-resize').forEach((h) => h.remove());
    });
    if (el) {
      el.classList.add('selected');
      let handle = el.querySelector(':scope > .hb-resize');
      if (!handle) {
        handle = document.createElement('span');
        handle.className = 'hb-resize';
        handle.title = '拖动缩放';
        el.appendChild(handle);
      }
    }
    notifySelect(el ? el.dataset.blockId : null);
  }

  /** 通过块 id 选中（新加块/导入图片后调用，让选中态与手柄可见） */
  function selectBlock(id) {
    const el = Array.from(slide.querySelectorAll('.hb-block'))
      .find((n) => n.dataset.blockId === id);
    if (!el) return false;
    selectedId = id;
    select(el);
    return true;
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    const el = e.target.closest('.hb-block');
    if (!el) { selectedId = null; select(null); return; }

    const id = el.dataset.blockId;
    const block = findBlock(id);
    if (!block) return;

    // 1) 缩放手柄
    if (e.target.closest('.hb-resize')) {
      selectedId = id;
      select(el);
      drag = { id, el, mode: 'resize', startX: e.clientX, startY: e.clientY, rect0: { ...block.rect }, moved: false };
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
      return;
    }

    // 2) 已进入文本编辑态则不拖拽，让光标正常定位
    const inner = el.querySelector('.hb-text-inner');
    if (inner && inner.isContentEditable) {
      selectedId = id;
      select(el);
      return;
    }

    selectedId = id;
    select(el);
    drag = { id, el, mode: 'move', startX: e.clientX, startY: e.clientY, rect0: { ...block.rect }, moved: false };
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
    e.preventDefault();
  }
  slide.addEventListener('pointerdown', onPointerDown);

  function onPointerMove(e) {
    if (!drag) return;
    const dxPx = e.clientX - drag.startX;
    const dyPx = e.clientY - drag.startY;
    if (Math.abs(dxPx) < 1 && Math.abs(dyPx) < 1) return;
    const d = canvas.pxToNorm(dxPx, dyPx);
    const block = findBlock(drag.id);
    if (!block) return;
    const r = drag.rect0;
    if (drag.mode === 'resize') {
      block.rect = {
        x: r.x,
        y: r.y,
        w: Math.max(0.02, r.w + d.dx),
        h: Math.max(0.02, r.h + d.dy),
      };
    } else {
      // 不限制边界：允许块被部分或全部拖出画布（配合整体缩放可找回）
      block.rect = { x: r.x + d.dx, y: r.y + d.dy, w: r.w, h: r.h };
    }
    applyRect(drag.el, block.rect);
    drag.moved = true;
    onDirty(drag.mode);
  }
  slide.addEventListener('pointermove', onPointerMove);

  function endDrag(e) {
    if (!drag) return;
    try { drag.el.releasePointerCapture(e.pointerId); } catch (_) {}
    if (drag.moved) onChange(drag.mode, drag.id);
    drag = null;
  }
  slide.addEventListener('pointerup', endDrag);
  slide.addEventListener('pointercancel', endDrag);

  // ---- 就地编辑（text / header / footer / caption / refs 同一套）----
  slide.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.hb-block');
    if (!el) return;
    const inner = el.querySelector('.hb-text-inner');
    if (!inner || inner.isContentEditable) return;
    const id = el.dataset.blockId;
    const block = findBlock(id);
    if (!block) return;
    selectedId = id;
    select(el);

    const multiline = block.type === 'refs';
    const origHTML = inner.innerHTML; // Esc 取消时恢复（模板块里是编译后的展示值）
    // 页眉/页脚/图题：编辑时显示原始文本（含 {page} 等占位符），防止把展示值写回模型
    if (inner.dataset.raw !== undefined) inner.textContent = inner.dataset.raw;

    inner.contentEditable = multiline ? 'plaintext-only' : 'true';
    inner.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(inner);
    sel.removeAllRanges();
    sel.addRange(range);

    let cancelled = false;
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        cancelled = true;
        inner.blur();
        return;
      }
      if (!multiline && ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        inner.blur();
      } else if (multiline && ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        inner.blur();
      }
    };

    const finish = () => {
      inner.contentEditable = 'false';
      inner.removeEventListener('blur', finish);
      inner.removeEventListener('keydown', onKey);
      if (cancelled) {
        inner.innerHTML = origHTML;
        return;
      }
      commitEdit(block, el, canvas.getCtx ? canvas.getCtx() : {});
      onDirty('text');
      onChange('text', id);
    };
    inner.addEventListener('blur', finish);
    inner.addEventListener('keydown', onKey);
  });

  // ---- 删除选中块 ----
  function deleteSelected() {
    if (!selectedId) return;
    const doc = getDoc();
    const s = canvas.currentSlide();
    if (!doc || !s) return;
    const idx = s.blocks.findIndex((b) => b.id === selectedId);
    if (idx < 0) return;
    s.blocks.splice(idx, 1);
    selectedId = null;
    canvas.render();
    notifySelect(null);
    onDirty('delete');
    onChange('delete', null);
  }

  return {
    setDocument,
    deleteSelected,
    selectBlock,
    getSelectedId: () => selectedId,
  };
}
