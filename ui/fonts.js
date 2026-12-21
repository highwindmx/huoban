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

/** 把字体列表填入 <select>（保留首项「继承」） */
export function fillFontSelect(sel, fonts, current = '') {
  if (!sel) return;
  const opts = ['<option value="">继承主题字体</option>'];
  const list = (fonts && fonts.length) ? fonts : FALLBACK.map((f) => ({ family: f, displayName: f }));
  for (const f of list) {
    const fam = typeof f === 'string' ? f : f.family;
    const name = typeof f === 'string' ? f : (f.displayName || f.family);
    opts.push(`<option value="${escAttr(fam)}">${escHtml(name)}</option>`);
  }
  if (current && !list.some((f) => (typeof f === 'string' ? f : f.family) === current)) {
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
