'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync, backup } = require('node:sqlite');
const { readJsonSafe } = require('./paths');

// r10 sorts after r9. An unknown fork must never be overwritten by an automatic comparison.
function bridgeVersion(value) {
  const found = /^v?(\d+)\.(\d+)\.(\d+)(?:-r(\d+)(?:-custom\.(\d+))?)?$/.exec(String(value || ''));
  if (!found) return null;
  const nums = found.slice(1).map(x => x === undefined ? 0 : Number(x));
  if (!nums.every(Number.isSafeInteger) || !nums.slice(0, 3).some(Boolean)) return null;
  if (!found[4]) nums[3] = Infinity;
  return nums;
}

function canUpgrade(current, target) {
  const a = bridgeVersion(current);
  const b = bridgeVersion(target);
  if (!a || !b) return false;
  const i = a.findIndex((x, n) => x !== b[n]);
  return i !== -1 && a[i] < b[i];
}

function digest(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function protectedDigest(root) {
  const list = [];
  function collect(relative) {
    const file = path.join(root, relative);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const item of fs.readdirSync(file).sort()) collect(path.join(relative, item));
    } else if (stat.isFile()) list.push([relative, digest(file)]);
    else throw new Error('配置或角色目录包含链接，请先手动备份并核对路径');
  }
  collect('config.json');
  collect('roles');
  return list;
}

function memoryInfo(root, check = false) {
  const config = readJsonSafe(path.join(root, 'config.json'), null);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('原桥接配置缺失或格式无效');
  const file = path.resolve(root, config.socialV2?.memory?.dbPath || 'state/memory.db');
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return { file, exists: false };
  if (!stat.isFile() || !stat.size) throw new Error('记忆库为空或不是普通文件，请核对后再升级');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=2000');
    if (check && db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
      throw new Error('记忆库完整性检查未通过');
    }
    const counts = {};
    for (const table of ['facts', 'events', 'memory_candidates', 'messages']) {
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
        counts[table] = db.prepare('SELECT count(*) AS n FROM ' + table).get().n;
      }
    }
    return { file, exists: true, counts };
  } finally { db.close(); }
}

async function snapshot(root, dir, changed) {
  const files = protectedDigest(root);
  const memory = memoryInfo(root, true);
  const target = path.join(dir, '.migration');
  fs.mkdirSync(target);
  for (const [rel, hash] of files) {
    const copy = path.join(target, 'personal', rel);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(path.join(root, rel), copy);
    if (digest(copy) !== hash) throw new Error('备份期间配置发生变化，请重新确认');
  }
  if (memory.exists) {
    const copy = path.join(target, 'memory.db');
    const db = new DatabaseSync(memory.file, { readOnly: true });
    try { await backup(db, copy); } finally { db.close(); }
    const verify = new DatabaseSync(copy, { readOnly: true });
    try {
      if (verify.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('备份的记忆库无法通过校验');
    } finally { verify.close(); }
  }
  fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify({ files, memory, changed }, null, 2));
  return { files, memory };
}

function verifyPersonal(root, before) {
  if (JSON.stringify(protectedDigest(root)) !== JSON.stringify(before.files)) {
    throw new Error('原配置或角色文件发生变化');
  }
  const after = memoryInfo(root, true);
  if (before.memory.file !== after.file || (before.memory.exists && !after.exists)) throw new Error('记忆库路径或文件发生变化');
  for (const [table, count] of Object.entries(before.memory.counts || {})) {
    if (!(after.counts?.[table] >= count)) throw new Error('原记忆表缺失或记录减少');
  }
  return after;
}

module.exports = { canUpgrade, digest, protectedDigest, memoryInfo, snapshot, verifyPersonal };
