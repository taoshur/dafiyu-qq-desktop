import fs from 'node:fs/promises';
import path from 'node:path';
import { inspectAudio, sanitizeUploadName } from './voice-core.js';

export function coverFilename(title) {
  const song = String(title ?? '').replace(/[\\/\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 64).replace(/[. ]+$/, '');
  return sanitizeUploadName(`${song || '翻唱'}-大肥鱼.mp3`);
}

export async function resolveCoverFile(directory, filename, title, limits) {
  if (typeof filename !== 'string' || !/^sing-dafiyu-[a-f0-9]{20}\.mp3$/.test(filename)) {
    throw new Error('只能以文件发送大肥鱼已生成的翻唱成品');
  }
  const library = await fs.realpath(directory);
  let file;
  try {
    file = await fs.realpath(path.join(library, filename));
  } catch {
    throw new Error('语音库里找不到这首翻唱');
  }
  if (path.dirname(file) !== library || path.basename(file) !== filename) {
    throw new Error('翻唱成品必须在语音库内');
  }
  const info = await inspectAudio(file, limits);
  if (!info.ok || info.codec !== 'mp3' || !(info.duration > 0)) {
    throw new Error(info.error || '无法读取这份 MP3 翻唱成品');
  }
  return { file, name: coverFilename(title), info };
}

export async function uploadCoverFile(key, cover, gateway) {
  const [kind, id] = key.split(':');
  const action = kind === 'group' ? 'upload_group_file' : 'upload_private_file';
  const destination = kind === 'group' ? { group_id: Number(id) } : { user_id: Number(id) };
  const httpUrl = String(gateway?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const res = await fetch(`${httpUrl}/${action}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(gateway?.accessToken ? { authorization: `Bearer ${gateway.accessToken}` } : {})
    },
    body: JSON.stringify({ ...destination, file: cover.file, name: cover.name }),
    signal: AbortSignal.timeout(90000)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
    throw new Error(`QQ 音频文件发送失败（${body.retcode ?? res.status}），可明确要求使用语音条重试`);
  }
  return { messageId: body.data?.message_id ?? null, fileId: body.data?.file_id ?? null };
}
