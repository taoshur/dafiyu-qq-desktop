# Dafiyu Control Center 1.2.3

## 管理器原生抖音

- 新增管理器“抖音”页面
- 不依赖 DSH 插件
- 自主评论/私信默认关闭，开启后按限额执行
- 支持加密保存抖音 Cookie（Electron safeStorage）
- 支持配置启用、定时、分享、评论/私信开关
- 支持运行一轮（真实采集脚本 + mock 判断）
- 抖音内容写入 memory_candidates，不直接写 facts/events
- 分享通过 qqbridge 发送到 ownerQQ
- 评论/私信走 WriteGuard，默认关闭且需要 confirm

真实采集需要本机 Python + `curl_cffi`/`httpx`，并且需要先配置抖音 Cookie。  
评论/私信需要 Chrome；真实账号验证尚未执行。

## 构建

size: 153,537,529
sha256: C0F9E2A30043A294A1BF3DAC8C287411AC3263E362851E42CD2263DCD48E51F5

本次仅本地构建和安装，未推送、未发布。
