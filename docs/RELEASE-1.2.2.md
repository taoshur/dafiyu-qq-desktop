# Dafiyu Control Center 1.2.2

## B 站写操作台账

- `bili_reply` 成功后记录回复评论
- `bili_send_dynamic` 成功后记录动态
- `bili_send_opus` 成功后记录专栏
- `bili_send_message` 成功后记录私信
- 记录写入本地 `state/bili-watch.jsonl`，正文最多 200 字
- 管理器 B 站活动页新增对应标签和内容预览
- 只保存在本机，不上传 B 站凭据、Cookie 或内容

## 称呼边界修复

- 非 owner 私聊提示词加入明确身份边界
- 禁止把朋友称为「爸爸」「老爸」「爹」或亲属称呼
- 快通道、普通 agent、活跃私聊三条路径都加保护

## 管理器稳定性

- 默认关闭硬件加速，避免 DSH/Chromium 重启时共享 GPU 路径导致管理器 renderer 崩溃
- renderer 崩溃后自动重载，不再直接留下一个空窗口
- 窗口异常销毁时自动重建
- 管理器仍保持托盘常驻，不会因为 DSH 关闭而主动退出

需要重启 DSH，让 MCP 进程加载新的 B 站工具代码。

## 构建

```text
size: 153,095,418
sha256: 53307B4526D52E731829D9B083B89938A87A784F6FE3234F402E5DFBC2BCA177
```

本次仅本地构建和安装，未推送、未发布。
