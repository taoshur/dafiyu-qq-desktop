'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

function runPython(pythonPath, script, { root, homeDir, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, DOUYIN_HOME: homeDir, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
    execFile(pythonPath, [script], { cwd: root, env, windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || ''), error });
    });
  });
}

function createDouyinNoticeReader({ root, homeDir, pythonPath, log = () => {} } = {}) {
  async function read() {
    if (!root) throw new Error('douyin upstream scripts not installed');
    if (!homeDir) throw new Error('douyin home directory missing');
    if (!pythonPath) throw new Error('douyin python not ready');
    fs.mkdirSync(homeDir, { recursive: true });
    const result = await runPython(pythonPath, 'tools/notice-read.py', { root, homeDir });
    const lines = String(result.stdout || '').trim().split(/\r?\n/).filter(Boolean);
    let data = null;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try { data = JSON.parse(lines.slice(i).join('\n')); break; } catch { /* continue */ }
    }
    if (!result.ok || !data) {
      throw new Error(String(result.stderr || result.stdout || 'notice read failed').split(/\r?\n/).slice(-2).join(' '));
    }
    const items = Array.isArray(data.items) ? data.items : [];
    log('douyin', `notices read items=${items.length} at=${data.at_n || 0}`);
    return { ...data, items };
  }
  return { read };
}

module.exports = { createDouyinNoticeReader };
