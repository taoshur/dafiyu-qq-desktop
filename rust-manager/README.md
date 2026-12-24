# 大肥鱼管理器 2.1.0

Windows x64 桌面端使用 Rust、Tauri 2 和 WebView2。主程序处理窗口、托盘、进程状态、文件操作与部分数据库查询。`compat` 中的 Node 进程承接其余桌面功能。QQ Bridge 的[原生模块](core/README.md)与管理器分开编译。

## 从源码构建

按[Windows 构建说明](../docs/WINDOWS-BUILD.md)准备输入，在仓库根目录执行 `npm run build`。产物位于 `rust-manager/dist`。构建时读取本次检出的源码和公开翻唱引擎清单，无需历史提交。`stage` 和 `ui` 是重新生成的目录，不要在其中保存用户数据。

## 安装与数据

- 管理器设置沿用 `%APPDATA%\dafiyu-desktop`。退出旧版再打开新版。关闭窗口会释放 WebView，重新打开返回总览，编辑后请先保存。
- 「全新安装」写入独立组件目录。「接入已有机器人」只保存经核对的路径。见[安装指南](../docs/ENVIRONMENT-INSTALL.md)。
- 标准版不包含管理器和 QQ Bridge 更新器。`scripts/local-install` 负责向导和接口裁剪，针对最终生成的资源运行 `scripts/compat.test.cjs`。
- `npm run test:rust` 检查 Rust 单测、Windows 加密、状态刷新、原样接入和安装组件检测。`npm run verify:build` 在隔离目录复核安装、后端、页面和卸载。
