'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { status, ack } = require('../src/main/bilibili');
const { createPaths } = require('../src/main/paths');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dafiyu-bili-'));
  const repo = path.join(root, 'qq-bridge');
  const mcp = path.join(repo, 'tools', 'bilibili-mcp');
  fs.mkdirSync(path.join(repo, 'state'), { recursive: true });
  fs.mkdirSync(mcp, { recursive: true });
  fs.writeFileSync(path.join(mcp, 'mcp_server.py'), '');
  fs.writeFileSync(path.join(mcp, 'bili_credential.json'), JSON.stringify({
    sessdata: 'SUPER-SECRET-SESSDATA',
    bili_jct: 'SUPER-SECRET-JCT',
    buvid3: 'SUPER-SECRET-BUVID',
    dedeuserid: '123456789'
  }));
  fs.writeFileSync(path.join(repo, 'state', 'bili-watch.jsonl'), [
    JSON.stringify({ at: 1000, bvid: 'BV1xx', title: '旧视频', kind: 'info', author: 'UP' }),
    JSON.stringify({ at: 2000, bvid: 'BV1xx', title: '新视频', kind: 'subtitle', segments: 2, chars: 10 }),
    JSON.stringify({ at: 3000, bvid: '', title: '', kind: 'search', query: '大肥鱼', count: 10 }),
    JSON.stringify({ at: 4000, bvid: '', title: '', kind: 'hot', count: 20, items: [{ bvid: 'BV1hot', title: '热一', author: 'UP1', play: 100 }, { bvid: 'BV2hot', title: '热二', author: 'UP2', play: 200 }] })
  ].join('\n') + '\n');
  const paths = createPaths(path.join(root, 'userData'));
  return { root, repo, paths };
}

test('B站活动只读台账、登录状态和未读计数', () => {
  const f = fixture();
  const result = status({ settings: { repoRoot: f.repo }, paths: f.paths });
  assert.equal(result.counts.total, 4);
  assert.equal(result.counts.videos, 1);
  assert.equal(result.counts.searches, 1);
  assert.equal(result.counts.unread, 4);
  assert.equal(result.entries[0].kind, 'hot');
  assert.equal(result.entries[0].items.length, 2);
  assert.equal(result.entries[0].items[0].title, '热一');
  assert.equal(result.credential.loggedIn, true);
  assert.equal(result.mcp.serverExists, true);
  const text = JSON.stringify(result);
  assert.ok(!text.includes('SUPER-SECRET'), '不能把 cookie 原值返回给界面');
});

test('标记已读后未读数清零，且不删除台账', () => {
  const f = fixture();
  const result = status({ settings: { repoRoot: f.repo }, paths: f.paths });
  ack({ paths: f.paths, at: result.lastAt });
  const after = status({ settings: { repoRoot: f.repo }, paths: f.paths });
  assert.equal(after.counts.unread, 0);
  assert.equal(after.counts.total, 4);
});

test('B站写操作台账保留回复、动态、专栏和私信', () => {
  const f = fixture();
  const rows = [
    { at: 5000, bvid: 'BV1xx', title: '视频', kind: 'reply', text: '测试评论', rpid: 123, reply_to: 45, success: true },
    { at: 6000, bvid: '', title: '', kind: 'dynamic', text: '测试动态', images: 2, success: true },
    { at: 7000, bvid: '', title: '测试专栏', kind: 'opus', text: '正文', success: true },
    { at: 8000, bvid: '', title: '', kind: 'message', receiver_uid: 42, text: '测试私信', success: true }
  ];
  fs.appendFileSync(path.join(f.repo, 'state', 'bili-watch.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  const result = status({ settings: { repoRoot: f.repo }, paths: f.paths });
  const byKind = Object.fromEntries(result.entries.map((entry) => [entry.kind, entry]));
  assert.equal(byKind.reply.text, '测试评论');
  assert.equal(byKind.reply.rpid, '123');
  assert.equal(byKind.reply.reply_to, 45);
  assert.equal(byKind.dynamic.images, 2);
  assert.equal(byKind.opus.title, '测试专栏');
  assert.equal(byKind.message.receiver_uid, 42);
  assert.equal(byKind.message.text, '测试私信');
});
