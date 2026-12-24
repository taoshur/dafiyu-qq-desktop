# 大肥鱼管理器 2.1.0 · Rust 标准完整版

**Windows x64**　请下载 `Dafiyu-Rust-Setup.exe`（约 95.8 MiB）。`SHA256SUMS.txt` 用于核对下载。GitHub 自动生成的 Source code 仅供开发，不能直接安装。

## 这版改了什么

- 桌面主程序迁移到 Rust、Tauri 2 和 WebView2。关闭窗口释放 WebView，托盘可选择仅退出或停止托管服务并退出。
- 服务页自动刷新，启停时重新核对状态。退出时并行停止管理器托管的桥接和 SnowLuma。
- 内置 QQ Bridge `0.2.0-r4-custom.10` 和 Rust 2.1.0 原生模块。启用快速通道并填写自己的密钥后，适合的短文本私聊优先走快速通道，工具请求和失败回退交给 DSH。
- 管理器和 QQ Bridge 已移除在线更新，向导也不再提供本地升级。

## 安装与接入

1. 安装包未签名。用 PowerShell 运行 `Get-FileHash .\Dafiyu-Rust-Setup.exe -Algorithm SHA256`，确认结果与清单相同。重新安装前先停止使用随包 Node 的服务，并从托盘退出旧管理器。
2. 安装目录可自选。标准版内含获准分发的原版 SnowLuma 2.4.0、Node、桥接离线依赖、社交工具和 Python。系统缺少 WebView2 或 DSH 时可按提示联网安装。账号、密钥、模型、音色和曲库需自行准备。
3. 已有机器人选 **接入已有机器人**。SnowLuma 和 QQ Bridge 可在不同盘，核对数据库路径和记录数后点 **原样接入**。只保存路径，原桥接代码与记忆沿用，旧桥接不会自动获得新版功能。
4. 第一次部署选 **全新安装**，阅读许可并为组件选择独立空目录。请勿把数据放入管理器程序目录。

[安装指南](https://github.com/taoshur/dafiyu-qq-desktop/blob/v2.1.0/docs/ENVIRONMENT-INSTALL.md) · [配置文件清单](https://github.com/taoshur/dafiyu-qq-desktop/blob/v2.1.0/docs/CONFIG-INVENTORY.md) · [第三方声明](https://github.com/taoshur/dafiyu-qq-desktop/blob/v2.1.0/THIRD_PARTY_NOTICES.md)
