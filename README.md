# 大肥鱼桌面控制中心

在 Windows 11 上管理 **SnowLuma、QQ Bridge 和 DeepSeek Harness（DSH）**。可以查看 QQ 连接状态、管理长期记忆和日记，也可以按需配置翻唱、本地绘图与抖音值班。

**[下载 v1.3.0 安装包 · Windows x64](https://github.com/taoshur/dafiyu-qq-desktop/releases/download/v1.3.0/Dafiyu-Control-Center-Setup.exe)**　[发布页与校验文件](https://github.com/taoshur/dafiyu-qq-desktop/releases/tag/v1.3.0)　[版本说明](docs/RELEASE-1.3.0.md)　[翻唱配置](engines/singing/README.md)

> 已经用过 SnowLuma 和 QQ Bridge？安装控制中心后选 **接入已有机器人**。先核对原目录和记忆记录数，再决定是否更新桥接。单独安装控制中心不会替换原来的 QQ Bridge 代码。

本项目基于 [Derpyu520/qq-bridge](https://github.com/Derpyu520/qq-bridge) 独立开发。当前 `main` 分支中，项目方有权授权的自有部分采用 [MITNC-1.0](LICENSE)。上游 QQ Bridge 保留 MIT 许可，SnowLuma 和其他组件见[第三方声明](THIRD_PARTY_NOTICES.md)。

> **版本区别**　上方的 [v1.3.0 安装包和源码](https://github.com/taoshur/dafiyu-qq-desktop/releases/tag/v1.3.0) 仍附带 [PolyForm Noncommercial 1.0.0](https://github.com/taoshur/dafiyu-qq-desktop/blob/v1.3.0/LICENSE)。[查看当前分支源码](https://github.com/taoshur/dafiyu-qq-desktop/tree/main)时请以该分支中的许可文件为准。

## 第一次打开选哪一项

![安装向导中的全新安装、接入已有机器人和升级已有大肥鱼三个入口](docs/images/setup-130.png)

| 你的情况 | 选择 | 确认后会做什么 |
| --- | --- | --- |
| 这台电脑还没有机器人 | **全新安装** | 把内置 SnowLuma 运行文件复制到空目录。完整安装会直接复用，目录非空且缺少运行文件时停止复制。之后到「环境安装」单独安装 QQ Bridge。 |
| 已经能用 QQ 聊天，想保留原配置和记忆 | **接入已有机器人** | 查找已有组件。选择「保留原版接入」后，控制中心保存选择的路径，继续使用原文件和数据库。 |
| 想让旧版 QQ Bridge 使用新版功能 | **升级已有大肥鱼** | 先展示版本和文件差异。点击「备份并升级」才会备份并替换清单中的桥接代码。 |

如果更新管理器后没有弹出向导，原先保存的路径仍然有效。需要重新选择时，打开 **设置 → 首次设置 → 打开安装与迁移向导**。

### 原来的记忆在哪

1. 在向导中核对 SnowLuma、QQ Bridge 和 DSH 的位置。组件可以分布在不同盘。自动查找范围有限，没找到时点「选择文件夹查找」，选原安装目录或它的上级目录。
2. 点「核对数据」，检查 QQ Bridge 版本、记忆库路径和记录数。默认位置是 `<QQ Bridge 目录>\state\memory.db`。旧配置指定了 `socialV2.memory.dbPath` 时，以实际配置为准。
3. 选「保留原版接入」，再到 **记忆 → 长期记忆 → 真实记忆（只读）** 核对记录，到「服务」确认 QQ 登录是否仍然有效。

> **如果记忆显示为空，请先检查路径。** 「导入旧 qqbridge 记忆库」会用所选快照替换目标库，不会合并两份记忆。原目录还在时，直接接入即可。确需恢复时，请先停用相关服务并另行备份当前数据。

### 更新前先看文件清单

- 向导使用内置 QQ Bridge `0.2.0-r4-custom.9`。遇到同版、更高版本、无法比较的定制版或缺少新版依赖时，可保留原版接入。
- 升级清单中的本地代码改动会被替换。先停止外部启动的桥接。控制中心托管且正在运行的桥接会短暂停机，原本已停止的桥接保持停止。
- 升级备份放在 `<QQ Bridge 目录>\state\component-backup-*`，包含将被替换的旧文件。`.migration` 子目录保存清单、原配置、角色和已识别的记忆库快照。**备份可能含凭据，请勿公开上传。**
- 校验失败时会尝试恢复原代码和运行状态。个人数据不会自动回写。SnowLuma、DSH、音色模型和曲库需另行备份。详见[回退与恢复说明](docs/RELEASE-1.3.0.md)。

## 全新安装

1. 从发布页下载 `Dafiyu-Control-Center-Setup.exe` 和 `SHA256SUMS.txt`。安装包未签名，可在下载目录运行以下命令，将结果与清单中安装包那一行逐字核对。

   ```powershell
   Get-FileHash -Algorithm SHA256 -LiteralPath .\Dafiyu-Control-Center-Setup.exe
   ```

2. 安装并打开控制中心，选择「全新安装」，确认目标目录。按向导设置 SnowLuma WebUI 密码，在本机完成 QQ 登录。
3. 准备 Node.js 22.13.0 或更高版本和 npm，推荐 Node.js 24。在 **设置 → 环境安装** 中为 QQ Bridge 选择空目录。程序会复制内置源码并联网安装 npm 依赖。
4. 单独安装并初始化 DSH，按[最小配置清单](#最小配置清单)填写账号、模型、访问权限和连接配置。首次使用先核对允许私聊的账号和群。
5. 在「服务」检查 SnowLuma、DSH 和 QQ Bridge。需要控制中心代为启停时，再开启真实服务控制。配置遇到问题可查看[首次登录说明](docs/FIRST-RUN-CREDENTIALS.md)及[环境安装指南](docs/ENVIRONMENT-INSTALL.md)。

安装包内含控制中心、SnowLuma 2.4.0 官方运行包、QQ Bridge 源码、抖音辅助工具和可选翻唱源码。DSH、个人登录状态、聊天记录、私人音色、歌曲和模型权重由用户自行准备。单独的 `qq-bridge-0.2.0-r4-custom.9.zip` 供组件更新使用，首次安装不需要手动解压它。

## 点歌与翻唱

打开侧栏的 **翻唱**，可以搜索本地曲库、试听参考音、生成翻唱、回听成品，设置 QQ 默认发送方式。修改 QQ 点歌设置后重启 QQ Bridge 生效。

- **普通独唱**默认用两遍 Seed-VC 转换，按全曲选择音区。检测到合唱、异常音域或手动移调时走兼容流程。未标注的合唱可能识别不准，原录音的咬字与音质仍会影响结果。
- **私聊点歌**支持同名歌曲选版。默认可以发语音，也可补发音频文件。
- **首次配置**需把安装目录中的 `resources\singing` 复制到独立可写目录，准备有使用权的参考音、模型和本地推理环境。当前实现依赖支持 CUDA 的 NVIDIA 显卡，分轨还需要 Vulkan。完整清单和试唱命令见[翻唱引擎指南](engines/singing/README.md)。

翻唱默认关闭，普通聊天不需要上述推理环境。若接入旧版桥接后提示缺少翻唱接口，请先在安装与迁移向导中检查 QQ Bridge 版本。

## v1.3.0 还有哪些变化

- 增加本地绘图接口，需另行配置绘图服务和模型。
- 改进抖音提及回复、视频评论上下文和诊断。
- 将记忆查询移到后台，调整服务就绪检查与状态刷新。

<details>
<summary>查看历史版本更新记录</summary>


- **1.2.3**：管理器原生抖音值班；真实推荐流、Memory V4 直接事件、QQ/抖音分享、联系人、自动回私信、页面接口评论
- **1.2.1**：安装包内置 SnowLuma 运行包；移除已闭源的 SnowLuma 在线更新
- **1.1.11**：安装包内置 SnowLuma 运行包；首次运行自动部署
- **1.1.4**：兼容新版 DSH 图片字段，同时保留旧版 DSH 回退
- **1.1.3**：成长候选评审、生产审核过期修复
- **1.1.1**：已确认事实/事件增删改查、软删除恢复、人格成长详情
- **1.0.11**：好友自动审核与白名单、识图 MIME 修复
- **1.0.10**：聊天快速通道设置、模型检测、表情发送链路修复
- **1.0.9**：日记大屏、记忆自动审核设置、主题外观、来源消息滚动
- **1.0.8**：日记；记忆自动审核；自唤醒；完整数据导出
- **1.0.7**：完整数据导出；记忆自动审核；自唤醒机制
- **1.0.6**：SnowLuma 差异化组件更新；浅色主题日志对比度修复
- **1.0.5**：qqbridge 一键组件更新；管理器 + qqbridge 全部更新
- **1.0.4**：启动检查更新并立即提示；浅色主题导航对比度修复
- **1.0.2**：修复真实记忆候选详情不显示来源消息
- **1.0.1**：深色/浅色/跟随系统主题；页面单元与基础体验优化；配置导入导出
- **0.9.3**：轮询保留滚动/展开状态；导航分组；总览状态摘要；记忆左右分栏；配置字段标签
- **0.9.0**：快速退出与托盘说明；聚光灯手把手新手教程
- **0.8.10**：下拉选项在深色主题下强制可读；B 站观看台账显示具体视频列表
- **0.8.9**：MaiBot 记忆一键导入（待审核候选、自动去重/备份）、更新下载进度
- **0.8.8**：凌晨 0–5 点“明天”按当天写入、原生下拉框不再被轮询刷新关闭
- **0.8.7**：Legacy Growth 候选 stale guard、历史证据对账、旧候选隔离
- **0.8.6**：人格证据消费水位、撤销召回隔离、重要经历排序保护、回答评测框架
- **0.8.5**：生产候选审核、脱敏回放评测、全链路追踪增强
- **0.8.4**：长期记忆三层质量过滤、概念召回、模糊时间、空召回诊断、成长审核面板
- **0.8.3**：复审修复：租约原子接管、更新字节复核、死信 UI、Windows 进程测试
- **0.8.2**：审查修复批次 1–5（安全、恢复、Memory、工程）
- **0.8.1**：修复页面拆分导致的 `PAGE_META` 缺失，恢复总览加载
- **0.8.0**：工作台架构重构（IPC/页面/任务/数据迁移）；数据自动迁移且保留备份
- **0.7.1**：B站活动记录搜索/热榜/排行/评论等全部动作，统计区分“动作数”和“BV 去重视频数”
- **0.7.0**：Memory V4 多信号召回 + 可逆遗忘（Active/Dormant/Archived，不物理删除）
- **0.6.0**：安装包内置带 Memory V3 的 qq-bridge 源码
- **0.5.1**：安装失败可复制排查提示词；管理器版本升级

</details>

## 功能

- **安装与迁移**支持原样接入、升级文件预览、记忆库核对与代码回退。
- **翻唱**提供本地曲库、试听、翻唱任务和 QQ 发送设置。
- **总览**：三件套端口/进程状态、QQ 链路、Memory V3/V4 计数、数据库完整性、模型、运行时长
- **服务管理**：按 SnowLuma → DSH → qq-bridge 顺序启动；只停止本软件启动且身份校验通过的进程
- **启动与恢复**：登录自启、机器人自启、异常自动恢复三个互相独立的开关，默认关闭
- **恢复引擎**：崩溃识别、退避、租约、BusyGuard、整树停止、watchdog 协调
- **运行日志**：只读 tail，不删除、不截断原文件
- **环境检查**：Node、目录、配置、依赖、state 可写性
- **长期记忆**：内置 qq-bridge 包含 Memory V3 + V4；支持生产候选审核（显式解锁、批准/编辑/拒绝/撤销、审计与幂等）、已确认事实/事件的编辑/软删除/恢复/审计、三层质量过滤、概念扩展召回、生命周期；支持 MaiBot 记忆一键导入为待审核候选；默认观察模式、不自动晋升
- **日记**：大肥鱼自己决定什么时候写，没有固定定时任务；支持标题、正文、心情标签、当天片段；管理器可查看和关闭；日记工具需要重启一次 DSH 才会加载
- **记忆自动审核**：管理器可设置开关、可信度阈值、每日上限、事实/事件类型；写入 `socialV2.memory.autoReview`，重启 qqbridge 生效
- **聊天设置**：快速通道开关、Base URL、API Key、模型下拉框和 `/models` 检测；写入 `socialV2.fastPath`
- **好友与白名单**：可选择自动通过带正常验证消息、无风险词的好友申请；通过后立即加入私聊白名单，支持每日上限
- **B站活动**：记录搜索、热榜、排行、视频详情、字幕、评论，以及回复、动态、专栏、私信等写操作；区分“累计动作”和“按 BV 去重的视频数”；侧边栏未读提示
- **抖音值班**：管理器原生刷抖音，不依赖 DSH 插件；真实推荐流、DeepSeek 判断、Memory V4 直接写事件、QQ 摘要、多好友视频卡片、互关联系人、自动回私信、页面接口评论与真实 @；活动记录分页
- **更新检查**：从 GitHub Releases 检查新版本，显示下载进度，SHA256 校验后打开安装包，不静默升级；不再自动弹出更新公告
- **数据备份**：SQLite `VACUUM INTO` 一致性快照 + manifest/SHA256 校验 + 恢复演练
- **服务网页**：内嵌 SnowLuma WebUI（5099）和 qq-bridge 控制台（3100）
- **首次设置**通过安装与迁移向导进入。SnowLuma 密码仅在首次初始化时通过环境变量传入。
- **新手教程**：聚光灯逐步引导，覆盖服务启动、记忆审核和正确退出；不会代替你执行危险操作
- **称呼设置**：首次向导询问“大肥鱼对您的称呼”，可在配置页修改；默认“爸爸”，只用于界面问候
- **环境安装**：检测 SnowLuma / qq-bridge / DSH、系统依赖和官方来源；qq-bridge 源码和 SnowLuma 运行包随安装包内置，DSH 提供手动安装指引
- **新手提示词**：首次设置/环境页可复制一段交给 DeepSeek 的部署提示词，限定官方来源、许可边界和凭据安全
- **安全基线**：`contextIsolation`、sandbox、固定 IPC 白名单、无 Node 渲染进程、令牌不进入 URL/页面

## 安全边界

- 只操作**由本软件启动**的进程；外部实例只检测，不误杀
- 真实服务控制默认关闭，必须在服务页显式开启
- 生产 Memory 库默认只读；审核动作必须显式解锁，事务写入并留下审计记录；`observeOnly` 保持不变
- qq-bridge 控制台令牌只由主进程从 `state/console-token` 注入，不进入 URL、不写日志
- 不包含任何 API Key、QQ 登录态、聊天记录或生产配置

## 功能详解

### 抖音值班

管理器内置原生抖音 worker，不依赖 `dsh-douyin-scroll` 插件；上游 MIT 浏览器脚本放在 `vendor/douyin`。

- 使用已登录的 Chrome profile 读取推荐流，Cookie 用 Electron `safeStorage` 加密，只在运行时临时落盘
- 首次运行自动创建 Python venv，安装 `curl_cffi` / `httpx`
- 复用 qqbridge 的 DeepSeek 配置做内容判断，也可用 `DAFIYU_DOUYIN_API_KEY` 覆盖
- 发现内容直接写入 Memory V4 `events`（owner 范围，按 `aweme_id` 去重），不再进入待审核队列
- 通过 QQ 给 owner 发摘要；视频卡片可多选互关好友
- 通过 HTTP 接口读取互关联系人（`imdesktop.douyin.com/aweme/v1/web/familiar/list/`）
- 自动回复互关好友私信，注入主人记忆，抑制重复/答旧问题
- 评论走页面上下文 `/comment/publish/`，真实 @ 使用 `text_extra`（数字 uid + sec_uid）
- 评论/私信/卡片记录分页展示

边界：抖音自动化不是官方接口，可能触发风控；只对配置的主人和选定互关好友发内容，保留每日上限与静音时段。评论/私信自动化默认关闭，建议使用专用账号。

### 桌面端页面

| 页面 | 能做什么 | 边界 |
|---|---|---|
| 总览 | 三件套在线状态、端口、PID、QQ 链路、Memory 计数、数据库完整性、模型、运行时长 | 只展示，不自动修改服务 |
| 服务 | 按 SnowLuma → DSH → qq-bridge 顺序启动；停止/重启；查看归属和恢复策略 | 真实控制默认关闭；只停止本软件启动且身份校验通过的实例 |
| 服务网页 | 内嵌 SnowLuma WebUI（5099）和 qq-bridge 控制台（3100） | 只允许回环地址；独立 `WebContentsView` |
| 首次设置 | 安装与迁移向导、称呼设置、SnowLuma WebUI 初始化、部署提示词 | 密码只作为一次环境变量传入，不落盘 |
| 环境安装 | 检测 SnowLuma / qq-bridge / DSH、依赖、路径、端口、官方来源；按目录安装 | QQ Bridge 通过内置源码安装，SnowLuma 由向导部署，DSH 手动安装 |
| 翻唱 | 搜索歌曲、生成翻唱、试听、设置 QQ 发送方式 | 需要独立配置本地引擎、模型及参考音 |
| 启动与恢复 | 登录自启、机器人自启、异常自动恢复三个独立开关；恢复历史与所有权 | 默认全关；外部实例不接管 |
| 运行日志 | 只读 tail、来源切换、跟随刷新、复制排查信息 | 不删除、不截断原日志；展示时脱敏 |
| 环境检查 | Node/目录/配置/依赖/state 可写性/端口预检 | 只读检查，不自动修复 |
| 配置 | 路径、称呼、控制开关、恢复开关；只显示非机密字段 | 令牌、Cookie、API Key 不返回界面 |
| 长期记忆 | facts/events/candidates 浏览搜索；证据、置信度、时间精度、质量；生产审核；MaiBot 记忆导入 | 生产默认只读；审核需显式解锁；导入只写待审核候选 |
| B站活动 | 搜索/热榜/排行/视频/字幕/评论/弹幕等动作；未读提示；按 BV 去重 | 只读本地 JSONL 台账，不上传 |
| 抖音 | 真实推荐流、判断、Memory V4 直接事件、QQ 摘要、多好友视频卡片、互关联系人、自动回私信、页面接口评论和真实 @、分页活动记录 | 非官方浏览器自动化；默认只发主人和选定互关好友；有每日上限；评论/私信有风控风险 |
| 数据备份 | SQLite `VACUUM INTO` 快照、manifest/SHA256、恢复演练、保留策略 | 只删除本软件创建的 `desktop-*` 备份 |
| 关于 | 版本、架构、许可、数据路径、更新入口 | 不包含账号凭据 |

### qq-bridge / DSH 侧能力

- **快速通道**：短纯文字优先直连配置的 OpenAI 兼容模型；复杂/媒体/工具请求回退 DSH Agent；管理器可检测模型
- **DSH 图片字段兼容**：新版 DSH 使用 `mediaType`，旧版使用 `mimeType`；桥接先按新版发送，遇到 `boundary validation` 时自动回退旧字段
- **日记**：`qq_diary_context` / `qq_diary_write`，无固定定时任务，不自动发 QQ
- **好友与白名单**：安全好友申请自动通过、通过后立即加入私聊白名单
- **表情包**：自动补表情、表情库同步、收藏、备注、按场景发送
- **Memory V3/V4**：消息入库、批量抽取、三层质量过滤、概念扩展召回、多信号评分、可逆归档；记忆页有生产审核、事实/候选/人格成长审核总览
- **记忆评测**：脱敏基线脚本 `npm run eval:memory`，覆盖准确/模糊/时间/跨人物/多轮/不存在事件；报告在 `artifacts/memory-eval-report.md`
- **B站活动**：搜索、热榜、排行、视频详情、字幕、评论、弹幕、UP 主、收藏等
- **QQ 空间**：看动态、点赞、评论、回复、发说说、改签名
- **语音/唱歌**：支持语音库、TTS 和固定音色翻唱。本机引擎的缺项提示、曲库和试听入口在「翻唱」页。翻唱备份包含参考音色与曲库索引。
- **Android 模拟器**：截图、UI 树、点击、滑动、输入、启动/关闭 App、受控 adb
- **联网搜索**：只读 `web_search` / `web_fetch`
- **游戏/画图**：通过可选 MCP 工具完成，是否启用取决于配置

### DSH 版本兼容

新版 DSH 的 `session/prompt` 要求图片块使用：

```text
mediaType
```

旧版 DSH 使用：

```text
mimeType
```

桥接现在会：

```text
先按新版 mediaType 发送
→ 如果 DSH 返回 input-invalid / boundary validation
→ 且本次 prompt 含图片
→ 自动改用旧版 mimeType 重试
```

因此：

- 新版 DSH：使用 `mediaType`
- 上一版及旧版 DSH：自动回退 `mimeType`
- 纯文字消息：不受影响
- MCP 图片工具：仍使用 `mimeType`，与 DSH 会话字段分开

如果旧版 DSH 完全不支持图片输入，回退只能保证文字消息可用，图片仍无法识别。

### 数据安全

- 桌面配置自动迁移，迁移前备份，保留未知字段
- Memory V4 迁移前自动 `VACUUM INTO` 备份；备份失败停止迁移
- 只增量加列，不删除 facts/events/messages
- 候选 apply 使用事务，状态更新失败会回滚正式写入
- 单独升级控制中心保留已有组件路径。确认更新 QQ Bridge 后会替换相应的程序文件，保留原配置、角色和记忆库。
- 日志、IPC 错误和结构化日志做递归脱敏

详见：[docs/DATA-MIGRATION.md](docs/DATA-MIGRATION.md)

## MCP 工具清单

完整、按分类整理的工具清单见：

[docs/MCP-TOOLS.md](docs/MCP-TOOLS.md)

说明：

- 工具由内置 qq-bridge 的 MCP server 提供
- 实际启用状态由 `config.json` 的 `socialV2.tools`、表情、语音、RVC 等开关决定
- 运行时以 `qq_get_prompt` 返回的 `enabledTools` 为准
- 新增 MCP 工具后需要重启一次 DSH 的 MCP 进程

覆盖范围：

- QQ / 宿主工具
- Android 模拟器工具
- 联网搜索
- B 站 MCP
- 抖音：管理器原生功能，不是 MCP 工具

## SnowLuma 署名与授权

SnowLuma 由 **SnowLumaDevs** 开发，官方项目：

- https://github.com/SnowLuma/SnowLuma
- License：https://github.com/SnowLuma/SnowLuma/blob/main/LICENSE
- EULA：https://github.com/SnowLuma/SnowLuma/blob/main/EULA.md

根据[第三方声明](THIRD_PARTY_NOTICES.md)，项目维护者已获得 SnowLumaDevs 的书面授权，范围包括以下用途。

- 随本项目安装包分发未经修改的官方运行包。
- 以非商业方式公开发布。
- 允许用户主动启动、停止其**自行安装或由本项目安装的官方未修改完整发行版** SnowLuma。
- 允许内嵌访问本机 SnowLuma WebUI。
- **2026-10-29 补充授权（历史）**：在非商业用途下，经用户主动确认并接受 LICENSE、EULA 后，可从 SnowLuma 官方发布渠道自动下载未修改的完整发行版，并完成本地安装及基础配置。该在线下载入口已因上游闭源停止使用。

该授权**不包括**修改 SnowLuma 代码或原生组件、自建镜像或商业使用。分发时仍需保留 SnowLumaDevs 署名、官方链接及完整 LICENSE/EULA。
超出上述范围需要另行申请书面授权。SnowLuma 仍适用其自身 LICENSE/EULA，不受本项目的许可覆盖。

## 首次设置与登录

### SnowLuma

SnowLuma 使用 **WebUI 密码**，不是控制台令牌。

- 已有 `C:\path\to\SnowLuma\config\webui.json`：继续使用原密码
- 全新安装：在向导里设置一个强密码；桌面把它作为 `SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD` 只传给这一次启动
- 登录设备：`http://127.0.0.1:5099`，用户名 `admin`
- 登录后请立即在 SnowLuma 内改密

详细说明：[docs/FIRST-RUN-CREDENTIALS.md](docs/FIRST-RUN-CREDENTIALS.md)

环境安装能力与限制：[docs/ENVIRONMENT-INSTALL.md](docs/ENVIRONMENT-INSTALL.md)
B站活动与接入：[docs/BILIBILI.md](docs/BILIBILI.md)
更新检查：[docs/UPDATE.md](docs/UPDATE.md)
Memory V4 召回与生命周期：[docs/MEMORY-V4.md](docs/MEMORY-V4.md)
MaiBot 记忆导入：[docs/MAIBOT-IMPORT.md](docs/MAIBOT-IMPORT.md)
数据迁移与兼容性：[docs/DATA-MIGRATION.md](docs/DATA-MIGRATION.md)

### qq-bridge

- 首次启动 bridge 自动生成 `state/console-token`
- 内嵌「qq-bridge 控制台」不需要手动输入令牌；主进程自动注入请求头
- 外部浏览器打开 `http://127.0.0.1:3100/` 时才需要手动读取该文件
- 不要把 `console-token` 提交到 Git 或打进分享包

## 开发

建议使用 Windows 11 x64、Node.js 24 和 npm。以下命令获取当前分支。复现已发布的 v1.3.0 时，另行检出 `v1.3.0` 标签或解压该版源码包，使用随附的许可和文档。

```powershell
git clone https://github.com/taoshur/dafiyu-qq-desktop.git
Set-Location dafiyu-qq-desktop
```

源码仓库不包含 SnowLuma 运行包。构建安装程序或测试全新部署前，需在 `vendor/SnowLuma` 中放入获准使用的官方 Windows 运行包，确保 `index.mjs` 和 `node.exe` 直接位于该目录。开发时也可以接入已有安装。运行测试和打包前，请先退出开发窗口。

```powershell
npm ci
npm start
npm test
npm run capture
npm run pack
npm run build -- --publish never
npm run verify:build
```

`npm run capture` 生成界面截图。`npm run pack` 生成 `dist/win-unpacked`。安装程序输出到 `dist/Dafiyu-Control-Center-Setup.exe`。测试涉及本地临时服务进程，建议在隔离的 Windows 环境执行。

构建说明：[docs/WINDOWS-BUILD.md](docs/WINDOWS-BUILD.md)

### 注意

某些环境会设置 `ELECTRON_RUN_AS_NODE=1`。直接运行 Electron 会退化成 Node 并报 `bad option`；请使用 `npm start`，或先清除该环境变量。

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE
```

## 架构与优势

### 分层

```text
┌──────────────────────────────────────────────────────────┐
│ Renderer（无 Node 权限）                                  │
│ 总览 / 服务 / 日志 / 环境安装 / Memory / 备份 / 配置      │
└───────────────▲──────────────────────────────────────────┘
                │ 固定 IPC 白名单 + contextBridge
┌───────────────┴──────────────────────────────────────────┐
│ Main（唯一可信层）                                        │
│ supervisor · control · health · recovery · backup         │
│ environment · installer · memory · logs · embed          │
└───────┬───────────────────────┬──────────────────────────┘
        │ 固定 exe/参数          │ 只读/隔离 SQLite
┌───────▼────────┐      ┌───────▼──────────────────────────┐
│ SnowLuma       │      │ qq-bridge / DSH                  │
│ 3000/3001/5099 │      │ 3100/3080 · Memory V3/V4 · DSH API │
└────────────────┘      └──────────────────────────────────┘
```

### 核心优势

1. **控制面与运行面分离**
   - 桌面只负责“看、管、恢复”，不重写机器人核心。
   - qq-bridge、SnowLuma、DSH 可以独立升级、替换或由用户手动启动。

2. **最小权限**
   - Renderer 没有 Node、没有 shell、没有任意文件访问。
   - preload 只暴露固定方法；主进程校验参数/路径/服务 ID。
   - 内嵌服务页使用独立 `WebContentsView` 和独立分区，只允许回环地址。

3. **进程所有权，而不是按名字杀进程**
   - 启动时记录 PID、启动时间、可执行文件、完整命令行、父进程和子进程。
   - 停止前做整树归属校验，避免误杀同名/外部进程。
   - 外部启动的实例只检测，不接管、不终止。

4. **故障隔离**
   - 服务状态、恢复状态、安装状态、Memory 状态分别建模。
   - 安装失败不会影响服务控制；服务崩溃恢复不会修改安装任务。
   - BusyGuard、恢复租约、watchdog 协调和退避避免“多个恢复者互相打架”。

5. **Windows 用户级部署**
   - 默认安装到用户目录，避免不必要管理员权限。
   - 所有持久配置使用原子写入；日志脱敏，不记录 token/password。
   - 卸载默认保留用户数据，避免误删记忆。

6. **可测试性**
   - 假服务 fixtures + `node --test`，核心逻辑不依赖真实 QQ/DSH。
   - 安装器使用固定版本、固定 SHA256、固定解压工具，不拼接用户输入命令。

### Memory V3 + V4 架构

Memory 的核心在 qq-bridge/DSH 侧，桌面的定位是**可观测、可审核、可备份，而不是绕过生产写入**。

```text
QQ 消息
  → qq-bridge 接收
  → messages 表（去重/游标）
  → extraction worker 批量
  → 模型抽取候选
  → memory_candidates（pending）
  → 自动审核（可选，管理器配置）
       ├─ 质量通过 / 来源存在 / 超过阈值 → 自动 apply
       └─ 低可信 / 敏感 / 缺来源 → 保持 pending
  → facts / events
  → V4 多信号召回
  → 按 token 预算注入 DSH 上下文
```

自动审核的边界：

- 只处理 `fact` / `event`
- 有效可信度默认 `>= 0.55`
- 必须有来源消息
- 排除 `privacy_risk`、`ops_event`、`over_inference`、`uncertain`、`misattribution`
- 可设置每日上限，`0` 表示不限
- 只通过 `socialV2.memory.autoReview` 生效，管理器负责读写配置，实际写入仍在 qqbridge
- 自动审核是 `observeOnly=true` 下的显式例外；没有开启时，所有候选仍需人工确认

优势：

- **批量 + 游标**：避免每条消息单独调用模型，控制成本；游标保证中断后可继续。
- **候选层**：模型输出先进入 `memory_candidates`，不直接污染长期事实；`facts/events` 只接收审核或自动审核通过的内容。
- **证据与质量**：候选带来源会话、批次、证据、质量/置信度、时间精度和作用域，方便回溯。
- **去重与幂等**：`dedupe_key`、`batch_key`、消息唯一键避免重复抽取和重复候选。
- **观察模式**：生产库 `observeOnly=true` 时默认不会自动晋升候选；开启自动审核后，只有满足规则的安全事实/事件例外。
- **桌面边界**：浏览默认用 SQLite `query_only`；审核和 MaiBot 导入是显式动作，分别写审计/备份，不清理 WAL。
- **测试库隔离**：`%APPDATA%\dafiyu-desktop\state\memory-test.db` 可安全演练 apply/reject，不与生产库混用。
- **备份一致性**：`VACUUM INTO` 生成包含已提交 WAL 数据的一致性快照，并校验 manifest/SHA256/表计数。

#### V4 召回

- 最近 3 条非 bot 消息 + 当前话题构造查询，不再只看最后一句
- 人物、时间范围、事件参与者、关键词多路候选
- 相关性 40% / 可信度 25% / 重要性 15% / 时间 10% / 活跃度 10% 重排
- 时间类问题优先保留时间范围内的事件
- 事实/事件去重，单人最多 3 条
- 真实 token 预算，默认 600
- `memory_recall_diagnostics` 记录候选数、选中 ID、token、时间过滤，不保存聊天原文

#### V4 可逆遗忘

- `facts/events` 增加 `importance`、`activation`、`last_recalled_at`、`reinforcement_count`、`lifecycle_state`
- 可信度、重要性、活跃度互相独立
- `Active ⇄ Dormant ⇄ Archived`；归档不删除、不改变 `status`
- 高重要性（默认 >= 0.8）不会被归档
- 只有实际注入的记忆才轻微提升活跃度；召回不增加 `reinforcement_count`
- 归档记忆仍可被深度检索；事实有效性仍由 `status` 单独决定

详细说明：[docs/MEMORY-V4.md](docs/MEMORY-V4.md)

桌面的 Memory 页面提供：

- facts / events / pending candidates 浏览与搜索
- 候选证据、置信度、时间精度、作用域、质量
- 生产候选审核（显式解锁、批准/编辑/拒绝/撤销、审计）
- 隔离测试库审核
- MaiBot 记忆一键导入为待审核候选
- 数据库完整性检查

### 环境安装架构

- 检测层 `environment.js` 只读检查 OS/架构/Node/路径/配置/端口/官方源
- 安装层 `install-task.js` 使用显式状态机
- 计划层 `install-catalog.js` 固定官方来源、版本、SHA256、安装能力
- 安装状态与服务运行状态分离；安装完成不会自动启动服务
- qq-bridge 源码和 SnowLuma 运行包随安装包内置（含 Memory V3/V4）；SnowLuma 运行包已取得随安装包分发授权；DSH 缺少可验证静默安装方式，明确标为手动安装

```text
IDLE → CHECKING → DOWNLOADING → INSTALLING → CONFIGURING → VERIFYING → COMPLETED
                                  ↘ FAILED / CANCELLING → CANCELLED
```

### 为什么不是“把三个服务塞进一个进程”

- 三件套的许可证、升级节奏和故障模式不同
- SnowLuma 需要独立 WebUI/OneBot 生命周期
- DSH 是独立智能体宿主，可能承载用户其他任务
- qq-bridge 有 supervisor/watchdog 体系

因此桌面采用“控制台 + 外部服务”的边界，而不是把三个组件改造成一个不可替换的 monolith。这样升级和排障都更可控，也避免桌面崩溃时机器人一起死。

## 配置文件清单（Agent 修改指南）

**[打开配置文件清单（Agent 修改指南）](docs/CONFIG-INVENTORY.md)**

先核对「设置 → 常用设置」中的组件路径。控制中心安装包带有 QQ Bridge 源码和 SnowLuma 运行文件，运行时读取用户选定的目录。直接修改 `resources` 下的副本可能不生效，下次更新也可能丢失改动。

| 要做的事 | 先看哪里 |
| --- | --- |
| 接回旧机器人、确认原记忆或回退桥接 | [安装、迁移与备份](docs/CONFIG-INVENTORY.md#setup-and-backup) |
| 调整翻唱音色、曲库与发送方式 | [翻唱配置](docs/CONFIG-INVENTORY.md#singing) |
| 选择本地绘图模型或检查运行文件 | [本地绘图](docs/CONFIG-INVENTORY.md#drawing) |
| 调整抖音值班、分享和回复权限 | [抖音数据与设置](docs/CONFIG-INVENTORY.md#douyin) |
| 检查自动审核、好友申请和日记 | [记忆与其他开关](docs/CONFIG-INVENTORY.md#memory-controls) |

### 组件与配置文件

| 组件 | 主要配置文件 | 是否可手改 | 说明 |
|---|---|---|---|
| 管理器 | `%APPDATA%\dafiyu-desktop\config\config.json` | 可以 | 路径、主题、控制开关；不含 QQ token |
| qqbridge | `<qq-bridge>\config.json` | 可以，先备份 | 机器人主配置，包含敏感 token |
| qqbridge 角色 | `<qq-bridge>\roles\*.md` | 可以 | 角色卡，先复制再改 |
| SnowLuma | `<SnowLuma 目录>\config\*.json` | 部分可以 | 端口/OneBot 可读；密码哈希只通过 WebUI |
| SnowLuma 数据 | `<SnowLuma 目录>\data\` | **不要手改** | 消息、身份数据库 |
| DSH | `%USERPROFILE%\.dsh\profiles\desktop\` | **不建议手改** | 通过 DSH 界面管理 |
| DSH 凭据 | `%USERPROFILE%\.dsh\.credentials.yaml` | **绝对不要读给外部** | 模型凭据 |

### 最小配置清单

如果要让大肥鱼真正跑起来，至少需要：

```text
管理器：
  repoRoot
  snowlumaRoot
  dshExe
  controlEnabled

qqbridge：
  dsh.baseUrl / dsh.authToken
  snowluma.httpUrl / wsUrl / accessToken
  ownerQQ
  allow.private / allow.groups
  agentPreset
  socialV2.enabled

角色：
  roles/*.md

SnowLuma：
  QQ 登录完成
  OneBot HTTP 3000 / WS 3001 就绪

DSH：
  provider / model / 凭据
```

如果要允许主动发消息，还需要：

```text
socialV2.proactive.enabled = true
```

但主动模式只给模型“主动机会”，不保证每次一定发言。

### Agent 修改流程

```text
1. 确认要改哪个组件、哪个文件
2. 读取当前文件和 config.example.json
3. 备份 config.json / roles/
4. 只改目标字段，保留未知字段
5. 检查 JSON 合法性
6. 停止受影响的服务
7. 启动并检查 3000 / 3001 / 3100
8. 失败立即恢复备份
```

### 禁止事项

```text
不要读取或输出：
  authToken
  accessToken
  apiKey
  ownerQQ
  cookie
  passwordHash / passwordSalt
  .credentials.yaml

不要直接修改：
  state/*.db
  state/*.db-wal
  state/*.db-shm
  SnowLuma/data/*.db
  任何 token / key 文件
```

详细字段表、默认值、敏感标记和 Agent 提示词模板都在：

**[docs/CONFIG-INVENTORY.md](docs/CONFIG-INVENTORY.md)**

## 数据位置

- 桌面配置/日志/测试库：`%APPDATA%\dafiyu-desktop`
- 生产记忆默认位于 `<qq-bridge>/state/memory.db`，自定义位置见 `socialV2.memory.dbPath`
- 组件升级备份位于 `<qq-bridge>/state/component-backup-*`
- 日记：`<qq-bridge>/state/diary.db`
- B站活动台账：`<qq-bridge>/state/bili-watch.jsonl`
- 备份：`<qq-bridge>/backups/desktop-*`（以实际配置为准）
- MaiBot 导入前备份：`%APPDATA%\dafiyu-desktop\state\maibot-import-*.db`
- 更新缓存：`%APPDATA%\dafiyu-desktop\cache\updates`

这些目录中的用户数据**不进入仓库**。

## License

[MIT + NO CLAUDE License（MITNC-1.0）](LICENSE) 仅适用于本项目有权按该协议授权的自有部分，标识为 `LicenseRef-MITNC-1.0`。

- 第 2 条列出的排除对象包括 Anthropic、其关联方及特定代表和系统。其他符合条件的使用者可以使用、修改、分发和销售适用部分，须保留版权及许可声明并遵守第 2 条的后续分发限制。
- 该许可对特定主体设限，属于源码可见许可。详见[协议原文来源](https://github.com/the-shop/mitnc)和 [Open Source Definition 第 5 条](https://opensource.org/osd)。
- 上游 QQ Bridge、SnowLuma 运行包、第三方依赖、模型、录音和角色素材各有适用条款。自有代码的授权不等于整套安装包可商用或可再分发。详见[第三方声明](THIRD_PARTY_NOTICES.md)。
- 已发布的 [v1.3.0](https://github.com/taoshur/dafiyu-qq-desktop/blob/v1.3.0/LICENSE) 保持原许可和原始下载文件。
