'use strict';

const fs = require('node:fs');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { normalizeConfig } = require('./config');
const { createDouyinService } = require('./service');
const { createDouyinWebCollector, findDouyinRoot } = require('./adapters/web-collector');
const { ensureDouyinPython } = require('./adapters/python');
const { createMemoryBridge } = require('./adapters/memory');
const { createQqbridgeShare } = require('./adapters/share');
const { createWebWriteExecutor } = require('./adapters/write');
const { createOpenAIJudge, createLocalJudge } = require('./adapters/judge');
const { createDouyinCommentReader } = require('./adapters/comments');
const { createDouyinNoticeReader } = require('./adapters/notifications');
const { createMockJudge, createMockCollector, createMockMemory, createMockShare } = require('./adapters/mock');

const SESSION_VALID_MS = 5 * 60_000;
const SESSION_RETRY_MS = 60_000;
const { ShareQueue } = require('./share-queue');
const { createActivityLog } = require('./activity-log');
const { mentionReplyTarget, draftMentionReply, hasMentionReplyAttempt, sendMentionReply } = require('./mention-reply');
const { isQuietNow } = require('./rate-limit');
const { createOwnerMemory } = require('./owner-memory');
const { createDouyinChatMemory } = require('./chat-memory');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function runNodeScript({ root, homeDir, script, args = [], timeoutMs = 45000, input } = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, DOUYIN_HOME: homeDir, ELECTRON_RUN_AS_NODE: '1', PYTHONUTF8: '1' };
    const child = execFile(process.execPath, [path.join(root, script), ...args], {
      cwd: root, env, windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024
    }, (error, stdout, stderr) => {
      const text = String(stdout || '').trim();
      let data = null;
      try { data = JSON.parse(text); } catch {
        try { data = JSON.parse(text.split(/\r?\n/).filter(Boolean).pop() || 'null'); } catch { data = null; }
      }
      resolve({ ok: !error, data, stdout: text, stderr: String(stderr || '') });
    });
    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

function createDouyinRuntime({
  paths, getSettings, safeStorage, log = () => {}, judgeOptions = {}, sessionRunner = runNodeScript
} = {}) {
  const homeDir = path.join(paths.stateDir, 'douyin');
  const configFile = path.join(homeDir, 'config.json');
  const cookieEncFile = path.join(homeDir, 'cookie.bin');
  const cookieFile = path.join(homeDir, 'douyin_cookie.txt');
  const activityFile = path.join(homeDir, 'activity.jsonl');
  const lastSummaryFile = path.join(homeDir, 'last-summary.json');
  const dmStateFile = path.join(homeDir, 'dm-state.json');
  const mentionStateFile = path.join(homeDir, 'mention-state.json');
  let activityLog = null;
  let service = null;
  let cachedAdapters = null;
  let lastConfig = null;
  let pythonPath = '';
  let shareQueue = null;
  let currentRoot = '';
  let session = null;
  let materializedCookieUsers = 0;
  let manualRun = false;
  let socialTimer = null;
  let socialBusy = false;
  let mentionTimer = null;
  let mentionInitial = null;
  let disposed = false;
  let mentionBusy = false;
  const mentionDraftRetryAt = new Map();
  let dmState = readJson(dmStateFile, {});
  let mentionState = readJson(mentionStateFile, {});
  let lastContacts = [];

  function loadConfig() {
    const saved = readJson(configFile, null);
    const settings = getSettings() || {};
    const bridgeConfig = readJson(path.join(settings.repoRoot || '', 'config.json'), {});
    const ownerQQ = String(bridgeConfig?.ownerQQ || '');
    const merged = normalizeConfig({
      ...(saved && typeof saved === 'object' ? saved : {}),
      share: { ...(saved?.share || {}), ownerQQ: saved?.share?.ownerQQ || ownerQQ }
    });
    if (merged.judge.provider === 'mock') merged.judge.provider = 'local';
    return merged;
  }

  function saveConfig(input) {
    const next = normalizeConfig(input);
    writeJson(configFile, next);
    lastConfig = next;
    if (service) { service.stop(); service = null; cachedAdapters = null; }
    stopSocialLoop();
    stopMentionLoop();
    if (next.enabled && next.writes.autoDm) ensureSocialLoop();
    if (next.enabled && next.writes.commentMention?.enabled) ensureMentionLoop();
    return next;
  }

  function decryptCookie() {
    try {
      if (!fs.existsSync(cookieEncFile) || !safeStorage) return '';
      const encrypted = fs.readFileSync(cookieEncFile);
      if (!safeStorage.isEncryptionAvailable()) return '';
      return safeStorage.decryptString(encrypted);
    } catch { return ''; }
  }

  function setCookie(cookie) {
    const value = String(cookie || '').trim();
    if (!value) throw new Error('Cookie 不能为空');
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) throw new Error('当前系统无法加密保存 Cookie');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(cookieEncFile, safeStorage.encryptString(value));
    if (session?.cookie !== value) {
      stopMentionLoop();
      session = null;
    }
    ensureMentionLoop();
    return { ok: true };
  }

  function clearCookie() {
    stopMentionLoop();
    session = null;
    try { fs.rmSync(cookieEncFile, { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(cookieFile, { force: true }); } catch { /* ignore */ }
    return { ok: true };
  }

  function importCookieFile() {
    if (materializedCookieUsers) return false;
    try {
      if (!fs.existsSync(cookieFile)) return false;
      const raw = String(fs.readFileSync(cookieFile, 'utf8') || '').replace(/^\uFEFF/, '').trim();
      if (!raw || !/(^|;)\s*(sessionid|sessionid_ss)=/.test(raw)) return false;
      setCookie(raw);
      try { fs.rmSync(cookieFile, { force: true }); } catch { /* ignore */ }
      log('douyin', 'cookie imported from login browser');
      return true;
    } catch (error) {
      log('douyin', `cookie import failed: ${error.message}`);
      return false;
    }
  }

  function materializeCookie() {
    const cookie = decryptCookie();
    if (!cookie) return false;
    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(cookieFile, cookie, 'utf8');
    materializedCookieUsers += 1;
    return true;
  }

  function removeMaterializedCookie() {
    materializedCookieUsers -= 1;
    if (materializedCookieUsers > 0) return;
    try { fs.rmSync(cookieFile, { force: true }); } catch { /* ignore */ }
  }

  function buildAdapters(config) {
    const settings = getSettings() || {};
    currentRoot = findDouyinRoot({ resourcesPath: process.resourcesPath, appDir: path.join(__dirname, '..', '..', '..') });
    if (!currentRoot) throw new Error('安装包未包含抖音脚本目录');
    const collector = createDouyinWebCollector({
      root: currentRoot,
      homeDir,
      cookieFile,
      config: { ...config, pythonPath: pythonPath || process.env.DAFIYU_DOUYIN_PYTHON || path.join(settings.repoRoot || '', 'tools', 'bili-venv', 'Scripts', 'python.exe'), collectorTimeoutMs: 120000 },
      log
    });
    const bridgeConfig = readJson(path.join(settings.repoRoot || '', 'config.json'), {});
    const fastPath = bridgeConfig?.socialV2?.fastPath || {};
    const apiKey = judgeOptions.apiKey || process.env.DAFIYU_DOUYIN_API_KEY || process.env.DEEPSEEK_API_KEY || fastPath.apiKey || '';
    const judge = config.judge.provider === 'openai-compatible' && apiKey
      ? createOpenAIJudge({
        baseUrl: judgeOptions.baseUrl || process.env.DAFIYU_DOUYIN_API_BASE || fastPath.baseUrl || 'https://api.deepseek.com',
        apiKey,
        model: judgeOptions.model || config.judge.model || fastPath.model || 'deepseek-chat',
        log
      })
      : config.judge.provider === 'mock'
        ? createMockJudge()
        : createLocalJudge({ minScore: Math.max(0.5, Number(config.judge.minConfidence)) });
    const memory = createMemoryBridge({ dbFile: path.join(settings.repoRoot || '', 'state', 'memory.db'), ownerQQ: String(bridgeConfig.ownerQQ || config.owner?.qq || ''), log });
    const share = createQqbridgeShare({ repoRoot: settings.repoRoot, log });
    const executor = createWebWriteExecutor({ root: currentRoot, homeDir, nodePath: process.execPath, log });
    const commentReader = createDouyinCommentReader({ root: currentRoot, homeDir, nodePath: process.execPath, log });
    return { collector, judge, memory, share, executor, commentReader };
  }

  function ensureService() {
    if (service) return { config: lastConfig || loadConfig(), adapters: cachedAdapters };
    const config = loadConfig();
    const adapters = buildAdapters(config);
    activityLog = activityLog || createActivityLog({ file: activityFile });
    shareQueue = shareQueue || new ShareQueue({ file: path.join(homeDir, 'share-queue.json') });
    service = createDouyinService({
      config,
      collector: adapters.collector,
      judge: adapters.judge,
      memory: adapters.memory,
      share: adapters.share,
      executor: adapters.executor,
      commentReader: adapters.commentReader,
      activityLog,
      social: { tick: socialTick },
      shareQueue,
      ownerTitle: (getSettings() || {}).ownerTitle || '爸爸',
      log
    });
    cachedAdapters = adapters;
    lastConfig = config;
    return { config, adapters };
  }

  function saveRunResult(result) {
    const { summary } = result;
    if (summary) {
      try { writeJson(lastSummaryFile, { at: summary.at, summary }); }
      catch (error) { log('douyin', `could not save run summary: ${error.code || 'error'}`); }
    }
    return result;
  }

  async function runOnce() {
    if (manualRun || service?.status().running) return { ok: false, reason: '已有一轮值班正在运行' };
    manualRun = true;
    const at = Date.now();
    const fail = (outcome, reason) => saveRunResult({ ok: false, reason, summary: { at, outcome, errors: [reason] } });
    let hadCookie = false;
    try {
      importCookieFile();
      const accountState = (await account()).state;
      if (accountState === 'missing') return fail('session-missing', '请先扫码登录抖音');
      if (accountState === 'expired') return fail('session-expired', '抖音登录已过期，请重新扫码');

      const root = findDouyinRoot({ resourcesPath: process.resourcesPath, appDir: path.join(__dirname, '..', '..', '..') });
      if (!root) return fail('setup-failed', '安装包未包含抖音脚本目录');
      if (!pythonPath) {
        const prepared = await ensureDouyinPython({
          homeDir,
          requirementsFile: path.join(root, 'requirements.txt'),
          log
        });
        if (!prepared.ok) return fail('setup-failed', prepared.reason);
        pythonPath = prepared.python;
        if (service) { service.stop(); service = null; cachedAdapters = null; }
      }
      ensureService();
      ensureSocialLoop();
      ensureMentionLoop();
      hadCookie = materializeCookie();
      if (!hadCookie) return fail('session-missing', '请先扫码登录抖音');
      return saveRunResult(await service.runOnce({ trigger: 'manual' }));
    } catch (error) {
      return fail('setup-failed', error.message);
    } finally {
      if (hadCookie) removeMaterializedCookie();
      manualRun = false;
    }
  }

  function ensureSocialLoop() {
    if (socialTimer) return;
    const config = loadConfig();
    if (!config.enabled || !config.writes.dm || !config.writes.autoDm) return;
    const pollMs = Math.max(5, Number(config.writes.dmPollSeconds) || 20) * 1000;
    socialTimer = setInterval(() => {
      socialTick().catch((error) => log('douyin', `social loop failed: ${error?.message || error}`));
    }, pollMs);
    setTimeout(() => {
      socialTick().catch((error) => log('douyin', `social initial check failed: ${error?.message || error}`));
    }, 800).unref?.();
    if (socialTimer.unref) socialTimer.unref();
    log('douyin', `social DM loop started poll=${pollMs}ms`);
  }

  function stopSocialLoop() {
    if (socialTimer) clearInterval(socialTimer);
    socialTimer = null;
  }

  function mentionDayKey(now = Date.now()) {
    const d = new Date(now);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  async function mentionTick() {
    if (mentionBusy) return { replied: 0, reason: 'busy' };
    mentionBusy = true;
    try {
      const { config, adapters } = ensureService();
      if (!config.enabled || !config.writes.commentMention?.enabled) return { replied: 0 };
      // 扫码刚导出的 cookie 先入加密库，再临时落盘给 Python 通知脚本；不登出、不清登录态。
      importCookieFile();
      const auth = await account();
      if (auth.state === 'missing' || auth.state === 'expired') {
        stopMentionLoop();
        return { replied: 0, reason: 'session-' + auth.state };
      }
      if (!mentionTimer || auth.state !== 'valid') return { replied: 0, reason: 'session-unverified' };
      const generation = mentionTimer;
      if (config.writes.maxMentionRepliesPerDay <= 0) return { replied: 0, reason: 'limit' };
      const root = currentRoot || findDouyinRoot({ resourcesPath: process.resourcesPath, appDir: path.join(__dirname, '..', '..', '..') });
      if (!root) return { replied: 0, reason: 'scripts-missing' };
      if (!pythonPath) {
        const prepared = await ensureDouyinPython({ homeDir, requirementsFile: path.join(root, 'requirements.txt'), log });
        if (!prepared.ok) return { replied: 0, reason: prepared.reason };
        pythonPath = prepared.python;
      }
      const now = Date.now();
      const day = mentionDayKey(now);
      if (!mentionState.startedAt) mentionState.startedAt = now;
      if (mentionState.day !== day) { mentionState.day = day; mentionState.count = 0; }
      if (generation !== mentionTimer) return { replied: 0, reason: 'cancelled' };
      const ownerUid = String(config.writes.commentMention?.uid || config.owner?.uid || '');
      const hadCookie = materializeCookie();
      if (!hadCookie) {
        stopMentionLoop();
        return { replied: 0, reason: 'session-missing' };
      }
      let notices;
      try {
        notices = await createDouyinNoticeReader({ root, homeDir, pythonPath, log }).read();
      } finally {
        if (hadCookie) removeMaterializedCookie();
      }
      for (const [key, until] of mentionDraftRetryAt) {
        if (now >= until) mentionDraftRetryAt.delete(key);
      }
      const items = (notices.items || []).filter((item) => {
        if (![45, 46].includes(Number(item.type))) return false;
        if (!item.comment_id || !item.aweme_id) return false;
        if (ownerUid && String(item.uid || '') !== ownerUid) return false;
        const created = Number(item.create_time) ? Number(item.create_time) * 1000 : 0;
        if (created && created < Number(mentionState.startedAt) - 60000) return false;
        const key = String(item.comment_id);
        return !mentionDraftRetryAt.has(key) && !hasMentionReplyAttempt(mentionState, key);
      });
      if (!items.length) return { replied: 0 };
      let replied = 0;
      for (const item of items) {
        if (generation !== mentionTimer || mentionState.count >= config.writes.maxMentionRepliesPerDay) break;
        const text = String(item.content || '').trim();
        const target = mentionReplyTarget(item);
        if (!text || !target) continue;
        let reply = '';
        try {
          reply = await draftMentionReply({
            item, target, judge: adapters.judge, commentReader: adapters.commentReader, log
          });
        } catch (error) {
          log('douyin', `mention reply generation failed: ${error.message}`);
        }
        if (!reply) {
          mentionDraftRetryAt.set(String(item.comment_id), Date.now() + 5 * 60_000);
          continue;
        }
        try {
          if (generation !== mentionTimer) break;
          const result = await sendMentionReply({
            target, text: reply, state: mentionState,
            persist: () => writeJson(mentionStateFile, mentionState),
            send: adapters.executor.commentDirect
          });
          if (!result) continue;
          activityLog = activityLog || createActivityLog({ file: activityFile });
          activityLog.append({
            kind: 'comment-reply', auto: true, awemeId: target.awemeId,
            root: target.root, replyTo: target.replyTo, text: reply,
            ok: result.ok, delivery: result.delivery, receipt: result.receipt, error: result.error
          });
          if (result.ok) {
            replied += 1;
            log('douyin', `mention reply sent aweme=${target.awemeId} cid=${result.cid}`);
          } else {
            log('douyin', `mention reply ${result.delivery} aweme=${target.awemeId}: ${result.error}`);
          }
        } catch (error) {
          log('douyin', `mention reply state failed aweme=${target.awemeId}: ${error.message}`);
        }
      }
      return { replied };
    } finally {
      mentionBusy = false;
    }
  }

  function ensureMentionLoop() {
    if (disposed || mentionTimer || session?.result?.state === 'expired') return;
    if (!/(^|;)\s*(?:sessionid|sessionid_ss)=[^;\s]+/.test(decryptCookie())) return;
    const config = loadConfig();
    if (!config.enabled || !config.writes.commentMention?.enabled) return;
    const pollMs = Math.max(30, Number(config.writes.mentionPollSeconds) || 60) * 1000;
    mentionTimer = setInterval(() => {
      mentionTick().catch((error) => log('douyin', `mention loop failed: ${error?.message || error}`));
    }, pollMs);
    mentionInitial = setTimeout(() => {
      mentionInitial = null;
      mentionTick().catch((error) => log('douyin', `mention initial check failed: ${error?.message || error}`));
    }, 3000);
    mentionInitial.unref?.();
    if (mentionTimer.unref) mentionTimer.unref();
    log('douyin', `comment mention loop started poll=${pollMs}ms`);
  }

  function stopMentionLoop() {
    if (mentionInitial) clearTimeout(mentionInitial);
    mentionInitial = null;
    if (mentionTimer) clearInterval(mentionTimer);
    mentionTimer = null;
  }

  async function account({ force = false } = {}) {
    const cookie = decryptCookie();
    if (!/(^|;)\s*(?:sessionid|sessionid_ss)=[^;\s]+/.test(cookie)) {
      return { state: 'missing', loggedIn: false };
    }
    if (session?.cookie === cookie) {
      if (session.pending) return session.pending;
      const lifetime = session.result.state === 'valid' ? SESSION_VALID_MS : SESSION_RETRY_MS;
      if (!force && Date.now() - session.result.checkedAt < lifetime) return session.result;
    }

    const attempt = { cookie };
    session = attempt;
    attempt.pending = (async () => {
      let state = 'unverified';
      const root = findDouyinRoot({ resourcesPath: process.resourcesPath, appDir: path.join(__dirname, '..', '..', '..') });
      if (root) {
        try {
          const result = await sessionRunner({
            root, homeDir, script: 'tools/contacts-http.mjs',
            args: ['--check-session'], timeoutMs: 8000, input: cookie
          });
          if (result.ok && result.data?.ok === true && result.data.state === 'valid') state = 'valid';
          else if (result.data?.state === 'expired') state = 'expired';
        } catch (error) { log('douyin', `session check failed: ${error.code || 'error'}`); }
      }
      if (session !== attempt) return account();
      attempt.result = { state, loggedIn: state === 'valid', checkedAt: Date.now() };
      if (state === 'expired') stopMentionLoop();
      if (state === 'valid') ensureMentionLoop();
      return attempt.result;
    })().finally(() => { attempt.pending = null; });
    return attempt.pending;
  }

  async function socialTick() {
    if (socialBusy) return { dms: 0, reason: 'busy' };
    socialBusy = true;
    try { return await socialTickInner(); } finally { socialBusy = false; }
  }

  async function socialTickInner() {
    const { config, adapters } = ensureService();
    if (!config.enabled || !config.writes.dm || !config.writes.autoDm) return { dms: 0 };
    if (isQuietNow(new Date(), config.share.quietHours)) return { dms: 0 };
    const listed = await dmContacts({ includeContacts: false });
    if (!listed.ok) return { dms: 0, reason: listed.reason };
    // 不能只看 unread：DSH/控制台可能先把消息标成已读，
    // 这时未回复的消息会永远错过。近期会话都检查，靠 dm-state 防止重复回复。
    // 恢复原频率：近期会话每轮都检查，不只依赖 unread。
    const candidates = (listed.people || []).filter((p) => p && p.sec_uid);
    if (!candidates.length) return { dms: 0 };
    for (const friend of candidates) {
      const read = await runNodeScript({ root: currentRoot, homeDir, script: 'tools/im-send.mjs', args: ['--to-id', friend.sec_uid, '--read'], timeoutMs: 90000 });
      if (!read.ok || read.data?.ok !== true) {
        log('douyin', `social read failed for ${friend.nick || friend.sec_uid}: ${read.data?.error || read.stderr || ''}`.slice(0, 240));
        continue;
      }
      const messages = Array.isArray(read.data.messages) ? read.data.messages : [];
      const nonEmpty = messages.filter((m) => m && (String(m.text || m.content || '').trim() || m.item));
      if (!nonEmpty.length) continue;
      try {
        const settings = getSettings() || {};
        const owner = config.owner || {};
        createDouyinChatMemory({
          dbFile: path.join(settings.repoRoot || '', 'state', 'memory.db'),
          ownerQQ: String(owner.qq || ''),
          ownerSecUid: String(owner.douyinSecUid || ''),
          log
        }).record({ friend, messages });
      } catch (error) {
        log('douyin', `chat memory record failed: ${error.message}`);
      }
      // 最新一条必须由对方发出才回复。之前只看最后一条 “them”，
      // 新消息偶尔被头像归属判成 unknown，就会一直回到上一条旧问题。
      const lastAny = nonEmpty[nonEmpty.length - 1];
      if (lastAny.from === 'me') continue;
      if (lastAny.from !== 'them' && lastAny.from !== 'unknown') continue;
      const last = lastAny;
      const stateKey = friend.sec_uid;
      const signature = `${String(last.text || last.content || '').slice(0, 100)}|${last.item || ''}`;
      const previous = dmState[stateKey];
      const previousState = typeof previous === 'string' ? { signature: previous, reply: '' } : (previous || {});
      if (previousState.signature === signature) continue;
      if (previousState.reply && signature.trim() === String(previousState.reply).trim()) continue;
      const owner = config.owner || {};
      const isOwner = Boolean(
        (owner.douyinSecUid && friend.sec_uid === owner.douyinSecUid)
        || (owner.douyinNick && String(friend.nick || '').trim() === String(owner.douyinNick).trim())
      );
      let memory = null;
      if (isOwner) {
        const settings = getSettings() || {};
        const bridgeConfig = readJson(path.join(settings.repoRoot || '', 'config.json'), {});
        const ownerQQ = String(owner.qq || bridgeConfig.ownerQQ || '');
        memory = createOwnerMemory({
          dbFile: path.join(settings.repoRoot || '', 'state', 'memory.db'),
          ownerQQ,
          ownerName: settings.ownerTitle || '主人',
          log
        }).get();
        log('douyin', `owner memory injected facts=${memory.facts} events=${memory.events}`);
      }
      let latestShare = null;
      if (last.item && adapters.commentReader) {
        try {
          const pageUrl = String(last.url || last.share_url || '');
          const read = await adapters.commentReader.read({ awemeId: String(last.item), url: pageUrl, limit: 6 });
          latestShare = {
            awemeId: String(last.item),
            title: String(last.text || '').slice(0, 200),
            comments: Array.isArray(read.comments) ? read.comments.slice(0, 6) : []
          };
          log('douyin', `dm share comments aweme=${last.item} count=${latestShare.comments.length}`);
        } catch (error) {
          log('douyin', `dm share comments failed aweme=${last.item}: ${error.message}`);
        }
      }
      let reply = '';
      try { reply = await adapters.judge.reply({ friend, messages, memory, latestText: signature, latestShare, previousReply: previousState.reply || '' }); } catch (error) { log('douyin', `social reply failed for ${friend.nick || friend.sec_uid}: ${error.message}`); continue; }
      if (!reply) continue;
      if (previousState.reply && reply.trim() === String(previousState.reply).trim()) {
        try {
          reply = await adapters.judge.reply({ friend, messages, memory, latestText: signature, latestShare, previousReply: reply });
        } catch { /* keep duplicate and skip */ }
      }
      if (!reply || (previousState.reply && reply.trim() === String(previousState.reply).trim())) {
        log('douyin', 'social reply duplicated after retry; skipped');
        continue;
      }
      const guard = service.writeGuard.authorize('dm', { confirm: true, key: friend.sec_uid, cooldownMs: 0 });
      if (!guard.ok) { log('douyin', `social dm blocked: ${guard.reason}`); continue; }
      try {
        const result = await adapters.executor.dm({ toId: friend.sec_uid, to: friend.nick, text: reply });
        if (result?.ok === false) continue;
        service.writeGuard.consume('dm', friend.sec_uid);
        dmState[stateKey] = { signature, reply: reply.trim(), at: Date.now() };
        try { writeJson(dmStateFile, dmState); } catch { /* ignore */ }
        activityLog = activityLog || createActivityLog({ file: activityFile });
        activityLog.append({ kind: 'dm', auto: true, toId: friend.sec_uid, to: friend.nick, text: reply, ok: true });
        try {
          const settingsOut = getSettings() || {};
          const ownerOut = config.owner || {};
          createDouyinChatMemory({
            dbFile: path.join(settingsOut.repoRoot || '', 'state', 'memory.db'),
            ownerQQ: String(ownerOut.qq || ''),
            ownerSecUid: String(ownerOut.douyinSecUid || ''),
            log
          }).record({ friend, messages: [{ from: 'me', text: reply, at: Date.now() }] });
        } catch { /* memory write must not block reply */ }
        log('douyin', `social dm sent to ${friend.nick || friend.sec_uid}`);
        return { dms: 1 };
      } catch (error) {
        activityLog = activityLog || createActivityLog({ file: activityFile });
        activityLog.append({ kind: 'dm', auto: true, toId: friend.sec_uid, to: friend.nick, text: reply, ok: false, error: error.message });
      }
    }
    return { dms: 0 };
  }

  async function status({ checkSession = false } = {}) {
    importCookieFile();
    const sessionStatus = await account({ force: checkSession });
    ensureSocialLoop();
    ensureMentionLoop();
    activityLog = activityLog || createActivityLog({ file: activityFile });
    const config = loadConfig();
    const cookie = Boolean(decryptCookie());
    const base = service?.status() || {};
    const saved = readJson(lastSummaryFile, null);
    const liveSummary = base.lastSummary;
    const savedSummary = saved?.summary;
    const lastSummary = (savedSummary?.at ?? 0) > (liveSummary?.at ?? 0) ? savedSummary : liveSummary ?? savedSummary;
    return {
      ...base,
      running: manualRun || Boolean(base.running),
      lastSummary: lastSummary || null,
      lastRunAt: lastSummary?.at || base.lastRunAt || saved?.at || 0,
      config,
      cookieSaved: cookie,
      account: sessionStatus,
      root: currentRoot || findDouyinRoot({ resourcesPath: process.resourcesPath, appDir: path.join(__dirname, '..', '..', '..') }),
      homeDir,
      queuedShares: shareQueue ? shareQueue.list().length : 0,
      activity: activityLog ? activityLog.list(30) : [],
      contactsCount: lastContacts.length,
      socialRunning: Boolean(socialTimer),
      mentionRunning: Boolean(mentionTimer)
    };
  }

  async function comment({ awemeId, text, confirm }) {
    activityLog = activityLog || createActivityLog({ file: activityFile });
    const { config, adapters } = ensureService();
    const guard = service.writeGuard.authorize('comment', { confirm: confirm === true, key: awemeId });
    if (!guard.ok) {
      activityLog.append({ kind: 'comment', awemeId: String(awemeId || ''), text: String(text || '').slice(0, 300), ok: false, error: guard.reason });
      return { ok: false, reason: guard.reason };
    }
    try {
      const mention = config.writes.commentMention;
      const mentionPayload = mention?.enabled && mention.nick && mention.uid
        ? { nick: mention.nick, uid: mention.uid, secUid: mention.secUid || '' }
        : null;
      if (typeof adapters.executor.commentDirect !== 'function') throw new Error('direct comment executor unavailable');
      const result = await adapters.executor.commentDirect({ awemeId, text, mention: mentionPayload });
      if (result?.ok !== false) service.writeGuard.consume('comment', awemeId);
      activityLog.append({ kind: 'comment', awemeId: String(awemeId || ''), text: String(text || '').slice(0, 300), ok: result?.ok !== false, result });
      return result;
    } catch (error) {
      activityLog.append({ kind: 'comment', awemeId: String(awemeId || ''), text: String(text || '').slice(0, 300), ok: false, error: error.message });
      throw error;
    }
  }

  async function dm({ toId, to, text, confirm }) {
    activityLog = activityLog || createActivityLog({ file: activityFile });
    const { config, adapters } = ensureService();
    const guard = service.writeGuard.authorize('dm', { confirm: confirm === true, key: toId || to });
    if (!guard.ok) {
      activityLog.append({ kind: 'dm', toId: toId || '', to: to || '', text: String(text || '').slice(0, 300), ok: false, error: guard.reason });
      return { ok: false, reason: guard.reason };
    }
    try {
      const result = await adapters.executor.dm({ toId, to, text });
      if (result?.ok !== false) service.writeGuard.consume('dm', toId || to);
      activityLog.append({ kind: 'dm', toId: toId || '', to: to || '', text: String(text || '').slice(0, 300), ok: result?.ok !== false, result });
      return result;
    } catch (error) {
      activityLog.append({ kind: 'dm', toId: toId || '', to: to || '', text: String(text || '').slice(0, 300), ok: false, error: error.message });
      throw error;
    }
  }

  async function activityPage({ page = 0, pageSize = 10 } = {}) {
    activityLog = activityLog || createActivityLog({ file: activityFile });
    const size = Math.max(1, Math.min(50, Number(pageSize) || 10));
    const index = Math.max(0, Number(page) || 0);
    return {
      ok: true,
      page: index,
      pageSize: size,
      total: activityLog.count(),
      items: activityLog.list(size, index * size)
    };
  }

  async function contacts() {
    const root = findDouyinRoot({ resourcesPath: process.resourcesPath, appDir: path.join(__dirname, '..', '..', '..') });
    if (!root) return { ok: false, reason: '抖音脚本未安装' };
    const hadCookie = materializeCookie();
    try {
      const httpResult = await runNodeScript({ root, homeDir, script: 'tools/contacts-http.mjs', args: [], timeoutMs: 30000 });
      if (httpResult.ok && httpResult.data?.ok === true) {
        lastContacts = Array.isArray(httpResult.data.contacts) ? httpResult.data.contacts : [];
        return { ok: true, total: Number(httpResult.data.total) || lastContacts.length, contacts: lastContacts, data: httpResult.data };
      }
      const result = await runNodeScript({ root, homeDir, script: 'tools/contacts.mjs', args: [], timeoutMs: 45000 });
      if (!result.ok || result.data?.ok !== true) {
        return { ok: false, reason: result.data?.error || httpResult.data?.error || result.stderr || '读取互关好友失败', data: result.data };
      }
      lastContacts = Array.isArray(result.data.contacts) ? result.data.contacts : [];
      return { ok: true, total: Number(result.data.total) || lastContacts.length, contacts: lastContacts, data: result.data };
    } finally {
      if (hadCookie) removeMaterializedCookie();
    }
  }

  async function dmContacts({ includeContacts = true } = {}) {
    const root = findDouyinRoot({ resourcesPath: process.resourcesPath, appDir: path.join(__dirname, '..', '..', '..') });
    if (!root) return { ok: false, reason: '抖音脚本未安装' };
    const listed = await runNodeScript({ root, homeDir, script: 'tools/im-send.mjs', args: ['--list'], timeoutMs: 60000 });
    if (!listed.ok || listed.data?.ok !== true) {
      return { ok: false, reason: listed.data?.error || listed.stderr || '读取抖音会话列表失败', data: listed.data };
    }
    const conversations = Array.isArray(listed.data.people) ? listed.data.people : [];
    if (!includeContacts) return { ok: true, people: conversations, contactsTotal: 0, data: listed.data };
    const contactResult = await contacts();
    if (!contactResult.ok) {
      return { ok: true, people: conversations, contactsTotal: 0, data: listed.data };
    }
    const byId = new Map();
    for (const person of conversations) {
      if (person?.sec_uid) byId.set(person.sec_uid, { ...person, unread: Number(person.unread) || 0 });
    }
    for (const contact of contactResult.contacts || []) {
      const existing = byId.get(contact.secUid) || {};
      byId.set(contact.secUid, {
        ...existing,
        nick: contact.nickname || existing.nick || contact.remark || '',
        sec_uid: contact.secUid,
        uid: contact.uid,
        avatar: contact.avatar || existing.avatar || '',
        unread: Number(existing.unread) || 0,
        mutual: true
      });
    }
    return { ok: true, people: [...byId.values()], contactsTotal: contactResult.total || contactResult.contacts.length, data: listed.data };
  }

  async function loginStart() {
    const root = findDouyinRoot({ resourcesPath: process.resourcesPath, appDir: path.join(__dirname, '..', '..', '..') });
    if (!root) return { ok: false, reason: '抖音脚本未安装' };
    log('douyin', 'opening QR login browser');
    let result = await runNodeScript({ root, homeDir, script: 'tools/qr-login.mjs', args: ['start'], timeoutMs: 45000 });
    // 后台无头浏览器占着同一个 Chrome profile 时，start 会返回 profile_in_use。
    // 先正常关掉插件自己的后台浏览器，再重开登录窗口；不要假装“已打开”。
    if (result.data?.conflict === 'profile_in_use') {
      log('douyin', 'QR profile busy; closing background browser and retrying');
      await loginClose();
      await new Promise((resolve) => setTimeout(resolve, 800));
      result = await runNodeScript({ root, homeDir, script: 'tools/qr-login.mjs', args: ['start'], timeoutMs: 45000 });
    }
    if (!result.ok || result.data?.ok === false) {
      return { ok: false, reason: result.data?.error || result.data?.hint || (result.stderr || result.stdout || '启动登录浏览器失败').slice(-500), data: result.data };
    }
    return { ok: true, data: result.data };
  }

  async function loginCheck() {
    const root = findDouyinRoot({ resourcesPath: process.resourcesPath, appDir: path.join(__dirname, '..', '..', '..') });
    if (!root) return { ok: false, reason: '抖音脚本未安装' };
    const result = await runNodeScript({ root, homeDir, script: 'tools/qr-login.mjs', args: ['check'], timeoutMs: 30000 });
    // The browser can close itself after exporting the scanned credentials.
    const imported = importCookieFile();
    if (!imported && (!result.ok || result.data?.ok !== true)) {
      return { ok: false, reason: result.data?.error || result.stderr || '未检测到登录态', data: result.data };
    }
    const sessionStatus = await account({ force: true });
    if (sessionStatus.state === 'missing') return { ok: false, reason: '未收到扫码登录凭据' };
    if (sessionStatus.state === 'expired') return { ok: false, reason: '扫码凭据已失效，请重新扫码' };
    return { ok: true, account: sessionStatus };
  }

  async function loginClose() {
    const root = findDouyinRoot({ resourcesPath: process.resourcesPath, appDir: path.join(__dirname, '..', '..', '..') });
    if (!root) return { ok: false, reason: '抖音脚本未安装' };
    const result = await runNodeScript({ root, homeDir, script: 'tools/qr-login.mjs', args: ['close'], timeoutMs: 15000 });
    return { ok: result.ok, data: result.data, reason: result.ok ? undefined : result.stderr };
  }

  function stop() {
    disposed = true;
    stopSocialLoop();
    stopMentionLoop();
    service?.stop();
    service = null;
  }

  ensureSocialLoop();
  return { status, hasWork: () => Boolean(socialTimer || mentionTimer || socialBusy || mentionBusy || manualRun || materializedCookieUsers || service?.status()?.running), runOnce, saveConfig, loadConfig, setCookie, clearCookie, loginStart, loginCheck, loginClose, contacts, dmContacts, activityPage, comment, dm, stop, homeDir };
}

module.exports = { createDouyinRuntime };
