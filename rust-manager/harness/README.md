# QQ 专用 DeepSeek Harness

4.13.0 开发版的可选组件。桌面管理器和常驻消息调度由 Rust 负责。需要智能体时，桥接复用随包 Node 启动 DSH Web 进程，限定回环地址。没有额外的 Electron 窗口。退出兼容进程时一并释放 DSH。无任务时打开桥接控制台不会唤醒它。

## 构建

在 Windows x64 上准备好管理器标准版的构建依赖，进入 `rust-manager` 目录执行下列命令。

```powershell
.\scripts\build.ps1 -Standard -WithHarness
```

默认构建保留原桌面接入方式。带内置服务的标准版省略桌面 DSH 下载提示。程序默认仍不开启 API 计费的内置模式，首次使用请按[配置清单](../../docs/CONFIG-INVENTORY.md)完成设置。外部桌面版可以继续单独使用。不要将包含真实配置或会话的用户目录打入安装包。

- `pack.cjs` 根据锁文件筛选依赖，针对官方 Web 应用调整插件及预设，只保留 `qq-chat-v2`。生成版本清单、上游许可及依赖清单。
- `runtime.mjs` 生成项目独立目录和工具配置，使用项目中已有的安全工具脚本。只接受本进程启动的 DSH 输出的预期本地地址。启动令牌在进程内交给客户端，管理器页面只接收检查结果。
- `../core/adapter/full-engine.mjs` 处理按需唤醒、并发检查和旧客户端适配。会话索引独立，切换前后的 DSH 对话历史各自保留。关闭选项并重启回复服务即可恢复桌面接入。

## 4.13.0 第二轮优化

- Zod 固定为 DSH 各模块共同要求的 4.6.6。打包时检测重复副本，验收时从各个插件实际解析路径确认共享。Windows x64 只保留对应平台的 node-pty 预编译文件，去掉调试符号。
- QQ 后台不加载反馈遥测和会话标题生成插件。定时任务和本地记忆、成长配置在桥接适配器初始化时就绪。后台维护不再预先启动 DSH。若空间动态触发智能体回复，在真正投递时唤醒。启用的记忆提取仍按原设置使用模型。
- 适配器先接收 Rust 保存的定时记录，再加载会话。DSH 重连不重复设置定时器。补投队列独立执行并计入忙碌状态，避免启动流程等待自身完成。

在本机使用同一套模拟模型、工具、随包 Node 和生产启动参数，各运行 5 次。下表中的时间和私有内存为文件缓存已热时的中位数。对照为本地提交 `b3dd360`。首次从新目录启动还会受到磁盘和系统缓存影响。

| 指标 | 优化前 | 优化后 |
| --- | ---: | ---: |
| 内置服务解压体积 | 501.2 MiB | 133.7 MiB |
| 文件数 | 52,641 | 12,963 |
| 启动至输出本机监听地址 | 2.90 秒 | 1.23 秒 |
| 完成模拟工具回合和会话回读 | 3.56 秒 | 1.82 秒 |
| 回读时 DSH 主进程私有内存 | 276.0 MiB | 137.2 MiB |

体积只统计暂存的 `resources/harness`。内存不含工具子进程、桥接和管理器。模拟耗时不能直接推算真实 QQ 回复速度。

## 授权方式与私聊图片

管理器的 `harnessAccount` 控制内置服务授权。未选择账号时仍走官方 API。账号登录使用随包 DSH 的浏览器授权流程，授权窗口的主机不注册 QQ 工具。账号模式不向 DSH 子进程注入快通道密钥。会话索引分别为 `state/sessions-harness-account.json` 和 `state/sessions-harness.json`。切换授权方式后重启回复服务。隔离试聊仅允许使用已确认的 API 模式。

`account.test.mjs` 在临时目录用模拟服务检查浏览器回调、授权存储、重启、退出与取消。不会打开真实授权页面或使用用户账号。`core/tests/full.mjs` 检查账号与 API 选择、私聊图片首答等待上限及回复后观察规则。

## 本地验收

完成带内置服务的标准版暂存后，从 `rust-manager` 在新的 PowerShell 窗口运行。Python 需安装 psutil。

```powershell
node --test harness/runtime.test.mjs
.\stage\resources\SnowLuma\node.exe harness/account.test.mjs
python harness/verify.py
python harness/verify.py --preview
python harness/verify.py --trial
$env:DF_HARNESS='1'
$env:DF_RESIDENT='1'
$env:DF_DIRECT='1'
$env:DF_TEST_FAST='1'
node core/tests/loopback.mjs
```

`--preview` 验证工具过滤和试聊回合。`--trial` 从试聊入口启动临时服务，在测试进程中将模型地址限定为本机模拟服务，检查合成人格卡、临时记忆、模拟绘画、计费统计和临时目录清理。

`verify.py` 使用临时目录、模拟模型和模拟 MCP 工具。随包客户端通过 `follow.mjs` 订阅会话并提交合成消息，核对历史快照、新回复、工具回传和回合结束。回环测试另行验证控制台按需启动、并发检查、拒绝代理调用、释放、再次唤醒和原索引保护。两项测试均不验证真实 QQ 投递、实际计费或账号权益。

## 4.13.0 内置私聊用量优化

普通私聊单条消息已完整进入提示词、允许标记已读且发送全部成功时，桥接会检查会话、令牌、消息序号和新来信。模型可在最后一次 `qq_send_message` 显式设置 `finishReply=true`。此参数只用于内置流程。若还有其他动作、发送失败或消息状态已变化，继续原有流程。回合结束时再次检查已读范围。没有待处理来信时跳过私聊的回复检查，保留主动联系和有限唤醒。群聊继续使用原观察规则。

普通私聊单图及简单看图问题首轮最多提供 7 个已授权工具，覆盖发消息、等待、查看角色、图片、表情和记忆。其他工具可以通过 `qq_get_prompt` 按需恢复，查询或出错后也会恢复原授权清单。只带最多 3 条当前会话可见的表情资料。角色、初始背景、近期对话和相关记忆继续保留。首次引导、群聊、引用、混合未读和明确要求执行任务的来信沿用完整流程。

模型请求会精简历史快照中的重复指令，保留上一轮附图和工具调用对应的结果。更早的查图结果可按消息 ID 重查。本机会话日志不改写。内置服务启动与当前私聊图片读取可并行，撤回、重置或权限变化后丢弃预读结果。仅尝试为带相机型号信息、长宽比不超过 1.8、360 万至 2000 万像素的普通 JPEG 生成长边不超过 1920 像素的副本。长截图、其他格式和处理失败的图片沿用原流程，QQ 原文件不变。

沿用原有上下文轮换设置。修改仅在加载指定版本内置 DSH 时生效，升级依赖前需核对 `economy.mjs` 中的版本哈希与接口。

内置 DSH 将模型声明和工具调用的参数原文逐字比较。两份记录都保留原始 `finishReply`，仅在解析工具执行参数时移除它。调整这一流程后，须从磁盘重新读取会话并通过 DSH 的 v4 格式校验。仅检查本轮发送成功无法发现下次载入时的错误。

### 离线复验

在 rust-manager 目录运行，确保 stage 已包含当前版本的桥接与内置 DSH。

```powershell
.\stage\resources\SnowLuma\node.exe --test harness/economy.test.mjs harness/runtime.test.mjs
python harness/verify.py --economy-baseline
python harness/verify.py --economy
python harness/verify.py --economy-final
python harness/verify.py --economy-bootstrap
python harness/verify.py --economy-unlock
```

五个场景依次模拟原等待流程、本机接手等待、明确完成、首次读取人设后发送和追加工具查询。明确完成和首次读取人设后发送还会检查落盘会话及调用参数。模拟模型按预设步骤回答，输出的 JSON 字节数只反映样本传输体积。实际用量要按同类会话比较请求次数、缓存命中、未命中输入和输出。不能按请求体积直接折算费用。
