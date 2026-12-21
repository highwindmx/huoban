// #14：审阅窗格 UI——批注列表（回复/解决/删除）+ 修订列表（接受/拒绝/删除）。
import {
  getReview, addComment, addReply, toggleResolve, deleteComment,
  addRevision, setRevisionStatus, deleteRevision,
} from './review.js';

const $ = (id) => document.getElementById(id);
let ctx = null; // { getDoc, onChange, onLocate, getSelectedBlock, getPageIndex, setStatus }

function esc(s) {
  return String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}
function fmtTime(iso) {
  const t = Date.parse(iso || ''); if (!t) return '';
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function changed() {
  ctx?.onChange?.();
  render();
}

function renderComments() {
  const box = $('comment-list');
  if (!box) return;
  const doc = ctx?.getDoc?.();
  const data = doc ? getReview(doc) : { comments: [] };
  if (!data.comments.length) {
    box.innerHTML = '<div class="hint">选中块后点「新建批注」，批注随 .hb 保存。</div>';
    return;
  }
  box.innerHTML = data.comments.map((c) => `
    <div class="rv-card${c.resolved ? ' resolved' : ''}" data-cid="${esc(c.id)}">
      <div class="rv-head">
        <span class="rv-author">${esc(c.author || '我')}</span>
        <span class="rv-time">${fmtTime(c.createdAt)}</span>
        ${c.anchor ? `<span class="rv-anchor">${esc(c.anchor)}</span>` : ''}
        <span class="rv-badge ${c.resolved ? 'resolved' : ''}" style="margin-left:auto">${c.resolved ? '已解决' : '未解决'}</span>
      </div>
      <div class="rv-text">${esc(c.text)}</div>
      ${(c.replies || []).map((r) => `<div class="rv-reply"><b>${esc(r.author || '我')}</b> · ${fmtTime(r.createdAt)}<br>${esc(r.text)}</div>`).join('')}
      <input class="rv-reply-input" data-reply-for="${esc(c.id)}" placeholder="回复批注…（回车发送）" />
      <div class="rv-ops">
        <button data-cact="locate" data-id="${esc(c.id)}">定位</button>
        <button data-cact="resolve" data-id="${esc(c.id)}">${c.resolved ? '重新打开' : '标记解决'}</button>
        <button data-cact="delete" data-id="${esc(c.id)}">删除</button>
      </div>
    </div>`).join('');
}

function renderRevisions() {
  const box = $('revision-list');
  if (!box) return;
  const doc = ctx?.getDoc?.();
  const data = doc ? getReview(doc) : { revisions: [] };
  if (!data.revisions.length) {
    box.innerHTML = '<div class="hint">暂无修订记录。</div>';
    return;
  }
  const typeLabel = { insert: '新增', delete: '删除', replace: '修改' };
  box.innerHTML = data.revisions.map((r) => `
    <div class="rv-card${r.status === 'rejected' ? ' rejected' : ''}" data-vid="${esc(r.id)}">
      <div class="rv-head">
        <span class="rv-badge ${r.status}">${r.status === 'pending' ? '待处理' : r.status === 'accepted' ? '已接受' : '已拒绝'}</span>
        <span class="rv-anchor">${typeLabel[r.type] || r.type}</span>
        <span class="rv-time">${esc(r.author || '我')} · ${fmtTime(r.createdAt)}</span>
      </div>
      <div class="rv-text">
        ${r.before ? `<span class="rv-diff-before">${esc(r.before)}</span> ` : ''}
        ${r.after ? `<span class="rv-diff-after">${esc(r.after)}</span>` : ''}
      </div>
      <div class="rv-ops">
        ${r.status === 'pending' ? `<button data-vact="accept" data-id="${esc(r.id)}">接受</button><button data-vact="reject" data-id="${esc(r.id)}">拒绝</button>` : ''}
        <button data-vact="locate" data-id="${esc(r.id)}">定位</button>
        <button data-vact="delete" data-id="${esc(r.id)}">删除</button>
      </div>
    </div>`).join('');
}

function render() {
  renderComments();
  renderRevisions();
}

function setSub(name) {
  document.querySelectorAll('[data-review-sub]').forEach((b) => {
    const on = b.dataset.reviewSub === name;
    b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on));
  });
  const cc = $('review-comments'), rr = $('review-revisions');
  if (cc) cc.style.display = name === 'comments' ? '' : 'none';
  if (rr) rr.style.display = name === 'revisions' ? '' : 'none';
}

export function initReviewPane(hooks) {
  ctx = hooks;
  document.querySelectorAll('[data-review-sub]').forEach((b) => b.addEventListener('click', () => setSub(b.dataset.reviewSub)));

  $('btn-add-comment')?.addEventListener('click', () => {
    const doc = ctx.getDoc?.(); if (!doc) { ctx.setStatus?.('请先打开文档', 'muted'); return; }
    const b = ctx.getSelectedBlock?.();
    const text = window.prompt('批注内容：', '');
    if (!text || !text.trim()) return;
    const c = addComment(doc, { blockId: b?.id || '', pageIndex: ctx.getPageIndex?.() ?? 0, anchor: b ? (b.content?.text || '').slice(0, 20) : '' , text: text.trim() });
    changed();
    ctx.setStatus?.(`已添加批注${c.blockId ? '（选中块）' : '（本页）'}`, 'ok');
  });

  $('btn-add-revision')?.addEventListener('click', () => {
    const doc = ctx.getDoc?.(); if (!doc) { ctx.setStatus?.('请先打开文档', 'muted'); return; }
    const b = ctx.getSelectedBlock?.();
    if (!b || typeof b.content?.text !== 'string') { ctx.setStatus?.('请先选中一个文本块', 'muted'); return; }
    const after = window.prompt('修订后的文字（原文作为「修改前」记录）：', b.content.text);
    if (after == null || after === b.content.text) return;
    addRevision(doc, { blockId: b.id, pageIndex: ctx.getPageIndex?.() ?? 0, type: 'replace', before: b.content.text, after });
    changed();
    ctx.setStatus?.('已记录修订（待接受/拒绝）', 'ok');
  });

  $('comment-list')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const inp = e.target.closest('[data-reply-for]'); if (!inp) return;
    e.preventDefault();
    const doc = ctx.getDoc?.(); if (!doc) return;
    const text = inp.value.trim(); if (!text) return;
    addReply(doc, inp.dataset.replyFor, text);
    changed();
  });

  $('comment-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cact]'); if (!btn) return;
    const doc = ctx.getDoc?.(); if (!doc) return;
    const id = btn.dataset.id;
    if (btn.dataset.cact === 'resolve') { toggleResolve(doc, id); changed(); }
    else if (btn.dataset.cact === 'delete') {
      if (window.confirm('删除这条批注？')) { deleteComment(doc, id); changed(); }
    } else if (btn.dataset.cact === 'locate') {
      const c = getReview(doc).comments.find((x) => x.id === id);
      if (c) ctx.onLocate?.(c.blockId, c.pageIndex);
    }
  });

  $('revision-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-vact]'); if (!btn) return;
    const doc = ctx.getDoc?.(); if (!doc) return;
    const id = btn.dataset.id;
    const act = btn.dataset.vact;
    if (act === 'accept' || act === 'reject') {
      if (!window.confirm(`${act === 'accept' ? '接受' : '拒绝'}该修订？`)) return;
      const r = getReview(doc).revisions.find((x) => x.id === id);
      if (r && act === 'accept' && r.status === 'pending') {
        // 应用修订：写回块文本
        const b = (doc.content?.slides?.[r.pageIndex]?.blocks || []).find((x) => x.id === r.blockId);
        if (b && typeof b.content?.text === 'string') b.content.text = r.after;
      }
      setRevisionStatus(doc, id, act === 'accept' ? 'accepted' : 'rejected');
      changed();
      ctx.onChange?.(); // 触发重绘以显示接受的文字
    } else if (act === 'delete') {
      if (window.confirm('删除这条修订记录？')) { deleteRevision(doc, id); changed(); }
    } else if (act === 'locate') {
      const r = getReview(doc).revisions.find((x) => x.id === id);
      if (r) ctx.onLocate?.(r.blockId, r.pageIndex);
    }
  });

  return { render, setSub };
}
