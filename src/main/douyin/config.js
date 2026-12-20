'use strict';

const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: 1,
  enabled: false,
  owner: {
    qq: '',
    douyinSecUid: '',
    douyinNick: ''
  },
  schedule: {
    enabled: false,
    intervalMinutes: 60,
    maxRunsPerDay: 8
  },
  collector: {
    maxCandidates: 20,
    includeComments: true,
    maxComments: 8
  },
  filters: {
    minDurationSeconds: 12,
    shortTextChars: 12,
    lowCommentCount: 3
  },
  judge: {
    provider: 'openai-compatible',
    model: '',
    minConfidence: 0.6
  },
  memory: {
    writeCandidates: true,
    writeDirect: true,
    autoApply: false,
    visibility: 'owner'
  },
  share: {
    enabled: true,
    ownerQQ: '',
    maxPerDay: 1,
    cooldownMinutes: 60,
    quietHours: ['23:00-08:00'],
    douyin: {
      enabled: false,
      targets: [],
      maxPerDay: 1,
      cooldownMinutes: 120
    }
  },
  writes: {
    comments: false,
    dm: false,
    autoComment: false,
    autoDm: false,
    requireConfirm: true,
    maxCommentsPerDay: 0,
    maxDmsPerDay: 0,
    dmPollSeconds: 10,
    mentionPollSeconds: 60,
    maxMentionRepliesPerDay: 10,
    commentMention: {
      enabled: false,
      nick: '',
      uid: '',
      secUid: ''
    }
  }
});

const ALLOWED_KEYS = new Set(Object.keys(DEFAULT_CONFIG));

function asBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function asNumber(value, fallback, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  const bounded = Math.min(max, Math.max(min, number));
  return integer ? Math.round(bounded) : bounded;
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function mergeObject(base, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...base };
  return { ...base, ...value };
}

/**
 * Normalize persisted config without silently accepting arbitrary keys.
 * Unknown keys are dropped so a typo in a future UI cannot become a hidden
 * behavior switch.
 */
function normalizeConfig(input = {}) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.has(key)) delete raw[key];
  }
  const schedule = mergeObject(DEFAULT_CONFIG.schedule, raw.schedule);
  const collector = mergeObject(DEFAULT_CONFIG.collector, raw.collector);
  const filters = mergeObject(DEFAULT_CONFIG.filters, raw.filters);
  const judge = mergeObject(DEFAULT_CONFIG.judge, raw.judge);
  const memory = mergeObject(DEFAULT_CONFIG.memory, raw.memory);
  const share = mergeObject(DEFAULT_CONFIG.share, raw.share);
  const writes = mergeObject(DEFAULT_CONFIG.writes, raw.writes);

  return {
    schemaVersion: 1,
    enabled: asBoolean(raw.enabled, DEFAULT_CONFIG.enabled),
    owner: {
      qq: asString(raw.owner?.qq).trim(),
      douyinSecUid: asString(raw.owner?.douyinSecUid).trim(),
      douyinNick: asString(raw.owner?.douyinNick).trim()
    },
    schedule: {
      enabled: asBoolean(schedule.enabled, DEFAULT_CONFIG.schedule.enabled),
      intervalMinutes: asNumber(schedule.intervalMinutes, DEFAULT_CONFIG.schedule.intervalMinutes, { min: 5, max: 1440, integer: true }),
      maxRunsPerDay: asNumber(schedule.maxRunsPerDay, DEFAULT_CONFIG.schedule.maxRunsPerDay, { min: 0, max: 100, integer: true })
    },
    collector: {
      maxCandidates: asNumber(collector.maxCandidates, DEFAULT_CONFIG.collector.maxCandidates, { min: 1, max: 100, integer: true }),
      includeComments: asBoolean(collector.includeComments, DEFAULT_CONFIG.collector.includeComments),
      maxComments: asNumber(collector.maxComments, DEFAULT_CONFIG.collector.maxComments, { min: 0, max: 20, integer: true })
    },
    filters: {
      minDurationSeconds: asNumber(filters.minDurationSeconds, DEFAULT_CONFIG.filters.minDurationSeconds, { min: 0, max: 600, integer: true }),
      shortTextChars: asNumber(filters.shortTextChars, DEFAULT_CONFIG.filters.shortTextChars, { min: 1, max: 1000, integer: true }),
      lowCommentCount: asNumber(filters.lowCommentCount, DEFAULT_CONFIG.filters.lowCommentCount, { min: 0, max: 100000, integer: true })
    },
    judge: {
      provider: ['local', 'mock', 'openai-compatible'].includes(judge.provider) ? judge.provider : 'local',
      model: asString(judge.model),
      minConfidence: asNumber(judge.minConfidence, DEFAULT_CONFIG.judge.minConfidence, { min: 0, max: 1 })
    },
    memory: {
      writeCandidates: asBoolean(memory.writeCandidates, DEFAULT_CONFIG.memory.writeCandidates),
      writeDirect: asBoolean(memory.writeDirect, DEFAULT_CONFIG.memory.writeDirect),
      autoApply: asBoolean(memory.autoApply, DEFAULT_CONFIG.memory.autoApply),
      visibility: 'private'
    },
    share: {
      enabled: asBoolean(share.enabled, DEFAULT_CONFIG.share.enabled),
      ownerQQ: asString(share.ownerQQ).trim(),
      maxPerDay: asNumber(share.maxPerDay, DEFAULT_CONFIG.share.maxPerDay, { min: 0, max: 20, integer: true }),
      cooldownMinutes: asNumber(share.cooldownMinutes, DEFAULT_CONFIG.share.cooldownMinutes, { min: 0, max: 1440, integer: true }),
      quietHours: Array.isArray(share.quietHours)
        ? share.quietHours.map((item) => asString(item).trim()).filter(Boolean).slice(0, 12)
        : [...DEFAULT_CONFIG.share.quietHours],
      douyin: {
        enabled: asBoolean(share.douyin?.enabled, DEFAULT_CONFIG.share.douyin.enabled),
        targets: (() => {
          const source = Array.isArray(share.douyin?.targets) ? share.douyin.targets : [];
          const legacy = share.douyin?.toId
            ? [{ toId: share.douyin.toId, toNick: share.douyin.toNick }]
            : [];
          const seen = new Set();
          return [...source, ...legacy]
            .map((item) => ({ toId: asString(item?.toId).trim(), toNick: asString(item?.toNick).trim() }))
            .filter((item) => item.toId && item.toNick && !seen.has(item.toId) && seen.add(item.toId))
            .slice(0, 10);
        })(),
        maxPerDay: asNumber(share.douyin?.maxPerDay, DEFAULT_CONFIG.share.douyin.maxPerDay, { min: 0, max: 20, integer: true }),
        cooldownMinutes: asNumber(share.douyin?.cooldownMinutes, DEFAULT_CONFIG.share.douyin.cooldownMinutes, { min: 0, max: 1440, integer: true })
      }
    },
    writes: {
      comments: asBoolean(writes.comments, DEFAULT_CONFIG.writes.comments),
      dm: asBoolean(writes.dm, DEFAULT_CONFIG.writes.dm),
      autoComment: asBoolean(writes.autoComment, DEFAULT_CONFIG.writes.autoComment),
      autoDm: asBoolean(writes.autoDm, DEFAULT_CONFIG.writes.autoDm),
      requireConfirm: asBoolean(writes.requireConfirm, DEFAULT_CONFIG.writes.requireConfirm),
      maxCommentsPerDay: asNumber(writes.maxCommentsPerDay, DEFAULT_CONFIG.writes.maxCommentsPerDay, { min: 0, max: 100, integer: true }),
      maxDmsPerDay: asNumber(writes.maxDmsPerDay, DEFAULT_CONFIG.writes.maxDmsPerDay, { min: 0, max: 100, integer: true }),
      dmPollSeconds: asNumber(writes.dmPollSeconds, DEFAULT_CONFIG.writes.dmPollSeconds, { min: 5, max: 300, integer: true }),
      mentionPollSeconds: asNumber(writes.mentionPollSeconds, DEFAULT_CONFIG.writes.mentionPollSeconds, { min: 30, max: 600, integer: true }),
      maxMentionRepliesPerDay: asNumber(writes.maxMentionRepliesPerDay, DEFAULT_CONFIG.writes.maxMentionRepliesPerDay, { min: 0, max: 50, integer: true }),
      commentMention: {
        enabled: asBoolean(writes.commentMention?.enabled, DEFAULT_CONFIG.writes.commentMention.enabled),
        nick: asString(writes.commentMention?.nick).trim(),
        uid: asString(writes.commentMention?.uid).trim(),
        secUid: asString(writes.commentMention?.secUid).trim()
      }
    }
  };
}

module.exports = { DEFAULT_CONFIG, normalizeConfig };
