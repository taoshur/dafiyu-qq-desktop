//! Read-only verification of a private diary turn. Never expose the diary body.
use super::{eligible, line, trim, Input, V};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::json;
use std::time::Duration;

// A reminder and a status check are different. Only explicit requests can
// wake the writer; follow-ups must refer to an uninterrupted diary thread.
fn own(text: &str) -> bool {
    text.starts_with("我写日记")
        || super::has(
            text,
            &[
                "我的日记",
                "我写的日记",
                "我在写日记",
                "我想写日记",
                "我去写",
                "我来写",
                "我自己写",
                "我正在写",
                "我要写",
                "我想写",
                "我在写",
            ],
        )
}
fn unrelated(text: &str) -> bool {
    own(text)
        || crate::shared::diary_cancel(text)
        || super::has(
            text,
            &[
                "作业",
                "报告",
                "论文",
                "代码",
                "作文",
                "小说",
                "写歌",
                "写信",
                "签名",
                "说说",
                "换个话题",
                "算了",
                "不用了",
                "别催",
                "不聊了",
            ],
        )
}
fn reminder(text: &str) -> bool {
    static REQUEST: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
        r"^(?:嗯+|好[的呀啦啊]?|行|那|你|就|去|赶紧|快点?|赶快|现在|马上|赶紧去|记得|该|可以|开始|继续|请|给我|把它|把今天的|今天的?|昨天的?|昨日的?|昨晚的?|前天的?|把昨天的|把昨天|[,，。~～！!\s]){0,14}(?:写|补写|补上|补一下|补一篇|补写一下|写完|写好|写一下|写下来|写起来|写一篇|动笔)(?:吧|啦|了|呀|嘛|啊|哦|呗|喽|哟|哈|噢|[！!。~～\s🥹🥺👉👈])*$"
    ).unwrap()
    });
    text.chars().count() <= 48
        && !super::has(
            text,
            &["写了", "写好了", "写完了", "写好啦", "写完啦", "动笔了"],
        )
        && REQUEST.is_match(text)
}
fn follow(text: &str) -> bool {
    static STILL: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
        r"^(?:[^\p{L}\p{N}]|那|嗯|啊|哦|好|你|小鱼儿|大肥鱼|行|要|呀|啊|呢|吧|嘛|啦|吗|了|嘟|咋|还没|加油|快点|催你|等你|怎么[样啦了]|为什么|为啥|是|等会儿?|待会儿?|这么久|真[的嘟]?假[的嘟]?|真的|骗我|骗人|确定|好了没|完了没|进度|弄好|要|养成|习惯|到哪|差多少|还要多久|然后|现在|好了吗)+$"
    ).unwrap()
    });
    !text.is_empty()
        && text.chars().count() <= 48
        && !unrelated(text)
        && (STILL.is_match(text)
            || super::has(
                text,
                &[
                    "写",
                    "记好了",
                    "记了没",
                    "给我看看",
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
                ],
            ))
}

pub(crate) fn intent(text: &str, before: &[V], now: i64) -> &'static str {
    let text = text.trim();
    if text.is_empty() || own(text) || text.contains("日记本") || text.starts_with('/') {
        return "";
    }
    if text.contains("日记") {
        return if crate::shared::diary_action(text) && !unrelated(text) {
            "write"
        } else {
            "check"
        };
    }
    let writing = reminder(text);
    if !writing && !follow(text) {
        return "";
    }
    let mut reply_anchor = false;
    let mut last = None;
    for m in before.iter().rev().take(32) {
        let Some(t) = super::safe_integer(&m["time"]) else {
            break;
        };
        if !(0..=1_800_000).contains(&now.saturating_sub(t))
            || m["recalled"] == true
            || m["hasForward"] == true
            || m["hasMedia"] == true
            || m["media"].as_array().is_some_and(|a| !a.is_empty())
        {
            break;
        }
        let prior = line(m).trim();
        if m["isSelf"] == true {
            reply_anchor |= prior.contains("日记");
            continue;
        }
        if unrelated(prior) || prior.starts_with('/') {
            break;
        }
        if let Some(seq) = super::sequence(&m["seq"]) {
            if last.is_some_and(|prev| seq.checked_add(1) != Some(prev)) {
                break;
            }
            last = Some(seq);
        }
        if prior.contains("日记") {
            return if writing && now.saturating_sub(t) <= 900_000 {
                "write"
            } else {
                "check"
            };
        }
        if !follow(prior) && !reminder(prior) {
            break;
        }
    }
    // A bot's own assertion never authorizes writing.
    if reply_anchor {
        "check"
    } else {
        ""
    }
}

pub(crate) fn claim(t: &str) -> bool {
    static CLAIM: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(concat!(
        r"(?:正在|在|快|就要|马上|这就|现在|已经|刚刚?|每天都|等会儿?|待会儿?|等一下|一会儿?|回头)(?:就|去|给你|有|在|要|开始|继续|认真|努力|动笔|准备|把日记|把它|赶紧|好好|给它|了|呢|啦|[，。…~～\s]){0,8}(?:写|记下来|补上|动笔)|",
        r"写(?:好|完|过|了|着|到|下来了|一半|起来了)|(?:日记|我)(?:已经|刚|都|早就|当然|会|去|就|每天|有|一直|还在|开始){0,4}(?:写了|写完|写好|动笔|写的|记好|记下|保存|存好|写啦|写呢|写嘛|写呀)|",
        r"我(?:一会儿?|要|这就|去|会|准备|马上|就|已经|等下|待会儿?){1,4}写|补(?:好|完|上|写)(?:啦|了|咯|好|完)|写啦|我写好啦|已经完成|搞定了|最后一点|快好了|快完了|马上就好|再等|等我一下|等一下下|(?:差|剩)(?:一点|几句|最后)|收尾|写到哪|保存好了|已保存|存好了|写进去了"
    )).unwrap()
    });
    // Declining is legitimate. Suppress a negated clause only; a later
    // promise or success assertion still has to pass the same receipt check.
    static NEGATED: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?:还没|没有|没|不想|不打算|不愿意|不准备|不去|不|不会|不能|没说)(?:正在|在|已经|说自己|去)?(?:补好|补上|补完|写完|写过|写好|写了|写着|写|动笔|存好|保存|记好)").unwrap()
    });
    CLAIM.is_match(&NEGATED.replace_all(t, " "))
}

pub(crate) fn checked_reply<'a>(text: &'a str, fact: &V) -> &'a str {
    if !fact.is_object() {
        return text;
    }
    let status = super::s(&fact["状态"]);
    let past = fact["相对日期"] == "昨天";
    if status == "已保存" {
        if super::has(
            text,
            &[
                "没写",
                "没查到",
                "还没存",
                "没动笔",
                "在写",
                "正在",
                "马上",
                "最后一点",
                "等我",
                "没保存",
                "没有写",
                "就去写",
                "还没呢",
            ],
        ) {
            return if fact["相对日期"] == "前天" {
                "前天那篇已经存好啦。"
            } else if past {
                "昨天那篇已经存好啦。"
            } else {
                "今天这篇已经存好啦。"
            };
        }
    } else if claim(text)
        || super::has(
            text,
            &[
                "骗你干嘛",
                "真的真的",
                "当然写",
                "骗你啦",
                "已经好了",
                "我才没骗",
                "搞定了",
                "已经完成",
                "写啦",
                "写了啦",
            ],
        )
    {
        return if status == "无法核实" {
            "我这会儿查不到日记记录，没法确认有没有写好。"
        } else if fact["相对日期"] == "前天" {
            "前天那篇我没查到保存记录。"
        } else if past {
            "昨天那篇我没查到保存记录。"
        } else {
            "今天这篇还没查到保存记录呢。"
        };
    }
    text
}

fn lookup(i: &Input<'_>, path: &str, task: &V) -> rusqlite::Result<V> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_millis(25))?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
    let day = super::s(&task["date"]);
    let title: Option<String> = db
        .query_row(
            "SELECT substr(d.title,1,60) FROM diary_entries d JOIN diary_origins o
         ON d.date=o.date AND d.updated_at=o.updated_at
         WHERE d.date=?1 AND o.account=?2 AND o.conv=?3 AND d.updated_at<=?4 AND length(trim(d.body))>0",
            params![day, i.me, i.key, i.now],
            |r| r.get(0),
        )
        .optional()?;
    let mut fact = json!({"日期":day,"相对日期":task["label"],"状态":"未查到本会话已保存的日记"});
    if let Some(title) = title {
        fact["状态"] = json!("已保存");
        if [
            "什么",
            "啥",
            "标题",
            "给我看看",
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
    if !i.owner || !i.key.starts_with("private:") || i.me.is_empty() {
        return None;
    }
    let start = before
        .iter()
        .rposition(|m| !eligible(m, i.seq))
        .map_or(0, |n| n + 1);
    let task = super::diary_task::plan(i.text, &before[start..], i.now);
    if task.is_null() {
        return None;
    }
    if task["intent"] == "clarify" {
        return Some(json!({"状态":"无法核实","提示":"日期不明确，先问清楚是哪天"}));
    }
    Some(
        i.diary_path
            .and_then(|path| lookup(i, path, &task).ok())
            .unwrap_or_else(|| json!({"状态":"无法核实"})),
    )
}
