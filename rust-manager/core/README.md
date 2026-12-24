# QQ Bridge 原生模块 2.1.0

Rust 通过 Node-API 提供本机 OneBot 通信、消息去重与权限检查、DSH 本地中继、记忆召回、日记和媒体任务调度等功能。桥接业务仍由 Node 运行。SnowLuma 原版登录和客户端保持独立。

`prepare.cjs` 将编译出的 DLL 作为 `dafiyu-core.node` 放入生成目录，对随包桥接应用适配，按锁文件安装依赖并运行测试。该步骤不读取用户的 QQ Bridge 工作目录。原样接入不会为老版本注入模块。

在仓库根目录可执行 `cargo check --locked --manifest-path rust-manager/core/Cargo.toml`。完成[标准版构建](../../docs/WINDOWS-BUILD.md)后，进入 `rust-manager` 运行 `node core/tests/loopback.mjs`，通过本机模拟服务验证桥接链路。测试结果不代表实际 QQ 投递。
