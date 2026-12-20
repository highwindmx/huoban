// U7a：参考文献库、引用标记与 GB/T 7714 顺序编码制格式器（纯函数 + DOM 绘制辅助）。
// 数据模型：doc.references = { schema: 'huoban-refs-1', style: 'gb-t-7714-2015-numeric', source, items: [CSL-JSON...] }
// 引用语法：[@key] / [@a; @b] / [@key, p. 12]；原文保留在 content 中，展示时编译。
// 编号规则：按「页序 → 页内块顺序 → 块内文本出现顺序」首次出现顺序编号 1..N；缺失键显示 [?key]。
// 无 references.json 的旧文档：compile 原样返回，refs 块沿用 content.items（v0.0.1 行为）。

export const REFS_SCHEMA = 'huoban-refs-1';
export const DEFAULT_STYLE = 'gb-t-7714-2015-numeric';

const CITE_RE = /\[(@[^\[\]]+)\]/g;
const CJK_RE = /[\u4e00-\u9fff]/;
// 可写引用的字段：文本块 / 图题 / 页眉 / 页脚 / 表格 title（refs 块与图表脚本不解析）
const CITE_FIELDS = { text: ['text'], caption: ['text'], header: ['text'], footer: ['text'], table: ['title'] };

const TYPE_MARK = {
  'article-journal': 'J', 'article-magazine': 'J', 'article-newspaper': 'N',
  book: 'M', chapter: 'M', 'paper-conference': 'C', thesis: 'D', report: 'R',
  webpage: 'EB/OL', 'post-weblog': 'EB/OL', preprint: 'EB/OL',
};

/** 引用键：优先 citation-key，再退回 id。 */
export function refKey(item) {
  if (!item || typeof item !== 'object') return '';
  const k = item['citation-key'] ?? item.id ?? '';
  return String(k ?? '').trim();
}

/** 文档是否携带参考文献库（存在 references.json 即视为有库，即使 items 为空）。 */
export function hasReferenceLibrary(doc) {
  return !!(doc && doc.references && typeof doc.references === 'object' && Array.isArray(doc.references.items));
}

export function normalizeReferences(refs) {
  const r = refs && typeof refs === 'object' ? refs : {};
  return {
    schema: r.schema || REFS_SCHEMA,
    style: r.style || DEFAULT_STYLE,
    source: r.source && typeof r.source === 'object' ? r.source : null,
    items: Array.isArray(r.items) ? r.items.filter((x) => x && typeof x === 'object') : [],
  };
}

/** 解析 Better BibTeX 导出的 CSL-JSON 文本。返回 { ok, items, errors:[{index,message}], total }。 */
export function parseCslJson(text) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!raw) return { ok: false, items: [], errors: [{ index: 0, message: '文件为空' }], total: 0 };
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return { ok: false, items: [], errors: [{ index: 0, message: `不是合法 JSON：${e?.message || e}` }], total: 0 };
  }
  let arr;
  if (Array.isArray(data)) arr = data;
  else if (data && Array.isArray(data.items)) arr = data.items;
  else return { ok: false, items: [], errors: [{ index: 0, message: '顶层必须是 CSL-JSON 数组（Better BibTeX 的「CSL JSON」导出）' }], total: 0 };

  const items = [];
  const errors = [];
  const seen = new Set();
  arr.forEach((it, i) => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) {
      errors.push({ index: i + 1, message: `第 ${i + 1} 条不是对象` });
      return;
    }
    const key = refKey(it);
    if (!key) {
      errors.push({ index: i + 1, message: `第 ${i + 1} 条缺少 id / citation-key` });
      return;
    }
    if (!String(it.title ?? '').trim()) {
      errors.push({ index: i + 1, message: `第 ${i + 1} 条（${key}）缺少 title` });
      return;
    }
    if (seen.has(key)) {
      errors.push({ index: i + 1, message: `第 ${i + 1} 条引用键重复：${key}` });
      return;
    }
    seen.add(key);
    items.push(it);
  });
  if (errors.length) return { ok: false, items: [], errors, total: arr.length };
  return { ok: true, items, errors: [], total: arr.length };
}

/** 同步合并：按引用键 upsert；新库中已删但旧库仍被正文引用的条目保留（被引优先）。 */
export function mergeReferenceItems(oldItems, newItems, citedKeys) {
  const out = [];
  const seen = new Set();
  for (const it of Array.isArray(newItems) ? newItems : []) {
    const k = refKey(it);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(it);
  }
  const cited = citedKeys instanceof Set ? citedKeys : new Set(citedKeys || []);
  for (const it of Array.isArray(oldItems) ? oldItems : []) {
    const k = refKey(it);
    if (!k || seen.has(k) || !cited.has(k)) continue;
    seen.add(k);
    out.push(it);
  }
  return out;
}

/** GB/T 7714 文献类型标识。 */
export function typeMark(item) {
  const t = String(item?.type || '').trim();
  return TYPE_MARK[t] || 'Z';
}

/** 列表用类型徽标：J/M/C/D/R/EB/Z。 */
export function typeBadge(item) {
  const t = String(item?.type || '').trim();
  if (t === 'article-journal' || t === 'article-magazine') return 'J';
  if (t === 'book' || t === 'chapter') return 'M';
  if (t === 'paper-conference') return 'C';
  if (t === 'thesis') return 'D';
  if (t === 'report') return 'R';
  if (t === 'webpage' || t === 'post-weblog' || t === 'preprint') return 'EB';
  return 'Z';
}

function initialsOf(given) {
  return String(given || '').trim().split(/[\s.\-]+/).filter(Boolean).map((w) => w[0].toUpperCase()).join(' ');
}

function formatOneAuthor(a) {
  if (!a) return '';
  if (typeof a === 'string') return a.trim();
  if (a.literal) return String(a.literal).trim();
  const family = String(a.family ?? '').trim();
  const given = String(a.given ?? '').trim();
  if (!family && !given) return '';
  if (!family) return given;
  if (!given) return CJK_RE.test(family) ? family : family.toUpperCase();
  if (CJK_RE.test(family) || CJK_RE.test(given)) return family + given;
  const ini = initialsOf(given);
  return ini ? `${family.toUpperCase()} ${ini}` : family.toUpperCase();
}

/** 作者：≤3 人全列，>3 人前 3 + 「, 等」；英文「SMITH J」形式，中文连写。 */
export function formatAuthors(item) {
  const authors = Array.isArray(item?.author) && item.author.length
    ? item.author
    : (Array.isArray(item?.editor) ? item.editor : []);
  const names = authors.map(formatOneAuthor).filter(Boolean);
  if (!names.length) return '';
  if (names.length > 3) return `${names.slice(0, 3).join(', ')}, 等`;
  return names.join(', ');
}

function dateParts(item) {
  const dp = item?.issued?.['date-parts'];
  if (Array.isArray(dp) && Array.isArray(dp[0]) && dp[0].length) return dp[0];
  if (Array.isArray(dp) && dp.length && typeof dp[0] === 'number') return dp;
  return null;
}

function yearOf(item) {
  const dp = dateParts(item);
  if (dp && dp[0] !== undefined && dp[0] !== null && dp[0] !== '') return String(dp[0]);
  const lit = item?.issued?.literal || item?.issued?.raw || (typeof item?.issued === 'string' ? item.issued : '');
  const m = /(\d{4})/.exec(String(lit || ''));
  return m ? m[1] : '';
}

function partsToIso(dp) {
  if (!Array.isArray(dp) || !dp.length) return '';
  return dp.map((n, i) => (i === 0 ? String(n) : String(n).padStart(2, '0'))).join('-');
}

function isoDate(item, key) {
  const dp = item?.[key]?.['date-parts'];
  if (!Array.isArray(dp) || !dp.length) return '';
  return partsToIso(Array.isArray(dp[0]) ? dp[0] : dp);
}

function placePublisher(item) {
  const place = String(item?.['publisher-place'] || '').trim();
  const pub = String(item?.publisher || '').trim();
  if (place && pub) return `${place}: ${pub}`;
  return pub || place;
}

function withDot(s) {
  const t = String(s || '').trim();
  if (!t) return '';
  return /[.。]$/.test(t) ? t : `${t}.`;
}

function segs(parts, sep = '. ') {
  return parts.map((s) => String(s || '').trim()).filter(Boolean).join(sep);
}

/** 单条文献 → GB/T 7714 顺序编码制条目（不含 [n] 序号前缀）。 */
export function formatEntry(item) {
  if (!item || typeof item !== 'object') return '';
  const type = String(item.type || '').trim();
  const authors = formatAuthors(item);
  const title = String(item.title || '').trim();
  const year = yearOf(item);
  const head = `${authors ? `${authors}. ` : ''}${title}[${typeMark(item)}]`;

  if (type === 'article-journal' || type === 'article-magazine' || type === 'article-newspaper') {
    const journal = String(item['container-title'] || '').trim();
    const vol = String(item.volume ?? '').trim();
    const issue = String(item.issue ?? '').trim();
    const page = String(item.page ?? '').trim();
    const vi = vol ? (issue ? `${vol}(${issue})` : vol) : (issue ? `(${issue})` : '');
    let yv = year;
    if (vi) yv += (yv ? ', ' : '') + vi;
    if (page) yv += (yv ? ': ' : '') + page;
    const src = [journal, yv].filter(Boolean).join(', ');
    return withDot(segs([head, src]));
  }

  if (type === 'book') {
    const src = [placePublisher(item), year].filter(Boolean).join(', ');
    return withDot(segs([head, src]));
  }

  if (type === 'chapter' || type === 'paper-conference') {
    const container = String(item['container-title'] || item['event-title'] || item.event || '').trim();
    const editor = type === 'chapter' ? formatAuthors({ author: item.editor }) : '';
    const pub = placePublisher(item);
    let tail = [pub, year].filter(Boolean).join(', ');
    const page = String(item.page ?? '').trim();
    if (page) tail += (tail ? ': ' : '') + page;
    const body = container || editor
      ? `${head}//${editor ? `${editor}. ` : ''}${container}`
      : head;
    return withDot(segs([body, tail]));
  }

  if (type === 'thesis') {
    const city = String(item['publisher-place'] || '').trim();
    const school = String(item.publisher || item.school || item.university || '').trim();
    const src = [city && school ? `${city}: ${school}` : (school || city), year].filter(Boolean).join(', ');
    return withDot(segs([head, src]));
  }

  if (type === 'report') {
    const src = [placePublisher(item), year].filter(Boolean).join(', ');
    return withDot(segs([head, src]));
  }

  if (type === 'webpage' || type === 'post-weblog') {
    const updated = isoDate(item, 'issued');
    const accessed = isoDate(item, 'accessed');
    let dates = '';
    if (updated) dates += `(${updated})`;
    if (accessed) dates += `[${accessed}]`;
    const url = String(item.URL || item.url || '').trim();
    const src = segs([dates, url]);
    return withDot(segs([head, src]));
  }

  if (type === 'preprint') {
    const platform = String(item.publisher || item.archive || item.repository || '').trim();
    const src = [platform, year].filter(Boolean).join(', ');
    const doi = String(item.DOI || '').trim();
    return withDot(segs([head, src, doi]));
  }

  // 其他类型：通用 [Z] + 出版者/年 + DOI
  const src = [placePublisher(item), year].filter(Boolean).join(', ');
  const doi = String(item.DOI || '').trim();
  return withDot(segs([head, src, doi]));
}

/** 带序号前缀的格式化条目（复制/报告用）。 */
export function formatEntryNumbered(item, num) {
  const n = Number(num) > 0 ? Number(num) : 0;
  const body = formatEntry(item);
  return n ? `[${n}] ${body}` : body;
}

/** 解析单段引用内容「@key, p. 12」→ { key, locator }；不合法返回 null。 */
export function parseCitePiece(seg) {
  const s = String(seg || '').trim();
  if (!s.startsWith('@')) return null;
  const body = s.slice(1);
  const comma = body.indexOf(',');
  const key = (comma >= 0 ? body.slice(0, comma) : body).trim();
  const locator = comma >= 0 ? body.slice(comma + 1).trim() : '';
  if (!key || /[\s;@[\]]/.test(key)) return null;
  return { key, locator };
}

export function parseCiteContent(inner) {
  const segsIn = String(inner || '').split(';').map(parseCitePiece);
  if (!segsIn.length || segsIn.some((x) => !x)) return null;
  return segsIn;
}

/** 全文档引用索引：编号表、被引条目顺序表、缺失引用位置、被引次数。 */
export function buildCitationIndex(doc) {
  const active = hasReferenceLibrary(doc);
  const items = active ? doc.references.items.filter((x) => refKey(x)) : [];
  const byKey = new Map();
  for (const it of items) {
    const k = refKey(it);
    if (!byKey.has(k)) byKey.set(k, it);
  }
  const order = Object.create(null);
  const list = [];
  const missing = [];
  const occurrences = [];
  let next = 0;
  if (active) {
    const slides = doc?.content?.slides || [];
    slides.forEach((slide, pageIdx) => {
      for (const b of slide.blocks || []) {
        const fields = CITE_FIELDS[b.type];
        if (!fields) continue;
        for (const f of fields) {
          const raw = String(b.content?.[f] ?? '');
          CITE_RE.lastIndex = 0;
          let m;
          while ((m = CITE_RE.exec(raw))) {
            const pieces = parseCiteContent(m[1]);
            if (!pieces) continue;
            for (const piece of pieces) {
              const item = byKey.get(piece.key);
              occurrences.push({
                key: piece.key, locator: piece.locator, page: pageIdx + 1,
                blockId: b.id, blockType: b.type, found: !!item,
              });
              if (item) {
                if (!order[piece.key]) {
                  next += 1;
                  order[piece.key] = next;
                  list.push({ key: piece.key, num: next, item });
                }
              } else {
                missing.push({ key: piece.key, page: pageIdx + 1, blockId: b.id, blockType: b.type });
              }
            }
          }
        }
      }
    });
  }
  const citedCount = {};
  for (const o of occurrences) if (o.found) citedCount[o.key] = (citedCount[o.key] || 0) + 1;
  return { active, librarySize: items.length, order, list, missing, occurrences, citedCount, byKey };
}

/** 文本 → 分段 [{type:'text'|'sup'|'missing', text}]；无库时原样返回单个 text 段。 */
export function compileCitations(rawText, index) {
  const text = String(rawText ?? '');
  if (!index || !index.active) return [{ type: 'text', text }];
  const parts = [];
  let last = 0;
  CITE_RE.lastIndex = 0;
  let m;
  while ((m = CITE_RE.exec(text))) {
    if (m.index > last) parts.push({ type: 'text', text: text.slice(last, m.index) });
    const pieces = parseCiteContent(m[1]);
    if (!pieces) {
      parts.push({ type: 'text', text: m[0] });
    } else {
      const missingPieces = pieces.filter((p) => !index.order[p.key]);
      if (missingPieces.length) {
        const label = missingPieces.map((p) => `?${p.key}`).join('; ');
        parts.push({ type: 'missing', text: `[${label}]` });
      } else {
        const hasLocator = pieces.some((p) => p.locator);
        const body = pieces.map((p) => `${index.order[p.key]}${p.locator ? `, ${p.locator}` : ''}`).join(hasLocator ? '; ' : ',');
        parts.push({ type: 'sup', text: `[${body}]` });
      }
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ type: 'text', text: text.slice(last) });
  return parts;
}

export function compilePlain(rawText, index) {
  return compileCitations(rawText, index).map((p) => p.text).join('');
}

/** 把编译结果画进元素：普通文本节点 + <sup class="hb-cite"> + 缺失 <span class="hb-cite-missing">。 */
export function paintCites(el, rawText, index) {
  if (!el) return [];
  const parts = compileCitations(rawText, index);
  el.replaceChildren(...parts.map((p) => {
    if (p.type === 'sup') {
      const s = document.createElement('sup');
      s.className = 'hb-cite';
      s.textContent = p.text;
      return s;
    }
    if (p.type === 'missing') {
      const s = document.createElement('span');
      s.className = 'hb-cite-missing';
      s.textContent = p.text;
      s.title = '库中缺少该引用键（见「文献」窗格缺失列表）';
      return s;
    }
    return document.createTextNode(p.text);
  }));
  return parts;
}

/** refs 块条目：auto 模式（有库且非 manual）列出被引条目或全部；否则沿用手动 items。 */
export function resolveRefsItems(block, doc, index) {
  const c = block?.content || {};
  if (c.mode !== 'manual' && hasReferenceLibrary(doc)) {
    if (c.all === true) {
      return doc.references.items.filter((x) => refKey(x)).map((it, i) => ({ key: refKey(it), num: i + 1, text: formatEntry(it) }));
    }
    const idx = index || buildCitationIndex(doc);
    return idx.list.map((x) => ({ key: x.key, num: x.num, text: formatEntry(x.item) }));
  }
  const items = Array.isArray(c.items) ? c.items : [];
  return items.map((t, i) => ({ key: '', num: i + 1, text: String(t ?? '') }));
}

/** 列表行副标题：第一作者 + 年份（如「Smith 2020」）。 */
export function authorYear(item) {
  const authors = Array.isArray(item?.author) ? item.author : [];
  let first = '';
  const a = authors[0];
  if (a) {
    if (typeof a === 'string') first = a.trim();
    else if (a.literal) first = String(a.literal).trim();
    else if (a.family) {
      const family = String(a.family).trim();
      const given = String(a.given || '').trim();
      first = CJK_RE.test(family + given) ? family + given : `${family.toUpperCase()}${authors.length > 1 ? ' 等' : ''}`;
    }
  }
  const year = yearOf(item);
  return [first, year].filter(Boolean).join(' ');
}

/** 搜索：按空白拆词，全部命中标题/作者/引用键/年份/刊名/DOI 才保留。 */
export function searchItems(items, query) {
  const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return items.slice();
  return items.filter((it) => {
    const authors = (Array.isArray(it.author) ? it.author : [])
      .map((a) => (typeof a === 'string' ? a : `${a.literal || ''} ${a.family || ''} ${a.given || ''}`)).join(' ');
    const hay = [
      refKey(it), it.title, authors, yearOf(it), it['container-title'], it.DOI, it.type, typeMark(it),
    ].map((x) => String(x ?? '')).join(' ').toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

/** 收集全文引用键（含缺失键），用于同步时保留「新库已删但仍被引」的旧条目。 */
export function collectCitedKeys(doc) {
  const idx = buildCitationIndex(doc);
  return new Set(idx.occurrences.map((o) => o.key));
}
