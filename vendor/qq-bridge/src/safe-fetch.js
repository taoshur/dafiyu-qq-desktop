import zlib from 'node:zlib';
// 只读 HTTP(S) 安全抓取工具：供 qq-bridge / MCP 共用。
// 设计目标与 mcp-web-search-safe 一致：
// - 仅 http/https
// - 禁止 localhost / .local / 私有 IP / 环回 / 链路本地 / CGNAT 等内网地址
// - 域名先 DNS 解析并检查全部解析结果，避免 DNS rebinding
// - 手动跟随重定向，每一跳重新校验
// - 响应体限量读取，每次请求有包含响应体的总时限
import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { StringDecoder } from 'node:string_decoder';

const dnsLookup = dns.promises.lookup;

// 本机代理（Clash/Surge 等）的 fake-ip 模式会把所有域名解析到 198.18.0.0/15。
// 这既不是内网也不是真实地址，但会让下面的 SSRF 校验把所有外网抓取都拒掉
// （症状：表情包、QQ 图片、web_fetch 全部报「解析到内网/本机地址」）。
// 检测到「全部解析结果都是 fake-ip」时，改用公共 DNS 重新解析，拿到真实地址后
// 仍然走原来的校验；校验规则本身不放松。
const PUBLIC_DNS_SERVERS = ['223.5.5.5', '119.29.29.29'];

function isFakeIp(address) {
  const parts = String(address || '').split('.').map(Number);
  return parts.length === 4 && parts[0] === 198 && (parts[1] === 18 || parts[1] === 19);
}

async function resolveWithPublicDns(hostname) {
  const resolver = new dns.promises.Resolver();
  resolver.setServers(PUBLIC_DNS_SERVERS);
  const addresses = await withTimeout(
    resolver.resolve4(hostname),
    5000,
    `公共 DNS 解析 ${hostname}`
  );
  return addresses.map((address) => ({ address, family: 4 }));
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`操作超时(${ms}ms)：${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function ipv4FromLast32(lower) {
  const parts = String(lower || '').split(':');
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1];
  const secondLast = parts[parts.length - 2];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(last)) return last;
  if (/^[0-9a-f]{1,4}$/.test(secondLast) && /^[0-9a-f]{1,4}$/.test(last)) {
    const num = (parseInt(secondLast, 16) << 16) + parseInt(last, 16);
    return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
  }
  return null;
}

function parseEmbeddedIpv4(h) {
  const lower = String(h || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower.includes(':')) return null;
  const dotted = lower.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const m = lower.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (m) {
    const num = (parseInt(m[1], 16) << 16) + parseInt(m[2], 16);
    return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
  }
  // 兼容 ::ffff:0:7f00:1、::ffff:0:c0a8:101、::c0a8:101 等非规范 IPv4-mapped/compatible 写法。
  if (lower.startsWith('::ffff:') || lower.startsWith('::')) {
    const embedded = ipv4FromLast32(lower);
    if (embedded) return embedded;
  }
  // NAT64 前缀（64:ff9b::/96 与 64:ff9b:1::/48）内嵌 IPv4，例如 64:ff9b::c0a8:101 -> 192.168.1.1
  if (lower.startsWith('64:ff9b')) {
    const embedded = ipv4FromLast32(lower);
    if (embedded) return embedded;
  }
  const nat64 = lower.match(/^64:ff9b:(?:::)?(?:([0-9a-f]{1,4}):([0-9a-f]{1,4})|(\d+\.\d+\.\d+\.\d+))$/i);
  if (nat64) {
    if (nat64[3]) return nat64[3];
    const num = (parseInt(nat64[1], 16) << 16) + parseInt(nat64[2], 16);
    return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
  }
  return null;
}

export function isPrivateIp(ip) {
  let h = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '');
  const family = net.isIP(h);
  // DNS 返回值也必须是有效 IP；不能把非法地址当成公网地址。
  if (!family || h.includes('%')) return true;
  if (family === 6) h = new URL(`http://[${h}]/`).hostname.slice(1, -1);

  if (net.isIP(h) === 4) {
    const parts = h.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] === 198 && parts[1] >= 18 && parts[1] <= 19) return true;
    if (parts[0] === 192 && parts[1] === 0 && parts[2] === 0) return true;
    if (parts[0] >= 224) return true;
    return false;
  }

  if (net.isIP(h) === 6) {
    if (h === '::' || h === '::1') return true;
    if (h.startsWith('fc') || h.startsWith('fd')) return true;
    if (/^fe[89ab]/.test(h)) return true;
    if (h.startsWith('fec') || h.startsWith('fed') || h.startsWith('fee') || h.startsWith('fef')) return true;
    // 本地 NAT64 前缀的 IPv4 位布局不等同 /96；整个本地前缀均不可供公网抓取。
    if (h.startsWith('64:ff9b:1:')) return true;
    const embedded = parseEmbeddedIpv4(h);
    if (embedded) return isPrivateIp(embedded);
    if (h.startsWith('2001:db8')) return true;
    if (h.startsWith('2001:2:') || h.startsWith('2001:10:') || h.startsWith('2001:20:')) return true;
    const sixth4 = h.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/i);
    if (sixth4) {
      const num = (parseInt(sixth4[1], 16) << 16) + parseInt(sixth4[2], 16);
      const ipv4 = `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
      if (isPrivateIp(ipv4)) return true;
    }
    if (h.startsWith('ff')) return true;
    return false;
  }

  return true;
}

/**
 * 把校验过的地址排成「尝试顺序」。
 *
 * 为什么不能只取第一个：DNS 返回顺序是**轮转/不确定**的，而本机常常只有 IPv4 出口。
 * QQ 的表情 CDN（gxh.vip.qq.com / p.qpic.cn / multimedia.nt.qq.com.cn）和
 * raw.githubusercontent.com 都同时有 AAAA/A 记录 —— 抢到第一个 AAAA 的那次请求会一路
 * 连到 20 秒超时，其余请求正常，于是表现为「**部分**表情包/图片/网页时好时坏」。
 * 这里优先 IPv4，并把两个族交替排布：v4 全部不可用时还能试 v6（v6-only 主机同理）。
 * @param {{address: string, family: number}[]} addresses
 * @returns {string[]} 地址字符串（已按尝试顺序排列）
 */
function orderAddresses(addresses) {
  const v4 = addresses.filter((item) => Number(item?.family) === 4).map((item) => item.address);
  const v6 = addresses.filter((item) => Number(item?.family) === 6).map((item) => item.address);
  const ordered = [];
  const max = Math.max(v4.length, v6.length);
  for (let i = 0; i < max; i += 1) {
    if (v4[i]) ordered.push(v4[i]);
    if (v6[i]) ordered.push(v6[i]);
  }
  return ordered;
}

/** 解析主机名并校验**全部**解析结果，返回可尝试的地址列表（IPv4 优先）。 */
export async function resolveSafeAddresses(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) throw new Error('主机名为空');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) {
    throw new Error('禁止访问内网/本机地址');
  }
  if (net.isIP(h)) {
    if (isPrivateIp(h)) throw new Error('禁止访问内网/本机地址');
    return [h];
  }
  let addresses;
  try {
    addresses = await withTimeout(dnsLookup(h, { all: true, verbatim: true }), 5000, `DNS 解析 ${h}`);
  } catch (error) {
    throw new Error(`域名解析失败：${error?.message ?? error}`);
  }
  if (!addresses.length) throw new Error('域名没有解析结果');
  // fake-ip 代理环境：全部命中 198.18/15 时，用公共 DNS 重新解析一次。
  // 代理 fake-ip：公共 DNS 已证明该域名解析到公网地址后，fake-ip 条目只作为
  // 「走代理直连」的兜底地址，**不再**参与下面的内网校验 —— 它们是我方代理合成的
  // 假地址（198.18/15），永远过不了 isPrivateIp。曾经把它们一起送进校验，结果是把
  // 所有外网抓取整批判死（2026-10-23 线上：表情/图片全部「域名解析到内网/本机地址，已阻止」）。
  // 安全边界不放松：真实 IP 由公共 DNS 给出，并逐个过 isPrivateIp。
  let proxyFakeAddresses = [];
  if (addresses.every((item) => isFakeIp(item?.address))) {
    try {
      const real = await resolveWithPublicDns(h);
      // 真实 IP 直连在当前网络（走代理）下会超时；把 fake-IP 地址保留在末尾兜底。
      // 域名已通过公共 DNS 证明是公网地址，走代理连同一个 Host 不降低安全性。
      if (real.length) {
        proxyFakeAddresses = addresses.filter((item) => isFakeIp(item?.address));
        addresses = [...real, ...proxyFakeAddresses];
      }
    } catch {
      // 公共 DNS 不可用时保持原结果，让下面的校验给出明确错误。
    }
  }
  const proxyFakeSet = new Set(proxyFakeAddresses.map((item) => String(item.address)));
  for (const { address } of addresses) {
    if (proxyFakeSet.has(String(address))) continue;
    if (isPrivateIp(address)) {
      throw new Error('域名解析到内网/本机地址，已阻止');
    }
  }
  const ordered = orderAddresses(addresses);
  return ordered.length ? ordered : [addresses[0].address];
}

export async function resolveSafeHost(hostname) {
  const [first] = await resolveSafeAddresses(hostname);
  return first;
}

export async function validateFetchUrl(raw, options = {}) {
  let url;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new Error('URL 无效');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('仅允许 http/https');
  if (options.httpsOnly && url.protocol !== 'https:') throw new Error('此下载只允许 HTTPS');
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (options.allowPorts && !options.allowPorts.includes(port)) throw new Error('此下载不允许该端口');
  if (url.username || url.password) throw new Error('URL 不能包含凭据');
  const addresses = await resolveSafeAddresses(url.hostname);
  return { url, ip: addresses[0], addresses };
}

const REQUEST_TIMEOUT_MS = 20000;
// 多地址时的单次尝试预算：够一次 TCP+TLS+首字节，又不至于让「第一个地址是坏的 IPv6」
// 把整个 20 秒总预算耗光。
const ATTEMPT_TIMEOUT_MS = 8000;
const MAX_ADDRESS_ATTEMPTS = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function validateLimit(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} 必须为正整数`);
}

// 可选追加请求头只允许「名字安全、值无换行」的普通头部：
// 拒绝 host / 凭据类头部，防止调用方覆盖 Host 或偷偷带上 Cookie/Authorization。
const FORBIDDEN_EXTRA_HEADERS = new Set([
  'host', 'cookie', 'authorization', 'proxy-authorization',
  'content-length', 'transfer-encoding', 'connection'
]);

export function sanitizeExtraHeaders(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const [rawName, rawValue] of Object.entries(input)) {
    const name = String(rawName ?? '').trim().toLowerCase();
    if (!/^[a-z0-9-]{1,64}$/.test(name)) continue;
    if (FORBIDDEN_EXTRA_HEADERS.has(name)) continue;
    const value = String(rawValue ?? '').replace(/[\r\n\u0000]/g, '').trim().slice(0, 1024);
    if (!value) continue;
    out[name] = value;
  }
  return out;
}

// QQ 的多媒体/表情 CDN（multimedia.nt.qq.com.cn / gxh.vip.qq.com 等）在裸请求下会 403，
// 补一个来源页才给流；只对 QQ 域名生效，其它站点一律不带 Referer（不泄露来源页）。
function defaultRefererFor(url) {
  const host = String(url?.hostname || '').toLowerCase();
  if (host === 'qq.com' || host.endsWith('.qq.com')) return 'https://qun.qq.com/';
  return '';
}

function buildRequestHeaders(url, extraHeaders) {
  const headers = sanitizeExtraHeaders(extraHeaders);
  const referer = defaultRefererFor(url);
  if (referer && !headers.referer) headers.referer = referer;
  return Object.keys(headers).length ? headers : null;
}

/**
 * 用**一个**已校验的地址发起一次尝试，保留原始 Host/SNI（禁止重新解析 DNS）。
 * 返回 `{ok:true,result}` 或 `{ok:false,error,retryable}`；retryable 只标记网络层失败
 * （连接失败/超时/正文中断），大小与图片签名等策略性拒绝不重试。
 */
function attemptOnce(url, address, limit, binary, budgetMs, extraHeaders) {
  return new Promise((resolve) => {
    let settled = false;
    let req;
    let response;
    const settle = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const fail = (error, retryable) => settle({ ok: false, error, retryable: retryable === true });
    const done = (result) => settle({ ok: true, result });
    const timer = setTimeout(() => {
      const error = new Error(`请求超时：${url.hostname}`);
      fail(error, true);
      req?.destroy(error);
      response?.destroy();
    }, budgetMs);
    const mod = url.protocol === 'https:' ? https : http;
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    try {
      req = mod.request({
        hostname: address,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: 'GET',
        headers: {
          host: url.host,
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
          accept: binary ? 'image/*,*/*;q=0.8' : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'zh-CN,zh;q=0.9',
          // 调用方补充头（已消毒）；放在最后但 Host/凭据类名字已被 sanitizeExtraHeaders 挡掉。
          ...(extraHeaders || {}),
        },
        servername: url.protocol === 'https:' && !net.isIP(hostname) ? hostname : undefined,
        rejectUnauthorized: url.protocol === 'https:',
        timeout: budgetMs,
      }, (res) => {
        response = res;
        res.on('error', (error) => fail(error, true));
        res.on('aborted', () => fail(new Error('响应体读取中断'), true));
        res.on('close', () => {
          if (!res.complete) fail(new Error('响应体读取中断'), true);
        });
        if (settled) { res.destroy(); return; }
        const statusCode = res.statusCode || 0;
        if (REDIRECT_STATUSES.has(statusCode)) {
          done({ statusCode, redirect: String(res.headers.location || '') });
          // 不下载重定向正文：攻击者可以发送无限正文消耗连接和带宽。
          res.destroy();
          return;
        }
        const chunks = [];
        const decoder = binary ? null : new StringDecoder('utf8');
        let size = 0;
        const appendText = (text) => {
          const points = Array.from(text);
          const remaining = limit - size;
          chunks.push(points.slice(0, remaining).join(''));
          size += Math.min(points.length, remaining);
          if (size >= limit) {
            done({ statusCode, body: chunks.join(''), truncated: true });
            res.destroy();
          }
        };
        res.on('data', (chunk) => {
          if (settled) return;
          if (!binary) { appendText(decoder.write(chunk)); return; }
          size += chunk.length;
          if (size > limit) {
            fail(new Error(`图片超过大小限制（${limit} 字节）`), false);
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          if (binary) done({ statusCode, buffer: Buffer.concat(chunks), contentType: String(res.headers['content-type'] || ''), contentRange: res.headers['content-range'] });
          else {
            appendText(decoder.end());
            done({ statusCode, body: chunks.join(''), truncated: false });
          }
        });
      });
      req.on('timeout', () => {
        const error = new Error(`请求超时：${url.hostname}`);
        fail(error, true);
        req.destroy(error);
        response?.destroy();
      });
      req.on('error', (error) => fail(error, true));
      req.end();
    } catch (error) {
      fail(error, true);
      req?.destroy();
    }
  });
}

/**
 * 依次尝试已校验的地址（IPv4 优先，见 orderAddresses）。
 *
 * 单地址时沿用原来的「整个 20 秒总预算」，多地址时才启用单次尝试预算与失败切换：
 * 这样「只有一个地址、对方慢慢滴流」仍然会等满总时限（由总 deadline 兜底），
 * 而「第一个地址是坏的 IPv6」不会再白等 20 秒。
 * 所有地址都失败时抛最后一个错误（保留原始错误文案，便于日志排查）。
 */
async function requestOnce(url, addresses, limit, binary = false, extraHeaders = null, timeoutMs = 0) {
  const list = (Array.isArray(addresses) ? addresses : [addresses]).filter(Boolean);
  if (!list.length) throw new Error(`没有可用地址：${url.hostname}`);
  // 允许调用方给单个 URL 更短的预算（备用 CDN 经常快速返回 404，没必要等满 10s）。
  const totalBudget = binary === 'audio' ? 60000
    : Number(timeoutMs) > 0 ? Math.min(Number(timeoutMs), REQUEST_TIMEOUT_MS) : REQUEST_TIMEOUT_MS;
  const deadline = Date.now() + totalBudget;
  let lastError = null;
  const attempts = Math.min(list.length, MAX_ADDRESS_ATTEMPTS);
  for (let i = 0; i < attempts; i += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 250) break;
    const budget = list.length === 1
      ? totalBudget
      : Math.min(binary === 'audio' ? 25000 : binary === 'face' ? 1200 : ATTEMPT_TIMEOUT_MS, remaining);
    const outcome = await attemptOnce(url, list[i], limit, binary, budget, extraHeaders);
    if (outcome.ok) return outcome.result;
    lastError = outcome.error;
    if (!outcome.retryable) throw outcome.error;
    if (i < attempts - 1) {
      // 换地址重试：只换连接目标，Host/SNI/路径全部不变（同一个站点）。
      continue;
    }
  }
  if (lastError && attempts > 1) {
    lastError.message = `${lastError.message}（已尝试 ${attempts} 个地址）`;
  }
  throw lastError ?? new Error(`请求失败：${url.hostname}`);
}

export async function safeFetch(urlString, maxChars = 50000, options = {}) {
  validateLimit(maxChars, 'maxChars');
  const MAX_REDIRECTS = 5;
  let { url, addresses } = await validateFetchUrl(urlString, options);
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const result = await requestOnce(url, addresses, maxChars, false, sanitizeExtraHeaders({
      'user-agent': options.userAgent,
      accept: options.accept
    }));
    if ([301, 302, 303, 307, 308].includes(result.statusCode)) {
      if (!result.redirect) throw new Error(`重定向缺少 Location: ${result.statusCode}`);
      const next = new URL(result.redirect, url).toString();
      ({ url, addresses } = await validateFetchUrl(next, options));
      continue;
    }
    const body = result.body || '';
    return {
      url: url.toString(),
      statusCode: result.statusCode,
      truncated: result.truncated,
      body,
    };
  }
  throw new Error('重定向次数过多，已停止');
}

/** 仅接受 DSH 支持的四种图片格式：PNG/JPEG/GIF/WebP。 */
export function looksLikeImageBuffer(buf) {
  if (!buf || buf.length < 12) return false;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') return true;
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return true;
  return false;
}

/**
 * QQ 的系统小黄脸（face 段）在 CDN 上是一个 zip，里面装着一张 png（如 `178/png/178.png`），
 * 所以直接当图片校验必然失败。这里做一个最小 ZIP 读取：只认第一个图片条目，
 * 支持 stored(0) 和 deflate(8)，返回图片 Buffer；不是 zip 或里面没有图片就返回 null。
 */
export function unzipSingleImage(buf, maxBytes = 2 * 1024 * 1024) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) return null;
  if (!buf || buf.length < 30) return null;
  if (!(buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 3 || buf[2] === 5) && (buf[3] === 4 || buf[3] === 6))) return null;
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > Math.max(0, buf.length - 70000); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const IMAGE_EXT = /\.(png|gif|webp|jpe?g)$/i;
  for (let i = 0; i < count && off + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(off) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const size = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    off += 46 + nameLen + extraLen + commentLen;
    if (!IMAGE_EXT.test(name)) continue;
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) return null;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (size > maxBytes || dataStart + compSize > buf.length) return null;
    const data = buf.subarray(dataStart, dataStart + compSize);
    if (method === 0) return data.length === size ? data : null;
    if (method === 8) {
      try {
        const image = zlib.inflateRawSync(data, { maxOutputLength: maxBytes });
        return image.length === size ? image : null;
      } catch { return null; }
    }
    return null;
  }
  return null;
}

function isSystemFace(url) {
  return url.origin === 'https://wa.qq.com' &&
    /^\/qgif-web-permanent\/sysemoji\/v1\/singleres\/\d+_base_\d+\.zip$/.test(url.pathname);
}

async function fetchBinary(urlString, maxBytes, options, kind) {
  validateLimit(maxBytes, 'maxBytes');
  const MAX_REDIRECTS = 5;
  // A missing face can fall back to its label. Share a short deadline across DNS,
  // redirects and retries so a small emoji cannot hold up the entire turn.
  const face = kind === 'face';
  const end = Date.now() + Math.min(4500, Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 4500);
  const remaining = () => {
    const ms = end - Date.now();
    if (ms <= 0) throw new Error('系统表情下载超时');
    return ms;
  };
  const validate = raw => {
    if (!face) return validateFetchUrl(raw, options);
    const ms = remaining();
    return withTimeout(validateFetchUrl(raw, options), ms, '系统表情解析');
  };
  let { url, addresses } = await validate(urlString);
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const headers = kind === 'audio'
      ? sanitizeExtraHeaders({ accept: options.accept, 'user-agent': options.userAgent,
        range: options.fullRange ? 'bytes=0-' : undefined, referer: options.referer })
      : buildRequestHeaders(url, options.headers);
    const result = await requestOnce(url, addresses, maxBytes, kind, headers, face ? remaining() : options.timeoutMs);
    if ([301, 302, 303, 307, 308].includes(result.statusCode)) {
      if (!result.redirect) throw new Error(`重定向缺少 Location: ${result.statusCode}`);
      const next = new URL(result.redirect, url).toString();
      ({ url, addresses } = await validate(next));
      continue;
    }
    if (result.statusCode < 200 || result.statusCode >= 300) {
      // 把状态码/类型/字节数挂到错误上，调用方才能记出可定位的诊断日志。
      const error = new Error(`${kind === 'audio' ? '音频' : '图片'}抓取失败：HTTP ${result.statusCode}`);
      error.statusCode = result.statusCode;
      error.contentType = result.contentType || '';
      error.bytes = result.buffer ? result.buffer.length : 0;
      throw error;
    }
    if (kind === 'audio' && result.statusCode === 206 &&
        result.contentRange !== `bytes 0-${result.buffer.length - 1}/${result.buffer.length}`) {
      throw new Error('音源只返回了部分字节');
    }
    if (face && isSystemFace(url) && !looksLikeImageBuffer(result.buffer)) {
      const image = unzipSingleImage(result.buffer, Math.min(maxBytes, 2 * 1024 * 1024));
      if (looksLikeImageBuffer(image)) {
        result.buffer = image;
        result.contentType = { 137: 'image/png', 255: 'image/jpeg', 71: 'image/gif', 82: 'image/webp' }[image[0]];
      }
    }
    if (kind !== 'audio' && !looksLikeImageBuffer(result.buffer)) {
      const error = new Error(`抓取内容不是有效图片（PNG/JPEG/GIF/WebP）`);
      error.statusCode = result.statusCode;
      error.contentType = result.contentType || '';
      error.bytes = result.buffer ? result.buffer.length : 0;
      throw error;
    }
    return { url: url.toString(), statusCode: result.statusCode, contentType: result.contentType || '', buffer: result.buffer };
  }
  throw new Error('重定向次数过多，已停止');
}

/** 抓取图片字节并验证图片签名。 */
export function safeFetchBuffer(urlString, maxBytes = 8 * 1024 * 1024, options = {}) {
  const url = URL.parse(urlString);
  if (url && isSystemFace(url)) {
    return fetchBinary(url.href, maxBytes, { ...options, httpsOnly: true }, 'face');
  }
  return fetchBinary(urlString, maxBytes, options, true);
}

/** 媒体容器及实际时长在入库前由音频探测验证。 */
export function safeFetchAudio(urlString, maxBytes, options = {}) {
  return fetchBinary(urlString, maxBytes, { ...options, httpsOnly: true, allowPorts: [443] }, 'audio');
}
