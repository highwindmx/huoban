// P7 演示模式：全屏覆盖层，复用块渲染器与标注层，按当前文档渲染当前页。
// 键盘：←/→/↑/↓/空格/PageUp/PageDown 翻页，Home/End 首末页，N 切换演讲者备注，Esc/Q 退出。
// 鼠标：点左侧 1/3 上一页、右侧 2/3 下一页。进入时尝试请求浏览器全屏；退出全屏（含系统 Esc）也关闭覆盖层。

import { renderBlock as defaultRenderBlock } from './render/blocks/index.js';
import { renderAnnotations as defaultRenderAnnotations } from './render/annotation.js';

export function createPresenter(opts = {}) {
  const getDoc = opts.getDoc || (() => null);
  const getDataView = opts.getDataView || (() => null);
  const getStartIndex = opts.getStartIndex || (() => 0);
  const renderBlock = opts.renderBlock || defaultRenderBlock;
  const renderAnnotations = opts.renderAnnotations || defaultRenderAnnotations;

  const root = document.getElementById('present-root');
  let open = false;
  let index = 0;
  let notesVisible = false;

  if (root) {
    root.innerHTML = `
      <div class="present-view"><div class="present-stage"><div class="hb-slide"></div></div></div>
      <div class="present-notes">
        <div class="pn-title">演讲者备注</div>
        <div class="pn-body"></div>
      </div>
      <div class="present-bar">
        <span class="present-page">— / —</span>
        <span class="present-hint">← → 翻页 · N 备注 · Esc 退出</span>
      </div>`;
  }

  function viewEl() { return root?.querySelector('.present-view'); }
  function stageEl() { return root?.querySelector('.present-stage'); }
  function slideEl() { return root?.querySelector('.present-stage .hb-slide'); }

  function fit() {
    const v = viewEl();
    const st = stageEl();
    if (!v || !st) return;
    const w = v.clientWidth || window.innerWidth || 1280;
    const h = v.clientHeight || window.innerHeight || 720;
    const s = Math.min(w / 1920, h / 1080);
    st.style.transform = `translate(-50%, -50%) scale(${s})`;
  }

  function renderSlide() {
    if (!root) return;
    const doc = getDoc();
    const slides = doc?.content?.slides || [];
    if (!slides.length) return;
    index = Math.max(0, Math.min(slides.length - 1, index));
    const slide = slides[index];
    const target = slideEl();
    if (target) {
      target.replaceChildren();
      const ctx = { slideId: slide.id, pageIndex: index, total: slides.length, slide, doc };
      for (const b of slide.blocks || []) renderBlock(target, b, ctx);
      try { renderAnnotations(target, doc, getDataView()); } catch (_) { /* 标注异常不影响演示 */ }
    }
    const pg = root.querySelector('.present-page');
    if (pg) pg.textContent = `${index + 1} / ${slides.length}`;
    const nb = root.querySelector('.pn-body');
    if (nb) nb.textContent = slide.notes ? slide.notes : '（本页无备注）';
    fit();
  }

  function go(i) {
    const slides = getDoc()?.content?.slides || [];
    if (!slides.length) return;
    index = ((i % slides.length) + slides.length) % slides.length;
    renderSlide();
  }
  function next() { go(index + 1); }
  function prev() { go(index - 1); }

  function toggleNotes(force) {
    notesVisible = typeof force === 'boolean' ? force : !notesVisible;
    root?.classList.toggle('show-notes', notesVisible);
    fit();
  }

  function onKey(e) {
    if (!open) return;
    const k = e.key;
    if (k === 'Escape' || k === 'q' || k === 'Q') {
      e.preventDefault(); e.stopPropagation(); close(); return;
    }
    if (k === 'ArrowRight' || k === 'ArrowDown' || k === ' ' || k === 'PageDown' || k === 'Enter') {
      e.preventDefault(); e.stopPropagation(); next(); return;
    }
    if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp' || k === 'Backspace') {
      e.preventDefault(); e.stopPropagation(); prev(); return;
    }
    if (k === 'Home') { e.preventDefault(); e.stopPropagation(); go(0); return; }
    if (k === 'End') { e.preventDefault(); e.stopPropagation(); go(99999); return; }
    if (k === 'n' || k === 'N') { e.preventDefault(); e.stopPropagation(); toggleNotes(); return; }
  }

  function onFullscreenChange() {
    // 用户按系统 Esc 或点浏览器退出全屏时，一并关掉演示层
    if (open && !document.fullscreenElement) close();
  }

  function onResize() { if (open) fit(); }

  function onRootClick(e) {
    if (!open) return;
    if (e.target.closest('.present-notes')) return;
    const w = root.clientWidth || window.innerWidth;
    if (e.clientX < w * 0.33) prev();
    else next();
  }

  function openPresenter() {
    if (!root || open) return;
    const doc = getDoc();
    if (!doc || !(doc.content?.slides || []).length) return;
    open = true;
    index = Math.max(0, Number(getStartIndex()) || 0);
    notesVisible = false;
    root.classList.add('open');
    root.classList.remove('show-notes');
    document.body.classList.add('presenting');
    renderSlide();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    root.addEventListener('click', onRootClick);
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        const p = document.documentElement.requestFullscreen();
        if (p && p.catch) p.catch(() => {});
      }
    } catch (_) { /* 全屏不可用就窗口内覆盖演示 */ }
  }

  function close() {
    if (!open) return;
    open = false;
    root.classList.remove('open', 'show-notes');
    document.body.classList.remove('presenting');
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    root.removeEventListener('click', onRootClick);
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        const p = document.exitFullscreen();
        if (p && p.catch) p.catch(() => {});
      }
    } catch (_) { /* ignore */ }
  }

  return {
    open: openPresenter,
    close,
    isOpen: () => open,
    next,
    prev,
    go,
    toggleNotes,
    getIndex: () => index,
  };
}
