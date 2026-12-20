import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findLibraryTrack, importAudioUrl, importFreeMusic, importOpenMusic, searchOpenMusic } from '../src/music-source.js';

const root = fileURLToPath(new URL('../', import.meta.url));

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      search: { type: 'boolean' }, artist: { type: 'string' }, id: { type: 'string' },
      url: { type: 'string' }, 'output-dir': { type: 'string' }, help: { type: 'boolean', short: 'h' }
    }
  });
  const title = positionals.join(' ').trim();
  if (values.help || !title) {
    console.log([
      'node scripts/fetch-music.mjs --search "歌名" [--artist "歌手"]',
      'node scripts/fetch-music.mjs "歌名" [--artist "歌手"] [--id "搜索结果 ID"]',
      'node scripts/fetch-music.mjs "歌名" --url "https://…/audio.mp3"',
      '使用 --output-dir 可以另存到其他文件夹。'
    ].join('\n'));
    if (!values.help) process.exitCode = 1;
    return;
  }
  const cfg = JSON.parse((await readFile(path.join(root, 'config.json'), 'utf8')).replace(/^\uFEFF/, ''));
  const voice = cfg.socialV2?.voice ?? {};
  const singing = cfg.socialV2?.singing ?? {};
  const options = {
    artist: values.artist, id: values.id, maxSeconds: voice.maxSeconds, maxBytes: voice.maxBytes,
    ffprobePath: singing.ffmpegDir ? path.join(singing.ffmpegDir, 'ffprobe.exe') : undefined
  };
  if (values.search) {
    const tracks = await searchOpenMusic(title, options);
    console.log(JSON.stringify(tracks.map(({ url, ...track }) => track), null, 2));
    return;
  }
  const directory = values['output-dir'] ? path.resolve(values['output-dir']) : path.join(root, 'audio');
  await mkdir(directory, { recursive: true });
  if (!values.url && !values.id) {
    const local = await findLibraryTrack(directory, title, options.artist);
    if (local) {
      console.log(JSON.stringify({ path: local, filename: path.basename(local), cached: true }, null, 2));
      return;
    }
  }
  const result = values.url ? await importAudioUrl(directory, title, values.url, options)
    : values.id ? await importOpenMusic(directory, title, options)
      : await importFreeMusic(directory, title, options);
  console.log(JSON.stringify({ ...result, track: result.track ? { ...result.track, url: undefined } : undefined }, null, 2));
}

main().catch(error => {
  console.error(String(error?.message || error));
  process.exitCode = 1;
});
