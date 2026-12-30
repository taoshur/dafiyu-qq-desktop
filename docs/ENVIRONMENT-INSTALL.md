# 2.1.0 标准完整版安装（历史版本）

> 以下步骤只适用于 2.1.0。使用 4.15.0 请查看[下载与校验](../README.md#download)、[首次部署](../README.md#fresh)或[已有项目迁移](CONFIG-INVENTORY.md#migration-490)。

## 安装前

使用 Windows x64，从 [v2.1.0 发布页](https://github.com/taoshur/dafiyu-qq-desktop/releases/tag/v2.1.0) 下载 `Dafiyu-Rust-Setup.exe`，按该版本发布页的校验清单核对 SHA-256。程序默认安装到 `%LOCALAPPDATA%\Programs\Dafiyu Rust`，安装时可以选择其他盘上的独立目录。重新安装前停止使用内置 Node 的服务，从托盘退出管理器。

标准完整版带有 Node、QQ Bridge 及所需依赖、SnowLuma 2.4.0 官方原版、Python 3.13 和社交工具。正常安装不需要另装 npm 或 Git。WebView2 缺失时可联网安装，也可稍后运行 `resources\offline\MicrosoftEdgeWebview2Setup.exe`。安装器会检查已有 DSH，缺少时可选从[官网](https://deepseek.com/harness/)下载并验证签名。DSH 需要自行登录。

## 已有机器人

1. 退出旧管理器，避免两个管理器同时托管同一服务。打开「设置 → 首次设置 → 打开安装与迁移向导 → 接入已有机器人」。
2. 分别指定 SnowLuma 和 QQ Bridge 原目录，允许跨盘。自动检测仅覆盖部分位置，可用「选择文件夹查找」补充目录。
3. 点「核对数据」，检查配置、角色与记忆库路径和数量。信息不符时重新选择，确认后点「原样接入」。向导只保存路径，不会替换组件或合并数据库。
4. 在服务页确认连接。原登录失效时重新登录。旧版桥接的能力由原目录决定。需要另建新版桥接时，请用独立空目录，勿覆盖原目录。

## 全新安装

1. 选择「全新安装」，阅读 `resources\SnowLuma\EULA.md`。接受许可后确认默认位置，或点「自选目录」。
2. 在「环境安装」分别选择各组件的目标位置。QQ Bridge 使用独立空目录，安装后保存路径。使用随包模板初始化配置，勿将个人密钥写进分发目录。
3. 按[首次登录说明](FIRST-RUN-CREDENTIALS.md)登录 SnowLuma，核对双方 OneBot 地址和令牌，完成 DSH 初始化。配置机器人身份和消息白名单后，再启动 QQ Bridge。
4. 如需短文本快速回复，在「设置 → 常用设置」填写自己的接口、模型和密钥，保存后重启 QQ Bridge。按需配置绘图、翻唱、B 站和抖音。

## 卸载与备份

程序目录、组件目录和个人数据目录请分开放置。卸载管理器不会代为卸载 DSH 或 WebView2。保留原配置和登录数据，备份范围见[配置清单](CONFIG-INVENTORY.md#setup-and-backup)。运行包及分发许可见[第三方声明](../THIRD_PARTY_NOTICES.md)。
