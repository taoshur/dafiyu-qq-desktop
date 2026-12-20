'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readJsonSafe } = require('./paths');

async function readBridgeStatus(repoRoot, port) {
  const config = readJsonSafe(path.join(repoRoot, 'config.json'), null);
  let token = String(config?.consoleToken ?? '').trim();
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
    try { token = fs.readFileSync(path.join(repoRoot, 'state', 'console-token'), 'utf8').trim(); }
    catch { return null; }
  }
  if (!token || !Number.isInteger(port) || port < 1 || port > 65535) return null;

  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/status`, {
      headers: { 'x-console-token': token },
      redirect: 'error',
      signal: AbortSignal.timeout(1800)
    });
    if (!response.ok) return null;
    const status = await response.json();
    return typeof status?.dshReady === 'boolean' && typeof status?.mode === 'string' ? status : null;
  } catch {
    return null;
  }
}

function qqReadiness(status, consoleOpen) {
  if (!consoleOpen) return { state: 'offline', label: '桥接未就绪' };
  const qq = status?.snowluma;
  if (qq?.connected === false) return { state: 'offline', label: '桥接未连接 QQ 网关' };
  if (qq?.accountOnline === false) return { state: 'offline', label: 'QQ 账号离线', needsLogin: true };
  if (qq?.good === false || qq?.silent === true || qq?.degraded === true) {
    return { state: 'degraded', label: 'QQ 接收链路异常' };
  }
  if (qq?.connected === true && qq?.accountOnline === true && qq?.good === true) {
    return { state: 'ready', label: 'QQ 已连接' };
  }
  return { state: 'unknown', label: 'QQ 连接待确认' };
}

module.exports = { readBridgeStatus, qqReadiness };
