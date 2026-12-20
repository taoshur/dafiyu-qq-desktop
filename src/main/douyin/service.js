'use strict';

const { normalizeConfig } = require('./config');
const { normalizeFinding, hardFilter, scoreFinding, evidencePackage } = require('./filters');
const { dedupeFindings, findingKey, MemorySeenStore } = require('./dedupe');
const { DailyLimiter, Cooldown, isQuietNow } = require('./rate-limit');
const { buildCandidate } = require('./memory-payload');
const { composeShareText } = require('./compose');
const { createWriteGuard } = require('./write-guard');

function createDouyinService({
  config: inputConfig,
  collector,
  judge,
  memory,
  share,
  executor = null,
  commentReader = null,
  activityLog = null,
  social = null,
  shareQueue = null,
  seen = new MemorySeenStore(),
  ownerTitle = '爸爸',
  clock = () => Date.now(),
  timeZone = undefined,
  log = () => {}
} = {}) {
  let config = normalizeConfig(inputConfig);
  let timer = null;
  let running = false;
  let lastError = null;
  let lastRunAt = 0;
  let lastSummary = null;
  const runLimiter = new DailyLimiter({ clock, timeZone });
  const shareLimiter = new DailyLimiter({ clock, timeZone });
  const douyinShareLimiter = new DailyLimiter({ clock, timeZone });
  const douyinShareCooldown = new Cooldown({ clock });
  let writeGuard = createWriteGuard({ config, clock, log });
  const shareCooldown = new Cooldown({ clock });

  function status() {
    return {
      enabled: config.enabled,
      running,
      lastRunAt,
      lastError: lastError ? String(lastError).slice(0, 300) : null,
      lastSummary,
      scheduler: Boolean(timer),
      writes: { comments: config.writes.autoComment, dm: config.writes.autoDm }
    };
  }

  function updateConfig(next) {
    config = normalizeConfig(next);
    writeGuard = createWriteGuard({ config, clock, log });
    return config;
  }

  async function runOnce({ trigger = 'manual', confirmWrites = false } = {}) {
    if (running) return { ok: false, reason: 'busy' };
    if (!config.enabled && trigger !== 'manual') return { ok: false, reason: 'disabled' };
    const now = clock();
    const maxRuns = config.schedule.maxRunsPerDay;
    if (trigger !== 'manual' && !runLimiter.canTake('run', maxRuns, now)) {
      return { ok: false, reason: 'daily-run-limit' };
    }
    running = true;
    lastError = null;
    const summary = {
      trigger,
      at: now,
      collected: 0,
      kept: 0,
      judged: 0,
      worth: 0,
      remembered: 0,
      shared: 0,
      douyinShared: 0,
      queued: 0,
      comments: 0,
      commentsRead: 0,
      dms: 0,
      skipped: {},
      items: [],
      errors: []
    };
    let commentFailures = 0;
    let collected = false;
    try {
      if (trigger !== 'manual') runLimiter.take('run', maxRuns, now);
      if (shareQueue && config.share.enabled && config.share.ownerQQ) {
        try {
          const drained = await shareQueue.drain(share);
          summary.shared += drained.sent;
        } catch { /* queue remains for next run */ }
      }
      const raw = await collector.collect({
        limit: config.collector.maxCandidates,
        report: ({ fetched, sourcesFailed }) => {
          summary.fetched = fetched;
          summary.sourcesFailed = sourcesFailed;
        }
      });
      collected = true;
      summary.collected = Array.isArray(raw) ? raw.length : 0;
      const normalized = (Array.isArray(raw) ? raw : []).map(normalizeFinding);
      const kept = [];
      for (const finding of normalized) {
        const filter = hardFilter(finding, config.filters);
        if (!filter.keep) {
          summary.skipped[filter.reason] = (summary.skipped[filter.reason] || 0) + 1;
          continue;
        }
        kept.push({ ...finding, score: scoreFinding(finding) });
      }
      const fresh = dedupeFindings(kept, seen);
      fresh.sort((a, b) => b.score - a.score);
      summary.kept = fresh.length;
      if (kept.length > fresh.length) summary.skipped.duplicate = kept.length - fresh.length;
      for (const finding of fresh) {
        let decision;
        try {
          decision = await judge.judge(finding, evidencePackage(finding));
          if (typeof decision?.worth !== 'boolean') throw new Error('内容判断未返回有效结果');
        } catch (error) {
          summary.errors.push(`judge:${String(error?.message || error).slice(0, 120)}`);
          continue;
        }
        summary.judged += 1;
        if (decision.worth !== true) continue;
        if (Number(decision.confidence) < config.judge.minConfidence) continue;
        summary.worth += 1;
        if (commentReader && config.collector.includeComments && config.collector.maxComments > 0) {
          try {
            const read = await commentReader.read({ awemeId: finding.awemeId, url: finding.url, limit: config.collector.maxComments });
            finding.comments = Array.isArray(read.comments) ? read.comments : [];
            summary.commentsRead += 1;
          } catch (error) {
            summary.errors.push(`comments:${String(error?.message || error).slice(0, 120)}`);
            finding.comments = [];
          }
        }
        const item = {
          awemeId: finding.awemeId,
          title: finding.title,
          author: finding.author,
          url: finding.url,
          score: finding.score,
          category: decision.category,
          confidence: decision.confidence,
          reason: decision.reason,
          comments: Array.isArray(finding.comments) ? finding.comments.length : 0,
          remembered: false,
          shared: false
        };
        summary.items.push(item);

        const payload = buildCandidate(finding, decision, { ownerTitle });
        if (config.memory.writeCandidates) {
          try {
            if (config.memory.writeDirect && typeof memory.writeEvent === 'function') {
              await memory.writeEvent(payload);
            } else {
              await memory.writeCandidate(payload);
            }
            summary.remembered += 1;
            item.remembered = true;
          } catch (error) {
            summary.errors.push(`memory:${String(error?.message || error).slice(0, 120)}`);
          }
        }

        if (config.share.enabled && config.share.ownerQQ && !isQuietNow(new Date(now), config.share.quietHours)) {
          const canShare = shareLimiter.canTake('share', config.share.maxPerDay, now);
          const cooldownMs = Math.max(0, Number(config.share.cooldownMinutes) || 0) * 60000;
          const cooldownKey = `share:${config.share.ownerQQ}`;
          if (canShare && shareCooldown.canUse(cooldownKey, cooldownMs, now)) {
            try {
              const text = composeShareText(finding, decision);
              await share.send({ ownerQQ: config.share.ownerQQ, text, finding, decision });
              shareLimiter.take('share', config.share.maxPerDay, now);
              shareCooldown.use(cooldownKey, now);
              summary.shared += 1;
              item.shared = true;
            } catch (error) {
              summary.errors.push(`share:${String(error?.message || error).slice(0, 120)}`);
              if (shareQueue) {
                shareQueue.enqueue({
                  key: finding.awemeId || finding.url,
                  ownerQQ: config.share.ownerQQ,
                  text: composeShareText(finding, decision),
                  finding,
                  decision
                });
                summary.queued += 1;
              }
            }
          } else {
            summary.skipped.shareLimit = (summary.skipped.shareLimit || 0) + 1;
          }
        }

        // 指定互关好友的抖音分享卡片，可多选。
        const ds = config.share.douyin;
        if (executor?.shareCard && ds?.enabled && Array.isArray(ds.targets) && ds.targets.length && !isQuietNow(new Date(now), config.share.quietHours)) {
          for (const target of ds.targets) {
            const limiterKey = `douyin-share:${target.toId}`;
            const cooldownKey = `douyin-share:${target.toId}`;
            const cooldownMs = Math.max(0, Number(ds.cooldownMinutes) || 0) * 60000;
            if (!douyinShareLimiter.canTake(limiterKey, ds.maxPerDay, now) || !douyinShareCooldown.canUse(cooldownKey, cooldownMs, now)) {
              summary.skipped.douyinShareLimit = (summary.skipped.douyinShareLimit || 0) + 1;
              continue;
            }
            try {
              const result = await executor.shareCard({ awemeId: finding.awemeId, toId: target.toId, toNick: target.toNick });
              if (result?.ok !== false) {
                douyinShareLimiter.take(limiterKey, ds.maxPerDay, now);
                douyinShareCooldown.use(cooldownKey, now);
                summary.douyinShared += 1;
                item.douyinShared = true;
                item.douyinSharedTo = [...(item.douyinSharedTo || []), target.toNick];
                activityLog?.append({ kind: 'share', auto: true, awemeId: finding.awemeId, toId: target.toId, to: target.toNick, text: finding.title, ok: true });
              }
            } catch (error) {
              summary.errors.push(`douyin-share:${String(error?.message || error).slice(0, 120)}`);
              activityLog?.append({ kind: 'share', auto: true, awemeId: finding.awemeId, toId: target.toId, to: target.toNick, text: finding.title, ok: false, error: String(error?.message || error) });
            }
          }
        }

        // 大肥鱼自主评论：只对已经判为值得、且模型给出了评论的内容执行。
        if (executor && config.writes.autoComment && config.writes.comments && decision.comment && commentFailures < 2) {
          const guard = writeGuard.authorize('comment', { confirm: true, key: finding.awemeId });
          if (guard.ok) {
            try {
              const mention = config.writes.commentMention;
              const useMention = mention?.enabled && mention.nick && mention.uid;
              const mentionPayload = useMention ? { nick: mention.nick, uid: mention.uid, secUid: mention.secUid || '' } : null;
              if (typeof executor.commentDirect !== 'function') throw new Error('direct comment executor unavailable');
              const result = await executor.commentDirect({ awemeId: finding.awemeId, text: decision.comment, mention: mentionPayload });
              if (result?.ok !== false) {
                commentFailures = 0;
                writeGuard.consume('comment', finding.awemeId);
                summary.comments += 1;
                item.commented = true;
                item.commentText = decision.comment;
                item.commentMention = mentionPayload ? mentionPayload.nick : '';
                activityLog?.append({ kind: 'comment', auto: true, awemeId: finding.awemeId, text: decision.comment, to: mentionPayload ? mentionPayload.nick : '', ok: true });
              }
            } catch (error) {
              commentFailures += 1;
              summary.errors.push(`comment:${String(error?.message || error).slice(0, 120)}`);
              activityLog?.append({ kind: 'comment', auto: true, awemeId: finding.awemeId, text: decision.comment, ok: false, error: String(error?.message || error) });
            }
          } else {
            summary.skipped[`comment:${guard.reason}`] = (summary.skipped[`comment:${guard.reason}`] || 0) + 1;
          }
        }
        seen.add(findingKey(finding), now);
      }
      if (social?.tick) {
        try {
          const socialResult = await social.tick({ summary, config, now });
          summary.dms += Number(socialResult?.dms) || 0;
        } catch (error) {
          summary.errors.push(`social:${String(error?.message || error).slice(0, 120)}`);
        }
      }
      seen.save?.();
      if (summary.worth) summary.outcome = 'findings';
      else if (summary.kept && !summary.judged) summary.outcome = 'judge-failed';
      else if (summary.judged) summary.outcome = 'no-findings';
      else if (summary.collected || summary.fetched) summary.outcome = 'filtered';
      else summary.outcome = 'empty-feed';

      lastRunAt = now;
      lastSummary = summary;
      if (summary.outcome === 'judge-failed') {
        lastError = '内容判断全部失败';
        return { ok: false, reason: lastError, summary };
      }
      return { ok: true, summary };
    } catch (error) {
      lastError = error;
      summary.outcome = collected ? 'run-failed' : 'collector-failed';
      summary.errors.push(String(error?.message || error).slice(0, 200));
      lastRunAt = now;
      lastSummary = summary;
      return { ok: false, reason: collected ? '值班未完成' : '采集失败', summary, error: lastError.message };
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return { ok: true, action: 'already' };
    if (!config.enabled || !config.schedule.enabled) return { ok: false, reason: 'disabled' };
    const intervalMs = Math.max(5, Number(config.schedule.intervalMinutes) || 60) * 60 * 1000;
    timer = setInterval(() => {
      runOnce({ trigger: 'schedule' }).catch((error) => log('douyin', `schedule failed: ${error?.message || error}`));
    }, intervalMs);
    if (timer.unref) timer.unref();
    log('douyin', `scheduler started interval=${intervalMs}ms`);
    return { ok: true, action: 'started', intervalMs };
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    return { ok: true };
  }

  return { runOnce, start, stop, status, updateConfig, getConfig: () => config, writeGuard };
}

module.exports = { createDouyinService };
