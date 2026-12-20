#!/usr/bin/env node
/**
 * tools/comments-read.mjs — 读取一条抖音作品的评论区（只读）。
 *
 * 目的：分析视频时不只看标题/标签，还能看到观众在说什么。
 * 做法：在已登录的抖音页面里调用页面自己的 XHR，让页面补签名/cookie。
 */
import { openPage, sleep } from '../lib/chrome.mjs'

const argv = process.argv.slice(2)
const argOf = (k, d = '') => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] ?? d) : d }
const AWEME = String(argOf('--aweme')).trim()
const LIMIT = Math.max(1, Math.min(50, Number(argOf('--limit', '12')) || 12))
const PAGE_URL = String(argOf('--url')).trim()
const WORK_ONLY = argv.includes('--work-only')
const out = (value) => { console.log(JSON.stringify(value, null, 1)); process.exitCode = value.ok ? 0 : 1 }
if (!AWEME) { out({ ok: false, error: '用法: --aweme <id> [--limit 12]' }); process.exit(1) }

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
  await c.send('Page.navigate', { url: PAGE_URL || `https://www.douyin.com/video/${AWEME}` })
  await sleep(3500)
  const here = await c.ev('location.href').catch(() => '')
  if (!String(here).includes('douyin.com')) throw new Error('页面未进入抖音: ' + here)
  const result = await c.ev(`(async () => {
    var COMMON = ${JSON.stringify(COMMON)};
    var AWEME = ${JSON.stringify(AWEME)};
    var LIMIT = ${LIMIT};
    var WORK_ONLY = ${WORK_ONLY ? 'true' : 'false'};
    function qs(d){ return Object.keys(d).map(function(k){return encodeURIComponent(k)+'='+encodeURIComponent(d[k]);}).join('&'); }
    function xhrGet(url) {
      return new Promise(function(resolve) {
        try {
          var x = new XMLHttpRequest();
          x.open('GET', url, true);
          x.withCredentials = true;
          x.setRequestHeader('accept', 'application/json');
          x.onload = function() { resolve({ status: x.status, text: x.responseText || '' }); };
          x.onerror = function() { resolve({ status: 0, text: '', error: 'xhr error' }); };
          x.timeout = 20000;
          x.ontimeout = function() { resolve({ status: 0, text: '', error: 'xhr timeout' }); };
          x.send();
        } catch (e) { resolve({ status: 0, text: '', error: String(e && e.message || e) }); }
      });
    }
    var detail = null;
    try {
      var dr = await fetch('/aweme/v1/web/aweme/detail/?' + qs(Object.assign({}, COMMON, { aweme_id: AWEME })), { credentials:'include', headers:{accept:'application/json'}, signal:AbortSignal.timeout(5500) });
      var dt = await dr.text(); var dj = null; try { dj = JSON.parse(dt) } catch(e) {}
      detail = dj && (dj.aweme_detail || (dj.aweme_details && dj.aweme_details[0])) || null;
    } catch(e) {}
    var type = detail && detail.aweme_type != null ? String(detail.aweme_type) : '0';
    var description = detail ? String(detail.desc || detail.title || '').trim().slice(0, 420) : '';
    if (WORK_ONLY) {
      if (!detail || String(detail.aweme_id || '') !== AWEME) {
        return JSON.stringify({ ok: false, error: '未读取到该作品的详情' });
      }
      return JSON.stringify({ ok: true, desc: description, aweme_type: type });
    }
    var url = '/aweme/v1/web/comment/list/?' + qs(Object.assign({}, COMMON, {
      aweme_id: AWEME, item_id: AWEME, aweme_type: type,
      cursor: '0', count: String(LIMIT), item_type: type, insert_ids: ''
    }));
    var r = await xhrGet(url);
    var parsed = null; try { parsed = JSON.parse(r.text) } catch(e) {}
    var comments = Array.isArray(parsed && parsed.comments) ? parsed.comments : [];
    function textOf(x){
      if (!x) return '';
      return String(x.text || x.content || '').replace(/\\s+/g, ' ').trim().slice(0, 300);
    }
    return JSON.stringify({
      ok: Boolean(parsed) && comments.length >= 0,
      http: r.status,
      status_code: parsed ? parsed.status_code : null,
      aweme_type: type,
      desc: description.slice(0, 300),
      total: parsed && parsed.total != null ? Number(parsed.total) : null,
      count: comments.length,
      comments: comments.slice(0, LIMIT).map(function(x){
        var u = x.user || {};
        return {
          text: textOf(x),
          digg: Number(x.digg_count) || 0,
          replies: Number(x.reply_comment_total || x.sub_comment_count) || 0,
          nick: String(u.nickname || '').slice(0, 60),
          cid: String(x.cid || '')
        };
      }).filter(function(x){ return x.text; }),
      error: r.error || undefined,
      head: String(r.text || '').slice(0, 200)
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
