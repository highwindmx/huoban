// 公式化标注 DSL：tokenizer + Pratt parser + 求值器（P5）。
// 设计原则见 docs/活板-技术设计-V2.md §5.2/5.3：
//   - 受限表达式（无赋值/下标/属性/Lambda），无副作用
//   - 自研解析器，绝不使用 eval / new Function
//   - 内置函数白名单；未知标识符 / 未授权函数在求值时报错（由调用方标记规则异常）

export class DslError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DslError';
  }
}

const KEYWORDS = new Set(['and', 'or', 'not']);
const FUNC_WHITELIST = new Set([
  'abs', 'min', 'max', 'round', 'clamp', 'pct', 'len', 'coalesce',
]);
// 聚合函数：当唯一参数是「数据集列名」时，对整列求值（如 y == max(y)）
const AGG_FUNCS = new Set(['max', 'min', 'avg', 'sum']);

// ---------- tokenizer ----------

function tokenize(src) {
  const tokens = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }

    // 数字
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i;
      let dots = 0;
      while (j < n && /[0-9.]/.test(src[j])) {
        if (src[j] === '.') dots++;
        j++;
      }
      const raw = src.slice(i, j);
      const num = Number(raw);
      if (!Number.isFinite(num) || dots > 1) throw new DslError(`非法数字: ${raw}`);
      tokens.push({ type: 'num', value: num });
      i = j;
      continue;
    }

    // 字符串（单/双引号，支持 \ 转义）
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let s = '';
      while (j < n && src[j] !== quote) {
        if (src[j] === '\\' && j + 1 < n) { s += src[j + 1]; j += 2; continue; }
        s += src[j];
        j++;
      }
      if (j >= n) throw new DslError('字符串未闭合');
      tokens.push({ type: 'str', value: s });
      i = j + 1;
      continue;
    }

    // 标识符 / 关键字（允许中文列名）
    if (/[A-Za-z_\u4e00-\u9fa5]/.test(ch)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_\u4e00-\u9fa5]/.test(src[j])) j++;
      const word = src.slice(i, j);
      tokens.push(KEYWORDS.has(word) ? { type: 'kw', value: word } : { type: 'ident', value: word });
      i = j;
      continue;
    }

    // 双字符运算符
    const two = src.slice(i, i + 2);
    if (['>=', '<=', '==', '!='].includes(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/(),<>'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    throw new DslError(`无法识别的字符: ${ch}`);
  }
  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

// ---------- Pratt parser ----------

const CMP_OPS = new Set(['>', '<', '>=', '<=', '==', '!=']);

function makeParser(tokens) {
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function expectOp(v) {
    const t = next();
    if (t.type !== 'op' || t.value !== v) {
      throw new DslError(`缺少 '${v}'（遇到 ${t.value || t.type}）`);
    }
  }

  function parseOr() {
    let left = parseAnd();
    while (peek().type === 'kw' && peek().value === 'or') {
      next();
      left = { type: 'bin', op: 'or', left, right: parseAnd() };
    }
    return left;
  }

  function parseAnd() {
    let left = parseCmp();
    while (peek().type === 'kw' && peek().value === 'and') {
      next();
      left = { type: 'bin', op: 'and', left, right: parseCmp() };
    }
    return left;
  }

  function parseCmp() {
    let left = parseAdd();
    const t = peek();
    if (t.type === 'op' && CMP_OPS.has(t.value)) {
      next();
      left = { type: 'bin', op: t.value, left, right: parseAdd() };
    }
    return left;
  }

  function parseAdd() {
    let left = parseMul();
    while (peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = next().value;
      left = { type: 'bin', op, left, right: parseMul() };
    }
    return left;
  }

  function parseMul() {
    let left = parseUnary();
    while (peek().type === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = next().value;
      left = { type: 'bin', op, left, right: parseUnary() };
    }
    return left;
  }

  function parseUnary() {
    const t = peek();
    if (t.type === 'op' && t.value === '-') {
      next();
      return { type: 'un', op: '-', operand: parseUnary() };
    }
    if (t.type === 'kw' && t.value === 'not') {
      next();
      return { type: 'un', op: 'not', operand: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const t = next();
    if (t.type === 'num' || t.type === 'str') return { type: 'lit', value: t.value };
    if (t.type === 'ident') {
      if (peek().type === 'op' && peek().value === '(') {
        next();
        const args = [];
        if (!(peek().type === 'op' && peek().value === ')')) {
          args.push(parseOr());
          while (peek().type === 'op' && peek().value === ',') {
            next();
            args.push(parseOr());
          }
        }
        expectOp(')');
        return { type: 'call', name: t.value, args };
      }
      return { type: 'ident', name: t.value };
    }
    if (t.type === 'op' && t.value === '(') {
      const inner = parseOr();
      expectOp(')');
      return inner;
    }
    throw new DslError(`意外的记号: ${t.value || t.type}`);
  }

  return {
    parse: parseOr,
    atEnd: () => peek().type === 'eof',
    peekValue: () => peek().value || peek().type,
  };
}

/** 解析表达式源码为 AST；语法错误抛 DslError。 */
export function parse(source) {
  const src = String(source ?? '').trim();
  if (!src) throw new DslError('表达式为空');
  const tokens = tokenize(src);
  const p = makeParser(tokens);
  const ast = p.parse();
  if (!p.atEnd()) throw new DslError(`多余的内容: ${p.peekValue()}`);
  return ast;
}

// ---------- 求值 ----------

function coerce(v) {
  if (typeof v === 'string') {
    const s = v.trim();
    if (s !== '' && Number.isFinite(Number(s))) return Number(s);
  }
  return v;
}

function toNum(v, where) {
  const n = typeof v === 'number' ? v : Number(coerce(v));
  if (Number.isNaN(n)) throw new DslError(`${where} 不是数值: ${String(v)}`);
  return n;
}

function truthy(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v.length > 0;
  return Boolean(v);
}

/** 对数据集某一列做聚合（仅数值项参与）。 */
function aggregate(name, col, dataset) {
  const vals = [];
  for (const row of dataset) {
    if (!row || !Object.prototype.hasOwnProperty.call(row, col)) continue;
    const v = coerce(row[col]);
    if (typeof v === 'number' && Number.isFinite(v)) vals.push(v);
  }
  if (!vals.length) throw new DslError(`列 ${col} 无可用数值`);
  switch (name) {
    case 'max': return Math.max(...vals);
    case 'min': return Math.min(...vals);
    case 'avg': return vals.reduce((a, b) => a + b, 0) / vals.length;
    case 'sum': return vals.reduce((a, b) => a + b, 0);
    default: throw new DslError(`未知聚合: ${name}`);
  }
}

function evalCall(node, ctx) {
  const name = node.name;
  if (!FUNC_WHITELIST.has(name) && !AGG_FUNCS.has(name)) {
    throw new DslError(`未授权函数: ${name}`);
  }
  if (AGG_FUNCS.has(name) && node.args.length === 1 && node.args[0].type === 'ident'
      && Array.isArray(ctx.dataset)) {
    return aggregate(name, node.args[0].name, ctx.dataset);
  }
  const args = node.args.map((a) => evalNode(a, ctx));
  switch (name) {
    case 'abs':
      return Math.abs(toNum(args[0], 'abs'));
    case 'min':
    case 'max': {
      if (!args.length) throw new DslError(`${name} 至少需要一个参数`);
      const nums = args.map((a) => toNum(a, name));
      return name === 'min' ? Math.min(...nums) : Math.max(...nums);
    }
    case 'round': {
      const digits = args.length > 1 ? toNum(args[1], 'round') : 0;
      const f = 10 ** digits;
      return Math.round(toNum(args[0], 'round') * f) / f;
    }
    case 'clamp': {
      const x = toNum(args[0], 'clamp');
      return Math.min(toNum(args[2], 'clamp'), Math.max(toNum(args[1], 'clamp'), x));
    }
    case 'pct': {
      // pct(x): x 在数据集度量列中的分位（0–1）
      // pct(x, p): 数据集度量列的第 p 分位值（p 取 0–1）
      const ds = Array.isArray(ctx.dataset) ? ctx.dataset : [];
      const col = ctx.metricColumn || 'y';
      const vals = ds.map((r) => coerce(r[col])).filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
      if (!vals.length) throw new DslError('pct 需要数值数据集');
      if (args.length > 1) {
        const p = toNum(args[1], 'pct');
        if (p < 0 || p > 1) throw new DslError('pct 第二参数应在 0–1');
        const idx = Math.min(vals.length - 1, Math.max(0, Math.round(p * (vals.length - 1))));
        return vals[idx];
      }
      const x = toNum(args[0], 'pct');
      const below = vals.filter((v) => v <= x).length;
      return below / vals.length;
    }
    case 'len': {
      const v = args[0];
      if (v == null) return 0;
      if (typeof v === 'string' || Array.isArray(v)) return v.length;
      return 1;
    }
    case 'coalesce': {
      for (const a of args) {
        if (a !== null && a !== undefined && !(typeof a === 'number' && Number.isNaN(a))) return a;
      }
      return null;
    }
    default:
      throw new DslError(`未授权函数: ${name}`);
  }
}

export function evalNode(node, ctx = {}) {
  switch (node.type) {
    case 'lit':
      return node.value;
    case 'ident': {
      const row = ctx.row || {};
      if (Object.prototype.hasOwnProperty.call(row, node.name)) return coerce(row[node.name]);
      if (Array.isArray(ctx.dataset)) {
        // 允许在表达式里直接引用数据集聚合常量（如 count / n）
        if (node.name === 'count' || node.name === 'n') return ctx.dataset.length;
      }
      throw new DslError(`未知标识符: ${node.name}`);
    }
    case 'un': {
      const v = evalNode(node.operand, ctx);
      return node.op === '-' ? -toNum(v, '-') : !truthy(v);
    }
    case 'bin': {
      const op = node.op;
      if (op === 'and') return truthy(evalNode(node.left, ctx)) && truthy(evalNode(node.right, ctx));
      if (op === 'or') return truthy(evalNode(node.left, ctx)) || truthy(evalNode(node.right, ctx));
      const a = evalNode(node.left, ctx);
      const b = evalNode(node.right, ctx);
      switch (op) {
        case '+': return toNum(a, '+') + toNum(b, '+');
        case '-': return toNum(a, '-') - toNum(b, '-');
        case '*': return toNum(a, '*') * toNum(b, '*');
        case '/': {
          const d = toNum(b, '/');
          if (d === 0) throw new DslError('除数为 0');
          return toNum(a, '/') / d;
        }
        case '>': return toNum(a, '>') > toNum(b, '>');
        case '<': return toNum(a, '<') < toNum(b, '<');
        case '>=': return toNum(a, '>=') >= toNum(b, '>=');
        case '<=': return toNum(a, '<=') <= toNum(b, '<=');
        case '==': return looseEq(a, b);
        case '!=': return !looseEq(a, b);
        default: throw new DslError(`未知运算符: ${op}`);
      }
    }
    case 'call':
      return evalCall(node, ctx);
    default:
      throw new DslError(`未知节点: ${node.type}`);
  }
}

function looseEq(a, b) {
  const na = typeof a === 'string' && a.trim() !== '' ? Number(a) : a;
  const nb = typeof b === 'string' && b.trim() !== '' ? Number(b) : b;
  if (typeof na === 'number' && typeof nb === 'number' && Number.isFinite(na) && Number.isFinite(nb)) {
    return na === nb;
  }
  return a === b;
}

/** 解析并求值为布尔（规则 when 用）。 */
export function testExpression(source, ctx = {}) {
  const ast = parse(source);
  return truthy(evalNode(ast, ctx));
}

export const FUNCTIONS = Array.from(new Set([...FUNC_WHITELIST, ...AGG_FUNCS]));
