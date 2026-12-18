// U1 本地状态：app_state.json（编辑器 UI 状态）与 recent.json（最近 8 个文档）。
// 经 Rust 命令落盘到应用配置目录，不写进 .hb；不可用时降级 localStorage / 内存。
import { invoke } from './ipc.js';

const KEY_STATE = 'huoban.app_state';
const KEY_RECENT = 'huoban.recent';
export const MAX_RECENT = 8;

let state = {};
let statePromise = null;
let saveTimer = null;

let recent = [];
let recentListeners = [];

function clone(o) {
  try { return JSON.parse(JSON.stringify(o)); } catch (_) { return {}; }
}
function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function readLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}
function writeLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* 隐私模式等忽略 */ }
}
function baseName(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

// ---------- app_state ----------

async function doLoadState() {
  let loaded = null;
  try {
    const r = await invoke('app_state_load');
    if (isPlainObject(r) && !(Object.keys(r).length === 1 && typeof r.ok === 'boolean')) loaded = r;
  } catch (_) { /* 降级 localStorage */ }
  if (!loaded) {
    const local = readLocal(KEY_STATE, null);
    loaded = isPlainObject(local) ? local : {};
  }
  state = loaded;
  return state;
}

/** 幂等加载（shell.js 与 app.js 共享同一 Promise） */
export function loadState() {
  if (!statePromise) statePromise = doLoadState();
  return statePromise;
}

export function getState() {
  return state;
}

function flushState() {
  const snapshot = clone(state);
  invoke('app_state_save', { state: snapshot }).catch(() => {
    writeLocal(KEY_STATE, snapshot); // 无 Tauri 环境兜底
  });
}

/** 合并若干键并（防抖）落盘 */
export function patchState(patch) {
  if (!isPlainObject(patch)) return;
  return loadState().then(() => {
    Object.assign(state, patch);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushState, 180);
  });
}

/** 立即落盘（页面卸载前用） */
export function flushStateNow() {
  clearTimeout(saveTimer);
  if (statePromise) flushState();
}

// ---------- recent ----------

function normalizeRecent(items) {
  const out = [];
  const seen = new Set();
  for (const it of Array.isArray(items) ? items : []) {
    const p = typeof it === 'string' ? it : it?.path;
    if (!p) continue;
    const key = String(p).replace(/\\/g, '/').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      path: String(p),
      title: (it && it.title) || baseName(p),
      openedAt: (it && it.openedAt) || '',
      exists: it && it.exists === false ? false : true,
    });
    if (out.length >= MAX_RECENT) break;
  }
  return out;
}

export function getRecent() {
  return recent.slice();
}

export function onRecentChange(fn) {
  if (typeof fn === 'function') recentListeners.push(fn);
}

function emitRecent() {
  const snapshot = recent.slice();
  for (const fn of recentListeners) {
    try { fn(snapshot); } catch (_) { /* 单个监听失败不影响其余 */ }
  }
}

function persistRecent() {
  const payload = recent.map((it) => ({ path: it.path, title: it.title, openedAt: it.openedAt }));
  invoke('recent_save', { items: payload }).catch(() => writeLocal(KEY_RECENT, payload));
}

export async function loadRecent() {
  let items = null;
  try {
    const r = await invoke('recent_load');
    if (Array.isArray(r)) items = r;
  } catch (_) { /* 降级 localStorage */ }
  if (!items) items = readLocal(KEY_RECENT, []);
  recent = normalizeRecent(items);
  emitRecent();
  return recent.slice();
}

export async function addRecent(path, title) {
  const p = String(path || '').trim();
  if (!p) return recent.slice();
  const key = p.replace(/\\/g, '/').toLowerCase();
  recent = recent.filter((it) => it.path.replace(/\\/g, '/').toLowerCase() !== key);
  recent.unshift({
    path: p,
    title: title || baseName(p),
    openedAt: new Date().toISOString(),
    exists: true,
  });
  if (recent.length > MAX_RECENT) recent = recent.slice(0, MAX_RECENT);
  persistRecent();
  emitRecent();
  return recent.slice();
}

export async function removeRecent(path) {
  const key = String(path || '').replace(/\\/g, '/').toLowerCase();
  recent = recent.filter((it) => it.path.replace(/\\/g, '/').toLowerCase() !== key);
  persistRecent();
  emitRecent();
  return recent.slice();
}
