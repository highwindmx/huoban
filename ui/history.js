// U2 文档级撤销 / 重做：快照式命令栈（最多 100 步，另存为/打开/新建清空）。
// 快照不含 extras 的深层拷贝：extras 里是图片/图表/缓存字节，体积大且数组不被原地修改；
// 只浅拷贝键值映射，撤销/重做时按「快照键覆盖当前键」合并，避免重做后丢新增资产。
// 文档主体（manifest/content/annotations/sources/layout）用 JSON 克隆，忽略 extras 比较签名。

const MAX_DEFAULT = 100;
const MIN_LIMIT = 20;
const MAX_LIMIT = 1000;
function clampLimit(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return MAX_DEFAULT;
  return Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, v));
}

function stripExtras(doc) {
  if (!doc) return null;
  const c = { ...doc };
  delete c.extras;
  return c;
}

function cloneJSON(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

export function createHistory(opts = {}) {
  let limit = clampLimit(opts.limit || MAX_DEFAULT);
  const onChange = opts.onChange || (() => {});
  const undoStack = [];
  const redoStack = [];
  const startedAt = Date.now();

  /** 文档签名（不含 extras）：用于判断是否有实际改动、以及是否回到上次保存点 */
  function signature(doc) {
    if (!doc) return '';
    return JSON.stringify(stripExtras(doc));
  }

  function snapshot(doc) {
    if (!doc) return null;
    const clean = cloneJSON(stripExtras(doc));
    return {
      doc: clean,
      extras: { ...(doc.extras || {}) },
      sig: JSON.stringify(clean),
    };
  }

  /** 记录一次变更：before 为变更前快照；若与 before 相同则不记录（不污染撤销栈） */
  function record(label, before, docNow) {
    if (!before || !docNow) return false;
    const sigNow = signature(docNow);
    if (sigNow === before.sig) return false;
    undoStack.push({ label, snap: before, ts: Date.now() });
    while (undoStack.length > limit) undoStack.shift();
    redoStack.length = 0;
    onChange();
    return true;
  }

  function restore(snap, liveDoc) {
    const doc = cloneJSON(snap.doc);
    // 合并 extras：当前新增的键保留，快照里改过的键用快照值（撤销刷新/替换图片可回退）
    doc.extras = { ...((liveDoc && liveDoc.extras) || {}), ...(snap.extras || {}) };
    return doc;
  }

  function undo(docNow) {
    if (!undoStack.length || !docNow) return null;
    const entry = undoStack.pop();
    redoStack.push({ label: entry.label, snap: snapshot(docNow), ts: Date.now() });
    onChange();
    return { doc: restore(entry.snap, docNow), label: entry.label };
  }

  function redo(docNow) {
    if (!redoStack.length || !docNow) return null;
    const entry = redoStack.pop();
    undoStack.push({ label: entry.label, snap: snapshot(docNow), ts: entry.ts || Date.now() });
    onChange();
    return { doc: restore(entry.snap, docNow), label: entry.label };
  }

  function clear() {
    undoStack.length = 0;
    redoStack.length = 0;
    onChange();
  }

  /**
   * 线性时间线：节点 index 0 = 初始状态；节点 k = 第 k 个操作执行后的状态。
   * 游标 = undoStack.length（当前已保留的操作数）。redo 区按时间正序摊平（栈顶是最早撤销的）。
   */
  function entries() {
    const U = undoStack.length;
    const R = redoStack.length;
    const out = [{ index: 0, label: '初始状态', state: true, ts: startedAt }];
    for (let i = 0; i < U; i++) out.push({ index: i + 1, label: undoStack[i].label, state: (i + 1) === U, ts: undoStack[i].ts || 0 });
    for (let k = 1; k <= R; k++) {
      const e = redoStack[R - k];
      out.push({ index: U + k, label: e.label, state: false, ts: e.ts || 0 });
    }
    return { items: out, cursor: U };
  }

  /** 跳转到第 target 个时间线节点（0=初始，cursor=当前，最大=最新）。返回 { doc, label } 或 null（无需移动）。 */
  function jumpTo(target, docNow) {
    if (!docNow) return null;
    const cur = undoStack.length;
    const max = undoStack.length + redoStack.length;
    const t = Math.max(0, Math.min(max, Number(target) | 0));
    let doc = docNow;
    let label = '';
    if (t < cur) {
      for (let i = 0; i < cur - t; i++) {
        const r = undo(doc);
        if (!r) break;
        doc = r.doc; label = r.label;
      }
    } else if (t > cur) {
      for (let i = 0; i < t - cur; i++) {
        const r = redo(doc);
        if (!r) break;
        doc = r.doc; label = r.label;
      }
    }
    return doc === docNow ? null : { doc, label };
  }

  function setLimit(n) {
    limit = clampLimit(n);
    while (undoStack.length > limit) undoStack.shift();
    onChange();
    return limit;
  }

  return {
    signature,
    snapshot,
    setLimit,
    getLimit: () => limit,
    record,
    undo,
    redo,
    clear,
    entries,
    jumpTo,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    peekUndo: () => (undoStack.length ? undoStack[undoStack.length - 1].label : ''),
    peekRedo: () => (redoStack.length ? redoStack[redoStack.length - 1].label : ''),
    size: () => ({ undo: undoStack.length, redo: redoStack.length }),
  };
}
