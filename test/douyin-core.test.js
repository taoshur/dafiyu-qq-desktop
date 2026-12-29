'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { normalizeConfig } = require('../src/main/douyin/config');
const { normalizeFinding, hardFilter, scoreFinding } = require('../src/main/douyin/filters');
const { findingKey, MemorySeenStore } = require('../src/main/douyin/dedupe');
const { DailyLimiter, isQuietNow } = require('../src/main/douyin/rate-limit');
const { createWriteGuard } = require('../src/main/douyin/write-guard');
const { createDouyinService } = require('../src/main/douyin/service');
const { createMockCollector, createMockJudge, createMockMemory, createMockShare } = require('./douyin-mock.cjs');

function onceDate(value) {
  let current = value;
  const clock = () => current;
  return { clock, set: (next) => { current = next; } };
}

test('抖音配置会拒绝未知字段并归一化数值', () => {
  const c = normalizeConfig({
    enabled: true,
    unknown: true,
    collector: { maxCandidates: 999 },
    share: { maxPerDay: -2, ownerQQ: ' 123 ' },
    filters: { minDurationSeconds: 'bad' }
  });
  assert.equal(c.enabled, true);
  assert.equal(normalizeConfig({ judge: { provider: 'mock' } }).judge.provider, 'local');
  assert.equal(c.collector.maxCandidates, 100);
  assert.equal(c.share.maxPerDay, 0);
  assert.equal(c.share.ownerQQ, '123');
  assert.equal(c.filters.minDurationSeconds, 12);
  assert.equal(Object.prototype.hasOwnProperty.call(c, 'unknown'), false);
});

test('抖音硬筛与互动评分', () => {
  const good = normalizeFinding({
    awemeId: '1', title: '一条有内容的测试视频标题', duration: 20,
    stats: { like: 1000, comment: 100, collect: 200, share: 100 }
  });
  assert.equal(hardFilter(good, {}).keep, true);
  assert.ok(scoreFinding(good) > 0);

  const noCaption = normalizeFinding({ awemeId: '2', title: '', duration: 20 });
  assert.equal(hardFilter(noCaption, {}).reason, 'no-caption');

  const tooShort = normalizeFinding({ awemeId: '3', title: '短', duration: 5, stats: { comment: 0 } });
  assert.equal(hardFilter(tooShort, { minDurationSeconds: 12, shortTextChars: 12, lowCommentCount: 3 }).reason, 'too-short');
});

test('抖音去重按 awemeId 稳定生成 key', () => {
  const a = { awemeId: '12', url: 'https://www.douyin.com/video/12?x=1' };
  const b = { awemeId: '12', url: 'https://www.douyin.com/video/12?x=2' };
  assert.equal(findingKey(a), findingKey(b));
  const seen = new MemorySeenStore();
  seen.add('douyin:12');
  assert.equal(seen.has('douyin:12'), true);
});

test('每日上限和静音时段', () => {
  // Limiter defaults and quiet hours use the machine's local clock.
  const local = (day, hour, minute = 0) => new Date(2026, 0, day, hour, minute);
  const { clock, set } = onceDate(local(1, 10));
  const limiter = new DailyLimiter({ clock });
  assert.equal(limiter.take('share', 1), true);
  assert.equal(limiter.take('share', 1), false);
  set(local(1, 23, 59));
  assert.equal(limiter.take('share', 1), false);
  set(local(2, 0));
  assert.equal(limiter.take('share', 1), true);
  const window = ['23:00-08:00'];
  assert.equal(isQuietNow(local(1, 22, 59), window), false);
  assert.equal(isQuietNow(local(1, 23), window), true);
  assert.equal(isQuietNow(local(1, 23, 30), window), true);
  assert.equal(isQuietNow(local(2, 0), window), true);
  assert.equal(isQuietNow(local(2, 7, 59), window), true);
  assert.equal(isQuietNow(local(2, 8), window), false);
  assert.equal(isQuietNow(local(2, 12), window), false);
});

test('写操作需要确认和每日上限', () => {
  const c = normalizeConfig({ enabled: true, writes: { comments: true, dm: true, maxCommentsPerDay: 1, maxDmsPerDay: 1 } });
  const guard = createWriteGuard({ config: c });
  assert.deepEqual(guard.authorize('comment', { confirm: false }), { ok: false, reason: 'confirm-required' });
  assert.equal(guard.authorize('comment', { confirm: true }).ok, true);
  assert.equal(guard.consume('comment'), true);
  assert.deepEqual(guard.authorize('comment', { confirm: true }), { ok: false, reason: 'daily-limit' });
});

test('服务完成一轮：记忆候选、分享和去重', async () => {
  const memory = createMockMemory();
  const share = createMockShare();
  const service = createDouyinService({
    config: normalizeConfig({
      enabled: true,
      judge: { provider: 'mock', minConfidence: 0.6 },
      share: { enabled: true, ownerQQ: '123', maxPerDay: 1, quietHours: [] }
    }),
    collector: createMockCollector(),
    judge: createMockJudge(),
    memory,
    share,
    commentReader: { read: async () => ({ comments: [{ text: '这个真的有用', digg: 12 }, { text: '求教程', digg: 3 }] }) }
  });
  const result = await service.runOnce({ trigger: 'manual' });
  assert.equal(result.ok, true);
  assert.equal(result.summary.collected, 2);
  assert.equal(result.summary.judged, 1);
  assert.equal(memory.candidates.length, 1);
  assert.equal(share.sent.length, 1);
  assert.equal(memory.candidates[0].source_type, 'douyin');
  assert.equal(memory.candidates[0].status, 'pending');
  assert.match(memory.candidates[0].detail, /7401234567890123401/);
  assert.match(share.sent[0].text, /评论区/);
  assert.match(share.sent[0].text, /这个真的有用/);
});


