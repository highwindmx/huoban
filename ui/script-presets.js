// V5.1 R17/R18：脚本预设登记表（代码栏 / 命令面板 / 模板列表共用）。
// 元数据集中于此；.py 正文仍放在 ui/templates/，通过 templates.js 的加载机制写入包内 extras。
import { ensureTemplates } from './templates.js';

/** 图表脚本预设（图片/图表块）：id → 写入 scripts/chart-<id>.py */
export const CHART_PRESETS = [
  { id: 'bar', name: '柱状图', tpl: 'bar', kind: 'chart', form: 'image' },
  { id: 'hbar', name: '条形图', tpl: 'hbar', kind: 'chart', form: 'image' },
  { id: 'line', name: '折线图', tpl: 'line', kind: 'chart', form: 'image' },
  { id: 'area', name: '面积图', tpl: 'area', kind: 'chart', form: 'image' },
  { id: 'pie', name: '饼图', tpl: 'pie', kind: 'chart', form: 'image' },
  { id: 'stacked-bar', name: '堆叠柱', tpl: 'stacked-bar', kind: 'chart', form: 'image' },
  { id: 'combo', name: '柱线组合', tpl: 'combo', kind: 'chart', form: 'image' },
  { id: 'scatter', name: '散点', tpl: 'scatter', kind: 'chart', form: 'image' },
  { id: 'waterfall', name: '瀑布', tpl: 'waterfall', kind: 'chart', form: 'image' },
];

/** 表格脚本预设：id → 写入 scripts/<id>.py */
export const TABLE_PRESETS = [
  { id: 'table_summary', name: '分组汇总', tpl: 'table_summary', kind: 'table', form: 'table' },
  { id: 'table_pivot', name: '透视表', tpl: 'table_pivot', kind: 'table', form: 'table' },
  { id: 'table_derived', name: '派生列', tpl: 'table_derived', kind: 'table', form: 'table' },
  { id: 'table_blank', name: '空白模板', tpl: 'table_blank', kind: 'table', form: 'table' },
];

/** 预设写入包内的脚本路径 */
export function presetTargetName(preset) {
  if (!preset) return '';
  return preset.kind === 'chart' ? `scripts/chart-${preset.id}.py` : `scripts/${preset.id}.py`;
}

/** 目标路径反查预设（scripts/chart-bar.py → bar 预设） */
export function presetByTarget(name) {
  const n = String(name || '');
  if (!n) return null;
  return [...CHART_PRESETS, ...TABLE_PRESETS].find((p) => presetTargetName(p) === n) || null;
}

/** 按块类型返回可用预设：image/chart → 图表预设；table → 表格预设；其它 → 空 */
export function presetsForBlockType(type) {
  if (type === 'chart' || type === 'image') return CHART_PRESETS;
  if (type === 'table') return TABLE_PRESETS;
  return [];
}

/** 把预设模板正文写入包内（若不存在）；返回包内脚本路径 */
export async function ensurePresetScript(doc, presetOrId) {
  if (!doc) return '';
  const preset = typeof presetOrId === 'string'
    ? [...CHART_PRESETS, ...TABLE_PRESETS].find((p) => p.id === presetOrId || presetTargetName(p) === presetOrId)
    : presetOrId;
  if (!preset) return '';
  const target = presetTargetName(preset);
  doc.extras = doc.extras || {};
  if (doc.extras[target] !== undefined) return target;
  const tpls = await ensureTemplates();
  const meta = tpls.find((t) => t.id === preset.tpl) || tpls.find((t) => t.id === preset.id);
  if (!meta) throw new Error(`缺少模板：${preset.tpl || preset.id}`);
  doc.extras[target] = Array.from(new TextEncoder().encode(meta.code));
  return target;
}

/** 旧 content.chart_type → 图表预设 id（用于提示/自动匹配；未选脚本时仍走内置渲染） */
export function chartTypePreset(chartType) {
  return CHART_PRESETS.find((p) => p.id === chartType) || null;
}
