'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { readJsonSafe } = require('./paths');

function memoryInfo(root) {
  const config = readJsonSafe(path.join(root, 'config.json'), null);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('原桥接配置缺失或格式无效');
  const file = path.resolve(root, config.socialV2?.memory?.dbPath || 'state/memory.db');
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return { file, exists: false };
  if (!stat.isFile() || !stat.size) throw new Error('记忆库为空或不是普通文件，请核对原项目的记忆库路径');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=2000');
    const counts = {};
    for (const table of ['facts', 'events', 'memory_candidates', 'messages']) {
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
        counts[table] = db.prepare('SELECT count(*) AS n FROM ' + table).get().n;
      }
    }
    return { file, exists: true, counts };
  } finally { db.close(); }
}

module.exports = { memoryInfo };
