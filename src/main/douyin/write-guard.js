'use strict';

const { DailyLimiter, Cooldown } = require('./rate-limit');

const ACTIONS = Object.freeze({
  comment: { enabled: (config) => config.writes.comments, limit: (config) => config.writes.maxCommentsPerDay },
  dm: { enabled: (config) => config.writes.dm, limit: (config) => config.writes.maxDmsPerDay }
});

function createWriteGuard({ config, clock = () => Date.now(), log = () => {} } = {}) {
  const limiter = new DailyLimiter({ clock });
  const cooldown = new Cooldown({ clock });

  function authorize(action, { confirm = false, key = '', cooldownMs = 0 } = {}) {
    const rule = ACTIONS[action];
    if (!rule) return { ok: false, reason: 'unknown-action' };
    if (config.dryRun) return { ok: false, reason: 'dry-run' };
    if (!rule.enabled(config)) return { ok: false, reason: 'disabled' };
    if (config.writes.requireConfirm && confirm !== true) return { ok: false, reason: 'confirm-required' };
    const limit = Number(rule.limit(config)) || 0;
    if (!limiter.canTake(action, limit)) return { ok: false, reason: 'daily-limit' };
    if (cooldownMs > 0 && key && !cooldown.canUse(`${action}:${key}`, cooldownMs)) {
      return { ok: false, reason: 'cooldown' };
    }
    return { ok: true, dryRun: false };
  }

  function consume(action, key = '') {
    const rule = ACTIONS[action];
    if (!rule) return false;
    const ok = limiter.take(action, Number(rule.limit(config)) || 0);
    if (ok && key) cooldown.use(`${action}:${key}`);
    if (ok) log('douyin', `write consumed: ${action}${key ? ` (${key})` : ''}`);
    return ok;
  }

  return { authorize, consume, limiter, cooldown, actions: Object.keys(ACTIONS) };
}

module.exports = { createWriteGuard };
