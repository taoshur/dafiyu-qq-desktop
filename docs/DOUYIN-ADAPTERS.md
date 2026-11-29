# 抖音适配器契约

核心服务只依赖这些接口；抖音网页改版时只替换 adapter。

## Collector

```js
/**
 * @returns {Promise<Array<{
 *   awemeId?: string,
 *   url?: string,
 *   title?: string,
 *   author?: string,
 *   durationSeconds?: number,
 *   publishedAt?: number,
 *   tags?: string[],
 *   stats?: { like?: number, comment?: number, share?: number, collect?: number, play?: number },
 *   comments?: Array<{ text: string, like?: number }>
 * }>>}
 */
async collect({ limit })
```

要求：

- 只读，不点赞、不评论、不登录写入
- 不返回 Cookie
- 超时由 adapter 自己控制
- 失败返回空数组或抛错，不能返回伪造数据

## Judge

```js
/**
 * @returns {Promise<{
 *   worth: boolean,
 *   category?: string,
 *   confidence: number,
 *   reason: string,
 *   shareText?: string
 * }>}
 */
async judge(finding, evidence)
```

要求：

- 只使用 evidence 包中的证据
- 不得把“感觉有趣”当理由，必须引用比值/评论
- 不确定时 `worth=false`

## Memory

```js
async writeCandidate(payload)
```

要求：

- 只写 `memory_candidates`
- 不直接写 `facts` / `events`
- 必须带 `source_type='douyin'`
- 必须带稳定 `dedupe_key`

## Share

```js
async send({ ownerQQ, text, finding, decision })
```

要求：

- 只发给 ownerQQ，不允许群
- 失败必须抛出，不能假装成功
- 由 service 做每日/冷却限制，adapter 不重复计数

## WriteExecutor

```js
async comment({ awemeId, text })
async dm({ userId, text })
```

要求：

- 调用前必须经过 `WriteGuard.authorize`
- 只执行一个动作，不自动重试不确定的结果
- 返回真实回执 ID；拿不到回执不能报成功
- 任何 Cookie/浏览器 profile 不得离开本机

## Contract tests

每个 adapter 至少要有：

- 成功样例
- 空数据
- 超时/异常
- 字段缺失
- 去重键稳定
- 不泄漏 Cookie

真实 adapter 上线前必须用专用测试账号确认登录、联系人和限额。
