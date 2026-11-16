# Dafiyu Control Center 1.2.2

## B 站写操作台账

- `bili_reply` 成功后记录回复评论
- `bili_send_dynamic` 成功后记录动态
- `bili_send_opus` 成功后记录专栏
- `bili_send_message` 成功后记录私信
- 记录写入本地 `state/bili-watch.jsonl`，正文最多 200 字
- 管理器 B 站活动页新增对应标签和内容预览
- 只保存在本机，不上传 B 站凭据、Cookie 或内容

需要重启 DSH，让 MCP 进程加载新的 B 站工具代码。

## 构建

```text
size: 153,087,103
sha256: 09A92053550B2839226F8746A2106C875A07210941EAEE9740D4ED62501A199C
```

本次仅本地构建和安装，未推送、未发布。
