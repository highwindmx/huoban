// V5 W2：几何变换 / 分组 / 物理单位纯函数。
// 坐标约定：块 rect 为 1920×1080 画布的归一化值；组内子块同样存页面归一化坐标，
// 组块 rect 为子块包围盒，避免双重坐标换算漂移（与 V5 §3.1 的相对坐标等价表达）。

export const BASE_W = 1920;
export const BASE_H = 1080;
export const PT_PER_PX = 0.5;          // 1 设计 px = 0.5pt = 6350 EMU
export const DPI = 144;                // 1920px / 13.333in

export function pageSizeOf(doc) {
  const ps = doc?.manifest?.page_size;
  return {
    id: ps?.id || 'slide-16x9',
    w: Number(ps?.width_px) || BASE_W,
    h: Number(ps?.height_px) || BASE_H,
  };
}

/** 归一化 0–1 → cm/in/pt（按页面物理宽换算，x 用宽、y 用高）。 */
export function normToUnit(v, axis, unit, doc = null) {
  const page = pageSizeOf(doc);
  const px = (axis === 'y' ? page.h : page.w) * Number(v || 0);
  if (unit === 'cm') return px / DPI * 2.54;
  if (unit === 'in') return px / DPI;
  if (unit === 'pt') return px * PT_PER_PX;
  return Number(v || 0) * 100;
}

export function unitToNorm(v, axis, unit, doc = null) {
  const page = pageSizeOf(doc);
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  let px;
  if (unit === 'cm') px = n / 2.54 * DPI;
  else if (unit === 'in') px = n * DPI;
  else if (unit === 'pt') px = n / PT_PER_PX;
  else px = n / 100 * (axis === 'y' ? page.h : page.w);
  return px / (axis === 'y' ? page.h : page.w);
}

export function unionRect(blocks) {
  const rs = (blocks || []).map((b) => b?.rect).filter(Boolean);
  if (!rs.length) return { x: 0.05, y: 0.05, w: 0.3, h: 0.2 };
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  const x2 = Math.max(...rs.map((r) => r.x + r.w));
  const y2 = Math.max(...rs.map((r) => r.y + r.h));
  return { x, y, w: Math.max(0.02, x2 - x), h: Math.max(0.02, y2 - y) };
}

export function groupFromBlocks(blocks, id) {
  const children = JSON.parse(JSON.stringify(blocks || []));
  return {
    id, type: 'group', layer: 'layout',
    rect: unionRect(blocks),
    content: { children },
  };
}

export function ungroupChildren(group) {
  return JSON.parse(JSON.stringify(group?.content?.children || []));
}

/** 组移动/缩放后同步子块坐标（子块存页面归一化坐标）。 */
export function transformGroupChildren(group, rect0, rect1) {
  const children = group?.content?.children || [];
  if (!children.length) return;
  const sx = rect0.w ? rect1.w / rect0.w : 1;
  const sy = rect0.h ? rect1.h / rect0.h : 1;
  for (const c of children) {
    if (!c.rect) continue;
    c.rect = {
      x: rect1.x + (c.rect.x - rect0.x) * sx,
      y: rect1.y + (c.rect.y - rect0.y) * sy,
      w: Math.max(0.01, c.rect.w * sx),
      h: Math.max(0.01, c.rect.h * sy),
    };
  }
}

/** 角度吸附：15° 网格，Shift 自由。 */
export function snapAngle(deg, snap = true) {
  const d = ((Number(deg) || 0) % 360 + 360) % 360;
  return snap ? Math.round(d / 15) * 15 : Math.round(d);
}

export function angleBetween(cx, cy, px, py) {
  return Math.atan2(py - cy, px - cx) * 180 / Math.PI;
}

/** 把 rotate/flip/opacity/shadow 应用到块根元素。 */
export function applyBlockTransform(el, block) {
  if (!el) return;
  const b = block || {};
  const rot = Number(b.rotate) || 0;
  const fx = b.flip_h === true ? -1 : 1;
  const fy = b.flip_v === true ? -1 : 1;
  el.style.transform = rot || fx < 0 || fy < 0
    ? `rotate(${rot}deg) scaleX(${fx}) scaleY(${fy})` : '';
  el.style.opacity = b.opacity == null ? '1' : String(b.opacity);
  el.style.boxShadow = b.shadow === 'soft' ? '0 10px 30px rgba(0,0,0,.18)'
    : b.shadow === 'hard' ? '0 3px 0 rgba(0,0,0,.28)' : '';
}

/** 裁剪样式：返回 wrapper 的 overflow 与 img 的定位/尺寸。 */
export function cropStyle(crop = {}) {
  const l = Math.min(0.45, Math.max(0, Number(crop.l) || 0));
  const t = Math.min(0.45, Math.max(0, Number(crop.t) || 0));
  const r = Math.min(0.45, Math.max(0, Number(crop.r) || 0));
  const b = Math.min(0.45, Math.max(0, Number(crop.b) || 0));
  const sw = Math.max(0.1, 1 - l - r);
  const sh = Math.max(0.1, 1 - t - b);
  return {
    active: Boolean(l || t || r || b),
    img: {
      width: `${100 / sw}%`,
      height: `${100 / sh}%`,
      left: `${-l / sw * 100}%`,
      top: `${-t / sh * 100}%`,
    },
  };
}
