'use strict';

const URL_RE = /^https?:\/\//i;

function number(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function cleanText(value, max = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeFinding(input = {}) {
  const stats = input.stats && typeof input.stats === 'object' ? input.stats : {};
  const comments = Array.isArray(input.comments) ? input.comments : [];
  const title = cleanText(input.title ?? input.desc, 300);
  const awemeId = cleanText(input.awemeId ?? input.id, 80);
  const url = cleanText(input.url || (awemeId ? `https://www.douyin.com/video/${awemeId}` : ''), 500);
  return {
    awemeId,
    url,
    title,
    author: cleanText(input.author ?? input.nickname, 80),
    durationSeconds: number(input.durationSeconds ?? input.duration, 0),
    publishedAt: number(input.publishedAt, 0),
    tags: Array.isArray(input.tags) ? input.tags.map((tag) => cleanText(tag, 40)).filter(Boolean).slice(0, 12) : [],
    stats: {
      like: number(stats.like),
      comment: number(stats.comment),
      share: number(stats.share),
      collect: number(stats.collect),
      play: number(stats.play)
    },
    comments: comments.slice(0, 20).map((comment) => ({
      text: cleanText(comment?.text ?? comment, 300),
      like: number(comment?.like)
    })).filter((comment) => comment.text),
    source: cleanText(input.source, 40) || 'douyin'
  };
}

function interactionRatios(finding) {
  const like = Math.max(1, number(finding?.stats?.like));
  return {
    collect: number(finding?.stats?.collect) / like,
    share: number(finding?.stats?.share) / like,
    comment: number(finding?.stats?.comment) / like
  };
}

function hardFilter(finding, filters = {}) {
  const minDuration = number(filters.minDurationSeconds, 12);
  const shortText = number(filters.shortTextChars, 12);
  const lowComments = number(filters.lowCommentCount, 3);
  const title = cleanText(finding?.title, 1000);
  const commentCount = number(finding?.stats?.comment);
  if (!finding?.awemeId && !finding?.url) return { keep: false, reason: 'missing-id' };
  if (!title) return { keep: false, reason: 'no-caption' };
  if (number(finding?.durationSeconds) > 0 && number(finding.durationSeconds) < minDuration) {
    return { keep: false, reason: 'too-short' };
  }
  if (title.length < shortText && commentCount < lowComments) {
    return { keep: false, reason: 'too-little-evidence' };
  }
  return { keep: true, reason: '' };
}

function scoreFinding(finding) {
  const ratios = interactionRatios(finding);
  const bounded = (value, max) => Math.min(1, Math.max(0, value / max));
  const collect = bounded(ratios.collect, 0.5);
  const share = bounded(ratios.share, 0.3);
  const comment = bounded(ratios.comment, 0.2);
  const titleFactor = Math.min(1, cleanText(finding?.title, 300).length / 80);
  const score = collect * 0.4 + share * 0.3 + comment * 0.2 + titleFactor * 0.1;
  return Number(score.toFixed(4));
}

function evidencePackage(finding) {
  const ratios = interactionRatios(finding);
  return {
    awemeId: finding.awemeId,
    url: finding.url,
    title: finding.title,
    author: finding.author,
    durationSeconds: finding.durationSeconds,
    publishedAt: finding.publishedAt,
    stats: finding.stats,
    ratios: {
      collect: Number(ratios.collect.toFixed(4)),
      share: Number(ratios.share.toFixed(4)),
      comment: Number(ratios.comment.toFixed(4))
    },
    comments: finding.comments.slice(0, 5)
  };
}

function isHttpUrl(value) {
  return URL_RE.test(String(value || ''));
}

module.exports = {
  normalizeFinding,
  interactionRatios,
  hardFilter,
  scoreFinding,
  evidencePackage,
  isHttpUrl
};
