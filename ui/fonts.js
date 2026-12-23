// R36：字体列表（系统字体枚举 + 内置常见字体回退）。结果缓存到 app_state.systemFonts。
// 下拉项：「继承主题字体」（value: ''）+ 系统字体（family）。失败/无环境时退回内置常见列表，不阻塞编辑。

const FALLBACK = [
  'Microsoft YaHei', 'Microsoft YaHei UI', 'SimSun', 'SimHei', 'KaiTi', 'FangSong', 'DengXian',
  'PingFang SC', 'Noto Sans SC', 'Noto Serif SC', 'Source Han Sans SC',
  'Arial', 'Calibri', 'Cambria', 'Georgia', 'Segoe UI', 'Times New Roman', 'Tahoma', 'Verdana', 'Consolas',
];

export function fallbackFonts() { return FALLBACK.slice(); }

/** 拉取系统字体：优先 Rust list_system_fonts，失败退回内置列表。返回 { family, displayName }[] */
export async function loadSystemFonts(invokeFn) {
  try {
    if (typeof invokeFn === 'function') {
      const r = await invokeFn('list_system_fonts', {});
      const arr = r && Array.isArray(r.fonts) ? r.fonts : null;
      if (arr && arr.length) {
        const seen = new Set();
        const out = [];
        for (const f of arr) {
          const fam = String(f.family || '').trim();
          if (!fam || seen.has(fam)) continue;
          seen.add(fam);
          out.push({ family: fam, displayName: String(f.displayName || fam) });
        }
        out.sort((a, b) => a.family.localeCompare(b.family));
        if (out.length) return out;
      }
    }
  } catch (_) { /* 回退内置列表 */ }
  return FALLBACK.map((f) => ({ family: f, displayName: f }));
}

// 置顶字体（最近使用 + 当前文档用到的字体，最多 8 个；由 app.js 维护）
let pinnedFamilies = [];
export function setPinnedFonts(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const fam = String(raw || '').trim();
    if (fam && !out.includes(fam)) out.push(fam);
    if (out.length >= 8) break;
  }
  pinnedFamilies = out;
}
export function getPinnedFonts() { return pinnedFamilies.slice(); }

/** 把字体列表填入 <select>（保留首项「继承」；置顶字体单独成组排在最前） */
export function fillFontSelect(sel, fonts, current = '') {
  if (!sel) return;
  const opts = ['<option value="">继承主题字体</option>'];
  const list = (fonts && fonts.length) ? fonts : FALLBACK.map((f) => ({ family: f, displayName: f }));
  const famOf = (f) => (typeof f === 'string' ? f : f.family);
  const nameOf = (f) => (typeof f === 'string' ? f : (f.displayName || f.family));
  const byFam = new Map(list.map((f) => [famOf(f), nameOf(f)]));
  const known = new Set(byFam.keys());
  const pinned = pinnedFamilies.filter((fam) => known.has(fam) || fam === current);
  const pinSet = new Set(pinned);
  if (pinned.length) {
    opts.push('<optgroup label="最近 / 文档字体">');
    for (const fam of pinned) opts.push(`<option value="${escAttr(fam)}">${escHtml(byFam.get(fam) || fam)}</option>`);
    opts.push('</optgroup><optgroup label="所有字体">');
  }
  for (const f of list) {
    const fam = famOf(f);
    if (pinSet.has(fam)) continue;
    opts.push(`<option value="${escAttr(fam)}">${escHtml(nameOf(f))}</option>`);
  }
  if (pinned.length) opts.push('</optgroup>');
  if (current && !known.has(current) && !pinSet.has(current)) {
    opts.push(`<option value="${escAttr(current)}">${escHtml(current)}</option>`);
  }
  sel.innerHTML = opts.join('');
  sel.value = current || '';
}

function escAttr(s) { return String(s ?? '').replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[c])); }
function escHtml(s) { return String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

/** 字体族 CSS 值：显式引号包裹，后接文档正文字体回退 */
export function fontCss(family) {
  const fam = String(family || '').trim();
  if (!fam) return '';
  const quoted = /^["']/.test(fam) ? fam : `"${fam.replace(/"/g, '\\"')}"`;
  return `${quoted}, var(--doc-body-font)`;
}
