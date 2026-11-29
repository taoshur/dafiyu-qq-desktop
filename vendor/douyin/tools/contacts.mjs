#!/usr/bin/env node
/**
 * tools/contacts.mjs — 读取抖音互关好友（familiar/list）
 *
 * 这是管理器原生抖音页的联系人接口。它只读，不发送任何消息。
 * 页面接口来自抖音桌面 IM：/aweme/v1/web/familiar/list/
 * 通过浏览器同源 fetch 复用当前 Chrome profile 的登录态。
 */
import { openPage, sleep } from '../lib/chrome.mjs'

const out = (value) => {
  console.log(JSON.stringify(value, null, 1))
  process.exitCode = value.ok ? 0 : 1
}

const PAGE_SIZE = 50
const MAX_PAGES = 10
const c = await openPage({ isolated: true })

try {
  await c.send('Page.navigate', { url: 'https://imdesktop.douyin.com/' })
  await sleep(5000)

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
      only_total: '0',
      count: String(PAGE_SIZE),
      order_by: '1',
      need_all_friend: '1',
      recommend_type: '22',
      device_platform: 'webapp',
      aid: '6383',
      iid: '0',
      device_id: '0'
    })
    const data = await c.ev(`(async () => {
      const r = await fetch('https://imdesktop.douyin.com/aweme/v1/web/familiar/list/?${params}', {
        credentials: 'include',
        headers: { Accept: 'application/json, text/plain, */*' }
      });
      return JSON.stringify({ status: r.status, body: await r.text() });
    })()`)
    let parsed
    try { parsed = JSON.parse(data) } catch { out({ ok: false, error: '联系人接口返回不是 JSON' }); break }
    if (parsed.status !== 200) { out({ ok: false, error: `联系人接口 HTTP ${parsed.status}` }); break }
    let body
    try { body = JSON.parse(parsed.body) } catch { out({ ok: false, error: '联系人接口 body 不是 JSON' }); break }
    if (Number(body.status_code) !== 0) {
      out({ ok: false, error: body.status_msg || `联系人接口 status_code=${body.status_code}` })
      break
    }
    total = Number(body.total || body.total_count || 0)
    const friends = new Set((body.friend_list || []).map(String))
    for (const user of body.user_list || []) {
      const uid = String(user.uid || '')
      if (!uid || seen.has(uid)) continue
      if (friends.size && !friends.has(uid)) continue
      seen.add(uid)
      const avatar = user.avatar_168x168?.url_list?.[0] || user.avatar_300x300?.url_list?.[0] || ''
      all.push({
        uid,
        secUid: String(user.sec_uid || ''),
        nickname: String(user.nickname || ''),
        remark: String(user.remark_name || ''),
        avatar,
        uniqueId: String(user.unique_id || '')
      })
    }
    pages += 1
    const next = String(body.cursor ?? cursor)
    if (!body.has_more || next === String(cursor) || !body.user_list?.length) break
    cursor = Number(next) || 0
  }

  out({ ok: true, total, pages, contacts: all })
} catch (error) {
  out({ ok: false, error: String(error?.message || error).slice(0, 500) })
} finally {
  try { await c.close() } catch { /* ignore */ }
}
