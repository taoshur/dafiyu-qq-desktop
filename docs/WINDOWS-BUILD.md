# Windows x64 构建与验收

## 构建环境

使用 PowerShell 7、Git、Node.js 24 和 npm、Rust stable MSVC x64、Visual Studio C++ 构建工具、Windows SDK、NSIS 3 Unicode 和 WebView2。将 `makensis.exe` 加入 PATH。验收另需 Python 和 `psutil`，目录交互测试使用 `pywin32`。

普通开发和 CI 可以直接运行 `npm ci --ignore-scripts`、`npm test` 和 `cargo check --locked --manifest-path rust-manager/core/Cargo.toml`。这些检查无需登录 QQ 或取得 SnowLuma 安装包。

## 标准完整版的本地输入

仓库和 GitHub 自动生成的源码归档不包含以下文件。只使用经过授权的干净发行文件，不要从已登录的机器人目录复制。分发前核对[第三方声明](../THIRD_PARTY_NOTICES.md)。

| 位置 | 内容 |
| --- | --- |
| `vendor/SnowLuma/` | 原版 Windows x64 2.4.0，含 Node、客户端、原生组件、EULA 和隐私声明。清单见 [RUNTIME_ENTRIES](../src/main/bundled-snowluma.js)。 |
| `rust-manager/target/full-input/runtime.zip` | CPython 3.13.12 Windows x64 嵌入式发行包 |
| `rust-manager/target/full-input/MicrosoftEdgeWebview2Setup.exe` | Microsoft WebView2 Evergreen 引导程序 |
| `rust-manager/target/full-input/Node-LICENSE.txt` | 对应随包 Node 版本的许可文本 |
| `rust-manager/target/full-input/social/` | Python 社交工具依赖，使用下列命令安装到空目录 |

```powershell
py -3.13 -m pip install --only-binary=:all: --no-compile --target rust-manager/target/full-input/social -r rust-manager/scripts/requirements-social.txt
```

[full-input.ps1](../rust-manager/scripts/full-input.ps1) 固定输入摘要，验证微软安装程序签名并检查 Python 导入。若下载内容变动，先核实来源、版本和签名，再评审是否更新摘要。不要关闭校验。构建还会按锁文件安装 npm、Cargo 依赖。

## 构建与验证

在仓库根目录执行。构建会重新生成 `rust-manager/ui` 和 `rust-manager/stage/resources`。

```powershell
npm run build
npm run test:rust
node rust-manager/core/tests/loopback.mjs
npm run verify:build
python rust-manager/scripts/test-directory.py
```

`npm run build` 调用 [build.ps1 -Standard](../rust-manager/scripts/build.ps1)，编译桥接与管理器，测试原生模块，生成 `rust-manager/dist/Dafiyu-Rust-Setup.exe` 和 `SHA256SUMS.txt`。`verify:build` 通过 `/ISOLATED` 检查安装文件、组件部署、模拟数据、WebView 页面和卸载。仅发布安装包与校验清单，不上传私有构建目录、测试结果、独立 SnowLuma 文件或旧版更新清单。
