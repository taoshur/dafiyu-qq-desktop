'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

function runNode(nodePath, script, args, { root, homeDir, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      DOUYIN_HOME: homeDir,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1'
    };
    const base = path.basename(String(nodePath)).toLowerCase();
    if (base !== 'node.exe' && base !== 'node') env.ELECTRON_RUN_AS_NODE = '1';
    execFile(nodePath, [script, ...args], { cwd: root, env, windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, code: error?.code || 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error });
    });
  });
}

function parseJsonOutput(result) {
  const whole = String(result.stdout || '').trim();
  if (whole) {
    try { return JSON.parse(whole); } catch { /* line mode */ }
  }
  const lines = String(result.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { return JSON.parse(lines[i]); } catch { /* continue */ }
  }
  return null;
}

function createDouyinCommentReader({ root, homeDir, nodePath = process.env.DOUYIN_NODE || process.execPath, log = () => {} } = {}) {
  async function read({ awemeId, url = '', limit = 8, workOnly = false } = {}) {
    if (!awemeId) throw new Error('comment reader missing awemeId');
    if (!root) throw new Error('douyin upstream scripts not installed');
    if (!homeDir) throw new Error('douyin home directory missing');
    fs.mkdirSync(homeDir, { recursive: true });
    const urls = [];
    if (url) {
      urls.push(String(url));
      const noteUrl = String(url).replace('/video/', '/note/');
      if (!workOnly && noteUrl !== String(url)) urls.push(noteUrl);
    }
    let lastError = null;
    for (const pageUrl of (urls.length ? urls : [''])) {
      const args = ['--aweme', String(awemeId), '--limit', String(Math.max(1, Math.min(20, Number(limit) || 8)))];
      if (pageUrl) args.push('--url', pageUrl);
      if (workOnly) args.push('--work-only');
      const result = await runNode(nodePath, 'tools/comments-read.mjs', args, {
        root, homeDir, timeoutMs: workOnly ? 18_000 : 120_000
      });
      const data = parseJsonOutput(result);
      if (result.ok && data && data.ok === true) {
        const comments = Array.isArray(data.comments) ? data.comments.filter((c) => c && c.text).slice(0, 20) : [];
        log('douyin', `comments read aweme=${awemeId} count=${comments.length}`);
        return { ...data, comments };
      }
      lastError = data?.error || (result.stderr || result.stdout || '').split(/\r?\n/).slice(-2).join(' ') || 'comment read failed';
    }
    throw new Error(lastError || 'comment read failed');
  }
  return { read };
}

module.exports = { createDouyinCommentReader, parseJsonOutput };
