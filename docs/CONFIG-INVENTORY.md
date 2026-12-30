# 大肥鱼桌面端配置文件清单（Agent 修改指南）

## 4.15.0 · 桌面与人格

- 侧栏折叠状态保存在管理器 WebView 的 `localStorage` 键 `dafiyu.compactNav` 中，`1` 表示折叠。内嵌桥接面板沿用管理器主题，不改独立控制台偏好。
- 「设置 → 外观与资源 → 首页动效」使用同一 WebView 的 `localStorage`。开关 `dafiyu.homeParticles` 默认开启，`0` 关闭、`1` 开启。样式 `dafiyu.homeEffect` 支持 `fish`（鱼群）、`bubbles`（气泡）和 `petals`（樱花）。缺失或无效时显示鱼群。关闭动效不会清除样式，无需重启桥接。
- 每日用量响应新增 `day` 和 `weekRequests`。按本机日历日期从六天前到今天排列，沿用今日账本的请求去重规则。只在本地统计，无新增定时采样和模型请求。
- 新装 roles 仅包含大肥鱼.md 和使用说明。旧项目使用原 state/current-role.json，只有内容匹配原版且未启用的「小鲸鱼」「傲娇助手」不再显示。保留磁盘原件、自定义卡、唤醒词和当前模式。

## 4.14.0 · 日记、工具回执与网关启动

- 沿用 ownerQQ、白名单、socialV2.fastPath、socialV2.diary、socialV2.tools 和原有内置 DSH 授权。主人私聊的轻量新建日记需要启用快通道、允许日记与发送消息，并关闭日记自动发送。请求使用快通道密钥与模型，账本沿用 fast-reply，日记来源标记为 fast-diary。切换内置 DSH 登录方式不会切换快通道凭据。
- 轻量签名与纯文字说说使用 socialV2.fastPath，沿用 socialV2.tools.setSignature、postQzone、sendMessage、socialV2.signature.maxPerDay 及 socialV2.qzone 的 enabled、maxPerDay、minIntervalMs 和 ugcRight。自定义角色和复杂请求仍由完整工具处理。停用某项工具时两条路径均不得提交。
- 原项目 state/social-v2.json 的会话新增 signatureTimes、qzoneTimes 和 socialAttempts。前两项用于过去 24 小时内的提交限制，后一项保存最近 32 个操作标记。没有这些字段的旧会话按空记录读取。网关超时也保留尝试记录，避免休眠后重复提交。
- 日记继续保存在原项目 state/diary.db。轻量写入使用 diary_entries 与 diary_origins，同日已有记录不会覆盖。运行时回执按账号、会话、授权令牌与唤醒轮次隔离，无需迁移配置。
- 模型及环境清单按需读取 tools 的已知子目录，不新增清理范围。旧项目可留在原盘。
- 管理器仅对匹配清单和指定 Node 版本的 SnowLuma 启用 Rust 父进程。沿用 resourceMode，eco 模式保留节能参数。无需新增用户设置。
- 托管网关时，管理器 state/services.json 的 snowluma 记录包含 snowNode。state/snow-stop.json 保存每次启动的 PID、启动时间和退出密钥，与 bridge-stop.json 分开。DAFIYU_SNOW_STOP_KEY 只交给父进程。以上文件与密钥不可提交、打包或写到诊断报告中。
- 发行构建使用环境变量 DAFIYU_SNOW_BUILD_ROOT 指向带 .private-build 标记的独立授权构建目录。文件清单见 rust-manager/scripts/snow-runtime.json。标准完整版和完整版不可使用缺少 Rust 网关的输入，运行机器无需配置此变量。

## 4.13.0 · 内置 DSH 试用

4.13.0 R2 没有新增配置项。内置 DSH 自动精简历史消息快照，并在已授权范围内选择工具。并发快回复的收尾检查沿用当前会话的已读权限，无需改动唤醒规则、模型或费率。详见[私聊缓存与并发收尾](../rust-manager/harness/README.md#4130-私聊缓存与并发收尾)。

### 授权持久化与私聊工具

- 管理器配置中的 `embeddedHarness` 选择内置或桌面 DSH，`harnessAccount` 仅在内置模式下决定使用账号（true）或 API（false）。在智能体页面确认切换。切换到另一桥接项目需重新确认。账号凭据由官方授权组件管理，不写入桥接配置。
- 管理器仅在用户确认切换后尝试应用。连续两次采样确认空闲、进程归属一致且依赖就绪才重启。最长等 5 分钟，超时保留选择，到「服务控制」手动重启即可。关闭管理器会结束等待。
- 私聊工具分流最多检查同一会话最近 12 条记录，时间范围 3 分钟。只用对方来信判断追问，跳过撤回和自己的回复。会话时间使用毫秒时间戳。分流结果只影响工具可用性和提示，不授予写权限。
- 内置版按需展示当前已授权的部分工具，读取完整提示或遇到工具错误后可重新取得已授权列表。普通文字、摘要、记忆提取继续走原配置。

- 记忆候选交给桥接自动处理。桌面端已移除候选人工判定和旧审核设置写入，仍可读取旧审核记录、解锁编辑事实与事件、单独处理人格成长。迁移保留原记忆库与配置。
- 兼容接口以 src/main/ipc/contracts.js 为准，构建时比对预加载入口，启动自检再核对注册清单。修改接口后需重新生成界面、兼容进程和 channels.tmp，再编译管理器。

总览由 Rust 增量读取本机用量账本，计价沿用桥接的模型费率和峰谷规则。服务状态稳定后会降低轮询频率，端口归属或进程发生变化时立即复查。安装向导保留全新安装和接入已有环境，旧数据迁移与消息引擎独立。

- 管理器读取 `state/token-usage.jsonl`，按本地日历日汇总。跨日、账本轮换、裁剪、尾行续写或配置变化时重新核对。计价默认值由 `scripts/prepare.cjs` 从桥接 `model-prices.js` 导出为构建输入 `prices.tmp`，自定义费率仍由 `config.json` 的 `pricing` 覆盖。
- `core/prepare-entry.mjs` 为随包桥接和已知原版生成可迁移的 `bridge-*.br`，与 `full-engine.mjs`、`resident.mjs` 及随包桥接配套构建。修改任一项后重新生成并核对四种场景。自定义源码仍执行逐段校验，不以随包源码覆盖用户文件。
- `scripts/runtime-files.cjs` 仅筛选构建时复制的依赖文件。更新依赖时检查保留清单、许可声明、Node 模块加载、Python 服务和内置 DSH 端到端测试。

侧栏新增「智能体」。查看运行状态和用量不会主动唤醒内置服务。「检查连接与预设」会唤醒服务并核对 `qq-chat-v2`。CPU 和私有内存只统计内置 DSH 主进程，今日用量和估算费用涵盖整个桥接。

- 「模型与上下文」可调整模型、推理强度、私聊和群聊的轮换阈值，以及内置服务的空闲释放时间。处理消息或工具任务时会等待任务结束。
- 「工具权限」可管理绘画、翻唱、联网搜索、空间图片和空间回复。工具仍受原有白名单、账号和本机配置限制。保存后到「服务控制」重启回复服务。
- 「会话」可按 QQ 号或群号查找。桌面会话只读。内置会话换新后，下次对话会建立新上下文，长期记忆、未读和唤醒设置保留。
- 「隔离试聊」使用当前人格卡（沿用注入上限，最多 12,000 个字符）、手填临时记忆和最近 4 轮试聊。确认后会将这些内容及新消息发给官方模型，产生 API 费用，单独显示本轮估算。试聊只模拟工具，不发送 QQ 消息，也不读写正式记忆库。离开本页会清空试聊记录。

在「智能体 → 模型与上下文」选择内置 DSH 的授权方式。首次启用内置版时，重启回复服务生效。之后切换账号或 API 时，管理器会记住选择，等待自己托管的桥接空闲后重启。运行状态会显示正在使用的方式。桥接已停止时，下次启动生效。外部启动的桥接、无法核验身份或持续忙碌的服务需要手动重启。

- **官方 API** 默认使用「对话」里已启用的 DeepSeek 官方快通道密钥，按 API 计费。原桌面配置中的账号选项不再覆盖这个选择。
- **DeepSeek 账号** 点击「登录 DeepSeek 账号」，在系统浏览器完成官方授权，回到管理器选择「使用账号」并确认。此方式不要求先配置 API Key。切回 API 或桌面版并重启回复服务后，可检查并退出内置账号。
- 账号、API 和桌面版各自保留 DSH 会话。内置选模失败不会自动改用其他授权方式。「隔离试聊」仅支持 API。快通道和记忆提取仍按原配置独立调用，切换智能体不会一并切换这些费用。桥接用量为估算，实际消费以相应服务的账单为准。

私聊收到图片时，首答前的等待工具会把模型阅读时间算进静默时间，最多额外等待 1.2 秒。此限制只适用于最近一条尚未回应、仍在未读队列的私聊图片，不改变群聊和回复后观察规则。

内置服务按项目独立存放 DSH 会话，沿用原桥接的人格、记忆、日记与聊天配置。已有桌面会话不会合并。切换桥接目录时需重新确认启用。试用版仅提供 QQ 专用预设，不包含独立桌面窗口、Office 或语音输入。

| 项目 | 位置和行为 |
| --- | --- |
| 内置开关 | 管理器 `%APPDATA%\dafiyu-desktop\config\config.json` 的 `embeddedHarness`，缺省为 `false`。更换项目目录会重置。 |
| 模型配置 | 桥接 `config.json` 的 `socialV2.fastPath`。要求 `enabled` 为真、密钥非空且地址为 `https://api.deepseek.com` 或其 `/v1` 路径。若修改为不支持的地址，请先关闭内置选项，否则回复服务下次启动会被拦截。 |
| 会话索引 | 内置模式使用项目的 `state\sessions-harness.json`，桌面模式使用 `state\sessions.json`。 |
| 独立目录 | `%APPDATA%\dafiyu-desktop\harness\<项目路径摘要>`。按项目实际路径的小写形式计算 SHA-256。移动项目会启用新的目录。 |
| 设置页检查 | 保存并重启回复服务后，点击「检查内置连接与 QQ 预设」。检查会启动后台服务并读取预设列表，不发送聊天内容。 |

### 智能体配置项

下表列出桥接项目 `config.json` 的字段。管理器只保存修改过的字段，若项目或配置已变更，请刷新后再编辑。

| 字段 | 用途 |
| --- | --- |
| `dsh.model`、`dsh.reasoningEffort` | 项目共享的 DSH 模型和推理强度。自定义供应商的模型名只读 |
| `socialV2.contextRotate.enabled` | 自动轮换开关，默认开启 |
| `socialV2.contextRotate.privateMaxTokens`、`socialV2.contextRotate.maxTokens` | 私聊默认 80,000，群聊默认 150,000。页面允许 20,000 至 1,048,576 Token，游戏沿用独立设置 |
| `harnessIdleSeconds` | 内置 DSH 空闲释放时间，页面可选 3 至 300 秒 |
| `socialV2.tools` | `draw`、`sendVoice`、`qzoneImages`、`qzoneReply`、`webSearch`。缺省时语音关闭。搜索开关仅控制内置 DSH 的搜索组件 |

## 4.12.0 · 一体化管理

- 总览可启动大肥鱼，QQ 需要验证时可直接打开本机登录页。暂停回复保留 QQ 连接，停止托管与重启回复服务分别操作。
- 「对话」管理快速模型、好友申请、聊天行为、访问范围和会话。「人格」集中放置角色与黑话词库。「能力」收纳翻唱和平台活动。
- 「监控」查看性能、用量与费用、日志和组件状态。「设置 → 高级控制台」保留两套原始管理页面。
- 今日收录只统计本机记忆库中当天收到的消息。今日用量按本地自然日统计账本中带时间的请求，不分摊累计基线。费用按模型价格表估算，最终以服务商为准。
- 聊天行为、会话、人格及用量详情按需加载本机桥接页面，需要桥接在线。自定义旧控制台可能显示完整导航。登录由本机 QQ 网关处理，管理器不保存二维码或代填密码。

## 4.11.0 · 记忆与私人日记

- 开启提取后，记忆自动整理。大肥鱼根据来源和时间保留可靠信息，证据不足的记录先留在后台。日常无需审批，仍可解锁编辑或删除错误事实。
- 私聊按话题和对话场景控制记忆篇幅，优先保留完整条目。记忆页可以查看进行中的计划、历史失败标记与体检结果。性能监控显示直接快回复选出和带入的记忆条数。
- 4.13.0 私聊快回复按本轮需求分配输出上限。日常仍为 120 Token，明确要求详细说明时为 420，识别到讲题时最多 640。讲题追问只查当前私聊最近 15 分钟内连续的消息，最多 16 条，受原历史条数限制。清晰标注的中序、后序序列可在本机验算先序（2 至 26 个不重复英文字母），无额外模型调用。无需开启新开关。
- 主人私聊明确催写时，即使用“快去写吧”接上刚才的日记话题，也会交给有日记工具的智能体。询问进度只核实当前账号、当前会话和对应日期的保存状态，不因催问自动重写。切换话题、撤回或超过 15 分钟后，不再用旧话题判断催写。
- 写不写、写什么、写多长由大肥鱼决定。没有打卡任务，日记不会自动发送到 QQ，也不会直接写成长期事实。长文可独立滚动。

原来的记忆库路径、历史消息、事实、事件与手动修改继续沿用。启用 socialV2.memory.ingest 和 extract 后，4.11 托管桥接统一经过后台判断。旧 autoReview.enabled 和 observeOnly 字段保留，不再决定是否需要人工确认。仍沿用 minConfidence 和 maxPerDay。自动候选最长观察 14 天，到期后在整理时归档，保留原始记录。外部导入资料不自动转成事实。人格成长、好友权限和工具授权与事实整理分开。

私人日记沿用 socialV2.diary.enabled 与 tools.diary。相同日期再次写入仍更新同一篇。已标记账号与会话的新日记可为同一账号、同一会话的后续写作提供至多两篇短摘录。无来源的旧日记只留在本地查看。每篇正文上限 5000 个 UTF-16 单元。

私聊直接快回复按场景限制长期记忆。问候不带入，普通聊天需匹配话题，估算上限为 150 Token，追问为 200，情绪或偏好为 300，明确回忆为 600。仍受 injectBudgetTokens 和总上下文剩余空间限制。这些上限只针对长期记忆，不能用来估算整次请求的账单。

## 已发布版本与历史配置

以下基础配置适用于 **大肥鱼管理器 4.15.0 Rust 标准完整版** 和随包 QQ Bridge（基础版本 `0.2.0-r4-custom.10`，集成 Rust 4.15.0）。接入旧版或定制版时，先核对运行目录下的 `package.json` 和实际配置。旧版可能不认识新字段。

[私聊上下文与用量](#context-490) · [迁移与设置](#migration-490) · [诊断与重试](#diagnostics-480) · [接入与备份](#setup-and-backup) · [抖音](#douyin) · [翻唱](#singing) · [绘图](#drawing) · [记忆与自动操作](#memory-controls) · [配置示例](../vendor/qq-bridge/config.example.json)

<a id="context-4100"></a>

## 4.10.0

- `socialV2.fastPath.dynamicPersona` 默认启用。识别大肥鱼既有章节后，私聊和群聊快回复按场景选取原文。设为 `false` 可恢复按原顺序截取。自定义卡无法识别时沿用旧预算，带条件标签的卡优先执行标签规则。`roleChars` 仍限制最终长度。请勿在卡片中放置密钥或私密内容。
- `socialV2.fastPath.mergePrefaces` 默认启用。仅当收到单独的「我跟你说」「跟你说个事」「我跟你讲」「有件事想跟你说」时，Rust 私聊最多等 380 毫秒接下句。两条原消息分别保存。设为 `false` 关闭。
- 多话题选择基于本会话近期有效消息和原有工作记忆。时间范围只决定何时提供参考，不会创建提醒、给好友发消息或删除原始记录。
- 服务页的“性能监控 → 对话分析”显示本次启动后最近最多 128 条路由中的已确认快回复，分别列出 Rust 直接处理和兼容组件的数量。详情最多展示 10 条有上下文统计的样本。字符数按 UTF-16 计，Token 取自模型实际返回值，各项独立求平均。缺失值显示为横线，真实的零保留。重启后路由窗口清空，历史用量仍可在控制台账本查看。清理入口已独立到“服务 → 存储管理”。

### 4.10 合并功能的范围

- 私聊快回复按场景分配人设、近聊、记忆和摘要的空间。寒暄、日常、追问、回忆和情绪场景分别以 1200、3000、3650、3900、4200 个 UTF-16 单元为参考。先保留人设与近聊，再为记忆和摘要分配余量。因此长自定义卡可超过参考值。模型的实际 Token 仍以服务返回为准。
- 在本会话可见的最近 48 条对方消息、14 天内查找明确的偏好变更及安排取消或改期，仅对本次上下文筛选。提到约定时，可引用最近 7 天内自己的相关说法，不视作已完成。关系提示仅计入可见的来回对话。情绪延续限于半小时内的短接话。没有新增画像表或改写旧事实。
- 原有 `socialV2.proactive` 规则继续生效。定时主动联系在本地时间 23 点至次日 8 点暂停，连续发出且未获回复的消息按 1、6、24 小时退避。私聊忙碌提示最多持续 3 小时。明确的免打扰与解除指令取自最近 64 条可见记录，超出窗口后不保证保留。收到新消息、工具结果、空间通知和人工操作不按此规则静默。
- 同一请求内，重复引用复用已取得的图片，内容相同的图片只送一次。长截图提示模型分段阅读，识别质量取决于现有视觉模型。私聊追问可引用近 12 条内、半小时内最近一条附图的 QQ 文字说明。没有新增图片落盘、OCR 服务或模型请求。自动表情采用 90 秒会话间隔、同款 10 分钟避让，仅在各自进程内保留。
- 本机绘图、翻唱和成品整理共享用户级 Windows 命名管道。渲染最多等待 90 秒，整理遇忙即停。曲库页按需调用系统目录中的 `nvidia-smi.exe` 查看可用显存，未安装时不影响原有渲染。外部独立启动的第三方程序不参与排队。

### 存储管理和构建归档

- “扫描本机目录”只统计逻辑大小，最多检查 5 万项。记忆库主文件可能也计入桥接状态，避免相加。手动或每日清理仅处理两种 30 天以前的轮换日志、7 天以前与正式文件逐字节相同的指定临时 JSON，以及 7 天以前的专用绘画暂存。每日清理默认关闭，偏好在管理器数据目录的 `config/storage.json`。开启后，管理器运行期间每 24 小时检查一次。
- “核对缓存”通过当前设置执行只读查找。只考虑共享、主人及好友曲库中名称满足 `sing-dafiyu-<20 位小写十六进制>.mp3` 的旧成品。保留 7 天内文件、硬链接、当前命中项、未核对出有效成品的整库，以及已知配置、会话、最近点歌、定稿和回退清单中引用的成品。自定义目录外部清单无法自动发现，操作前仍需核对。
- “移出待整理成品”重新核对预览，并在按文件校验后移入原目录下的 `.dafiyu-retired`。文件仍占空间，不会自动删除。可通过“查看可恢复成品”恢复，遇到同名文件跳过。若过程中断，重新核对结果。整个流程不会移除源歌曲、模型或私人记忆。
- 标准版 `scripts/build.ps1 -Standard` 在 `rust-manager/dist/releases/<版本号>` 归档安装包、SHA256 校验文件和管理标记。只保留两个最新的受管版本，同一版本重建时替换其归档。未标记、校验不符或额外放入其他文件的目录会受到保护。脚本不扫描桌面、下载目录或既有的旧版存放位置。

<a id="context-490"></a>

## 4.9.0 私聊上下文与用量

**已有机器人可以沿用原配置，不必复制整份示例。** 先在管理器设置核对当前 QQ Bridge 目录，再编辑该目录下的 `config.json`。以下字段都在 `socialV2` 内。原样接入的旧桥接或自行修改的入口可能有不同默认值。

| 字段 | 随包默认值 | 调整建议 |
| --- | --- | --- |
| `fastPath.maxCharsPrivate` / `fastPath.maxChars` | 160 / 120 | 私聊和群聊的来信长度上限，与历史消息条数分开计算。 |
| `fastPath.historyCount` | 未设置 | 私聊默认按场景决定。已有值会限制窗口，例如设置为 8 后，追问最多也只带 8 条。群聊默认 10 条。 |
| `context.recentLimit` | 100 | 近期消息缓存容量。缩小后可供回看的历史也会变少。 |
| `summary.enabled` | `true` | 是否自动生成会话摘要。快速模型需要支持结构化 JSON 输出才能提交新版私聊摘要。 |
| `summary.everyTurnsPrivate` / `summary.everyTurns` | 5 / 20 | 分别按私聊和群聊回合计数，范围 2 至 200。 |
| `summary.maxInputMessages` / `summary.maxChars` | 40 / 800 | 分别限制单次送去生成摘要的消息数和保留的摘要长度。范围分别为 10 至 100 和 200 至 2000。 |
| `memoryDigest.enabled` / `memoryDigest.everyTurns` | `true` / 10 | 人物印象整理开关与周期。与长期记忆提取、审核开关分开。 |

常驻 Rust 私聊和兼容组件的快速回复共用上下文选择器。以下是每次请求携带的历史消息条数上限，包含双方发言，不含当前消息。字符预算可能进一步缩短窗口。

| 场景 | 历史上限 | 记忆及摘要 |
| --- | ---: | --- |
| 寒暄 | 3 | 不带摘要和记忆 |
| 日常 | 8 | 精简摘要和相关记录 |
| 追问 | 12 或 22 | 保留未完成事项及话题 |
| 问旧事 | 8 | 增加长期记忆的可用篇幅 |
| 情绪表达 | 14 或 24 | 允许引用当时的情绪，不能据此断定当前心情 |

纯表情、简短应答和寒暄优先承接最近 15 分钟内的交流，最多带 6 条、约 400 个 UTF-16 单位，仍受场景上限和用户设置约束。此类快回复跳过长期记忆检索和旧摘要，保留近期情绪线索。普通私聊按话题筛选结构化记忆，明确回忆旧事时放宽筛选。动态记忆排在近聊之后，减少对请求前缀的影响。

内置 DSH 可识别同一私聊 10 分钟内针对单张图片的连续追问，最多向前检查 3 条来信。需要开启消息快照、查看近期消息、读图和发送等相应权限。出现撤回、换话题、序号中断或媒体不匹配时停止回溯。追问优先沿用会话里的图，必要时按原消息 ID 再读取。重复发送内容相同的图片时，模型请求只保留本次图片和先前的文字，原始会话不变。纯翻译请求保留原图分辨率。涉及其他动作的复合请求仍走原工具流程。

总览按当日账本计算输入缓存命中率，分母为命中、未命中和写入的输入 Token 之和。账号与官方 API 的金额均按管理器价目表估算，缺少提供方或未识别的提供方计入其他。实际结算以服务商账单为准。

追问和情绪场景在工作记忆有效、摘要存在且距上次整理不超过 5 条来信时使用较短窗口。明确回指原话、缺少近期摘要等情况可扩大窗口。保留原有 `socialV2.context.recentLimit`，`socialV2.fastPath.historyCount` 如已明确设置则作为上限。`roleChars` 和 `memoryChars` 限制人设与记忆文本的 UTF-16 长度，不等于 token 数。窗口缩短不会清空原聊天记录或 SQLite 记忆库。

常驻 Rust 私聊沿用 `socialV2.summary`、`socialV2.memoryDigest` 和 `socialV2.memory`。寒暄和本地工具指令不推进摘要和印象计数。摘要、印象同时到期时合并为一次请求，费用记在摘要通道。摘要成功后在 `state/social-v2.json` 对应会话下保存可选的 `dialogWork` 字段。话题、跟进和情绪限同一账号和会话使用，有效期 24 小时。摘要增量游标仅用于识别已整理的消息。缺失或无法匹配时回到原有受限窗口。该字段过期不等于删除原摘要。兼容组件独立运行的后台任务仍沿用原整理流程。

快通道私聊可在角色卡中自愿标记片段，例如 `<!--qq-if:owner-->管理员专属语气<!--qq-end-->`、`<!--qq-if:friend-->普通好友语气<!--qq-end-->`、`<!--qq-if:画画|水彩-->与绘画有关的设定<!--qq-end-->`。不嵌套。未标记内容始终保留到角色长度上限。其他通道可能读取完整角色卡，标记只用于节约上下文，不能作为权限控制或放置秘密的依据。

在「监控 → 用量与费用」打开用量页。费用按现有本机账本和价格表估算，实际扣费以服务商账单为准。全局使用所有已归属会话，私聊按当前返回的会话列表汇总。列表截断时会标明范围。

> 先从「设置 → 常用设置」核对当前目录。只修改用户指定的配置项，保留其他字段。
>
> 路径中的 `<用户>` 需要替换为实际 Windows 用户名。  
> 不要复制、打印或提交任何 token、key、cookie、密码、ownerQQ 明文。

---

程序默认安装到 `%LOCALAPPDATA%\Programs\Dafiyu Rust`，可自选。下表中的组件目录为示例，实际以管理器保存的路径为准。全新部署使用[随包配置模板](../vendor/qq-bridge/config.example.json)，接入已有机器人请保留原配置。

<a id="migration-460"></a>
<a id="migration-480"></a>
<a id="migration-490"></a>

## 升级后，先确认正在使用哪个项目

1. 打开「设置 → 常用设置」，核对 `repoRoot` 和 `snowlumaRoot`。两个目录可以在不同盘。桌面配置仍在 `%APPDATA%\dafiyu-desktop\config\config.json`。
2. 对已保存完整桌面配置、路径有效且使用 `0.2.0-r4` 或 `0.2.0-r4-custom.1` 至 `.9` 的 1.x 项目，管理器首次正常启动时会检查迁移条件。退出旧管理器、停止桥接并停用旧自动拉起任务。通过检查后，管理器复制并核验数据，成功后才切换到新目录。详见[迁移判断](../rust-manager/src/migration.rs)。
3. 如果已迁移，在新项目里修改配置。选择「原样接入」时继续修改原项目。打开「设置 → 数据与设置迁移」可以检查或切回原项目。两边之后产生的消息各自保留。
4. 在当前项目的 `config.json` 核对 `socialV2.memory.dbPath`，默认记忆库为 `state\memory.db`。先在记忆页核对数量和最近记录。单独导入数据库会替换目标库，不能合并两份记录。

<a id="diagnostics-480"></a>

### 迁移暂停或服务未就绪时

在「服务 → 诊断中心」点「一键诊断」。检查在本机进行，不会把消息提交给模型。复制或导出的 JSON 报告仅包含版本、时间及预设的检查结果和操作入口。分享前请核对文件，不要附带原始配置、聊天记录或迁移清单。

| 现象 | 核对位置 | 建议操作 |
| --- | --- | --- |
| 总览提示迁移暂停 | 原桥接的 `state\bridge.lock`、`consolePort` 和 `dsh.baseUrl` | 正常停止旧桥接和自动拉起任务，保留锁文件，再到总览重试。进程仍存在、端口忙或锁状态变化时会继续暂停。 |
| 已切换到新项目 | 新项目上一级的 `verified.json`、桌面设置的 `repoRoot` | 在设置核对迁移数量，确认路径、角色与记忆。不要修改校验清单。切回原项目不会合并两边的新消息。 |
| 旧管理器仍在 | 旧程序目录和 `%LOCALAPPDATA%\Dafiyu-Backups\legacy-*` | 安装器只自动处理符合条件的 1.2.5、1.3.0。程序备份包含程序文件及可用的桌面配置等，不能代替机器人数据备份。 |
| 网关在运行但没有回复 | QQ 登录状态、`snowluma.wsUrl`、`snowluma.accessToken` 和白名单 | 确认账号在线、桥接已连接，再检查该会话是否允许回复。 |
| 快速通道配置不完整 | `socialV2.fastPath` 下的 `enabled`、`baseUrl`、`model` 和 `apiKey` | 在当前桥接的配置中核对。诊断只检查是否启用和必要字段是否填写，不会测试模型服务。 |
| 提示有待补写消息 | 项目内的 `state\memory-pending.sqlite` 和实际记忆库 | 保留队列，检查数据库路径和写入权限。补写原消息与重试模型提取是两项操作，不要为清零而删除队列。 |

### 常用配置速查

| 你想调整的功能 | 应检查的字段或文件 |
| --- | --- |
| 节能、均衡或高性能 | 桌面设置 `resourceMode`。不影响迁移，也不切换消息引擎。 |
| 主人私聊点歌、画图 | 桌面设置 `residentTools`，并核对桥接的 `ownerQQ` 和对应工具权限。 |
| 回复、快速通道和 DSH | 桥接的 `socialV2.enabled`、`socialV2.fastPath` 和 `socialV2.agentPreset`。随包预设为 `qq-chat-v2`。 |
| QQ 空间提醒与防重 | 沿用 `socialV2.qzone.watch`。保留 `state/feed-progress-*.json` 和 `state/qzone-actions.json`。清除进度或回执可能导致重复处理。 |

性能页最近 128 条匿名记录仅存在于桥接内存中。空间提醒单独保存在项目的 `state/space-inbox-账号-主人/` 和 `state/space-pending-账号-主人.json`。其中包含本地提醒摘要和必要标识，不能公开。不同账号之间不共享队列。切回原项目后，请分别保留两边产生的新数据。

无需新增引擎选择字段。旧配置中的 `nativeText`、`nativeFull`、`nativeResident` 等标记可以原样保留。手动修改前先备份，避免整份覆盖，尤其要保留自定义路径和工具权限。

## 0. 修改前必须遵守的规则

### 允许修改

```text
管理器 config.json
qqbridge config.json
qqbridge roles/*.md
qqbridge 角色预设 / 工具预设（确认不是上游自动生成文件）
```

### 只能通过界面修改

```text
SnowLuma WebUI 设置
DSH 的模型、凭据、插件配置
```

### 永远不要直接修改

```text
state/*.db
state/*.db-wal
state/*.db-shm
logs/*
*.credentials.yaml
SnowLuma/config/webui.json 的 passwordHash/passwordSalt
QQ / SnowLuma 的登录凭据、cookie、accessToken
```

### 任何修改前

```text
1. 备份 config.json
2. 备份 roles/
3. 核对实际数据库路径，按下文选择一致性快照或停服备份
4. 确认目标服务已停止，或修改后明确重启
5. 修改后做 JSON 解析检查和端口健康检查
```

### 绝对禁止

```text
把配置里的 token/key 放进聊天、日志、Issue、截图
把生产配置发给第三方模型
把用户 A 的记忆/角色/配置复制给用户 B
```

---

# 1. 组件与路径总览

| 组件 | 默认路径 | 说明 |
|---|---|---|
| 管理器数据 | `%APPDATA%\dafiyu-desktop` | 管理器自己的设置、日志、状态 |
| 管理器配置 | `%APPDATA%\dafiyu-desktop\config\config.json` | 路径、主题、控制开关 |
| 管理器日志 | `%APPDATA%\dafiyu-desktop\logs\app.log` | 排障用，不要编辑 |
| 管理器状态 | `%APPDATA%\dafiyu-desktop\state` | 任务、控制记录，不要编辑 |
| qqbridge | `C:\Users\<用户>\qq-bridge` | 机器人桥接主目录 |
| qqbridge 配置 | `<QQ_BRIDGE>\config.json` | 主要用户配置 |
| qqbridge 示例 | `<QQ_BRIDGE>\config.example.json` | 字段结构参考，不含用户密钥 |
| qqbridge 角色 | `<QQ_BRIDGE>\roles\*.md` | 角色卡 |
| qqbridge 状态 | `<QQ_BRIDGE>\state` | 数据库、日志、token，不要编辑 |
| SnowLuma | `%USERPROFILE%\SnowLuma` | QQ 运行时；确认全新安装后部署，已有完整运行文件时复用 |
| SnowLuma 配置 | `<SNOWLUMA>\config\*.json` | WebUI、OneBot、外观 |
| SnowLuma 数据 | `<SNOWLUMA>\data` | 消息/身份数据库，不要手工编辑 |
| SnowLuma 日志 | `<SNOWLUMA>\logs` | 排障用 |
| DSH 配置 | `%USERPROFILE%\.dsh\profiles\desktop` | 不建议手工改 |
| DSH 凭据 | `%USERPROFILE%\.dsh\.credentials.yaml` | 绝对不能读给外部 |

推荐用变量表示：

```text
QQ_BRIDGE = C:\Users\<用户>\qq-bridge
SNOWLUMA  = %USERPROFILE%\SnowLuma
MANAGER   = %APPDATA%\dafiyu-desktop
DSH_PROFILE = %USERPROFILE%\.dsh\profiles\desktop
```

<a id="setup-and-backup"></a>

### 1.1 接入与备份

安装目录中的 `resources` 保存随包文件。正在运行的 QQ Bridge 读取 `repoRoot` 下的 `config.json`，SnowLuma 使用 `snowlumaRoot` 下的配置与数据。组件可以分布在不同盘。开发环境还应检查 `DAFIYU_REPO_ROOT` 和 `DAFIYU_SNOWLUMA_ROOT` 是否改变了默认路径。

**换管理器，保留原机器人**

1. 打开「设置 → 首次设置 → 打开安装与迁移向导」，选「接入已有机器人」。自动查找会参考已保存路径、运行中的进程和常见目录。搜索有范围限制，找不到时可指定文件夹查找。
2. 核对 SnowLuma 与 QQ Bridge 所属的同一套环境。可稍后配置 DSH。若要更换托管服务的目录，先在「服务」停止对应的旧实例。
3. 点「核对数据」，检查数据库路径和已识别表的记录数。选择「原样接入」只保存桌面路径。再到「记忆 → 长期记忆 → 真实记忆（只读）」核对内容。原登录数据存在不代表 QQ 会话仍然有效。

**选对备份方式**

| 操作 | 实际范围 | 恢复前要确认 |
| --- | --- | --- |
| 桌面「数据备份」 | 默认写到 `<QQ_BRIDGE>\backups\desktop-*`。按 `socialV2.memory.dbPath` 和 `socialV2.growth.dbPath` 定位，缺省均为 `state\memory.db`。两库相同只备份一次。另存存在的日记、文本引擎、记忆待写库及原有配置、角色、参考音和曲库索引。 | 在「数据与备份范围」检查路径和最近清单。校验通过只代表收录项通过。缺失项、整套曲库、辅助音色、模型、空间待处理队列和 SnowLuma 数据仍需单独核对。恢复演练不会写回原库。 |
| 「导入旧 qqbridge 记忆库」 | 对所选旧库创建快照，已有非空目标库会先备份，再用源快照替换目标。 | **覆盖恢复，不合并记录**。正常接入旧目录时无须导入。恢复前先停止写入并单独留存当前数据。 |

**保留现有环境**

- 4.9.0 不检查或下载管理器、QQ Bridge 更新，也不提供向导内的代码替换。接入只保存路径，原版桥接继续使用原来的功能和配置。需要新版桥接时可在独立空目录全新部署。
- 旧版本创建的 `component-backup-*` 属于历史备份，保留到确认无需恢复为止。新版本的常规数据备份与旧版升级备份范围不同。
- 处理 SQLite 时优先使用一致性快照。运行中的 `-wal` 可能含尚未合入主库的提交。勿单独复制正在写入的 `.db` 作为完整备份。备份目录可能包含账号、密钥、私聊内容和私人音色，禁止公开分享。

实现见 [接入向导](../src/main/migration.js)、[常规备份](../src/main/backup.js) 和 [旧库导入](../src/main/qqbridge-memory-import.js)。

### 1.2 安装包内置 SnowLuma 运行包

安装包带有：

```text
<安装目录>\resources\SnowLuma
```

确认「全新安装」后，仅在 `snowlumaRoot` 为空目录或尚未创建时复制内置运行包。默认目标如下，已保存的路径优先。

```text
C:\Users\<用户>\SnowLuma
```

规则：

- 只复制运行文件：`index.mjs`、`client/`、`native/`、`node.exe`、EULA/PRIVACY 等
- 不复制 `config/`、`data/`、`logs/`
- 同时找到 `node.exe` 和 `index.mjs` 时复用原目录。非空且运行文件不全时停止复制，先核实该目录的用途。
- 上游仓库已闭源，管理器不再提供 SnowLuma 在线组件更新
- SnowLuma 需要升级时，停止服务后手动替换运行目录，保留 `config/` 和 `data/`
- 源码构建安装包前，需要把官方 SnowLuma Windows 运行包放到 `vendor/SnowLuma`；该目录不提交到 Git

对应代码：

```text
src/main/bundled-snowluma.js
rust-manager/scripts/prepare.cjs -> vendor/SnowLuma
rust-manager/scripts/full.cjs -> stage/resources
rust-manager/installer.nsi -> dist/Dafiyu-Rust-Setup.exe
```

---

# 2. 管理器配置

文件：

```text
%APPDATA%\dafiyu-desktop\config\config.json
```

这是管理器自己的配置，不包含 QQ token。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `schemaVersion` | number | 是 | 当前为 `1`，不要随意改 |
| `repoRoot` | string | 是 | qqbridge 绝对路径 |
| `snowlumaRoot` | string | 是 | SnowLuma 绝对路径 |
| `embeddedHarness` | boolean | 否 | 在支持的构建中按需使用 QQ 专用 DSH，默认关闭。 |
| `dshExe` | string | 可后配 | DSH 可执行文件绝对路径。接入向导中留空时保留原设置。 |
| `ownerTitle` | string | 否 | 管理器显示的用户称呼 |
| `theme` | string | 否 | `dark` / `light` / `auto` |
| `onboardingDismissed` | boolean | 否 | 已关闭首次向导。再次打开请用「设置 → 首次设置」，无须清缓存。 |
| `controlEnabled` | boolean | 否 | 真实启停开关，默认关闭。启停操作前核对目标服务。 |
| `managerAutostart` | boolean | 否 | 管理器是否登录自启 |
| `botAutostart` | boolean | 否 | 管理器启动时是否拉起 SnowLuma/qqbridge |
| `autoRecovery` | boolean | 否 | SnowLuma 异常自动恢复开关 |
| `residentTools` | boolean | 否 | 主人私聊的本地命令权限，默认关闭。迁移副本保留此设置，手动改绑其他项目时重置。仍需检查用户身份、工具配置与调用频率 |
| `resourceMode` | string | 否 | `eco` 节能、`balanced` 均衡（默认）、`performance` 高性能。调整管理器采样、刷新和辅助进程空闲回收。高性能模式下普通主窗口关闭可保留 30 秒 |
| `bridgeRecovery` | boolean | 否 | 默认关闭。需开启真实控制且原 watchdog 已禁用或不存在，仅恢复确认过归属的托管桥接 |

### 修改注意

- `repoRoot`、`snowlumaRoot`、`dshExe` 必须是绝对路径。
- 常用设置中修改组件路径时，两个目录和 DSH 文件都要存在。单独修改称呼或关闭向导时无需重新选路径。
- `controlEnabled` 为 `false` 时，管理器只检测，不真实启动/停止。
- 不要根据用户口述的“用户名”猜路径；从管理器配置或实际目录读取。
- 不要把 `dshExe` 改成旧安装残留路径。

### 最小安全示例（脱敏）

```json
{
  "schemaVersion": 1,
  "repoRoot": "C:\\Users\\<用户>\\qq-bridge",
  "snowlumaRoot": "C:\\Users\\<用户>\\SnowLuma",
  "dshExe": "C:\\Users\\<用户>\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe",
  "ownerTitle": "爸爸",
  "theme": "auto",
  "onboardingDismissed": false,
  "controlEnabled": false,
  "managerAutostart": false,
  "botAutostart": false,
  "autoRecovery": false,
  "bridgeRecovery": false,
  "resourceMode": "balanced",
  "residentTools": false
}
```

---

<a id="douyin"></a>

### 2.1 抖音值班

抖音由桌面端管理。配置在 `<MANAGER>\state\douyin\config.json`，通过「抖音」页修改。该文件与 QQ Bridge 的 `config.json` 独立，修改后先回到页面检查已保存的状态。

| 配置项 | 用途与验证 |
| --- | --- |
| `enabled`、`schedule.enabled`、`schedule.intervalMinutes`、`schedule.maxRunsPerDay` | 模块总开关与定时值班。只需要手动查看时保留定时关闭。 |
| `judge.provider`、`judge.model`、`judge.minConfidence` | 判断服务及阈值。检查模型可用性，勿把密钥写入示例或日志。 |
| `memory.writeCandidates`、`memory.writeDirect`、`memory.autoApply` | 区分候选、直接写入和自动应用。允许直接写入前确认目标记忆库。 |
| `share.enabled`、`share.maxPerDay`、`share.cooldownMinutes`、`share.quietHours` | 分享限额和静音时段。静音按电脑本地时间计算，`23:00-08:00` 在 23 点开始、次日 8 点结束。 |
| `share.douyin.enabled`、`share.douyin.targets` | 互关分享及目标列表。目标包含个人标识，勿外传。 |
| `writes.comments`、`writes.dm`、`writes.autoComment`、`writes.autoDm`、`writes.requireConfirm` | 评论、私信及自动化权限，可能实际对外发送。 |
| `writes.commentMention.enabled`、`writes.mentionPollSeconds`、`writes.maxMentionRepliesPerDay` | 提及回复、轮询间隔和每日上限。排查时区分发现通知、生成草稿和提交结果。 |

Rust 版的 `cookie-rust.dpapi`、旧版的 `cookie.bin` 和临时文件 `douyin_cookie.txt` 属凭据，`activity.jsonl`、`mention-state.json`、`dm-state.json` 和 `share-queue.json` 属活动记录、去重状态和发送队列。勿把这些文件当配置改写。不要通过删除去重状态或试发真实评论来验证设置。

实现见 [抖音设置](../src/main/douyin/config.js) 和 [运行目录](../src/main/douyin/runtime.js)。

# 3. qqbridge 配置

文件：

```text
<QQ_BRIDGE>\config.json
```

参考：

```text
<QQ_BRIDGE>\config.example.json
```

## 3.1 顶层字段

| 字段 | 类型 | 说明 | 敏感 |
|---|---|---|---|
| `dsh` | object | DSH 端点、模型、鉴权 | 是 |
| `role` | object | 角色卡注入长度限制 | 否 |
| `snowluma` | object | SnowLuma 地址和 token | 是 |
| `ownerQQ` | number | 主人 QQ 号 | 是 |
| `sessionCwd` | string | DSH 工作目录；空为默认 | 否 |
| `workspaceTitle` | string | DSH 工作区标题 | 否 |
| `allow` | object | 私聊/群白名单 | 是 |
| `deny` | object | 私聊/群黑名单 | 是 |
| `allowAllWhenEmpty` | boolean | 白名单为空时是否放行；建议 `false` | 是 |
| `sendDelayMs` | number | 发送间隔基础值 | 否 |
| `questionTimeoutMs` | number | 提问等待超时 | 否 |
| `consolePort` | number | 本地控制台端口，默认 `3100` | 否 |
| `consoleToken` | string | 本地控制台 token | 是 |
| `pricing` | object | 模型价格表 | 否 |
| `security` | object | 安全拦截提示 | 否 |
| `slang` | object | 黑话学习 | 否 |
| `socialV2` | object | 二代仿真主配置 | 部分 |
| `webSearch` | object | 搜索服务配置 | 是 |

## 3.2 `dsh`

| 字段 | 说明 |
|---|---|
| `baseUrl` | DSH 本地地址，例如 `http://127.0.0.1:<port>` |
| `provider` | 模型提供方 |
| `model` | 默认模型 |
| `reasoningEffort` | 推理强度 |
| `authToken` | DSH 鉴权 token；敏感 |
| `authHeader` | 鉴权头名称 |
| `authPrefix` | 鉴权前缀，如 `Bearer` |
| `allowRemote` | 是否允许远程；默认 `false` |

注意：

- DSH 桌面版端口可能每次变化。
- 不要硬编码一个不存在的端口；优先让桥接的端点发现逻辑处理。
- 不要把 `authToken` 输出给用户或第三方 Agent。

## 3.3 `snowluma`

| 字段 | 说明 |
|---|---|
| `wsUrl` | OneBot WebSocket，通常 `ws://127.0.0.1:3001` |
| `httpUrl` | OneBot HTTP，通常 `http://127.0.0.1:3000` |
| `accessToken` | SnowLuma 访问令牌，敏感 |
| `wsAccessToken` | 本机 WS 单独使用的令牌，未设置时沿用 `accessToken`，敏感 |
| `followDiscoveredEndpoint` | 是否跟随自动发现端点 |
| `silenceWarnMs` | 静默告警阈值 |
| `launcherPath` | SnowLuma 启动器路径 |
| `homeDir` | SnowLuma 根目录 |

## 3.4 白名单与主人

```json
{
  "ownerQQ": 123456789,
  "allow": {
    "private": [123456789],
    "groups": [123456789]
  },
  "deny": {
    "private": [],
    "groups": []
  },
  "allowAllWhenEmpty": false
}
```

规则：

- `ownerQQ` 必须是数字，不建议用字符串。
- `allow.private` / `allow.groups` 是数字数组。
- 修改白名单会改变谁可以让机器人响应，必须先确认用户意图。
- 不要把陌生人 QQ 自动加入白名单。
- `deny` 优先级高于 `allow`。

## 3.5 `socialV2` 主配置

### 基础

| 字段 | 说明 |
|---|---|
| `enabled` | 回复总开关，设为 `false` 会关闭回复 |
| `autoReplyCheckMs` | 自动回复检查间隔 |
| `agentPreset` | 使用哪个 DSH 预设，默认 `qq-chat-v2` |
| `provideRecommendations` | 是否向模型提供推荐值 |
| `initialPromptMaxChars` | 初始提示词长度上限 |

### `socialV2.tools`

工具开关，全部为布尔值。  
大致包括：

```text
getPrompt
getUnread
getRecent
socialState
sendGroup
sendPrivate
reply
sendBurst
sendMessage
waitMessages
feedback
getMyRecent
getMessageDetail
getActiveMembers
setWakeConfig
markRead
memory
slangQuery
slangSubmit
getImages
getForwardMsg
sendPoke
listStickers
getStickerImage
sendSticker
setStickerRemark
stickerNote
collectSticker
getSelfImage
sendVoice
setSignature
postQzone
getQzoneFeeds
likeQzone
commentQzone
getQzoneDetail
sendImage
friendRequest
whitelistAdd
approveFriend
qzoneImages
qzoneReply
pokeStyle
draw
sendImageData
```

修改建议：

- 关闭某个工具只影响该工具，不要为了关闭一个功能把整个 `tools` 删除。
- 安全相关工具（`friendRequest`、`whitelistAdd`、`approveFriend`、`postQzone`）默认应保持谨慎。
- 不要开启 `setStickerRemark` 除非用户明确知道它会改 QQ 收藏表情备注。

### `socialV2.wake`

| 字段 | 说明 |
|---|---|
| `defaultMode` | `diving` / `active` |
| `preSleepWaitEnabled` | 是否强制睡前观察 |
| `preSleepWaitMs` | 睡前观察时长 |
| `sleepMinMs` / `sleepMaxMs` | 有限潜水范围 |
| `recommended*` | 给模型的推荐值，不是强制值 |
| `batchWindowMs` | 多条消息合并窗口 |
| `maxWakePerMinute` / `maxWakePerHour` | 唤醒限速 |
| `noActionLimit` | 连续无动作上限 |
| `maxWakeConfigReminders` | 唤醒配置提醒次数 |

### `socialV2.send`

| 字段 | 说明 |
|---|---|
| `burstEnabled` | 是否允许分条 |
| `burstMaxMessages` | 单轮最多条数 |
| `burstIntervalMinMs` / `MaxMs` | 分条间隔 |
| `longGapProbability` | 长间隔概率 |
| `maxSendPerMinute` / `maxSendPerHour` | 发送限速 |
| `maxMessageChars` | 单条最大字数 |
| `maxGapMs` | 最大发送间隔 |
| `gapBaseMs` / `gapPerCharMs` | 节奏计算参数 |

### `socialV2.wait`

| 字段 | 说明 |
|---|---|
| `defaultMs` / `minMs` / `maxMs` | 等待范围 |
| `defaultQuietMs` | 默认静默窗口 |
| `minQuietAfterNewMs` | 新消息后的最小静默 |

### `socialV2.proactive`

| 字段 | 说明 |
|---|---|
| `enabled` | 是否允许主动找话题 |
| `checkIntervalMinMs` / `MaxMs` | 主动检查间隔 |
| `idleThresholdMs` | 会话安静多久后考虑 |
| `probability` | 触发概率 |

当前示例：

```json
{
  "enabled": true,
  "checkIntervalMinMs": 900000,
  "checkIntervalMaxMs": 1800000,
  "idleThresholdMs": 300000,
  "probability": 0.9
}
```

注意：

```text
proactive 只是给模型一个主动机会
不代表它每次一定发消息
```

### `socialV2.sticker`

| 字段 | 说明 |
|---|---|
| `enabled` | 是否启用表情包 |
| `syncTtlMs` | 表情库同步缓存时间 |
| `maxListCount` | 最大列表数量 |
| `includeInPrompt` | 是否把表情清单注入提示词 |
| `promptMaxStickers` | 注入数量 |
| `collect.*` | 偷图收藏的限速和备注长度 |

### `socialV2.voice`

| 字段 | 说明 |
|---|---|
| `enabled` | 是否启用语音 |
| `dir` | 语音库目录 |
| `maxSeconds` / `maxBytes` | 语音限制 |
| `maxPerMinute` / `maxPerHour` | 频率限制 |
| `allowAbsolutePath` | 是否允许绝对路径；默认 `false` |
| `ffmpegPath` | ffmpeg 路径 |
| `autoReadback` | 自动回读确认 |

<a id="singing"></a>

### `socialV2.singing` 翻唱

编辑对象是 `<QQ_BRIDGE>\config.json`。下面只展示 `singing` 对象内部的示例值，合并时保留 `socialV2` 下的其他设置和原引擎配置。路径为空表示尚未配置。

```json
{
  "enabled": false,
  "installDir": "",
  "reference": "voice.wav",
  "engine": "rvc-v4",
  "ffmpegDir": "",
  "delivery": "file",
  "onlineMusic": false
}
```

| 字段 | 含义与修改方式 |
| --- | --- |
| `enabled` | 固定音色翻唱开关。私聊点歌还会检查 `socialV2.voice.enabled` 和 `socialV2.tools.sendVoice`，以及会话权限。单独启用翻唱不会放行所有会话。 |
| `installDir` | 可写的独立引擎目录绝对路径。安装包中的 `resources\singing` 提供源码，使用前复制到独立目录，并按[引擎指南](../engines/singing/README.md)准备模型、分轨程序和依赖。保留旧引擎以便切回。 |
| `engine` | 公开双遍引擎沿用入口名 `rvc-v4`。其 `engine.json` 中的 `renderer` 为 `seed-svc-dual`，由此识别双遍 Seed-VC。旧引擎的目录结构不同，勿仅凭入口名换模型。 |
| `reference` | 引擎目录下的主参考音文件名，例如 `voice.wav`。仅使用有权使用的 WAV，勿写绝对路径。主参考与辅助参考均应按私人数据保管。 |
| `ffmpegDir` | 包含 `ffmpeg.exe` 和 `ffprobe.exe` 的目录。指定时检查两个文件都存在。 |
| `delivery` | `file` 发送音频文件，`voice` 发送语音。随包配置示例选用 `file`，旧配置未指定时按语音处理。 |
| `onlineMusic` | 是否允许联网找歌。只使用本地曲库时保持关闭。 |
| `pitchByTitle`、`maxSeconds` | 可选。前者按歌名设置整数半音，范围为 −12 到 12。后者单独限制翻唱时长。保留已有的曲目设置，普通独唱可先使用自动选调。 |

「翻唱」页的设置表单只写入 `enabled`、`onlineMusic` 和 `delivery`。先在本地检查缺项、试听主参考、生成一首测试曲。QQ 侧设置在下次启动 QQ Bridge 时生效。生成成功与 QQ 发送成功应分别核对。

| 位置 | 用途 |
| --- | --- |
| `<QQ_BRIDGE>\tools\rvc-venv\Scripts\python.exe` | 翻唱使用的 Python 解释器 |
| `<QQ_BRIDGE>\audio` | 共享曲库及共享翻唱成品 |
| `<QQ_BRIDGE>\state\owner-songs` | 主人私有曲库，成品在其 `covers` 子目录 |
| `<QQ_BRIDGE>\state\friend-songs` | 好友点歌曲库，成品在其 `covers` 子目录。桌面曲库分开列出共享、主人和好友曲库。 |

主人私聊可以用 `/点歌 歌名` 搜索本地曲库。曲名相同时，在三分钟内回复编号或「选第二个」。选项只对原会话和点歌人有效，支持「取消点歌」和「再唱一次」。发送成功后才计入语音额度。管理器的缓存数包括历史版本，可复用数量只统计与当前配置匹配的成品。

如需回退，恢复原 `singing` 对象、原引擎和参考音，重启桥接后先做本地试听。不要把曲库和模型放入公开源码。实现见 [桌面翻唱页逻辑](../src/main/singing.js) 和 [桥接翻唱入口](../vendor/qq-bridge/src/dafiyu-cover.js)。

<a id="drawing"></a>

### `socialV2.imageGen` 本地绘图

| 字段 | 用途 |
| --- | --- |
| `enabled`、`provider` | 示例配置默认关闭。使用本地程序需显式指定 `provider` 为 `local`，并检查 `socialV2.tools.draw` 是否禁用。 |
| `installDir` | 本地绘图根目录的绝对路径。程序在 `runtime\sd-cli.exe`，模型在 `models` 下；与翻唱的 `installDir` 相互独立。 |
| `model` | `sdxs` 或 `z-image-turbo`。自画像、角色重绘、指定画幅与二次元风格需要 `z-image-turbo`。 |
| `apiKey` | 云端提供方可能使用。使用本地绘图无需填写云端密钥，保留既有敏感字段，勿复制到文档。 |

先核对 [绘图实现](../vendor/qq-bridge/src/local-drawing.js) 中对应模型的文件名。二次元风格额外需要 `models\loras\z-image-anime-v1.safetensors`。模型与程序均需另行准备。验证时区分本地生成、草稿和实际投递。遇到发送超时先确认收件状态，避免重复投递。

### 签名和空间工具权限

下表为桥接项目 `config.json` 中的字段。禁用工具后重启回复服务。工具仍受会话白名单、暂停状态和 QQ 网关能力限制。

| 字段 | 作用 |
| --- | --- |
| `socialV2.tools.setSignature` | 允许智能体通过 `qq_set_signature` 修改机器人自己的 QQ 签名，最长 60 字 |
| `socialV2.signature.maxPerDay` | 24 小时内修改上限，0 表示不限 |
| `socialV2.tools.postQzone` | 允许 `qq_post_qzone` 发布空间说说，正文最多 1,000 字，还需启用 `socialV2.qzone.enabled` |
| `socialV2.tools.getQzoneFeeds`、`getQzoneDetail` | 查看动态和详情，可与写权限分开配置 |
| `socialV2.tools.likeQzone`、`commentQzone`、`qzoneReply` | 分别控制点赞、评论和回复评论 |

网关回执仅确认对应操作。超时或结果不明确时先在 QQ 核对，避免重复发布。后台只读轮询遇到临时连接错误、读取中断或部分 5xx 错误时，在 20 秒总时限内最多再试一次。

### `socialV2.qzone`

| 字段 | 说明 |
|---|---|
| `enabled` | 是否启用空间 |
| `maxPerDay` | 每日发说说上限；0 表示不限 |
| `minIntervalMs` | 最小间隔 |
| `watch.enabled` | 是否轮询好友动态 |
| `watch.intervalMs` | 轮询间隔 |
| `watch.comments` | 是否轮询评论 |
| `watch.commentIntervalMs` | 评论轮询间隔 |

<a id="memory-controls"></a>

### `socialV2.memory`

| 字段 | 说明 |
|---|---|
| `engine` | 记忆引擎 |
| `dbPath` | 默认 `state\memory.db`。相对路径从 `repoRoot` 解析，绝对路径直接使用。更换路径不会自动搬迁或合并数据。 |
| `retrieval` | 是否检索注入 |
| `extract` | 是否抽取 |
| `ingest` | 是否入库 |
| `observeOnly` | **只生成候选，不自动写正式记忆** |
| `batchSize` / `idleMinutes` | 抽取批次/空闲参数 |
| `intervalMs` | 抽取周期 |
| `model` | 抽取模型 |
| `injectBudgetTokens` | 注入预算 |
| `recallV4` / `lifecycleEnabled` | V4 检索与生命周期 |
| `decayTauDays` / `dormantThreshold` / `archiveThreshold` | 衰减参数 |
| `recallBoost` / `protectImportance` | 召回/保护参数 |
| `sweepHours` | 清理周期 |

**核对原记忆**　以当前桥接 `config.json` 的 `socialV2.memory.dbPath` 为准。`<MANAGER>\state\memory-test.db` 是练习库。若原记录突然为空，先核对所选桥接、实际库路径和「真实记忆」模式，不要立即初始化或覆盖导入。更改前备份实际使用的库，[核对备份范围](#setup-and-backup)。

**影响自动行为的设置**

| 配置前缀 | 相关字段 | 核对方法 |
| --- | --- | --- |
| `socialV2.memory.autoReview` | `enabled`、`minConfidence`、`maxPerDay`、`kinds`（`fact`、`event`） | 在记忆设置检查允许的类型、阈值和每日上限。不要为了开启某一项功能顺带关闭 `observeOnly`。 |
| `socialV2.friendRequest` | `autoApprove`、`autoApproveMaxPerDay` | 关系到好友自动通过和私聊白名单。核对允许范围，保留原有 `allow`、`deny`。 |
| `socialV2.diary` | `enabled` | 桌面保存时同步更新 `socialV2.tools.diary`。日记库为 `<QQ_BRIDGE>\state\diary.db`，对记忆库做快照不会包含它。 |
| `socialV2.fastPath` | `enabled`、`baseUrl`、`model`、`apiKey`、`maxCharsPrivate`、`maxChars` | 私聊与群聊的默认短文本上限分别为 160 和 120。启用并配置本人的密钥后生效。工具请求和快速调用失败时转交 DSH。密钥仅在本机配置，排查时只报告是否已设置。 |

[私聊窗口、摘要和人物印象的默认值](#context-490)见本页开头。修改后核对保存的设置。需要加载新配置时，按此前运行状态重启 QQ Bridge。工具清单变化时还需重新加载 DSH 的 MCP 进程。

### `socialV2.growth`

| 字段 | 说明 |
|---|---|
| `enabled` | 是否启用成长 |
| `observeOnly` | 只观察 |
| `autoApplyExpression` | 自动应用表达 |
| `minEvidence` / `minDistinctDays` | 证据阈值 |
| `maxAutoDelta` | 单次最大变化 |
| `decayPerDay` | 每日衰减 |
| `dbPath` | 成长数据库 |

人格/成长基线不应由普通配置 Agent 擅自修改。

### `socialV2.fastPath`、`imageGen`、`tts`

这些可能包含 API Key 或 key 文件路径：

| 字段 | 敏感 |
|---|---|
| `fastPath.apiKey` | 是 |
| `imageGen.apiKey` | 是 |
| `tts.mimo.keyFile` | 是 |
| `tts.qwen.keyFile` | 是 |
| `voice.ffmpegPath` | 否 |

不要把 key 文件内容注入模型，只处理路径。

## 3.6 旧版配置

4.9.0 内置桥接只使用二代仿真。旧版 `social` 和顶层 `agentPreset` 不用于选择运行模式。原样接入旧项目时请保留这些字段，按该项目的版本文档操作。

## 3.7 `slang`

| 字段 | 说明 |
|---|---|
| `enabled` | 是否启用黑话 |
| `extractMinMessages` | 最少消息数才抽取 |
| `extractCooldownMs` | 抽取冷却 |
| `inferenceThresholds` | 推断阈值 |
| `injectMax` | 注入数量 |
| `learnerPreset` | 学习预设 |
| `autoResearch` | 是否自动搜索 |

## 3.8 `webSearch`

| 字段 | 敏感 |
|---|---|
| `provider` | 否 |
| `apiKey` | 是 |
| `apiKeyEnv` | 否 |
| `baseURL` | 否 |
| `model` | 否 |
| `maxUses` / `maxTokens` / `maxResults` / `timeoutMs` | 否 |

## 3.9 角色与预设

```text
<QQ_BRIDGE>\roles\*.md
<QQ_BRIDGE>\dsh\agent-presets\
<QQ_BRIDGE>\plugins\qq-agent-presets\
```

角色卡可以改，但：

- 不要改角色文件里的安全边界
- 不要把用户隐私写进角色
- 不要删除已有角色，先复制再改
- 角色卡过大时注意 `role.maxInjectChars`

---

# 4. SnowLuma 配置

## 4.1 `runtime.json`

```text
<SNOWLUMA>\config\runtime.json
```

| 字段 | 说明 |
|---|---|
| `webuiPort` | SnowLuma WebUI 端口，常见 `5099` |
| `hookAutoLoad` | 是否自动加载 Hook |
| `webuiHost` | WebUI 绑定地址 |
| `webuiTls.enabled` | 是否启用 TLS |
| `trustProxy` | 反向代理信任 |
| `logMaxTotalMb` | 日志总大小 |
| `logRetainDays` | 日志保留天数 |
| `logPerUin` | 是否按 QQ 分日志 |

## 4.2 `onebot_<uin>.json`

```text
<SNOWLUMA>\config\onebot_<QQ号>.json
```

| 字段 | 说明 |
|---|---|
| `mode` | OneBot 模式 |
| `networks.httpServers` | HTTP 服务端 |
| `networks.httpClients` | HTTP 客户端 |
| `networks.wsServers` | WebSocket 服务端，qqbridge 通常连接这里 |
| `networks.wsClients` | WebSocket 客户端 |
| `statusCommand` | 状态命令 |
| `historySync.enabled` | 历史同步 |
| `notifications.channelIds` | 通知通道 |

不要直接把 `networks` 里的 token 或其他鉴权字段发给模型。

## 4.3 `webui.json`

```text
<SNOWLUMA>\config\webui.json
```

包含：

```text
passwordHash
passwordSalt
mustChangePassword
generatedAt
updatedAt
```

这些是密码哈希，不是普通配置。

规则：

```text
不要手改
不要输出
不要复制
需要改密码时用 SnowLuma WebUI
```

## 4.4 `ui.json`

外观配置，通常通过 WebUI 修改：

```text
appearance.mode
appearance.accentPreset
appearance.density
appearance.uiScale
appearance.customCss
layout.*
pages.*
```

可以改外观，但不要删除 `pages` / `layout` 的完整结构。

## 4.5 其他

```text
consent.json       协议确认记录，只读
notifications.json 通知设置
release.json       版本元数据，只读
package.json       运行时元数据，只读
data/              消息和身份数据库，不要手工编辑
```

---

# 5. DSH 配置

路径：

```text
%USERPROFILE%\.dsh\profiles\desktop\cordis.yml
%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml
%USERPROFILE%\.dsh\profiles\desktop\compatibility.json
%USERPROFILE%\.dsh\.credentials.yaml
```

说明：

| 文件 | 用途 | 建议 |
|---|---|---|
| `cordis.yml` | DSH 主配置 | 通过 DSH 界面修改 |
| `cordis.patch.yml` | 补丁覆盖 | 只由 DSH/插件管理 |
| `compatibility.json` | 兼容信息 | 只读 |
| `.credentials.yaml` | 模型凭据 | 绝对不要读给外部 |

qqbridge 连接 DSH 使用的是：

```text
dsh.baseUrl
dsh.authToken
```

DSH 桌面版可能使用随机端口，必须使用实际发现到的端口，不要假设固定 `1679` / `3080`。

---

# 6. Agent 修改协议

把下面这段直接交给其他 Agent：

```text
你只能修改用户明确指定的配置文件。
修改前必须：
1. 核对管理器实际路径，参考对应版本的 config.example.json，只读取本次需要的字段
2. 只改必要字段，保留未知字段
3. 备份原文件，扩展名 .bak-<时间>
4. 检查 JSON 是否合法
5. 不改 state/、logs/、*.db、*.credentials.yaml
6. 不输出 token、apiKey、ownerQQ、cookie、passwordHash
7. 仅按用户授权和原运行状态重启需要重新加载配置的服务
8. 检查实际配置的端口、服务状态和脱敏日志，默认端口示例见下文
9. 失败时还原本次配置改动，保留新增用户数据
```

## 推荐检查命令

### JSON 合法性

```powershell
Get-Content -LiteralPath '<配置文件路径>' -Raw -Encoding utf8 | ConvertFrom-Json -ErrorAction Stop | Out-Null
```

### 备份

```powershell
$file = '<配置文件路径>'
Copy-Item -LiteralPath $file -Destination "$file.bak-$(Get-Date -Format yyyyMMdd-HHmmss)" -ErrorAction Stop
```

### 服务健康

以下示例使用默认端口。若改过端口，替换为当前值。端口连通后还需检查「服务」中的 QQ 登录与桥接就绪状态。

```powershell
Test-NetConnection 127.0.0.1 -Port 3000
Test-NetConnection 127.0.0.1 -Port 3001
Test-NetConnection 127.0.0.1 -Port 3100
```

---

# 7. 最小可用配置清单

如果用户要“从零配置大肥鱼”，至少需要：

```text
1. 管理器：repoRoot / snowlumaRoot / dshExe，按需启用 controlEnabled
2. qqbridge：dsh.baseUrl / dsh.authToken / snowluma.* / ownerQQ / allow
3. SnowLuma：QQ 登录完成，OneBot HTTP 3000 / WS 3001 就绪
4. DSH：模型凭据、provider/model
5. roles/ 下当前启用的角色卡
6. socialV2.enabled = true
7. socialV2.proactive.enabled = true  （如果允许主动找话题）
8. socialV2.memory.observeOnly = true（建议先保持）
```

普通聊天不需要开启主动发言、翻唱、绘图或抖音自动回复。

---

# 8. 配置字段修改优先级

```text
P0 不能错：
  repoRoot / snowlumaRoot / dshExe
  dsh.baseUrl / dsh.authToken
  snowluma.wsUrl / httpUrl / accessToken
  ownerQQ / allow / deny

P1 影响安全：
  allowAllWhenEmpty
  socialV2.tools.*
  socialV2.memory.observeOnly / autoReview
  socialV2.friendRequest
  抖音独立配置中的 writes / share
  socialV2.growth.observeOnly
  consoleToken

P2 影响行为：
  socialV2.proactive
  socialV2.wake
  socialV2.send
  socialV2.qzone
  socialV2.sticker / voice / singing / imageGen / diary

P3 只影响外观/体验：
  manager.theme
  SnowLuma ui.json
```

---

# 9. 禁止自动修改的内容

```text
state/memory.db
state/memory-test.db
SnowLuma data/*.db
SnowLuma config/webui.json 的密码哈希
%USERPROFILE%\.dsh\.credentials.yaml
任何 *.key / token / cookie 文件
```

---

## 10. 交接前核对

用户需要让其他 Agent 修改配置时，应提供：

```text
1. 本文件
2. 目标配置文件路径
3. 要修改的字段和期望值
4. 是否允许重启服务
5. 是否已经备份
```

Agent 不应该：

```text
猜路径
猜 ownerQQ
猜 token
读取凭据
覆盖 state
删除角色
自动改白名单
```

### 3.0.0 快速回复

可在桥接配置的 `socialV2.fastPath.stream` 中用布尔值指定流式接收。省略时，默认 DeepSeek 地址使用流式接收，自定义服务保留普通 JSON。兼容服务不支持流式用量回报时可设为 `false`。不需要更换 API 密钥、模型或原有角色。

### 4.0.0 独立文字引擎（历史记录）

- `snowluma.wsAccessToken` 可选，仅供本机独立文字引擎连接本机 WS。若不提供则沿用 `snowluma.accessToken`。两者均为敏感设置，不应提交。
- `state/text-engine.sqlite` 保存以账号、会话、消息键区分的文字记录和待入库消息。已处理的旧记录按 30 天期限分批清理，待写入内容保留。该文件与 `state/memory-pending.sqlite`、WAL、日志及备份均为私人数据。
- 4.0 完整桥接写入失败时使用 `state/memory-pending.sqlite`。按目标库绝对路径隔离，最多保留一万条，每 15 秒重试最多 32 条。队列磁盘本身不可写时无法保障补录。
- 1.x 用户参阅[接入与回退指南](UPGRADE-4.0.md)。

### 4.5.0 驻留桥接

沿用 socialV2.growth 的 dbPath、minEvidence、minDistinctDays、minSpanDays、maxAutoDelta、autoApplyExpression 和 enabled。首次接入旧版成长表时由兼容组件完成必要初始化。管理器保持 residentTools 原值，无新增权限。

state/feed-progress-账号-主人.json 仅保存进度和标识，不保存评论正文、媒体链接和访问令牌。保留最近 300 个动态标识、32 个评论区，每区最多 300 个评论标识。清除后下次成功读取会重建基线，期间内容不补发。state/resident-timers.json 增加按登录账号区分的 reply 定时项。旧版自发消息和有限睡眠时间项保持原格式。

### 4.4.0 统一消息桥接

沿用既有 socialV2.memory、qzone.watch、sticker、autoSticker、imageGen、singing 和 voice 配置。无需新增引擎开关。旧表中可缺少 trace_id，写入前在同一事务内检查可用字段。旧版提取失败记录由用户按批次重试。

管理器不再使用 nativeText、nativeFull、nativeResident、textWake、textMedia、textTools、textExtraction 选择运行方式。旧字段可以留在原始文件或备份中。设置接口和导出配置不包含这些字段，迁移、回退与启动不依赖其取值。保留原始记忆路径 socialV2.memory.dbPath，未指定时使用项目内 state/memory.db。

### 4.1.0 独立引擎与备份（历史记录）

桌面设置 textWake、textMedia、textTools 为布尔开关，默认关闭，只有 nativeText 开启时生效。更换 repoRoot 会将上述开关、nativeText 和 textExtraction 重置为关闭。分别控制额外群唤醒、媒体文字说明与主人私聊本地工具。启用群唤醒前核对原会话 triggers 和白名单。媒体内容只有类型和随消息附带的文字说明。独立引擎允许通过 socialV2.fastPath.textHistoryTurns 调整历史对话轮数，默认 10，范围 0 至 30。

桌面备份对已有 state/text-engine.sqlite 和 state/memory-pending.sqlite 创建一致性快照。导出的 ZIP 仍含私人聊天内容。不得将快照、账号设置、模型或桥接工作目录加入发行包。
