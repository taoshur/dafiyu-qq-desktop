'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

function candidateRoots({ resourcesPath, appDir }) {
  return [
    resourcesPath ? path.join(resourcesPath, 'douyin') : '',
    appDir ? path.join(appDir, 'vendor', 'douyin') : '',
    path.join(__dirname, '..', '..', '..', '..', 'vendor', 'douyin')
  ].filter(Boolean);
}

function findDouyinRoot(options = {}) {
  for (const root of candidateRoots(options)) {
    if (root && fs.existsSync(path.join(root, 'tools', 'forward-pick.py'))) return root;
  }
  return '';
}

function pythonCandidates(config = {}) {
  const list = [];
  if (config.pythonPath) list.push(config.pythonPath);
  if (process.env.DAFIYU_DOUYIN_PYTHON) list.push(process.env.DAFIYU_DOUYIN_PYTHON);
  list.push(path.join(process.cwd(), 'qq-bridge', 'tools', 'bili-venv', 'Scripts', 'python.exe'));
  list.push('python.exe', 'python');
  return [...new Set(list.filter(Boolean))];
}

function run(cmd, args, { cwd, env, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, env, windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, code: error?.code || 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error });
    });
  });
}

function createDouyinWebCollector({ root, homeDir, cookieFile, config = {}, log = () => {} } = {}) {
  const rootDir = root || findDouyinRoot();
  const home = homeDir;
  async function collect({ limit = 20 } = {}) {
    if (!rootDir) throw new Error('douyin upstream scripts not installed');
    if (!home) throw new Error('douyin home directory missing');
    fs.mkdirSync(home, { recursive: true });
    const output = path.join(home, 'forward-pick.json');
    try { fs.rmSync(output, { force: true }); } catch { /* ignore */ }
    const env = {
      ...process.env,
      DOUYIN_HOME: home,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      DOUYIN_COOKIE_FILE: cookieFile || path.join(home, 'douyin_cookie.txt')
    };
    let lastError = '';
    for (const python of pythonCandidates(config)) {
      const result = await run(python, ['tools/forward-pick.py', '--limit', String(Math.max(1, Math.min(50, Number(limit) || 20)))], {
        cwd: rootDir, env, timeoutMs: Number(config.collectorTimeoutMs) || 120000
      });
      if (result.ok || fs.existsSync(output)) {
        let data;
        try { data = JSON.parse(fs.readFileSync(output, 'utf8')); } catch { data = null; }
        if (data && Array.isArray(data.rows)) {
          log('douyin', `collector ok rows=${data.rows.length} via=${python}`);
          return data.rows.map((row) => ({
            awemeId: String(row.aweme_id || ''),
            url: String(row.share_url || row.web_url || ''),
            title: String(row.desc || ''),
            author: String(row.author || ''),
            durationSeconds: Number(row.duration_s) || 0,
            stats: {
              like: Number(row.digg) || 0,
              comment: Number(row.comment) || 0,
              share: Number(row.share) || 0,
              collect: Number(row.collect) || 0,
              play: 0
            },
            tags: Array.isArray(row.kw_hits) ? row.kw_hits : [],
            comments: [],
            source: 'douyin-web'
          }));
        }
        const structured = String(result.stdout || '').trim().split(/\r?\n/).find((line) => line.trim().startsWith('{'));
        if (structured) {
          try {
            const error = JSON.parse(structured);
            lastError = error.hint || error.error || 'douyin collector failed';
          } catch { /* ignore */ }
        }
        lastError = lastError || (result.stderr || '').split(/\r?\n/).filter(Boolean).slice(-2).join(' ') || 'douyin collector failed';
        break;
      }
      lastError = (result.stderr || result.stdout || '').trim().split(/\r?\n/).slice(-3).join(' ') || `python failed: ${python}`;
      if (!/No module named|ModuleNotFoundError|ENOENT/i.test(lastError)) break;
    }
    throw new Error(lastError || 'douyin collector failed');
  }
  return { collect, root: rootDir };
}

module.exports = { createDouyinWebCollector, findDouyinRoot, pythonCandidates, run };
