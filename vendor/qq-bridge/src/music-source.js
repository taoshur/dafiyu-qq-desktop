import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { safeFetch, safeFetchAudio } from './safe-fetch.js';
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_SECONDS, probeAudio, sanitizeUploadName } from './voice-core.js';
import { coverLibraryDirectory } from './dafiyu-cover.js';

const OPENVERSE_AUDIO = 'https://api.openverse.org/v1/audio/';
const ARCHIVE_ORIGIN = 'https://archive.org';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const COMMONS_AGENT = 'DafiyuAudioLibrary/1.0 (QQ Bridge public audio import)';
const GD_SEARCH_API = 'https://music-api.gdstudio.xyz/api.php';
const GEQUHAI_ORIGIN = 'https://www.gequhai.com';
const LICENSES = new Set(['cc0', 'pdm', 'by', 'by-sa', 'by-nc', 'by-nc-sa']);
const PUBLIC_HTTPS = { allowPorts: [443], httpsOnly: true };
const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.flac', '.ogg', '.opus', '.m4a', '.aac'];
const VERIFIED_ORIGINALS = [
  { titles: ['龙卷风', '龍捲風', '稻香'], artist: '周杰伦', aliases: ['周杰倫', 'Jay Chou'] },
  { titles: ['有点甜'], artist: '汪苏泷&BY2', aliases: ['汪蘇瀧&BY2', 'Silence Wang & BY2'] },
  { titles: ['来自天堂的魔鬼', '來自天堂的魔鬼'], artist: '邓紫棋', aliases: ['鄧紫棋', 'G.E.M.', 'G.E.M. 邓紫棋', 'G.E.M. 鄧紫棋'] }
];
const GEQUHAI_STUDIO_TRACKS = new Map([
  ['稻香', { artist: '周杰伦', url: `${GEQUHAI_ORIGIN}/play/333`, minimumSeconds: 215 }],
  ['有点甜', { artist: '汪苏泷&BY2', url: `${GEQUHAI_ORIGIN}/play/878`, minimumSeconds: 227 }],
]);

export function musicName(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
}

export function canonicalSongArtist(title, artist) {
  // The original release credits 大籽; this particular title is also indexed as 大仔.
  const artistKey = musicName(artist);
  if (musicName(title) === '白月光与朱砂痣' && artistKey === '大仔') return '大籽';
  const performer = VERIFIED_ORIGINALS.find(entry => entry.aliases.some(alias => musicName(alias) === artistKey));
  return performer?.artist ?? artist;
}

function verifiedOriginal(title) {
  const key = musicName(title);
  return VERIFIED_ORIGINALS.find(original => original.titles.some(name => musicName(name) === key));
}

export function preferredSongArtist(title, artist) {
  return canonicalSongArtist(title, artist) || verifiedOriginal(title)?.artist;
}

export function artistFromSongRequest(title, artist, messages) {
  const song = musicName(title);
  const performer = musicName(artist);
  if (!song || !performer || !Array.isArray(messages)) return artist;
  const request = messages.findLast(message => {
    if (!message?.isOwner || message.isSelf) return false;
    const content = String(message.plain ?? message.text ?? '');
    return /唱|点歌|来一首|还有|想听|sing|cover/iu.test(content) && musicName(content).includes(song);
  });
  if (!request) return artist;
  const requestText = musicName(request.plain ?? request.text);
  return requestText.replaceAll(song, '').includes(performer) ? artist : undefined;
}

function validateTitle(value, label) {
  const title = String(value ?? '').trim();
  if (!musicName(title) || title.length > 100 || /[\u0000-\u001f<>:"/\\|?*]/u.test(title)) {
    throw new Error(`${label}应为不超过 100 字的名称`);
  }
  return title;
}

export async function searchOpenMusic(title, { artist, maxSeconds = DEFAULT_MAX_SECONDS } = {}) {
  title = validateTitle(title, '歌名');
  if (artist) artist = validateTitle(artist, '歌手');
  const query = new URL(OPENVERSE_AUDIO);
  query.search = new URLSearchParams({
    q: artist ? `${title} ${artist}` : title,
    category: 'music', license: [...LICENSES].join(','), page_size: '20'
  });
  let result;
  try {
    const response = await safeFetch(query, 800000, {
      ...PUBLIC_HTTPS, accept: 'application/json', userAgent: 'DafiyuAudioLibrary/1.0'
    });
    if (response.statusCode !== 200 || response.truncated) throw new Error(`HTTP ${response.statusCode}`);
    result = JSON.parse(response.body);
    if (!Array.isArray(result.results)) throw new Error('无法读取搜索结果');
  } catch (cause) {
    const error = new Error('Openverse 暂时无法查询', { cause });
    error.code = 'OPEN_CATALOG_UNAVAILABLE';
    throw error;
  }

  const wantedArtist = musicName(artist);
  const seen = new Set();
  return result.results.filter(item => {
    const url = item.url;
    if (!item.title || !item.id || item.category !== 'music' || !LICENSES.has(item.license) ||
        typeof url !== 'string' || !url.startsWith('https://') || seen.has(url)) return false;
    if (wantedArtist && musicName(item.creator) !== wantedArtist) return false;
    const seconds = Number(item.duration) / 1000;
    if (seconds > maxSeconds || (seconds > 0 && seconds < 20)) return false;
    seen.add(url);
    return true;
  }).map(item => ({
    id: item.id,
    title: item.title,
    artist: item.creator || '',
    license: item.license,
    licenseUrl: item.license_url || '',
    source: item.source || item.provider || 'openverse',
    sourceUrl: item.foreign_landing_url || '',
    duration: Number(item.duration) > 0 ? Number(item.duration) / 1000 : null,
    url: item.url
  }));
}

export function selectOpenTrack(title, tracks, id) {
  if (id) {
    const track = tracks.find(item => item.id === id);
    if (!track) throw new Error('该候选不在本次搜索结果中');
    return track;
  }
  const exact = tracks.filter(item => musicName(item.title) === musicName(title));
  if (exact.length === 1) return exact[0];
  const choices = (exact.length ? exact : tracks).slice(0, 4)
    .map(item => `${item.title}（${item.artist || '未注明演唱者'}）`).join('、');
  const error = exact.length > 1 ? new Error(`公开曲库有多个同名版本，请加上歌手：${choices}`)
    : new Error(choices ? `公开曲库没有同名音频。近似结果：${choices}` : '公开曲库没找到这首歌的可用音频');
  error.code = 'OPEN_TRACK_UNRESOLVED';
  error.ambiguous = exact.length > 1;
  throw error;
}

/** GD音乐台 (music.gdstudio.xyz) supplies version metadata, not the downloaded audio. */
export async function searchGdTrackVersions(title, artist) {
  const titleKey = musicName(validateTitle(title, '歌名'));
  artist = canonicalSongArtist(title, artist);
  const artistKey = artist ? musicName(validateTitle(artist, '歌手')) : '';
  const url = new URL(GD_SEARCH_API);
  url.search = new URLSearchParams({ types: 'search', source: 'netease',
    name: artist ? `${title} ${artist}` : title, count: '12', pages: '1' });
  const response = await safeFetch(url, 120000, { ...PUBLIC_HTTPS, accept: 'application/json' });
  if (response.statusCode !== 200 || response.truncated) return [];
  const data = JSON.parse(response.body);
  if (!Array.isArray(data)) return [];
  const matches = new Map();
  const label = value => typeof value === 'string' ? value.replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]+/gu, ' ').trim().slice(0, 64) : '';
  for (const row of data) {
    if (musicName(row?.name) !== titleKey || !Array.isArray(row.artist)) continue;
    const artists = row.artist.map(name => canonicalSongArtist(title, label(name))).filter(Boolean);
    if (!artists.length || (artistKey && !artists.some(name => musicName(name) === artistKey))) continue;
    const performer = artists.join(' / ');
    const album = label(row.album);
    const identity = `${musicName(performer)}|${musicName(album)}`;
    if (!matches.has(identity)) matches.set(identity, { artist: performer, album });
  }
  return [...matches.values()];
}

function gequhaiSearchUrl(title) {
  const url = new URL('/search', GEQUHAI_ORIGIN);
  url.searchParams.set('s', title);
  return url;
}

function gequhaiText(markup) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return markup.replace(/<[^>]*>/gu, '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, (entity, value) => {
    if (!value.startsWith('#')) return entities[value.toLowerCase()] ?? entity;
    const hexadecimal = value[1].toLowerCase() === 'x';
    const code = parseInt(value.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  }).replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim();
}

export function parseGequhaiResults(html, title, artist) {
  const table = html.match(/<table\b[^>]*\bid=["']myTables["'][^>]*>([\s\S]*?)<\/table>/iu)?.[1] ?? '';
  const matches = new Map();
  const titleKey = musicName(title);
  const artistKey = musicName(canonicalSongArtist(title, artist));
  for (const [, row] of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu)].map(match => match[1]);
    if (cells.length !== 3) continue;
    const link = cells[1].match(/<a\b[^>]*\bhref=["'](\/play\/\d{1,12})["'][^>]*>([\s\S]*?)<\/a>/iu);
    if (!link || musicName(gequhaiText(link[2])) !== titleKey) continue;
    const performer = canonicalSongArtist(title, gequhaiText(cells[2]));
    if (!performer || performer.length > 100 || (artistKey && musicName(performer) !== artistKey)) continue;
    matches.set(link[1], { artist: performer, url: new URL(link[1], GEQUHAI_ORIGIN).href });
  }
  return [...matches.values()];
}

export async function searchGequhaiVersions(title, artist) {
  const url = gequhaiSearchUrl(validateTitle(title, '歌名'));
  const headers = { accept: 'text/html' };
  const signal = AbortSignal.timeout(7000);
  for (let request = 0; request < 2; request += 1) {
    // The fixed origin may assign an anonymous session and reload the same search.
    const response = await fetch(url, { headers, signal, redirect: 'manual' });
    if (![200, 403].includes(response.status) || !response.body) {
      await response.body?.cancel();
      return [];
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 256 * 1024) return [];
      chunks.push(chunk);
    }
    const html = Buffer.concat(chunks).toString('utf8');
    if (response.ok) return parseGequhaiResults(html, title, artist);
    const reload = html.match(/window\.location\.href\s*=\s*["']([^"']+)["']/u)?.[1];
    if (request || !reload || new URL(reload, url).href !== url.href) return [];
    const cookies = response.headers.getSetCookie().map(value => value.split(';', 1)[0]);
    if (!cookies.length) return [];
    headers.cookie = cookies.join('; ');
  }
  return [];
}

function detectExtension(bytes) {
  if (bytes.subarray(0, 4).toString() === 'fLaC') return '.flac';
  if (bytes.subarray(0, 4).toString() === 'OggS') return '.ogg';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WAVE') return '.wav';
  if (bytes.subarray(4, 8).toString() === 'ftyp') return '.m4a';
  if (bytes.subarray(0, 3).toString() === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return '.mp3';
  throw new Error('下载地址没有返回可识别的音频文件');
}

function requestedBasename(title, artist) {
  const base = artist ? `${title} - ${artist}` : title;
  const filename = path.basename(sanitizeUploadName(`${base}.mp3`), '.mp3').slice(0, 114).replace(/[.\s]+$/, '');
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename) ? `_${filename}` : filename;
}

export async function listLibraryTracks(directory, { songsOnly = false } = {}) {
  let files;
  try { files = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return files.filter(entry => entry.isFile() && AUDIO_EXTENSIONS.includes(path.extname(entry.name).toLowerCase()) &&
    (!songsOnly || !/^(?:sing-|say-\d|qwen-|tts-)/iu.test(entry.name)))
    .map(entry => ({ name: entry.name, stem: path.basename(entry.name, path.extname(entry.name)) }));
}

export async function findLibraryTrack(directory, title, artist, options) {
  if (!musicName(title)) return null;
  const expected = musicName(requestedBasename(title, artist));
  const names = await listLibraryTracks(directory, options);
  const exact = names.filter(entry => musicName(entry.stem) === expected);
  const matches = exact.length || artist ? exact : names.filter(entry => {
    const parts = entry.stem.split(/[-–—]/u);
    return parts.length > 1 && musicName(parts.slice(0, -1).join('-')) === expected;
  });
  if (matches.length > 1) {
    throw Object.assign(new Error('曲库里有多个同名文件，请指定文件名'), { code: 'MUSIC_AMBIGUOUS' });
  }
  return matches.length ? path.join(directory, matches[0].name) : null;
}

export async function importAudioUrl(directory, title, url, {
  artist, maxBytes = DEFAULT_MAX_BYTES, maxSeconds = DEFAULT_MAX_SECONDS, ffprobePath,
  expectedSeconds, minimumSeconds = 0, officialVideo, userAgent
} = {}) {
  title = validateTitle(title, '歌名');
  if (artist) artist = validateTitle(artist, '歌手');
  const library = await fs.realpath(directory);
  const request = officialVideo ? { ...PUBLIC_HTTPS, fullRange: true, accept: '*/*', userAgent: 'Dafiyu/1.0',
    referer: `https://www.bilibili.com/video/${officialVideo}/` } : { ...PUBLIC_HTTPS, userAgent };
  const { buffer } = await safeFetchAudio(url, maxBytes, request);
  const ext = detectExtension(buffer);
  const base = requestedBasename(title, artist);
  const filename = `${base}${ext}`;
  const output = path.join(library, filename);
  const temporary = path.join(library, `.import-${randomUUID()}.part`);
  const handle = await fs.open(temporary, 'wx');
  try {
    try { await handle.writeFile(buffer); }
    finally { await handle.close(); }
    const info = await probeAudio(temporary, { ffprobePath, protocols: ['file', 'pipe'] });
    if (!info.ok || !info.codec || !Number.isFinite(info.duration) || info.duration <= 0) {
      throw new Error('下载的文件无法解码为完整音频');
    }
    if (info.duration > maxSeconds) {
      throw Object.assign(new Error(`音频超过翻唱的 ${maxSeconds} 秒限制`), { code: 'MUSIC_DURATION_LIMIT' });
    }
    if (info.duration < minimumSeconds) throw new Error('公开音频太短，可能只有试听片段');
    if (expectedSeconds > 0 && info.duration < expectedSeconds - Math.max(8, expectedSeconds * 0.08)) {
      throw new Error('下载到的音频比目录记录明显短，可能只有试听片段');
    }
    try {
      // Publish the validated file in one operation, leaving existing library files intact.
      await fs.link(temporary, output);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = await fs.lstat(output);
      if (!existing.isFile() || existing.size !== buffer.length || !(await fs.readFile(output)).equals(buffer)) {
        throw Object.assign(new Error(`曲库已有同名文件 ${filename}`), { code: 'MUSIC_FILE_CONFLICT' });
      }
    }
    return { path: output, filename, seconds: info.duration, bytes: buffer.length };
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

export async function importOpenMusic(directory, title, options = {}) {
  const tracks = await searchOpenMusic(title, options);
  const track = selectOpenTrack(title, tracks, options.id);
  const file = await importAudioUrl(directory, track.title, track.url, { ...options, expectedSeconds: track.duration });
  return { ...file, track };
}

function openLicenseUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.hostname !== 'creativecommons.org' || !['http:', 'https:'].includes(url.protocol)) return null;
    const [, area, type] = url.pathname.toLowerCase().split('/');
    const creativeCommons = area === 'licenses' && LICENSES.has(type) && !['cc0', 'pdm'].includes(type);
    const publicDomain = (area === 'publicdomain' && ['mark', 'zero'].includes(type)) ||
      (area === 'licenses' && type === 'publicdomain');
    if (creativeCommons || publicDomain) {
      url.protocol = 'https:';
      return url.href;
    }
  } catch {
    // An absent or malformed license is not a downloadable result.
  }
  return null;
}

function archiveCreators(value) {
  return (Array.isArray(value) ? value : [value]).filter(name => typeof name === 'string' && musicName(name));
}

async function archiveJson(url, maxChars) {
  const response = await safeFetch(url, maxChars, {
    ...PUBLIC_HTTPS, accept: 'application/json', userAgent: 'DafiyuAudioLibrary/1.0'
  });
  if (response.statusCode !== 200 || response.truncated) throw new Error('Internet Archive 暂时无法查询');
  return JSON.parse(response.body);
}

function archiveDuration(length) {
  if (typeof length !== 'string' && typeof length !== 'number') return NaN;
  return String(length).split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0);
}

async function searchArchiveTrack(title, { artist, maxBytes = DEFAULT_MAX_BYTES, maxSeconds = DEFAULT_MAX_SECONDS } = {}) {
  title = validateTitle(title, '歌名');
  if (artist) artist = validateTitle(artist, '歌手');
  const matchesIdentity = item => musicName(item?.title) === musicName(title) &&
    (!artist || archiveCreators(item.creator).some(name => musicName(name) === musicName(artist)));
  const search = new URL('/advancedsearch.php', ARCHIVE_ORIGIN);
  search.search = new URLSearchParams({
    q: `mediatype:audio AND title:"${title}" AND licenseurl:*${artist ? ` AND creator:"${artist}"` : ''}`,
    rows: '20', output: 'json'
  });
  for (const field of ['identifier', 'title', 'creator', 'licenseurl']) search.searchParams.append('fl[]', field);
  const index = await archiveJson(search, 120000);
  const items = (index.response?.docs ?? []).filter(item => matchesIdentity(item) && openLicenseUrl(item.licenseurl) &&
    /^[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(item.identifier ?? ''));
  if (items.length !== 1) return null;
  const [{ identifier }] = items;
  const { metadata, files } = await archiveJson(new URL(`/metadata/${identifier}`, ARCHIVE_ORIGIN), 400000);
  const licenseUrl = openLicenseUrl(metadata?.licenseurl);
  if (!licenseUrl || metadata.mediatype !== 'audio' || !matchesIdentity(metadata) ||
      String(metadata['access-restricted-item']).toLowerCase() === 'true' || !Array.isArray(files)) return null;
  const audio = files.filter(file => typeof file.name === 'string' && !/[\\/\u0000-\u001f]/u.test(file.name) &&
    AUDIO_EXTENSIONS.includes(path.extname(file.name).toLowerCase()) && String(file.private).toLowerCase() !== 'true');
  const originals = audio.filter(file => file.source === 'original');
  const named = originals.filter(file => musicName(file.title || path.parse(file.name).name) === musicName(title));
  const usable = named.length ? named : originals;
  if (usable.length !== 1) return null;
  const [original] = usable;
  const length = archiveDuration(original.length);
  if (!Number.isFinite(length) || length < 20 || length > maxSeconds) return null;
  const candidates = [original, ...audio.filter(file => file.source === 'derivative' && file.original === original.name &&
    Math.abs(archiveDuration(file.length) - length) <= Math.max(3, length * 0.04))];
  const picked = candidates.find(file => Number(file.size) > 0 && Number(file.size) <= maxBytes);
  if (!picked) return null;
  return {
    title, artist: artist || archiveCreators(metadata.creator)[0],
    duration: length, licenseUrl, source: 'archive',
    sourceUrl: new URL(`/details/${identifier}`, ARCHIVE_ORIGIN).href,
    url: new URL(`/download/${identifier}/${encodeURIComponent(picked.name)}`, ARCHIVE_ORIGIN).href
  };
}

async function searchCommonsTrack(title, { artist, maxBytes = DEFAULT_MAX_BYTES } = {}) {
  title = validateTitle(title, '歌名');
  if (artist) artist = validateTitle(artist, '歌手');
  const url = new URL(COMMONS_API);
  url.search = new URLSearchParams({
    action: 'query', generator: 'search',
    gsrsearch: `intitle:"${title}"${artist ? ` "${artist}"` : ''} filetype:audio`,
    gsrnamespace: '6', gsrlimit: '8', prop: 'imageinfo',
    iiprop: 'url|size|mediatype|commonmetadata|extmetadata',
    iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Restrictions', format: 'json', formatversion: '2'
  });
  const response = await safeFetch(url, 250000, {
    ...PUBLIC_HTTPS, accept: 'application/json', userAgent: COMMONS_AGENT
  });
  if (response.statusCode !== 200 || response.truncated) return null;
  const pages = JSON.parse(response.body)?.query?.pages;
  if (!Array.isArray(pages)) return null;
  const candidates = [];
  const titleKey = musicName(title);
  const artistKey = musicName(artist);
  const exactNames = new Set((artist ? [title, `${title} sung by ${artist}`, `${title} - ${artist}`, `${artist} - ${title}`] : [title]).map(musicName));
  for (const page of pages) {
    const info = page.imageinfo?.[0];
    if (!info || info.mediatype !== 'AUDIO' || !(info.size > 0 && info.size <= maxBytes)) continue;
    const fileName = String(page.title ?? '').replace(/^File:/, '');
    if (!AUDIO_EXTENSIONS.includes(path.extname(fileName).toLowerCase())) continue;
    const fileStem = musicName(path.parse(fileName).name);
    const embeddedValue = key => info.commonmetadata?.find(entry => entry.name === key)?.value?.[0]?.value;
    const embeddedTitle = musicName(embeddedValue('ObjectName'));
    const embeddedArtist = musicName(embeddedValue('Artist'));
    if (embeddedTitle !== titleKey && !exactNames.has(fileStem)) continue;
    if (artistKey && embeddedArtist !== artistKey) continue;
    if (info.extmetadata?.Restrictions?.value) continue;
    const license = info.extmetadata?.LicenseShortName?.value;
    const licenseUrl = openLicenseUrl(info.extmetadata?.LicenseUrl?.value) ||
      (license === 'Public domain' ? 'https://creativecommons.org/publicdomain/mark/1.0/' : null);
    if (!licenseUrl || !/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\//.test(info.url ?? '')) continue;
    candidates.push({ title, artist, licenseUrl, source: 'commons', primary: exactNames.has(fileStem),
      sourceUrl: info.descriptionurl, url: info.url });
  }
  const primary = candidates.filter(item => item.primary);
  const selected = primary.length ? primary : candidates;
  return selected.length === 1 ? selected[0] : null;
}

/** Try the downloadable catalogs without selecting a different artist for an ambiguous title. */
export async function importFreeMusic(directory, title, options = {}) {
  try {
    return await importOpenMusic(directory, title, options);
  } catch (error) {
    if (!['OPEN_TRACK_UNRESOLVED', 'OPEN_CATALOG_UNAVAILABLE'].includes(error?.code) || (error.ambiguous && !options.artist)) throw error;
    let downloadError;
    for (const search of [searchArchiveTrack, searchCommonsTrack]) {
      const track = await search(title, options).catch(() => null);
      if (!track) continue;
      try {
        const file = await importAudioUrl(directory, track.title, track.url, {
          ...options, artist: track.artist, expectedSeconds: track.duration, minimumSeconds: 20,
          ...(track.source === 'commons' ? { userAgent: COMMONS_AGENT } : {})
        });
        return { ...file, track };
      } catch (err) {
        downloadError ??= err;
      }
    }
    throw downloadError || error;
  }
}

export async function officialSongMatches(root, title, artist) {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(root, 'state', 'official-song-sources.json'), 'utf8'));
    return Array.isArray(manifest) ? manifest.filter(entry => entry && musicName(entry.title) === musicName(title) &&
      (!artist || [entry.artist, ...(entry.artistAliases || [])].some(name => musicName(name) === musicName(artist)))) : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error('官方音源目录无法读取', { cause: error });
  }
}

async function importGequhaiRecording(directory, title, match, options, loadBrowserPlayback) {
  const fetching = loadBrowserPlayback?.(match.url);
  const media = fetching ? await fetching : null;
  if (media && musicName(media.title) === musicName(title) &&
      musicName(canonicalSongArtist(title, media.artist)) === musicName(match.artist)) {
    try {
      const file = await importAudioUrl(directory, title, media.url, {
        ...options, artist: match.artist, expectedSeconds: media.seconds,
        minimumSeconds: Math.max(45, media.minimumSeconds ?? 0, match.minimumSeconds ?? 0),
      });
      return { source: file.path, imported: 'gequhai' };
    } catch (error) {
      if (['MUSIC_FILE_CONFLICT', 'MUSIC_DURATION_LIMIT'].includes(error?.code)) throw error;
      // Playback URLs may expire or depend on the browser session.
    }
  }
  const offline = !fetching || media?.problem === 'helper-offline';
  const note = offline ? 'Chrome 助手没有接单。请打开装有「大肥鱼歌曲海助手」的 Chrome，等扩展显示 ON 后再选一次'
    : media?.problem === 'site-access-error' ? '歌曲海播放器提示「访问异常」。有其他版本时可以换一个编号'
      : 'Chrome 未能取到可导入的整曲。若页面可正常播放，可用「导入大肥鱼」复制点歌消息再发到这里';
  const error = new Error(`歌曲海找到 ${match.artist} 版。${note}。\n${match.url}`);
  error.code = 'GEQUHAI_PLAYBACK_PAGE';
  throw error;
}

export async function resolveOwnerSongSource(root, title, singing, limits, request = {}) {
  return { ...await resolveSongSource(root, title, singing, limits, request, 'owner'), privateSource: true };
}

export function resolveFriendSongSource(root, title, singing, limits, { artist, gequhaiPage, loadBrowserPlayback } = {}) {
  return resolveSongSource(root, title, singing, limits, { artist, gequhaiPage, loadBrowserPlayback }, 'friend');
}

function gequhaiVersionError(title, versions, loadBrowserPlayback, cause) {
  if (loadBrowserPlayback) {
    const choices = versions.slice(0, 4);
    const list = choices.map((item, index) => `${index + 1}. ${item.artist} ${item.url}`).join('\n');
    const error = new Error(`歌曲海找到多个版本。直接回复编号即可，例如「1」或「选2」。\n${list}`, { cause });
    return Object.assign(error, { code: 'GEQUHAI_PLAYBACK_CHOICE', choices });
  }
  const error = new Error(`歌曲海有多个同名版本。打开播放后，用「导入大肥鱼」复制点歌消息，再发到这里。\n${gequhaiSearchUrl(title).href}`, { cause });
  return Object.assign(error, { code: 'GEQUHAI_PLAYBACK_PAGE' });
}

async function resolveSongSource(root, title, singing, limits, { artist, sourceUrl, gequhaiPage, loadBrowserPlayback }, library) {
  artist = sourceUrl ? canonicalSongArtist(title, artist) : preferredSongArtist(title, artist);
  const directory = coverLibraryDirectory(root, library);
  if (gequhaiPage) {
    if (singing.onlineMusic !== true) throw new Error('联网找歌未启用');
    await fs.mkdir(directory, { recursive: true });
    return importGequhaiRecording(directory, title, { artist, url: gequhaiPage }, limits, loadBrowserPlayback);
  }
  if (!sourceUrl) {
    const existing = await findLibraryTrack(directory, title, artist);
    if (existing) return { source: existing };
  }
  const matches = sourceUrl ? [] : await officialSongMatches(root, title, artist);
  if (matches.length > 1) throw new Error('官方音源里有多个同名版本，请加上歌手');
  if (matches.length) {
    const existing = await findLibraryTrack(directory, matches[0].title, matches[0].artist);
    if (existing) return { source: existing };
  }
  if (singing.onlineMusic !== true) throw new Error('曲库里没有这首歌，联网找歌未启用');
  let gequhai;
  // A single match in the open catalog can be an unrelated recording of an ambiguous title.
  if (!sourceUrl && !matches.length && !artist) {
    gequhai = await searchGequhaiVersions(title).catch(() => []);
    if (gequhai.length > 1) throw gequhaiVersionError(title, gequhai, loadBrowserPlayback);
  }
  await fs.mkdir(directory, { recursive: true });
  const options = { ...limits, artist };
  try {
    const result = sourceUrl ? await importAudioUrl(directory, title, sourceUrl, options)
      : matches.length ? await importOfficialVideo(directory, matches[0], options)
        : await importFreeMusic(directory, title, options);
    const imported = sourceUrl ? 'link' : matches.length ? 'official'
      : ['archive', 'commons'].includes(result.track?.source) ? result.track.source : 'catalog';
    return { source: result.path, imported, ...(result.track ? { track: result.track } : {}) };
  } catch (error) {
    if (!['OPEN_TRACK_UNRESOLVED', 'OPEN_CATALOG_UNAVAILABLE'].includes(error?.code)) throw error;
    gequhai ??= await searchGequhaiVersions(title, artist).catch(() => []);
    if (gequhai.length) {
      const studio = GEQUHAI_STUDIO_TRACKS.get(musicName(title));
      if (studio && gequhai.some(item => item.url === studio.url && musicName(item.artist) === musicName(studio.artist))) {
        return importGequhaiRecording(directory, title, studio, options, loadBrowserPlayback);
      }
      if (gequhai.length === 1) {
        return importGequhaiRecording(directory, title, gequhai[0], options, loadBrowserPlayback);
      }
      throw gequhaiVersionError(title, gequhai, loadBrowserPlayback, error);
    }
    const versions = await searchGdTrackVersions(title, artist).catch(() => []);
    if (!versions.length) {
      if (artist) throw new Error(`已按${artist}查找，当前开放音源没有匹配的完整下载。可以发我这版的音频文件或可下载直链。`, { cause: error });
      throw error;
    }
    const names = [...new Set(versions.map(item => item.artist))].slice(0, 3);
    const next = artist ? '可以发我这版的音频文件或可下载直链。' : '可以指定歌手继续查。';
    throw new Error(`当前开放音源没有可下载的匹配录音。GD音乐台（music.gdstudio.xyz）的同名记录歌手有：${names.join('、')}。${next}`, { cause: error });
  }
}

async function getBilibiliJson(endpoint, params) {
  const url = new URL(endpoint, 'https://api.bilibili.com');
  url.search = new URLSearchParams(params);
  const result = await safeFetch(url, 500000, { ...PUBLIC_HTTPS, accept: 'application/json', userAgent: 'Dafiyu/1.0' });
  if (result.statusCode !== 200 || result.truncated) throw new Error('官方视频服务暂时不可用');
  const data = JSON.parse(result.body);
  if (data.code !== 0 || !data.data) throw new Error('官方视频暂时没有公开可用的媒体');
  return data.data;
}

/** Import one operator-verified official MV from its public audio rendition. */
export async function importOfficialVideo(directory, entry, options = {}) {
  const { title, artist, videoId, publisherId } = entry;
  if (!/^BV[a-zA-Z0-9]{10}$/.test(videoId) || !Number.isSafeInteger(publisherId) || publisherId < 1) {
    throw new Error('官方音源目录中的视频或发布方无效');
  }
  const video = await getBilibiliJson('/x/web-interface/view', { bvid: videoId });
  if (video.owner?.mid !== publisherId || video.pages?.length !== 1 ||
      !musicName(video.title).includes(musicName(title)) || !Number.isSafeInteger(video.cid) ||
      !Number.isFinite(video.duration) || video.duration <= 0 || video.rights?.pay || video.rights?.ugc_pay) {
    throw new Error('官方音源的发布方、版本或公开状态已变化');
  }
  if (video.duration > (options.maxSeconds ?? DEFAULT_MAX_SECONDS)) throw new Error('官方音源超过当前时长限制');

  const play = await getBilibiliJson('/x/player/playurl', { bvid: videoId, cid: video.cid, fnval: '16' });
  const tracks = Array.isArray(play.dash?.audio) ? play.dash.audio : [];
  if (play.is_preview || play.dash?.drm_tech_type) throw new Error('该来源只提供试听或需要受保护播放');
  const track = tracks.filter((item) => /^mp4a\./.test(item.codecs))
    .sort((a, b) => b.bandwidth - a.bandwidth)[0];
  const candidates = [track?.baseUrl || track?.base_url, ...(track?.backupUrl || track?.backup_url || [])]
    .filter((url) => typeof url === 'string' && url.startsWith('https://'));
  if (!candidates.length) throw new Error('官方视频没有公开的独立音轨');
  let lastError;
  for (const url of [...new Set(candidates)].slice(0, 2)) {
    try {
      return await importAudioUrl(directory, title, url, { ...options, artist, expectedSeconds: video.duration, officialVideo: videoId });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
