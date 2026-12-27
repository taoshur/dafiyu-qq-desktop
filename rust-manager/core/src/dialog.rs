//! Side-effect-free context selection shared by resident and adapter private replies.
use crate::memory::safe_integer;
use serde_json::{json, Value as V};
use std::collections::HashSet;

fn s(v: &V) -> &str {
    v.as_str().unwrap_or_default()
}
fn trim(v: &str, n: usize) -> String {
    let mut left = n;
    v.chars()
        .take_while(|c| {
            if left < c.len_utf16() {
                return false;
            }
            left -= c.len_utf16();
            true
        })
        .collect()
}
fn cap(v: &V, default: usize) -> usize {
    v.as_u64().unwrap_or(default as u64).min(16000) as usize
}
fn has(t: &str, words: &[&str]) -> bool {
    words.iter().any(|w| t.contains(w))
}
pub fn small(t: &str) -> bool {
    let t = t.trim_matches(|c: char| c.is_whitespace() || "。！？!~～，,.?".contains(c));
    matches!(
        t,
        "你好"
            | "在吗"
            | "嗨"
            | "早"
            | "早安"
            | "晚安"
            | "午安"
            | "早上好"
            | "晚上好"
            | "谢谢"
            | "嘻嘻"
            | "拜拜"
            | "再见"
    ) || (!t.is_empty() && t.chars().all(|c| c == '哈'))
}
pub fn related_query(text: &str) -> String {
    let mut out = text.to_owned();
    for set in [
        &["生日", "出生日期", "过生日"][..],
        &["喜欢", "偏好", "爱好"],
        &["讨厌", "不喜欢", "反感"],
        &["忌口", "过敏", "不能吃"],
        &["约好", "约定", "答应", "承诺"],
        &["考试", "期末", "备考"],
        &["计划", "打算", "安排"],
        &["宠物", "猫咪", "小狗"],
        &["工作", "上班", "职业"],
    ] {
        if has(text, set) {
            for w in set {
                if !text.contains(w) {
                    out.push(' ');
                    out.push_str(w)
                }
            }
        }
    }
    out
}
#[derive(PartialEq, Clone, Copy, Debug)]
pub enum Kind {
    Greeting,
    Normal,
    Follow,
    Recall,
    Emotion,
}
pub fn classify(text: &str) -> Kind {
    if small(text) {
        Kind::Greeting
    } else if has(
        text,
        &[
            "难过",
            "烦死",
            "压力",
            "委屈",
            "伤心",
            "焦虑",
            "害怕",
            "孤独",
            "担心",
            "不开心",
            "睡不着",
            "崩溃",
            "陪陪我",
        ],
    ) {
        Kind::Emotion
    } else if has(
        text,
        &[
            "还记得",
            "记不记得",
            "记得我",
            "上次",
            "之前",
            "曾经",
            "上周",
            "昨天",
            "以前",
            "哪天",
            "生日",
            "你知道我",
            "我喜欢什么",
            "我叫什么",
            "我们约好",
            "前几天",
            "还欠",
        ],
    ) {
        Kind::Recall
    } else if has(
        text,
        &[
            "继续",
            "然后呢",
            "接着",
            "刚才",
            "刚刚",
            "那件",
            "那个",
            "后来",
            "回来了",
            "结果出来",
            "怎么样了",
            "说到哪",
            "前面",
            "为什么",
            "怎么办",
            "你觉得呢",
            "再说说",
            "第二个",
        ],
    ) || text.chars().count() > 72
    {
        Kind::Follow
    } else {
        Kind::Normal
    }
}
impl Kind {
    fn limits(self) -> (usize, usize, usize, usize) {
        match self {
            Self::Greeting => (3, 220, 0, 0),
            Self::Normal => (8, 760, 420, 240),
            Self::Follow => (22, 1100, 640, 400),
            Self::Recall => (8, 820, 1000, 400),
            Self::Emotion => (24, 1200, 640, 360),
        }
    }
}
fn line(m: &V) -> &str {
    let text = s(&m["text"]);
    if text.is_empty() {
        s(&m["plain"])
    } else {
        text
    }
}
pub fn sequence(v: &V) -> Option<u64> {
    safe_integer(v).and_then(|n| u64::try_from(n).ok())
}
fn eligible(m: &V, seq: u64) -> bool {
    m["recalled"] != true && sequence(&m["seq"]).is_none_or(|q| q < seq)
}
fn select(items: &[V], seq: u64, limit: usize, budget: usize) -> String {
    let mut lines = vec![];
    let mut left = budget;
    let mut last = None;
    for m in items.iter().rev().filter(|m| eligible(m, seq)) {
        if lines.len() >= limit || left < 12 {
            break;
        }
        let body = line(m).trim();
        let me = m["isSelf"] == true;
        if body.is_empty() || last == Some((me, body)) {
            continue;
        }
        last = Some((me, body));
        let prefix = if me { "我：" } else { "对方：" };
        let v = trim(
            body,
            left.saturating_sub(prefix.encode_utf16().count() + 1)
                .min(320),
        );
        left = left.saturating_sub(prefix.encode_utf16().count() + v.encode_utf16().count() + 1);
        lines.push(format!("{prefix}{v}"))
    }
    lines.reverse();
    lines.join("\n")
}

// Only explicitly marked optional sections are conditional. Always retain unmarked persona rules.
fn role(card: &str, text: &str, owner: bool, limit: usize) -> String {
    if !card.contains("<!--qq-if:") {
        return trim(card, limit);
    }
    let mut out = String::new();
    let mut rest = card;
    while let Some((prefix, part)) = rest.split_once("<!--qq-if:") {
        let Some((cond, part)) = part.split_once("-->") else {
            break;
        };
        let Some((content, tail)) = part.split_once("<!--qq-end-->") else {
            break;
        };
        if cond.trim().is_empty() || content.contains("<!--qq-if:") {
            break;
        }
        out.push_str(prefix);
        if cond.split('|').map(str::trim).any(|key| match key {
            "owner" => owner,
            "friend" => !owner,
            "" => false,
            _ => text.contains(key),
        }) {
            out.push_str(content)
        }
        rest = tail;
    }
    out.push_str(rest);
    trim(&out, limit)
}

fn cancelled(t: &str) -> bool {
    has(
        t,
        &[
            "取消",
            "不用提醒",
            "不用了",
            "别提",
            "不去了",
            "改主意",
            "已经完成",
            "已经办好",
            "别再提醒",
        ],
    )
}
// Select only typed, expiring notes belonging to this conversation. Never import other contacts' profiles.
fn working(st: &V, now: i64, seq: u64, me: &str, key: &str, kind: Kind, history: &str) -> String {
    let mut lines = Vec::new();
    let work = &st["dialogWork"];

    let newer = st["recentMessages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["isSelf"] != true && eligible(m, seq));
    let superseded = newer
        .clone()
        .any(|m| sequence(&m["seq"]) > sequence(&work["seq"]) && cancelled(line(m)));
    let recalled = st["recentMessages"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|m| m["recalled"] == true && sequence(&m["seq"]) <= sequence(&work["seq"]));
    if !recalled
        && work["account"] == me
        && !me.is_empty()
        && work["key"] == key
        && now > 0
        && safe_integer(&work["until"]).is_some_and(|t| t > now && t - now <= 86400000)
        && sequence(&work["seq"]).is_some_and(|q| q < seq)
    {
        for (k, title) in [
            ("topic", "话题"),
            ("follow", "待跟进"),
            ("mood", "当时的情绪"),
        ] {
            let value = s(&work[k]).trim();
            if k == "follow" && superseded
                || value.is_empty()
                || history.contains(value)
                || k == "mood" && kind != Kind::Emotion
            {
                continue;
            }
            lines.push(format!("{title}：{}", trim(value, 80)))
        }
    }
    if matches!(kind, Kind::Recall | Kind::Follow | Kind::Emotion) {
        for m in newer.rev() {
            let t = line(m).trim();
            if cancelled(t) {
                break;
            }
            if t.is_empty()
                || !safe_integer(&m["time"])
                    .is_some_and(|at| (0..=86400000).contains(&(now.saturating_sub(at))))
            {
                continue;
            }

            if has(
                t,
                &[
                    "明天",
                    "后天",
                    "等会",
                    "待会",
                    "约好",
                    "打算",
                    "记得提醒",
                    "答应",
                    "一会儿",
                    "稍后",
                ],
            ) {
                if history.contains(t) {
                    break;
                }
                lines.push(format!("此前对方提过（是否完成未知）：{}", trim(t, 84)));
                break;
            }
        }
    }
    lines.join("\n")
}
pub struct Input<'a> {
    pub st: &'a V,
    pub fast: &'a V,
    pub text: &'a str,
    pub seq: u64,
    pub now: i64,
    pub owner: bool,
    pub card: &'a str,
    pub memory: &'a str,
    pub me: &'a str,
    pub key: &'a str,
}
pub fn prepare(i: Input<'_>) -> V {
    let kind = classify(i.text);
    let (n, b, m, a) = kind.limits();
    let rows = i.st["recentMessages"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let before = rows
        .iter()
        .position(|r| r["isSelf"] != true && sequence(&r["seq"]) == Some(i.seq))
        .unwrap_or(rows.len());
    let work = &i.st["dialogWork"];
    if work.is_object() && (work["account"] != i.me || work["key"] != i.key || i.me.is_empty()) {
        // A restored session may still belong to the account that created it.
        return json!({"history":"","summary":"","memory":"","card":role(i.card,i.text,i.owner,cap(&i.fast["roleChars"],4000))});
    }
    // When a recent note covers this thread, keep a few turns of overlap.
    // Fall back to the full window when there is a gap or the prompt refers back explicitly.
    let fresh = !s(&i.st["summary"]).trim().is_empty()
        && i.now > 0
        && safe_integer(&work["until"]).is_some_and(|t| t > i.now && t - i.now <= 86400000)
        && sequence(&work["seq"]).is_some_and(|q| q < i.seq && i.seq - q <= 5)
        && !has(
            i.text,
            &["最初", "前面", "第二个", "第一个", "原话", "刚才", "说到哪"],
        );
    let n = match (kind, fresh) {
        (Kind::Follow, true) => 12,
        (Kind::Emotion, true) => 14,
        _ => n,
    };
    let history = select(
        &rows[..before],
        i.seq,
        n.min(cap(&i.fast["historyCount"], n)),
        b,
    );
    let mut seen = HashSet::new();
    let mut chunks = Vec::new();
    if m > 0 {
        let work = working(i.st, i.now, i.seq, i.me, i.key, kind, &history);
        let work = if cancelled(i.text) {
            String::new()
        } else {
            work
        };
        for row in work.lines().chain(i.memory.lines()) {
            let t = row.trim();
            if t.strip_prefix("- ")
                .is_some_and(|v| !v.is_empty() && (work.contains(v) || history.contains(v)))
            {
                continue;
            }
            if !t.is_empty() && !history.contains(t) && seen.insert(t) {
                chunks.push(t)
            }
        }
        if kind == Kind::Recall
            && i.memory.trim().is_empty()
            && i.st["dialogWork"]["account"] == i.me
            && i.st["dialogWork"]["key"] == i.key
            && !i.me.is_empty()
            && !work.is_empty()
        {
            for label in i.st["memberImpressions"]["私聊"]["traits"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(V::as_str)
                .take(3)
            {
                if !label.is_empty() && !history.contains(label) && seen.insert(label) {
                    chunks.push(label)
                }
            }
        }
        let memory = trim(&chunks.join("\n"), m.min(cap(&i.fast["memoryChars"], m)));
        return output(i, history, memory, a);
    }
    output(i, history, String::new(), a)
}
fn output(i: Input<'_>, history: String, memory: String, a: usize) -> V {
    json!({"history":history,"summary":trim(s(&i.st["summary"]),a),
 "memory":memory,"card":role(i.card,i.text,i.owner,cap(&i.fast["roleChars"],4000))})
}
