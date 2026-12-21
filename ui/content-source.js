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
    };
  }
  // 兼容层：从旧字段推断
  const base = { form: '', variable: null, displayVar: '' };
  if (block?.binding?.script) {
    return { ...base, kind: 'script', script: block.binding.script, output: block.binding.output || '', sourceId: block.binding.source || '' };
  }
  if (c.mode === 'static') return { ...base, kind: 'manual', script: '', output: '', sourceId: '' };
  if (c.source_id || block?.binding?.source) {
    return { ...base, kind: 'data', script: '', output: '', sourceId: c.source_id || block.binding.source };
  }
  return { ...base, kind: 'manual', script: '', output: '', sourceId: '' };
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
