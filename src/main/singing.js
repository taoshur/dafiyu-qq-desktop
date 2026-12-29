'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const { readJsonSafe } = require('./paths');

const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.flac', '.ogg', '.opus', '.m4a', '.aac']);
const GENERATED_COVER = /^sing-dafiyu-[a-f0-9]{20}\.mp3$/i;
const LIBRARIES = { shared: 'audio', private: 'state/owner-songs', friend: 'state/friend-songs' };
const ENGINE_LABELS = { 'rvc-v4': 'RVC V4', 'soulx-svc': 'SoulX-Singer-SVC', 'seed-vc': 'Seed-VC' };
const exec = promisify(execFile);
const WORKER = String.raw`
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
const [root, action] = process.argv.slice(1);
const args = fs.readFileSync(0, 'utf8');
const { config, limits, songs } = JSON.parse(args);
try {
  const { makeDafiyuCover, singingAudioLimits } = await import(pathToFileURL(path.join(root, 'src/dafiyu-cover.js')));
  // Cache lookup and rendering must agree with QQ's song duration policy.
  const seconds = Number(config.maxSeconds);
  const duration = typeof singingAudioLimits === 'function'
    ? singingAudioLimits(config, limits).maxSeconds
    : Number.isFinite(seconds) && seconds > 0 ? seconds : Math.max(600, Number(limits.maxSeconds) || 0);
  const coverLimits = { ...limits, maxSeconds: duration };
  const results = {};
  for (const song of songs) {
    try {
      const cover = await makeDafiyuCover(root, song.file, config, coverLimits, {
        title: song.title, privateSource: song.library === 'private',
        library: song.library === 'private' ? 'owner' : song.library, cacheOnly: action !== 'generate'
      });
      results[song.id] = cover ? { name: cover.name, cached: cover.cached } : null;
    } catch (error) {
      results[song.id] = { error: error.message };
    }
  }
  console.log(JSON.stringify({ results }));
} catch (error) {
  console.log(JSON.stringify({ error: error.message }));
}
`;
const IMPLEMENTATION_FILES = ['src/dafiyu-cover.js', 'src/music-source.js', 'src/send-cover-file.js'];
const LAST_STAGES = {
  source: '找歌或读取音源失败',
  render: '固定音色转换失败',
  delivery: 'QQ 发送失败'
};

function isFile(file) {
  try { return fs.lstatSync(file).isFile(); } catch { return false; }
}

function readSingingConfig(repoRoot) {
  const config = readJsonSafe(path.join(repoRoot, 'config.json'), null);
  return config?.socialV2?.singing ?? {};
}

function hasFixedSinging(repoRoot) {
  return IMPLEMENTATION_FILES.every((file) => isFile(path.join(repoRoot, file)));
}

function getSingingAssets(repoRoot) {
  const project = readJsonSafe(path.join(repoRoot, 'config.json'), null);
  const social = project?.socialV2 ?? {};
  const config = social.singing ?? {};
  const installDir = typeof config.installDir === 'string' && path.isAbsolute(config.installDir)
    ? config.installDir : null;
  const portable = isPortable(installDir);
  const reference = config.reference || (portable ? 'voice.wav' : 'dafiyu_singing_v1.wav');
  const referencePath = installDir && typeof reference === 'string' && /^[a-z0-9][a-z0-9_-]*\.wav$/i.test(reference)
    ? path.join(installDir, reference) : null;
  return { social, config, installDir, referencePath: referencePath && isFile(referencePath) ? referencePath : null };
}

function listLibrary(repoRoot, subdir = 'audio') {
  const directory = path.join(repoRoot, subdir);
  try {
    if (!fs.lstatSync(directory).isDirectory()) return [];
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
      .map((entry) => {
        try {
          const stat = fs.lstatSync(path.join(directory, entry.name));
          return stat.isFile() ? { name: entry.name, bytes: stat.size, modifiedAt: stat.mtimeMs } : null;
        } catch { return null; }
      }).filter(Boolean);
  } catch { return []; }
}

function librarySources(entries) {
  return entries.filter((entry) => !/^(?:sing-|say-|tts-|qwen-)/i.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

function latestCover(entries) {
  return entries.filter((entry) => GENERATED_COVER.test(entry.name) && entry.bytes > 1024)
    .sort((a, b) => b.modifiedAt - a.modifiedAt)[0];
}

function isPortable(installDir) {
  return !!installDir && readJsonSafe(path.join(installDir, 'engine.json'), {})?.renderer === 'seed-svc-dual';
}

function engineRequirements(installDir, config) {
  const hasAsset = (file) => installDir && isFile(path.join(installDir, file));
  if (isPortable(installDir)) {
    return [
      [!config.engine || config.engine === 'rvc-v4', '独立引擎配置 rvc-v4'],
      ...['cover_rvc_v4.py', 'cover.py', 'cover_transitions.py', 'dafiyu_render_1215/__init__.py',
        'dafiyu_render_1219/__init__.py', 'Seed-VC/inference.py', 'tools/audiocpp_cli.exe',
        'models/seed-svc.pth', 'models/seed-svc.yaml', 'models/sep/bs-roformer-ep368-q8_0.gguf',
        'models/sep/kara2_cuda_fp16.ts', 'models/sep/foxjoy_cuda_fp16.ts'].map(file => [hasAsset(file), file])
    ];
  }
  const engine = config.engine || 'seed-vc';
  if (engine === 'rvc-v4') {
    return [
      [hasAsset('cover_rvc_v4.py'), 'RVC V4 翻唱程序'],
      [hasAsset('models/rvc_dafiyu_v4/assets/weights/dafiyu_v4.pth'), '大肥鱼 RVC V4 权重'],
      [['bs-roformer-ep368-q8_0.gguf', 'kara2_cuda_fp16.ts', 'foxjoy_cuda_fp16.ts'].every((file) =>
        hasAsset(path.join('models', 'sep', file))), '人声分离模型']
    ];
  }
  if (engine === 'soulx-svc') {
    return [
      [hasAsset('cover_soulx.py'), 'SoulX 翻唱程序'],
      [[config.soulx?.runtime, config.soulx?.model].every((file) =>
        typeof file === 'string' && path.isAbsolute(file) && isFile(file)), 'SoulX 运行程序和模型']
    ];
  }
  if (engine !== 'seed-vc') return [[false, '支持的翻唱引擎']];
  return [[hasAsset('cover.py'), '翻唱程序'], [hasAsset('models/seed-svc.pth'), '翻唱模型']];
}

function renderRequirements(repoRoot, { config, installDir, referencePath }) {
  const missing = [
    [isFile(path.join(repoRoot, 'src', 'dafiyu-cover.js')), '固定音色桥接'],
    [referencePath, '音色参考 WAV'],
    ...engineRequirements(installDir, config),
    [isFile(path.join(repoRoot, 'tools', 'rvc-venv', 'Scripts', 'python.exe')), 'Python 环境']
  ].filter(([present]) => !present).map(([, label]) => label);
  if (config.ffmpegDir && (typeof config.ffmpegDir !== 'string' ||
    !['ffmpeg.exe', 'ffprobe.exe'].every((file) => isFile(path.join(config.ffmpegDir, file))))) {
    missing.push('FFmpeg 工具');
  }
  return missing;
}

function getSingingStatus(repoRoot, bridge, qq) {
  const assets = getSingingAssets(repoRoot);
  const { social, config, referencePath } = assets;
  if (config.enabled !== true) return { state: 'off', label: '固定音色未启用' };

  const entries = listLibrary(repoRoot);
  const latest = latestCover(entries);
  const last = readJsonSafe(path.join(repoRoot, 'state', 'singing-last.json'), null);
  const failure = last?.ok === false && Date.now() >= last.at && Date.now() - last.at < 30 * 60_000 && Object.hasOwn(LAST_STAGES, last.stage) ? LAST_STAGES[last.stage] : '';
  const missing = renderRequirements(repoRoot, assets);
  if (!hasFixedSinging(repoRoot) && !missing.includes('固定音色桥接')) missing.push('固定音色桥接');
  if (social.voice?.enabled === false || social.tools?.sendVoice === false) missing.push('桥接音频能力开关');

  const ready = !missing.length && qq?.state === 'ready' && (bridge?.dshReady === true || (bridge?.nativeDispatch === true && bridge?.replyEnabled === true && !bridge?.adapterRunning));
  return {
    state: ready ? 'ready' : 'waiting',
    label: ready ? '翻唱已就绪' : missing.length ? '翻唱环境缺项' : '等待 QQ 或智能体就绪',
    missing,
    reference: referencePath ? path.basename(referencePath) : '',
    libraryCount: listSongs(repoRoot).length,
    delivery: config.delivery === 'file' ? '文件' : '语音',
    failure,
    lastAt: typeof last?.at === 'number' ? last.at : null,
    preview: latest ? 'cover' : referencePath ? 'reference' : null
  };
}

function listSongs(repoRoot) {
  return Object.entries(LIBRARIES).flatMap(([library, subdir]) =>
    librarySources(listLibrary(repoRoot, subdir))
      .map(({ name }) => {
        const stem = path.parse(name).name;
        const split = /^(.+?)\s+[-–—]\s+(.+)$/u.exec(stem) ?? /^(.+?)\s*[-–—]\s*(.+)$/u.exec(stem);
        return { id: library + ':' + name, library, name,
          title: split?.[1] ?? stem, artist: split?.[2] ?? '', file: path.join(repoRoot, subdir, name) };
      })
  );
}

function publicSettings({ config, referencePath, installDir }) {
  return {
    enabled: config.enabled === true,
    onlineMusic: config.onlineMusic === true,
    delivery: config.delivery === 'file' ? 'file' : 'voice',
    engine: isPortable(installDir) ? 'Seed-VC 双遍翻唱' : ENGINE_LABELS[config.engine || 'seed-vc'] ?? '未知引擎',
    reference: referencePath ? path.basename(referencePath) : null,
    inactiveRepairs: (config.engine === 'rvc-v4' || isPortable(installDir)) && Array.isArray(config.repairTitles) ? config.repairTitles.length : 0,
    originalKey: !Object.values(config.pitchByTitle ?? {}).some(Boolean)
  };
}

function saveSingingSettings(repoRoot, payload) {
  const file = path.join(repoRoot, 'config.json');
  const raw = fs.readFileSync(file, 'utf8');
  const project = JSON.parse(raw.replace(/^\uFEFF/u, ''));
  const singing = project.socialV2?.singing;
  if (!singing || typeof singing !== 'object' || Array.isArray(singing)) {
    throw new Error('请先在 qq-bridge 配置本机翻唱引擎');
  }
  if (typeof payload?.enabled !== 'boolean' || typeof payload.onlineMusic !== 'boolean' ||
      !['voice', 'file'].includes(payload.delivery)) throw new Error('翻唱设置无效');
  if (singing.enabled === payload.enabled && singing.onlineMusic === payload.onlineMusic &&
      singing.delivery === payload.delivery) return;
  Object.assign(singing, { enabled: payload.enabled, delivery: payload.delivery, onlineMusic: payload.onlineMusic });
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) throw new Error('项目配置必须是本地文件');
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(project, null, 2) + '\n', { flag: 'wx', mode: stat.mode });
    if (fs.readFileSync(file, 'utf8') !== raw) throw new Error('项目配置刚刚发生变化，请刷新后重试');
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

async function runSingingWorker(repoRoot, action, songs, assets) {
  const { config, social } = assets;
  const limits = {
    maxBytes: Math.max(1024, Number(social.voice?.maxBytes) || 25 * 1024 * 1024),
    maxSeconds: Math.max(1, Number(social.voice?.maxSeconds) || 600),
    ffprobePath: config.ffmpegDir ? path.join(config.ffmpegDir, 'ffprobe.exe') : undefined
  };
  const execution = exec(process.execPath,
    ['--input-type=module', '-e', WORKER, repoRoot, action], {
      cwd: repoRoot, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      timeout: action === 'generate' ? 16 * 60 * 1000 : 30 * 1000, maxBuffer: 1024 * 1024
    });
  execution.child.stdin.on('error', () => {});
  execution.child.stdin.end(JSON.stringify({ config, limits, songs }));
  const { stdout } = await execution;
  const result = JSON.parse(stdout);
  if (result.error) throw new Error(result.error);
  return result.results;
}

function createSingingLibrary({ getSettings, runWorker = runSingingWorker } = {}) {
  let latestTask = null;
  const getTask = (root) => latestTask?.root === root ? latestTask.view : null;

  function songById(root, id) {
    const song = typeof id === 'string' && listSongs(root).find((entry) => entry.id === id);
    if (!song) throw new Error('曲库中找不到这首歌，请刷新曲库');
    return song;
  }

  async function list() {
    const { repoRoot, safeMode } = getSettings();
    const assets = getSingingAssets(repoRoot);
    const missing = renderRequirements(repoRoot, assets);
    const songs = listSongs(repoRoot);
    let results = null;
    let warning = '';
    if (!missing.length && songs.length) {
      try {
        results = {};
        for (let i = 0; i < songs.length; i += 20) {
          Object.assign(results, await runWorker(repoRoot, 'lookup', songs.slice(i, i + 20), assets));
        }
      } catch {
        results = null;
        warning = '暂时无法核对成品缓存，请刷新后重试。';
      }
    }
    const libraries = Object.entries(LIBRARIES).map(([key, dir]) => ({
      key, total: songs.filter(song => song.library === key).length,
      cached: listLibrary(repoRoot, key === 'shared' ? dir : path.join(dir,'covers'))
        .filter(x => GENERATED_COVER.test(x.name) && x.bytes > 1024).length
    }));
    return { libraries, settings: publicSettings(assets), missing, safeMode: Boolean(safeMode), warning, task: getTask(repoRoot),
      songs: songs.map(({ file, ...song }) => {
        const match = results?.[song.id];
        return { ...song, cover: GENERATED_COVER.test(match?.name ?? ''),
          available: results ? !match?.error : null };
      }) };
  }

  function start(id) {
    const { repoRoot, safeMode } = getSettings();
    if (safeMode) throw new Error('安全模式下仅可浏览和试听曲库');
    if (latestTask?.view.status === 'running') throw new Error('已有翻唱任务正在运行');
    const assets = getSingingAssets(repoRoot);
    if (assets.config.enabled !== true) throw new Error('请先启用翻唱');
    const missing = renderRequirements(repoRoot, assets);
    if (missing.length) throw new Error('缺少 ' + missing.join('、'));
    const song = songById(repoRoot, id);
    const task = { root: repoRoot, view: { id: song.id, title: song.title, status: 'running', startedAt: Date.now() } };
    latestTask = task;
    require('./render-slot').withRenderSlot(() => runWorker(repoRoot, 'generate', [song], assets)).then((results) => {
      const result = results[song.id];
      if (!GENERATED_COVER.test(result?.name ?? '')) throw new Error(result?.error || '翻唱未生成可用文件');
      task.view = { ...task.view, status: 'done', cached: Boolean(result.cached) };
    }).catch((error) => {
      task.view = { ...task.view, status: 'failed', error: error.message };
    });
    return task.view;
  }

  async function playback(id, kind) {
    const { repoRoot } = getSettings();
    const assets = getSingingAssets(repoRoot);
    if (kind === 'reference' && assets.referencePath) return assets.referencePath;
    if (!['source', 'cover'].includes(kind)) throw new Error('试听文件暂不可用');
    const song = songById(repoRoot, id);
    if (kind === 'source') return song.file;
    const matches = await runWorker(repoRoot, 'lookup', [song], assets);
    const name = matches[song.id]?.name;
    if (!GENERATED_COVER.test(name ?? '')) throw new Error('这首歌还没有当前设置的翻唱成品');
    const directory = song.library === 'shared' ? LIBRARIES.shared : path.join(LIBRARIES[song.library], 'covers');
    if (!fs.lstatSync(path.join(repoRoot,directory)).isDirectory()) throw new Error('成品目录不可用');
    const file = path.join(repoRoot, directory, name);
    if (!isFile(file)) throw new Error('翻唱成品暂不可用');
    return file;
  }

  async function cache(payload) {
    if (payload?.action==='gpu') return require('./render-slot').gpuMemory();
    const {repoRoot:root}=getSettings();
    const assets=getSingingAssets(root), stamp=JSON.stringify(assets.social);
    const check=()=>{
      const current=getSettings();
      return current.repoRoot===root && !current.safeMode && latestTask?.view.status!=='running' &&
        stamp===JSON.stringify(getSingingAssets(root).social);
    };
    if (!check()) throw Error('只读或正在翻唱');
    return require('./cover-cache').manage(payload,{
      root,install:assets.installDir,dirs:LIBRARIES,check,
      async index(){
        if (renderRequirements(root,assets).length) throw Error('翻唱环境不完整');
        const songs=listSongs(root), matches=[];
        for(let i=0;i<songs.length;i+=20){
          const batch=songs.slice(i,i+20), result=await runWorker(root,'lookup',batch,assets);
          for(const song of batch){
            if(!Object.hasOwn(result,song.id)||result[song.id]?.error) throw Error('无法核对当前成品');
            if(result[song.id]) matches.push({library:song.library,name:result[song.id].name});
          }
        }
        return matches;
      }
    });
  }
  return { cache, list, start, playback, task: () => getTask(getSettings().repoRoot), save(payload) {
    const { repoRoot, safeMode } = getSettings();
    if (safeMode) throw new Error('安全模式下仅可浏览和试听曲库');
    if (latestTask?.view.status === 'running') throw new Error('请等待翻唱完成后再保存设置');
    saveSingingSettings(repoRoot, payload);
    return publicSettings(getSingingAssets(repoRoot));
  } };
}

function getPreviewPath(repoRoot, kind) {
  const { config, referencePath } = getSingingAssets(repoRoot);
  if (config.enabled !== true) return null;
  if (kind === 'reference') return referencePath;
  if (kind !== 'cover') return null;
  const latest = latestCover(listLibrary(repoRoot));
  return latest ? path.join(repoRoot, 'audio', latest.name) : null;
}

function backupSingingProfile(repoRoot, targetRoot) {
  const { config, referencePath } = getSingingAssets(repoRoot);
  if (config.enabled !== true && !referencePath) return [];

  const directory = path.join(targetRoot, 'singing');
  fs.mkdirSync(directory, { recursive: true });
  const reference = referencePath ? path.basename(referencePath) : null;
  const files = ['singing/profile.json'];
  if (reference) {
    fs.copyFileSync(referencePath, path.join(directory, reference));
    files.push(`singing/${reference}`);
  }
  const profile = {
    version: 1,
    enabled: config.enabled === true,
    reference,
    delivery: config.delivery === 'file' ? 'file' : 'voice',
    onlineMusic: config.onlineMusic === true,
    library: librarySources(listLibrary(repoRoot)).map(({ name, bytes }) => ({ name, bytes }))
  };
  fs.writeFileSync(path.join(directory, 'profile.json'), JSON.stringify(profile, null, 2) + '\n', 'utf8');
  return files;
}

module.exports = { readSingingConfig, hasFixedSinging, getSingingStatus, getPreviewPath,
  backupSingingProfile, createSingingLibrary };
