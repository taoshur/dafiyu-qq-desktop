//! Read-only verification of a private diary turn. Never expose the diary body.
use super::{eligible, line, trim, Input, V};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::json;
use std::time::Duration;

fn relevant(i: &Input<'_>, before: &[V]) -> bool {
    if [
        "我的日记",
        "我写的日记",
        "我在写日记",
        "我想写日记",
        "我写日记",
    ]
    .iter()
    .any(|s| i.text.starts_with(s))
    {
        return false;
    }
    if i.text.contains("日记") {
        return true;
    }
    if i.text.chars().count() > 48
        || ![
            "写",
            "记好了",
            "记了没",
            "哪篇",
            "那篇",
            "这篇",
            "昨天的",
            "今天的",
            "昨晚的",
            "标题",
            "内容",
            "真的",
            "确定吗",
            "没骗我",
        ]
        .iter()
        .any(|x| i.text.contains(x))
        || [
            "作业", "报告", "论文", "代码", "作文", "小说", "写歌", "写信",
        ]
        .iter()
        .any(|x| i.text.contains(x))
    {
        return false;
    }
    before
        .iter()
        .rev()
        .filter(|m| eligible(m, i.seq))
        .take(if i.text.contains("写") { 16 } else { 6 })
        .any(|m| {
            super::safe_integer(&m["time"])
                .is_some_and(|t| (0..=1_800_000).contains(&i.now.saturating_sub(t)))
                && line(m).contains("日记")
        })
}

fn lookup(i: &Input<'_>, path: &str) -> rusqlite::Result<V> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_millis(25))?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
    // The writer uses the machine's local calendar. A correction like
    // "这是昨天的呀" still asks us to verify today, not fetch yesterday.
    let previous = ["昨天", "昨日", "昨晚"].iter().any(|w| i.text.contains(w))
        && !i.text.contains("今天")
        && !i.text.contains("这是")
        && !i.text.contains("那是")
        && ["写", "日记", "哪篇", "标题", "内容"]
            .iter()
            .any(|w| i.text.contains(w));
    let day: String = db.query_row(
        "SELECT date(?1/1000,'unixepoch','localtime',?2)",
        params![i.now, if previous { "-1 day" } else { "+0 days" }],
        |r| r.get(0),
    )?;
    let title: Option<String> = db
        .query_row(
            "SELECT substr(d.title,1,60) FROM diary_entries d JOIN diary_origins o
         ON d.date=o.date AND d.updated_at=o.updated_at
         WHERE d.date=?1 AND o.account=?2 AND o.conv=?3 AND d.updated_at<=?4 AND length(trim(d.body))>0",
            params![day, i.me, i.key, i.now],
            |r| r.get(0),
        )
        .optional()?;
    let mut fact = json!({"日期":day,"相对日期":if previous {"昨天"}else{"今天"},"状态":"未查到本会话已保存的日记"});
    if let Some(title) = title {
        fact["状态"] = json!("已保存");
        if [
            "什么",
            "啥",
            "标题",
            "内容",
            "哪篇",
            "写的",
            "写了些",
            "哪件事",
        ]
        .iter()
        .any(|w| i.text.contains(w))
            && !title.trim().is_empty()
            && !title.contains(char::is_control)
            && !title.contains("://")
            && !title.contains("sk-")
            && !title
                .split(|c: char| !c.is_ascii_digit())
                .any(|s| s.len() >= 5)
        {
            fact["标题"] = json!(trim(&title, 60));
        }
    }
    Ok(fact)
}

pub(super) fn verify(i: &Input<'_>, before: &[V]) -> Option<V> {
    if !i.owner || !i.key.starts_with("private:") || i.me.is_empty() || !relevant(i, before) {
        return None;
    }
    Some(
        i.diary_path
            .and_then(|path| lookup(i, path).ok())
            .unwrap_or_else(|| json!({"状态":"无法核实"})),
    )
}
