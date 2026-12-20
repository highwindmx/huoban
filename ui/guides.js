// V5 W4：文档参考线（垂直/水平），从标尺拖出；拖动移动、双击删除、Shift+双击锁定。
// 参考线存 layout.guides 可选数组，仅编辑态渲染，不参与导出/演示。

function clamp01(v) {
  return Math.max(0, Math.min(1, Number(v) || 0));
}

function newGuideId() {
  return `gd${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
}

export function initGuides(canvas, hooks = {}) {
  const stage = canvas.stage;
  if (!stage) return { render() {}, snapTargets: () => ({ xs: [], ys: [] }), add() {} };
  const layer = document.createElement('div');
  layer.className = 'hb-doc-guide-layer';
  layer.id = 'hb-doc-guides';
  stage.appendChild(layer);

  function list() {
    const g = hooks.getDoc?.()?.layout?.guides;
    return Array.isArray(g) ? g : [];
  }

  function drawLine(g) {
    const d = document.createElement('div');
    d.className = `hb-doc-guide ${g.axis === 'v' ? 'v' : 'h'}${g.locked ? ' locked' : ''}`;
    d.dataset.guideId = g.id;
    if (g.axis === 'v') d.style.left = `${g.pos * 100}%`;
    else d.style.top = `${g.pos * 100}%`;
    d.title = g.locked ? '参考线已锁定 · Shift+双击解锁' : '拖动移动 · 双击删除 · Shift+双击锁定';
    d.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || g.locked) return;
      e.preventDefault();
      e.stopPropagation();
      d.setPointerCapture?.(e.pointerId);
      d.classList.add('dragging');
      const r = stage.getBoundingClientRect();
      const move = (ev) => {
        const pos = clamp01(g.axis === 'v' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height);
        if (g.axis === 'v') d.style.left = `${pos * 100}%`;
        else d.style.top = `${pos * 100}%`;
        d.dataset.dragPos = String(pos);
      };
      const up = () => {
        d.releasePointerCapture?.(e.pointerId);
        d.removeEventListener('pointermove', move);
        d.removeEventListener('pointerup', up);
        d.removeEventListener('pointercancel', up);
        const pos = Number(d.dataset.dragPos);
        if (Number.isFinite(pos) && Math.abs(pos - g.pos) > 1e-4) {
          hooks.commit?.('移动参考线', () => { g.pos = pos; });
        }
        render();
      };
      d.addEventListener('pointermove', move);
      d.addEventListener('pointerup', up);
      d.addEventListener('pointercancel', up);
    });
    d.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        hooks.commit?.('锁定参考线', () => { g.locked = !g.locked; });
      } else if (g.locked) {
        hooks.status?.('参考线已锁定，Shift+双击解锁', 'muted');
        return;
      } else {
        hooks.commit?.('删除参考线', () => {
          const arr = list();
          const i = arr.findIndex((x) => x.id === g.id);
          if (i >= 0) arr.splice(i, 1);
        });
      }
      render();
    });
    return d;
  }

  function render() {
    if (!layer.isConnected) stage.appendChild(layer);
    layer.replaceChildren(...list().map(drawLine));
  }

  function add(axis, pos) {
    const g = { id: newGuideId(), axis: axis === 'h' ? 'h' : 'v', pos: clamp01(pos) };
    hooks.commit?.('添加参考线', () => {
      const d = hooks.getDoc?.();
      if (!d) return;
      if (!d.layout) d.layout = {};
      if (!Array.isArray(d.layout.guides)) d.layout.guides = [];
      d.layout.guides.push(g);
    });
    render();
    return g;
  }

  function snapTargets() {
    const xs = [];
    const ys = [];
    for (const g of list()) {
      if (g.axis === 'v') xs.push(g.pos);
      else ys.push(g.pos);
    }
    return { xs, ys };
  }

  return { layer, render, add, snapTargets };
}
