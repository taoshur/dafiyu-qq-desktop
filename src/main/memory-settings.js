'use strict';

const fs = require('node:fs');
const path = require('node:path');

function configFile(repoRoot) {
  return path.join(repoRoot, 'config.json');
}

function readConfig(repoRoot) {
  try { return JSON.parse(fs.readFileSync(configFile(repoRoot), 'utf8')); } catch { return {}; }
}

function get(repoRoot) {
  const review = readConfig(repoRoot)?.socialV2?.memory?.autoReview || {};
  return {
    enabled: review.enabled === true,
    minConfidence: Number.isFinite(Number(review.minConfidence)) ? Number(review.minConfidence) : 0.55,
    maxPerDay: Number.isFinite(Number(review.maxPerDay)) ? Math.max(0, Number(review.maxPerDay)) : 0,
    kinds: Array.isArray(review.kinds) ? review.kinds.filter((x) => ['fact', 'event'].includes(x)) : ['fact', 'event']
  };
}

module.exports = { get };
