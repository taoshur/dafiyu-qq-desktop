'use strict';

const fs = require('node:fs');
const path = require('node:path');

function read(file, maxEntries) {
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
    return lines.slice(-Math.max(1, maxEntries)).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

function createActivityLog({ file, maxEntries = 200 } = {}) {
  const limit = Math.max(1, Number(maxEntries) || 200);
  function append(entry) {
    const item = { at: Date.now(), ...entry };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify(item) + '\n', 'utf8');
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
      if (lines.length > limit * 2) {
        const tmp = `${file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, lines.slice(-limit).join('\n') + '\n', 'utf8');
        fs.renameSync(tmp, file);
      }
    } catch { /* logging must never break a write */ }
    return item;
  }
  function list(n = 20, offset = 0) {
    const all = read(file, limit);
    const start = Math.max(0, Number(offset) || 0);
    return all.slice(Math.max(0, all.length - start - Math.max(1, Number(n) || 20)), all.length - start).reverse();
  }
  function count() {
    try { return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).length; } catch { return 0; }
  }
  return { append, list, count };
}

module.exports = { createActivityLog };
