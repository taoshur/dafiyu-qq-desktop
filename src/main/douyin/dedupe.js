'use strict';

const fs = require('node:fs');
const path = require('node:path');

function normalizeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    url.hash = '';
    url.search = '';
    return url.toString();
  } catch {
    return raw.split('?')[0].split('#')[0];
  }
}

function findingKey(finding = {}) {
  const id = String(finding.awemeId || '').trim();
  if (id) return `douyin:${id}`;
  const url = normalizeUrl(finding.url);
  if (url) return `douyin:url:${url}`;
  return '';
}

class MemorySeenStore {
  constructor({ maxEntries = 5000 } = {}) {
    this.maxEntries = Math.max(1, Number(maxEntries) || 5000);
    this.entries = new Map();
  }

  has(key) {
    const value = this.entries.get(key);
    if (!value) return false;
    this.entries.delete(key);
    this.entries.set(key, Date.now());
    return true;
  }

  add(key, at = Date.now()) {
    if (!key) return;
    this.entries.delete(key);
    this.entries.set(key, at);
    while (this.entries.size > this.maxEntries) {
      this.entries.delete(this.entries.keys().next().value);
    }
  }

  snapshot() {
    return Object.fromEntries(this.entries);
  }
}

class JsonSeenStore extends MemorySeenStore {
  constructor({ file, maxEntries = 5000 } = {}) {
    super({ maxEntries });
    this.file = file;
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const entries = data && typeof data === 'object' ? Object.entries(data) : [];
      for (const [key, at] of entries.slice(-this.maxEntries)) {
        if (key) this.entries.set(String(key), Number(at) || Date.now());
      }
    } catch { /* first run or corrupt cache: rebuild */ }
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(this.snapshot(), null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, this.file);
    } catch { /* cache is best-effort; a failed write must not fail the round */ }
  }

  add(key, at = Date.now()) {
    super.add(key, at);
    this.save();
  }
}

function dedupeFindings(findings, seen) {
  const unique = [];
  const local = new Set();
  for (const finding of Array.isArray(findings) ? findings : []) {
    const key = findingKey(finding);
    if (!key || local.has(key)) continue;
    if (seen && typeof seen.has === 'function' && seen.has(key)) continue;
    local.add(key);
    unique.push({ ...finding, key });
  }
  return unique;
}

module.exports = { normalizeUrl, findingKey, MemorySeenStore, JsonSeenStore, dedupeFindings };
