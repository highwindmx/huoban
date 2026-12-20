// U5 导出中心：统一 PPTX / PDF / PNG 入口、页范围、选项、按页进度、取消与结果反馈。
// 取消在每页边界检查，取消后不调用写盘命令 → 不留半成品文件。

import { invoke } from './ipc.js';
import { defaultExportPath, buildPptxModel, exportPdf, exportPdfHeadless } from './export.js';
import { renderSlidePng } from './export-png.js';

export function parsePageSpec(spec, total, currentIndex = 0) {
  const mode = String(spec?.mode || 'all');
  if (mode === 'all') return { pages: Array.from({ length: total }, (_, i) => i), error: '' };
  if (mode === 'current') return { pages: [Math.max(0, Math.min(total - 1, currentIndex))], error: '' };
  const text = String(spec?.text || '').trim();
  if (!text) return { pages: [], error: '请填写自定义页码，如 1-3,5' };
  const set = new Set();
  for (const part of text.split(/[,，\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:[-–~](\d+))?$/);
    if (!m) return { pages: [], error: `页码格式无效：${part}` };
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b > total || a > b) return { pages: [], error: `页码超出范围（1-${total}）：${part}` };
    for (let i = a; i <= b; i++) set.add(i - 1);
  }
  return { pages: Array.from(set).sort((a, b) => a - b), error: '' };
}

function dirOf(path) {
  const p = String(path || '').replace(/\\/g, '/');
  const i = p.lastIndexOf('/');
  return i > 0 ? p.slice(0, i) : '';
}
function stemOf(path, title) {
  const base = String(path || '').replace(/\\/g, '/').split('/').pop() || String(title || '未命名');
  return base.replace(/\.(hb|pptx|pdf)$/i, '') || 'export';
}

export function createExportCenter(hooks = {}) {
  const $ = (id) => document.getElementById(id);
  const dlg = $('export-dialog');
  const fmtBtns = $('ex-formats');
  const rangeRadios = () => Array.from(document.querySelectorAll('input[name="ex-range"]'));
  const customRow = $('ex-custom-row');
  const rangeText = $('ex-range-text');
  const notesChk = $('ex-notes');
  const pngScale = $('ex-png-scale');
  const pathInput = $('ex-path');
  const pickBtn = $('btn-ex-pick');
  const fill = $('ex-progress-fill');
  const pctEl = $('ex-progress-pct');
  const statusEl = $('ex-status');
  const hintEl = $('ex-hint');
  const startBtn = $('btn-ex-start');
  const cancelBtn = $('btn-ex-cancel');
  const toast = $('ex-toast');
  const toastText = $('ex-toast-text');
  const revealBtn = $('btn-ex-reveal');

  let fmt = 'pptx';
  let running = false;
  let cancelled = false;
  let lastResultPath = '';
  let toastTimer = null;

  function showToast(text, ok = true, revealPath = '') {
    if (!toast) return;
    clearTimeout(toastTimer);
    toast.hidden = false;
    toast.classList.toggle('fail', !ok);
    if (toastText) toastText.textContent = text;
    lastResultPath = revealPath;
    if (revealBtn) revealBtn.hidden = !revealPath;
    toastTimer = setTimeout(() => { if (!running) toast.hidden = true; }, 6500);
  }

  function setFormat(next) {
    fmt = next;
    fmtBtns?.querySelectorAll('[data-fmt]').forEach((b) => b.classList.toggle('active', b.dataset.fmt === fmt));
    for (const [id, on] of [['ex-pptx-opts', fmt === 'pptx'], ['ex-pdf-opts', fmt === 'pdf'], ['ex-png-opts', fmt === 'png']]) {
      const el = $(id);
      if (el) el.hidden = !on;
    }
    const docPath = String(hooks.getDocPath?.() || '');
    if (pathInput) {
      pathInput.value = fmt === 'png' ? (dirOf(docPath) || '导出图片')
        : defaultExportPath(docPath, fmt);
      pathInput.placeholder = fmt === 'png' ? '输出文件夹' : `默认 ${defaultExportPath(docPath, fmt)}`;
    }
    if (hintEl) hintEl.textContent = fmt === 'png'
      ? '按页栅格化，可随时取消；取消不会留下半成品文件。'
      : '按页处理，可随时取消；取消不会留下半成品文件。';
  }

  function setProgress(done, count, label) {
    const pct = count ? Math.min(100, Math.round(done / count * 100)) : 0;
    if (fill) fill.style.width = `${pct}%`;
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (statusEl && label) statusEl.textContent = label;
  }

  function open() {
    if (!dlg) return;
    const doc = hooks.getDoc?.();
    if (!doc || !(doc.content?.slides || []).length) {
      hooks.setStatus?.('请先新建或打开文档', 'fail');
      return;
    }
    cancelled = false;
    setFormat(fmt);
    const radios = rangeRadios();
    if (radios[0]) radios[0].checked = true;
    if (customRow) customRow.hidden = true;
    if (rangeText) rangeText.value = '';
    if (fill) fill.style.width = '0%';
    if (pctEl) pctEl.textContent = '0%';
    if (statusEl) statusEl.textContent = `就绪 · 共 ${doc.content.slides.length} 页`;
    if (startBtn) startBtn.disabled = false;
    if (cancelBtn) cancelBtn.disabled = true;
    dlg.hidden = false;
  }

  function close() {
    if (!dlg || running) return;
    dlg.hidden = true;
  }

  function requestCancel() {
    if (!running) return;
    cancelled = true;
    if (statusEl) statusEl.textContent = '正在取消…（当前页结束后中止）';
    if (cancelBtn) cancelBtn.disabled = true;
  }

  async function run() {
    if (running) return;
    const doc = hooks.getDoc?.();
    if (!doc) { hooks.setStatus?.('请先新建或打开文档', 'fail'); return; }
    const slides = doc.content?.slides || [];
    if (!slides.length) { hooks.setStatus?.('文档没有页面', 'fail'); return; }
    const mode = rangeRadios().find((r) => r.checked)?.value || 'all';
    const parsed = parsePageSpec({ mode, text: rangeText?.value }, slides.length, hooks.getPageIndex?.() || 0);
    if (parsed.error) {
      if (hintEl) hintEl.textContent = parsed.error;
      if (statusEl) statusEl.textContent = parsed.error;
      return;
    }
    const pages = parsed.pages;
    const outPath = String(pathInput?.value || '').trim();
    if (fmt !== 'png' && !outPath) {
      if (hintEl) hintEl.textContent = '请选择输出文件';
      return;
    }
    const shouldCancel = () => cancelled;
    const onProgress = ({ done, count, page }) => setProgress(done, count, `正在处理第 ${page} 页（${done}/${count}）…`);
    cancelled = false;
    running = true;
    if (startBtn) startBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = false;
    if (statusEl) statusEl.textContent = `准备导出 ${pages.length} 页…`;
    if (hintEl) hintEl.textContent = '按页处理，可随时取消；取消不会留下半成品文件。';
    hooks.setBusy?.(true);

    try {
      if (fmt === 'pptx') {
        let target = outPath || defaultExportPath(hooks.getDocPath?.(), 'pptx');
        if (!/\.pptx$/i.test(target)) target += '.pptx';
        if (pathInput) pathInput.value = target;
        const model = await buildPptxModel(doc, hooks.getDataView?.(), {
          pages, includeNotes: notesChk?.checked !== false, onProgress, shouldCancel,
        });
        if (shouldCancel()) throw new Error('EXPORT_CANCELLED');
        setProgress(pages.length, pages.length, '正在生成 PPTX 文件…');
        const r = await invoke('export_pptx', { path: target, payload: model });
        if (!r?.ok) throw new Error(r?.error || '导出 PPTX 失败');
        const kb = Math.max(1, Math.round((r.bytes || 0) / 1024));
        const notes = [];
        const allSlides = doc?.content?.slides || [];
        if (allSlides.some((sl) => (sl.blocks || []).some((b) => b.type === 'chart'))) notes.push('图表按 PNG 内嵌');
        if (allSlides.some((sl) => sl.transition && sl.transition.type && sl.transition.type !== 'none')) notes.push('切换以静态页导出');
        if (allSlides.some((sl) => (sl.blocks || []).some((b) => Array.isArray(b.animations) && b.animations.length))) notes.push('动画以静态页导出');
        const extra = notes.length ? ` · 提示：${notes.join('、')}` : '';
        const msg = `已导出 ${r.slides || pages.length} 页 PPTX · ${kb} KB${r.notes ? ` · 备注 ${r.notes} 页` : ''}${extra}`;
        setProgress(pages.length, pages.length, msg);
        hooks.setStatus?.(`✓ ${msg}：${r.path || target}`, 'ok');
        showToast(msg, true, r.path || target);
      } else if (fmt === 'pdf') {
        let target = outPath || defaultExportPath(hooks.getDocPath?.(), 'pdf');
        if (!/\.pdf$/i.test(target)) target += '.pdf';
        if (pathInput) pathInput.value = target;
        // W8：优先无头直出到文件；不支持/失败时回退系统打印对话框
        const head = await exportPdfHeadless(doc, hooks.getDataView?.(), target, {
          pages, onProgress, beforePrint: () => !shouldCancel(),
        });
        if (shouldCancel()) throw new Error('EXPORT_CANCELLED');
        if (head?.ok) {
          const kb = Math.max(1, Math.round((head.bytes || 0) / 1024));
          const msg = `已导出 ${head.pages || pages.length} 页 PDF · ${kb} KB`;
          setProgress(pages.length, pages.length, msg);
          hooks.setStatus?.(`✓ ${msg}：${head.path || target}`, 'ok');
          showToast(msg, true, head.path || target);
        } else {
          const n = await exportPdf(doc, hooks.getDataView?.(), {
            pages, onProgress, beforePrint: () => !shouldCancel(),
          });
          if (shouldCancel()) throw new Error('EXPORT_CANCELLED');
          const reason = head?.error || '无头打印不可用';
          const msg = `已回退系统打印（${reason}）：${n || pages.length} 页 · 选「另存为 PDF」保持矢量`;
          setProgress(pages.length, pages.length, msg);
          hooks.setStatus?.(`✓ ${msg}`, 'ok');
          showToast(msg, true, '');
        }
      } else if (fmt === 'png') {
        const dir = outPath || dirOf(hooks.getDocPath?.()) || '导出图片';
        const stem = stemOf(hooks.getDocPath?.(), doc.manifest?.title);
        const scale = Number(pngScale?.value) || 1;
        const files = [];
        for (let k = 0; k < pages.length; k++) {
          if (shouldCancel()) throw new Error('EXPORT_CANCELLED');
          const b64 = await renderSlidePng(doc, hooks.getDataView?.(), pages[k], scale,
            hooks.renderBlock, hooks.renderAnnotations);
          files.push({ path: `${stem}_p${String(pages[k] + 1).padStart(2, '0')}.png`, data_b64: b64 });
          onProgress({ done: k + 1, count: pages.length, page: pages[k] + 1 });
        }
        if (shouldCancel()) throw new Error('EXPORT_CANCELLED');
        setProgress(pages.length, pages.length, '正在写入 PNG 文件…');
        const r = await invoke('save_files', { dir, files });
        if (!r?.ok) throw new Error(r?.error || '写入 PNG 失败');
        const kb = Math.max(1, Math.round((r.bytes || 0) / 1024));
        const msg = `已导出 ${r.count} 页 PNG · ${kb} KB`;
        setProgress(pages.length, pages.length, msg);
        hooks.setStatus?.(`✓ ${msg} → ${r.dir}`, 'ok');
        showToast(msg, true, r.dir);
      }
      if (dlg) dlg.hidden = true;
    } catch (e) {
      if (String(e?.message || e) === 'EXPORT_CANCELLED') {
        const msg = `已取消导出（${pages.length} 页未写入文件）`;
        if (statusEl) statusEl.textContent = msg;
        hooks.setStatus?.(msg, 'muted');
        showToast(msg, true, '');
      } else {
        const msg = `导出失败：${e?.message || e}`;
        if (statusEl) statusEl.textContent = msg;
        if (hintEl) hintEl.textContent = msg;
        hooks.setStatus?.(msg, 'fail');
        showToast(msg, false, '');
      }
    } finally {
      running = false;
      hooks.setBusy?.(false);
      if (startBtn) startBtn.disabled = false;
      if (cancelBtn) cancelBtn.disabled = true;
    }
  }

  function init() {
    fmtBtns?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-fmt]');
      if (b && !running) setFormat(b.dataset.fmt);
    });
    rangeRadios().forEach((r) => r.addEventListener('change', () => {
      if (customRow) customRow.hidden = r.value !== 'custom' || !r.checked;
    }));
    $('btn-export-close')?.addEventListener('click', close);
    startBtn?.addEventListener('click', run);
    cancelBtn?.addEventListener('click', requestCancel);
    pickBtn?.addEventListener('click', async () => {
      const cur = String(pathInput?.value || '');
      const res = fmt === 'png'
        ? await (hooks.pickFolder?.() || Promise.resolve({ supported: false }))
        : await (hooks.pickSave?.({ title: '导出文件', defaultPath: cur, filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }] }) || Promise.resolve({ supported: false }));
      if (!res.supported) {
        if (hintEl) hintEl.textContent = '原生对话框不可用：可直接在路径框输入目标路径';
        return;
      }
      if (!res.path) return;
      if (pathInput) pathInput.value = res.path;
    });
    revealBtn?.addEventListener('click', () => {
      if (lastResultPath) invoke('reveal_path', { path: lastResultPath }).catch(() => {});
    });
    $('btn-ex-toast-close')?.addEventListener('click', () => { if (toast) toast.hidden = true; });
    window.__hbExport = { open, close, run, requestCancel, setFormat, isOpen: () => !!dlg && !dlg.hidden, isRunning: () => running };
  }

  return { init, open, close, run, requestCancel, setFormat, isOpen: () => !!dlg && !dlg.hidden, isRunning: () => running };
}
