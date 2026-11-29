# 抖音 worker 架构与维护约定

## 目标

把抖音能力做成管理器原生服务，不依赖 DSH 插件：

```text
Dafiyu Manager
  └─ douyin service
       ├─ collector adapter
       ├─ judge adapter
       ├─ memory adapter
       ├─ share adapter
       └─ write adapters (comments / DM)
```

qqbridge / DSH 仍然是：

```text
QQ 消息
Memory V3/V4
大肥鱼的对话与人格
```

抖音 worker 只是新的数据源和动作执行器。

## 硬边界

```text
1. 不在 renderer 里跑采集、登录、浏览器自动化
2. 不在 config.json / 日志 / 记忆里存 Cookie 或 token
3. 不直接写 facts/events；先写 memory_candidates
4. 写评论/私信必须经过 WriteGuard
5. 默认关闭自主写入；真实写入需要显式开启「自己评论 / 自己回私信」
6. 任何外部脚本都要有超时、退出码和日志
7. 适配器接口稳定；抖音网页变化只改 adapter
8. 所有运行可重放、可审计、可去重
```

## 模块

```text
src/main/douyin/
├─ config.js            配置默认值、归一化、版本迁移
├─ filters.js           硬筛、互动比值、分类
├─ dedupe.js            视频 ID / URL 去重
├─ rate-limit.js        每轮、每日、冷却限制
├─ write-guard.js       评论/私信写入闸门
├─ memory-payload.js    统一的记忆候选结构
├─ compose.js           分享文案
├─ service.js           一轮编排、状态、互斥
├─ adapters/
│  ├─ mock.js           本地夹具，CI 用
│  ├─ collector.js      真实采集适配器（下一阶段）
│  ├─ judge.js          模型判断适配器
│  ├─ memory.js         qqbridge memory bridge
│  ├─ share.js          owner QQ 分享 transport
│  └─ write.js          评论/私信执行器
└─ worker.js            独立子进程入口（后续）
```

## 数据流

```text
collector
  → normalizeFinding
  → hardFilter
  → dedupe
  → score
  → judge
  → memory.writeCandidate
  → optional share
  → optional comment / DM
```

## 记忆策略

所有抖音内容先进入候选：

```json
{
  "kind": "event",
  "summary": "大肥鱼在抖音刷到一条关于猫的搞笑视频",
  "detail": "标题、作者、链接、互动数据、判断理由",
  "participants": ["大肥鱼", "爸爸"],
  "confidence": 0.82,
  "scope": "private",
  "visibility": "owner",
  "source_type": "douyin",
  "source_key": "douyin:740...",
  "conv_key": "douyin:feed",
  "dedupe_key": "douyin:740...",
  "status": "pending"
}
```

不直接写 facts/events。  
审核通过后才进入正式记忆，避免误判污染长期记忆。

## 写入闸门

评论和私信统一经过：

```text
enabled
  + explicit confirm
  + daily limit
  + cooldown
  + dedupe
  + text validation
  + audit record
```

默认：

```text
comments: false
dm: false
autoComment: false, autoDm: false
```

## Cookie 安全

真实适配器阶段：

```text
Electron safeStorage 加密
或 Windows DPAPI
不写日志
不返回 renderer
专用 Chrome profile
```

## 维护方式

- `adapter` 是唯一允许接触抖音网页/接口的层
- 抖音改版只改 `adapters/collector` / `adapters/write`
- 核心 `filters/service/memory` 不依赖抖音 DOM
- 每个 adapter 必须有 mock 和 contract tests
- 所有外部命令必须有 timeout / kill tree
- 生产默认关闭自主写入，先确认联系人和限额

## 阶段

### Phase 1

管理器原生 worker + mock adapters + 记忆候选 + 分享队列。  
不登录真实抖音，不写评论/私信。

### Phase 2

接真实只读采集：推荐流、热榜、评论。  
Cookie 加密，专用 profile。

### Phase 3

接评论/私信执行器。  
默认关闭，人工确认，频率限制，审计。

### Phase 4

可选：接直播弹幕只读。
