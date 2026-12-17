// P0 IPC 封装：零构建，直接使用 Tauri 2 注入的全局对象（需 app.withGlobalTauri=true）。
// 统一入口便于后续加日志、错误转换、超时处理。
export async function invoke(cmd, args = {}) {
  const core = window.__TAURI__ && window.__TAURI__.core;
  if (!core) {
    throw new Error('__TAURI__.core 不可用：请确认 tauri.conf.json 已开启 withGlobalTauri');
  }
  return await core.invoke(cmd, args);
}

// Rust → UI 事件订阅（如 data-progress / data-changed）。不可用时静默降级。
export async function listen(event, handler) {
  const ev = window.__TAURI__ && window.__TAURI__.event;
  if (!ev || typeof ev.listen !== 'function') return null;
  try {
    return await ev.listen(event, handler);
  } catch (_) {
    return null;
  }
}
