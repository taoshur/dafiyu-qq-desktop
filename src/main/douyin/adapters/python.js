'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

function run(cmd, args, { cwd, env, timeoutMs = 300000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', ...env }, windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, code: error?.code || 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function pythonCandidates() {
  return [...new Set([
    process.env.DAFIYU_DOUYIN_PYTHON,
    'python.exe',
    'python',
    'py'
  ].filter(Boolean))];
}

async function hasDeps(python) {
  const result = await run(python, ['-c', 'import curl_cffi, httpx; print("ok")'], { timeoutMs: 10000 });
  return result.ok;
}

async function ensureDouyinPython({ homeDir, requirementsFile, log = () => {} } = {}) {
  const venvDir = path.join(homeDir, 'venv');
  const venvPython = path.join(venvDir, 'Scripts', 'python.exe');
  if (fs.existsSync(venvPython) && await hasDeps(venvPython)) {
    return { ok: true, python: venvPython, action: 'existing' };
  }
  let base = '';
  for (const candidate of pythonCandidates()) {
    if (candidate === 'py') {
      const result = await run(candidate, ['-3', '-c', 'import sys; print(sys.executable)'], { timeoutMs: 10000 });
      if (result.ok) { base = 'py'; break; }
    } else if (await hasDeps(candidate)) {
      base = candidate;
      break;
    } else {
      const result = await run(candidate, ['-c', 'import sys; print(sys.executable)'], { timeoutMs: 10000 });
      if (result.ok) { base = candidate; break; }
    }
  }
  if (!base) return { ok: false, reason: 'Python 3.10+ 未找到；请安装 Python 或设置 DAFIYU_DOUYIN_PYTHON' };
  fs.mkdirSync(homeDir, { recursive: true });
  const createArgs = base === 'py' ? ['-3', '-m', 'venv', venvDir] : ['-m', 'venv', venvDir];
  const created = await run(base, createArgs, { timeoutMs: 120000 });
  if (!created.ok) return { ok: false, reason: `创建 Python venv 失败：${(created.stderr || created.stdout || '').trim()}` };
  if (!fs.existsSync(venvPython)) return { ok: false, reason: 'Python venv 创建后缺少 python.exe' };
  const install = await run(venvPython, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '--index-url', 'https://pypi.tuna.tsinghua.edu.cn/simple', '-r', requirementsFile], { timeoutMs: 600000 });
  if (!install.ok) return { ok: false, reason: `安装 curl_cffi/httpx 失败：${(install.stderr || install.stdout || '').trim().slice(-500)}` };
  if (!await hasDeps(venvPython)) return { ok: false, reason: '依赖安装完成但 import 仍失败' };
  log('douyin', 'Python venv ready');
  return { ok: true, python: venvPython, action: 'created' };
}

module.exports = { ensureDouyinPython, pythonCandidates, hasDeps };
