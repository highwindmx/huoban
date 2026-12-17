// P6 版式件纯函数断言（无依赖，node tools/test_layout.mjs 运行）。
import { compileTemplate } from '../ui/render/blocks/layout-common.js';
import { captionOrdinal } from '../ui/render/blocks/caption.js';

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  const ok = Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  [PASS] ${name}`); }
  else { fail++; console.log(`  [FAIL] ${name}: 期望 ${JSON.stringify(expected)}, 实际 ${JSON.stringify(actual)}`); }
}

console.log('=== 占位符编译 compileTemplate ===');
const ctx = {
  pageIndex: 2,
  total: 5,
  doc: { manifest: { title: '销售周报' }, content: { slides: [1, 2, 3, 4, 5] } },
};
check('{page} → 3（1 起）', compileTemplate('第 {page} 页', ctx), '第 3 页');
check('{total} → 5', compileTemplate('/ {total}', ctx), '/ 5');
check('{title}', compileTemplate('{title} · 周报', ctx), '销售周报 · 周报');
check('同串多次替换', compileTemplate('{page}/{total} 第{page}页', ctx), '3/5 第3页');
check('无占位符原样', compileTemplate('内部资料', ctx), '内部资料');
check('null 输入 → 空串', compileTemplate(null, ctx), '');
check('未知占位符保留', compileTemplate('{foo} x', ctx), '{foo} x');
check('缺 title 时为空', compileTemplate('[{title}]', { pageIndex: 0, total: 1 }), '[]');
check('首页页码', compileTemplate('{page}', { pageIndex: 0 }), '1');
check('缺 total 回落 slides 长度', compileTemplate('{total}', {
  pageIndex: 0, doc: { manifest: { title: 'T' }, content: { slides: [1, 2] } },
}), '2');
check('缺省上下文 → 1/1', compileTemplate('{page}/{total}', {}), '1/1');

console.log('=== 图题页内编号 captionOrdinal ===');
const cap = (id, extra) => ({ id, type: 'caption', content: { text: id, ...extra } });
const slide = {
  blocks: [
    cap('a', { prefix: '图', number: true }),
    cap('b', { prefix: '图', number: true }),
    cap('t', { prefix: '表', number: true }),
    cap('off', { prefix: '图', number: false }),
    cap('none', { prefix: '' }),
    cap('a2', { prefix: '图', number: true }),
    { id: 'x', type: 'text', content: { text: 'no' } },
  ],
};
const blk = (id) => slide.blocks.find((b) => b.id === id);
check('图 第 1 个', captionOrdinal(slide, blk('a')), 1);
check('图 第 2 个', captionOrdinal(slide, blk('b')), 2);
check('表独立编号从 1 起', captionOrdinal(slide, blk('t')), 1);
check('number=false 不编号不占号', captionOrdinal(slide, blk('off')), 0);
check('prefix 为空不编号', captionOrdinal(slide, blk('none')), 0);
check('第 3 个图（跳过不编号的）', captionOrdinal(slide, blk('a2')), 3);
check('非 caption 返回 0', captionOrdinal(slide, blk('x')), 0);
const solo = cap('q', {});
check('缺省 prefix 视为「图」', captionOrdinal({ blocks: [solo] }, solo), 1);
check('不在本页的块返回 0', captionOrdinal(slide, cap('ghost', {})), 0);
check('空 page 安全', captionOrdinal(null, blk('a')), 0);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
