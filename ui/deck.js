// V5 W6：文档形态与导航的纯函数层（页面尺寸 / 隐藏页 / 节 / 超链接 / 切换与动画模型）。
// 所有字段可选，缺省按 16:9、非隐藏、无节、无链接、无切换处理，旧包零迁移。

export const PAGE_SIZES = {
  'slide-16x9': { id: 'slide-16x9', width_px: 1920, height_px: 1080, label: '16:9' },
  'print-a4': { id: 'a4-portrait', width_px: 1240, height_px: 1754, label: 'A4 纵向' },
  'a4-portrait': { id: 'a4-portrait', width_px: 1240, height_px: 1754, label: 'A4 纵向' },
  'a4-landscape': { id: 'a4-landscape', width_px: 1754, height_px: 1240, label: 'A4 横向' },
};

export function pageSizeOf(doc) {
  const ps = doc?.manifest?.page_size;
  if (ps && Number(ps.width_px) > 0 && Number(ps.height_px) > 0) {
    return { id: String(ps.id || ''), width_px: Number(ps.width_px), height_px: Number(ps.height_px), label: ps.id || '' };
  }
  const canvas = doc?.manifest?.canvas;
  if (canvas === 'print-a4' || canvas === 'a4-portrait') return { ...PAGE_SIZES['print-a4'] };
  if (canvas === 'a4-landscape') return { ...PAGE_SIZES['a4-landscape'] };
  return { ...PAGE_SIZES['slide-16x9'] };
}

export function isA4(doc) {
  const p = pageSizeOf(doc);
  if (/a4/i.test(p.id) || doc?.manifest?.canvas === 'print-a4') return true;
  return Math.abs(p.width_px / p.height_px - 16 / 9) > 0.08;
}

/** 有序可见页索引（隐藏页不参与演示/导出/浏览翻页）。 */
export function visibleIndexes(slides) {
  const out = [];
  (slides || []).forEach((s, i) => { if (s && s.hidden !== true) out.push(i); });
  return out;
}

/** 从 current 沿 dir 找到下一个可见页；wrap=true 时首尾循环。 */
export function nextVisible(slides, current, dir = 1, wrap = true) {
  const vis = visibleIndexes(slides);
  if (!vis.length) return -1;
  if (dir > 0) {
    const n = vis.find((i) => i > current);
    return n === undefined ? (wrap ? vis[0] : -1) : n;
  }
  const p = vis.slice().reverse().find((i) => i < current);
  return p === undefined ? (wrap ? vis[vis.length - 1] : -1) : p;
}

/** 节分组：保持首次出现顺序；未分节的页归入 name=''。 */
export function sectionsOf(slides) {
  const groups = [];
  const map = new Map();
  (slides || []).forEach((s, i) => {
    const name = String(s?.section || '').trim();
    if (!map.has(name)) { map.set(name, { name, indexes: [] }); groups.push(map.get(name)); }
    map.get(name).indexes.push(i);
  });
  return groups;
}

/** 超链接解析：{type:'slide', target:1基页码} / {type:'url', target} / {type:'action', target:'next'|'prev'|'first'|'last'|'back'}。 */
export function resolveLink(doc, link, currentIndex = 0) {
  if (!link || typeof link !== 'object') return null;
  const type = String(link.type || 'url');
  if (type === 'url') {
    const target = String(link.target || '').trim();
    return target ? { kind: 'url', target } : null;
  }
  if (type === 'slide') {
    const n = Math.trunc(Number(link.target));
    const slides = doc?.content?.slides || [];
    if (!Number.isFinite(n) || n < 1 || n > slides.length) return null;
    if (slides[n - 1]?.hidden === true) {
      const v = nextVisible(slides, n - 1, 1, false);
      return v >= 0 ? { kind: 'slide', index: v } : null;
    }
    return { kind: 'slide', index: n - 1 };
  }
  if (type === 'action') {
    const action = String(link.target || link.action || 'next');
    if (!['next', 'prev', 'first', 'last', 'back'].includes(action)) return null;
    return { kind: 'action', action };
  }
  return null;
}

export function setSlideHidden(doc, index, hidden) {
  const s = doc?.content?.slides?.[index];
  if (!s) return false;
  if (hidden) s.hidden = true; else delete s.hidden;
  return true;
}

export function setSlideSection(doc, index, name) {
  const s = doc?.content?.slides?.[index];
  if (!s) return false;
  const v = String(name ?? '').trim();
  if (v) s.section = v; else delete s.section;
  return true;
}

export const TRANSITIONS = ['none', 'fade', 'push', 'wipe'];

export function setSlideTransition(doc, index, patch = {}) {
  const s = doc?.content?.slides?.[index];
  if (!s) return false;
  const cur = { ...(s.transition || {}) };
  if ('type' in patch) {
    const t = String(patch.type || 'none');
    if (t === 'none') { delete cur.type; } else if (TRANSITIONS.includes(t)) cur.type = t;
  }
  if ('durationMs' in patch) {
    const d = Number(patch.durationMs);
    if (Number.isFinite(d) && d > 0) cur.durationMs = Math.max(100, Math.min(5000, Math.round(d)));
    else delete cur.durationMs;
  }
  if ('advanceMs' in patch) {
    const a = Number(patch.advanceMs);
    if (Number.isFinite(a) && a > 0) cur.advanceMs = Math.max(200, Math.min(600000, Math.round(a)));
    else delete cur.advanceMs;
  }
  if (Object.keys(cur).length) s.transition = cur; else delete s.transition;
  return true;
}

export const ANIM_TYPES = ['fade-in', 'fly-in', 'zoom-in', 'wipe-in'];
export const ANIM_TRIGGERS = ['on-click', 'with-prev', 'after-prev'];

export function normalizeAnimations(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((a) => a && ANIM_TYPES.includes(a.type))
    .map((a) => ({
      type: a.type,
      trigger: ANIM_TRIGGERS.includes(a.trigger) ? a.trigger : 'on-click',
      durationMs: Math.max(50, Math.min(5000, Number(a.durationMs) || 450)),
      delayMs: Math.max(0, Math.min(10000, Number(a.delayMs) || 0)),
      order: Number.isFinite(Number(a.order)) ? Number(a.order) : 0,
    }))
    .sort((a, b) => (a.order - b.order) || (a.delayMs - b.delayMs));
}

export function setBlockAnimations(block, list) {
  if (!block) return false;
  const clean = normalizeAnimations(list);
  if (clean.length) block.animations = clean; else delete block.animations;
  return true;
}

/** 把块动画展开成执行计划：auto（进页即播）与 clicks（每次点击一组）。 */
export function animationPlan(slide) {
  const auto = [];
  const clickGroups = new Map();
  for (const b of slide?.blocks || []) {
    if (!b || b.hidden === true) continue;
    const list = normalizeAnimations(b.animations);
    list.forEach((a, i) => {
      if (a.trigger === 'on-click') {
        const key = a.order || i;
        if (!clickGroups.has(key)) clickGroups.set(key, []);
        clickGroups.get(key).push({ blockId: b.id, anim: a });
      } else {
        auto.push({ blockId: b.id, anim: a });
      }
    });
  }
  const clicks = Array.from(clickGroups.entries()).sort((x, y) => x[0] - y[0]).map((e) => e[1]);
  return { auto, clicks };
}
