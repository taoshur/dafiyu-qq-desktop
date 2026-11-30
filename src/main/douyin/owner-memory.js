'use strict';

const { DatabaseSync } = require('node:sqlite');

/**
 * Read the owner's long-lived memory so Douyin DM replies do not start from
 * zero. Memory V4 stores owner facts/events in qqbridge/state/memory.db.
 * This adapter is read-only and intentionally returns a compact prompt block.
 */
function createOwnerMemory({ dbFile, ownerQQ, ownerName = '主人', log = () => {} } = {}) {
  let cached = null;
  let cachedAt = 0;

  function build() {
    if (!dbFile) return { text: '', facts: 0, events: 0 };
    let db;
    try {
      db = new DatabaseSync(dbFile);
      const facts = db.prepare(`
        SELECT subject_name, attr, value, confidence
        FROM facts
        WHERE status = 'active'
          AND (subject_qq = ? OR subject_name = ?)
        ORDER BY COALESCE(updated_at, created_at) DESC
        LIMIT 10
      `).all(String(ownerQQ || ''), String(ownerName || '主人'));
      const events = db.prepare(`
        SELECT summary, happened_at
        FROM events
        WHERE scope = ?
        ORDER BY COALESCE(happened_at, created_at) DESC
        LIMIT 4
      `).all(`private:${ownerQQ || ''}`);
      const lines = [];
      const usefulFacts = facts.filter((row) => Number(row.confidence) >= 0.55).slice(0, 10);
      if (usefulFacts.length) {
        lines.push('你记得关于主人的事实（只是背景，不要硬套到当前问题上）：');
        for (const row of usefulFacts) {
          const value = String(row.value || '').replace(/\s+/g, ' ').slice(0, 120);
          if (value) lines.push(`- ${String(row.attr || '偏好')}：${value}`);
        }
      }
      if (events.length) {
        lines.push('最近和主人有关的事：');
        for (const row of events) {
          const summary = String(row.summary || '').replace(/\s+/g, ' ').slice(0, 120);
          if (summary) lines.push(`- ${summary}`);
        }
      }
      const text = lines.length
        ? `【你和主人的关系】主人是${ownerName}。你不是第一次见她/他，不要装作不认识，也不要重新自我介绍。\n记忆只用来理解背景；只回答当前最新一句，不要复述旧回答或旧事实。\n${lines.join('\n')}`
        : `【你和主人的关系】主人是${ownerName}。不要装作不认识。`;
      return { text, facts: facts.length, events: events.length };
    } catch (error) {
      log('douyin', `owner memory read failed: ${error.message}`);
      return { text: '', facts: 0, events: 0 };
    } finally {
      try { db?.close(); } catch { /* ignore */ }
    }
  }

  function get() {
    const now = Date.now();
    if (!cached || now - cachedAt > 60000) {
      cached = build();
      cachedAt = now;
    }
    return cached;
  }

  return { get };
}

module.exports = { createOwnerMemory };
