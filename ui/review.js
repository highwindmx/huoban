// #14：批注与审阅——Word 式批注（气泡+回复+解决）+ 修订痕迹（增删改记录、接受/拒绝）。
// 数据存于 extras["review.json"]：{ comments:[...], revisions:[...] }，随 .hb 保存，零后端改动。

const REVIEW_KEY = 'review.json';

function decode(doc) {
  const bytes = doc?.extras?.[REVIEW_KEY];
  if (!bytes) return { comments: [], revisions: [] };
  try {
    const text = new TextDecoder('utf-8').decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    const j = JSON.parse(text);
    return { comments: Array.isArray(j.comments) ? j.comments : [], revisions: Array.isArray(j.revisions) ? j.revisions : [] };
  } catch (_) { return { comments: [], revisions: [] }; }
}

function encode(doc, data) {
  const bytes = Array.from(new TextEncoder().encode(JSON.stringify(data, null, 2)));
  doc.extras = doc.extras || {};
  doc.extras[REVIEW_KEY] = bytes;
}

export function getReview(doc) { return decode(doc); }

export function addComment(doc, payload) {
  const data = decode(doc);
  const c = {
    id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    blockId: payload.blockId || '',
    pageIndex: payload.pageIndex ?? 0,
    anchor: payload.anchor || '',
    text: payload.text || '',
    author: payload.author || '我',
    createdAt: new Date().toISOString(),
    replies: [],
    resolved: false,
  };
  data.comments.push(c);
  encode(doc, data);
  return c;
}

export function addReply(doc, commentId, text) {
  const data = decode(doc);
  const c = data.comments.find((x) => x.id === commentId);
  if (!c) return null;
  c.replies = c.replies || [];
  c.replies.push({ id: `r_${Date.now().toString(36)}`, text, author: '我', createdAt: new Date().toISOString() });
  encode(doc, data);
  return c;
}

export function toggleResolve(doc, commentId) {
  const data = decode(doc);
  const c = data.comments.find((x) => x.id === commentId);
  if (!c) return null;
  c.resolved = !c.resolved;
  encode(doc, data);
  return c;
}

export function deleteComment(doc, commentId) {
  const data = decode(doc);
  data.comments = data.comments.filter((x) => x.id !== commentId);
  encode(doc, data);
}

export function addRevision(doc, payload) {
  const data = decode(doc);
  const r = {
    id: `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    blockId: payload.blockId || '',
    pageIndex: payload.pageIndex ?? 0,
    type: payload.type || 'replace', // insert | delete | replace
    before: payload.before || '',
    after: payload.after || '',
    author: payload.author || '我',
    createdAt: new Date().toISOString(),
    status: 'pending', // pending | accepted | rejected
  };
  data.revisions.push(r);
  encode(doc, data);
  return r;
}

export function setRevisionStatus(doc, revisionId, status) {
  const data = decode(doc);
  const r = data.revisions.find((x) => x.id === revisionId);
  if (!r) return null;
  r.status = status;
  encode(doc, data);
  return r;
}

export function deleteRevision(doc, revisionId) {
  const data = decode(doc);
  data.revisions = data.revisions.filter((x) => x.id !== revisionId);
  encode(doc, data);
}

export function pendingCount(doc) {
  const data = decode(doc);
  return {
    comments: data.comments.filter((c) => !c.resolved).length,
    revisions: data.revisions.filter((r) => r.status === 'pending').length,
  };
}
