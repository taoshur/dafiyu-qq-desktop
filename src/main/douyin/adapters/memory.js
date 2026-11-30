'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createMemoryBridge({ dbFile, ownerQQ = '', log = () => {} } = {}) {
  function open() {
    if (!dbFile || !fs.existsSync(dbFile)) throw new Error(`memory.db 不存在：${dbFile || '未配置'}`);
    const db = new DatabaseSync(dbFile);
    try { db.exec('PRAGMA busy_timeout = 3000'); } catch { /* older sqlite */ }
    return db;
  }

  async function writeCandidate(payload = {}) {
    if (!payload.dedupe_key) throw new Error('douyin candidate missing dedupe_key');
    const db = open();
    try {
      const existing = db.prepare(
        "SELECT id FROM memory_candidates WHERE dedupe_key=? AND source_type='douyin' AND status IN ('pending','applied') LIMIT 1"
      ).get(String(payload.dedupe_key));
      if (existing) return { ok: true, duplicate: true, id: Number(existing.id) };
      const now = Date.now();
      const info = db.prepare(`INSERT INTO memory_candidates
        (kind, summary, detail, participants, confidence, scope, visibility, dedupe_key, conv_key,
         source_type, status, created_at, happened_at, time_precision, quality)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'douyin', 'pending', ?, ?, ?, ?)`)
        .run(
          String(payload.kind || 'event'),
          String(payload.summary || '').slice(0, 500),
          String(payload.detail || '').slice(0, 4000),
          JSON.stringify(Array.isArray(payload.participants) ? payload.participants : []),
          Math.max(0, Math.min(1, Number(payload.confidence) || 0.5)),
          String(payload.scope || 'private'),
          String(payload.visibility || 'private'),
          String(payload.dedupe_key),
          String(payload.conv_key || 'douyin:feed'),
          now,
          now,
          'day',
          'douyin'
        );
      const id = Number(info.lastInsertRowid);
      log('douyin', `memory candidate written id=${id}`);
      return { ok: true, id };
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  }

  async function writeEvent(payload = {}) {
    if (!payload.dedupe_key) throw new Error('douyin event missing dedupe_key');
    const db = open();
    try {
      const existing = db.prepare("SELECT id FROM events WHERE source_key=? LIMIT 1").get(String(payload.dedupe_key));
      if (existing) return { ok: true, duplicate: true, id: Number(existing.id) };
      const now = Date.now();
      const scope = String(payload.scope && payload.scope !== 'private' ? payload.scope : (ownerQQ ? `private:${ownerQQ}` : 'global'));
      const info = db.prepare(`INSERT OR IGNORE INTO events
        (happened_at, time_precision, summary, detail, participants, scope, visibility,
         confidence, source_type, source_key, source_conv, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'douyin', ?, 'douyin:feed', ?)`)
        .run(
          now,
          'day',
          String(payload.summary || '').slice(0, 500),
          String(payload.detail || '').slice(0, 4000),
          JSON.stringify(Array.isArray(payload.participants) ? payload.participants : []),
          scope,
          String(payload.visibility || 'private'),
          Math.max(0, Math.min(1, Number(payload.confidence) || 0.5)),
          String(payload.dedupe_key),
          now
        );
      const id = Number(info.lastInsertRowid);
      log('douyin', `memory event written id=${id}`);
      return { ok: true, id };
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  }

  return { writeCandidate, writeEvent, dbFile };
}

module.exports = { createMemoryBridge };
