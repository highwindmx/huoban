// 图片块渲染：<img> 显示。支持三种来源：
//   1. data: 开头      → 直接作为 src
//   2. http(s):        → 直接引用（离线包慎用）
//   3. 包内 assets 路径 → 从 document.extras 读字节转 data URL（SVG/PNG/JPG/GIF/WEBP）

import { cropStyle } from './geometry.js';
import { getSource, readScriptPayload, imageFromPayload } from '../../content-source.js';

export function render(block, ctx) {
  const el = document.createElement('div');
  el.className = 'hb-block-image';
  applyRect(el, block.rect);

  const img = document.createElement('img');
  img.className = 'hb-img';
  img.alt = block.content?.alt || '图片';
  img.draggable = false;
  const crop = cropStyle(block.content?.crop);
  if (crop.active) {
    el.style.overflow = 'hidden';
    img.style.position = 'absolute';
    for (const [k, v] of Object.entries(crop.img)) img.style[k] = v;
  }
  // #12：脚本来源的图片块读产物（data URL / SVG / 包内资源名）
  let src = resolveSrc(block.content, ctx.doc);
  const csrc = getSource(block);
  let scriptAsset = '';
  if (csrc.kind === 'script') {
    const payload = readScriptPayload(ctx?.doc, csrc.output);
    scriptAsset = imageFromPayload(payload) || '';
    if (scriptAsset) src = scriptAsset.startsWith('data:') || /^https?:/.test(scriptAsset)
      ? scriptAsset
      : resolveSrc({ asset: scriptAsset }, ctx.doc) || scriptAsset;
  }
  if (src) img.src = src;
  else {
    img.style.display = 'none';
    const tip = document.createElement('div');
    const ref = block.content?.asset || block.content?.src || '';
    // #6：空占位块显示「双击导入图片」；真缺失（有引用但找不到资源）才提示缺失
    tip.className = ref ? 'hb-img-missing' : 'hb-img-placeholder';
    tip.textContent = ref ? `图片缺失：${ref}` : '双击导入图片';
    el.appendChild(tip);
  }
  el.appendChild(img);
  // V5.1 R12：图片外框描边（独立覆盖层，裁剪后仍贴合可见区域）
  const stroke = block.content?.stroke;
  if (stroke && typeof stroke === 'object' && stroke.color && Number(stroke.width) > 0) {
    const ring = document.createElement('div');
    ring.className = 'hb-img-stroke';
    ring.style.border = `${Math.max(1, Number(stroke.width))}px ${stroke.style === 'dashed' ? 'dashed' : 'solid'} ${stroke.color}`;
    el.appendChild(ring);
  }
  if (ctx?.cropModeId === block.id) {
    const overlay = document.createElement('div');
    overlay.className = 'hb-crop-overlay';
    el.appendChild(overlay);
  }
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
  if (p.startsWith('data:') || /^https?:\/\//.test(p)) return p;
  // 包内资源：extras[name] 是字节数组（Rust Vec<u8> → JS number[]）
  const bytes = doc?.extras?.[p];
  if (!bytes) return null;
  return bytesToDataUrl(p, bytes);
}

const MIME = {
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
};

function bytesToDataUrl(name, bytes) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  if (mime === 'image/svg+xml') {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
    return `data:${mime};charset=utf-8,${encodeURIComponent(text)}`;
  }
  // 二进制：分块 btoa 避免大数组栈溢出
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.slice(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}
