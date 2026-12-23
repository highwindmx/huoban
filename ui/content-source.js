// #12（B 方案）：统一内容来源模型。
// 新模型：block.content.source = { kind: 'manual' | 'script' | 'data', script, output, ... }
//   - manual：内容手写（content.text / content.asset / content.rows 等）
//   - script：内容来自脚本产物（读 extras[output]，按块类型取 text / asset / table）
//   - data：来自数据源视图（表格/图表的内置渲染，读 binding.source / source_id）
// 兼容层：无 content.source 时按旧字段推断（binding.script / content.mode / content.asset），
// 使旧 .hb 文档零迁移仍可用；读取时新模型优先。
// 产物路径约定：脚本输出 JSON 到 extras；文本取 .text 字段，图片取 .asset/.svg/.src/data 字段，
// 表格取 .columns/.rows（复用 table-model 的校验）。

import { parseExtraJson } from './table-model.js';

export function getSource(block) {
  const c = block?.content || {};
  if (c.source && typeof c.source === 'object') {
    const s = c.source;
    return {
      kind: ['manual', 'script', 'data'].includes(s.kind) ? s.kind : 'manual',
      script: s.script || '',
      output: s.output || '',
      sourceId: s.sourceId || s.source_id || '',
      // V5.1 §4.2：输出形式（text|image|table，空=按块类型）与展示变量
      form: ['text', 'image', 'table'].includes(s.form) ? s.form : '',
      variable: (s.variable && typeof s.variable === 'object') ? s.variable : null,
      displayVar: s.displayVar || '',
      // 脚本生成时可勾选「使用内置数据表」：运行时将文档内嵌表以 pandas.read_csv 读入为变量
      useInline: s.useInline === true,
    };
  }
  // 兼容层：从旧字段推断
  const base = { form: '', variable: null, displayVar: '', useInline: false };
  if (block?.binding?.script) {
    return { ...base, kind: 'script', script: block.binding.script, output: block.binding.output || '', sourceId: block.binding.source || '' };
  }
  if (c.mode === 'static') return { ...base, kind: 'manual', script: '', output: '', sourceId: '' };
  if (c.source_id || block?.binding?.source) {
    return { ...base, kind: 'data', script: '', output: '', sourceId: c.source_id || block.binding.source };
  }
  return { ...base, kind: 'manual', script: '', output: '', sourceId: '' };
}

/** 文档内全部内嵌数据表（type=inline） */
export function inlineSourcesOf(doc) {
  const list = doc?.sources?.sources;
  return Array.isArray(list) ? list.filter((s) => s && s.type === 'inline') : [];
}

const PY_VAR_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PY_VAR_RESERVED = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue',
  'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in',
  'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
]);

/** 是否为合法且非关键字的 Python 变量名 */
export function isValidInlineVar(name) {
  const v = String(name || '').trim();
  return !!v && PY_VAR_RE.test(v) && !PY_VAR_RESERVED.has(v);
}

/** 内嵌表对应变量名：优先已配置的合法变量名，否则按顺序回退为 df1 / df2… */
export function inlineVarOf(src, doc) {
  const own = String(src?.variable || '').trim();
  if (isValidInlineVar(own)) return own;
  const list = inlineSourcesOf(doc);
  const used = new Set(list.map((s) => String(s.variable || '').trim()).filter((v) => isValidInlineVar(v)));
  let i = Math.max(1, list.indexOf(src) + 1);
  let name = `df${i}`;
  while (used.has(name)) { i++; name = `df${i}`; }
  return name;
}

/** 为文档内嵌表补齐缺失/非法/重复的变量名（默认 df1、df2…）；返回是否有改动 */
export function ensureInlineVariables(doc) {
  if (!doc) return false;
  const list = inlineSourcesOf(doc);
  if (!list.length) return false;
  const used = new Set();
  const pending = [];
  let changed = false;
  // 第一轮保留合法且不冲突的已有变量名（先到先得）
  for (const s of list) {
    const v = String(s.variable || '').trim();
    if (isValidInlineVar(v) && !used.has(v)) {
      used.add(v);
      if (v !== s.variable) { s.variable = v; changed = true; }
    } else {
      pending.push(s);
    }
  }
  // 第二轮为缺失/非法/重复的表分配默认名 df1、df2…
  let n = 1;
  for (const s of pending) {
    let name = `df${n}`;
    while (used.has(name)) { n++; name = `df${n}`; }
    if (s.variable !== name) { s.variable = name; changed = true; }
    used.add(name);
  }
  return changed;
}

/** 默认产物路径：脚本驱动时脚本应写到此路径（extras 内） */
export function defaultOutput(block) {
  const s = getSource(block);
  if (s.output) return s.output;
  const kind = block?.type || 'block';
  return `cache/script-output/${kind}-${block?.id || 'x'}.json`;
}

/** 读取脚本产物 JSON（可选） */
export function readScriptPayload(doc, output) {
  const name = output || '';
  if (!name) return null;
  if (doc?.extras?.[name] !== undefined) return parseExtraJson(doc, name);
  // 回退：带 assets/ 前缀
  const alt = name.startsWith('assets/') ? name : `assets/${name}`;
  if (doc?.extras?.[alt] !== undefined) return parseExtraJson(doc, alt);
  return null;
}

/** 提取脚本文本产物：payload.text / payload.content / payload.value / 纯字符串 */
export function textFromPayload(payload) {
  if (payload == null) return null;
  if (typeof payload === 'string') return payload;
  if (typeof payload === 'object') {
    for (const k of ['text', 'content', 'value']) {
      if (typeof payload[k] === 'string') return payload[k];
    }
  }
  return null;
}

/** 提取脚本图片产物：payload.src / asset / svg / data URL；SVG 字符串自动包 data URL */
export function imageFromPayload(payload) {
  if (payload == null) return null;
  if (typeof payload === 'string') {
    if (/^(data:|https?:|\/)/.test(payload)) return payload;
    if (/^\s*<svg[\s>]/.test(payload)) return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(payload)}`;
    return null;
  }
  if (typeof payload === 'object') {
    for (const k of ['src', 'asset', 'url']) {
      if (typeof payload[k] === 'string' && payload[k]) return payload[k];
    }
    if (typeof payload.svg === 'string' && payload.svg) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(payload.svg)}`;
    }
  }
  return null;
}

/** 块是否由脚本驱动 */
export function isScriptDriven(block) { return getSource(block).kind === 'script'; }
