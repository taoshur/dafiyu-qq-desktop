'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createWebWriteExecutor } = require('../src/main/douyin/adapters/write');
const { mentionReplyTarget, hasMentionReplyAttempt, sendMentionReply } = require('../src/main/douyin/mention-reply');

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dafiyu-comment-reply-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'tools'));
  return root;
}

test('楼中楼传楼根和来评 ID，一级评论只传自身 ID', () => {
  const root = { aweme_id: '1000', comment_id: '2000' };
  const nested = { ...root, comment_id: '3000', root_comment_id: '2000', reply_to_comment_id: '4000' };
  assert.deepEqual(mentionReplyTarget({ ...root, root_comment_id: '0' }), {
    awemeId: '1000', root: '2000', replyTo: '', url: 'https://www.douyin.com/video/1000'
  });
  assert.deepEqual(mentionReplyTarget(nested), {
    awemeId: '1000', root: '2000', replyTo: '3000', url: 'https://www.douyin.com/video/1000'
  });
  assert.equal(mentionReplyTarget({ ...root, comment_level: 2 }), null);
});

test('发送楼中楼回复仍在抖音脚本目录启动，保留成功和失败回执', async (t) => {
  const root = tempRoot(t);
  fs.writeFileSync(path.join(root, 'tools', 'comment-direct.mjs'), [
    'import assert from "node:assert/strict";',
    'assert.deepEqual(process.argv.slice(2).filter((_, i) => i !== 3),',
    '["--aweme","1000","--text","--root","2000","--reply-to","3000"]);',
    'const mode = process.argv[5];',
    'if (mode === "missing") process.exit(0);',
    'if (mode === "rejected") {',
    'console.log(JSON.stringify({ ok:false, stage:"提交评论", delivery:"rejected", http:200, status_code:17 }));',
    'process.exitCode = 1;',
    '} else console.log(JSON.stringify({ok:true, cid:"4000", http:200,status_code:0}));'
  ].join('\n'));
  const executor = createWebWriteExecutor({ root, homeDir: root, nodePath: process.execPath });
  const request = { awemeId: '1000', root: '2000', replyTo: '3000' };
  const sent = await executor.commentDirect({ ...request, text: 'ok' });
  assert.equal(sent.receipt.cid, '4000');
  assert.equal(sent.receipt.http, 200);
  assert.equal(sent.receipt.statusCode, 0);
  await assert.rejects(executor.commentDirect({ ...request, text: 'rejected' }), (error) => {
    assert.equal(error.delivery, 'rejected');
    assert.equal(error.receipt.statusCode, 17);
    assert.match(error.message, /HTTP 200.*抖音状态 17/);
    return true;
  });
  await assert.rejects(executor.commentDirect({ ...request, text: 'missing' }), { delivery: 'unknown' });
});

test('写入尝试记录再提交，未确认结果跨轮询和重启都不重发', async () => {
  const target = { awemeId: '1000', root: '2000', replyTo: '3000' };
  const state = { count: 0, replied: { '5000': { cid: '6000' } } };
  const saved = [];
  let submissions = 0;
  const options = {
    target, text: '回复', state,
    persist: () => saved.push(structuredClone(state)),
    send: async (request) => {
      assert.equal(saved[0].attempts['3000'].delivery, 'unknown');
      assert.equal(request.replyTo, '3000');
      submissions += 1;
      throw Object.assign(new Error('回读没有看到回复'), { delivery: 'unknown', receipt: { http: 0 } });
    }
  };
  const first = await sendMentionReply(options);
  assert.equal(first.delivery, 'unknown');
  assert.equal(first.receipt.http, 0);
  assert.equal(await sendMentionReply(options), null);
  assert.equal(await sendMentionReply({ ...options, state: saved[0] }), null);
  assert.equal(submissions, 1);
  assert.equal(state.count, 1);
  assert.equal(hasMentionReplyAttempt(state, '5000'), true);
});

test('确认成功保存评论 ID，明确拒绝和落盘失败都不伪造成功', async () => {
  const state = { count: 0 };
  const request = { state, text: '测试', persist: () => {} };
  const sent = await sendMentionReply({
    ...request, target: { awemeId: '1000', root: '2000' },
    send: async () => ({ ok: true, cid: '5000', receipt: { http: 200 } })
  });
  assert.equal(sent.delivery, 'confirmed');
  assert.equal(state.replied['2000'].cid, '5000');
  const rejected = await sendMentionReply({
    ...request, target: { awemeId: '1000', root: '2000', replyTo: '3000' },
    send: async () => { throw Object.assign(new Error('失败'), { delivery: 'rejected' }); }
  });
  assert.equal(rejected.delivery, 'rejected');
  assert.equal(state.count, 1);
  let sentAfterDiskError = false;
  await assert.rejects(sendMentionReply({
    ...request, target: { awemeId: '1000', root: '4000' },
    persist: () => { throw new Error('写入失败'); },
    send: async () => { sentAfterDiskError = true; }
  }), /写入失败/);
  assert.equal(sentAfterDiskError, false);
});

test('网页发送只提交一次，回读仅在结果不明时进行', (t) => {
  const root = tempRoot(t);
  fs.mkdirSync(path.join(root, 'lib'));
  fs.copyFileSync(path.resolve(__dirname, '../vendor/douyin/lib/paths.mjs'), path.join(root, 'lib', 'paths.mjs'));
  fs.copyFileSync(path.resolve(__dirname, '../vendor/douyin/tools/comment-direct.mjs'), path.join(root, 'tools', 'comment-direct.mjs'));
  fs.writeFileSync(path.join(root, 'lib', 'chrome.mjs'), [
    'import assert from "node:assert/strict";',
    'const mode = process.env.DOUYIN_TEST_MODE;',
    'let posts=0, reads=0;',
    'const events=new Map();',
    'export const sleep=async()=>{};',
    'globalThis.fetch=async()=>({ json:async() => ({aweme_detail:{aweme_type:0}}) });',
    'globalThis.XMLHttpRequest=class {',
    'open(method,url) { this.method=method; this.url=url; }',
    'setRequestHeader() {}',
    'send(body) {',
    ' if (this.method==="POST") {',
    '  posts++; assert.equal(posts,1);',
    '  const form=new URLSearchParams(body);',
    '  assert.equal(form.get("reply_id"),"2000"); assert.equal(form.get("reply_to_reply_id"),"3000");',
    '  if (mode==="network-confirmed") {',
    '    events.get("Network.requestWillBeSent")({requestId:"target",request:{method:"POST",url:"https://www-hj.douyin.com"+this.url,postData:body}});',
    '    events.get("Network.responseReceived")({requestId:"target",response:{status:200}});',
    '    events.get("Network.loadingFinished")({requestId:"target"});',
    '    return;',
    '  }',
    '  if (mode==="timeout"||mode==="read-confirmed"||mode==="read-ambiguous") return this.ontimeout();',
    '  this.status=200;',
    '  this.responseText=JSON.stringify(mode==="reject"?{status_code:17}:{status_code:0,comment:{cid:"4000"}});',
    ' } else {',
    '  reads++; assert.equal(reads,1);',
    '  assert.match(this.url,/comment_id=2000/);',
    '  this.status=200;',
    '  this.responseText=JSON.stringify({status_code:0,comments:mode==="timeout"?[]:[{',
    '   cid:"5000",root_comment_id:"2000",reply_to_reply_id:"3000",text:"测试",create_time:Math.floor(Date.now()/1000),is_self:mode==="read-confirmed"',
    '  }]});',
    ' }',
    ' this.onload();',
    '} };',
    'export async function openPage() { return {on:(event,fn)=>events.set(event,fn),send:async(method)=>method==="Network.getResponseBody"?{body:\'{"status_code":0,"comment":{"cid":"6000"}}\'}:{},ev:async(expr)=>expr==="location.href"?"https://www.douyin.com/video/1000":expr.includes("document.querySelector")?{sdk:true,editor:true,comments:true}:await eval(expr),close:async()=>{',
    'assert.equal(posts,1); assert.equal(reads,["timeout","read-confirmed","read-ambiguous"].includes(mode)?1:0);',
    '} }; }'
  ].join('\n'));
  const cases = [
    ['accepted', 'confirmed', '4000', undefined],
    ['network-confirmed', 'confirmed', '6000', undefined],
    ['reject', 'rejected', undefined, undefined],
    ['timeout', 'unknown', undefined, '暂未看到对应回复'],
    ['read-confirmed', 'confirmed', '5000', '已核对本账号回复和目标评论'],
    ['read-ambiguous', 'unknown', undefined, '看到相同回复，归属待确认']
  ];
  for (const [mode, delivery, cid, readback] of cases) {
    const run = spawnSync(process.execPath, [
      path.join(root, 'tools', 'comment-direct.mjs'), '--aweme', '1000', '--text', '测试',
      '--root', '2000', '--reply-to', '3000', '--url', 'https://www.douyin.com/video/1000'
    ], { encoding: 'utf8', env: { ...process.env, DOUYIN_TEST_MODE: mode } });
    assert.equal(run.stderr, '', mode);
    const result = JSON.parse(run.stdout);
    assert.equal(result.delivery, delivery, mode);
    assert.equal(result.cid, cid, mode);
    assert.equal(result.readback, readback, mode);
    assert.equal(result.ok, delivery === 'confirmed', mode);
  }
});

test('独立评论页由浏览器创建，连接失败也关闭自己创建的标签页', async (t) => {
  const root = tempRoot(t);
  const previousHome = process.env.DOUYIN_HOME;
  process.env.DOUYIN_HOME = root;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DOUYIN_HOME;
    else process.env.DOUYIN_HOME = previousHome;
  });
  fs.writeFileSync(path.join(root, 'runtime.json'), JSON.stringify({ cdpPort: 9913 }));
  const calls = [];
  let found = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    calls.push([path, options?.method]);
    if (path === '/json/version') return new Response('{}');
    if (path === '/json/new') return new Response('{"id":"isolated"}');
    if (path === '/json/list') return new Response(JSON.stringify([
      { id: 'existing', type: 'page', url: 'https://www.douyin.com/' },
      ...(found ? [{ id: 'isolated', webSocketDebuggerUrl: 'ws://127.0.0.1:9913/isolated' }] : [])
    ]));
    if (path === '/json/close/isolated') return new Response('closed');
    assert.fail(path);
  });
  const RealSocket = WebSocket;
  globalThis.WebSocket = class extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    constructor(url) {
      super();
      assert.match(url, /\/isolated$/);
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send(raw) {
      const { id } = JSON.parse(raw);
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result: {} }) })));
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  };
  t.after(() => { globalThis.WebSocket = RealSocket; });
  const { openPage } = await import('../vendor/douyin/lib/chrome.mjs');
  const page = await openPage({ isolated: true, useTargetEndpoint: true, signal: AbortSignal.timeout(1000) });
  await page.close();
  assert.ok(calls.some(([path, method]) => path === '/json/new' && method === 'PUT'));
  found = false;
  await assert.rejects(openPage({ isolated: true, useTargetEndpoint: true }), /没有可用的 page target/);
  assert.equal(calls.filter(([path]) => path === '/json/close/isolated').length, 2);
});
