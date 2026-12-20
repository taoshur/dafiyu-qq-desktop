'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { listProcessDetails, runPowershell } = require('./proc');

const SKIP_FOLDERS = new Set([
  '.git', '.cache', 'node_modules', 'windows', 'users', 'appdata', 'programdata',
  'system volume information', '$recycle.bin', 'resources', 'vendor', 'windowsapps', 'state', 'backups', 'dist'
]);

async function entries(directory) {
  try { return await fs.readdir(directory, { withFileTypes: true }); }
  catch { return []; }
}

async function isFile(file) {
  try { return (await fs.stat(file)).isFile(); }
  catch { return false; }
}

async function fixedDriveRoots() {
  if (process.platform !== 'win32') return [];
  const result = await runPowershell(
    "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object -ExpandProperty DeviceID", 5000
  ).catch(() => '');
  return result.split(/\r?\n/).map((line) => line.trim())
    .filter((drive) => /^[a-z]:$/i.test(drive)).map((drive) => drive + path.sep);
}

async function scanInstallations({ settings = {}, roots = [], processes = [], depth = 3, limit = 1400 }) {
  const candidates = new Map();
  const seen = new Set();
  const queue = [];

  function add(key, location, running = false, hasData = false) {
    const id = key + ':' + location.toLowerCase();
    const previous = candidates.get(id);
    candidates.set(id, {
      key, location,
      running: running || Boolean(previous?.running),
      hasData: hasData || Boolean(previous?.hasData)
    });
  }

  async function inspect(directory, files, onlyKey, running = false) {
    const byName = new Map(files.filter((entry) => entry.isFile()).map((entry) => [entry.name.toLowerCase(), entry.name]));
    if ((!onlyKey || onlyKey === 'snowlumaRoot') && byName.has('node.exe') && byName.has('index.mjs')) {
      add('snowlumaRoot', directory, running, await isFile(path.join(directory, 'config', 'webui.json')));
    }
    if ((!onlyKey || onlyKey === 'repoRoot') && byName.has('package.json') &&
        await isFile(path.join(directory, 'src', 'bridge.js')) &&
        (await isFile(path.join(directory, 'scripts', 'start-bridge.mjs')) ||
          await isFile(path.join(directory, 'config.json')))) {
      add('repoRoot', directory, running, await isFile(path.join(directory, 'config.json')));
    }
    const dsh = byName.get('deepseek harness.exe');
    if ((!onlyKey || onlyKey === 'dshExe') && dsh) add('dshExe', path.join(directory, dsh), running);
  }

  await Promise.all(processes.flatMap(({ exe, cmdline }) => {
    const tasks = [];
    const check = async (directory, key) => inspect(directory, await entries(directory), key, true);
    const name = path.basename(exe || '').toLowerCase();
    if (path.isAbsolute(exe || '')) {
      if (name === 'deepseek harness.exe') tasks.push(check(path.dirname(exe), 'dshExe'));
      if (name === 'node.exe' && /\bindex\.mjs\b/i.test(cmdline || '')) tasks.push(check(path.dirname(exe), 'snowlumaRoot'));
    }
    if (name !== 'node.exe' && name !== 'dafiyu control center.exe') return tasks;
    for (const match of String(cmdline || '').matchAll(/"([^"]+)"|([^\s"]+)/g)) {
      const arg = match[1] || match[2];
      if (path.isAbsolute(arg) && /[\\/](?:scripts[\\/]start-bridge\.mjs|src[\\/]bridge\.js)$/i.test(arg)) {
        tasks.push(check(path.dirname(path.dirname(arg)), 'repoRoot'));
      }
    }
    return tasks;
  }));

  if (path.isAbsolute(settings.dshExe || '') && await isFile(settings.dshExe)) add('dshExe', path.normalize(settings.dshExe));
  const scanRoots = [settings.snowlumaRoot, settings.repoRoot, ...roots];
  function enqueue(directory, level) {
    if (!path.isAbsolute(directory || '')) return;
    const location = path.resolve(directory);
    const key = location.toLowerCase();
    if (seen.has(key) || queue.length >= limit) return;
    seen.add(key);
    queue.push({ location, level });
  }
  for (const directory of scanRoots) enqueue(directory, 0);
  for (let index = 0; index < queue.length; index += 1) {
    const { location, level } = queue[index];
    const files = await entries(location);
    await inspect(location, files);
    if (level >= depth) continue;
    for (const entry of files) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_FOLDERS.has(entry.name.toLowerCase())) {
        enqueue(path.join(location, entry.name), level + 1);
      }
    }
  }
  return [...candidates.values()].sort((a, b) =>
    Number(b.running) - Number(a.running) || Number(b.hasData) - Number(a.hasData) || a.location.localeCompare(b.location)
  );
}

async function findInstallations(settings, selectedFolder) {
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const [processes, drives] = await Promise.all([
    listProcessDetails().catch(() => []),
    selectedFolder ? [] : fixedDriveRoots()
  ]);
  const roots = selectedFolder ? [selectedFolder] : [
    path.join(home, 'Desktop'),
    path.join(home, 'Downloads'),
    path.join(home, 'Documents'),
    path.join(local, 'Programs'),
    path.join(local, 'Dafiyu', 'components'),
    home,
    ...drives
  ];
  return scanInstallations({ settings, roots, processes, depth: selectedFolder ? 6 : 3 });
}

module.exports = { findInstallations, scanInstallations };
