// Keep the configured stdio entry point. Load the full SDK only for legacy deployments.
import { core, localEndpoint } from './native.js';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

let cached;
function settings() {
  try {
    const url = new URL('../config.json', import.meta.url);
    const { mtimeNs, size, ino } = fs.statSync(url,{bigint:true});
    if (cached && cached.mtimeNs === mtimeNs && cached.size === size && cached.ino === ino) return cached.config;
    const raw = fs.readFileSync(url, 'utf8');
    const config = JSON.parse(raw.replace(/^\uFEFF/, '')).snowluma || {};
    cached = {mtimeNs,size,ino,config};
    return config;
  } catch { cached = undefined; return {}; }
}
if (!core?.hostRpc || !localEndpoint(settings().httpUrl ?? 'http://127.0.0.1:3000', 'http:')) {
  await import('./mcp-host-legacy.js');
} else {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    let request, reply;
    try {
      request = JSON.parse(line);
      reply = await core.hostRpc(request, request?.method === 'tools/call' ? settings() : {});
    } catch {
      reply = { jsonrpc: '2.0', id: request?.id ?? null, error: request === undefined
        ? { code: -32700, message: 'Parse error' } : { code: -32603, message: 'Internal error' } };
    }
    if (reply && !process.stdout.write(JSON.stringify(reply) + '\n')) await once(process.stdout, 'drain');
  }
}
