# 版本获取与兼容性

## 4.15.0 Rust 标准完整版

- 从 [GitHub 发布页](https://github.com/taoshur/dafiyu-qq-desktop/releases/tag/v4.15.0) 下载 Windows x64 安装包及校验清单。管理器和 QQ Bridge 没有在线更新入口。
- 已安装 Rust 版时，请先备份配置、人格和记忆库，停止托管服务，从托盘退出，再选择原管理器目录覆盖安装。无需先装 4.14。新安装包只预置大肥鱼人格。
- 独立部署的 QQ Bridge 与 SnowLuma 可以在不同盘。请在「设置 → 常用设置」核对路径。原样接入会沿用原桥接代码，覆盖管理器不会替换独立项目里的文件。
- 1.x 用户请另选管理器安装目录。首次启动前停止旧桥接并关闭旧版自动拉起。参阅[迁移条件与回退](CONFIG-INVENTORY.md#migration-490)，切换后确认记忆数量和近期会话，再决定如何保留旧备份。

## 2.1.0 历史说明

Rust 管理器和 QQ Bridge 均不再检查或下载更新。安装向导只提供全新安装和原样接入。旧版发布页上的 `latest.yml`、差分文件和独立桥接压缩包仅供对应历史版本使用。

- 管理器安装包和 SHA-256 清单见 [GitHub Releases](https://github.com/taoshur/dafiyu-qq-desktop/releases)。重新安装前先备份，停止使用随包 Node 的服务并退出托盘。
- 继续使用原机器人时，按[接入说明](ENVIRONMENT-INSTALL.md)核对组件目录和数据库。管理器安装程序不会改写原版桥接。
- 如需部署随包桥接，选择独立空目录。原版定制、账号和历史数据不会自动复制。先保留原环境，确认配置及数据后再切换。
- WebView2 和 DSH 的可选首次下载属于安装步骤。SnowLuma 受自身许可约束，见[第三方声明](../THIRD_PARTY_NOTICES.md)。
