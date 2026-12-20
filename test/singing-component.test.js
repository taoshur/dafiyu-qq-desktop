'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBridgeUpdater } = require('../src/main/component-update');
const { createBackup } = require('../src/main/backup');
const { getSingingStatus, getPreviewPath, createSingingLibrary } = require('../src/main/singing');
const { qqReadiness } = require('../src/main/bridge-readiness');

function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function project(t, singing = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dafiyu-singing-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'bridge');
  const install = path.join(root, 'voice');
  write(repo, 'package.json', '{"name":"qq-bridge","version":"1.0.0"}');
  write(repo, 'src/bridge.js', 'old entry');
  write(repo, 'config.json', JSON.stringify({
    consolePort: 43100,
    socialV2: { singing: { enabled: singing, installDir: install, reference: 'voice.wav', delivery: 'file' } }
  }));
  return { repo, install };
}

function stage(staging, fixedSinging) {
  write(staging, 'package.json', JSON.stringify({
    name: 'qq-bridge', version: '1.0.1', dafiyuCapabilities: { fixedSinging: Number(fixedSinging) }
  }));
  write(staging, 'src/bridge.js', 'new entry');
  write(staging, 'src/update-extra.js', 'new file');
  write(staging, 'audio/song.mp3', 'must not overwrite audio');
  if (fixedSinging) {
    for (const file of ['dafiyu-cover.js', 'music-source.js', 'send-cover-file.js']) {
      write(staging, 'src/' + file, 'singing');
    }
  }
  return staging;
}

const checkRelease = async () => ({ available: true, currentVersion: '1.0.0', latestVersion: '1.0.1' });

test('download failure and missing singing support never enter bridge maintenance', async (t) => {
  const { repo } = project(t);
  const maintenance = () => assert.fail('bridge must not stop');
  const failure = createBridgeUpdater({ checkRelease, stageRelease: async () => { throw new Error('download failure'); } });
  await assert.rejects(failure(repo, { maintenance }), /download failure/);
  const incompatible = createBridgeUpdater({ checkRelease, stageRelease: async (_, dir) => stage(dir, false) });
  await assert.rejects(incompatible(repo, { maintenance }), /缺少兼容/);
  assert.equal(fs.readFileSync(path.join(repo, 'src/bridge.js'), 'utf8'), 'old entry');
});

test('failed runtime verification restores old code, deletes newly added files and restarts once', async (t) => {
  const { repo } = project(t);
  const audio = write(repo, 'audio/song.mp3', 'original audio');
  const calls = [];
  const update = createBridgeUpdater({
    checkRelease,
    stageRelease: async (_, dir) => stage(dir, true),
    readStatus: async (_, port) => {
      assert.equal(port, 43100);
      return { bridgeVersion: '1.0.1', fixedSingingProtocol: 0 };
    }
  });
  await assert.rejects(update(repo, {
    maintenance: (_, apply) => apply({
      wasRunning: true,
      start: () => calls.push(fs.readFileSync(path.join(repo, 'src/bridge.js'), 'utf8')),
      stopReplacement: () => calls.push('stop replacement')
    })
  }), /已恢复更新前状态/);
  assert.deepEqual(calls, ['new entry', 'stop replacement', 'old entry']);
  assert.equal(fs.existsSync(path.join(repo, 'src/update-extra.js')), false);
  assert.equal(fs.readFileSync(audio, 'utf8'), 'original audio');
});

test('a stopped bridge stays stopped after a compatible update', async (t) => {
  const { repo } = project(t);
  const update = createBridgeUpdater({ checkRelease, stageRelease: async (_, dir) => stage(dir, true) });
  const result = await update(repo, { maintenance: (_, apply) => apply({ wasRunning: false }) });
  assert.equal(result.restarted, false);
  assert.equal(fs.readFileSync(path.join(repo, 'src/bridge.js'), 'utf8'), 'new entry');
  assert.equal(fs.readFileSync(path.join(result.backup, 'src/bridge.js'), 'utf8'), 'old entry');
});

test('singing backup saves the reference and index while preview opens only a recognized asset', (t) => {
  const { repo, install } = project(t);
  const reference = write(install, 'voice.wav', 'reference');
  write(repo, 'audio/原唱.mp3', 'source');
  write(repo, 'audio/say-1.wav', 'speech');
  const cover = write(repo, 'audio/sing-dafiyu-01234567890123456789.mp3', Buffer.alloc(2048));
  write(repo, 'state/singing-last.json', JSON.stringify({ at: 123, stage: 'render', ok: false }));
  const snapshot = getSingingStatus(repo, null, { state: 'unknown' });
  assert.equal(snapshot.libraryCount, 1);
  assert.equal(snapshot.failure, '固定音色转换失败');
  assert.equal(getPreviewPath(repo, 'cover'), cover);
  assert.equal(getPreviewPath(repo, 'reference'), reference);
  assert.equal(getPreviewPath(repo, '../config.json'), null);
  const backup = createBackup({ repoRoot: repo });
  assert.equal(backup.verify.ok, true);
  assert.equal(fs.readFileSync(path.join(backup.dir, 'singing', 'voice.wav'), 'utf8'), 'reference');
  const profile = JSON.parse(fs.readFileSync(path.join(backup.dir, 'singing', 'profile.json'), 'utf8'));
  assert.deepEqual(profile.library, [{ name: '原唱.mp3', bytes: 6 }]);
  assert.equal(fs.existsSync(path.join(backup.dir, 'audio')), false);
});

test('valid TCP listeners alone do not mark QQ ready', () => {
  assert.equal(qqReadiness(null, true).state, 'unknown');
  assert.equal(qqReadiness({ snowluma: { connected: true, accountOnline: true, good: false } }, true).state, 'degraded');
  assert.equal(qqReadiness({ snowluma: { connected: true, accountOnline: false, good: true } }, true).state, 'offline');
  assert.equal(qqReadiness({ snowluma: { connected: true, accountOnline: true, good: true } }, true).state, 'ready');
});

test('singing library runs the configured engine, restricts selections, and saves only QQ singing options', async (t) => {
  const { repo, install } = project(t);
  const configFile = path.join(repo, 'config.json');
  const configured = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  configured.socialV2.singing.engine = 'rvc-v4';
  configured.socialV2.singing.pitchByTitle = {};
  fs.writeFileSync(configFile, JSON.stringify(configured));
  write(install, 'voice.wav', 'reference');
  for (const asset of [
    'cover_rvc_v4.py', 'models/rvc_dafiyu_v4/assets/weights/dafiyu_v4.pth',
    'models/sep/bs-roformer-ep368-q8_0.gguf', 'models/sep/kara2_cuda_fp16.ts',
    'models/sep/foxjoy_cuda_fp16.ts'
  ]) write(install, asset, 'fixture');
  write(repo, 'tools/rvc-venv/Scripts/python.exe', 'placeholder');
  write(repo, 'src/package.json', '{"type":"module"}');
  write(repo, 'src/dafiyu-cover.js', `
    import fs from 'node:fs';
    import path from 'node:path';
    export async function makeDafiyuCover(root, source, settings, _limits, action) {
      if (settings.engine !== 'rvc-v4' || settings.pitchByTitle[action.title]) throw Error('wrong settings');
      if (!fs.existsSync(source)) throw Error('wrong source');
      const folder = action.privateSource ? 'state/owner-songs/covers' : 'audio';
      const name = 'sing-dafiyu-01234567890123456789.mp3';
      const file = path.join(root, folder, name);
      const cached = fs.existsSync(file);
      if (!cached && action.cacheOnly) return null;
      if (!cached) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'rendered');
      }
      return { name, cached };
    }
  `);
  write(repo, 'audio/公开歌.mp3', 'shared');
  write(repo, 'audio/qwen-测试语音.mp3', 'speech');
  write(repo, 'state/owner-songs/私聊歌 - 歌手.m4a', 'source');
  let safeMode = false;
  const library = createSingingLibrary({ getSettings: () => ({ repoRoot: repo, safeMode }) });
  const view = await library.list();
  assert.deepEqual(view.missing, []);
  assert.deepEqual(view.songs.map(({ title, library, cover }) => [title, library, cover]),
    [['公开歌', 'shared', false], ['私聊歌', 'private', false]]);
  assert.throws(() => library.start('private:../config.json'), /找不到/);
  const id = view.songs[1].id;
  assert.equal(library.start(id).status, 'running');
  assert.throws(() => library.start(id), /正在运行/);
  for (let i = 0; library.task().status === 'running' && i < 100; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(library.task().status, 'done');
  assert.equal((await library.list()).songs.find((entry) => entry.id === id).cover, true);
  assert.equal(path.basename(await library.playback(id, 'cover')), 'sing-dafiyu-01234567890123456789.mp3');
  library.save({ enabled: true, delivery: 'voice', onlineMusic: true, engine: 'seed-vc', pitchByTitle: { '私聊歌': 5 } });
  assert.deepEqual(JSON.parse(fs.readFileSync(configFile, 'utf8')), {
    ...configured,
    socialV2: { singing: { ...configured.socialV2.singing, delivery: 'voice', onlineMusic: true } }
  });
  safeMode = true;
  assert.throws(() => library.start(id), /安全模式/);
  assert.throws(() => library.save({ enabled: false, delivery: 'voice', onlineMusic: false }), /安全模式/);
});

test('private song lookup ignores an artist invented for a title-only request', async () => {
  const { artistFromSongRequest } = await import('../vendor/qq-bridge/src/music-source.js');
  const titleOnly = { isOwner: true, plain: '大肥鱼，唱耀斑' };
  const explicitArtist = { isOwner: true, plain: '唱韦礼安的耀斑' };
  assert.equal(artistFromSongRequest('耀斑', '韦礼安', [explicitArtist, titleOnly]), undefined);
  assert.equal(artistFromSongRequest('耀斑', '韦礼安', [titleOnly, explicitArtist]), '韦礼安');
  assert.equal(artistFromSongRequest('耀斑', '韦礼安', [titleOnly, { isSelf: true, plain: '唱韦礼安的耀斑' }]), undefined);
});
