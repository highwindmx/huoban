// P5 标注 DSL 表达式求值断言表（无依赖，node tools/test_dsl.mjs 运行）。
import { parse, evalNode, testExpression, DslError, FUNCTIONS } from '../ui/dsl/parser.js';

const dataset = [
  { label: 'A', y: 42 },
  { label: 'B', y: 35 },
  { label: 'C', y: 58 },
  { label: 'D', y: 27 },
];
const baseCtx = { dataset, metricColumn: 'y' };

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  const ok = Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  [PASS] ${name}`); }
  else { fail++; console.log(`  [FAIL] ${name}: 期望 ${JSON.stringify(expected)}, 实际 ${JSON.stringify(actual)}`); }
}
function evalExpr(src, row = {}) {
  return evalNode(parse(src), { row, dataset, metricColumn: 'y' });
}
function throws(name, fn, match) {
  try {
    fn();
    fail++;
    console.log(`  [FAIL] ${name}: 未抛错`);
  } catch (e) {
    const ok = e instanceof DslError && (!match || e.message.includes(match));
    if (ok) { pass++; console.log(`  [PASS] ${name}`); }
    else { fail++; console.log(`  [FAIL] ${name}: 错误类型/消息不符: ${e.name}: ${e.message}`); }
  }
}

console.log('=== 算术与优先级 ===');
check('1 + 2 * 3', evalExpr('1 + 2 * 3'), 7);
check('(1 + 2) * 3', evalExpr('(1 + 2) * 3'), 9);
check('10 / 4', evalExpr('10 / 4'), 2.5);
check('-3 + 5', evalExpr('-3 + 5'), 2);
check('round(3.14159, 2)', evalExpr('round(3.14159, 2)'), 3.14);
check('abs(-7)', evalExpr('abs(-7)'), 7);
check('clamp(120, 0, 100)', evalExpr('clamp(120, 0, 100)'), 100);
check('min(3, 1, 2)', evalExpr('min(3, 1, 2)'), 1);
check('max(3, 1, 2)', evalExpr('max(3, 1, 2)'), 3);
check('coalesce(null_col, 5)', evalExpr('coalesce(missing, 5)', { missing: null }), 5);
check('len("abcd")', evalExpr('len("abcd")'), 4);

console.log('=== 比较与布尔 ===');
check('value > 50 (row)', evalExpr('value > 50', { value: 58 }), true);
check('value > 50 false', evalExpr('value > 50', { value: 42 }), false);
check('and', evalExpr('value > 30 and value < 50', { value: 42 }), true);
check('or', evalExpr('value < 10 or value == 42', { value: 42 }), true);
check('not', evalExpr('not (value > 50)', { value: 42 }), true);
check('字符串相等', evalExpr('label == "B"', { label: 'B' }), true);
check('字符串不等', evalExpr("label != 'A'", { label: 'B' }), true);
check('== 数值字符串宽松比较', evalExpr('y == "42"', { y: 42 }), true);

console.log('=== 聚合（数据集列） ===');
check('y == max(y)', evalExpr('y == max(y)', { y: 58 }), true);
check('y == max(y) false', evalExpr('y == max(y)', { y: 27 }), false);
check('y < avg(y)', evalExpr('y < avg(y)', { y: 27 }), true);
check('count >= 4', evalExpr('count >= 4', {}), true);
check('y > pct(y, 0.5)', evalExpr('y > pct(y, 0.5)', { y: 58 }), true);
check('pct(y) > 0.7', evalExpr('pct(y) > 0.7', { y: 58 }), true);

console.log('=== testExpression（规则 when 入口） ===');
check('when 真值', testExpression('y >= 50', { row: { y: 58 }, dataset, metricColumn: 'y' }), true);
check('when 假值', testExpression('y >= 50', { row: { y: 10 }, dataset, metricColumn: 'y' }), false);

console.log('=== 安全与错误处理 ===');
throws('未授权函数 eval', () => evalExpr('eval(1)'), '未授权函数');
throws('未授权函数 print', () => evalExpr('print(1)'), '未授权函数');
throws('未知标识符', () => evalExpr('foo + 1'), '未知标识符');
throws('除零', () => evalExpr('1 / 0'), '除数为 0');
throws('语法错误：缺右括号', () => parse('(1 + 2'), '缺少');
throws('语法错误：多余内容', () => parse('1 + 2 3'), '多余');
throws('字符串未闭合', () => parse('"abc'), '未闭合');
throws('空表达式', () => parse('   '), '为空');
throws('非法字符', () => parse('1 & 2'), '无法识别');
console.log(`可用函数白名单: ${FUNCTIONS.join(', ')}`);

console.log(`\n结论: ${fail === 0 ? 'PASS' : 'FAIL'} (${pass} 通过 / ${fail} 失败)`);
process.exit(fail === 0 ? 0 : 1);
