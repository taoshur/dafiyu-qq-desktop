'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

function runNode(nodePath, script, args, { root, homeDir, timeoutMs = 180000 } = {}) {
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
    try { return JSON.parse(whole); } catch { /* try line mode */ }
  }
  const lines = String(result.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { return JSON.parse(lines[i]); } catch { /* continue */ }
  }
  if (result.stderr) {
    try { return JSON.parse(result.stderr.trim()); } catch { /* ignore */ }
  }
  return null;
}

function createWebWriteExecutor({ root, homeDir, nodePath = process.env.DOUYIN_NODE || process.execPath, log = () => {} } = {}) {
  async function comment({ awemeId, text, dryRun = true } = {}) {
    if (!awemeId) throw new Error('comment missing awemeId');
    if (!text || !String(text).trim()) throw new Error('comment missing text');
    fs.mkdirSync(homeDir, { recursive: true });
    const args = ['--aweme', String(awemeId), '--text', String(text).slice(0, 500)];
    if (dryRun) args.push('--dry');
    const result = await runNode(nodePath, 'tools/comment-api.mjs', args, { root, homeDir });
    const data = parseJsonOutput(result);
    if (!result.ok && (!data || data.ok !== false)) {
      throw new Error((result.stderr || result.stdout || '').split(/\r?\n/).slice(-2).join(' ') || 'comment failed');
    }
    if (data && data.ok === false) throw new Error(data.error || 'comment failed');
    log('douyin', `comment ${dryRun ? 'dry-run' : 'sent'} aweme=${awemeId}`);
    return data || { ok: true, dryRun };
  }

  async function dm({ toId, to, text, dryRun = true } = {}) {
    if (!text || !String(text).trim()) throw new Error('dm missing text');
    if (!toId && !to) throw new Error('dm missing recipient');
    fs.mkdirSync(homeDir, { recursive: true });
    const args = [];
    if (toId) args.push('--to-id', String(toId));
    else args.push('--to', String(to));
    args.push('--text', String(text).slice(0, 500));
    if (dryRun) args.push('--dry');
    const result = await runNode(nodePath, 'tools/im-send.mjs', args, { root, homeDir });
    const data = parseJsonOutput(result);
    if (!result.ok && (!data || data.ok !== false)) {
      throw new Error((result.stderr || result.stdout || '').split(/\r?\n/).slice(-2).join(' ') || 'dm failed');
    }
    if (data && data.ok === false) throw new Error(data.error || 'dm failed');
    log('douyin', `dm ${dryRun ? 'dry-run' : 'sent'} target=${toId || to}`);
    return data || { ok: true, dryRun };
  }

  return { comment, dm };
}

module.exports = { createWebWriteExecutor, parseJsonOutput };
