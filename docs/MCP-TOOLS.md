# MCP 工具清单

> 版本：Dafiyu Control Center 1.2.3  
> 工具由内置 qq-bridge 的 MCP server 提供；实际是否启用由 `config.json` 的 `socialV2.tools`、表情、语音、RVC 等开关决定。  
> 运行时以 `qq_get_prompt` 返回的 `enabledTools` 为准。下面列出的是代码中已经存在的工具，不代表每个安装默认全部开启。

## 工具来源

- QQ / 宿主：`qq-bridge/src/mcp-snowluma-safe.js`
- Android：`qq-bridge/src/mcp-android.js`
- 联网搜索：`qq-bridge/src/mcp-web-search-safe.js`
- B 站：`qq-bridge/tools/bilibili-mcp/mcp_server.py`

新增 MCP 工具后，需要重启一次 DSH 的 MCP 进程，模型工具列表才会更新。

## QQ / 宿主工具（58）

### 会话读取

`qq_status`、`qq_list_groups`、`qq_get_group_members`、`qq_get_group_history`、`qq_get_prompt`、`qq_get_unread_messages`、`qq_get_recent_messages`、`qq_get_my_recent_messages`、`qq_get_message_detail`、`qq_get_active_members`、`qq_social_state`、`qq_get_forward_msg`、`qq_get_message_images`

### 发送与互动

`qq_send_group_message`、`qq_send_private_message`、`qq_reply`、`qq_send_burst`、`qq_send_message`、`qq_send_poke`、`qq_send_image`、`qq_send_image_data`、`qq_set_poke_style`、`qq_report_feedback`

### 唤醒与已读

`qq_mark_read`、`qq_set_wake_config`、`qq_wait_for_messages`

### 记忆与黑话

`qq_memory_append`、`qq_memory_query`、`qq_memory_remove`、`qq_memory_clear`、`qq_slang_query`、`qq_slang_submit`

### 日记

`qq_diary_context`、`qq_diary_write`

### 表情包

`qq_list_stickers`、`qq_get_sticker_image`、`qq_send_sticker`、`qq_collect_sticker`、`qq_sticker_note`、`qq_set_sticker_remark`

### 语音与唱歌

`qq_list_voices`、`qq_send_voice`、`qq_say`、`qq_sing`

### QQ 空间与好友

`qq_qzone_feeds`、`qq_qzone_detail`、`qq_qzone_like`、`qq_qzone_comment`、`qq_qzone_reply`、`qq_qzone_images`、`qq_post_qzone`、`qq_set_signature`、`qq_handle_friend_request`、`qq_approve_friend_request`、`qq_whitelist_add`

### 画图与宿主状态

`qq_draw`、`qq_get_self_image`、`snowluma_status`

## Android 工具（14）

`android_status`、`android_screenshot`、`android_ui`、`android_tap`、`android_swipe`、`android_key`、`android_batch`、`android_text`、`android_launch`、`android_close`、`android_packages`、`android_adb`、`android_listen`、`android_capture_share`

这些工具依赖本机 Android 模拟器和 adb，属于可选能力。

## 联网搜索（2）

`web_search`、`web_fetch`

只读搜索 / 抓取，不执行本地操作。

## B 站 MCP（可选，27）

需要本机 `qq-bridge/tools/bili-venv`、B 站凭证和 DSH profile 中的 MCP 配置。

### 登录与只读

`bili_login`、`bili_login_check`、`bili_check_credential`、`bili_search`、`bili_comments`、`bili_subtitle`、`bili_danmaku`、`bili_video_info`、`bili_hot_videos`、`bili_hot_buzzwords`、`bili_weekly_hot`、`bili_rank`、`bili_video_zones`、`bili_user_info`、`bili_user_videos`、`bili_favorite_lists`、`bili_favorite_content`、`bili_unread_messages`、`bili_received_replies`、`bili_received_at_and_likes`

### 写入 / 发布

`bili_reply`、`bili_crawl`、`bili_send_dynamic`、`bili_send_opus`、`bili_upload_video`、`bili_upload_video_multi`、`bili_send_message`

B 站写操作使用本机登录凭证，可能触发平台风控；发布前先确认内容和可见范围。

## 抖音

抖音 worker 是**管理器原生功能**，不是 MCP server，也不依赖 `dsh-douyin-scroll` DSH 插件，因此没有 `douyin_*` MCP 工具。

管理器中对应的能力：

- 抖音页面：采集、判断、记忆、分享、评论、私信、联系人
- 抖音发现直接写入 Memory V4 `events`
- 评论通过页面接口 `/comment/publish/`，真实 @ 使用 `text_extra`
- 互关联系人通过 HTTP 读取

相关文档：[DOUYIN-ARCHITECTURE.md](DOUYIN-ARCHITECTURE.md)、[DOUYIN-ADAPTERS.md](DOUYIN-ADAPTERS.md)

## 更新记录

- **1.2.3**：补充 `qq_report_feedback`、B 站登录/发布工具和抖音原生能力说明；工具总数按当前源码重新核对。
