'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const TABLES = ['facts', 'events', 'messages', 'memory_candidates'];

function openReadOnly(file) {
  const db = new DatabaseSync(file);
  try { db.exec('PRAGMA busy_timeout = 3000'); db.exec('PRAGMA query_only = ON'); } catch { /* older sqlite */ }
  return db;
}

function countTables(db) {
  const counts = {};
  for (const table of TABLES) {
    try { counts[table] = Number(db.prepare(`SELECT COUNT(*) c FROM ${table}`).get()?.c) || 0; }
    catch { counts[table] = null; }
  }
  return counts;
}

function inspect(file) {
  const source = path.resolve(String(file || ''));
  if (!fs.existsSync(source)) throw new Error('找不到记忆数据库文件');
  if (!fs.statSync(source).isFile()) throw new Error('选择的不是文件');
  const db = openReadOnly(source);
  try {
    const integrity = String(db.prepare('PRAGMA integrity_check').get()?.integrity_check || '');
    if (integrity.toLowerCase() !== 'ok') throw new Error(`源数据库完整性检查失败：${integrity}`);
    const counts = countTables(db);
    return {
      ok: true,
      path: source,
      size: fs.statSync(source).size,
      counts,
      present: TABLES.filter((table) => counts[table] !== null),
      hasMemory: TABLES.some((table) => Number(counts[table]) > 0)
    };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

function snapshot(source, target) {
  const db = new DatabaseSync(source);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

function importQqbridgeMemory({ sourcePath, targetPath, backupDir = null } = {}) {
  const info = inspect(sourcePath);
  const target = path.resolve(String(targetPath || ''));
  if (!target) throw new Error('目标记忆数据库路径为空');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.import-${process.pid}-${Date.now()}.tmp`;
  let backupPath = null;
  try {
    snapshot(info.path, temp);
    const checkDb = openReadOnly(temp);
    try {
      const integrity = String(checkDb.prepare('PRAGMA integrity_check').get()?.integrity_check || '');
      if (integrity.toLowerCase() !== 'ok') throw new Error(`导入快照完整性检查失败：${integrity}`);
    } finally { checkDb.close(); }
    if (fs.existsSync(target) && fs.statSync(target).size > 0) {
      fs.mkdirSync(backupDir || path.dirname(target), { recursive: true });
      backupPath = path.join(backupDir || path.dirname(target), `memory-before-qqbridge-import-${Date.now()}.db`);
      fs.copyFileSync(target, backupPath);
    }
    fs.copyFileSync(temp, target);
    const after = inspect(target);
    return {
      ok: true,
      source: info.path,
      target,
      backupPath,
      counts: after.counts,
      size: after.size
    };
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
  }
}

module.exports = { inspect, importQqbridgeMemory, TABLES };
