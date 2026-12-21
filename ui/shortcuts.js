// U6 F1 快捷键总表：单一数据源（与 app.js / shell.js / present.js 实际绑定保持一致），
// 打开 #shortcuts-dialog 渲染分组表格；Esc 或关闭按钮关闭并归还焦点。

export const SHORTCUT_GROUPS = [
  {
    title: '全局',
    rows: [
      ['Ctrl+N', '新建空白文档'],
      ['Ctrl+O', '打开文档…'],
      ['Ctrl+S', '保存'],
      ['Ctrl+Shift+S', '另存为…'],
      ['Ctrl+P', '导出 PDF（打印）'],
      ['Ctrl+Z', '撤销'],
      ['Ctrl+Y', '重做'],
      ['Ctrl+K', '命令面板'],
      ['F1', '快捷键总表'],
      ['Ctrl+F1', '折叠 / 展开功能区'],
      ['Ctrl+Shift+H', '专注模式'],
      ['Ctrl+Shift+E', '导出中心'],
      ['Ctrl+Alt+R', '刷新全部数据'],
      ['Ctrl+F / Ctrl+H', '查找 / 替换文本'],
      ['Alt+F', '文件菜单'],
      ['Alt+1…7', '切换右侧窗格（属性 / 数据 / 标注 / 脚本 / 文献 / 页面结构 / 历史）'],
    ],
  },
  {
    title: '页面',
    rows: [
      ['PageUp / PageDown', '上一页 / 下一页'],
      ['Alt+↑ / Alt+↓', '上移 / 下移当前页'],
      ['Ctrl+M', '新建页'],
    ],
  },
  {
    title: '画布',
    rows: [
      ['Ctrl+A', '全选当前页块'],
      ['Esc', '逐级取消（编辑 → 选择 → 专注模式）'],
      ['Tab / Shift+Tab', '循环选中下一块 / 上一块'],
      ['Ctrl+C / X / V / D', '复制 / 剪切 / 粘贴 / 再制（按「复制方式」设置）'],
      ['方向键', '微调 1px（Shift 10px）'],
      ['F2 / Enter', '编辑选中文本块'],
      ['Delete / Backspace', '删除选中块'],
      ['Ctrl+B', '加粗文本'],
      ['Ctrl+G / Ctrl+Shift+G', '组合 / 取消组合'],
      ['Ctrl+Shift+] / Ctrl+Shift+[', '置于顶层 / 置于底层'],
      ['Ctrl+Shift+C / Ctrl+Shift+V', '复制格式 / 粘贴格式'],
    ],
  },
  {
    title: '编辑文本',
    rows: [
      ['Enter', '提交单行'],
      ['Ctrl+B / I / U', '选区加粗 / 斜体 / 下划线'],
      ['Ctrl+Enter', '提交多行（参考文献）'],
      ['[@key]', '正文写引用标记（同步文献库后自动编号）'],
      ['Esc', '取消本次编辑'],
    ],
  },
  {
    title: '视图',
    rows: [
      ['Ctrl+滚轮', '缩放画布'],
      ['Ctrl+0', '适应窗口'],
      ['Ctrl+= / Ctrl+-', '放大 / 缩小'],
    ],
  },
  {
    title: '演示',
    rows: [
      ['F5 / Shift+F5', '从头演示 / 当前页演示'],
      ['N', '切换演讲者备注'],
      ['B / W', '黑屏 / 白屏'],
      ['G', '输入页码跳页'],
      ['Esc / Q', '退出演示'],
    ],
  },
];

const $ = (id) => document.getElementById(id);
let lastFocus = null;

function esc(s) {
  return String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}

function renderShortcuts() {
  const body = $('shortcuts-body');
  if (!body) return;
  body.innerHTML = SHORTCUT_GROUPS.map((g) => `
    <div class="sc-group">
      <div class="sc-group-title">${esc(g.title)}</div>
      <div class="sc-rows">
        ${g.rows.map(([k, v]) => `<div class="sc-row"><span class="sc-desc">${esc(v)}</span><kbd class="sc-key">${esc(k)}</kbd></div>`).join('')}
      </div>
    </div>`).join('');
}

export function isShortcutsOpen() {
  const d = $('shortcuts-dialog');
  return !!d && !d.hidden;
}

export function openShortcuts() {
  const d = $('shortcuts-dialog');
  if (!d) return;
  lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  renderShortcuts();
  d.hidden = false;
  const close = $('btn-shortcuts-close');
  if (close) close.focus();
}

export function closeShortcuts() {
  const d = $('shortcuts-dialog');
  if (!d || d.hidden) return;
  d.hidden = true;
  if (lastFocus && typeof lastFocus.focus === 'function') {
    try { lastFocus.focus(); } catch (_) { /* 焦点元素已移除则忽略 */ }
  }
  lastFocus = null;
}

export function initShortcuts() {
  const d = $('shortcuts-dialog');
  if (!d) return;
  renderShortcuts();
  d.addEventListener('click', (e) => { if (e.target === d) closeShortcuts(); });
  const close = $('btn-shortcuts-close');
  if (close) close.addEventListener('click', closeShortcuts);
}
