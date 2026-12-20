import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function diaryDbPath(repoRoot) {
  return path.join(repoRoot, 'state', 'diary.db');
}

function openDiaryDb(repoRoot) {
  const file = diaryDbPath(repoRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS diary_entries (
      date TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      mood TEXT NOT NULL DEFAULT '[]',
      highlights TEXT NOT NULL DEFAULT '[]',
      source_messages INTEGER NOT NULL DEFAULT 0,
      source_events INTEGER NOT NULL DEFAULT 0,
      source_facts INTEGER NOT NULL DEFAULT 0,
      model TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_diary_updated ON diary_entries(updated_at DESC);
  `);
  return db;
}

function parseJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function normalizeMood(mood) {
  const raw = Array.isArray(mood) ? mood : (typeof mood === 'string' ? mood.split(/[,，、\s]+/) : []);
  return [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))].slice(0, 3);
}

function normalizeHighlights(highlights) {
  const raw = Array.isArray(highlights) ? highlights : [];
  return raw.map((x) => String(x).trim()).filter(Boolean).slice(0, 8);
}

function upsertDiary(repoRoot, input) {
  const date = String(input?.date || '').trim();
  const body = String(input?.body || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日记日期必须是 YYYY-MM-DD');
  if (!body) throw new Error('日记正文不能为空');
  if (body.length > 5000) throw new Error('日记正文过长');
  const now = Date.now();
  const db = openDiaryDb(repoRoot);
  try {
    const existing = db.prepare('SELECT created_at FROM diary_entries WHERE date=?').get(date);
    db.prepare(`INSERT INTO diary_entries(date,title,body,mood,highlights,source_messages,source_events,source_facts,model,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(date) DO UPDATE SET title=excluded.title, body=excluded.body, mood=excluded.mood,
        highlights=excluded.highlights, source_messages=excluded.source_messages,
        source_events=excluded.source_events, source_facts=excluded.source_facts,
        model=excluded.model, updated_at=excluded.updated_at`)
      .run(
        date,
        String(input.title || '').trim().slice(0, 120),
        body,
        JSON.stringify(normalizeMood(input.mood)),
        JSON.stringify(normalizeHighlights(input.highlights)),
        Number(input.sourceMessages) || 0,
        Number(input.sourceEvents) || 0,
        Number(input.sourceFacts) || 0,
        String(input.model || ''),
        existing?.created_at || now,
        now
      );
    return getDiary(repoRoot, date);
  } finally {
    db.close();
  }
}

function getDiary(repoRoot, date) {
  const file = diaryDbPath(repoRoot);
  if (!fs.existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db.prepare('SELECT * FROM diary_entries WHERE date=?').get(String(date));
    if (!row) return null;
    return { ...row, mood: parseJson(row.mood, []), highlights: parseJson(row.highlights, []) };
  } finally {
    db.close();
  }
}

function listDiary(repoRoot, limit = 120) {
  const file = diaryDbPath(repoRoot);
  if (!fs.existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(`SELECT date,title,substr(body,1,180) AS preview,mood,source_messages,source_events,source_facts,created_at,updated_at
      FROM diary_entries ORDER BY date DESC LIMIT ?`).all(Math.max(1, Math.min(365, Number(limit) || 120)))
      .map((row) => ({ ...row, mood: parseJson(row.mood, []) }));
  } finally {
    db.close();
  }
}

export { diaryDbPath, openDiaryDb, upsertDiary, getDiary, listDiary, normalizeMood };
