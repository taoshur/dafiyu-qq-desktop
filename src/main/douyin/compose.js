'use strict';

function clean(value, max = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function composeShareText(finding, decision, { maxChars = 300 } = {}) {
  const title = clean(finding?.title, 120);
  const author = clean(finding?.author, 40);
  const reason = clean(decision?.reason, 120);
  const url = clean(finding?.url, 300);
  const lines = [`爸爸，我刚刷到一条${decision?.category ? `「${decision.category}」` : ''}：`];
  if (title) lines.push(`「${title}」`);
  if (author) lines.push(`${author}${finding?.durationSeconds ? ` · ${finding.durationSeconds} 秒` : ''}`);
  if (reason) lines.push(`觉得有意思是因为：${reason}`);
  if (url) lines.push(url);
  return lines.join('\n').slice(0, maxChars);
}

function composeCommentDraft(finding, text, { maxChars = 120 } = {}) {
  return clean(text, maxChars).replace(/https?:\/\/\S+/gi, '').trim();
}

module.exports = { composeShareText, composeCommentDraft };
