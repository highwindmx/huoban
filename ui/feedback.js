// U6 反馈系统：Toast（右下角堆叠、最多 3 条、3s 自动消失、role=status）
// 与顶部横幅（保存失败 / 草稿恢复，role=alert，带可操作按钮）。
// 零构建：容器在 index.html（#toast-stack / #banner-stack），本模块只操作 DOM。

const TOAST_MAX = 3;
const TOAST_MS = 3000;
const banners = new Map(); // id → element

function $stack(id, cls, role) {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement('div');
    el.id = id;
    el.className = cls;
    el.setAttribute('role', role);
    el.setAttribute('aria-live', role === 'alert' ? 'assertive' : 'polite');
    document.body.appendChild(el);
  }
  return el;
}

/**
 * 非阻塞结果提示。
 * @param {string} text
 * @param {{type?:'ok'|'fail'|'wait'|'info', action?:{label:string,onClick:Function}, timeout?:number}} opts
 */
export function toast(text, opts = {}) {
  const stack = $stack('toast-stack', 'toast-stack', 'status');
  const item = document.createElement('div');
  item.className = `toast-item ${opts.type || 'info'}`;
  item.setAttribute('role', 'status');
  const msg = document.createElement('span');
  msg.className = 'toast-msg';
  msg.textContent = String(text ?? '');
  item.appendChild(msg);
  const dismiss = () => { if (item.parentNode) item.parentNode.removeChild(item); };
  if (opts.action && typeof opts.action.onClick === 'function') {
    const act = document.createElement('button');
    act.className = 'toast-action';
    act.type = 'button';
    act.textContent = opts.action.label || '撤销';
    act.addEventListener('click', () => { dismiss(); try { opts.action.onClick(); } catch (_) {} });
    item.appendChild(act);
  }
  const x = document.createElement('button');
  x.className = 'toast-x';
  x.type = 'button';
  x.setAttribute('aria-label', '关闭提示');
  x.textContent = '✕';
  x.addEventListener('click', dismiss);
  item.appendChild(x);
  stack.appendChild(item);
  while (stack.children.length > TOAST_MAX) stack.removeChild(stack.firstElementChild);
  const ms = Math.max(500, Number(opts.timeout) || TOAST_MS);
  setTimeout(dismiss, ms);
  return item;
}

export function clearToasts() {
  const stack = document.getElementById('toast-stack');
  if (stack) stack.replaceChildren();
}

/**
 * 顶部横幅：用于需要用户决策或可操作的错误（保存失败 / 草稿恢复）。
 * 同一 id 重复调用时替换旧横幅。
 * @param {{id:string, text:string, type?:'fail'|'info'|'ok'|'wait', actions?:Array<{label:string,onClick:Function,primary?:boolean}>}} opts
 */
export function showBanner(opts) {
  if (!opts || !opts.id) return null;
  removeBanner(opts.id);
  const stack = $stack('banner-stack', 'banner-stack', 'alert');
  const item = document.createElement('div');
  item.className = `banner-item ${opts.type || 'info'}`;
  item.dataset.bannerId = opts.id;
  item.setAttribute('role', 'alert');
  const msg = document.createElement('span');
  msg.className = 'banner-msg';
  msg.textContent = String(opts.text ?? '');
  item.appendChild(msg);
  const acts = document.createElement('span');
  acts.className = 'banner-actions';
  for (const a of Array.isArray(opts.actions) ? opts.actions : []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `banner-btn${a.primary ? ' primary' : ''}`;
    btn.textContent = a.label || '确定';
    btn.addEventListener('click', () => { try { a.onClick && a.onClick(btn); } catch (_) {} });
    acts.appendChild(btn);
  }
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'banner-x';
  x.setAttribute('aria-label', '关闭横幅');
  x.textContent = '✕';
  x.addEventListener('click', () => removeBanner(opts.id));
  acts.appendChild(x);
  item.appendChild(acts);
  stack.appendChild(item);
  banners.set(opts.id, item);
  return item;
}

export function removeBanner(id) {
  const cur = banners.get(id);
  if (cur && cur.parentNode) cur.parentNode.removeChild(cur);
  banners.delete(id);
}

export function hasBanner(id) {
  return banners.has(id);
}
