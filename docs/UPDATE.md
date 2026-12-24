# 2.1.0 版本获取与兼容性

Rust 管理器和 QQ Bridge 均不再检查或下载更新。安装向导只提供全新安装和原样接入。旧版发布页上的 `latest.yml`、差分文件和独立桥接压缩包仅供对应历史版本使用。

- 管理器安装包和 SHA-256 清单见 [GitHub Releases](https://github.com/taoshur/dafiyu-qq-desktop/releases)。重新安装前先备份，停止使用随包 Node 的服务并退出托盘。
- 继续使用原机器人时，按[接入说明](ENVIRONMENT-INSTALL.md)核对组件目录和数据库。管理器安装程序不会改写原版桥接。
- 如需部署随包桥接，选择独立空目录。原版定制、账号和历史数据不会自动复制。先保留原环境，确认配置及数据后再切换。
- WebView2 和 DSH 的可选首次下载属于安装步骤。SnowLuma 受自身许可约束，见[第三方声明](../THIRD_PARTY_NOTICES.md)。
