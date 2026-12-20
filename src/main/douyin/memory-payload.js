'use strict';

function clean(value, max = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function buildCandidate(finding, decision, options = {}) {
  const ownerTitle = clean(options.ownerTitle || '爸爸', 32);
  const confidence = Math.max(0, Math.min(1, Number(decision?.confidence) || 0));
  const title = clean(finding?.title, 300);
  const author = clean(finding?.author, 80);
  const url = clean(finding?.url, 500);
  const reason = clean(decision?.reason, 400);
  const category = clean(decision?.category, 40);
  return {
    kind: 'event',
    summary: `大肥鱼在抖音刷到一条${category ? `「${category}」` : ''}视频`,
    detail: [
      title ? `标题：${title}` : '',
      author ? `作者：${author}` : '',
      url ? `链接：${url}` : '',
      reason ? `判断理由：${reason}` : '',
      Array.isArray(finding?.comments) && finding.comments.length
        ? `评论区：${finding.comments.slice(0, 3).map((c) => String(c.text || '').slice(0, 80)).filter(Boolean).join(' / ')}`
        : ''
    ].filter(Boolean).join('\n'),
    participants: ['大肥鱼', ownerTitle],
    confidence,
    scope: 'private',
    visibility: 'private',
    source_type: 'douyin',
    source_key: `douyin:${finding?.awemeId || finding?.key || ''}`,
    conv_key: 'douyin:feed',
    dedupe_key: `douyin:${finding?.awemeId || finding?.key || ''}`,
    status: 'pending',
    evidence: {
      awemeId: finding?.awemeId || '',
      url,
      title,
      author,
      stats: finding?.stats || {},
      comments: Array.isArray(finding?.comments) ? finding.comments.slice(0, 5) : []
    }
  };
}

function buildLightweightMemory(finding, decision) {
  return {
    category: 'pendingThought',
    content: `今天刷到一条抖音，${decision?.reason || finding?.title || '觉得挺有意思'}，想跟爸爸说`,
    extra: {
      motivation: 'curiosity',
      sourceType: 'douyin',
      sourceKey: `douyin:${finding?.awemeId || finding?.key || ''}`
    }
  };
}

module.exports = { buildCandidate, buildLightweightMemory };
