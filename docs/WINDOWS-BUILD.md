# Windows x64 构建与验收

## 4.15.0 标准完整版验收

发布版在仓库根目录执行 `npm run build`，对应 `pwsh -File rust-manager/scripts/build.ps1 -Standard -WithHarness`。打包前准备 SnowLuma、随包 Node、离线依赖和内置 DSH 所需文件。只构建桌面 DSH 接入时可以不传 `-WithHarness`。

桥接工具回归在 `rust-manager` 目录运行，使用模拟网关和隔离目录。

```powershell
$env:DF_RESIDENT='1'
$env:DF_DIRECT='1'
$env:DF_TEST_FAST='1'
$env:DF_TEST_POLICY='balanced'
foreach ($case in 'signature','post') {
    $env:DF_SOCIAL=$case
    node core/tests/loopback.mjs
    if ($LASTEXITCODE) { throw "工具回归失败 $case" }
}
Remove-Item Env:DF_SOCIAL
```

### 内置 DSH 回归

在 `rust-manager` 目录使用随包 Node 运行以下测试。工具顺序、图片上下文和并发快回复用离线样本验证。实际缓存命中率需查看模型服务的用量记录。

```powershell
.\stage\resources\SnowLuma\node.exe --test harness/economy.test.mjs harness/runtime.test.mjs harness/account.test.mjs
```

## 历史版本覆盖验收

4.15.0 支持用 GitHub 发布的 4.13.0 和 4.13.0 R2 标准完整版做覆盖测试。R2 用例会核对两张已移除的随包人格模板。也可使用 4.9.0、4.8.0 或 4.6.0。隔离安装不会清理本机旧程序，旧版移除逻辑需要用独立样本测试。发布时同时上传 `Dafiyu-Rust-Setup.exe` 和 `SHA256SUMS.txt`。

使用干净的独立目录准备管理器、桥接、随包 Node 和配套原生模块，运行[驻留和迁移测试](../rust-manager/RESIDENT_AND_MIGRATION.md)。本地验证目录可执行文件与安装器的验证分开记录。不要将用户的配置、原数据库、测试副本或日志打进安装包。

## 构建环境

使用 PowerShell 7、Git、Node.js 24 和 npm、Rust stable MSVC x64、Visual Studio C++ 构建工具、Windows SDK、NSIS 3 Unicode 和 WebView2。将 `makensis.exe` 加入 PATH。验收另需 Python 和 `psutil`，目录交互测试使用 `pywin32`。

普通开发和 CI 可以直接运行 `npm ci --ignore-scripts`、`npm test` 和 `cargo check --locked --manifest-path rust-manager/core/Cargo.toml`。这些检查无需登录 QQ 或取得 SnowLuma 安装包。

## 标准完整版的本地输入

仓库和 GitHub 自动生成的源码归档不包含以下文件。只使用经过授权的干净发行文件，不要从已登录的机器人目录复制。分发前核对[第三方声明](../THIRD_PARTY_NOTICES.md)。

| 位置 | 内容 |
| --- | --- |
| `vendor/SnowLuma/` | 原版 Windows x64 2.4.0，含 Node、客户端、原生组件、EULA 和隐私声明。清单见 [RUNTIME_ENTRIES](../src/main/bundled-snowluma.js)。 |
| `$env:DAFIYU_SNOW_BUILD_ROOT` | 指向独立的授权构建目录，使用绝对路径，须有 `.private-build` 标记。仅复制[运行文件清单](../rust-manager/scripts/snow-runtime.json)中的文件，逐项校验 SHA-256。目录不能包含 `config`、`data` 或 `logs`。此变量仅供构建使用。 |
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
node rust-manager/core/tests/cleanup.mjs
node rust-manager/core/tests/qzone.mjs
```

`npm run build` 调用 [build.ps1 -Standard -WithHarness](../rust-manager/scripts/build.ps1)，编译桥接与管理器，测试原生模块，生成 `rust-manager/dist/Dafiyu-Rust-Setup.exe` 和 `SHA256SUMS.txt`。`verify:build` 通过 `/ISOLATED` 检查安装文件、组件部署、模拟数据、WebView 页面和卸载。仅发布安装包与校验清单，不上传私有构建目录、测试结果、独立 SnowLuma 文件或旧版更新清单。

验证从 GitHub 版 4.13.0 R2 覆盖安装时，可将旧安装包保存在单独的目录，用绝对路径运行下列命令。脚本校验旧包摘要，在隔离目录安装旧版、覆盖安装新版并验证卸载时保留用户文件。

```powershell
pwsh -File rust-manager/scripts/verify.ps1 -PreviousInstaller 'D:\Dafiyu-4.13.0-r2\Dafiyu-Rust-Setup.exe'
```

## 从旧版控制中心切换到 Rust 版

本节适用于包含 `scripts/retire-legacy.ps1` 的新构建。GitHub 已发布的 v2.1.0 安装包没有此步骤。

新安装器在写入程序、快捷方式和卸载注册信息后，自动检查当前用户的旧版控制中心。安装器不弹出旧版卸载确认，不调用注册表里的卸载命令，不停止外部服务。当前覆盖 1.2.5 和 1.3.0 中与 `legacy-files.txt` 清单匹配的文件。新增支持版本前，需要核对发行目录、相对路径和 SHA-256。

- 发现运行中的旧进程、组件目录被引用、用户数据、未识别文件或路径重叠时，保留旧版并在完成页说明。
- 对确认归属的旧文件逐个暂存，重命名遇到文件锁时回退。配置、记忆库、独立组件、运行日志和缓存不会随旧程序一起删除。
- 只移除指向旧程序的快捷方式和匹配的旧版守护任务。隔离安装 `/ISOLATED` 不访问真实旧版清理流程。

可在 `rust-manager` 下用 Windows PowerShell 执行以下测试。参数指向本机已安装的旧版，或对应的 `win-unpacked` 目录。测试只将清单中的文件复制到 `target` 下，在副本中模拟卸载记录和计划任务。未打包目录缺少卸载器时使用同版本主程序模拟其版本信息，测试不会启动副本中的任何程序。

```powershell
powershell.exe -NoProfile -NonInteractive -File scripts/test-retire-legacy.ps1 -LegacySource "C:\path\to\Dafiyu Control Center"
```
