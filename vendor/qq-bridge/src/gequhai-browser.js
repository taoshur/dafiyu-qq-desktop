import { randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { isIP } from 'node:net';
import path from 'node:path';

const HOST = '127.0.0.1';
const AUDIO_EXTENSIONS = new Set(['.mp3', '.aac', '.m4a', '.flac', '.wav', '.ogg', '.opus']);
const CONFIG_FILE = 'gequhai-browser.json';
const JOB_DEADLINE_MS = 65_000;
const LEASE_MS = 30_000;
const ONLINE_MS = 70_000;
const WAIT_FOR_POLL_MS = 40_000;
const PLAYBACK_PROBLEMS = new Set([
  'unexpected-page', 'chrome-tab-unavailable', 'site-access-error',
  'metadata-unavailable', 'media-unavailable', 'player-unavailable'
]);

export function gequhaiPlaybackUrl(value) {
  if (typeof value !== 'string' || value.length > 1000) return null;
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      !url.hostname.includes('.') || isIP(url.hostname) || url.hostname.endsWith('.localhost')) return null;
  const extension = path.posix.extname(url.pathname).toLowerCase();
  return !extension || AUDIO_EXTENSIONS.has(extension) ? url : null;
}

export function readGequhaiBrowserConfig(directory) {
  const config = JSON.parse(fs.readFileSync(path.join(directory, CONFIG_FILE), 'utf8'));
  if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535 ||
      typeof config.token !== 'string' || !/^[a-f0-9]{64}$/u.test(config.token)) {
    throw new Error('Chrome 点歌助手的本机配对配置无效');
  }
  return config;
}

async function readResult(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new Error('响应过长');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

export function createGequhaiBrowserHelper({ token, port, log = () => {}, waitForPollMs = WAIT_FOR_POLL_MS }) {
  const pending = new Map();
  const secret = Buffer.from('Bearer ' + token);
  let lastPoll = 0;
  let available = false;

  function finish(job, result) {
    clearTimeout(job.timer);
    clearTimeout(job.waitForPoll);
    pending.delete(job.id);
    job.resolve(result);
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, value) => {
      if (res.destroyed) return;
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    const supplied = Buffer.from(req.headers.authorization ?? '');
    const origin = req.headers.origin;
    if (req.headers.host !== HOST + ':' + server.address()?.port ||
        (origin && !/^chrome-extension:\/\/[a-p]{32}$/u.test(origin)) ||
        supplied.length !== secret.length || !timingSafeEqual(secret, supplied)) {
      return send(403, { ok: false });
    }
    if (req.method === 'GET' && req.url === '/status') {
      return send(200, { online: Date.now() - lastPoll < ONLINE_MS, pending: pending.size });
    }
    if (req.method === 'POST' && req.url === '/poll') {
      lastPoll = Date.now();
      const job = [...pending.values()].find(item => item.leaseUntil <= lastPoll);
      if (!job) return send(200, { job: null });
      clearTimeout(job.waitForPoll);
      job.leaseUntil = lastPoll + LEASE_MS;
      return send(200, { job: { id: job.id, page: job.page } });
    }
    if (req.method !== 'POST' || req.url !== '/result' ||
        req.headers['content-type']?.split(';', 1)[0] !== 'application/json') return send(404, { ok: false });
    try {
      const result = await readResult(req);
      const job = pending.get(result?.id);
      if (!job || !job.leaseUntil || result?.page !== job.page) return send(404, { ok: false });
      const url = gequhaiPlaybackUrl(result.url);
      const { title, artist, seconds, minimumSeconds } = result;
      const knownDuration = Number.isInteger(seconds) && seconds >= 45 && seconds <= 3600;
      const knownMinimum = Number.isInteger(minimumSeconds) && minimumSeconds >= 45 && minimumSeconds <= 3600;
      const valid = url && typeof title === 'string' && title.length <= 100 &&
        typeof artist === 'string' && artist.length <= 100 &&
        (knownDuration || knownMinimum);
      // Older extensions include the rounded, blank end marker in their lyric estimate.
      const length = knownDuration ? { seconds } : { minimumSeconds: Math.max(45, minimumSeconds - 2) };
      const problem = PLAYBACK_PROBLEMS.has(result.problem) ? result.problem : null;
      if (problem) log(`Chrome 点歌助手未取得音源（${problem}）`);
      finish(job, valid ? { title, artist, ...length, url: url.href } : problem ? { problem } : null);
      return send(200, { ok: true });
    } catch {
      return send(400, { ok: false });
    }
  });
  server.on('error', err => log('Chrome 点歌助手监听失败：' + err.code));
  server.on('close', () => {
    available = false;
    for (const job of pending.values()) finish(job, null);
  });
  server.requestTimeout = 6_000;
  server.listen(port, HOST, () => { available = true; });
  server.unref();

  function load(page) {
    if (!available || !/^https:\/\/www\.gequhai\.com\/play\/\d{1,12}$/u.test(page)) return null;
    for (const current of pending.values()) {
      if (current.page === page) return current.promise;
    }
    if (pending.size >= 3) return null;
    const job = { id: randomUUID(), page, leaseUntil: 0 };
    job.promise = new Promise(resolve => { job.resolve = resolve; });
    job.waitForPoll = setTimeout(() => {
      log('Chrome 点歌助手未在等待时间内接单');
      finish(job, { problem: 'helper-offline' });
    }, waitForPollMs);
    job.waitForPoll.unref();
    job.timer = setTimeout(() => finish(job, null), JOB_DEADLINE_MS);
    job.timer.unref();
    pending.set(job.id, job);
    return job.promise;
  }
  return { server, load };
}

export function startGequhaiBrowserHelper(directory, log) {
  try {
    return createGequhaiBrowserHelper({ ...readGequhaiBrowserConfig(directory), log });
  } catch (error) {
    if (error.code !== 'ENOENT') log(error.message);
    return null;
  }
}
