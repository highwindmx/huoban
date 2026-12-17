// 图表块渲染：从 document.extras 读 SVG 字节，转 data URL 用 <img> 显示。
// P3 的 SVG 由 sidecar data_refresh 写入 extras；P2 兼容性：也接受 content.src/data。

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-chart';
  applyRect(el, block.rect);

  const img = document.createElement('img');
  img.className = 'hb-img';
  img.alt = block.content?.alt || '图表';
  img.draggable = false;

  const src = resolveSrc(block.content, ctx.doc);
  if (src) {
    img.src = src;
  } else {
    img.style.display = 'none';
    const tip = document.createElement('div');
    tip.className = 'hb-img-missing';
    tip.textContent = `图表未生成：${block.content?.asset || '(未指定)'} · 点「刷新数据」`;
    el.appendChild(tip);
  }
  el.appendChild(img);
  return el;
}

function applyRect(el, rect) {
  if (!rect) return;
  el.style.left = `${rect.x * 100}%`;
  el.style.top = `${rect.y * 100}%`;
  el.style.width = `${rect.w * 100}%`;
  el.style.height = `${rect.h * 100}%`;
}

function resolveSrc(content = {}, doc) {
  const p = content.src || content.asset;
  if (!p) return null;
  if (p.startsWith('data:')) return p;
  const bytes = doc?.extras?.[p];
  if (!bytes) return null;
  const text = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
}
