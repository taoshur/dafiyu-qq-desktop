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

需要重启 DSH，让 MCP 进程加载新的 B 站工具代码。

## 构建

```text
size: 153,094,996
sha256: 8D91AF5855CA678A9B556726B969BF7D3E5A2ACF29D1893735FB38C618A06D08
```

本次仅本地构建和安装，未推送、未发布。
