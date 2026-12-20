import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { ownerCoverArtistRequest, ownerCoverDeliveryRequest, ownerCoverRequest, resolveOwnerCoverTitle, sharedCoverRequest } from '../src/owner-cover-request.js';
import { coverFilename } from '../src/send-cover-file.js';
import { parseGequhaiResults, preferredSongArtist, resolveFriendSongSource, resolveOwnerSongSource } from '../src/music-source.js';

test('歌曲海挑选同名同歌手的版本，跳过现场版和非站内链接', () => {
  const row = (link, title, artist) => `<tr><td>1</td><td><a href="${link}">${title}</a></td><td>${artist}</td></tr>`;
  const html = `<table id="myTables">${row('/play/1', '龙卷风', 'G.E.M.&#37011;紫棋')}${row('/play/2', '龙卷风', '周杰伦')}${row('/play/3', '龙卷风 (Live)', '周杰伦')}${row('https://example.com/play/4', '龙卷风', '周杰伦')}</table>`;
  assert.deepEqual(parseGequhaiResults(html, '龙卷风', '周杰伦'), [{ artist: '周杰伦', url: 'https://www.gequhai.com/play/2' }]);
  assert.deepEqual(parseGequhaiResults(html, '龙卷风', '邓紫棋'), [{ artist: '邓紫棋', url: 'https://www.gequhai.com/play/1' }]);
});

test('只有歌名且在线有多个版本时优先询问，避免下载公开曲库的同名歌', async (t) => {
  const h = await bridgeHarness();
  const queried = [];
  try {
    t.mock.method(globalThis, 'fetch', async url => {
      assert.equal(url.hostname, 'www.gequhai.com');
      queried.push(url.searchParams.get('s'));
      return new Response(`<table id="myTables">
        <tr><td>1</td><td><a href="/play/123">Lemon</a></td><td>米津玄師</td></tr>
        <tr><td>2</td><td><a href="/play/456">Lemon</a></td><td>时代少年团</td></tr>
      </table>`);
    });
    const expected = [
      { artist: '米津玄師', url: 'https://www.gequhai.com/play/123' },
      { artist: '时代少年团', url: 'https://www.gequhai.com/play/456' }
    ];
    for (const resolveSong of [resolveOwnerSongSource, resolveFriendSongSource]) {
      await assert.rejects(resolveSong(h.temp, 'Lemon', { onlineMusic: true }, {}, {
        loadBrowserPlayback() { assert.fail('用户还没有选择版本'); }
      }), { code: 'GEQUHAI_PLAYBACK_CHOICE', choices: expected });
    }
    assert.deepEqual(queried, ['Lemon', 'Lemon']);
  } finally {
    await h.close();
  }
});

test('Chrome 书签生成的歌曲海点歌指令能交给 QQ，并拒绝不受支持的地址', async () => {
  const html = await readFile(new URL('../public/gequhai-import.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]+)<\/script>/u)[1];
  const bookmark = { addEventListener() {} };
  const status = {};
  let copyBookmark;
  const fields = {
    '#copy-bookmark': { addEventListener: (_, callback) => { copyBookmark = callback; } },
    '#copy-status': status,
    '.aplayer-title': { textContent: '龙卷风' },
    '.aplayer-author': { textContent: ' - 周杰伦' },
    '.aplayer-dtime': { textContent: '04:10' }
  };
  const mp3 = 'https://car-er.kuwo.cn/example/track.mp3';
  const aac = 'https://car-bj.kuwo.cn/example/track.aac';
  let sourceUrl = mp3;
  let message;
  const playback = {};
  const context = {
    URL,
    window: playback,
    location: new URL('https://www.gequhai.com/play/944'),
    document: { querySelector: selector => selector === '#bookmark' ? bookmark : fields[selector] },
    performance: { getEntriesByType: () => [{ name: sourceUrl }, { name: sourceUrl }] },
    navigator: { clipboard: { writeText: async text => { message = text; } } },
    alert() {}
  };
  runInNewContext(script, context);
  await copyBookmark();
  assert.equal(message, bookmark.href);
  assert.match(status.textContent, /已复制/u);
  await runInNewContext(decodeURIComponent(bookmark.href.slice('javascript:'.length)), context);
  assert.deepEqual(ownerCoverRequest(message), { title: '龙卷风', artist: '周杰伦', sourceSeconds: 250, sourceUrl, cacheOnly: false });
  assert.equal(ownerCoverRequest(message.replace('car-er.kuwo.cn', '127.0.0.1')), null);
  assert.equal(ownerCoverRequest(message.replace('250秒', '30秒')), null);
  fields['.aplayer-title'].textContent = '夏天的风';
  fields['.aplayer-author'].textContent = ' - 蓝心羽';
  fields['.aplayer-dtime'].textContent = '04:02';
  sourceUrl = aac;
  await runInNewContext(decodeURIComponent(bookmark.href.slice('javascript:'.length)), context);
  assert.deepEqual(ownerCoverRequest(message), { title: '夏天的风', artist: '蓝心羽', sourceSeconds: 242, sourceUrl: aac, cacheOnly: false });
  assert.equal(ownerCoverRequest(message.replace('.aac', '.html')), null);
  const selected = 'https://audio.example.com/recording?id=sample';
  fields['.aplayer-title'].textContent = '目及皆是你';
  fields['.aplayer-author'].textContent = ' - 小蓝背心';
  fields['.aplayer-dtime'].textContent = '03:51';
  playback.ap = { audio: { currentSrc: selected } };
  await runInNewContext(decodeURIComponent(bookmark.href.slice('javascript:'.length)), context);
  assert.deepEqual(ownerCoverRequest(message), { title: '目及皆是你', artist: '小蓝背心', sourceSeconds: 231, sourceUrl: selected, cacheOnly: false });
  fields['.aplayer-dtime'].textContent = '00:30';
  message = undefined;
  await runInNewContext(decodeURIComponent(bookmark.href.slice('javascript:'.length)), context);
  assert.equal(message, undefined);
});

test('cover attachments use the requested song name and the fixed Dafiyu suffix', () => {
  assert.equal(coverFilename('耀斑'), '耀斑-大肥鱼.mp3');
  assert.equal(coverFilename('Love Story'), 'Love Story-大肥鱼.mp3');
  assert.equal(coverFilename("Don't Stop"), "Don't Stop-大肥鱼.mp3");
});

test('spoken song requests retain just the title and ignore ordinary voice/chat phrases', () => {
  for (const text of ['我想听耀斑', '想听《耀斑》', '大肥鱼，想听你唱耀斑！', '点歌：耀斑']) {
    assert.deepEqual(ownerCoverRequest(text), { title: '耀斑', cacheOnly: false });
  }
  assert.deepEqual(ownerCoverRequest('还有耀斑'), { title: '耀斑', cacheOnly: true });
  assert.deepEqual(ownerCoverRequest('大肥鱼来唱love story'), { title: 'love story', cacheOnly: false });
  assert.deepEqual(ownerCoverRequest('那唱来自天堂的魔鬼'), { title: '来自天堂的魔鬼', cacheOnly: false });
  assert.deepEqual(ownerCoverRequest('大肥鱼我想听你唱龙卷风🥹'), { title: '龙卷风', cacheOnly: false });
  assert.deepEqual(ownerCoverRequest('唱《耀斑》，发音频文件 🥹！'), { title: '耀斑', cacheOnly: false, delivery: 'file' });
  assert.deepEqual(ownerCoverRequest('唱《❤️》'), { title: '❤️', cacheOnly: false });
  assert.equal(preferredSongArtist('龙卷风'), '周杰伦');
  assert.equal(preferredSongArtist('龍捲風', '周杰倫'), '周杰伦');
  assert.equal(preferredSongArtist('龙卷风', '沈小宇'), '沈小宇');
  assert.equal(preferredSongArtist('来自天堂的魔鬼'), '邓紫棋');
  assert.deepEqual(ownerCoverRequest('大肥鱼我想听稻香'), { title: '稻香', cacheOnly: false });
  assert.equal(preferredSongArtist('稻香'), '周杰伦');
  assert.equal(preferredSongArtist('稻香', '其他歌手'), '其他歌手');
  assert.equal(preferredSongArtist('有点甜'), '汪苏泷&BY2');
  assert.equal(preferredSongArtist('有点甜', '汪苏泷'), '汪苏泷');
  assert.deepEqual(ownerCoverRequest('大肥鱼来唱《Love Story》 - Taylor Swift'), {
    title: 'Love Story', cacheOnly: false, artist: 'Taylor Swift'
  });
  assert.deepEqual(ownerCoverRequest('大肥鱼唱汪苏泷的《小星星》，发文件'), {
    title: '小星星', artist: '汪苏泷', cacheOnly: false, delivery: 'file',
  });
  assert.deepEqual(ownerCoverRequest('唱《说好的幸福呢》'), { title: '说好的幸福呢', cacheOnly: false });
  assert.deepEqual(ownerCoverRequest('我想听你瞒我瞒'), { title: '你瞒我瞒', cacheOnly: false });
  assert.deepEqual(ownerCoverRequest('点歌《你，好不好？》'), { title: '你，好不好？', cacheOnly: false });
  assert.equal(ownerCoverArtistRequest('那选大仔的吧', { title: '白月光与朱砂痣', at: 100 }, 2000000), null);
  assert.equal(ownerCoverArtistRequest('大籽是原唱', null), null);
  assert.equal(ownerCoverDeliveryRequest('把语音文件也发过来'), 'file');
  assert.equal(ownerCoverDeliveryRequest('我要文件'), 'file');
  assert.equal(ownerCoverDeliveryRequest('要一份音频文件吧'), 'file');
  assert.equal(ownerCoverDeliveryRequest('来个MP3'), 'file');
  assert.equal(ownerCoverDeliveryRequest('把文件也发来'), 'file');
  assert.equal(ownerCoverDeliveryRequest('大肥鱼把音频文件发来'), 'file');
  assert.deepEqual(ownerCoverRequest('大肥鱼把目及皆是你文件发来'), {
    title: '目及皆是你', cacheOnly: true, delivery: 'file', reuseLastCover: true
  });
  assert.deepEqual(ownerCoverRequest('大肥鱼我想听目及皆是你（文件也发来）'), {
    title: '目及皆是你', cacheOnly: false, delivery: 'file'
  });
  assert.deepEqual(ownerCoverRequest('唱《龙卷风》(Live)'), null);
  assert.deepEqual(ownerCoverRequest('唱《来自天堂的魔鬼》，要文件'), {
    title: '来自天堂的魔鬼', cacheOnly: false, delivery: 'file'
  });
  assert.deepEqual(ownerCoverRequest('大肥鱼来唱《耀斑》，发音频文件'), {
    title: '耀斑', cacheOnly: false, delivery: 'file'
  });
  for (const text of ['还有耀斑吗？', '我想听你说话', '我想听语音', '唱得真好', '我想听个故事', '点歌：https://sample.invalid/song']) {
    assert.equal(ownerCoverRequest(text), null);
  }
});

test('private cover requests distinguish a known artist prefix from 的 within a song title', async () => {
  const requests = [];
  const h = await bridgeHarness({
    config: { socialV2: { voice: { enabled: true }, tools: { sendVoice: true }, singing: { enabled: true } } },
    files: {
      'audio/小星星 - 汪苏泷.mp3': 'fixture',
      'audio/说好的幸福呢 - 周杰伦.mp3': 'fixture',
      'audio/幸福呢 - 说好.mp3': 'fixture',
    },
    globals: {
      ownerCoverRequest, ownerCoverArtistRequest, ownerCoverDeliveryRequest, resolveOwnerCoverTitle,
      async prepareOwnerCover(_root, request) {
        requests.push({ ...request });
        throw new Error('fixture: received the resolved request');
      },
    },
  });
  try {
    h.setMode('reserved2');
    for (const [index, text] of ['大肥鱼唱汪苏泷的小星星', '唱说好的幸福呢'].entries()) {
      await h.handleIncoming('private', '123', {
        user_id: 123, self_id: 999, message_id: 8840 + index,
        message: [{ type: 'text', data: { text } }],
      }, h.cfg);
    }
    assert.deepEqual(requests, [
      { title: '小星星', artist: '汪苏泷', cacheOnly: false },
      { title: '说好的幸福呢', cacheOnly: false },
    ]);
    assert.ok(h.calls.sent.some(message => String(message.text).includes('《小星星》')));
    assert.equal(h.calls.prompts.length, 0);
  } finally {
    await h.close();
  }
});

test('追加的已准备歌曲在主人私聊直达文件发送，并且相同事件只处理一次', async () => {
  const uploads = [];
  let failUpload = false;
  const h = await bridgeHarness({
    config: { socialV2: { voice: { enabled: true }, tools: { sendVoice: true }, singing: { enabled: true, delivery: 'file' } } },
    globals: {
      ownerCoverRequest,
      ownerCoverArtistRequest,
      ownerCoverDeliveryRequest,
      prepareOwnerCover: async (_, { title }) => title === '耀斑'
        ? { title, file: 'fixture.mp3', name: coverFilename(title), info: { size: 4200, duration: 223, codec: 'mp3' } }
        : null,
      uploadCoverFile: async (key, cover) => {
        uploads.push({ key, title: cover.title, name: cover.name });
        if (failUpload) throw new Error('fixture: gateway timed out');
        return { messageId: 901, fileId: 'fixture' };
      }
    }
  });
  try {
    h.setMode('reserved2');
    const event = { user_id: 123, self_id: 999, message_id: 8801, message: [{ type: 'text', data: { text: '还有耀斑' } }] };
    await h.handleIncoming('private', '123', event, h.cfg);
    await h.handleIncoming('private', '123', event, h.cfg);
    const state = h.getSocialV2State('private:123');
    assert.equal(state.unread.length, 0);
    assert.equal(h.calls.prompts.length, 0);
    assert.ok(state.recentMessages.some(message => message.isSelf && message.plain.includes('耀斑')));
    await h.handleIncoming('group', '456', { ...event, message_id: 8802, group_id: 456 }, h.cfg);
    assert.deepEqual(uploads, [{ key: 'private:123', title: '耀斑', name: '耀斑-大肥鱼.mp3' }]);

    failUpload = true;
    await h.handleIncoming('private', '123', { ...event, message_id: 8803 }, h.cfg);
    assert.equal(uploads.length, 2);
    assert.ok(h.calls.sent.some(message => String(message.text).includes('《耀斑》已准备好，QQ 发送暂未确认')));
    assert.equal(h.calls.prompts.length, 0);
  } finally {
    await h.close();
  }
});

test('a private request bypasses fast chat and permits an uncached lookup', async () => {
  const requests = [];
  const uploads = [];
  const h = await bridgeHarness({
    config: { socialV2: {
      voice: { enabled: true }, tools: { sendVoice: true },
      singing: { enabled: true, onlineMusic: true, delivery: 'file' },
      fastPath: { enabled: true, apiKey: 'fixture' }
    } },
    globals: {
      ownerCoverRequest,
      ownerCoverArtistRequest,
      ownerCoverDeliveryRequest,
      resolveOwnerCoverTitle: async (_, { artistTitle, ...request }) => request,
      prepareOwnerCover: async (_, request, settings) => {
        requests.push({ ...request, onlineMusic: settings.onlineMusic });
        if (request.title === '不存在的测试曲') throw new Error('公开曲库没找到这首歌的可用音频');
        return { title: request.title, file: 'fixture.mp3', name: coverFilename(request.title), info: { size: 4200, duration: 223, codec: 'mp3' } };
      },
      uploadCoverFile: async (_key, cover) => {
        uploads.push(cover.title);
        return { fileId: 'fixture' };
      }
    }
  });
  try {
    h.setMode('reserved2');
    const base = { user_id: 123, self_id: 999 };
    const event = (id, text) => ({ ...base, message_id: id, message: [{ type: 'text', data: { text } }] });
    const key = 'private:123';
    await h.handleIncoming('private', '123', event(8805, '大肥鱼来唱《Love Story》 - Taylor Swift'), h.cfg);
    await h.handleIncoming('private', '123', event(8806, '我想听不存在的测试曲'), h.cfg);
    assert.deepEqual(requests, [
      { title: 'Love Story', artist: 'Taylor Swift', cacheOnly: false, onlineMusic: true },
      { title: '不存在的测试曲', cacheOnly: false, onlineMusic: true }
    ]);
    assert.deepEqual(uploads, ['Love Story']);
    assert.equal(h.getSocialV2State(key).unread.length, 0);
    assert.equal(h.calls.prompts.length, 0);
    assert.equal(h.calls.http.length, 0, 'fast chat must not call the model API');
    assert.ok(h.calls.sent.some(message => String(message.text).includes('公开曲库没找到这首歌的可用音频')));
  } finally {
    await h.close();
  }
});

test('只有主人的私聊点歌会交给 Chrome 助手并复用翻唱发送', async () => {
  const page = 'https://www.gequhai.com/play/30540';
  const loaded = [];
  const uploads = [];
  const h = await bridgeHarness({
    config: { socialV2: {
      voice: { enabled: true }, tools: { sendVoice: true },
      singing: { enabled: true, onlineMusic: true, delivery: 'file' },
    } },
    globals: {
      ownerCoverRequest, ownerCoverArtistRequest, ownerCoverDeliveryRequest,
      startGequhaiBrowserHelper: () => ({
        async load(url) {
          loaded.push(url);
          return { title: '目及皆是你', artist: '小蓝背心', seconds: 231, url: 'https://example.com/song.mp3' };
        },
      }),
      async prepareOwnerCover(_root, request, _settings, _limits, { loadBrowserPlayback }) {
        const media = await loadBrowserPlayback(page);
        assert.equal(media.title, request.title);
        return { title: media.title, file: 'fixture.mp3', name: coverFilename(media.title), info: { size: 4200, duration: 231, codec: 'mp3' } };
      },
      async uploadCoverFile(key, cover) {
        uploads.push({ key, name: cover.name });
        return { fileId: 'fixture' };
      },
    },
  });
  try {
    h.setMode('reserved2');
    const message = [{ type: 'text', data: { text: '唱《目及皆是你》 - 小蓝背心' } }];
    await h.handleIncoming('group', '456', { message_id: 8901, user_id: 123, self_id: 999, group_id: 456, message }, h.cfg);
    assert.deepEqual(loaded, []);
    await h.handleIncoming('private', '123', { message_id: 8902, user_id: 123, self_id: 999, message }, h.cfg);
    assert.deepEqual(loaded, [page]);
    assert.deepEqual(uploads, [{ key: 'private:123', name: '目及皆是你-大肥鱼.mp3' }]);
  } finally {
    await h.close();
  }
});

test('其他人点歌直接处理通用曲库，群里需要明确叫大肥鱼', async () => {
  assert.equal(sharedCoverRequest('大肥鱼，你会唱歌吗？')?.type, 'list');
  assert.equal(sharedCoverRequest('你给我唱首歌')?.type, 'any');
  assert.equal(sharedCoverRequest('不行，我想听你唱歌')?.type, 'any');
  assert.equal(sharedCoverRequest('你能唱一下《樱花草》吗？')?.title, '樱花草');
  assert.equal(sharedCoverRequest('我想听你对这件事的看法'), null);
  const calls = [];
  const h = await bridgeHarness({
    config: {
      allow: { private: ['123', '124'], groups: ['456'] },
      socialV2: { voice: { enabled: true }, tools: { sendVoice: true },
        singing: { enabled: true, onlineMusic: true, delivery: 'file' } }
    },
    files: {
      'audio/樱花草-白允y.mp3': 'fixture',
      'audio/say-1796714109095.mp3': 'voice fixture',
      'state/owner-songs/私藏歌.mp3': 'private fixture'
    },
    globals: {
      async prepareOwnerCover() { assert.fail('不能使用主人专用翻唱'); },
      startGequhaiBrowserHelper: () => ({ load() { assert.fail('不能从非主人点歌调用浏览器'); } }),
      async prepareSharedCover(root, selection) {
        assert.equal(selection.source, path.join(root, 'audio', '樱花草-白允y.mp3'));
        calls.push(['render', selection.title]);
        return { title: selection.title, file: selection.source, name: coverFilename(selection.title),
          info: { duration: 120, size: 4200, codec: 'mp3' } };
      },
      async uploadCoverFile(key, cover) {
        calls.push(['file', key, cover.name]);
        return { fileId: 'fixture' };
      }
    }
  });
  const segments = text => [{ type: 'text', data: { text } }];
  const send = (kind, messageId, message) => h.handleIncoming(kind, kind === 'private' ? '124' : '456', {
    message_id: messageId, user_id: 124, self_id: 999, group_id: 456, message
  }, h.cfg);
  try {
    h.setMode('reserved2');
    await send('private', 8991, segments('你能唱一下《樱花草》吗？'));
    await send('private', 8991, segments('你能唱一下《樱花草》吗？'));
    await send('group', 8992, [{ type: 'at', data: { qq: 888 } }, ...segments('唱樱花草')]);
    await send('group', 8993, [{ type: 'at', data: { qq: 999 } }, ...segments('唱樱花草')]);
    await send('private', 8994, segments('唱《私藏歌》'));
    await send('private', 8995, segments('你会唱哪些歌'));
    assert.deepEqual(calls, [
      ['render', '樱花草'], ['file', 'private:124', '樱花草-大肥鱼.mp3'],
      ['render', '樱花草'], ['file', 'group:456', '樱花草-大肥鱼.mp3']
    ]);
    const replies = h.calls.sent.map(item => String(item.text));
    assert.ok(replies.some(reply => /通用曲库里暂时没有《私藏歌》。/.test(reply)));
    assert.ok(replies.some(reply => /1\.《樱花草》/.test(reply)));
    assert.ok(!replies.some(reply => reply.includes('1796714109095')));
  } finally {
    await h.close();
  }
});

test('QQ 好友首次私聊可以联网点歌和选择确切版本', async () => {
  const renders = [];
  const uploads = [];
  const choices = [
    { artist: '第一位歌手', url: 'https://www.gequhai.com/play/123' },
    { artist: '第二位歌手', url: 'https://www.gequhai.com/play/456' }
  ];
  const h = await bridgeHarness({
    friends: [124, 126],
    config: {
      allow: { private: ['123', '125', '126'], groups: ['456'] },
      socialV2: { voice: { enabled: true }, tools: { sendVoice: true },
        singing: { enabled: true, onlineMusic: true, delivery: 'file' } }
    },
    files: { 'audio/通用歌曲.mp3': 'fixture', 'state/owner-songs/私藏歌.mp3': 'private fixture' },
    globals: {
      async prepareFriendCover(root, request) {
        renders.push([request.title, request.artist, request.gequhaiPage]);
        if (!request.gequhaiPage) {
          throw Object.assign(new Error('有多个版本'), { code: 'GEQUHAI_PLAYBACK_CHOICE', choices });
        }
        return { title: request.title, file: path.join(root, 'state', 'friend-songs', 'covers', 'sing-dafiyu-00000000000000000001.mp3'),
          name: coverFilename(request.title), info: { duration: 120, size: 4200, codec: 'mp3' } };
      },
      async uploadCoverFile(key, cover) {
        uploads.push([key, cover.name]);
        return { fileId: 'fixture' };
      }
    }
  });
  const send = (user_id, message_id, text, group = false) => h.handleIncoming(group ? 'group' : 'private', group ? '456' : String(user_id), {
    message_id, user_id, self_id: 999, group_id: 456, message: [{ type: 'text', data: { text } }]
  }, h.cfg);
  try {
    h.setMode('reserved2');
    await send(124, 9101, '大肥鱼我想听你唱《测试歌曲》');
    await send(125, 9102, '唱《测试歌曲》');
    await send(126, 9103, '大肥鱼唱《测试歌曲》', true);
    await send(126, 9104, '2');
    await send(124, 9105, '选2');
    assert.deepEqual(renders, [['测试歌曲', undefined, undefined], ['测试歌曲', choices[1].artist, choices[1].url]]);
    assert.deepEqual(uploads, [['private:124', '测试歌曲-大肥鱼.mp3']]);
    assert.ok(h.calls.sent.some(item => String(item.id) === '124' && String(item.text).includes('2. 第二位歌手')));

    const limits = {};
    await assert.rejects(resolveFriendSongSource(h.temp, '私藏歌', { onlineMusic: false }, limits), /联网找歌未启用/);
    const owner = await resolveOwnerSongSource(h.temp, '私藏歌', { onlineMusic: false }, limits);
    assert.equal(owner.source, path.join(h.temp, 'state', 'owner-songs', '私藏歌.mp3'));
  } finally {
    await h.close();
  }
});

test('没指定歌时直接挑有缓存的歌，列歌单后可只回歌名或编号', async () => {
  const delivered = [];
  const h = await bridgeHarness({
    config: {
      allow: { private: ['123', '124'], groups: ['456'] },
      socialV2: { voice: { enabled: true, maxPerMinute: 10 }, tools: { sendVoice: true },
        singing: { enabled: true, delivery: 'file' } }
    },
    files: {
      'audio/会开花的云-姚晓棠.mp3': 'fixture',
      'audio/最后一页-姚晓棠.mp3': 'cached fixture',
      'state/social-v2.json': { conversations: { 'private:124': {
        lastUnreadSeq: 1,
        recentMessages: [{ isSelf: true, time: Date.now(), text: '可以点《会开花的云》、《最后一页》。直接说「唱《歌名》」就行。' }]
      } } }
    },
    globals: {
      ownerCoverRequest, ownerCoverArtistRequest, ownerCoverDeliveryRequest,
      async prepareOwnerCover() { assert.fail('没有歌名时不应尝试联网查找《歌》'); },
      async prepareSharedCover(_root, selection, _singing, _limits, { cacheOnly } = {}) {
        if (cacheOnly && selection.title === '会开花的云') return null;
        return { title: selection.title, file: selection.source, name: coverFilename(selection.title),
          info: { duration: 120, size: 4200, codec: 'mp3' } };
      },
      async uploadCoverFile(_key, cover) {
        delivered.push(cover.title);
        return { fileId: 'fixture' };
      }
    }
  });
  const send = (messageId, text, user = 124) => h.handleIncoming('private', String(user), {
    message_id: messageId, user_id: user, self_id: 999, message: [{ type: 'text', data: { text } }]
  }, h.cfg);
  try {
    h.setMode('reserved2');
    await send(9000, '最后一页');
    assert.deepEqual(delivered, ['最后一页']);
    delivered.length = 0;
    await send(9001, '你给我唱首歌');
    assert.deepEqual(delivered, ['最后一页']);
    await send(9002, '你会唱哪些歌');
    await send(9003, '最后一页');
    await send(9004, '你的歌呢');
    await send(9005, '你会唱哪些歌');
    await send(9006, '选1');
    await send(9007, '大肥鱼你唱错歌了，我想听的是最后一页');
    await send(9008, '我想听你唱的歌呀，你怎么还没发过来？');
    await send(9009, '大肥鱼想听你唱歌', 123);
    assert.deepEqual(delivered, ['最后一页', '最后一页', '会开花的云', '最后一页', '最后一页']);
    assert.ok(h.calls.sent.some(item => /《最后一页》刚发到这个聊天/.test(item.text)));
    assert.equal(h.calls.prompts.length, 0);
  } finally {
    await h.close();
  }
});

test('普通语音接口拒发曲库原音和未绑定歌名的旧翻唱', async () => {
  const cached = 'sing-dafiyu-cad51e1e9068d73adc5e.mp3';
  const h = await bridgeHarness({
    config: { socialV2: { voice: { enabled: true }, tools: { sendVoice: true }, singing: { enabled: true } } },
    files: { 'audio/最后一页-姚晓棠.mp3': 'fixture', ['audio/' + cached]: 'fixture', 'audio/say-1796714109095.mp3': 'fixture' },
    globals: { inspectAudio: async () => ({ ok: true, duration: 2, size: 1200, codec: 'mp3' }) }
  });
  let server;
  try {
    h.setMode('reserved2');
    const key = 'private:123';
    const token = h.getSocialV2State(key).agentToken;
    server = h.startConsoleServer();
    if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/socialV2/send-voice`;
    const send = body => fetch(url, {
      method: 'POST', headers: { 'x-console-token': 'fixture-console-token', 'x-agent-call': '1',
        'x-agent-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ key, dryRun: true, ...body })
    });
    for (const voice of [cached, '最后一页-姚晓棠.mp3']) {
      const denied = await send({ voice, label: '给私聊对象发一首自己唱的歌' });
      assert.equal(denied.status, 400);
      assert.match((await denied.json()).error, /qq_sing/);
    }
    assert.equal((await send({ voice: '最后一页-姚晓棠.mp3', title: '最后一页', label: '大肥鱼翻唱' })).status, 400);
    assert.equal((await send({ voice: cached, title: '朋友的酒', label: '大肥鱼翻唱' })).status, 200);
    assert.equal((await send({ voice: 'say-1796714109095.mp3' })).status, 200);
    assert.equal(h.calls.http.length, 0);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await h.close();
  }
});

test('artist corrections and choices retry the last owner-private song', async () => {
  const attempts = [];
  const h = await bridgeHarness({
    config: { socialV2: {
      voice: { enabled: true }, tools: { sendVoice: true },
      singing: { enabled: true, onlineMusic: true }, fastPath: { enabled: true, apiKey: 'fixture' }
    } },
    globals: {
      ownerCoverRequest, ownerCoverArtistRequest, ownerCoverDeliveryRequest,
      prepareOwnerCover: async (_, request) => {
        attempts.push({ ...request });
        throw new Error('目前没有匹配的完整下载');
      }
    }
  });
  try {
    h.setMode('reserved2');
    const key = 'private:123';
    const messages = ['大肥鱼来唱白月光与朱砂痣', '大籽是原唱', '那选大仔的吧'];
    for (const [index, text] of messages.entries()) {
      await h.handleIncoming('private', '123', {
        user_id: 123, self_id: 999, message_id: 8810 + index,
        message: [{ type: 'text', data: { text } }]
      }, h.cfg);
    }
    assert.deepEqual(attempts.map(request => [request.title, request.artist]), [
      ['白月光与朱砂痣', undefined], ['白月光与朱砂痣', '大籽'], ['白月光与朱砂痣', '大籽']
    ]);
    assert.equal(h.calls.prompts.length, 0);
    assert.equal(h.calls.http.length, 0);
    assert.equal(h.getSocialV2State(key).unread.length, 0);
    assert.ok(h.calls.sent.every(message => String(message.text).includes('目前没有匹配的完整下载')));
  } finally {
    await h.close();
  }
});

test('bare and prefixed QQ choices retry the exact song and page without asking the chat model', async () => {
  const choices = [
    { artist: '同一歌手', url: 'https://www.gequhai.com/play/12' },
    { artist: '同一歌手', url: 'https://www.gequhai.com/play/34' },
  ];
  const attempts = [];
  const h = await bridgeHarness({
    config: { socialV2: {
      voice: { enabled: true }, tools: { sendVoice: true }, singing: { enabled: true, onlineMusic: true },
      fastPath: { enabled: true, apiKey: 'fixture' },
    } },
    globals: {
      ownerCoverRequest, ownerCoverArtistRequest, ownerCoverDeliveryRequest,
      async prepareOwnerCover(_root, request) {
        attempts.push({ ...request });
        if (request.gequhaiPage) throw new Error('fixture: selection received');
        throw Object.assign(new Error('歌曲海找到多个版本。回复「选1」或其他编号。'), {
          code: 'GEQUHAI_PLAYBACK_CHOICE', choices,
        });
      },
    },
  });
  try {
    h.setMode('reserved2');
    for (const [index, text] of ['唱稻香', '唱《有点甜》，发文件', '1', '有点甜呀', '选２'].entries()) {
      await h.handleIncoming('private', '123', {
        user_id: 123, self_id: 999, message_id: 8830 + index,
        message: [{ type: 'text', data: { text } }],
      }, h.cfg);
    }
    assert.ok(h.calls.sent.some(message => String(message.text).includes('回复「选1」')));
    assert.deepEqual(attempts, [
      { title: '稻香', cacheOnly: false },
      { title: '有点甜', cacheOnly: false, delivery: 'file' },
      { title: '有点甜', artist: '同一歌手', gequhaiPage: choices[0].url, cacheOnly: false, delivery: 'file' },
      { title: '有点甜', artist: '同一歌手', cacheOnly: false, delivery: 'file' },
      { title: '有点甜', artist: '同一歌手', gequhaiPage: choices[1].url, cacheOnly: false, delivery: 'file' },
    ]);
    assert.equal(h.calls.http.length, 0);
    assert.equal(h.calls.prompts.length, 0);
    assert.equal(ownerCoverArtistRequest('1', { title: '同名歌曲', at: 1 }, 2), null);
    assert.equal(ownerCoverArtistRequest('1', { title: '同名歌曲', at: 1, gequhaiChoices: choices }, 1800002), null);
  } finally {
    await h.close();
  }
});

test('voice is the default, a file follow-up reuses the sent cover, and voice rejection falls back to file', async () => {
  const sent = [];
  const lookups = [];
  const filename = 'sing-dafiyu-00000000000000000001.mp3';
  const info = { ok: true, codec: 'mp3', duration: 223, size: 4200 };
  let rejectVoice = false;
  const h = await bridgeHarness({
    config: { socialV2: {
      voice: { enabled: true, maxPerMinute: 10 },
      tools: { sendVoice: true }, singing: { enabled: true }
    } },
    globals: {
      ownerCoverRequest, ownerCoverArtistRequest, ownerCoverDeliveryRequest,
      inspectAudio: async () => info,
      prepareOwnerCover: async (root, { title }, _singing, limits) => {
        lookups.push(title);
        assert.equal(limits.maxSeconds, 600);
        const audio = title === '願い～あの頃のキミへ～' ? { ...info, duration: 344 } : info;
        return { title, file: path.join(root, 'state', 'owner-songs', 'covers', filename), name: coverFilename(title), info: audio };
      },
      resolveCoverFile: async (directory, name, title) => {
        assert.equal(name, filename);
        return { file: path.join(directory, name), name: coverFilename(title), info };
      },
      fetch: async (url, request) => {
        assert.ok(String(url).endsWith('/send_private_msg'));
        const { message } = JSON.parse(request.body);
        assert.equal(message[0].type, 'record');
        sent.push(['voice', message[0].data.file]);
        return Response.json(rejectVoice ? { retcode: 100, status: 'failed' } : { retcode: 0, status: 'ok', data: { message_id: 12 } });
      },
      uploadCoverFile: async (_key, cover) => {
        sent.push(['file', cover.file, cover.name]);
        return { messageId: 98 };
      }
    }
  });
  try {
    h.setMode('reserved2');
    const send = (id, text) => h.handleIncoming('private', '123', {
      user_id: 123, self_id: 999, message_id: id, message: [{ type: 'text', data: { text } }]
    }, h.cfg);
    const file = path.join(h.temp, 'state', 'owner-songs', 'covers', filename);
    await send(8830, '大肥鱼来唱《目及皆是你》');
    await send(8831, '把文件也发来');
    await send(8834, '大肥鱼把目及皆是你文件发来');
    assert.deepEqual(lookups, ['目及皆是你']);
    assert.deepEqual(sent, [
      ['voice', file], ['file', file, '目及皆是你-大肥鱼.mp3'], ['file', file, '目及皆是你-大肥鱼.mp3']
    ]);
    rejectVoice = true;
    await send(8832, '大肥鱼来唱《最后一页》');
    await send(8833, '大肥鱼来唱《樱花草》，发音频文件');
    await send(8835, '大肥鱼来唱《願い～あの頃のキミへ～》');
    assert.deepEqual(sent.slice(3), [
      ['voice', file], ['file', file, '最后一页-大肥鱼.mp3'], ['file', file, '樱花草-大肥鱼.mp3'],
      ['file', file, '願い～あの頃のキミへ～-大肥鱼.mp3']
    ]);
  } finally {
    await h.close();
  }
});
