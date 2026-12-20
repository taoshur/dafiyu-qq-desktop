'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { redact } = require('../../core/logger');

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

function safeCommentDetail(value) {
  return redact(value).replace(/[\r\n]+/g, ' ').slice(0, 180);
}

function formatCommentReceipt(receipt) {
  return [
    receipt.stage && `阶段 ${receipt.stage}`,
    receipt.http != null && `HTTP ${receipt.http}`,
    receipt.statusCode != null && `抖音状态 ${receipt.statusCode}`,
    receipt.cid && `回执 ${receipt.cid}`,
    receipt.readback && `回读 ${receipt.readback}`,
    receipt.processCode != null && `进程 ${receipt.processCode}`
  ].filter(Boolean).join(' · ');
}

function createWebWriteExecutor({ root, homeDir, nodePath = process.env.DOUYIN_NODE || process.execPath, log = () => {} } = {}) {
  async function commentDirect({ awemeId, text, mention = null, root: rootCommentId = '', replyTo = '', url = '' } = {}) {
    if (!awemeId) throw new Error('commentDirect missing awemeId');
    if (!text || !String(text).trim()) throw new Error('commentDirect missing text');
    fs.mkdirSync(homeDir, { recursive: true });
    const args = ['--aweme', String(awemeId), '--text', String(text).slice(0, 500)];
    if (rootCommentId) args.push('--root', String(rootCommentId));
    if (replyTo) args.push('--reply-to', String(replyTo));
    if (url) args.push('--url', String(url));
    if (mention?.nick && mention?.uid) {
      args.push('--name', String(mention.nick), '--uid', String(mention.uid));
      if (mention.secUid) args.push('--sec-uid', String(mention.secUid));
    }
    const result = await runNode(nodePath, 'tools/comment-direct.mjs', args, { root, homeDir, timeoutMs: 120000 });
    const data = parseJsonOutput(result);
    const receipt = {
      cid: typeof data?.cid === 'string' && /^\d+$/.test(data.cid) ? data.cid : null,
      http: Number.isInteger(data?.http) ? data.http : null,
      statusCode: /^-?\d+$/.test(String(data?.status_code ?? '')) ? Number(data.status_code) : null,
      stage: safeCommentDetail(data?.stage),
      readback: safeCommentDetail(data?.readback),
      processCode: result.ok ? null : result.error?.killed ? 'timeout' : result.code
    };
    if (data?.ok === true && receipt.cid) {
      log('douyin', `direct comment sent aweme=${awemeId} ${formatCommentReceipt(receipt)}`);
      return { ...data, receipt };
    }

    const detail = safeCommentDetail(data?.status_msg) || safeCommentDetail(data?.error);
    const delivery = data?.delivery === 'rejected' || ['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(result.code)
      ? 'rejected' : 'unknown';
    const message = [detail || (delivery === 'rejected' ? '评论未提交或被拒绝' : '评论提交结果待确认'), formatCommentReceipt(receipt)]
      .filter(Boolean).join(' · ');
    throw Object.assign(new Error(message), { delivery, receipt });
  }

  async function dm({ toId, to, text } = {}) {
    if (!text || !String(text).trim()) throw new Error('dm missing text');
    if (!toId && !to) throw new Error('dm missing recipient');
    fs.mkdirSync(homeDir, { recursive: true });
    const args = [];
    if (toId) args.push('--to-id', String(toId));
    else args.push('--to', String(to));
    args.push('--text', String(text).slice(0, 500));
    const result = await runNode(nodePath, 'tools/im-send.mjs', args, { root, homeDir });
    const data = parseJsonOutput(result);
    if (!result.ok && (!data || data.ok !== false)) {
      throw new Error((result.stderr || result.stdout || '').split(/\r?\n/).slice(-2).join(' ') || 'dm failed');
    }
    if (data && data.ok === false) throw new Error(data.error || 'dm failed');
    log('douyin', `dm sent target=${toId || to}`);
    return data || { ok: true };
  }

  async function shareCard({ awemeId, toId, toNick } = {}) {
    if (!awemeId) throw new Error('shareCard missing awemeId');
    if (!toId || !toNick) throw new Error('shareCard missing friend');
    fs.mkdirSync(homeDir, { recursive: true });
    const args = [String(awemeId), String(toNick), '--to-id', String(toId)];
    const result = await runNode(nodePath, 'tools/card-share.mjs', args, { root, homeDir, timeoutMs: 180000 });
    const data = parseJsonOutput(result);
    if (!result.ok && (!data || data.ok !== true)) {
      throw new Error((result.stderr || result.stdout || '').split(/\r?\n/).slice(-2).join(' ') || 'card share failed');
    }
    if (data && data.ok === false) throw new Error(data.error || 'card share failed');
    log('douyin', `card shared aweme=${awemeId} to=${toNick}`);
    return data || { ok: true };
  }

  return { commentDirect, dm, shareCard };
}

module.exports = { createWebWriteExecutor, parseJsonOutput };
