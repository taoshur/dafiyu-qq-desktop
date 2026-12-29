'use strict';

const SAMPLE = [
  {
    awemeId: '7401234567890123401',
    title: '加班到凌晨三点回家，猫以为我死了',
    author: '两只猫的铲屎官',
    durationSeconds: 12,
    stats: { like: 128000, comment: 8600, collect: 9000, share: 21000, play: 0 },
    comments: [
      { text: '笑死，猫真的会这样', like: 1200 },
      { text: '绷不住了', like: 900 }
    ],
    tags: ['猫', '搞笑']
  },
  {
    awemeId: '7401234567890123402',
    title: '嗯',
    author: '某某',
    durationSeconds: 8,
    stats: { like: 10, comment: 1, collect: 0, share: 0, play: 0 },
    comments: []
  }
];

function createMockCollector({ findings = SAMPLE } = {}) {
  return {
    async collect() {
      return findings.map((item) => ({ ...item }));
    }
  };
}

function createMockJudge({ minScore = 0.01 } = {}) {
  return {
    async reply() { return '哈哈，刚看到，确实有点好笑'; },
    async judge(finding) {
      const worth = Number(finding.score) >= minScore;
      return {
        worth,
        category: worth ? '好笑' : '不确定',
        confidence: worth ? 0.82 : 0.2,
        reason: worth
          ? `转发/点赞比值偏高，高赞评论集中在笑点`
          : '证据不足',
        comment: worth ? '这个也太真实了，笑死' : ''
      };
    }
  };
}

function createMockMemory() {
  const candidates = [];
  return {
    candidates,
    async writeCandidate(payload) {
      candidates.push(payload);
      return { ok: true, id: candidates.length };
    }
  };
}

function createMockShare() {
  const sent = [];
  return {
    sent,
    async send(payload) {
      sent.push(payload);
      return { ok: true, messageId: sent.length };
    }
  };
}

module.exports = { SAMPLE, createMockCollector, createMockJudge, createMockMemory, createMockShare };
