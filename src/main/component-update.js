'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const safety = require('./bridge-safety');
const { tcpProbe } = require('./health');
const { readProjectConfig, readJsonSafe } = require('./paths');
const { readBridgeStatus } = require('./bridge-readiness');
const { readSingingConfig, hasFixedSinging } = require('./singing');

const REPO = 'taoshur/dafiyu-qq-desktop';
const LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const COMPONENT_RE = /^qq-bridge-.*\.zip$/i;
const SNOWLUMA_RE = /^SnowLuma-v?(\d+\.\d+\.\d+)-win-x64\.zip$/i;
const PROTECTED = new Set(['config.json', 'config.example.json', 'config', 'data', '.migration', 'state', 'roles', 'logs', 'audio', 'models', 'backups', 'node_modules', 'rvc-venv', 'key.txt', '.env', '.git']);

function getJson(url, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      timeout: timeoutMs,
      headers: { 'user-agent': 'dafiyu-component-update', accept: 'application/vnd.github+json' }
    }, (res) => {
      const status = Number(res.statusCode || 0);
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (status !== 200) return reject(new Error(`更新服务 HTTP ${status}`));
        try { resolve(JSON.parse(body)); } catch (error) { reject(new Error(`更新服务返回无效 JSON：${error.message}`)); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('检查组件更新超时')); });
    req.on('error', reject);
  });
}

function readBridgeVersion(repoRoot) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    return String(pkg.version || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

function selectAsset(release) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  return assets.find((asset) => COMPONENT_RE.test(String(asset.name || '')) && asset.state === 'uploaded') || null;
}

async function check(repoRoot) {
  const currentVersion = readBridgeVersion(repoRoot);
  const release = await getJson(LATEST);
  const asset = selectAsset(release);
  if (!asset) {
    return { ok: true, available: false, currentVersion, latestVersion: currentVersion, reason: '最新 Release 没有 qqbridge 组件包' };
  }
  const latestVersion = String(asset.name).replace(/^qq-bridge-/i, '').replace(/\.zip$/i, '');
  return {
    ok: true,
    available: safety.canUpgrade(currentVersion, latestVersion),
    currentVersion,
    latestVersion,
    asset: {
      name: String(asset.name),
      url: String(asset.browser_download_url),
      apiUrl: String(asset.url || ''),
      size: Number(asset.size) || 0,
      digest: String(asset.digest || '')
    },
    releaseUrl: String(release.html_url || ''),
    notes: String(release.body || '').slice(0, 4000)
  };
}

function download(url, target, redirects = 0, options = {}) {
  const timeoutMs = Math.max(5000, Number(options.timeoutMs) || 15000);
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('下载重定向过多'));
    const req = https.get(url, {
      timeout: timeoutMs,
      headers: { 'user-agent': 'dafiyu-component-update', accept: 'application/octet-stream' }
    }, (res) => {
      const status = Number(res.statusCode || 0);
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), target, redirects + 1, options));
      }
      if (status !== 200) {
        res.resume();
        return reject(new Error(`组件下载 HTTP ${status}`));
      }
      const total = Number(res.headers['content-length']) || 0;
      const out = fs.createWriteStream(target);
      let received = 0;
      let lastAt = 0;
      const report = (force = false) => {
        const now = Date.now();
        if (!force && now - lastAt < 180) return;
        lastAt = now;
        onProgress({ received, total, percent: total ? Math.min(100, Math.round((received / total) * 100)) : null });
      };
      res.on('data', (chunk) => { received += chunk.length; report(); });
      res.pipe(out);
      out.on('finish', () => out.close(() => { report(true); resolve({ bytes: received }); }));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('组件下载超时')); });
    req.on('error', reject);
  });
}

function downloadWithCurl(url, target) {
  try {
    execFileSync('curl.exe', ['-L', '--fail', '--http1.1', '--connect-timeout', '10', '--max-time', '300', '-H', 'Accept: application/octet-stream', '-H', 'User-Agent: dafiyu-component-update', '-o', target, url], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], timeout: 310000
    });
  } catch (error) {
    const detail = String(error?.stderr || '').trim().slice(0, 500);
    throw new Error(`curl 下载失败${detail ? `：${detail}` : ''}`);
  }
  const size = fs.statSync(target).size;
  if (!size) throw new Error('组件下载为空');
  return { bytes: size };
}

const DOWNLOAD_MIRRORS = [
  (url) => `https://gh-proxy.com/${url}`,
  (url) => `https://ghproxy.net/${url}`,
  (url) => `https://github.moeyy.xyz/${url}`
];

async function downloadWithRetry(url, target, attempts = 2, apiUrl = '', options = {}) {
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const candidates = [];
  const add = (candidate, mode, channel, timeoutMs = 15000) => {
    if (!candidate || candidates.some((item) => item.url === candidate && item.mode === mode)) return;
    candidates.push({ url: candidate, mode, channel, timeoutMs });
  };
  add(url, 'native', 'GitHub 官方', 15000);
  add(url, 'curl', 'GitHub 官方');
  for (const mirror of options.officialOnly ? [] : DOWNLOAD_MIRRORS) {
    const channel = mirror(url).includes('gh-proxy.com') ? 'gh-proxy 镜像'
      : mirror(url).includes('ghproxy.net') ? 'ghproxy.net 镜像' : 'moeyy 镜像';
    add(mirror(url), 'native', channel, 300000);
    add(mirror(url), 'curl', channel);
  }
  add(apiUrl, 'curl', 'GitHub API');
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    for (const candidate of candidates) {
      try { fs.rmSync(target, { force: true }); } catch { /* ignore */ }
      onProgress({ phase: 'download-start', channel: candidate.channel, message: `正在尝试 ${candidate.channel}…`, percent: null });
      try {
        if (candidate.mode === 'native') {
          return await download(candidate.url, target, 0, {
            timeoutMs: candidate.timeoutMs,
            onProgress: (p) => onProgress({ phase: 'download', channel: candidate.channel, ...p, message: `正在从 ${candidate.channel} 下载…` })
          });
        }
        const result = await downloadWithCurl(candidate.url, target);
        onProgress({ phase: 'download', channel: candidate.channel, received: result.bytes, total: result.bytes, percent: 100, message: `已从 ${candidate.channel} 下载完成` });
        return result;
      } catch (error) {
        lastError = error;
        onProgress({ phase: 'download-retry', channel: candidate.channel, message: `${candidate.channel} 失败，换下一个通道…`, error: String(error?.message || error).slice(0, 200) });
      }
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 900 * attempt));
  }
  throw lastError || new Error('组件下载失败');
}

function safeListZip(zipFile) {
  const listing = execFileSync('tar.exe', ['-tf', zipFile], { encoding: 'utf8', windowsHide: true });
  for (const raw of listing.split(/\r?\n/)) {
    const name = raw.trim().replace(/\\/g, '/');
    if (!name) continue;
    if (name.startsWith('/') || name.includes('../') || /^[A-Za-z]:/.test(name)) {
      throw new Error(`组件包包含不安全路径：${name}`);
    }
  }
}

function releaseFiles(source, target, files = []) {
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (PROTECTED.has(entry.name.toLowerCase())) continue;
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    const existing = fs.lstatSync(to, { throwIfNoEntry: false });
    if (entry.isDirectory()) {
      if (existing && !existing.isDirectory()) throw new Error(`组件目录冲突：${entry.name}`);
      releaseFiles(from, to, files);
    } else if (entry.isFile()) {
      if (existing && !existing.isFile()) throw new Error(`组件文件冲突：${entry.name}`);
      files.push({ from, to, existed: Boolean(existing) });
    } else {
      throw new Error(`组件包包含不支持的文件类型：${entry.name}`);
    }
  }
  return files;
}

function planCode(source, root) {
  const files = releaseFiles(source, root);
  const dbPath = readJsonSafe(path.join(root, 'config.json'), {})?.socialV2?.memory?.dbPath;
  if (dbPath) {
    const database = path.resolve(root, dbPath).toLowerCase();
    const reserved = new Set(['', '-shm', '-wal', '-journal'].map(suffix => database + suffix));
    if (files.some(item => reserved.has(path.resolve(item.to).toLowerCase()))) {
      throw new Error('更新清单与自定义记忆库路径冲突，请先核对');
    }
  }
  const revision = crypto.createHash('sha256');
  const changes = [];
  for (const item of files.sort((a, b) => a.to.localeCompare(b.to))) {
    const rel = path.relative(root, item.to);
    const current = item.existed ? safety.digest(item.to) : null;
    const next = safety.digest(item.from);
    revision.update(JSON.stringify([rel, current, next]));
    if (current !== next) changes.push({ ...item, rel, next });
  }
  revision.update(JSON.stringify(safety.protectedDigest(root)));
  return { changes, token: revision.digest('hex') };
}

function backupCode(repoRoot, backupRoot, files) {
  fs.mkdirSync(backupRoot);
  for (const file of files) {
    if (!file.existed) continue;
    file.backup = path.join(backupRoot, path.relative(repoRoot, file.to));
    fs.mkdirSync(path.dirname(file.backup), { recursive: true });
    fs.copyFileSync(file.to, file.backup);
  }
}

function restoreCode(files) {
  for (const { to, backup } of files) {
    if (backup) fs.copyFileSync(backup, to);
    else fs.rmSync(to, { force: true });
  }
}

function bridgePids(repoRoot) {
  const script = `$owners = @(Get-NetTCPConnection -LocalPort 3100 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
foreach ($ownerPid in $owners) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerPid"
  if (-not $proc -or $proc.Name -ne 'node.exe') { continue }
  if ($proc.CommandLine -notlike '*bridge.js*') { continue }
  $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.ParentProcessId)"
  if ($parent -and $parent.CommandLine -like '*start-bridge.mjs*') { $parent.ProcessId }
  $proc.ProcessId
}`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    return [...new Set(out.split(/\s+/).map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0))];
  } catch {
    return [];
  }
}

function stopBridge(repoRoot) {
  const pids = bridgePids(repoRoot);
  for (const pid of pids) {
    try { execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 }); } catch { /* already gone */ }
  }
  return pids;
}

function startBridge(repoRoot) {
  let node = 'node.exe';
  try { node = execFileSync('where.exe', ['node.exe'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0].trim() || node; } catch { /* PATH */ }
  const child = spawn(node, [path.join(repoRoot, 'src', 'bridge.js')], {
    cwd: repoRoot,
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  child.unref();
}

async function stageBridgeRelease(info, staging) {
  if (!/^qq-bridge-[\w.+-]+\.zip$/i.test(info.asset.name)) throw new Error('组件包文件名无效');
  const zipFile = path.join(staging, info.asset.name);
  const source = path.join(staging, 'extracted');
  fs.mkdirSync(source);
  await downloadWithRetry(info.asset.url, zipFile, 3, info.asset.apiUrl, { officialOnly: !info.asset.digest });
  const digest = `sha256:${crypto.createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex')}`;
  if (info.asset.digest && info.asset.digest.toLowerCase() !== digest) {
    throw new Error('组件校验失败：SHA256 不匹配');
  }
  safeListZip(zipFile);
  execFileSync('tar.exe', ['-xf', zipFile, '-C', source], { windowsHide: true, timeout: 30000 });
  return source;
}

function createBridgeUpdater({ checkRelease = check, stageRelease = stageBridgeRelease, readStatus = readBridgeStatus } = {}) {
  return async function update(repoRoot, { maintenance, log = () => {}, expectedPlan }) {
    if (typeof maintenance !== 'function') throw new Error('缺少桥接维护控制器');
    const info = await checkRelease(repoRoot);
    if (!info.available) throw new Error(info.reason || '当前没有可用的 qqbridge 更新');
    if (!safety.canUpgrade(readBridgeVersion(repoRoot), info.latestVersion)) throw new Error('版本相同、较新或无法安全比较，已保留当前版本');
    const stateDir = path.join(repoRoot, 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    if (!fs.lstatSync(stateDir).isDirectory()) throw new Error('请核对桥接 state 目录');
    const staging = fs.mkdtempSync(path.join(stateDir, 'component-update-'));
    try {
      const source = await stageRelease(info, staging);
      const pkg = readJsonSafe(path.join(source, 'package.json'), null);
      if (pkg?.name !== 'qq-bridge' || pkg.version !== info.latestVersion ||
        !fs.lstatSync(path.join(source, 'src', 'bridge.js'), { throwIfNoEntry: false })?.isFile()) {
        throw new Error('发行包缺少匹配的 qq-bridge 版本或启动入口');
      }
      const fixedSinging = pkg.dafiyuCapabilities?.fixedSinging === 1 && hasFixedSinging(source);
      if (!fixedSinging && (readSingingConfig(repoRoot).enabled === true || hasFixedSinging(repoRoot))) {
        throw new Error('更新包缺少兼容的固定音色翻唱和文件发送能力，原桥接保留');
      }
      const project = readProjectConfig(repoRoot);
      if (!project.valid) throw new Error('桥接配置无效，请先修复 config.json');
      const plan = planCode(source, repoRoot);
      if (expectedPlan && plan.token !== expectedPlan) throw new Error('文件已变化，请重新预览');
      const files = plan.changes;
      const backupRoot = path.join(stateDir, path.basename(staging).replace('component-update-', 'component-backup-'));
      return await maintenance(repoRoot, async ({ wasRunning, start, stopReplacement }) => {
        const touched = [];
        let started = false;
        let personal;
        try {
          if (planCode(source, repoRoot).token !== plan.token) throw new Error('原文件已变化，请重新预览');
          backupCode(repoRoot, backupRoot, files);
          personal = await safety.snapshot(repoRoot, backupRoot, files.map(f => ({ path: f.rel, existed: f.existed })));
          if (planCode(source, repoRoot).token !== plan.token) throw new Error('备份期间文件已变化，请重新预览');
          for (const file of files) {
            fs.mkdirSync(path.dirname(file.to), { recursive: true });
            touched.push(file);
            fs.copyFileSync(file.from, file.to);
            if (safety.digest(file.to) !== file.next) throw new Error('文件写入校验失败');
          }
          safety.verifyPersonal(repoRoot, personal);
          if (wasRunning) {
            await start();
            started = true;
            const status = await readStatus(repoRoot, project.ports.console);
            if (!status || (fixedSinging && (status.fixedSingingProtocol !== 1 || status.bridgeVersion !== pkg.version))) {
              throw new Error('新版桥接未通过业务状态检查');
            }
            safety.verifyPersonal(repoRoot, personal);
          }
        } catch (error) {
          try {
            if (started) await stopReplacement();
            restoreCode(touched);
            if (wasRunning) await start();
          } catch (rollbackError) {
            throw new Error(`${error.message}；恢复未完成：${rollbackError.message}。代码备份：${backupRoot}`, { cause: rollbackError });
          }
          const location = fs.existsSync(backupRoot) ? '。备份位置 ' + backupRoot : '';
          throw new Error(error.message + '。已恢复更新前状态（代码和运行状态）' + location, { cause: error });
        }
        log('component', `qqbridge update ${info.currentVersion} -> ${pkg.version}`);
        return { ok: true, currentVersion: info.currentVersion, latestVersion: pkg.version, backup: backupRoot, restarted: wasRunning };
      });
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  };
}

const update = createBridgeUpdater();


function readSnowLumaVersion(root) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, 'release.json'), 'utf8'));
    return String(data.version || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

function selectSnowLumaAsset(release) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  return assets.find((asset) => SNOWLUMA_RE.test(String(asset.name || '')) && asset.state === 'uploaded') || null;
}

async function checkSnowLuma(root) {
  const currentVersion = readSnowLumaVersion(root);
  const release = await getJson('https://api.github.com/repos/SnowLuma/SnowLuma/releases/latest');
  const asset = selectSnowLumaAsset(release);
  if (!asset) {
    return { ok: true, available: false, currentVersion, latestVersion: currentVersion, reason: '最新 Release 没有 SnowLuma Windows 完整包' };
  }
  const latestVersion = String(release.tag_name || '').replace(/^v/i, '');
  return {
    ok: true,
    available: latestVersion !== currentVersion,
    currentVersion,
    latestVersion,
    asset: {
      name: String(asset.name),
      url: String(asset.browser_download_url),
      apiUrl: String(asset.url || ''),
      size: Number(asset.size) || 0,
      digest: String(asset.digest || '')
    },
    releaseUrl: String(release.html_url || ''),
    notes: String(release.body || '').slice(0, 4000)
  };
}

function snowlumaPids() {
  const script = `$owners = @(Get-NetTCPConnection -LocalPort 5099 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
foreach ($ownerPid in $owners) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerPid"
  if (-not $proc -or $proc.Name -ne 'node.exe') { continue }
  if ($proc.CommandLine -notlike '*index.mjs*') { continue }
  $proc.ProcessId
}`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    return [...new Set(out.split(/\s+/).map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0))];
  } catch {
    return [];
  }
}

function stopSnowLuma() {
  const pids = snowlumaPids();
  for (const pid of pids) {
    try { execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 }); } catch { /* already gone */ }
  }
  return pids;
}

function startSnowLuma(root) {
  const node = path.join(root, 'node.exe');
  const entry = path.join(root, 'index.mjs');
  if (!fs.existsSync(node) || !fs.existsSync(entry)) throw new Error('SnowLuma 运行时缺少 node.exe 或 index.mjs');
  const child = spawn(node, [entry], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

async function waitSnowLuma(timeoutMs = 40000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await tcpProbe(3000, '127.0.0.1', 700) && await tcpProbe(3001, '127.0.0.1', 700)) return true;
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  return false;
}

async function updateSnowLuma(root, { repoRoot, log = () => {}, onProgress = () => {} } = {}) {
  const info = await checkSnowLuma(root);
  if (!info.available) return { ok: false, reason: '当前没有可用的 SnowLuma 更新' };
  if (!fs.existsSync(path.join(root, 'index.mjs'))) throw new Error('SnowLuma 目录无效');
  const stamp = Date.now();
  const stage = path.join(path.dirname(root), `SnowLuma-stage-${stamp}`);
  const old = path.join(path.dirname(root), `SnowLuma-old-${stamp}`);
  const zipFile = path.join(path.dirname(root), `SnowLuma-update-${stamp}.zip`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  try {
    onProgress({ phase: 'check', message: `准备更新 ${info.currentVersion} → ${info.latestVersion}`, percent: null });
    await downloadWithRetry(info.asset.url, zipFile, 2, info.asset.apiUrl, { onProgress });
    onProgress({ phase: 'verify', message: '下载完成，正在校验 SHA256…', percent: 100 });
    const digest = `sha256:${crypto.createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex')}`;
    if (info.asset.digest && info.asset.digest.toLowerCase() !== digest.toLowerCase()) throw new Error('SnowLuma 校验失败：SHA256 不匹配');
    safeListZip(zipFile);
    onProgress({ phase: 'extract', message: '校验通过，正在解压…', percent: null });
    execFileSync('tar.exe', ['-xf', zipFile, '-C', stage], { windowsHide: true, timeout: 60000 });
    onProgress({ phase: 'stop', message: '正在停止 qqbridge 和 SnowLuma…', percent: null });
    const stoppedBridge = repoRoot ? stopBridge(repoRoot) : [];
    const stoppedSnow = stopSnowLuma();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (!stoppedSnow.length && await tcpProbe(5099, '127.0.0.1', 700)) throw new Error('无法确认 SnowLuma 进程归属，已取消更新');
    // Copy user data only after SnowLuma is stopped, so SQLite WAL is stable.
    for (const name of ['config', 'data']) {
      const from = path.join(root, name);
      if (!fs.existsSync(from)) continue;
      fs.cpSync(from, path.join(stage, name), { recursive: true, force: true });
    }
    onProgress({ phase: 'replace', message: '正在替换运行时，保留 config/data…', percent: null });
    fs.renameSync(root, old);
    fs.renameSync(stage, root);
    startSnowLuma(root);
    onProgress({ phase: 'start', message: '正在启动新 SnowLuma…', percent: null });
    if (!await waitSnowLuma()) throw new Error('SnowLuma 启动后 3000/3001 未就绪');
    if (repoRoot) startBridge(repoRoot);
    onProgress({ phase: 'done', message: `已更新到 ${info.latestVersion}`, percent: 100 });
    log('component', `SnowLuma ${info.currentVersion} -> ${info.latestVersion}; bridge stopped=${stoppedBridge.length}`);
    return { ok: true, currentVersion: info.currentVersion, latestVersion: info.latestVersion, backup: old };
  } catch (error) {
    onProgress({ phase: 'error', message: `更新失败：${error?.message || error}`, percent: null });
    try { stopSnowLuma(); } catch { /* ignore */ }
    try {
      if (fs.existsSync(old) && !fs.existsSync(root)) fs.renameSync(old, root);
      else if (fs.existsSync(old) && fs.existsSync(root)) {
        const failed = `${root}-failed-${stamp}`;
        if (fs.existsSync(failed)) fs.rmSync(failed, { recursive: true, force: true });
        fs.renameSync(root, failed);
        fs.renameSync(old, root);
      }
    } catch { /* ignore */ }
    try { startSnowLuma(root); } catch { /* ignore */ }
    if (repoRoot) { try { startBridge(repoRoot); } catch { /* ignore */ } }
    throw error;
  } finally {
    try { fs.rmSync(zipFile, { force: true }); } catch { /* ignore */ }
    try { if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

module.exports = { check, update, createBridgeUpdater, bridgePids, planCode, readBridgeVersion };

