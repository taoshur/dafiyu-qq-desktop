'use strict';

const { redact } = require('../core/logger');

function commentId(value) {
  const id = String(value ?? '');
  return /^[1-9]\d*$/.test(id) ? id : '';
}

function mentionReplyTarget(item) {
  const awemeId = commentId(item.aweme_id);
  const mentionedCommentId = commentId(item.comment_id);
  const root = commentId(item.root_comment_id);
  if (!awemeId || !mentionedCommentId || (!root && Number(item.comment_level) >= 2)) return null;
  const url = String(item.work_url || item.video_url || '').split('?')[0] || 'https://www.douyin.com/video/' + awemeId;
  return {
    awemeId, root: root || mentionedCommentId,
    replyTo: root && root !== mentionedCommentId ? mentionedCommentId : '', url
  };
}

function mentionText(value, limit) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, limit) : '';
}

async function draftMentionReply({ item, target, judge, commentReader, log = () => {} }) {
  let description = mentionText(item.aweme_desc, 420);
  if (!description && commentReader) {
    try {
      const work = await commentReader.read({ awemeId: target.awemeId, url: target.url, workOnly: true });
      description = mentionText(work.desc, 420);
    } catch {
      log('douyin', 'mention reply could not read work description');
    }
  }
  if (!description) {
    log('douyin', 'mention reply skipped: work description missing');
    return '';
  }
  const reply = await judge.replyToMention({
    work: { description },
    thread: { root: mentionText(item.root_text, 300), parent: mentionText(item.reply_to_text, 300) },
    mention: mentionText(item.content, 300)
  });
  if (!reply) log('douyin', 'mention reply skipped: no grounded draft');
  return reply;
}

function hasMentionReplyAttempt(state, id) {
  return Boolean(state.replied?.[id] || state.attempts?.[id]);
}

async function sendMentionReply({ target, text, state, persist, send }) {
  const id = target.replyTo || target.root;
  if (hasMentionReplyAttempt(state, id)) return null;

  const attempt = { at: Date.now(), delivery: 'unknown', awemeId: target.awemeId };
  state.attempts ??= {};
  state.attempts[id] = attempt;
  state.count = (Number(state.count) || 0) + 1;
  // Keep the no-retry record even if the process dies during submission.
  try {
    persist();
  } catch (error) {
    state.count -= 1;
    delete state.attempts[id];
    throw error;
  }

  let result;
  try {
    result = await send({ ...target, text });
  } catch (error) {
    attempt.delivery = error.delivery === 'rejected' ? 'rejected' : 'unknown';
    attempt.receipt = error.receipt;
    attempt.error = redact(error.message).slice(0, 450);
    if (attempt.delivery === 'rejected') state.count -= 1;
    persist();
    return { ...attempt, ok: false };
  }

  if (result?.ok !== true || !result.cid) {
    attempt.error = '评论提交结果待确认，未收到评论 ID';
    attempt.receipt = result?.receipt;
    persist();
    return { ...attempt, ok: false };
  }

  state.replied ??= {};
  state.replied[id] = { at: attempt.at, awemeId: target.awemeId, cid: result.cid, receipt: result.receipt };
  delete state.attempts[id];
  persist();
  return { ok: true, delivery: 'confirmed', cid: result.cid, receipt: result.receipt };
}

module.exports = { mentionReplyTarget, draftMentionReply, hasMentionReplyAttempt, sendMentionReply };
