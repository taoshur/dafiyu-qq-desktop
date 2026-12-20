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

function readFeedDiagnostics(data) {
  const sources = Array.isArray(data.meta) ? data.meta : [];
  const available = sources.filter((source) => source &&
    (source.status === 0 || source.status === '0' || (source.status == null && source.new > 0))
  );
  if (!available.length) throw new Error('推荐流和热榜均未返回有效数据');
  const rawCount = available.reduce((total, source) => total + (Number(source.new) || 0), 0);
  return {
    fetched: Math.max(rawCount, data.rows.length),
    // forward-pick requests three feed pages and one hot-list page.
    sourcesFailed: Math.max(0, 4 - available.length)
  };
}

function createDouyinWebCollector({ root, homeDir, cookieFile, config = {}, log = () => {} } = {}) {
  const rootDir = root || findDouyinRoot();
  const home = homeDir;
  async function collect({ limit = 20, report = () => {} } = {}) {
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
      if (result.ok) {
        let data;
        try { data = JSON.parse(fs.readFileSync(output, 'utf8')); } catch { data = null; }
        if (data && Array.isArray(data.rows)) {
          report(readFeedDiagnostics(data));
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
        throw new Error('采集脚本未生成可读取的结果');
      }
      lastError = (result.stderr || result.stdout).trim().split(/\r?\n/).slice(-3).join(' ')
        || result.error?.message || `python failed: ${python}`;
      const structured = result.stdout.trim().split(/\r?\n/).find((line) => line.trim().startsWith('{'));
      if (structured) {
        try {
          const failure = JSON.parse(structured);
          lastError = failure.hint || failure.error || lastError;
        } catch { /* keep the process error */ }
      }
      if (!/No module named|ModuleNotFoundError|ENOENT/i.test(lastError) && result.error?.code !== 'ENOENT') break;
    }
    throw new Error(lastError || 'douyin collector failed');
  }
  return { collect, root: rootDir };
}

module.exports = { createDouyinWebCollector, findDouyinRoot, pythonCandidates, run, readFeedDiagnostics };
