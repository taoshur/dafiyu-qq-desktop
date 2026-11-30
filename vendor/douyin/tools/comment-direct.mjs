#!/usr/bin/env node
/**
 * tools/comment-direct.mjs — 在已登录的抖音页面里直接调用评论发布接口。
 *
 * 和 comment-api.mjs 的 UI 点击路线不同：这里不点评论框、不找发布按钮，
 * 只复用页面自己的 cookie / 签名环境 POST /aweme/v1/web/comment/publish/。
 *
 * 用法：
 *   node tools/comment-direct.mjs --aweme <id> --text "正文" [--name 昵称 --uid 数字uid --sec-uid sec_uid] [--dry]
 */
import { openPage, sleep } from '../lib/chrome.mjs'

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
const out = (value) => { console.log(JSON.stringify(value, null, 1)); process.exitCode = value.ok ? 0 : 1 }

if (!AWEME || !TEXT) { out({ ok: false, error: '用法: --aweme <id> --text <正文>' }); process.exit(1) }

const COMMON = {
  device_platform: 'webapp', aid: '6383', channel: 'channel_pc_web',
  pc_client_type: '1', version_code: '190500', version_name: '19.5.0',
  cookie_enabled: 'true', screen_width: '1920', screen_height: '1080',
  browser_language: 'zh-CN', browser_platform: 'Win32',
  browser_name: 'Chrome', browser_version: '141.0.0.0',
  engine_name: 'Blink', engine_version: '141.0.0.0',
  os_name: 'Windows', os_version: '10', platform: 'PC'
}

let c
try {
  c = await openPage({ isolated: true })
  await c.send('Page.navigate', { url: 'https://www.douyin.com/' })
  await sleep(4500)
  await c.send('Page.navigate', { url: `https://www.douyin.com/note/${AWEME}` })
  await sleep(3500)
  const here = await c.ev('location.href').catch(() => '')
  if (!String(here).includes('douyin.com')) throw new Error('页面未进入抖音: ' + here)
  const result = await c.ev(`(async () => {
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
    function pick(o){ for (var i=1;i<arguments.length;i++){ var v=o&&o[arguments[i]]; if (v!==undefined&&v!==null&&v!=='') return v } return ''; }
    var detail = null;
    try {
      var dr = await fetch('/aweme/v1/web/aweme/detail/?' + qs(Object.assign({}, COMMON, { aweme_id: AWEME })), { credentials:'include', headers:{accept:'application/json'} });
      var dt = await dr.text(); var dj = null; try { dj = JSON.parse(dt) } catch(e) {}
      detail = dj && (dj.aweme_detail || (dj.aweme_details && dj.aweme_details[0])) || null;
    } catch(e) {}
    var AWEME_TYPE = detail && detail.aweme_type != null ? String(detail.aweme_type) : '0';
    var body = Object.assign({}, COMMON, {
      aweme_id: AWEME, text: TEXT, text_extra: '[]',
      aweme_type: AWEME_TYPE, channel_id: '0', city: '', sticker_id: '', is_fold: '0'
    });
    if (ROOT) { body.reply_id = ROOT; if (REPLYTO) body.reply_to_reply_id = REPLYTO; }
    var extra = [];
    if (NAME && UID) {
      var at = '@' + NAME;
      var pos = TEXT.indexOf(at);
      if (pos < 0) { TEXT = (at + ' ' + TEXT).trim(); pos = 0; }
      body.text = TEXT;
      extra = [{ start: pos, end: pos + at.length, type: 0, user_id: UID, sec_uid: SEC || '', hashtag_name: '', hashtag_id: '' }];
      body.text_extra = JSON.stringify(extra);
    }
    var url = '/aweme/v1/web/comment/publish/?' + qs(Object.assign({}, COMMON, { app_name: 'aweme' }));
    if (DRY) return JSON.stringify({ ok: true, dry: true, aweme_id: AWEME, aweme_type: AWEME_TYPE, url: url, body: body, detail: detail ? { desc: String(detail.desc || '').slice(0, 100), type: detail.aweme_type } : null });
    function xhrPost(url, body) {
      return new Promise(function(resolve) {
        try {
          var x = new XMLHttpRequest();
          x.open('POST', url, true);
          x.withCredentials = true;
          x.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
          x.onload = function() { resolve({ status: x.status, text: x.responseText || '' }); };
          x.onerror = function() { resolve({ status: 0, text: '', error: 'xhr error' }); };
          x.timeout = 25000;
          x.ontimeout = function() { resolve({ status: 0, text: '', error: 'xhr timeout' }); };
          x.send(new URLSearchParams(body).toString());
        } catch (e) { resolve({ status: 0, text: '', error: String(e && e.message || e) }); }
      });
    }
    var r = await xhrPost(url, body);
    var text = r.text;
    var parsed = null; try { parsed = JSON.parse(text) } catch(e) {}
    var cid = parsed && parsed.comment && parsed.comment.cid ? String(parsed.comment.cid) : '';
    return JSON.stringify({
      ok: Boolean(cid),
      http: r.status,
      status_code: parsed ? parsed.status_code : null,
      status_msg: parsed ? parsed.status_msg : '',
      cid: cid || undefined,
      aweme_type: AWEME_TYPE,
      text_extra: extra,
      head: String(text).slice(0, 300),
      error: r.error
    });
  })()`)
  let data
  try { data = JSON.parse(result) } catch { out({ ok: false, error: '页面没有返回 JSON', raw: String(result).slice(0, 400) }); }
  if (data) out(data)
} catch (error) {
  out({ ok: false, error: String(error?.message || error).slice(0, 500) })
} finally {
  try { await c?.close() } catch { /* ignore */ }
}
