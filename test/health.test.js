'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { tcpProbe, listProcesses, envChecks, discoverDshPort, summarizeServices } = require('../src/main/health');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dafiyu-health-'));
}

test('tcpProbe 能区分开放与关闭的端口', async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  assert.equal(await tcpProbe(port), true);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await tcpProbe(port, '127.0.0.1', 400), false);
});

test('discoverDshPort 通过 401 + 特定文案识别 DSH', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { 'content-type': 'text/html' });
    res.end('<h1>dsh web authentication required</h1>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const listeners = new Map([[port, 4242]]);
  const found = await discoverDshPort(listeners, 0);
  assert.ok(found, '应识别出 DSH 端口');
  assert.equal(found.port, port);
  assert.equal(found.pid, 4242);
  await new Promise((resolve) => server.close(resolve));
});

test('discoverDshPort 不会把普通 401 当成 DSH', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { 'content-type': 'text/plain' });
    res.end('unauthorized');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const found = await discoverDshPort(new Map([[port, 1]]), 0);
  assert.equal(found, null);
  await new Promise((resolve) => server.close(resolve));
});

test('DSH 动态端口的缓存不会沿用旧监听进程', async (t) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(401);
    res.end('dsh web authentication required');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  assert.deepEqual(await discoverDshPort(new Map([[port, 101]])), { port, pid: 101 });
  assert.deepEqual(await discoverDshPort(new Map([[port, 102]])), { port, pid: 102 });
  assert.equal(await discoverDshPort(new Map()), null);
});

function processFixture() {
  const settings = { snowlumaRoot: 'C:/SnowLuma', dshExe: 'C:/DSH/DeepSeek Harness.exe' };
  const nodeExe = 'C:/Program Files/nodejs/node.exe';
  const snowExe = path.join(settings.snowlumaRoot, 'node.exe');
  const details = [
    { pid: 10, exe: snowExe, cmdline: 'node.exe index.mjs', startMs: 100 },
    { pid: 11, exe: snowExe, cmdline: 'node.exe index.mjs', startMs: 110, parentPid: 10 },
    { pid: 20, exe: settings.dshExe, cmdline: settings.dshExe, startMs: 120 },
    { pid: 30, exe: nodeExe, cmdline: 'node.exe start-bridge.mjs', startMs: 130 },
    { pid: 31, exe: nodeExe, cmdline: 'node.exe src/bridge.js', startMs: 140, parentPid: 30 },
    { pid: 32, exe: nodeExe, cmdline: 'node.exe scripts/dsh-port-proxy.mjs', startMs: 150, parentPid: 30 },
    { pid: 90, exe: nodeExe, cmdline: 'node.exe unrelated.js', startMs: 160 }
  ];
  const portStates = [
    ['HTTP', 3000, 11], ['WebSocket', 3001, 11], ['WebUI', 5099, 11],
    ['控制台', 3100, 31], ['DSH 中继', 3080, 32]
  ].map(([label, port, pid]) => ({ label, port, pid, open: true }));
  const records = { snowluma: details[0], bridge: details[3] };
  const input = { details, records, portStates, dshPort: { port: 6861, pid: 20 }, bridgeStatus: { mode: 'dsh', dshReady: true }, lockPid: 31 };
  return { input, summarize: () => summarizeServices(settings, input) };
}

test('服务检测按监听进程及父子关系标记托管和实际端口', () => {
  const { summarize } = processFixture();
  const [snow, dsh, bridge] = summarize();
  assert.deepEqual([snow.state, snow.pid, snow.owned], ['running', 11, true]);
  assert.deepEqual([dsh.state, dsh.pid, dsh.owned, dsh.ports[0]], ['running', 20, false, 6861]);
  assert.deepEqual([bridge.state, bridge.pid, bridge.owned, bridge.endpoints[1].pid], ['running', 31, true, 32]);
});

test('同名端口占用、桥接锁冲突和 DSH 端口未就绪均不会误报在线', () => {
  const { input, summarize } = processFixture();
  input.portStates[1].pid = 90;
  input.portStates[3].pid = 90;
  input.dshPort = null;
  const [snow, dsh, bridge] = summarize();
  assert.deepEqual([snow.state, snow.owned], ['degraded', false]);
  assert.deepEqual([dsh.state, dsh.pid], ['starting', 20]);
  assert.deepEqual([bridge.state, bridge.consoleVerified, bridge.owned], ['degraded', false, false]);
  assert.match(bridge.detail, /不一致/);
});

test('单独的控制台和失效的桥接锁分别显示中继异常和已停止', () => {
  const { input, summarize } = processFixture();
  input.portStates[4] = { ...input.portStates[4], open: false, pid: null };
  assert.deepEqual([summarize()[2].state, summarize()[2].consoleVerified], ['degraded', true]);
  input.portStates[3] = { ...input.portStates[3], open: false, pid: null };
  input.lockPid = 90;
  delete input.records.bridge;
  assert.deepEqual([summarize()[2].state, summarize()[2].pid], ['stopped', null]);
});

test('listProcesses 返回带 PID 的进程数组', async () => {
  const list = await listProcesses(0);
  assert.ok(Array.isArray(list));
  assert.ok(list.length > 0);
  assert.ok(list.some((item) => Number.isInteger(item.pid) && item.pid > 0));
});

test('envChecks 对缺失目录给出 bad/warn 而不是抛错', () => {
  const root = tempDir();
  const settings = {
    repoRoot: root,
    snowlumaRoot: path.join(root, 'no-snowluma'),
    dshExe: path.join(root, 'no-dsh.exe')
  };
  const checks = envChecks(settings, { valid: false, exists: false });
  assert.ok(checks.length >= 8);
  const byId = Object.fromEntries(checks.map((item) => [item.id, item]));
  assert.equal(byId.repo.state, 'bad');
  assert.equal(byId.snowluma.state, 'bad');
  assert.equal(byId.dsh.state, 'warn');
  assert.equal(byId.config.state, 'bad');
  assert.equal(byId.node.state, 'ok');
});
