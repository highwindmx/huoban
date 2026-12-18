// U2 排列：对齐 / 分布 / 等宽等高（纯函数，直接改 block.rect）。
// 对齐基准由调用方给出：多选为选区包围框，单选为整张画布（0,0,1,1）。

export function unionRect(rects) {
  if (!rects.length) return { x: 0, y: 0, w: 1, h: 1 };
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const q of rects) {
    l = Math.min(l, q.x);
    t = Math.min(t, q.y);
    r = Math.max(r, q.x + q.w);
    b = Math.max(b, q.y + q.h);
  }
  return { x: l, y: t, w: r - l, h: b - t };
}

/** mode: left | hcenter | right | top | vcenter | bottom */
export function alignRects(blocks, mode, bounds) {
  for (const b of blocks) {
    const r = b.rect;
    if (mode === 'left') b.rect = { ...r, x: bounds.x };
    else if (mode === 'hcenter') b.rect = { ...r, x: bounds.x + (bounds.w - r.w) / 2 };
    else if (mode === 'right') b.rect = { ...r, x: bounds.x + bounds.w - r.w };
    else if (mode === 'top') b.rect = { ...r, y: bounds.y };
    else if (mode === 'vcenter') b.rect = { ...r, y: bounds.y + (bounds.h - r.h) / 2 };
    else if (mode === 'bottom') b.rect = { ...r, y: bounds.y + bounds.h - r.h };
  }
}

/** axis: 'h' 水平等距 | 'v' 垂直等距；首尾不动，中间按等间隙分布（至少 3 块） */
export function distributeRects(blocks, axis) {
  if (blocks.length < 3) return false;
  const key = axis === 'h' ? 'x' : 'y';
  const size = axis === 'h' ? 'w' : 'h';
  const sorted = [...blocks].sort((a, b) => a.rect[key] - b.rect[key]);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const span = last.rect[key] + last.rect[size] - first.rect[key];
  const totalSize = sorted.reduce((s, b) => s + b.rect[size], 0);
  const gap = (span - totalSize) / (sorted.length - 1);
  let pos = first.rect[key];
  for (const b of sorted) {
    b.rect = { ...b.rect, [key]: pos };
    pos += b.rect[size] + gap;
  }
  return true;
}

/** dim: 'w' | 'h'，统一为选区中最大值（至少 2 块） */
export function equalizeRects(blocks, dim) {
  if (blocks.length < 2) return false;
  const max = Math.max(...blocks.map((b) => b.rect[dim]));
  for (const b of blocks) b.rect = { ...b.rect, [dim]: max };
  return true;
}
