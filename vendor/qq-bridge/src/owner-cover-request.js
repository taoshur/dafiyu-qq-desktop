import path from 'node:path';
import { coverLibraryDirectory, makeDafiyuCover } from './dafiyu-cover.js';
import { gequhaiPlaybackUrl } from './gequhai-browser.js';
import { canonicalSongArtist, findLibraryTrack, listLibraryTracks, musicName, officialSongMatches, preferredSongArtist, resolveFriendSongSource, resolveOwnerSongSource, searchGequhaiVersions } from './music-source.js';
import { resolveCoverFile } from './send-cover-file.js';

const ARTIST_FOLLOWUP_MS = 30 * 60 * 1000;

function gequhaiCoverRequest(text) {
  const match = text.match(/^歌曲海翻唱\s*《([^《》\r\n]{1,80})》\s*《([^《》\r\n]{1,80})》\s+(\d{2,4})秒\s+(https:\/\/\S{1,1000})$/u);
  if (!match) return null;
  const [, rawTitle, rawArtist, seconds, link] = match;
  const title = rawTitle.trim();
  const artist = rawArtist.trim();
  const sourceSeconds = Number(seconds);
  const unsafe = /[\p{Cc}\p{Cf}<>:"/\\|?*]/u;
  if (!title || !artist || unsafe.test(title) || unsafe.test(artist) || sourceSeconds < 45) return null;
  const url = gequhaiPlaybackUrl(link);
  if (!url) return null;
  return { title, artist, sourceUrl: url.href, sourceSeconds, cacheOnly: false };
}

export function ownerCoverDeliveryRequest(text) {
  const input = String(text ?? '').normalize('NFKC').trim()
    .replace(/^大肥鱼[\s,、:]*/u, '').replace(/[。！!？?]+$/u, '');
  const target = '(?:(?:语音|音频|翻唱)?文件|MP3|原文件|原音频)';
  const file = new RegExp(
    `^(?:(?:那|也|再|请|给我|就)*发(?:给我|一份|一个|个|一下)?\\s*${target}(?:给我|过来|来)?|` +
    `(?:那|也|再|请|给我|就)*把\\s*${target}\\s*(?:也|再)?发(?:给我|过来|一下|来)?|` +
    `${target}\\s*(?:也|再)?发(?:给我|过来|来)|` +
    `(?:那|也|再|请|就)*(?:我)?(?:还|也|想)?要(?:一份|一个|个)?\\s*${target}|` +
    `(?:那|也|再|请|就)*(?:给我|来)(?:一份|一个|个)\\s*${target})[吧呀嘛]?$`,
    'iu'
  );
  if (file.test(input)) return 'file';
  return /^(?:那|也|再|请|给我|就)*发(?:给我|一条|个)?\s*(?:QQ\s*)?语音(?:条)?(?:给我|过来)?[吧呀嘛]?$/iu.test(input) ? 'voice' : null;
}

export function ownerCoverArtistRequest(text, pending, now = Date.now()) {
  if (!pending?.title || !Number.isFinite(pending.at) || now - pending.at > ARTIST_FOLLOWUP_MS || pending.at > now) return null;
  const input = String(text ?? '').normalize('NFKC').trim();
  const number = input.match(/^(?:(?:选择|选|第)\s*)?([1-9]\d*)\s*(?:号|个)?[吧呀。！!]*$/u)?.[1];
  const delivery = pending.delivery ? { delivery: pending.delivery } : {};
  if (number) {
    const choice = pending.gequhaiChoices?.[Number(number) - 1];
    return choice ? { title: pending.title, artist: choice.artist, gequhaiPage: choice.url, cacheOnly: false, ...delivery } : null;
  }
  if (pending.gequhaiChoices?.length) {
    const repeatedTitle = input.replace(/^《(.+?)》(?=[啊呀吧哦。！!]*$)/u, '$1');
    if (repeatedTitle === pending.title || repeatedTitle.replace(/[啊呀吧哦。！!]+$/u, '') === pending.title) {
      return { title: pending.title, ...(pending.artist ? { artist: pending.artist } : {}), cacheOnly: false, ...delivery };
    }
  }
  const name = input.match(/^(?:那就?选|选|那就)\s*(.{1,60}?)\s*(?:的(?:版本|那版)?|那版|版)[吧呀。！!]*$/u)?.[1] ??
    input.match(/^(.{1,60}?)\s*(?:是原唱|原唱版)[。！!]*$/u)?.[1];
  const artist = name?.trim();
  if (!artist || !/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .·'’-]{0,59}$/u.test(artist)) return null;
  return { title: pending.title, artist: canonicalSongArtist(pending.title, artist), cacheOnly: false, ...delivery };
}

export function ownerCoverRequest(text) {
  const browserRequest = gequhaiCoverRequest(String(text ?? '').trim());
  if (browserRequest) return browserRequest;
  let input = String(text ?? '').trim().replace(
    /(?:[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0e\ufe0f]\s*)+[。！？!?]*$/u,
    ''
  ).trim();
  input = input.replace(/^(?:@?大肥鱼[\s，,、：:]*)?(?:你)?(?:唱(?:错歌|错)|发(?:错歌|错))了?[\s，,。！!:：]*(?:我)?(?:想听的?是|要听的?是|想听|要听)\s*/u, '唱');
  const namedFile = !ownerCoverDeliveryRequest(input) && input.match(
    /^(?:大肥鱼[，,、：:\s]*)?把\s*(《[^《》\r\n]{1,80}》|[^《》\r\n。！？!?，,；;]{1,80}?)\s*(?:的\s*)?(?:音频文件|翻唱文件|文件|MP3)\s*(?:也|再)?发(?:给我|过来|来)[吧呀嘛]?[。！!？?]*$/iu
  );
  if (namedFile) input = '唱' + namedFile[1].trim();
  const suffix = input.match(/^(.*)[（(]([^()（）]+)[）)][。！!？?]*$/u)
    ?? input.match(/^(.*)[，,]\s*([^，,]+)$/u);
  const delivery = namedFile ? 'file' : suffix ? ownerCoverDeliveryRequest(suffix[2]) : null;
  if (suffix && delivery) input = suffix[1].trim();
  const match = input.match(
    /^(?:大肥鱼[，,、：:\s]*)?(还有|那(?:就)?唱|也唱|再唱|来翻唱|来唱|翻唱|唱|再来一首|来一首|点歌[：:\s]*|(?:我)?(?:还)?想听(?:你唱)?)\s*(?:(?:一|这)首\s*)?(《[^《》\r\n]{1,80}》(?:\s+[-–—]\s+[^\r\n。！？!?，,；;]{1,60})?|[^\r\n。！？!?，,；;]{1,80})([。！？!?]*)$/u
  );
  if (!match) return null;
  const [, verb, name, ending] = match;
  const raw = name.trim();
  const quoted = raw.match(/^《([^《》]+)》(?!》)(?:\s+[-–—]\s+(.+))?$/u);
  const prefixed = raw.match(/^([^《》]{1,60}?)\s*的\s*《([^《》]{1,80})》$/u);
  const title = (quoted?.[1] ?? prefixed?.[2] ?? raw).trim();
  const artist = (quoted?.[2] ?? prefixed?.[1])?.trim();
  const unsafe = /[《》<>:"/\\|?*]/u;
  if (!title || unsafe.test(title) || (artist && unsafe.test(artist))) return null;
  const cacheOnly = Boolean(namedFile) || verb === '还有';
  if (cacheOnly && /[？?]/u.test(ending)) return null;
  if (!quoted && !prefixed && /^歌$|^(?:你(?:说|讲|的|唱歌|怎么|念)|听你|得|的|过|一下|一段|一首|这首|那首|什么|看看|个故事|一个故事)|(?:语音|唱一首)$/u.test(title)) return null;
  const loose = !quoted && !prefixed && !preferredSongArtist(title) &&
    raw.match(/^([\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .·'’&()\-]{1,59}?)\s*的\s*(\S.*)$/u);
  const artistTitle = loose ? { title: loose[2].trim(), artist: canonicalSongArtist(loose[2].trim(), loose[1].trim()) } : null;
  return { title, cacheOnly, ...(artist ? { artist } : {}), ...(artistTitle ? { artistTitle } : {}),
    ...(delivery ? { delivery } : {}), ...(namedFile ? { reuseLastCover: true } : {}) };
}

export function sharedCoverRequest(text) {
  const addressed = String(text ?? '').trim()
    .replace(/^@?大肥鱼[\s,，、:：]*/u, '')
    .replace(/^(?:不行|那(?:就)?|好(?:呀|吧)?)[\s,，、:：]+/u, '')
    .replace(/^请\s*/u, '');
  const input = addressed.replace(/^(?:你)?(?:可以|能不能|能|给我|帮我|麻烦你)\s*(?=翻唱|唱)/u, '');
  if (/^(?:我)?想听(?:听)?你(?:对|觉得|怎么看|聊|讲|说)/u.test(input)) return null;
  if (/^(?:你)?(?:都会|会|能)?唱(?:什么|哪些|啥)歌[吗呀？?！!。]*$|^(?:你)?会唱歌[吗？?]+$|^(?:点歌|翻唱)[呀？?！!。]*$/u.test(input)) {
    return { type: 'list' };
  }
  if (/^(?:再)?来一首[吧呀？?！!。]*$|^(?:(?:我)?想听(?:听)?你|你|随便|那就)?(?:再|也)?(?:翻唱|唱)(?:歌|一首(?:歌)?|首歌|个歌|一个|一段|一下)[吗嘛呗吧呀？?！!。]*$/u.test(input)) {
    return { type: 'any' };
  }
  if (/^(?:你的歌呢|歌呢|唱好了没|唱好了吗|唱完了吗)[呀？?！!。]*$|^(?:(?:我)?想听你唱的歌[呀啊]?[，,]\s*)?(?:你)?(?:怎么|咋)(?:还)?没发(?:歌|过来|给我)?[呀啊？?！!。]*$/u.test(input)) return { type: 'status' };
  const command = input
    .replace(/^(?:点一首|(?:我)?想听你翻唱)\s*/u, '点歌 ')
    .replace(/^(翻唱|唱)(?:一下|一个|个|首)\s*/u, '$1')
    .replace(/(》)(?:吗|嘛|呗|吧|听听)[？?！!。]*$/u, '$1');
  const request = ownerCoverRequest(addressed !== input && !command.includes('》')
    ? command.replace(/吗[？?。！!]*$/u, '') : command);
  if (!request || request.cacheOnly) return null;
  return request.sourceUrl ? { type: 'list' } : { ...request, type: 'cover' };
}

export function sharedCoverChoice(text, choices) {
  if (!choices?.length) return null;
  const input = String(text ?? '').normalize('NFKC').trim()
    .replace(/^@?大肥鱼[\s,，、:：]*/u, '').replace(/[。！!？?]+$/u, '').trim();
  const number = input.match(/^(?:(?:选择|选|第)\s*)?([1-9]\d?)(?:\s*(?:号|首|个))?$/u)?.[1];
  const title = (number ? choices[Number(number) - 1]
    : choices.find(choice => musicName(choice) === musicName(input))) || null;
  return title ? { type: 'cover', title } : null;
}

export async function sharedCoverSuggestions(root) {
  const tracks = await listLibraryTracks(path.join(root, 'audio'), { songsOnly: true });
  return [...new Set(tracks.map(({ stem }) => stem.split(/\s*[-–—]\s*/u)[0].trim()).filter(Boolean))].slice(0, 5);
}

export async function findSharedCoverSource(root, request) {
  const library = path.join(root, 'audio');
  const options = { songsOnly: true };
  const { title, artist, artistTitle } = request;
  const source = await findLibraryTrack(library, title, artist, options);
  if (source) return { title, source };
  if (!artistTitle) return null;
  const splitSource = await findLibraryTrack(library, artistTitle.title, artistTitle.artist, options);
  return splitSource ? { source: splitSource, title: artistTitle.title } : null;
}

export async function prepareSharedCover(root, selection, singing, limits, { cacheOnly = false } = {}) {
  const { source, title } = selection;
  const render = await makeDafiyuCover(root, source, singing, limits, { title, cacheOnly });
  if (!render) return null;
  const cover = await resolveCoverFile(path.dirname(render.output), render.name, title, limits);
  return { ...cover, title };
}

export async function isAllowedAiVoiceAsset(root, file, { title, label } = {}) {
  const name = path.basename(file);
  if (/^sing-/iu.test(name)) {
    // qq_sing supplies the selected title. The ordinary voice tool only supplies a label.
    return /^sing-dafiyu-[a-f0-9]{20}\.mp3$/u.test(name) &&
      label === '大肥鱼翻唱' && typeof title === 'string' && Boolean(title.trim());
  }
  const library = path.join(root, 'audio');
  if (path.relative(library, path.dirname(file)) !== '') return true;
  const tracks = await listLibraryTracks(library, { songsOnly: true });
  return !tracks.some(track => track.name.toLowerCase() === name.toLowerCase());
}

export function resolveOwnerCoverTitle(root, request, singing) {
  return resolveCoverTitle(root, request, singing, 'owner');
}

async function resolveCoverTitle(root, request, singing, scope) {
  if (!request.artistTitle) return request;
  const { artistTitle, ...whole } = request;
  const library = path.join(root, 'audio');
  const privateLibrary = coverLibraryDirectory(root, scope);
  const [wholeShared, wholePrivate, wholeOfficial] = await Promise.all([
    findLibraryTrack(library, whole.title),
    findLibraryTrack(privateLibrary, whole.title),
    officialSongMatches(root, whole.title),
  ]);
  if (wholeShared || wholePrivate || wholeOfficial.length) return whole;

  const { title, artist } = artistTitle;
  const [qualifiedShared, qualifiedPrivate, qualifiedOfficial] = await Promise.all([
    findLibraryTrack(library, title, artist),
    findLibraryTrack(privateLibrary, title, artist),
    officialSongMatches(root, title, artist),
  ]);
  if (qualifiedShared || qualifiedPrivate || qualifiedOfficial.length) return { ...whole, title, artist };
  if (whole.cacheOnly || singing.onlineMusic !== true) return whole;

  // A bare 的 may be part of the title. Use a split only when the catalog confirms it.
  const [unsplit, split] = await Promise.allSettled([
    searchGequhaiVersions(whole.title),
    searchGequhaiVersions(title, artist),
  ]);
  if (unsplit.status === 'fulfilled' && !unsplit.value.length && split.status === 'fulfilled' && split.value.length) {
    return { ...whole, title, artist };
  }
  return whole;
}

export async function prepareFriendCover(root, request, singing, limits, { loadBrowserPlayback } = {}) {
  const { title, artist, gequhaiPage } = await resolveCoverTitle(root, request, singing, 'friend');
  let selection;
  try {
    selection = await resolveFriendSongSource(root, title, singing, limits, { artist, gequhaiPage, loadBrowserPlayback });
  } catch (error) {
    error.coverTitle = title;
    throw error;
  }
  const render = await makeDafiyuCover(root, selection.source, singing, limits, { title, library: 'friend' });
  return { ...await resolveCoverFile(path.dirname(render.output), render.name, title, limits), title };
}

async function findPreparedSource(root, title, artist) {
  const directory = path.join(root, 'state', 'owner-songs');
  const selected = await officialSongMatches(root, title, artist);
  if (selected.length > 1) return null;
  const source = await findLibraryTrack(directory, selected[0]?.title || title, selected[0]?.artist || artist);
  return source ? { source, privateSource: true } : null;
}

export async function prepareOwnerCover(root, { title, artist, cacheOnly, sourceUrl, sourceSeconds, gequhaiPage }, singing, limits, { loadBrowserPlayback } = {}) {
  artist = preferredSongArtist(title, artist);
  const local = !sourceUrl && !gequhaiPage && await findLibraryTrack(path.join(root, 'audio'), title, artist);
  const selected = sourceUrl
    ? await resolveOwnerSongSource(root, title, singing, { ...limits, minimumSeconds: 45, expectedSeconds: sourceSeconds }, { artist, sourceUrl })
    : local ? { source: local } : cacheOnly ? await findPreparedSource(root, title, artist)
    : await resolveOwnerSongSource(root, title, singing, limits, { artist, gequhaiPage, loadBrowserPlayback });
  if (!selected) return null;
  const render = await makeDafiyuCover(root, selected.source, singing, limits, { title, privateSource: selected.privateSource, cacheOnly });
  if (!render) return null;
  const cover = await resolveCoverFile(path.dirname(render.output), render.name, title, limits);
  return { ...cover, title, imported: selected.imported, cached: render.cached };
}
