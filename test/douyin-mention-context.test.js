'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { draftMentionReply } = require('../src/main/douyin/mention-reply');
const { createOpenAIJudge, createLocalJudge } = require('../src/main/douyin/adapters/judge');

const item = {
  aweme_desc: '和漂亮的大肥鱼吃了顿漂亮饭 #干饭人的快乐时刻',
  root_text: '今天去哪里吃的',
  reply_to_text: '是下班后去的',
  content: '@大肥鱼'
};
const target = { awemeId: '1000', url: 'https://www.douyin.com/video/1000' };

test('抖音 @ 回复优先使用当前作品文案和当前评论楼', async () => {
  const reply = await draftMentionReply({
    item, target,
    commentReader: { read: async () => assert.fail('已有文案时不应再次请求作品') },
    judge: {
      async replyToMention(input) {
        assert.deepEqual(input, {
          work: { description: item.aweme_desc },
          thread: { root: item.root_text, parent: item.reply_to_text },
          mention: item.content
        });
        return '这顿漂亮饭，我也吃得好开心！';
      }
    }
  });
  assert.match(reply, /漂亮饭/);
});

test('通知没有文案时只读取对应作品详情，读不到时不生成泛回复', async () => {
  let calls = 0;
  const judge = { replyToMention: async ({ work }) => { calls += 1; return work.description; } };
  const bare = { ...item, aweme_desc: '' };
  assert.equal(await draftMentionReply({
    item: bare, target, judge,
    commentReader: {
      async read(input) {
        assert.deepEqual(input, { ...target, workOnly: true });
        return { desc: '给院子里的三花猫搭了个小窝' };
      }
    }
  }), '给院子里的三花猫搭了个小窝');
  assert.equal(await draftMentionReply({
    item: bare, target, judge,
    commentReader: { read: async () => { throw Error('读取作品超时'); } }
  }), '');
  assert.equal(await draftMentionReply({ item: bare, target, judge }), '');
  assert.equal(calls, 1);
});

test('公开评论提示独立于私信，并拒绝问候、无根据的视频细节和空输出', async (t) => {
  const bodies = [];
  let content;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
  });
  const judge = createOpenAIJudge({ apiKey: 'fixture' });
  const input = { work: { description: item.aweme_desc }, thread: { root: item.root_text }, mention: item.content };

  content = '{"reply":"漂亮饭吃得很开心，下次还来！","evidence":"漂亮饭"}';
  assert.equal(await judge.replyToMention(input), '漂亮饭吃得很开心，下次还来！');
  assert.match(bodies[0].messages[0].content, /公开的抖音评论/);
  assert.deepEqual(JSON.parse(bodies[0].messages[1].content), input);

  for (const output of [
    { reply: '在呢，有什么事？', evidence: '漂亮饭' },
    { reply: '在呢，我是大肥鱼', evidence: '大肥鱼' },
    { reply: '这份牛排好香！', evidence: '牛排' },
    { reply: '', evidence: '' }
  ]) {
    content = JSON.stringify(output);
    assert.equal(await judge.replyToMention(input), '');
  }
  const requests = bodies.length;
  assert.equal(await judge.replyToMention({ ...input, work: {} }), '');
  assert.equal(bodies.length, requests);
  assert.equal(await createLocalJudge().replyToMention(input), '');
});

test('回复带作品短语时，不会因为引用字段给了整句而拦掉', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      reply: '漂亮饭配女仆装，这氛围感确实拉满了～',
      evidence: '和漂亮的大肥鱼吃了顿漂亮饭'
    }) } }] }) };
  });
  const judge = createOpenAIJudge({ apiKey: 'fixture' });
  const reply = await judge.replyToMention({
    work: { description: '和漂亮的大肥鱼吃了顿漂亮饭 #大肥鱼 #软萌氛围感拉满 #女仆装 #干饭人的快乐时刻' }, mention: '@大肥鱼'
  });
  assert.equal(reply, '漂亮饭配女仆装，这氛围感确实拉满了～');
  assert.equal(calls, 1);
});

test('草稿没结合视频时会重写一次，有主题的第二稿可以发送', async (t) => {
  const bodies = [];
  const replies = ['在呢，喊我干嘛呀', '三花猫的小窝搭得真用心！'];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const reply = replies[bodies.length];
    bodies.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ reply }) } }] }) };
  });
  const judge = createOpenAIJudge({ apiKey: 'fixture' });
  const reply = await judge.replyToMention({ work: { description: '给院子里的三花猫搭了个小窝' }, mention: '@大肥鱼' });
  assert.equal(reply, replies[1]);
  assert.equal(bodies.length, 2);
  assert.match(bodies[1].messages[0].content, /上一稿没通过/);
});
