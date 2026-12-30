'use strict';

const path = require('node:path').win32;
const { execFile } = require('node:child_process');

// 通过 CIM 读取进程的 PID / 启动时间 / 可执行路径 / 命令行，用于防止 PID 复用误杀。
// 固定脚本 + EncodedCommand，避免任何命令行拼接与 shell 注入。
const PROCESS_SELECT = [
  'Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine,',
  '@{n="StartMs";e={[int64]([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}} |',
  'ConvertTo-Json -Compress'
].join(' ');
const PROCESS_SCRIPT = `Get-CimInstance Win32_Process | ${PROCESS_SELECT}`;

function runPowershell(script, timeoutMs = 30000) {
  // Windows PowerShell defaults to the console code page. execFile decodes UTF-8.
  const encoded = Buffer.from('[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' + script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024
    }, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout || ''));
    });
  });
}

async function listFastProcessDetails({ pids = [] } = {}) {
  const ids = Array.isArray(pids) ? pids.map(Number).filter(Number.isInteger).filter((pid) => pid > 0) : [];
  if (!ids.length) return [];
  const script = [
    `Get-Process -Id ${ids.join(',')} -ErrorAction SilentlyContinue |`,
    'Select-Object Id,Path,@{n="StartMs";e={[int64]([DateTimeOffset]$_.StartTime).ToUnixTimeMilliseconds()}} |',
    'ConvertTo-Json -Compress'
  ].join(' ');
  const raw = (await runPowershell(script)).trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.map((item) => ({
    pid: Number(item.Id) || 0,
    name: '',
    exe: item.Path ? String(item.Path) : '',
    cmdline: '',
    parentPid: 0,
    startMs: Number(item.StartMs) || 0
  })).filter((item) => item.pid > 0);
}

function verifyProcessFast(record, details) {
  if (!record) return { ok: false, reason: '没有本软件的启动记录' };
  const found = details.find((item) => item.pid === Number(record.pid));
  if (!found) return { ok: false, reason: `PID ${record.pid} 已不存在` };
  if (record.startMs && Math.abs(Number(found.startMs) - Number(record.startMs)) > 1000) {
    return { ok: false, reason: '进程启动时间与记录不一致（PID 可能被复用）' };
  }
  if (record.exe && found.exe && !samePath(found.exe, record.exe)) {
    return { ok: false, reason: '可执行文件路径不一致' };
  }
  return { ok: true, found };
}

async function listProcessDetails({ pids = null, imageName = null, timeoutMs } = {}) {
  const ids = Array.isArray(pids) ? pids.map(Number).filter(Number.isInteger).filter((pid) => pid > 0) : [];
  const conditions = ids.map((pid) => `ProcessId=${pid}`);
  if (imageName && !/["\\\r\n]/.test(imageName)) conditions.push(`Name="${imageName}"`);
  const filter = conditions.join(' OR ').replaceAll("'", "''");
  const script = filter
    ? `Get-CimInstance Win32_Process -Filter '${filter}' | ${PROCESS_SELECT}`
    : PROCESS_SCRIPT;
  const raw = (await runPowershell(script, timeoutMs)).trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list
    .filter((item) => item && Number.isInteger(Number(item.ProcessId)))
    .map((item) => ({
      pid: Number(item.ProcessId),
      parentPid: Number(item.ParentProcessId) || 0,
      name: String(item.Name || ''),
      exe: item.ExecutablePath ? String(item.ExecutablePath) : '',
      cmdline: item.CommandLine ? String(item.CommandLine) : '',
      startMs: Number(item.StartMs) || 0
    }));
}

function samePath(a, b) {
  if (!a || !b) return false;
  return String(a).replace(/[\\/]+/g, '\\').toLowerCase() === String(b).replace(/[\\/]+/g, '\\').toLowerCase();
}

/**
 * 严格校验：PID 存在、启动时间一致（±3s）、可执行路径一致、命令行包含特征串。
 * 任一不满足都视为「不是我们启动的那个进程」，拒绝操作。
 */
function verifyProcess(record, details) {
  if (!record) return { ok: false, reason: '没有本软件的启动记录' };
  const found = details.find((item) => item.pid === record.pid);
  if (!found) return { ok: false, reason: `PID ${record.pid} 已不存在` };
  if (record.startMs && Math.abs(found.startMs - record.startMs) > 1000) {
    return { ok: false, reason: '进程启动时间与记录不一致（PID 可能被复用）', found };
  }
  if (record.exe && !samePath(found.exe, record.exe)) {
    return { ok: false, reason: '可执行文件路径不一致', found };
  }
  if (record.parentPid && Number(found.parentPid) !== Number(record.parentPid)) {
    return { ok: false, reason: '父进程 PID 不一致（父子关系已变化）', found };
  }
  const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (record.cmdline) {
    if (normalize(found.cmdline) !== normalize(record.cmdline)) {
      return { ok: false, reason: '完整命令行不匹配', found };
    }
  } else {
    const signature = String(record.signature || '').toLowerCase();
    if (signature && !found.cmdline.toLowerCase().includes(signature)) {
      return { ok: false, reason: '命令行特征不匹配', found };
    }
  }
  return { ok: true, found };
}

function normalizeCommandLine(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function commandMatchesSignature(cmdline, signature) {
  const hay = normalizeCommandLine(cmdline);
  const needle = normalizeCommandLine(signature);
  if (!hay || !needle) return false;
  let from = 0;
  while (from <= hay.length - needle.length) {
    const at = hay.indexOf(needle, from);
    if (at < 0) return false;
    const before = at === 0 ? '' : hay[at - 1];
    const after = at + needle.length >= hay.length ? '' : hay[at + needle.length];
    const boundary = (ch) => !ch || /[\s"'=()[\]{}\\/]/.test(ch);
    if (boundary(before) && boundary(after)) return true;
    from = at + 1;
  }
  return false;
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

function taskkill(pid, { force = false, tree = true } = {}) {
  const args = ['/PID', String(pid)];
  if (tree) args.push('/T');
  if (force) args.push('/F');
  return new Promise((resolve) => {
    execFile('taskkill', args, { windowsHide: true, timeout: 15000 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function waitUntilGone(pid, timeoutMs, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return !isAlive(pid);
}

function collectTree(details, rootPid) {
  const byParent = new Map();
  for (const item of details) {
    if (!byParent.has(item.parentPid)) byParent.set(item.parentPid, []);
    byParent.get(item.parentPid).push(item);
  }
  const root = details.find((item) => item.pid === rootPid) || null;
  const collected = [];
  const queue = [rootPid];
  const seen = new Set([rootPid]);
  while (queue.length) {
    const pid = queue.shift();
    for (const child of byParent.get(pid) || []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      collected.push(child);
      queue.push(child.pid);
    }
  }
  return { root, descendants: collected };
}

/**
 * 整树归属校验：根进程必须匹配记录；每个后代都必须命中允许的可执行文件或命令行特征。
 * 任何一个后代无法证明属于该服务时，返回 ok=false，调用方必须拒绝停止。
 */
function isSnowWorker(record, root, child, details, signatures) {
  // Only the bundled node.exe or its verified updater child may own a worker.
  if (!signatures.includes('index.mjs') || !record.exe || !(record.startMs > 0) ||
      !samePath(record.exe, root.exe) || path.basename(root.exe).toLowerCase() !== 'node.exe' ||
      !commandMatchesSignature(root.cmdline, 'index.mjs') || !(root.startMs > 0)) return false;
  const dir = path.dirname(root.exe);
  const exe = path.join(dir, 'snow-gateway.exe');
  if (!path.isAbsolute(exe) || !samePath(child.exe, exe) ||
      String(child.name).toLowerCase() !== 'snow-gateway.exe' ||
      ![exe.toLowerCase(), '"' + exe.toLowerCase() + '"'].includes(String(child.cmdline).trim().toLowerCase())) return false;
  const parent = details.find(p => p.pid === child.parentPid);
  if (!parent || !(parent.startMs >= root.startMs) || !(child.startMs >= parent.startMs) ||
      !samePath(parent.exe, root.exe)) return false;
  if (parent.pid === root.pid) return true;
  if (parent.parentPid !== root.pid) return false;
  return snowCommand(parent, root.exe, false);
}

// Only the exact launches produced by the manager and the upstream launcher.
function snowCommand(proc, node, host) {
  const pattern = host
    ? /^(?:"([^"]+)"|(\S+))\s+--snow(?:-eco)?\s+(?:"([^"]+)"|(\S+))$/
    : /^(?:"([^"]+)"|(\S+))\s+(?:--optimize-for-size\s+--max-semi-space-size=4\s+)?(?:"([^"]+)"|(\S+))$/;
  const launch = String(proc.cmdline || '').trim().match(pattern);
  return !!launch && samePath(launch[1] || launch[2], proc.exe) &&
    samePath(launch[3] || launch[4], path.join(path.dirname(node), 'index.mjs'));
}

function nativeSnowChild(root, child, details, node) {
  const gateway = path.join(path.dirname(node), 'snow-gateway.exe');
  const worker = samePath(child.exe, gateway) && String(child.name).toLowerCase() === 'snow-gateway.exe';
  if (worker && ![gateway.toLowerCase(), '"' + gateway.toLowerCase() + '"'].includes(String(child.cmdline).trim().toLowerCase())) return false;
  let cur = child;
  let nodes = 0;
  while (cur.pid !== root.pid) {
    if (cur !== child || !worker) {
      if (++nodes > 2 || !samePath(cur.exe, node) || String(cur.name).toLowerCase() !== 'node.exe' ||
          !snowCommand(cur, node, false)) return false;
    }
    const parent = details.find(p => p.pid === cur.parentPid);
    if (!parent || !(cur.startMs >= parent.startMs) || !(parent.startMs >= root.startMs)) return false;
    cur = parent;
  }
  return nodes > 0;
}

function verifyTree(record, details, { exeIncludes = [], signatures = [] } = {}) {
  const rootCheck = verifyProcess(record, details);
  if (!rootCheck.ok) return { ok: false, rootOk: false, reason: rootCheck.reason, descendants: [] };
  const root = rootCheck.found;
  const nativeSnow = !!record.snowNode || (signatures.includes('index.mjs') &&
    path.basename(root.exe || '').toLowerCase() === 'dafiyu-host.exe');
  if (nativeSnow && (record.id !== 'snowluma' || record.signature !== 'index.mjs' ||
      !signatures.includes('index.mjs') || !record.exe || !(record.startMs > 0) || !(root.startMs > 0) ||
      !samePath(root.exe, path.resolve(__dirname, '../../../dafiyu-host.exe')) ||
      typeof record.snowNode !== 'string' || !path.isAbsolute(record.snowNode) ||
      path.basename(record.snowNode).toLowerCase() !== 'node.exe' ||
      !snowCommand(root, record.snowNode, true))) {
    return { ok: false, rootOk: false, reason: '网关启动记录不匹配', descendants: [] };
  }
  const { descendants } = collectTree(details, record.pid);
  const unknown = [];
  for (const child of descendants) {
    const sigOk = signatures.some((needle) => commandMatchesSignature(child.cmdline, needle));
    const exeOk = exeIncludes.some((needle) => child.exe.toLowerCase().includes(String(needle).toLowerCase()));
    // Windows 控制台宿主 conhost 是 Node 子进程自动派生的，不属于业务子进程。
    const consoleHost = String(child.name || '').toLowerCase() === 'conhost.exe';
    // 有特征串时只认特征串（防止“同是 node.exe 的无关子进程”混进来）；没有特征串时才退回 exe 匹配。
    const worker = String(child.name).toLowerCase() === 'snow-gateway.exe' ||
      path.basename(child.exe || '').toLowerCase() === 'snow-gateway.exe';
    const allowed = nativeSnow ? (consoleHost || nativeSnowChild(root, child, details, record.snowNode))
      : worker ? isSnowWorker(record, rootCheck.found, child, details, signatures)
      : consoleHost || (signatures.length ? sigOk : exeOk);
    if (!allowed) unknown.push({ pid: child.pid, name: child.name, exe: child.exe, cmdline: child.cmdline });
  }
  if (unknown.length) {
    return {
      ok: false,
      reason: `进程树中存在 ${unknown.length} 个无法证明归属的子进程`,
      descendants,
      unknown
    };
  }
  return { ok: true, rootOk: true, descendants, unknown: [] };
}

module.exports = { listProcessDetails, listFastProcessDetails, verifyProcess, verifyProcessFast, collectTree, verifyTree, isAlive, taskkill, waitUntilGone, samePath, commandMatchesSignature, runPowershell };
