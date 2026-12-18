// 渲染层：16:9 画布骨架 + scale 适配 + 翻页 + 整体缩放（P4）。
// 逻辑基准固定 1920×1080，块用归一化 rect 定位；scale 只作用在容器 transform 上，
// 因此块的 rect 与窗口大小无关，保存的永远是归一化值。
// 画布外围留 PAD 屏幕像素的“工作区”，块可以拖出画布边界并在工作区可见；
// 缩放用 zoom（相对适配比例），配合 viewport 滚动即可看到画布外的块。

export const BASE_W = 1920;
export const BASE_H = 1080;
const PAD = 96; // 屏幕像素留白（不随 zoom 缩放）

/**
 * 创建画布控制器。
 * @param {HTMLElement} host 画布宿主容器
 * @param {object} opts
 *   - renderBlock(slideEl, block, ctx): 由外部注册的块渲染回调
 *   - onNavigate(index, total): 翻页回调
 *   - onZoom(zoom): 缩放变化回调
 */
export function createCanvas(host, opts = {}) {
  const renderBlock = opts.renderBlock || (() => {});
  const onNavigate = opts.onNavigate || (() => {});
  const onZoom = opts.onZoom || (() => {});
  const onAfterRender = opts.onAfterRender || (() => {});

  // 清空宿主里的占位内容，否则占位 flex 子项会把画布挤偏。
  host.replaceChildren();

  const viewport = document.createElement('div');
  viewport.className = 'hb-viewport';
  const sizer = document.createElement('div');
  sizer.className = 'hb-sizer';
  const stage = document.createElement('div');
  stage.className = 'hb-stage';
  stage.style.width = `${BASE_W}px`;
  stage.style.height = `${BASE_H}px`;
  const slide = document.createElement('div');
  slide.className = 'hb-slide';
  stage.appendChild(slide);
  sizer.appendChild(stage);
  viewport.appendChild(sizer);
  host.appendChild(viewport);

  let doc = null;
  let pageIndex = 0;
  let lastCtx = null; // 最近一次渲染上下文（块渲染与就地编辑提交共用）
  let scale = 1;     // 实际缩放 = fitScale * zoom
  let fitScale = 1;  // 适配窗口的比例（zoom=1 时）
  let zoom = 1;      // 用户缩放倍数

  function hostSize() {
    // clientWidth/Height 在布局未就绪时可能为 0；返回 null 让调用方跳过
    const w = host.clientWidth;
    const h = host.clientHeight;
    return (w > 0 && h > 0) ? { w, h } : null;
  }

  function applyScale() {
    const size = hostSize();
    if (!size) return false;
    // 适配留白：默认画面四边都留出 PAD
    let fit = Math.min((size.w - PAD * 2) / BASE_W, (size.h - PAD * 2) / BASE_H);
    if (!(fit > 0)) fit = Math.min(size.w / BASE_W, size.h / BASE_H);
    fitScale = fit > 0 ? fit : 1;
    scale = fitScale * zoom;

    const sw = BASE_W * scale;
    const sh = BASE_H * scale;
    // sizer 用布局像素给出「缩放后尺寸 + 四周留白」，viewport 用 margin:auto 居中/滚动；
    // stage 以 sizer 左上角偏移 PAD 后按 top-left 锚点缩放。
    sizer.style.width = `${sw + PAD * 2}px`;
    sizer.style.height = `${sh + PAD * 2}px`;
    stage.style.left = `${PAD}px`;
    stage.style.top = `${PAD}px`;
    stage.style.transform = `scale(${scale})`;
    stage.style.transformOrigin = 'top left';
    onZoom(zoom);
    return true;
  }

  function currentSlide() {
    if (!doc || !doc.content.slides.length) return null;
    return doc.content.slides[pageIndex] || null;
  }

  function render() {
    slide.innerHTML = '';
    const s = currentSlide();
    if (!s) { lastCtx = null; return; }
    // slide / total 供版式件使用：图题按页编号、页眉页脚页码占位符
    const ctx = { slideId: s.id, pageIndex, total: doc.content.slides.length, slide: s, doc };
    lastCtx = ctx;
    for (const block of s.blocks) {
      renderBlock(slide, block, ctx);
    }
    onNavigate(pageIndex, doc.content.slides.length);
    onAfterRender(pageIndex);
  }

  function setDocument(nextDoc, keepPage = false) {
    doc = nextDoc;
    if (!keepPage) pageIndex = 0;
    if (doc && pageIndex >= doc.content.slides.length) pageIndex = 0;
    applyScale();
    render();
  }

  function addSlide(slideObj) {
    if (!doc) return -1;
    doc.content.slides.push(slideObj);
    pageIndex = doc.content.slides.length - 1;
    render();
    return pageIndex;
  }

  function deleteSlide(index) {
    if (!doc || doc.content.slides.length <= 1) return false;
    doc.content.slides.splice(index, 1);
    if (pageIndex >= doc.content.slides.length) pageIndex = doc.content.slides.length - 1;
    render();
    return true;
  }

  function goto(index) {
    if (!doc) return;
    const n = doc.content.slides.length;
    if (n === 0) return;
    pageIndex = ((index % n) + n) % n;
    render();
  }
  function next() { goto(pageIndex + 1); }
  function prev() { goto(pageIndex - 1); }

  // ---- 整体缩放 ----
  const ZOOM_MIN = 0.3;
  const ZOOM_MAX = 5;
  function setZoom(z) {
    zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
    applyScale();
    return zoom;
  }
  function zoomBy(f) { return setZoom(zoom * f); }
  function resetZoom() { return setZoom(1); }

  // ResizeObserver：容器尺寸就绪/变化时重算适配比例
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => { applyScale(); });
    ro.observe(host);
  } else {
    window.addEventListener('resize', applyScale);
  }
  applyScale();

  // 屏幕像素位移 → 归一化位移（考虑 scale 与画布基准）
  function pxToNorm(dxPx, dyPx) {
    return { dx: dxPx / (BASE_W * scale), dy: dyPx / (BASE_H * scale) };
  }

  return {
    viewport,
    stage,
    slide,
    getScale: () => scale,
    getZoom: () => zoom,
    setZoom,
    zoomBy,
    resetZoom,
    getPageIndex: () => pageIndex,
    currentSlide,
    getCtx: () => lastCtx,
    setDocument,
    addSlide,
    deleteSlide,
    goto,
    next,
    prev,
    render,
    applyScale,
    pxToNorm,
  };
}
