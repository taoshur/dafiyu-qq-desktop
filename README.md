# 大肥鱼桌面控制中心

大肥鱼管理器让你在 Windows 上管理 **SnowLuma、QQ Bridge 和 DeepSeek Harness（DSH）**。从启动机器人、检查 QQ 连接，到查看长期记忆、翻阅日记和配置点歌翻唱，都可以在同一个窗口里完成。

**v2.1.0 是在原有管理器基础上完成的一次 Rust 重构。** 新版沿用 1.x 的页面和操作方式，将桌面主程序从 Electron 迁到 Rust 和 Tauri 2，并为 QQ Bridge 加入 Rust 原生模块。重构的重点是降低后台内存占用，让服务状态刷新更及时，缩短停止托管服务时的等待时间。

**[下载 v2.1.0 标准完整版 · Windows x64](https://github.com/taoshur/dafiyu-qq-desktop/releases/download/v2.1.0/Dafiyu-Rust-Setup.exe)**　[发布页与校验文件](https://github.com/taoshur/dafiyu-qq-desktop/releases/tag/v2.1.0)　[版本说明](docs/RELEASE-2.1.0.md)　[配置文件清单](docs/CONFIG-INVENTORY.md)　[翻唱配置](engines/singing/README.md)

> **从 1.x 换过来？** 先从托盘退出旧管理器。打开 Rust 版后，如果原有路径和记忆都正确，就可以继续使用。需要重新选择时，点「接入已有机器人」，核对原目录和记忆库后选「原样接入」。

[本次重构](#changes) · [安装包内容](#download) · [接入已有机器人](#existing) · [全新安装](#fresh) · [功能详解](#features) · [常见问题](#faq) · [项目架构](#architecture) · [开发与构建](#build)

<a id="changes"></a>

## 从 1.x 到 2.1.0，改了什么

### 管理器换成 Rust 后

| 使用场景 | 2.1.0 的变化 |
| --- | --- |
| 打开管理器 | Rust 和 Tauri 2 负责桌面窗口，系统 WebView2 显示原有页面。熟悉的总览、服务、记忆、翻唱和设置入口都保留了。 |
| 聊天时把窗口关掉 | 管理器释放窗口和 WebView 占用的内存，托盘和已启动的服务继续运行。再次打开会回到总览，关闭前请先保存编辑。 |
| 启动或停止服务 | 服务页在可见时约每 2 秒检查一次状态，启动期间约每 0.9 秒检查一次。切回窗口会重新检查，较晚返回的旧查询结果不会覆盖新的状态。 |
| 查看记忆和日志 | Rust 直接查询原有 SQLite 记忆库、读取来源记录和日志。原来的事实、事件、候选和日记仍在原目录里。 |
| 停止托管服务并退出 | 管理器核对进程身份后，并行停止自己托管的 QQ Bridge 和 SnowLuma。外部启动的实例由原启动方式管理。 |

### QQ Bridge 的变化

随包的 QQ Bridge `0.2.0-r4-custom.10` 继续由 Node.js 运行聊天和工具逻辑。Rust 原生模块承担部分 OneBot 通信、消息去重、权限检查、记忆检索和媒体任务调度。

短文本私聊会优先尝试已配置的快速通道。即使 DSH 正在等待消息，符合条件的私聊也能先得到回复。桥接会标记已经回复过的消息，减少重复回答。需要画图、点歌或调用工具时，仍交给 DSH 处理。

> **原样接入会保留现有的 QQ Bridge。** 换用 Rust 管理器后，窗口、托盘和服务页的变化立即生效。聊天走哪条通道、能调用哪些工具，仍由原有桥接的版本和配置决定。

### 安装和版本管理

- 向导保留「全新安装」和「接入已有机器人」。SnowLuma 和 QQ Bridge 可以分别选择目录，也可以放在不同盘。
- 管理器和 QQ Bridge 都已移除在线更新。向导里的「备份并升级」也已移除，常规数据备份仍然可用。
- 今后可从 [GitHub Releases](https://github.com/taoshur/dafiyu-qq-desktop/releases) 手动下载版本。如需试用随包桥接，请另选空目录部署，保留原环境，核对配置和数据后再切换。

<details>
<summary>查看 1.3.0 及更早版本的更新记录</summary>

以下记录对应当时发布的版本，部分功能在 2.1.0 中已有调整。

- **[1.3.0](docs/RELEASE-1.3.0.md)**　新增安装与迁移向导、原记忆库核对和 QQ 点歌与翻唱。
- **1.2.3**　管理器原生抖音值班，真实推荐流、Memory V4 直接事件、QQ/抖音分享、联系人、自动回私信、页面接口评论
- **1.2.1**　安装包内置 SnowLuma 运行包，移除已闭源的 SnowLuma 在线更新
- **1.1.11**　安装包内置 SnowLuma 运行包，首次运行自动部署
- **1.1.4**　兼容新版 DSH 图片字段，同时保留旧版 DSH 回退
- **1.1.3**　成长候选评审、生产审核过期修复
- **1.1.1**　已确认事实/事件增删改查、软删除恢复、人格成长详情
- **1.0.11**　好友自动审核与白名单、识图 MIME 修复
- **1.0.10**　聊天快速通道设置、模型检测、表情发送链路修复
- **1.0.9**　日记大屏、记忆自动审核设置、主题外观、来源消息滚动
- **1.0.8**　日记，记忆自动审核，自唤醒，完整数据导出
- **1.0.7**　完整数据导出，记忆自动审核，自唤醒机制
- **1.0.6**　SnowLuma 差异化组件更新，浅色主题日志对比度修复
- **1.0.5**　qqbridge 一键组件更新，管理器 + qqbridge 全部更新
- **1.0.4**　启动检查更新并立即提示，浅色主题导航对比度修复
- **1.0.2**　修复真实记忆候选详情不显示来源消息
- **1.0.1**　深色/浅色/跟随系统主题，页面单元与基础体验优化，配置导入导出
- **0.9.3**　轮询保留滚动/展开状态，导航分组，总览状态摘要，记忆左右分栏，配置字段标签
- **0.9.0**　快速退出与托盘说明，聚光灯手把手新手教程
- **0.8.10**　下拉选项在深色主题下强制可读，B 站观看台账显示具体视频列表
- **0.8.9**　MaiBot 记忆一键导入（待审核候选、自动去重/备份）、更新下载进度
- **0.8.8**　凌晨 0–5 点“明天”按当天写入、原生下拉框不再被轮询刷新关闭
- **0.8.7**　Legacy Growth 候选 stale guard、历史证据对账、旧候选隔离
- **0.8.6**　人格证据消费水位、撤销召回隔离、重要经历排序保护、回答评测框架
- **0.8.5**　生产候选审核、脱敏回放评测、全链路追踪增强
- **0.8.4**　长期记忆三层质量过滤、概念召回、模糊时间、空召回诊断、成长审核面板
- **0.8.3**　复审修复：租约原子接管、更新字节复核、死信 UI、Windows 进程测试
- **0.8.2**　审查修复批次 1–5（安全、恢复、Memory、工程）
- **0.8.1**　修复页面拆分导致的 `PAGE_META` 缺失，恢复总览加载
- **0.8.0**　工作台架构重构（IPC/页面/任务/数据迁移），数据自动迁移且保留备份
- **0.7.1**　B站活动记录搜索/热榜/排行/评论等全部动作，统计区分“动作数”和“BV 去重视频数”
- **0.7.0**　Memory V4 多信号召回 + 可逆遗忘（Active/Dormant/Archived，不物理删除）
- **0.6.0**　安装包内置带 Memory V3 的 qq-bridge 源码
- **0.5.1**　安装失败可复制排查提示词，管理器版本升级

</details>

<a id="download"></a>

## 下载安装包

| 文件 | 用途 |
| --- | --- |
| [Dafiyu-Rust-Setup.exe](https://github.com/taoshur/dafiyu-qq-desktop/releases/download/v2.1.0/Dafiyu-Rust-Setup.exe) | Windows x64 标准完整版，100,456,333 字节，约 95.8 MiB。普通用户下载这一项。 |
| [SHA256SUMS.txt](https://github.com/taoshur/dafiyu-qq-desktop/releases/download/v2.1.0/SHA256SUMS.txt) | 核对安装包是否完整。 |
| [Source code](https://github.com/taoshur/dafiyu-qq-desktop/tree/v2.1.0) | 对应版本的项目源码。第三方运行包和构建依赖需按[构建说明](docs/WINDOWS-BUILD.md)另行准备。 |

安装包尚未签名，Windows 可能提示未知发布者。在下载目录打开 PowerShell，运行 `Get-FileHash .\Dafiyu-Rust-Setup.exe -Algorithm SHA256`，核对结果与下方或发布页清单是否一致。

```text
BE9BDBFD267509BADEA99D214EBBC3FECC2EB4248A295B854FAE19884FBCC266
```

### 安装包里有什么

| 组件 | 标准完整版提供 | 你需要准备 |
| --- | --- | --- |
| 管理器 | Rust 主程序、Tauri 2 和 WebView2 安装引导程序 | 系统缺少 WebView2 时按提示联网安装。 |
| SnowLuma | 2.4.0 运行环境，含 Node 和原生组件 | 首次部署时阅读许可，设置 WebUI 密码并登录 QQ。 |
| QQ Bridge | `0.2.0-r4-custom.10`、Rust 原生模块、桥接源码和离线依赖 | 配置机器人身份、允许聊天的好友和群，以及需要使用的模型。 |
| DeepSeek Harness | 检查现有安装。缺少时可选择从官网下载并校验安装程序签名。 | 完成 DSH 安装和账号登录。已有 DSH 可以继续用。 |
| 抖音与 B 站 | 辅助工具、Python 3.13 和相关依赖 | 按需配置浏览器、登录和工具权限。 |
| 绘图、语音与翻唱 | 设置入口、任务管理和可选翻唱引擎源码 | 推理环境、模型、音色、参考图和有权使用的音源。 |

普通部署无需单独安装 Node、npm 或 Git。安装包不带任何人的 QQ 登录状态、API 密钥、聊天记录、私人曲库或记忆数据库。

<a id="setup"></a>

## 第一次打开选哪一项

![2.1.0 安装与迁移向导，提供全新安装和接入已有机器人](docs/images/setup-210.png)

| 你的情况 | 选择 | 确认后会做什么 |
| --- | --- | --- |
| 第一次在这台电脑上用大肥鱼 | **全新安装** | 确认许可后部署 SnowLuma，再到「环境安装」单独安装 QQ Bridge。可以为两个组件选择不同目录。 |
| 已经有能用的机器人，想换管理器或找回原来的记忆 | **接入已有机器人** | 查找原有组件，预览配置和记忆库。点「原样接入」后只保存桌面路径，不替换桥接代码。 |

已配置过的管理器可能直接进入总览。需要重新选择时，打开 **设置 → 首次设置 → 打开安装与迁移向导**。

<a id="existing"></a>

### 接入已有机器人，找回原来的记忆

1. 选择「接入已有机器人」。分别核对 SnowLuma、QQ Bridge 和 DSH 的位置。找不到时点「选择文件夹查找」，选原安装目录或它的上级目录。
2. 例如，SnowLuma 在 `D:\SnowLuma`，桥接在 `E:\qq-bridge`，就分别选择这两个目录。出现多个候选时，优先核对旧管理器保存的路径。列表会标注「正在运行」和「已有配置」。备份目录也可能有配置文件，先别急着确认。
3. 点「核对数据」，查看桥接版本、数据库路径，以及事实、事件、候选和消息的数量。默认记忆库是 `<QQ Bridge 目录>\state\memory.db`。若设置过 `socialV2.memory.dbPath`，以实际路径为准。
4. 确认是原来那套数据后点「原样接入」。在 **记忆 → 长期记忆 → 真实记忆（只读）** 查看熟悉的记录，再到「服务」确认 QQ 登录和连接状态。

> **如果记忆显示为空，请先检查路径。** 原目录还在时通常无需导入。「导入旧 qqbridge 记忆库」会用所选快照替换目标库，两份记录不会自动合并。确需恢复时，先停止写入并[单独备份当前数据](docs/CONFIG-INVENTORY.md#setup-and-backup)。

<a id="fresh"></a>

## 第一次部署大肥鱼

1. **安装管理器。** 运行 `Dafiyu-Rust-Setup.exe`，默认安装到 `%LOCALAPPDATA%\Programs\Dafiyu Rust`。可选择其他盘的独立目录。请将组件、数据库和模型放在管理器程序目录之外。
2. **准备 WebView2 和 DSH。** 安装器会检测已有环境。跳过 DSH 后也可以稍后从[官网下载](https://deepseek.com/harness/)，完成登录和初始化。
3. **部署 SnowLuma。** 打开管理器，选「全新安装」。阅读并接受 SnowLuma 许可后确认位置，或点「自选目录」。如果目标目录里已有完整安装，向导会复用它。目录非空且运行文件不完整时会停止复制。
4. **部署 QQ Bridge。** 在「环境安装」选择独立空目录，安装后点「设为路径」。按[配置清单](docs/CONFIG-INVENTORY.md)核对 OneBot 地址、令牌、主人 QQ、私聊和群白名单。
5. **确认连接。** 登录 SnowLuma 和 DSH，再启动 QQ Bridge。到「总览」确认 QQ 链路，在「服务」检查每个组件的状态。需要管理器代为启停时，再打开服务控制开关。

更详细的步骤见[环境安装](docs/ENVIRONMENT-INSTALL.md)和[首次设置与凭据](docs/FIRST-RUN-CREDENTIALS.md)。

### 首次登录用哪个密码

| 入口 | 登录方式 |
| --- | --- |
| SnowLuma WebUI，默认 `http://127.0.0.1:5099` | 用户名 `admin`。已有配置继续用原密码。新安装在首次设置时指定初始密码，首次启动通过环境变量传入，登录后请改密。 |
| QQ Bridge 控制台，默认 `http://127.0.0.1:3100` | 桥接首次启动生成 `state\console-token`。从管理器内打开时自动认证，外部浏览器可能要求输入令牌。请勿将令牌粘贴到公开日志。 |
| DeepSeek Harness | 在 DSH 自己的窗口登录。快速通道的 API Key 与 DSH 账号分开配置。 |

<a id="features"></a>

## 功能详解

### 桌面端页面

| 页面 | 能做什么 | 使用时注意 |
| --- | --- | --- |
| 总览 | 查看 QQ 连接、组件状态、运行时长、模型和记忆计数 | 进程在运行时，QQ 仍可能需要重新登录。 |
| 服务 | 启停组件，查看进程归属、端口与恢复状态 | 真实控制默认关闭。外部启动的进程只检测。 |
| 服务网页 | 在管理器里打开 SnowLuma WebUI 和 QQ Bridge 控制台 | 仅允许受支持的本机回环地址。 |
| 启动与恢复 | 分别设置登录自启、机器人自启和异常恢复 | 三个开关相互独立，默认关闭。 |
| 记忆与日记 | 检索事实、事件、候选，查看来源、时间和日记 | 真实记忆默认只读。写入和审核需显式解锁。 |
| 翻唱 | 搜索曲库、试听、生成和回听，选择 QQ 发送方式 | 需另配本地引擎、参考音和模型。 |
| 抖音与 B 站 | 查看值班记录、分享和视频活动 | 登录、私信、评论和分享权限需分别确认。 |
| 日志与环境检查 | 按来源跟随日志，检查路径、配置、端口和依赖 | 排查问题请先检查日志中是否仍含个人信息。 |
| 数据备份 | 创建 SQLite 一致性快照，查看清单和校验结果 | 自定义数据库、模型和曲库需另外核对备份范围。 |
| 设置与关于 | 设置称呼、主题、组件路径、聊天、好友和记忆策略，查看版本与许可 | 保存后按页面提示重启受影响的组件。 |

### 怎么让日常聊天优先走快速通道

1. 在 **设置 → 常用设置** 填写接口地址、模型和自己的 API Key。
2. 启用快速通道，保存后重启 QQ Bridge。设置保存在当前桥接目录 `config.json` 的 `socialV2.fastPath`。
3. 先用一句简短的文字私聊测试。若仍由 DSH 回复，可以按下表核对消息类型和长度。快速通道会把相关聊天内容发送给你配置的模型服务。

| 消息 | 通常由谁处理 |
| --- | --- |
| 符合条件的短文本，如“今天过得怎么样” | 快速通道。默认私聊最多 160 个字符，群聊最多 120 个字符。 |
| 图片、语音、绘图、点歌、需要调用工具的请求 | DSH 和已启用的工具。 |
| 未配置密钥、超过长度上限或快速调用失败 | 交给 DSH 继续处理。 |

允许聊天的范围由私聊和群白名单控制。按需开启好友申请处理，可以设置每日上限。自动通过的好友会加入私聊白名单。接入旧版桥接时，以原版本支持的字段为准。

### 长期记忆和日记

- **查看和审核。** 可以按人物、关键词和时间查找记录，查看来源、置信度、时间精度与作用域。先在隔离测试库练习，再解锁真实记忆进行批准、编辑、拒绝或撤销。
- **自动审核。** 在 `socialV2.memory.autoReview` 里设置开关、阈值和每日上限。默认有效置信度阈值为 0.55。没有来源消息、无法确认主体或不符合规则的候选会被跳过。不要为了通过审核而随意补填别人的 QQ。
- **旧库导入。** [MaiBot 导入](docs/MAIBOT-IMPORT.md)把信息写成待审核候选。旧 QQ Bridge 记忆库导入用于恢复整库，两者用途不同。
- **日记。** 大肥鱼通过工具自行决定何时写日记。管理器可以查看日期、正文、心情和当天片段。日记单独保存在 `state\diary.db`，仅备份记忆库不会包含日记。

### 点歌与翻唱

打开侧栏的 **翻唱**，先检查本地引擎和参考音，再搜索曲库、试听、生成翻唱和回听成品。私聊点歌遇到同名歌曲时可以选择版本。修改发送方式后重启 QQ Bridge 生效。

- 首次配置时将 `resources\singing` 复制到独立可写目录，按[翻唱引擎指南](engines/singing/README.md)准备推理环境、模型和有使用权的参考音及歌曲。当前公开引擎需要支持 CUDA 的 NVIDIA 显卡，分轨还需要 Vulkan。
- 普通独唱默认由 Seed-VC 分两遍转换。检测到合唱、异常音域或手动移调时会使用兼容流程。未标注的合唱可能识别不准。
- 翻唱默认关闭。只使用文字聊天时无需安装这些模型。

### 绘图、语音与社交工具

- **本地绘图**可以配置绘图模型、角色参考和构图。先在本机检查成图，再决定是否发送。详见[绘图配置](docs/CONFIG-INVENTORY.md#drawing)。
- **语音与表情**可按需接入语音库、TTS、语音识别、表情收藏与发送。模型和语音素材需单独准备。
- **抖音值班**由管理器运行，可以读取推荐、筛选视频、记录活动、发送摘要和处理互关好友消息。标准版随附 Python 及相关依赖。Rust 版使用 Windows 账户加密保存登录信息，首次使用可能需要重新扫码。评论和私信会对外发送内容，开启前请核对对象与权限。详见[抖音设置](docs/CONFIG-INVENTORY.md#douyin)。
- **B 站活动**展示搜索、视频、字幕和评论等操作，分别统计动作总数和按 BV 去重的视频数。配置方法见[B 站接入指南](docs/BILIBILI.md)。

### MCP 工具清单

QQ Bridge 可向 DSH 提供 QQ 会话、日记、QQ 空间、安卓模拟器、联网搜索和媒体工具。实际可用项由桥接配置、依赖和授权决定，以 `qq_get_prompt` 返回的 `enabledTools` 为准。新增工具后重启对应的 MCP 进程。详见[按类别整理的工具清单](docs/MCP-TOOLS.md)。

<a id="faq"></a>

## 常见问题

**关掉管理器以后，大肥鱼还会回复吗？**

| 你执行的操作 | 管理器 | 已经运行的机器人服务 |
| --- | --- | --- |
| 点窗口右上角的关闭按钮 | 留在托盘，释放窗口内存 | 继续运行 |
| 托盘 → 仅退出管理器 | 退出，自动恢复等管理功能随之停止 | 独立运行的服务继续运行 |
| 托盘 → 停止托管服务并退出 | 检查归属并停止托管服务后退出 | 托管的桥接和 SnowLuma 停止，外部启动的实例保留 |

**装了 Rust 版，为什么任务管理器里还有 Node.js？**

QQ Bridge 的聊天逻辑和部分管理器兼容功能仍需 Node.js。启用社交工具时还可能看到 Python 进程。查看内存占用时，建议分开看管理器窗口、托盘进程和长期运行的机器人服务。

**为什么服务显示在运行，QQ 却没回复？**

依次确认 SnowLuma 已登录、OneBot 地址和令牌匹配、QQ Bridge 已连接、当前好友或群在允许范围内，最后检查 DSH 会话和模型接口。只有进程或端口在线，不能证明消息已送达。

**为什么管理器打开后只有只读模式？**

先检查系统托盘里有没有旧版管理器。退出旧版并重新打开 Rust 版。若仍有安全模式提示，按界面显示的原因检查配置、目录和访问权限。

**旧版 DSH 能接收图片吗？**

桥接先发送新版图片字段 `mediaType`。如果含图片的请求遭遇字段校验错误，会尝试旧字段 `mimeType`。完全不支持图片输入的版本仍需使用文字。MCP 图片工具沿用自己的字段格式。

**只备份 memory.db 就够了吗？**

记忆库不包含日记、角色、登录数据和模型。常规备份使用 SQLite 一致性快照并生成校验清单。自定义记忆库请单独备份。运行中的数据库可能还有尚未合入主文件的 WAL 数据，避免直接复制单个 `.db` 文件作为完整备份。

## 配置文件清单（Agent 修改指南）

先在管理器「设置 → 常用设置」核对当前组件目录。安装目录里的 `resources` 保存随包文件。运行中的机器人读取你选定的工作目录，直接修改安装包内的模板不会改变已有机器人的配置。

| 要改什么 | 看哪个文件 | 需要核对什么 |
| --- | --- | --- |
| 管理器路径、称呼、主题 | `%APPDATA%\dafiyu-desktop\config\config.json` | `repoRoot`、`snowlumaRoot`、`dshExe`、`controlEnabled` |
| QQ 连接、好友、群和模型 | `<QQ Bridge>\config.json` | `snowluma`、`dsh`、`ownerQQ`、`allow`、`socialV2.fastPath` |
| 角色设定 | `<QQ Bridge>\roles\*.md` | 先确认当前正在使用的角色卡，修改前保留副本。 |
| 提取、自动审核和召回 | `<QQ Bridge>\config.json` | `socialV2.memory`，详见[记忆与其他设置](docs/CONFIG-INVENTORY.md#memory-controls)。 |
| OneBot、WebUI | `<SnowLuma>\config\` | 用 WebUI 管理密码，核对端口和令牌是否与 QQ Bridge 一致。 |
| 抖音值班 | `%APPDATA%\dafiyu-desktop\state\douyin\config.json` | [值班时间、分享对象、评论和私信权限](docs/CONFIG-INVENTORY.md#douyin) |
| 翻唱和绘图 | 当前 QQ Bridge 配置及独立引擎目录 | [音色与曲库](docs/CONFIG-INVENTORY.md#singing) · [模型与参考图](docs/CONFIG-INVENTORY.md#drawing) |

新装模板见 [config.example.json](vendor/qq-bridge/config.example.json)。已有配置请保留未知字段，尤其是不同版本的自定义设置。请勿直接用示例文件覆盖正在使用的 `config.json`。

<details>
<summary>交给 Agent 修改前，可以复制这段要求</summary>

```text
先确认管理器当前使用的 SnowLuma、QQ Bridge 和 DSH 路径，列出需要修改的配置文件。
只修改我指定的设置，先备份原文件，保留其他配置和角色。
令牌、密码、密钥、Cookie 和账号只报告是否已设置，不要显示原值。
不要改写数据库、登录数据或安装包内的模板。
保存后验证 JSON。说明哪些服务需要重启，给出验证方法和备份位置。
```

</details>

完整字段、敏感信息标记及操作示例请看 **[配置文件清单](docs/CONFIG-INVENTORY.md)**。

### 数据位置

| 数据 | 默认位置 |
| --- | --- |
| 管理器设置、日志和状态 | `%APPDATA%\dafiyu-desktop\` |
| 隔离测试记忆库 | `%APPDATA%\dafiyu-desktop\state\memory-test.db` |
| 真实记忆库 | `<QQ Bridge>\state\memory.db`，自定义位置取决于 `socialV2.memory.dbPath` |
| 日记、B 站活动 | `<QQ Bridge>\state\diary.db`、`<QQ Bridge>\state\bili-watch.jsonl` |
| 常规备份 | `<QQ Bridge>\backups\desktop-*`，以备份页显示为准 |
| SnowLuma 登录与数据 | `<SnowLuma>\config\`、`<SnowLuma>\data\` |

<a id="architecture"></a>

## 项目架构

桌面端继续使用原来的 HTML、CSS 和页面脚本。构建时，管理器把页面调用接到 Tauri 命令上。Rust 直接处理窗口和本机数据操作，仍依赖原有 JavaScript 实现的功能通过独立的 Node.js 进程运行。

```text
大肥鱼桌面控制中心
├─ WebView2        总览、服务、记忆、翻唱、设置等页面
├─ Rust / Tauri 2  窗口、托盘、进程检测、SQLite 查询和备份
└─ Node.js         兼容原有功能，协调安装与扩展任务

QQ ↔ SnowLuma ↔ QQ Bridge（Node.js + Rust 原生模块）
                    ├─ 快速通道 → 已配置的模型接口
                    ├─ DSH → 会话和 MCP 工具
                    └─ SQLite → 记忆、证据与日记
```

| 想了解哪部分 | 从这里开始 |
| --- | --- |
| 管理器如何复用原页面 | [原有页面](src/renderer) · [构建时适配](rust-manager/scripts/prepare.cjs) · [桌面命令](rust-manager/src/main.rs) |
| 为什么关闭窗口后还能继续聊天 | [窗口与托盘](rust-manager/src/desktop.rs) · [服务管理](rust-manager/src/service.rs) · [运行状态](rust-manager/src/health.rs) |
| 如何读取原来的记忆和备份 | [数据库查询](rust-manager/src/db.rs) · [记忆来源](rust-manager/src/evidence.rs) · [文件与备份](rust-manager/src/files.rs) |
| 消息如何进入快速通道和 DSH | [QQ Bridge](vendor/qq-bridge/src/bridge.js) · [Rust 原生模块](rust-manager/core/README.md) · [Node.js 适配层](rust-manager/core/adapter/native.js) |

### Memory V3 + V4

桥接把消息按会话保存，批量提取事实与事件，附带来源、人物、时间和可信度。在观察模式下，提取结果先作为候选保留，经过人工或已启用的自动审核后才进入正式记忆。

- **按上下文召回。** 结合近期消息、当前话题、人物与时间范围筛选记录，再根据相关性、可信度、重要性、时间和活跃度排序。遇到“昨天”“明天”等表述，按来源消息发生的时间推算。
- **可逆归档。** 记忆可在活跃、休眠和归档之间切换。归档保留原始记录，事实是否有效由独立状态决定。
- **核对来源。** 候选、批次和证据可帮助定位信息从哪条消息来。审核异常时先核对人物与来源，避免把不确定的内容写入长期记忆。

[记忆召回与生命周期](docs/MEMORY-V4.md) · [记忆追踪](docs/MEMORY-TRACE.md) · [召回评测](docs/MEMORY-EVAL.md) · [数据迁移与兼容](docs/DATA-MIGRATION.md)

### 安全边界

- 服务控制默认关闭。停止进程前核对管理器的启动记录和进程身份，不按进程名批量结束。
- 嵌入的服务网页只连接受支持的本机地址。QQ Bridge 控制台令牌由后端注入请求头，不写进访问地址。
- 图像、语音和社交工具按配置启用。模型调用及对外发布可能将内容发给第三方，启用前请核对接口、权限和接收对象。
- 不要把真实配置、登录数据、备份、数据库或完整运行日志上传到仓库。报告问题时请按[安全说明](SECURITY.md)脱敏。

<a id="build"></a>

## 开发与构建

使用 Windows x64、Node.js 24、PowerShell 7 和 Rust MSVC 工具链。普通源码检查无需登录 QQ。

```powershell
git clone https://github.com/taoshur/dafiyu-qq-desktop.git
cd dafiyu-qq-desktop
npm ci --ignore-scripts
npm test
cargo check --locked --manifest-path rust-manager/core/Cargo.toml
```

制作标准完整版前，按 **[Windows 构建说明](docs/WINDOWS-BUILD.md)** 准备SnowLuma 2.4.0 运行包、Python 嵌入式环境、WebView2 引导程序和 NSIS。请勿直接使用已有登录数据的组件目录作为构建输入。

```powershell
npm run build
npm run test:rust
npm run verify:build
```

安装包和校验清单位于 `rust-manager\dist`。构建完成后可用 `npm start` 打开本地管理器。原 Electron 工具保留在 `legacy:*` 脚本中。

[管理器源码与验证](rust-manager/README.md) · [桥接原生模块](rust-manager/core/README.md) · [贡献指南](CONTRIBUTING.md)

<a id="license"></a>

## 项目来源与许可

大肥鱼桌面控制中心基于 [Derpyu520/qq-bridge](https://github.com/Derpyu520/qq-bridge) 扩展开发。上游 QQ Bridge 代码保留 MIT 许可。

[MIT + NO CLAUDE License（MITNC-1.0）](LICENSE) 仅适用于本项目有权按该协议授权的自有部分，标识为 `LicenseRef-MITNC-1.0`。

- 第 2 条列出的排除对象包括 Anthropic、其关联方及特定代表和系统。其他符合条件的使用者可以使用、修改、分发和销售适用部分，须保留版权及许可声明并遵守第 2 条的后续分发限制。
- 该许可对特定主体设限，属于源码可见许可。详见[协议原文来源](https://github.com/the-shop/mitnc)和 [Open Source Definition 第 5 条](https://opensource.org/osd)。
- 上游 QQ Bridge、SnowLuma 运行包、第三方依赖、模型、录音和角色素材各有适用条款。自有代码的授权不等于整套安装包可商用或可再分发。详见[第三方声明](THIRD_PARTY_NOTICES.md)。
- 已发布的 [v1.3.0](https://github.com/taoshur/dafiyu-qq-desktop/blob/v1.3.0/LICENSE) 保持原许可和原始下载文件。
