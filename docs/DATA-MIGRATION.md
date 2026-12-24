# 数据迁移与兼容性

## 原则

升级只做增量迁移，不重建、不清空、不覆盖用户数据。

## 桌面配置

位置：

```text
%APPDATA%\dafiyu-desktop\config\config.json
```

- 缺少 `schemaVersion` 时自动迁移到 1
- 迁移前备份：
  ```text
  config.json.pre-schema-1-<时间戳>.bak
  ```
- 保留未知字段；未来版本新增字段不会丢失
- 配置损坏时不覆盖原文件，只报告不可用
- 写入使用临时文件 + rename 原子替换

## Memory V3/V4

位置：

```text
<qq-bridge>/state/memory.db
```

- Memory V4 只新增列：
  - `importance`
  - `activation`
  - `last_recalled_at`
  - `reinforcement_count`
  - `lifecycle_state`
- 检测到旧 schema 时，先用 SQLite `VACUUM INTO` 备份：
  ```text
  memory.db.pre-v4-<时间戳>.bak
  ```
- 备份失败则停止迁移，不在无备份状态下改 schema
- 不删除 facts/events/messages
- 归档只改 `lifecycle_state`，不改变 `status`，不删除证据

## qq-bridge/DSH 数据

桌面升级不会：

- 覆盖已有 qq-bridge 目录
- 改写 qq-bridge 的 `config.json`
- 删除 `state/`、`social-v2.json`、`bili-watch.jsonl`
- 复制生产记忆到新目录

新安装才使用安装包内置源码。

## 2.1.0 接入步骤

1. 记录原组件位置，给配置、角色和数据库做一致性备份，退出旧管理器。
2. 安装管理器，选择「接入已有机器人」，核对原目录和记忆库后点「原样接入」。
3. 启动后检查登录、服务状态和长期记忆计数。此操作沿用原桥接，不触发代码替换或强制数据库升级。
4. 如需恢复，先停止写入，再核对备份和目标路径。不要覆盖仍有未备份消息的数据库。

历史版本的数据库迁移行为以对应版本为准。详见[配置与备份](CONFIG-INVENTORY.md#setup-and-backup)。
