// U1 原生文件对话框（tauri-plugin-dialog）：零构建，直接 invoke('plugin:dialog|open'|'save')。
// 返回 { supported, path }：
//   supported=true,  path=string  → 用户选择文件
//   supported=true,  path=null    → 用户取消
//   supported=false, path=null    → 插件不可用（无头 mock / 权限缺失）→ 调用方回退到「设置 → 高级」路径框
import { invoke } from './ipc.js';

export const FILTER_HB = { name: '活板文档', extensions: ['hb'] };
export const FILTER_CSV = { name: '数据表', extensions: ['csv', 'tsv'] };
export const FILTER_DATA = { name: '数据表（CSV / JSON / XLSX）', extensions: ['csv', 'tsv', 'json', 'xlsx'] };
export const FILTER_PPTX = { name: 'PowerPoint 演示文稿', extensions: ['pptx'] };

function normalize(res) {
  if (res === null || res === undefined) return { supported: true, path: null };
  if (typeof res === 'string') return { supported: true, path: res };
  if (Array.isArray(res)) return { supported: true, path: typeof res[0] === 'string' ? res[0] : null };
  return { supported: false, path: null }; // 非字符串/数组（如无头 mock 的 {ok:true}）视为不可用
}

export async function pickOpen(options = {}) {
  try {
    const res = await invoke('plugin:dialog|open', {
      options: { multiple: false, directory: false, ...options },
    });
    return normalize(res);
  } catch (e) {
    return { supported: false, path: null, error: String(e?.message || e) };
  }
}

export async function pickSave(options = {}) {
  try {
    const res = await invoke('plugin:dialog|save', { options: { ...options } });
    return normalize(res);
  } catch (e) {
    return { supported: false, path: null, error: String(e?.message || e) };
  }
}

export async function pickFolder(options = {}) {
  return pickOpen({ directory: true, multiple: false, ...options });
}
