// U5 演示模式：全屏覆盖层 + HUD（计时/黑屏/白屏/跳页/备注字号）+ 双屏演讲者视图增强。
// 键盘：←/→/↑/↓/空格/PageUp/PageDown 翻页，Home/End 首末页，N 备注，B 黑屏，W 白屏，
//       G 跳页（输入数字回车），Esc/Q 退出。F5/Shift+F5 由 app.js 入口调用。
// 演讲者视图：创建失败/单屏自动回退单屏 HUD（V4 决策 5）。

import { renderBlock as defaultRenderBlock } from './render/blocks/index.js';
import { renderAnnotations as defaultRenderAnnotations } from './render/annotation.js';

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

export function createPresenter(opts = {}) {
  const getDoc = opts.getDoc || (() => null);
  const getDataView = opts.getDataView || (() => null);
  const getStartIndex = opts.getStartIndex || (() => 0);
  const renderBlock = opts.renderBlock || defaultRenderBlock;
  const renderAnnotations = opts.renderAnnotations || defaultRenderAnnotations;
  const speakerHooks = opts.speakerHooks || null;
  const onNotice = opts.onNotice || (() => {});
  const getNotesSize = opts.getNotesSize || (() => 17);
  const setNotesSize = opts.setNotesSize || (() => {});

  const root = document.getElementById('present-root');
  let open = false;
  let index = 0;
  let notesVisible = false;
  let notesSize = Number(getNotesSize()) || 17;
  let elapsed = 0;
  let paused = false;
  let blank = ''; // '' | 'blank-black' | 'blank-white'
  let jumping = false;
  let hudIdle = null;
  let ticker = null;
  let speakerActive = false;
  let unlistenCommands = null;

  if (root) {
    root.innerHTML = `
      <div class="present-view"><div class="present-stage"><div class="hb-slide"></div></div></div>
      <div class="present-notes">
        <div class="pn-head"><span class="pn-title">演讲者备注</span>
          <span class="pn-controls"><button class="pn-size" data-act="smaller" title="缩小备注字号">A-</button><button class="pn-size" data-act="bigger" title="放大备注字号">A+</button></span>
        </div>
        <div class="pn-body"></div>
      </div>
      <div class="present-hud">
        <span class="present-page">— / —</span>
        <span class="hud-timer" title="点击暂停/继续">00:00</span>
        <button class="hud-pause" title="暂停/继续计时">暂停</button>
        <button class="hud-reset" title="重置计时">重置</button>
        <span class="present-hint">← → 翻页 · N 备注 · B 黑屏 · G 跳页 · Esc 退出</span>
      </div>
      <div class="present-bar">
        <span class="pn-size" data-act="smaller" title="缩小备注字号">A-</span>
        <span class="pn-size" data-act="bigger" title="放大备注字号">A+</span>
      </div>
      <div class="present-jump"><span>跳到第</span><input id="present-jump-input" type="text" inputmode="numeric" aria-label="目标页码" /><span>页（回车确认 · Esc 取消）</span></div>`;
  }

  function viewEl() { return root?.querySelector('.present-view'); }
  function stageEl() { return root?.querySelector('.present-stage'); }
  function slideEl() { return root?.querySelector('.present-stage .hb-slide'); }
  function jumpInput() { return root?.querySelector('#present-jump-input'); }

  function fit() {
    const v = viewEl();
    const st = stageEl();
    if (!v || !st) return;
    const w = v.clientWidth || window.innerWidth || 1280;
    const h = v.clientHeight || window.innerHeight || 720;
    const s = Math.min(w / 1920, h / 1080);
    st.style.transform = `translate(-50%, -50%) scale(${s})`;
  }

  function slideMarkup(slide, pageIndex, total, doc) {
    const el = document.createElement('div');
    el.className = 'hb-slide';
    const ctx = { slideId: slide.id, pageIndex, total, slide, doc };
    for (const b of slide.blocks || []) renderBlock(el, b, ctx);
    try { renderAnnotations(el, doc, getDataView()); } catch (_) { /* 标注异常不影响演示 */ }
    return el.innerHTML;
  }

  function renderSlide() {
    if (!root) return;
    const doc = getDoc();
    const slides = doc?.content?.slides || [];
    if (!slides.length) return;
    index = Math.max(0, Math.min(slides.length - 1, index));
    const slide = slides[index];
    const target = slideEl();
    if (target) target.innerHTML = slideMarkup(slide, index, slides.length, doc);
    const pg = root.querySelector('.present-page');
    if (pg) pg.textContent = `${index + 1} / ${slides.length}`;
    const nb = root.querySelector('.pn-body');
    if (nb) {
      nb.textContent = slide.notes ? slide.notes : '（本页无备注）';
      nb.style.fontSize = `${notesSize}px`;
    }
    fit();
    wakeHud();
    syncSpeaker();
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
    wakeHud();
    syncSpeaker();
  }

  function changeNotesSize(delta) {
    notesSize = Math.max(12, Math.min(34, notesSize + delta));
    setNotesSize(notesSize);
    const nb = root?.querySelector('.pn-body');
    if (nb) nb.style.fontSize = `${notesSize}px`;
  }

  function setBlank(mode) {
    blank = blank ? '' : mode; // 任意黑/白屏状态下再按 B/W 恢复
    root?.classList.remove('blank-black', 'blank-white');
    if (blank) root?.classList.add(blank);
    syncSpeaker();
    wakeHud();
  }

  function togglePause(force) {
    paused = typeof force === 'boolean' ? force : !paused;
    const btn = root?.querySelector('.hud-pause');
    if (btn) btn.textContent = paused ? '继续' : '暂停';
    const timer = root?.querySelector('.hud-timer');
    timer?.classList.toggle('paused', paused);
    syncSpeaker();
    wakeHud();
  }

  function resetTimer() {
    elapsed = 0;
    updateTimerUi();
    syncSpeaker();
    wakeHud();
  }

  function updateTimerUi() {
    const timer = root?.querySelector('.hud-timer');
    if (timer) timer.textContent = fmtTime(elapsed);
  }

  function startJump() {
    jumping = true;
    root?.classList.add('jumping');
    wakeHud(true);
    const inp = jumpInput();
    if (inp) { inp.value = ''; setTimeout(() => inp.focus(), 0); }
  }

  function cancelJump() {
    jumping = false;
    root?.classList.remove('jumping');
    const inp = jumpInput();
    if (inp) inp.value = '';
  }

  function confirmJump() {
    const inp = jumpInput();
    const n = Number(inp?.value || '');
    cancelJump();
    if (Number.isFinite(n) && n >= 1) go(n - 1);
  }

  function wakeHud(keep = false) {
    root?.classList.remove('hud-hidden');
    clearTimeout(hudIdle);
    if (!keep && open && !notesVisible) {
      hudIdle = setTimeout(() => root?.classList.add('hud-hidden'), 3000);
    }
  }

  function statePayload() {
    const doc = getDoc();
    const slides = doc?.content?.slides || [];
    return {
      page: index + 1,
      total: slides.length,
      notes: slides[index]?.notes || '',
      timer: fmtTime(elapsed),
      paused,
      blank,
      notesSize,
      clock: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      currentHtml: slides[index] ? slideMarkup(slides[index], index, slides.length, doc) : '',
      nextHtml: slides[index + 1] ? slideMarkup(slides[index + 1], index + 1, slides.length, doc) : '',
    };
  }

  async function syncSpeaker() {
    if (!speakerActive || !speakerHooks?.update) return;
    try { await speakerHooks.update(statePayload()); } catch (_) { /* 副屏不掉线 */ }
  }

  function onCommand(action) {
    if (!open) return;
    if (action === 'next') next();
    else if (action === 'prev') prev();
    else if (action === 'black') setBlank('blank-black');
    else if (action === 'white') setBlank('blank-white');
    else if (action === 'notes') toggleNotes();
    else if (action === 'pause') togglePause();
    else if (action === 'reset') resetTimer();
    else if (action === 'exit') close();
    else if (action === 'notes-smaller') changeNotesSize(-2);
    else if (action === 'notes-bigger') changeNotesSize(2);
  }

  function onKey(e) {
    if (!open) return;
    if (jumping) {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); confirmJump(); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelJump(); return; }
      if (/^\d$/.test(e.key) && document.activeElement !== jumpInput()) return; // 交给 input
      return;
    }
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
    if (k === 'b' || k === 'B') { e.preventDefault(); e.stopPropagation(); setBlank('blank-black'); return; }
    if (k === 'w' || k === 'W') { e.preventDefault(); e.stopPropagation(); setBlank('blank-white'); return; }
    if (k === 'g' || k === 'G') { e.preventDefault(); e.stopPropagation(); startJump(); return; }
    wakeHud();
  }

  function onFullscreenChange() {
    if (open && !document.fullscreenElement) close();
  }
  function onResize() { if (open) fit(); }
  function onPointer() { if (open) wakeHud(); }
  function onRootClick(e) {
    if (!open) return;
    if (e.target.closest('.present-notes, .present-hud, .present-bar, .present-jump')) return;
    const w = root.clientWidth || window.innerWidth;
    if (e.clientX < w * 0.33) prev();
    else next();
  }
  function onHudClick(e) {
    if (!open) return;
    const sz = e.target.closest('.pn-size');
    if (sz) { e.stopPropagation(); changeNotesSize(sz.dataset.act === 'bigger' ? 2 : -2); return; }
    if (e.target.closest('.hud-pause')) { e.stopPropagation(); togglePause(); return; }
    if (e.target.closest('.hud-reset')) { e.stopPropagation(); resetTimer(); return; }
    if (e.target.closest('.hud-timer')) { e.stopPropagation(); togglePause(); }
  }

  async function openPresenter(request = {}) {
    if (!root || open) return;
    const doc = getDoc();
    if (!doc || !(doc.content?.slides || []).length) return;
    open = true;
    index = Math.max(0, Number(getStartIndex()) || 0);
    if (request.fromStart) index = 0;
    notesVisible = false;
    elapsed = 0;
    paused = false;
    blank = '';
    cancelJump();
    root.classList.add('open');
    root.classList.remove('show-notes', 'blank-black', 'blank-white', 'hud-hidden');
    document.body.classList.add('presenting');
    renderSlide();
    updateTimerUi();
    const timer = root.querySelector('.hud-timer');
    timer?.classList.remove('paused');
    const pauseBtn = root.querySelector('.hud-pause');
    if (pauseBtn) pauseBtn.textContent = '暂停';
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('pointermove', onPointer);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    root.addEventListener('click', onRootClick);
    root.addEventListener('click', onHudClick);
    wakeHud();
    ticker = setInterval(() => {
      if (!open) return;
      if (!paused) elapsed += 1;
      updateTimerUi();
      if (speakerActive) syncSpeaker();
    }, 1000);

    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        const p = document.documentElement.requestFullscreen();
        if (p && p.catch) p.catch(() => {});
      }
    } catch (_) { /* 全屏不可用就窗口内覆盖演示 */ }

    // 双屏演讲者视图：仅副屏可用时启用；失败回退单屏 HUD
    speakerActive = false;
    if (speakerHooks?.open) {
      try {
        const r = await speakerHooks.open();
        if (r?.ok) {
          speakerActive = true;
          if (speakerHooks.listenCommands) {
            unlistenCommands = await speakerHooks.listenCommands(onCommand);
          }
          await syncSpeaker();
        } else if (request.speaker) {
          onNotice(r?.reason || '未检测到第二显示器，已使用单屏 HUD', 'wait');
        }
      } catch (e) {
        if (request.speaker) onNotice(`演讲者视图不可用（${e?.message || e}），已回退单屏 HUD`, 'wait');
      }
    }
  }

  function close() {
    if (!open) return;
    open = false;
    speakerActive = false;
    clearInterval(ticker);
    clearTimeout(hudIdle);
    cancelJump();
    if (typeof unlistenCommands === 'function') { try { unlistenCommands(); } catch (_) {} }
    unlistenCommands = null;
    speakerHooks?.close?.();
    root.classList.remove('open', 'show-notes', 'blank-black', 'blank-white', 'hud-hidden');
    document.body.classList.remove('presenting');
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pointermove', onPointer);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    root.removeEventListener('click', onRootClick);
    root.removeEventListener('click', onHudClick);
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
    setBlank,
    togglePause,
    resetTimer,
    startJump,
    confirmJump,
    cancelJump,
    changeNotesSize,
    getIndex: () => index,
    getState: () => ({
      open, index, total: (getDoc()?.content?.slides || []).length,
      notesVisible, notesSize, elapsed, paused, blank, jumping, speakerActive,
    }),
  };
}
