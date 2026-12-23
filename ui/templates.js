// P7a 内置图表模板清单 + 加载器。
// 模板正文放在 ui/templates/*.py（单一来源：make_demo 与测试直接读同一份文件），
// 这里只放元数据与运行时加载；插入模板 = 把正文写入 .hb 包内 scripts/<id>.py。

export const TEMPLATE_META = [
  { id: 'bar', name: '柱状图', file: 'templates/bar.py', desc: '竖向柱状图，正值蓝 / 负值红，几何与内置 svg-native 一致' },
  { id: 'hbar', name: '条形图', file: 'templates/hbar.py', desc: '横向条形图，适合类别名较长的排名对比' },
  { id: 'line', name: '折线图', file: 'templates/line.py', desc: '折线 + 数据点，带淡网格，几何与内置一致（标注可对齐）' },
  { id: 'area', name: '面积图', file: 'templates/area.py', desc: '折线下方填充半透明面积，强调累计量级' },
  { id: 'pie', name: '饼图', file: 'templates/pie.py', desc: '按数值列占比绘制扇形并标注百分比' },
  { id: 'stacked-bar', name: '堆叠柱', file: 'templates/stacked-bar.py', desc: '第二分类列作堆叠段，显示各柱合计' },
  { id: 'combo', name: '柱线组合', file: 'templates/combo.py', desc: '数值列画柱，第二个数值列画折线（双轴）' },
  { id: 'scatter', name: '散点图', file: 'templates/scatter.py', desc: '类别点图：带纵轴刻度、横向网格与数值标签' },
  { id: 'waterfall', name: '瀑布图', file: 'templates/waterfall.py', desc: '把数值列当增量逐项累加，涨蓝跌红，柱间虚线相连' },
  // U3 表格脚本模板（输出 table JSON，绑定到 table 块）
  { id: 'table_summary', name: '表格 · 分组汇总', file: 'templates/table_summary.py', kind: 'table', desc: '按首列分组汇总数值列，附条数与占比' },
  { id: 'table_pivot', name: '表格 · 行列透视', file: 'templates/table_pivot.py', kind: 'table', desc: '首列为行、第二个分类列为列，数值列求和' },
  { id: 'table_derived', name: '表格 · 派生列', file: 'templates/table_derived.py', kind: 'table', desc: '透传原列并追加「较上行变化」派生列' },
  { id: 'table_blank', name: '表格 · 透传骨架', file: 'templates/table_blank.py', kind: 'table', desc: '最小骨架：读入数据并原样输出 table JSON' },
];

/** 新建空白脚本时的起始内容（默认空白，仅注释提示；勾选内置数据表时由调用方追加变量注释）。 */
export const BLANK_SCRIPT = `# 活板脚本 · 空白模板
# 环境变量：HUOBAN_OUTPUT 为产物路径（必写）；HUOBAN_INPUT 为外部数据缓存 JSON
# 示例（文本块）：json.dump({"text": "内容"}, open(os.environ["HUOBAN_OUTPUT"], "w", encoding="utf-8"))
`;

let templatesCache = null;
let loadingPromise = null;

/** 加载全部模板正文（带缓存；失败可重试）。 */
export async function ensureTemplates() {
  if (templatesCache) return templatesCache;
  if (!loadingPromise) {
    loadingPromise = (async () => {
      const out = [];
      for (const meta of TEMPLATE_META) {
        const url = new URL(`./${meta.file}`, import.meta.url);
        const res = await fetch(url);
        if (!res.ok) throw new Error(`模板加载失败：${meta.file}（HTTP ${res.status}）`);
        out.push({ ...meta, code: await res.text() });
      }
      templatesCache = out;
      return out;
    })();
    loadingPromise.catch(() => { loadingPromise = null; });
  }
  return loadingPromise;
}

/** 在 scripts/ 下找一个不冲突的文件名：scripts/<base>.py、<base>_2.py … */
export function uniqueScriptName(doc, base) {
  const extras = doc?.extras || {};
  const clean = String(base || 'script').replace(/[^\w\-]+/g, '_') || 'script';
  let name = `scripts/${clean}.py`;
  let i = 2;
  while (extras[name] !== undefined) {
    name = `scripts/${clean}_${i}.py`;
    i++;
  }
  return name;
}
