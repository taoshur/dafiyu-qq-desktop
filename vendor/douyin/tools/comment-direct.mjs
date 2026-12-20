#!/usr/bin/env node
/**
 * tools/comment-direct.mjs — 在已登录的抖音页面里直接调用评论发布接口。
 *
 * 和 comment-api.mjs 的 UI 点击路线不同：这里不点评论框、不找发布按钮，
 * 只复用页面自己的 cookie / 签名环境 POST /aweme/v1/web/comment/publish/。
 *
 * 用法：
 *   node tools/comment-direct.mjs --aweme <id> --text "正文" [--root 一级评论id --reply-to 楼中楼id] [--dry]
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openPage, sleep } from '../lib/chrome.mjs'
import { homeDir } from '../lib/paths.mjs'

const argv = process.argv.slice(2)
const argOf = (k, d = '') => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] ?? d) : d }
const DRY = argv.includes('--dry')
const AWEME = String(argOf('--aweme')).trim()
const TEXT = String(argOf('--text')).trim()
const NAME = String(argOf('--name')).trim()
const UID = String(argOf('--uid')).trim()
const SEC_UID = String(argOf('--sec-uid')).trim()
const ROOT = String(argOf('--root')).trim()
const REPLY_TO = String(argOf('--reply-to')).trim()
const PAGE_URL = String(argOf('--url')).trim()
const out = (value) => { console.log(JSON.stringify(value, null, 1)); process.exitCode = value.ok ? 0 : 1 }

if (!AWEME || !TEXT || (REPLY_TO && !ROOT)) {
  out({ ok: false, delivery: 'rejected', stage: '准备参数', error: '需要作品 ID 和正文，回复楼中楼时还需要一级评论 ID' })
  process.exit(1)
}

const COMMON = {
  device_platform: 'webapp', aid: '6383', channel: 'channel_pc_web',
  pc_client_type: '1', version_code: '190500', version_name: '19.5.0',
  cookie_enabled: 'true', screen_width: '1920', screen_height: '1080',
  browser_language: 'zh-CN', browser_platform: 'Win32',
  browser_name: 'Chrome', browser_version: '141.0.0.0',
  engine_name: 'Blink', engine_version: '141.0.0.0',
  os_name: 'Windows', os_version: '10', platform: 'PC'
}

function withDeadline(operation, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}超时`)), ms)
  })
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer))
}

function typeFromNotice() {
  if (!ROOT) return null
  try {
    const state = JSON.parse(readFileSync(join(homeDir({ create: false }), 'notice.json'), 'utf8'))
    const item = state.items.find((row) => String(row.aweme_id) === AWEME && String(row.comment_id) === (REPLY_TO || ROOT))
    return Number.isSafeInteger(item?.aweme_type) && item.aweme_type >= 0 ? item.aweme_type : null
  } catch { return null }
}

async function waitForCommentPage(page, root) {
  const expires = Date.now() + 24000
  const source = `(() => ({
    sdk: typeof window.bdms === 'object' && !XMLHttpRequest.prototype.open.toString().includes('[native code]'),
    editor: Boolean(document.querySelector('#comment-input-container, .public-DraftEditor-content, [data-e2e="feed-comment-icon"], video')),
    comments: Boolean(document.querySelector('[data-e2e="comment-item"]'))
  }))()`
  let state
  while (Date.now() < expires) {
    state = await withDeadline(page.ev(source), 3500, '读取评论区加载状态')
    if (state?.sdk && (root ? state.comments : state.editor)) return
    await sleep(650)
  }
  throw new Error('评论区尚未加载完成，未提交评论')
}

async function observeCommentSubmission(page) {
  if (typeof page.on !== 'function') return null
  await withDeadline(page.send('Network.enable', { maxPostDataSize: 8192 }), 4000, '启动提交回执监测')
  let requestId
  let http
  let resolve
  const receipt = new Promise((done) => { resolve = done })
  page.on('Network.requestWillBeSent', (event) => {
    const url = new URL(event.request.url)
    if (requestId || event.request.method !== 'POST' || !(url.hostname === 'douyin.com' || url.hostname.endsWith('.douyin.com')) ||
        !/^\/aweme\/v1\/web\/comment\/publish\/?$/.test(url.pathname)) return
    if (event.request.postData) {
      const posted = new URLSearchParams(event.request.postData)
      if (posted.get('aweme_id') !== AWEME || (posted.get('reply_id') || '') !== ROOT ||
          (posted.get('reply_to_reply_id') || '0') !== (REPLY_TO || '0')) return
    }
    requestId = event.requestId
  })
  page.on('Network.responseReceived', (event) => {
    if (requestId && event.requestId === requestId) http = event.response.status
  })
  page.on('Network.loadingFinished', async (event) => {
    if (!requestId || event.requestId !== requestId) return
    try {
      const payload = await withDeadline(page.send('Network.getResponseBody', { requestId }), 2500, '读取发布响应')
      const raw = payload.base64Encoded ? Buffer.from(payload.body, 'base64').toString('utf8') : payload.body
      const data = JSON.parse(raw)
      const cid = data?.comment?.cid
      if (http >= 200 && http < 300 && (data.status_code == null || String(data.status_code) === '0') &&
          typeof cid === 'string' && /^[1-9]\d*$/.test(cid)) {
        resolve({ ok: true, delivery: 'confirmed', stage: '提交评论', http, status_code: data.status_code ?? null, cid })
      }
    } catch { /* the page callback can still provide the receipt */ }
  })
  return { receipt, details: () => ({ http, attempted: Boolean(requestId) }) }
}

let c
let watcher
let stage = '打开抖音浏览器'
try {
  c = await withDeadline(openPage({
    isolated: true, useTargetEndpoint: true, signal: AbortSignal.timeout(18000)
  }), 21000, stage)
  stage = '打开作品'
  const workUrl = new URL(PAGE_URL || `https://www.douyin.com/note/${AWEME}`)
  if (workUrl.protocol !== 'https:' || !['douyin.com', 'www.douyin.com'].includes(workUrl.hostname)) {
    throw new Error('作品地址不属于抖音')
  }
  if (ROOT) workUrl.searchParams.set('comment_id', ROOT)
  await withDeadline(c.send('Page.navigate', { url: workUrl.href }), 8000, stage)
  await sleep(1800)
  const here = new URL(await withDeadline(c.ev('location.href'), 5000, stage))
  if (here.protocol !== 'https:' || !['douyin.com', 'www.douyin.com'].includes(here.hostname)) {
    throw new Error('未能打开抖音作品页面')
  }
  if (!['/video/' + AWEME, '/note/' + AWEME].includes(here.pathname.replace(/\/$/, ''))) {
    throw new Error('当前页面和待回复的作品不一致')
  }
  stage = '读取作品类型'
  const cachedType = typeFromNotice()
  let detail = null
  if (cachedType == null) {
    const query = JSON.stringify(new URLSearchParams({ ...COMMON, aweme_id: AWEME }).toString())
    detail = await withDeadline(c.ev(`(async () => {
      try {
        const response = await fetch('/aweme/v1/web/aweme/detail/?' + ${query}, {
          credentials: 'include', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000)
        });
        const data = await response.json();
        const work = data?.aweme_detail || data?.aweme_details?.[0];
        return work ? { type: work.aweme_type, desc: String(work.desc || '').slice(0, 100) } : null;
      } catch { return null; }
    })()`), 6500, stage).catch(() => null)
  }
  const workType = cachedType ?? detail?.type
  if (workType == null && here.pathname.startsWith('/note/')) throw new Error('未能确认图文作品类型')
  stage = '等待评论区就绪'
  await waitForCommentPage(c, ROOT)
  if (!DRY) watcher = await observeCommentSubmission(c)
  stage = DRY ? '预演请求' : '提交评论'
  const pageResult = c.ev(`(async () => {
    var COMMON = ${JSON.stringify(COMMON)};
    var AWEME = ${JSON.stringify(AWEME)};
    var TEXT = ${JSON.stringify(TEXT)};
    var NAME = ${JSON.stringify(NAME)};
    var UID = ${JSON.stringify(UID)};
    var SEC = ${JSON.stringify(SEC_UID)};
    var ROOT = ${JSON.stringify(ROOT)};
    var REPLYTO = ${JSON.stringify(REPLY_TO)};
    var DRY = ${DRY ? 'true' : 'false'};
    function qs(d){ return Object.keys(d).map(function(k){return encodeURIComponent(k)+'='+encodeURIComponent(d[k]);}).join('&'); }
    var detail = ${JSON.stringify(detail)};
    var AWEME_TYPE = ${JSON.stringify(String(workType ?? 0))};
    var body = Object.assign({}, COMMON, {
      aweme_id: AWEME, text: TEXT, text_extra: '[]',
      aweme_type: AWEME_TYPE, channel_id: '0', city: '', sticker_id: '', is_fold: '0'
    });
    if (ROOT) { body.reply_id = ROOT; body.reply_to_reply_id = REPLYTO || '0'; }
    var extra = [];
    if (NAME && UID) {
      var at = '@' + NAME;
      var pos = TEXT.indexOf(at);
      if (pos < 0) { TEXT = (at + ' ' + TEXT).trim(); pos = 0; }
      body.text = TEXT;
      extra = [{ start: pos, end: pos + at.length, type: 0, user_id: UID, sec_uid: SEC || '', hashtag_name: '', hashtag_id: '' }];
      body.text_extra = JSON.stringify(extra);
    }
    var endpoint = '/aweme/v1/web/comment/publish/';
    var url = endpoint + '?' + qs(Object.assign({}, COMMON, { app_name: 'aweme' }));
    if (DRY) return JSON.stringify({ ok: true, dry: true, aweme_id: AWEME, aweme_type: AWEME_TYPE, url: url, body: body, detail });
    function request(method, url, body) {
      return new Promise(function(resolve) {
        try {
          var x = new XMLHttpRequest();
          x.open(method, url, true);
          x.withCredentials = true;
          if (body) x.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
          x.onload = function() { resolve({ status: x.status, text: x.responseText || '' }); };
          x.onerror = function() { resolve({ status: 0, text: '', error: '网络请求失败' }); };
          x.timeout = method === 'POST' ? 25000 : 12000;
          x.ontimeout = function() { resolve({ status: 0, text: '', error: '请求超时' }); };
          x.onabort = function() { resolve({ status: 0, text: '', error: '请求取消' }); };
          x.send(body ? new URLSearchParams(body).toString() : null);
        } catch (e) { resolve({ status: 0, text: '', error: String(e && e.message || e) }); }
      });
    }
    function readJson(value) {
      try { return JSON.parse(value); } catch (e) { return null; }
    }
    var sentAt = Math.floor(Date.now() / 1000);
    var r = await request('POST', url, body);
    var parsed = readJson(r.text);
    var code = parsed?.status_code;
    var cid = typeof parsed?.comment?.cid === 'string' && /^[1-9][0-9]*$/.test(parsed.comment.cid) ? parsed.comment.cid : '';
    var accepted = r.status >= 200 && r.status < 300 && Boolean(cid) && (code == null || String(code) === '0');
    var rejected = (code != null && /^-?[0-9]+$/.test(String(code)) && Number(code) !== 0)
      || (r.status >= 400 && r.status < 500 && r.status !== 408);
    var receipt = {
      ok: accepted,
      delivery: accepted ? 'confirmed' : rejected ? 'rejected' : 'unknown',
      stage: '提交评论',
      http: r.status,
      status_code: code ?? null,
      status_msg: parsed?.status_msg || '',
      cid: cid || undefined,
      error: r.error
    };
    if (accepted || rejected || !ROOT) return JSON.stringify(receipt);

    // A missing receipt can mean the post went through. Check this thread once, without reposting.
    var listUrl = '/aweme/v1/web/comment/list/reply/?' + qs(Object.assign({}, COMMON, {
      item_id: AWEME, comment_id: ROOT, cursor: '0', count: '20', item_type: AWEME_TYPE
    }));
    var check = await request('GET', listUrl);
    var list = readJson(check.text);
    if (check.status !== 200 || !Array.isArray(list?.comments) || String(list.status_code) !== '0') {
      receipt.readback = '评论楼回读失败';
      return JSON.stringify(receipt);
    }
    var matches = list.comments.filter(function(row) {
      return row?.text === body.text && Number(row.create_time) >= sentAt &&
        String(row.root_comment_id || row.reply_id || '') === ROOT &&
        String(row.reply_to_reply_id || '0') === (REPLYTO || '0') &&
        typeof row.cid === 'string' && /^[1-9][0-9]*$/.test(row.cid);
    });
    var own = matches.filter(function(row) {
      return row.is_self === true || row.is_self === 1 || row.user?.is_me === true;
    });
    if (own.length === 1) {
      receipt.ok = true;
      receipt.delivery = 'confirmed';
      receipt.cid = own[0].cid;
      receipt.readback = '已核对本账号回复和目标评论';
    } else {
      receipt.readback = matches.length ? '看到相同回复，归属待确认' : '暂未看到对应回复';
    }
    return JSON.stringify(receipt);
  })()`).then((result) => JSON.parse(result))
  const result = await withDeadline(watcher ? Promise.race([pageResult, watcher.receipt]) : pageResult, DRY ? 6000 : 39000, stage)
  out(result)
} catch (error) {
  const observation = watcher?.details()
  const submitting = stage === '提交评论' && !DRY
  const info = submitting && observation ? (observation.attempted ? '已观察到发送请求' : '未观察到发送请求') : ''
  out({
    ok: false, stage, delivery: submitting ? 'unknown' : 'rejected',
    http: observation?.http,
    error: [String(error?.message || error).slice(0, 400), info].filter(Boolean).join(' · ')
  })
} finally {
  if (c) await withDeadline(Promise.resolve(c.close()), 3000, '关闭独立作品页').catch(() => {})
}
