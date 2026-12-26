'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createDouyinRuntime } = require('../src/main/douyin/runtime');
const { createDouyinService } = require('../src/main/douyin/service');
const { readFeedDiagnostics } = require('../src/main/douyin/adapters/web-collector');

function createRuntime(t, sessionRunner) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dafiyu-douyin-test-'));
  const runtime = createDouyinRuntime({
    paths: { stateDir: dir },
    getSettings: () => ({ repoRoot: dir }),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(value),
      decryptString: (value) => value.toString()
    },
    sessionRunner
  });
  t.after(() => {
    runtime.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return runtime;
}

test('会话状态使用远端结果、合并并发检查，并支持手动复查', async (t) => {
  const requests = [];
  let result = { ok: true, data: { ok: true, state: 'valid' } };
  const runtime = createRuntime(t, async (options) => {
    requests.push(options);
    return result;
  });

  assert.equal((await runtime.status()).account.state, 'missing');
  runtime.setCookie('sessionid=fixture');
  const states = await Promise.all([runtime.status(), runtime.status()]);
  assert.ok(states.every(({ account }) => account.state === 'valid' && account.loggedIn));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].input, 'sessionid=fixture');
  assert.deepEqual(requests[0].args, ['--check-session']);
  assert.equal(fs.existsSync(path.join(runtime.homeDir, 'douyin_cookie.txt')), false);

  result = { ok: false, data: { state: 'unverified' } };
  assert.equal((await runtime.status()).account.state, 'valid');
  const uncertain = (await runtime.status({ checkSession: true })).account;
  assert.equal(uncertain.state, 'unverified');
  assert.equal(uncertain.loggedIn, false);

  result = { ok: false, data: { state: 'expired' } };
  assert.equal((await runtime.status({ checkSession: true })).account.state, 'expired');
  assert.equal((await runtime.runOnce()).summary.outcome, 'session-expired');
  assert.equal((await runtime.status()).lastSummary.outcome, 'session-expired');
});

test('清除凭据后，进行中的请求不能恢复旧的登录状态', async (t) => {
  let complete;
  const runtime = createRuntime(t, () => new Promise((resolve) => { complete = resolve; }));
  runtime.setCookie('sessionid=fixture');
  const pending = runtime.status();
  assert.equal(typeof complete, 'function');
  runtime.clearCookie();
  complete({ ok: true, data: { ok: true, state: 'valid' } });
  assert.equal((await pending).account.state, 'missing');
});

test('会话探针区分空好友列表、明确失效和无法确认，并且只查总数', () => {
  const file = path.resolve(__dirname, '../vendor/douyin/tools/contacts-http.mjs');
  const cases = [
    [200, { status_code: 0, total: 0 }, 'valid'],
    [401, {}, 'expired'],
    [403, {}, 'unverified'],
    [200, { status_code: 17, status_msg: '请重新登录' }, 'expired'],
    [200, { status_code: 0 }, 'unverified'],
    [200, { status_code: 12, status_msg: '服务繁忙' }, 'unverified']
  ];
  for (const [status, body, state] of cases) {
    const mock = 'globalThis.fetch=async(url,options)=>{const q=new URL(url);'
      + 'if(q.searchParams.get("only_total")!=="1"||options.redirect!=="error"||options.headers.cookie!=="sessionid=fixture")'
      + 'throw new Error("unexpected probe");return new Response('
      + JSON.stringify(JSON.stringify(body)) + ',{status:' + status + '})}';
    const run = spawnSync(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(mock), file, '--check-session'
    ], { input: 'sessionid=fixture', encoding: 'utf8' });
    assert.equal(JSON.parse(run.stdout).state, state, run.stderr);
    assert.equal(run.status, state === 'valid' ? 0 : 1);
    assert.ok(!run.stdout.includes('sessionid'));
  }
});

test('推荐流诊断区分全部失败、有效空结果和部分来源失败', () => {
  assert.throws(() => readFeedDiagnostics({ rows: [], meta: [] }), /未返回有效数据/);
  assert.throws(() => readFeedDiagnostics({ rows: [], meta: [{ status: 12, new: 0 }] }), /未返回有效数据/);
  assert.deepEqual(readFeedDiagnostics({
    rows: [], meta: [{ status: 0, new: 0 }, { status: 0, new: 0 }, { status: 0, new: 0 }, { status: 0, new: 0 }]
  }), { fetched: 0, sourcesFailed: 0 });
  assert.deepEqual(readFeedDiagnostics({
    rows: [], meta: [{ status: 0, new: 6 }, { status: 0, new: 3 }, { status: 12, new: 0 }]
  }), { fetched: 9, sourcesFailed: 2 });
});

test('单轮结果区分采集失败、来源为空、筛选为空和模型失败', async () => {
  const video = { awemeId: '1', url: 'https://www.douyin.com/video/1', title: '一条带评论的测试视频标题用来验收', duration: 40 };
  const all = [
    [async () => { throw new Error('读取超时'); }, 'collector-failed', false],
    [async () => [], 'empty-feed', true],
    [async ({ report }) => { report({ fetched: 4, sourcesFailed: 1 }); return []; }, 'filtered', true],
    [async () => [{ ...video, title: '' }], 'filtered', true],
    [async () => [video], 'judge-failed', false]
  ];
  for (const [collect, outcome, ok] of all) {
    const runtime = createDouyinService({
      collector: { collect },
      judge: { judge: async () => { throw new Error('模型超时'); } }
    });
    const result = await runtime.runOnce();
    assert.equal(result.summary.outcome, outcome);
    assert.equal(result.ok, ok);
    assert.equal(runtime.status().lastRunAt, result.summary.at);
  }
});

test('抖音页面显示登录过期与采集错误，保留手动重试入口', () => {
  const file = path.resolve(__dirname, '../src/renderer/pages/douyin.js');
  const state = {
    douyin: {
      tab: 'findings',
      findingsPage: 0,
      status: { account: { state: 'expired' }, lastSummary: { outcome: 'collector-failed', errors: ['采集超时'] } }
    }
  };
  const context = vm.createContext({ state, esc: (value) => String(value) });
  vm.runInContext(fs.readFileSync(file, 'utf8'), context);
  const failed = vm.runInContext('douyinPage()', context);
  assert.match(failed, /登录已过期/);
  assert.match(failed, /重新扫码/);
  assert.match(failed, /采集失败/);
  assert.match(failed, /采集超时/);
  state.douyin.status.account.state = 'unverified';
  assert.match(vm.runInContext('douyinPage()', context), /登录待确认[\s\S]*现在跑一轮/);
});

test('未登录不调度 @，登录后恢复，明确过期或退出时暂停', async t => {
  let state = 'valid', probes = 0;
  const runtime = createRuntime(t, async () => {
    probes++;
    return { ok: state === 'valid', data: { ok: state === 'valid', state } };
  });
  runtime.saveConfig({ enabled: true, writes: { commentMention: { enabled: true } } });
  assert.equal((await runtime.status()).mentionRunning, false);
  assert.equal(probes, 0);
  runtime.setCookie('sessionid=fixture');
  assert.equal((await runtime.status()).mentionRunning, true);
  state = 'expired';
  assert.equal((await runtime.status({ checkSession: true })).mentionRunning, false);
  state = 'valid';
  runtime.setCookie('sessionid_ss=new');
  assert.equal((await runtime.status()).mentionRunning, true);
  runtime.clearCookie();
  assert.equal((await runtime.status()).mentionRunning, false);
  assert.equal(probes, 3);
});
