# 大肥鱼管理器 4.8.0 · Rust 标准完整版

Windows x64 用户请下载 **Dafiyu-Rust-Setup.exe**（约 99.44 MiB）。从 4.6 可以直接升级，已包含 4.7 的改进。GitHub 自动生成的 Source code 供开发使用。

## 本次更新

- **安装和迁移**　支持从总览重试已暂停的迁移。迁移成功后，可在设置核对角色、消息、记忆、关系和日记等数量。旧项目保留，数据迁移独立于消息引擎。
- **服务管理**　更快刷新服务状态，区分等待登录、连接中、忙碌和恢复中。可以按顺序停止托管服务，外部实例保留。繁忙或状态不明确时会请求确认。
- **诊断中心**　在服务页检查网关、QQ 登录、桥接、快速通道配置和记忆库。支持复制或导出脱敏诊断报告。
- **Rust 消息桥接**　减少常用文字回复的重复处理，在后台补写未入库消息。异常记录保留，后面的正常消息可以继续处理。性能页可查看最近的匿名消息处理记录及快回复耗时。
- **记忆和备份**　记忆体检可查看重复、相似和冲突记录。备份清单覆盖自定义记忆库与独立成长库，支持在临时副本中演练恢复。QQ 空间提醒按账号和主人隔离保存。

## 安装与升级

1. 先备份桌面设置、桥接配置、角色、记忆和成长数据库。正常停止桥接和其他托管服务，从托盘退出旧管理器。使用旧版启动脚本时一并停用自动拉起任务。
2. 已安装 Rust 管理器时建议沿用安装目录。1.x 用户请另选管理器目录，保留原机器人项目。符合条件的 1.2.5、1.3.0 旧管理器会在备份和核验后移除。程序正在使用、文件被修改或目录含额外数据时，会保留旧版。
3. 首次打开后检查实际项目路径、记忆数量和 QQ 登录状态。遇到迁移暂停时，先在服务页运行诊断，确认旧桥接已停止后回总览重试。请保留原锁文件。原样接入不会替换旧桥接代码。
4. 安装包包含 SnowLuma 2.4.0、QQ Bridge、Node、Python 和 WebView2 引导程序。缺少 WebView2 或 DeepSeek Harness 时可按提示联网安装。账号、密钥、模型和个人曲库需自行准备。

## 文件校验

安装包未签名。请核对来源及随附的 **SHA256SUMS.txt**。在下载目录打开 PowerShell 执行 `Get-FileHash .\Dafiyu-Rust-Setup.exe -Algorithm SHA256`。

```text
75CE8BEB4D4EC343DEDF733232DF3CA774D4DACE034BDC20A27C4CD6F799DE35  Dafiyu-Rust-Setup.exe
```

[使用说明](https://github.com/taoshur/dafiyu-qq-desktop/blob/v4.8.0/README.md) · [配置与迁移](https://github.com/taoshur/dafiyu-qq-desktop/blob/v4.8.0/docs/CONFIG-INVENTORY.md#migration-480) · [第三方声明](https://github.com/taoshur/dafiyu-qq-desktop/blob/v4.8.0/THIRD_PARTY_NOTICES.md)
