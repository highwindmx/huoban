// U2 文档级撤销 / 重做：快照式命令栈（最多 100 步，另存为/打开/新建清空）。
// 快照不含 extras 的深层拷贝：extras 里是图片/图表/缓存字节，体积大且数组不被原地修改；
// 只浅拷贝键值映射，撤销/重做时按「快照键覆盖当前键」合并，避免重做后丢新增资产。
// 文档主体（manifest/content/annotations/sources/layout）用 JSON 克隆，忽略 extras 比较签名。

const MAX_DEFAULT = 100;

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
  const limit = opts.limit || MAX_DEFAULT;
  const onChange = opts.onChange || (() => {});
  const undoStack = [];
  const redoStack = [];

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
    undoStack.push({ label, snap: before });
    if (undoStack.length > limit) undoStack.shift();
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
    redoStack.push({ label: entry.label, snap: snapshot(docNow) });
    onChange();
    return { doc: restore(entry.snap, docNow), label: entry.label };
  }

  function redo(docNow) {
    if (!redoStack.length || !docNow) return null;
    const entry = redoStack.pop();
    undoStack.push({ label: entry.label, snap: snapshot(docNow) });
    onChange();
    return { doc: restore(entry.snap, docNow), label: entry.label };
  }

  function clear() {
    undoStack.length = 0;
    redoStack.length = 0;
    onChange();
  }

  return {
    signature,
    snapshot,
    record,
    undo,
    redo,
    clear,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    peekUndo: () => (undoStack.length ? undoStack[undoStack.length - 1].label : ''),
    peekRedo: () => (redoStack.length ? redoStack[redoStack.length - 1].label : ''),
    size: () => ({ undo: undoStack.length, redo: redoStack.length }),
  };
}
