#!/usr/bin/env node
/**
 * tools/contacts-http.mjs — 读取抖音互关好友（HTTP，不启动浏览器）
 *
 * 复用 DOUYIN_HOME/douyin_cookie.txt，调用桌面 IM 的 familiar/list。
 * 只读；不会发送消息。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const out = (value) => {
  console.log(JSON.stringify(value, null, 1))
  process.exitCode = value.ok ? 0 : 1
}

const checkSession = process.argv.includes('--check-session')
const HOME = process.env.DOUYIN_HOME || ''
const cookie = (() => {
  try {
    return readFileSync(checkSession ? 0 : join(HOME, 'douyin_cookie.txt'), 'utf8').replace(/^\uFEFF/, '').trim()
  } catch { return '' }
})()
if (!/(^|;)\s*(?:sessionid|sessionid_ss)=[^;\s]+/.test(cookie)) {
  out({ ok: false, state: 'missing', error: '还没有可用的登录凭据' })
  process.exit()
}

function readFailure(error, state = 'unverified') {
  out({ ok: false, state, error })
}

const PAGE_SIZE = 50
const MAX_PAGES = 10
const all = []
const seen = new Set()
let cursor = 0
let total = 0
let pages = 0

for (let page = 0; page < MAX_PAGES; page += 1) {
  const params = new URLSearchParams({
    version_code: '21.6.0',
    cursor: String(cursor),
    vcd_count: '0',
    hotsoon_has_more: '0',
    only_total: checkSession ? '1' : '0',
    count: checkSession ? '1' : String(PAGE_SIZE),
    order_by: '1',
    need_all_friend: '1',
    recommend_type: '22',
    device_platform: 'webapp',
    aid: '6383',
    iid: '0',
    device_id: '0'
  })
  let response
  try {
    response = await fetch(`https://imdesktop.douyin.com/aweme/v1/web/familiar/list/?${params}`, {
      headers: {
        cookie,
        Accept: 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36'
      },
      redirect: 'error',
      signal: AbortSignal.timeout(checkSession ? 6000 : 15000)
    })
  } catch (error) {
    readFailure(`联系人请求失败：${error.message}`)
    break
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    readFailure(`联系人接口 HTTP ${response.status}`, response.status === 401 ? 'expired' : 'unverified')
    break
  }
  let body
  try { body = await response.json() } catch { readFailure('联系人接口不是 JSON'); break }
  if (body?.status_code !== 0 && body?.status_code !== '0') {
    const message = String(body?.status_msg || `status_code=${body?.status_code}`)
    const expired = /未登录|请(?:先|重新)?登录|登录(?:状态)?(?:已)?(?:过期|失效)|not logged in|login required|session expired/i.test(message)
    readFailure(message, expired ? 'expired' : 'unverified')
    break
  }
  if (checkSession) {
    const hasTotal = body.total != null && String(body.total).trim() !== '' && Number.isFinite(Number(body.total))
    if (hasTotal || Array.isArray(body.user_list)) out({ ok: true, state: 'valid' })
    else readFailure('联系人接口缺少会话校验结果')
    break
  }
  total = Number(body.total || 0)
  const friendSet = new Set((body.friend_list || []).map(String))
  for (const user of body.user_list || []) {
    const uid = String(user.uid || '')
    if (!uid || seen.has(uid)) continue
    if (friendSet.size && !friendSet.has(uid)) continue
    seen.add(uid)
    all.push({
      uid,
      secUid: String(user.sec_uid || ''),
      nickname: String(user.nickname || ''),
      remark: String(user.remark_name || ''),
      avatar: user.avatar_168x168?.url_list?.[0] || user.avatar_300x300?.url_list?.[0] || '',
      uniqueId: String(user.unique_id || '')
    })
  }
  pages += 1
  const next = String(body.cursor ?? cursor)
  if (!body.has_more || next === String(cursor) || !body.user_list?.length) break
  cursor = Number(next) || 0
}

if (!checkSession && !process.exitCode) out({ ok: true, total, pages, contacts: all })
