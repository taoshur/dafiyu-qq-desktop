'use strict';

function clean(value, max = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function formatComments(comments, max = 3) {
  return (Array.isArray(comments) ? comments : [])
    .filter((c) => c && String(c.text || '').trim())
    .slice(0, max)
    .map((c) => {
      const text = clean(c.text, 90);
      const digg = Number(c.digg) || 0;
      return `- ${text}${digg ? ` (${digg}赞)` : ''}`;
    });
}

function composeShareText(finding, decision, { maxChars = 520 } = {}) {
  const title = clean(finding?.title, 110);
  const author = clean(finding?.author, 40);
  const reason = clean(decision?.reason, 100);
  const url = clean(finding?.url, 300);
  const tags = Array.isArray(finding?.tags) ? finding.tags.filter(Boolean).slice(0, 5) : [];
  const lines = [`爸爸，我刚刷到一条${decision?.category ? `【${decision.category}】` : ''}：`];
  if (title) lines.push(`「${title}」`);
  if (author) lines.push(`${author}${finding?.durationSeconds ? ` · ${finding.durationSeconds} 秒` : ''}`);
  if (tags.length) lines.push(`标签：${tags.map((t) => `#${t}`).join(' ')}`);
  if (reason) lines.push(`觉得有意思是因为：${reason}`);
  const commentLines = formatComments(finding?.comments, 2);
  if (commentLines.length) {
    lines.push('评论区：');
    lines.push(...commentLines);
  }
  if (url) lines.push(url);
  return lines.join('\n').slice(0, maxChars);
}

function composeCommentDraft(finding, text, { maxChars = 120 } = {}) {
  return clean(text, maxChars).replace(/https?:\/\/\S+/gi, '').trim();
}

module.exports = { composeShareText, composeCommentDraft, formatComments };
