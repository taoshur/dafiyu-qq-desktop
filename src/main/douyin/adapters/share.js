'use strict';

const fs = require('node:fs');
const path = require('node:path');

function readConsoleToken(repoRoot) {
  try {
    return fs.readFileSync(path.join(repoRoot, 'state', 'console-token'), 'utf8').trim();
  } catch {
    return '';
  }
}

function createQqbridgeShare({ repoRoot, port = 3100, log = () => {} } = {}) {
  async function send({ ownerQQ, text } = {}) {
    const token = readConsoleToken(repoRoot);
    if (!token) throw new Error('qqbridge console-token 不存在');
    const response = await fetch(`http://127.0.0.1:${port}/api/test-send`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-console-token': token
      },
      body: JSON.stringify({ kind: 'private', id: Number(ownerQQ), message: String(text || '').slice(0, 520) }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok !== true) throw new Error(data.error || `qqbridge send HTTP ${response.status}`);
    log('douyin', `share sent owner=${ownerQQ}`);
    return data;
  }
  return { send };
}

module.exports = { createQqbridgeShare, readConsoleToken };
