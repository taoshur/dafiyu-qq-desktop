'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { readProjectConfig } = require('./paths');
const { readBridgeStatus, qqReadiness } = require('./bridge-readiness');
const { getSingingStatus } = require('./singing');
const { listProcessDetails, verifyProcess, samePath, commandMatchesSignature } = require('./proc');

function tcpProbe(port, host = '127.0.0.1', timeoutMs = 700) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    if (!Number.isInteger(port) || port < 1 || port > 65535) finish(false);
    else socket.connect(port, host);
  });
}

function run(cmd, args, timeoutMs = 4000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolve({ ok: !error, stdout: String(stdout || '') });
    });
  });
}

let processCache = { at: 0, list: [] };
async function listProcesses(maxAgeMs = 3000) {
  if (Date.now() - processCache.at < maxAgeMs) return processCache.list;
  const { stdout } = await run('tasklist', ['/FO', 'CSV', '/NH']);
  const list = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.match(/"([^"]*)"/g);
    if (!parts || parts.length < 2) continue;
    const name = parts[0].replace(/^"|"$/g, '');
    const pid = Number(parts[1].replace(/^"|"$/g, ''));
    if (Number.isInteger(pid) && pid > 0) list.push({ name, pid });
  }
  processCache = { at: Date.now(), list };
  return list;
}

async function readListeners() {
  const { ok, stdout } = await run('netstat', ['-ano', '-p', 'tcp']);
  const byPort = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
    if (!m) continue;
    const host = m[1];
    if (host !== '127.0.0.1' && host !== '0.0.0.0') continue;
    const port = Number(m[2]);
    const pid = Number(m[3]);
    if (host === '127.0.0.1' || !byPort.has(port)) byPort.set(port, pid);
  }
  return { ok, byPort };
}

async function netstatListeners() {
  return (await readListeners()).byPort;
}

let dshCache = { at: 0, key: '', result: null };
async function discoverDshPort(listeners, maxAgeMs = 5000, processStarts = []) {
  const candidates = [...listeners.entries()].sort(([a], [b]) => b - a);
  if (!candidates.length) return null;
  const key = JSON.stringify([candidates, processStarts]);
  if (key === dshCache.key && Date.now() - dshCache.at < maxAgeMs) return dshCache.result;
  const matches = await Promise.all(candidates.map(async ([port, pid]) => {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(400), redirect: 'manual' });
      if (res.status === 401 && /dsh web authentication required/i.test(await res.text())) {
        return { port, pid };
      }
      await res.body?.cancel();
    } catch {
      /* 忽略不可探测端口 */
    }
    return null;
  }));
  const found = matches.find(Boolean) || null;
  dshCache = { at: Date.now(), key, result: found };
  return found;
}

function readLockPid(repoRoot) {
  try {
    const raw = fs.readFileSync(path.join(repoRoot, 'state', 'bridge.lock'), 'utf8').trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function fileInfo(file) {
  try {
    const stat = fs.statSync(file);
    return { exists: true, size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return { exists: false, size: 0, mtimeMs: 0 };
  }
}

function dirWritable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function systemNodeVersion() {
  const { ok, stdout } = await run('node', ['-v'], 2000);
  const version = stdout.trim();
  return ok && /^v\d+\./.test(version) ? version : null;
}

function envChecks(settings, projectCfg, runtime = {}) {
  const repo = settings.repoRoot;
  const checks = [];
  const add = (id, label, state, detail, hint = '') => checks.push({ id, label, state, detail, hint });

  const nodeVersion = runtime.nodeVersion || process.versions.node;
  const major = Number(String(nodeVersion).replace(/^v/, '').split('.')[0]);
  add('node', 'Node.js 运行时（系统）', major >= 22 ? 'ok' : 'warn', `${nodeVersion}${runtime.nodeVersion ? '' : '（Electron 内置）'}`,
    major >= 22 ? '' : '需要 Node.js 22.13 及以上');

  add('repo', 'qq-bridge 目录', fs.existsSync(path.join(repo, 'package.json')) ? 'ok' : 'bad', repo);

  const cfgFile = path.join(repo, 'config.json');
  add('config', 'config.json', projectCfg.valid ? 'ok' : projectCfg.exists ? 'warn' : 'bad',
    projectCfg.valid ? '已加载（端口/开关已读取，令牌不外泄）' : projectCfg.exists ? '存在但不是合法 JSON' : '未找到',
    projectCfg.valid ? '' : '检查 config.json 语法；修改前请先备份');

  const deps = ['@snowluma/sdk', '@snowluma/mcp', 'js-yaml'];
  const missing = deps.filter((dep) => !fs.existsSync(path.join(repo, 'node_modules', dep)));
  add('deps', '运行依赖', missing.length === 0 ? 'ok' : 'bad',
    missing.length === 0 ? 'node_modules 完整' : `缺少 ${missing.join(', ')}`, missing.length ? '在项目目录执行 npm install' : '');

  const stateDir = path.join(repo, 'state');
  add('state', 'state 目录可写', dirWritable(stateDir) ? 'ok' : 'warn', stateDir, dirWritable(stateDir) ? '' : '桥接需要写入状态与日志');

  const mem = fileInfo(path.join(stateDir, 'memory.db'));
  add('memory', '记忆数据库', mem.exists ? 'ok' : 'warn',
    mem.exists ? `memory.db ${(mem.size / 1024).toFixed(0)} KB（另有 WAL）` : '尚未创建', mem.exists ? '' : '首次启动桥接后会创建');

  add('backups', '备份目录', dirWritable(path.join(repo, 'backups')) ? 'ok' : 'warn', path.join(repo, 'backups'));

  const sl = settings.snowlumaRoot;
  add('snowluma', 'SnowLuma 安装', fs.existsSync(path.join(sl, 'index.mjs')) && fs.existsSync(path.join(sl, 'node.exe')) ? 'ok' : 'bad', sl);

  add('dsh', 'DSH 桌面应用', fs.existsSync(settings.dshExe) ? 'ok' : 'warn', settings.dshExe, fs.existsSync(settings.dshExe) ? '' : '可在设置里改成实际安装路径');

  return checks;
}

function summarizeServices(settings, { details, records, portStates, dshPort, bridgeStatus, lockPid }) {
  const processByPid = new Map((details || []).map((item) => [item.pid, item]));
  const listeningProcess = (endpoint) => processByPid.get(endpoint.pid);
  const ownedRoot = (id) => verifyProcess(records[id], details || []).ok ? processByPid.get(records[id].pid) : null;
  const belongsTo = (item, root) => Boolean(item && root && (
    item.pid === root.pid || (item.parentPid === root.pid && item.startMs >= root.startMs)
  ));
  const service = (id, state, detail, instance, endpoints, root, related = []) => ({
    id,
    state,
    detail,
    pid: instance?.pid ?? root?.pid ?? null,
    ports: endpoints.map(({ port }) => port),
    endpoints,
    owned: Boolean(root && related.every((item) => belongsTo(item, root))),
    instanceDetected: Boolean(instance || root)
  });

  const [http, ws, webui, consoleEndpoint, relay] = portStates;
  const snowRoot = ownedRoot('snowluma');
  const snowProcesses = [http, ws, webui].filter(({ open }) => open).map(listeningProcess);
  const snowExe = path.join(settings.snowlumaRoot, 'node.exe');
  const isSnow = (item) => samePath(item?.exe, snowExe) && commandMatchesSignature(item.cmdline, 'index.mjs');
  const snowProc = snowProcesses.find(isSnow);
  const snowUnverified = snowProcesses.some((item) => !isSnow(item));
  const splitSnow = http.open && ws.open && http.pid !== ws.pid;
  const snowResult = snowUnverified ? ['degraded', '有端口在监听，尚未确认全部属于当前 SnowLuma']
    : splitSnow ? ['degraded', 'HTTP 和 WebSocket 由不同进程监听']
      : http.open && ws.open ? ['running', 'OneBot v11 · HTTP 和 WebSocket 已就绪']
        : http.open || ws.open ? ['degraded', 'OneBot HTTP 和 WebSocket 尚未全部就绪']
          : webui.open ? ['starting', 'WebUI 在线 · 等待 QQ 登录或 OneBot 端口就绪']
            : snowRoot ? ['starting', '进程已启动 · 等待监听端口']
              : details ? ['stopped', '未检测到 SnowLuma 监听'] : ['unknown', '暂时无法读取本机进程'];

  const dshRoot = ownedRoot('dsh');
  const dshProcess = (details || []).find((item) => item.pid === dshPort?.pid)
    || (details || []).find((item) => samePath(item.exe, settings.dshExe));
  const dshResult = dshPort ? ['running', 'Web 接口已就绪']
    : dshProcess ? ['starting', '桌面进程已启动 · Web 接口待确认']
      : details ? ['stopped', '未检测到 DeepSeek Harness'] : ['unknown', '暂时无法读取本机进程'];
  const dshEndpoints = dshPort ? [{ label: 'Web', port: dshPort.port, open: true, pid: dshPort.pid }] : [];

  const bridgeRoot = ownedRoot('bridge');
  const isBridge = (item) => commandMatchesSignature(item?.cmdline, 'bridge.js');
  const lockProc = processByPid.get(lockPid);
  const bridgeLock = isBridge(lockProc) ? lockProc : null;
  const bridgeProc = listeningProcess(consoleEndpoint);
  const relayProc = listeningProcess(relay);
  const consoleConflict = Boolean(bridgeLock && consoleEndpoint.pid && bridgeLock.pid !== consoleEndpoint.pid);
  const consoleVerified = Boolean(consoleEndpoint.open && bridgeStatus && isBridge(bridgeProc) && !consoleConflict);
  const relaySignature = commandMatchesSignature(relayProc?.cmdline, 'dsh-port-proxy.mjs');
  const relayReady = relay.open && relaySignature && bridgeProc?.parentPid > 0 &&
    bridgeProc.parentPid === relayProc.parentPid;
  const bridgeResult = consoleVerified
    ? relayReady ? ['running', '控制台和 DSH 中继已就绪']
      : ['degraded', relay.open ? '控制台已验证 · DSH 中继归属待确认' : '控制台已验证 · DSH 中继未监听']
    : consoleEndpoint.open ? ['degraded', consoleConflict
      ? '控制台监听进程与桥接锁不一致' : '控制台端口已占用 · 桥接状态未验证']
      : relay.open && !relaySignature ? ['degraded', 'DSH 中继端口已占用 · 监听进程归属待确认']
        : relay.open || bridgeLock || bridgeRoot ? ['starting', '检测到进程或中继端口 · 等待控制台就绪']
          : details ? ['stopped', '未检测到桥接控制台或 DSH 中继'] : ['unknown', '暂时无法读取本机进程'];
  const bridgeInstance = consoleVerified ? bridgeProc : bridgeLock;
  const bridgeRelated = [consoleEndpoint, relay].filter(({ open }) => open).map(listeningProcess);
  if (bridgeLock && !consoleEndpoint.open) bridgeRelated.push(bridgeLock);

  return [
    { ...service('snowluma', ...snowResult, snowProc, [http, ws, webui], snowRoot, snowProcesses), name: 'SnowLuma', role: 'QQ 网关' },
    { ...service('dsh', ...dshResult, dshProcess, dshEndpoints, dshRoot, dshProcess ? [dshProcess] : []), name: 'DeepSeek Harness', role: '智能体宿主' },
    { ...service('bridge', ...bridgeResult, bridgeInstance, [consoleEndpoint, relay], bridgeRoot, bridgeRelated), name: 'qq-bridge', role: '消息桥接', consoleVerified }
  ];
}

async function buildSnapshot(settings, { mockMode = true, records = {} } = {}) {
  const started = Date.now();
  const projectCfg = readProjectConfig(settings.repoRoot);
  const ports = projectCfg.ports || { snowlumaHttp: 3000, snowlumaWs: 3001, dshRelay: 3080, console: 3100 };

  const lockPid = readLockPid(settings.repoRoot);
  const expectedPorts = [
    ['HTTP', ports.snowlumaHttp], ['WebSocket', ports.snowlumaWs], ['WebUI', 5099],
    ['控制台', ports.console], ['DSH 中继', ports.dshRelay]
  ];
  const [openStates, listeners, nodeVersion] = await Promise.all([
    Promise.all(expectedPorts.map(([, port]) => tcpProbe(port))),
    readListeners(),
    systemNodeVersion()
  ]);

  const portStates = expectedPorts.map(([label, port], index) => ({
    label, port, open: openStates[index], pid: openStates[index] ? listeners.byPort.get(port) || null : null
  }));
  const pids = [...new Set([
    ...portStates.map(({ pid }) => pid), lockPid,
    ...Object.values(records).map((record) => record?.pid)
  ].filter(Boolean))];
  const consoleOpen = portStates[3].open;
  const [details, bridgeStatus] = await Promise.all([
    listeners.ok ? listProcessDetails({ pids, imageName: path.basename(settings.dshExe), timeoutMs: 3000 }).catch(() => null) : null,
    consoleOpen ? readBridgeStatus(settings.repoRoot, ports.console) : null
  ]);
  const dshCandidates = (details || []).filter((item) => samePath(item.exe, settings.dshExe));
  const dshIds = new Set(dshCandidates.map(({ pid }) => pid));
  const dshListeners = new Map([...listeners.byPort].filter(([, pid]) => dshIds.has(pid)));
  const dshStarts = dshCandidates.map(({ startMs }) => startMs).sort((a, b) => a - b);
  const dshPort = await discoverDshPort(dshListeners, 5000, dshStarts);
  const services = summarizeServices(settings, { details, records, portStates, dshPort, bridgeStatus, lockPid });
  const dshProc = dshCandidates.find((item) => item.pid === dshPort?.pid) || dshCandidates[0];
  const trustedBridgeStatus = services.find(({ id }) => id === 'bridge').consoleVerified ? bridgeStatus : null;
  const qq = qqReadiness(trustedBridgeStatus, consoleOpen);

  return {
    at: Date.now(),
    elapsedMs: Date.now() - started,
    mockMode,
    services,
    qq,
    singing: getSingingStatus(settings.repoRoot, trustedBridgeStatus, qq),
    ports,
    dsh: {
      process: dshProc ? { pid: dshProc.pid, name: dshProc.name } : null,
      port: dshPort ? dshPort.port : null,
      ownerPid: dshPort ? dshPort.pid : null
    },
    config: projectCfg,
    env: envChecks(settings, projectCfg, { nodeVersion }),
    paths: {
      repoRoot: settings.repoRoot,
      snowlumaRoot: settings.snowlumaRoot,
      dshExe: settings.dshExe
    }
  };
}

module.exports = { buildSnapshot, summarizeServices, tcpProbe, listProcesses, netstatListeners, discoverDshPort, readLockPid, fileInfo, envChecks };
