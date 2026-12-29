import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { inspectAudio } from './voice-core.js';

const exec = promisify(execFile);

export function singingAudioLimits(singing, voice = {}) {
  const maxSeconds = Number(singing?.maxSeconds);
  return {
    maxBytes: voice.maxBytes,
    maxSeconds: Number.isFinite(maxSeconds) && maxSeconds > 0
      ? maxSeconds : Math.max(600, Number(voice.maxSeconds) || 0),
    ffprobePath: singing?.ffmpegDir ? path.join(singing.ffmpegDir, 'ffprobe.exe') : undefined
  };
}

export function coverLibraryDirectory(root, library) {
  if (library === 'owner') return path.join(root, 'state', 'owner-songs');
  if (library === 'friend') return path.join(root, 'state', 'friend-songs');
  if (library === 'shared') return path.join(root, 'audio');
  throw new Error('翻唱曲库无效');
}

export async function makeDafiyuCover(root, source, settings, voiceLimits, {
  title, privateSource = false, library = privateSource ? 'owner' : 'shared', cacheOnly = false
} = {}) {
  const audioDir = await fs.realpath(coverLibraryDirectory(root, library));
  const input = await fs.realpath(source);
  const inputRelative = path.relative(audioDir, input);
  if (!inputRelative || inputRelative.startsWith('..' + path.sep) || path.isAbsolute(inputRelative)) {
    throw new Error('选一首语音库里的歌');
  }
  const info = await inspectAudio(input, voiceLimits);
  if (!info.ok || !info.duration || !info.codec) {
    throw new Error(info.error || '无法读取歌曲时长或音轨');
  }

  const install = settings.installDir;
  if (!install || !path.isAbsolute(install)) throw new Error('尚未配置大肥鱼翻唱目录');
  const manifest = await fs.readFile(path.join(install, 'engine.json'), 'utf8').catch(e => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
  const portable = manifest && JSON.parse(manifest).renderer === 'seed-svc-dual';
  const referenceName = settings.reference || (portable ? 'voice.wav' : 'dafiyu_singing_v1.wav');
  if (typeof referenceName !== 'string' || !/^[a-z0-9][a-z0-9_-]*\.wav$/i.test(referenceName)) {
    throw new Error('大肥鱼参考音必须是翻唱目录里的 WAV 文件名');
  }
  const reference = path.join(install, referenceName);
  const python = path.join(root, 'tools', 'rvc-venv', 'Scripts', 'python.exe');
  const engine = settings.engine ?? (portable ? 'rvc-v4' : 'seed-vc');
  if (portable && engine !== 'rvc-v4') throw new Error('独立翻唱引擎需要将 singing.engine 设为 rvc-v4');
  if (!['seed-vc', 'soulx-svc', 'rvc-v4'].includes(engine)) throw new Error('翻唱引擎配置无效');
  const soulx = engine === 'soulx-svc';
  const rvcV4 = engine === 'rvc-v4';
  const sourceTitle = path.parse(input).name.split(/\s+[-–—]\s+/u, 1)[0];
  const songTitle = title && title !== path.parse(input).name ? title : sourceTitle;
  const repaired = !rvcV4 && Array.isArray(settings.repairTitles) && settings.repairTitles.includes(songTitle);
  const worker = path.join(install, rvcV4 ? 'cover_rvc_v4.py' : soulx ? 'cover_soulx.py' : repaired ? 'cover_repair.py' : 'cover.py');
  const guides = settings.pitchGuideByTitle ?? {};
  const guideFile = !rvcV4 && !soulx && repaired && Object.hasOwn(guides, songTitle) ? guides[songTitle] : undefined;
  if (guideFile !== undefined && (typeof guideFile !== 'string' || !/^[a-z0-9][a-z0-9_-]*\.json$/i.test(guideFile))) {
    throw new Error('衔接音高参考必须是翻唱目录里的 JSON 文件名');
  }
  const inputBytes = await fs.readFile(input);
  const guideCandidate = guideFile && path.join(install, guideFile);
  const guideBytes = guideCandidate ? await fs.readFile(guideCandidate) : null;
  const pitchGuide = guideBytes && JSON.parse(guideBytes.toString('utf8')).sourceSha256 ===
    createHash('sha256').update(inputBytes).digest('hex') ? guideCandidate : null;
  const pitchByTitle = settings.pitchByTitle ?? {};
  // SoulX emits lead vocals in the source key for mixing with the original accompaniment.
  const semitones = !soulx && Object.hasOwn(pitchByTitle, songTitle) ? pitchByTitle[songTitle] : 0;
  if (!Number.isInteger(semitones) || Math.abs(semitones) > 12) {
    throw new Error('翻唱升降调配置必须是 -12 到 12 的整数半音');
  }
  let previousKey;
  const hash = createHash('sha256');
  // Including the exact inputs prevents stale covers after the song or voice changes.
  hash.update(inputBytes);
  hash.update(await fs.readFile(reference));
  hash.update(await fs.readFile(worker));
  if (repaired || soulx || rvcV4) {
    hash.update(await fs.readFile(path.join(install, 'cover.py')));
    if (!rvcV4) hash.update(await fs.readFile(path.join(install, 'split_vocals.py')));
  }
  const engineArgs = [];
  if (rvcV4) {
    const rvcAssets = [
      ...(portable ? [
        path.join(install, 'models', 'seed-svc.yaml'),
        path.join(install, 'Seed-VC', 'inference.py'),
        path.join(install, 'tools', 'audiocpp_cli.exe')
      ] : [
        path.join(install, 'models', 'rvc_dafiyu_v4', 'assets', 'weights', 'dafiyu_v4.pth'),
        path.join(install, 'models', 'gender_centroids.npz')
      ]),
      path.join(install, 'models', 'sep', 'bs-roformer-ep368-q8_0.gguf'),
      path.join(install, 'models', 'sep', 'kara2_cuda_fp16.ts'),
      path.join(install, 'models', 'sep', 'foxjoy_cuda_fp16.ts'),
      path.join(install, 'models', 'seed-svc.pth'),
    ];
    if (portable) {
      hash.update(manifest);
      hash.update(await fs.readFile(path.join(install, 'cover_transitions.py')));
      for (const folder of ['dafiyu_render_1215', 'dafiyu_render_1219']) {
        const dir = path.join(install, folder);
        for (const name of (await fs.readdir(dir)).filter(n => n.endsWith('.py')).sort()) {
          hash.update(name).update(await fs.readFile(path.join(dir, name)));
        }
      }
      for (const kind of ['speech', 'color', 'a', 'high']) {
        const wav = reference.slice(0, -4) + '-' + kind + '.wav';
        const bytes = await fs.readFile(wav).catch(e => {
          if (e.code !== 'ENOENT') throw e;
          return null;
        });
        if (bytes) hash.update(kind).update(bytes);
      }
    }
    const legacy = portable ? null : hash.copy();
    const revisions = [];
    for (const file of rvcAssets) {
      const stat = await fs.stat(file);
      if (!stat.isFile()) throw new Error('RVC V4 翻唱模型或分离权重缺失');
      const revision = String(stat.size) + ':' + stat.mtimeMs + ';';
      revisions.push(revision);
      hash.update(revision);
    }
    // Existing desktop projects used the same inputs with the centroids last.
    // Do not accept historical renders from a different source, model or pitch.
    if (legacy) {
      for (const index of [0,2,3,4,5,1]) legacy.update(revisions[index]);
      legacy.update('rvc-v4');
      if (semitones) legacy.update(';semitones=' + semitones);
      previousKey = legacy.digest('hex').slice(0,20);
    }
    hash.update('rvc-v4');
    if (semitones) hash.update(`;semitones=${semitones}`);
    if (semitones) engineArgs.push('--semitones', String(semitones));
  } else if (soulx) {
    const { runtime, model, backend = 'vulkan' } = settings.soulx ?? {};
    if (typeof runtime !== 'string' || !path.isAbsolute(runtime) ||
        typeof model !== 'string' || !path.isAbsolute(model) ||
        !['vulkan', 'cuda', 'cpu'].includes(backend)) {
      throw new Error('尚未配置 SoulX-Singer-SVC 运行程序或模型');
    }
    for (const file of [runtime, model]) {
      const stat = await fs.stat(file);
      if (!stat.isFile()) throw new Error('SoulX-Singer-SVC 运行程序或模型不是文件');
      hash.update(`${stat.size}:${stat.mtimeMs};`);
    }
    hash.update(`soulx-svc:${backend}:cleanBacking=${repaired}`);
    if (repaired) hash.update(await fs.readFile(path.join(install, 'cover_repair.py')));
    engineArgs.push('--runtime', runtime, '--model', model, '--backend', backend);
    if (repaired) engineArgs.push('--clean-backing');
  } else if (pitchGuide) {
    hash.update(await fs.readFile(path.join(install, 'cover_pitch_guide.py')));
    hash.update(guideBytes);
  } else if (referenceName === 'dafiyu_singing_v4.wav') {
    hash.update(await fs.readFile(path.join(install, 'Seed-VC', 'inference.py')));
    hash.update(await fs.readFile(path.join(install, 'cover_transitions.py')));
  }
  if (!soulx && !rvcV4) {
    const model = await fs.stat(path.join(install, 'models', 'seed-svc.pth'));
    hash.update(`${model.size}:${model.mtimeMs}`);
    if (semitones) hash.update(`;semitones=${semitones}`);
    if (semitones) engineArgs.push('--semitones', String(semitones));
    if (pitchGuide) engineArgs.push('--pitch-guide', pitchGuide);
  }
  const name = `sing-dafiyu-${hash.digest('hex').slice(0, 20)}.mp3`;
  const outputDir = library === 'shared' ? audioDir : path.join(audioDir, 'covers');
  if (!cacheOnly) await fs.mkdir(outputDir, { recursive: true });
  const directory = await fs.lstat(outputDir).catch(e => {
    if (cacheOnly && e.code === 'ENOENT') return null;
    throw e;
  });
  if (directory && !directory.isDirectory()) throw new Error('翻唱缓存目录无效');
  const output = path.join(outputDir, name);
  const isReady = async (file = output) => {
    const info = await fs.lstat(file).catch(e => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (info && !info.isFile()) throw new Error('翻唱缓存文件无效');
    return info?.size > 1024;
  };
  if (await isReady()) return { name, output, cached: true };
  if (previousKey) {
    const oldName = 'sing-dafiyu-' + previousKey + '.mp3';
    const oldOutput = path.join(outputDir, oldName);
    if (await isReady(oldOutput)) return { name: oldName, output: oldOutput, cached: true };
  }
  if (cacheOnly) return null;

  const env = { ...process.env, PYTHONUTF8: '1' };
  if (portable) {
    env.DAFIYU_BRIDGE = root;
    env.DAFIYU_SEED_DIR = path.join(install, 'Seed-VC');
    env.DAFIYU_MODELS = path.join(install, 'models');
    env.DAFIYU_AUDIOCPP = path.join(install, 'tools', 'audiocpp_cli.exe');
  }
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') || 'PATH';
  if (settings.ffmpegDir) env[pathKey] = [settings.ffmpegDir, env[pathKey]].filter(Boolean).join(path.delimiter);
  try {
    const args = [worker, input, output, '--reference', reference, '--cache', ...engineArgs];
    await exec(python, args, {
      cwd: install,
      timeout: rvcV4 || repaired || soulx ? 900000 : 600000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env
    });
  } catch {
    throw new Error(soulx ? 'SoulX-Singer-SVC 翻唱失败，请检查本机模型和音频' :
      rvcV4 ? 'RVC V4 翻唱处理失败，请检查大肥鱼翻唱目录模型和音频' :
      '本地翻唱处理失败，请在大肥鱼翻唱目录检查音频和模型');
  }
  if (!(await isReady())) throw new Error('转换没有生成完整音频');
  return { name, output, cached: false };
}
