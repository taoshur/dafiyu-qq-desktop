'use strict';

const fs = require('node:fs');
const path = require('node:path');

function read(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

class ShareQueue {
  constructor({ file, maxEntries = 50 } = {}) {
    this.file = file;
    this.maxEntries = Math.max(1, Number(maxEntries) || 50);
    const stored = read(file, []);
    this.items = Array.isArray(stored) ? stored : [];
  }

  enqueue(item) {
    const key = item.key || item.finding?.awemeId || item.finding?.url;
    if (!key) return false;
    if (this.items.some((entry) => entry.key === key)) return false;
    this.items.push({ ...item, key, queuedAt: Date.now() });
    while (this.items.length > this.maxEntries) this.items.shift();
    write(this.file, this.items);
    return true;
  }

  list() {
    return this.items.slice();
  }

  async drain(transport) {
    const remaining = [];
    let sent = 0;
    for (const item of this.items) {
      try {
        await transport.send(item);
        sent += 1;
      } catch {
        remaining.push(item);
      }
    }
    this.items = remaining;
    write(this.file, this.items);
    return { sent, remaining: this.items.length };
  }
}

module.exports = { ShareQueue };
