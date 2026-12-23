// 轻量行内公式渲染：支持常用 LaTeX 片段（\frac \sqrt ^ _ 希腊字母 / 运算符），
// 不引入 KaTeX 等外部依赖；无法识别的命令按原文显示，保证不丢内容。
// 仅用于 .hb 文档内的公式显示 / 编辑预览，text 字段始终保存纯文本镜像便于搜索。

const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};
const OPS = {
  times: '×', div: '÷', pm: '±', mp: '∓', le: '≤', ge: '≥', ne: '≠', approx: '≈', equiv: '≡',
  infty: '∞', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇', cdot: '·', ldots: '…',
  rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', in: '∈', notin: '∉', subset: '⊂', cup: '∪', cap: '∩',
};

/** 把 LaTeX 源码转成适合搜索/大纲的纯文本镜像。 */
export function formulaToPlain(src) {
  let s = String(src ?? '');
  s = s.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)');
  s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)');
  s = s.replace(/\\([A-Za-z]+)/g, (m, cmd) => GREEK[cmd] || OPS[cmd] || m);
  return s.replace(/[{}]/g, '').replace(/\\,/g, ' ').trim();
}

function parse(src) {
  const s = String(src ?? '');
  let i = 0;

  function atom() {
    if (i >= s.length) return null;
    const ch = s[i];
    if (ch === '{') {
      i++;
      const kids = seq(true);
      if (s[i] === '}') i++;
      return { type: 'group', kids };
    }
    if (ch === '\\') {
      i++;
      let cmd = '';
      while (i < s.length && /[A-Za-z]/.test(s[i])) cmd += s[i++];
      if (!cmd && i < s.length) cmd = s[i++];
      if (cmd === 'frac') {
        const a = atom(), b = atom();
        return { type: 'frac', a, b };
      }
      if (cmd === 'sqrt') { const rad = atom(); return { type: 'sqrt', kids: rad ? [rad] : [] }; }
      if (cmd === 'left' || cmd === 'right') return atom();
      if (GREEK[cmd] || OPS[cmd]) return { type: 'text', text: GREEK[cmd] || OPS[cmd] };
      return { type: 'text', text: cmd ? `\\${cmd}` : '\\' };
    }
    i++;
    return { type: 'text', text: ch };
  }

  function seq(stopAtBrace) {
    const out = [];
    let buf = '';
    const flush = () => { if (buf) { out.push({ type: 'text', text: buf }); buf = ''; } };
    while (i < s.length) {
      const ch = s[i];
      if (stopAtBrace && ch === '}') break;
      if (ch === '^' || ch === '_') {
        i++;
        flush();
        const a = atom();
        if (a) out.push({ type: ch === '^' ? 'sup' : 'sub', kids: [a] });
        continue;
      }
      if (ch === '{' || ch === '\\' || (stopAtBrace && ch === '}')) { flush(); out.push(atom()); continue; }
      if (ch === ' ' || ch === '~') { buf += ' '; i++; continue; }
      buf += ch;
      i++;
    }
    flush();
    return out;
  }

  return seq(false);
}

function appendNodes(host, nodes) {
  for (const n of nodes || []) {
    if (n.type === 'text') { host.appendChild(document.createTextNode(n.text)); continue; }
    const span = document.createElement('span');
    if (n.type === 'group') { appendNodes(span, n.kids); }
    else if (n.type === 'frac') {
      span.className = 'hb-formula-frac';
      const num = document.createElement('span'), den = document.createElement('span');
      appendNodes(num, n.a ? [n.a] : []);
      appendNodes(den, n.b ? [n.b] : []);
      span.appendChild(num); span.appendChild(den);
    } else if (n.type === 'sqrt') {
      span.className = 'hb-formula-sqrt';
      span.appendChild(document.createTextNode('√'));
      const rad = document.createElement('span');
      rad.className = 'hb-formula-rad';
      appendNodes(rad, n.kids);
      span.appendChild(rad);
    } else if (n.type === 'sup' || n.type === 'sub') {
      span.className = n.type === 'sup' ? 'hb-formula-sup' : 'hb-formula-sub';
      appendNodes(span, n.kids);
    }
    host.appendChild(span);
  }
}

/** 把公式源码渲染到指定容器（安全：全部走 DOM 节点，不拼 HTML）。 */
export function renderFormulaInto(host, src) {
  if (!host) return;
  host.replaceChildren();
  appendNodes(host, parse(src));
}

export function createFormulaEl(src) {
  const el = document.createElement('span');
  el.className = 'hb-formula';
  renderFormulaInto(el, src);
  return el;
}
