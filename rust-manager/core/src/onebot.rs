//! OneBot to model view. No URL fetching or tool invocation at this layer.
use super::*;
use std::collections::BTreeSet;

fn value(v: &V) -> String {
    match v {
        V::String(x) => x.clone(),
        V::Number(_) | V::Bool(_) => v.to_string(),
        _ => String::new(),
    }
}
fn either(d: &V, a: &str, b: &str) -> String {
    value(if d[a].is_null() { &d[b] } else { &d[a] })
}
fn trim(x: &str) -> &str {
    x.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}
fn segment(p: &V) -> String {
    let d = &p["data"];
    let summary = value(&d["summary"]);
    match p["type"].as_str().unwrap_or("未知") {
        "text" => value(&d["text"]),
        "at" => match value(&d["qq"]).as_str() {
            "all" => "@全体成员".into(),
            id => format!(
                "@{}",
                p["name"].as_str().filter(|v| !v.is_empty()).unwrap_or(id)
            ),
        },
        "face" => {
            let name = p["name"]
                .as_str()
                .filter(|v| !v.is_empty())
                .unwrap_or(trim(&summary));
            if name.is_empty() {
                format!("[表情#{}]", value(&d["id"]))
            } else {
                format!("[表情:{name}]")
            }
        }
        "mface" if !summary.is_empty() => format!("[表情:{summary}]"),
        "mface" => "[表情]".into(),
        "image" => {
            let s = trim(&summary);
            if !either(d, "emoji_id", "emojiId").is_empty()
                || either(d, "sub_type", "subType") == "1"
                || s.starts_with("表情")
                || s.starts_with("[表情")
            {
                let x = s.strip_prefix('[').unwrap_or(s);
                let x = x.strip_suffix(']').unwrap_or(x);
                let x = trim(
                    x.strip_prefix("表情")
                        .map(|t| t.strip_prefix([':', '：']).unwrap_or(t))
                        .unwrap_or(x),
                );
                if x.is_empty() {
                    "[表情包]".into()
                } else {
                    format!("[表情包:{x}]")
                }
            } else {
                "[图片]".into()
            }
        }
        "record" => "[语音]".into(),
        "video" => "[视频]".into(),
        "file" => format!("[文件{}]", value(&d["name"])),
        "json" => "[卡片消息]".into(),
        "markdown" if d["text"].is_null() && d["content"].is_null() => "[Markdown]".into(),
        "markdown" => either(d, "text", "content"),
        "forward" => {
            let id = ["id", "res_id", "file_id", "forward_id"]
                .iter()
                .find_map(|k| (!d[*k].is_null()).then(|| value(&d[*k])))
                .unwrap_or_default();
            let id = trim(&id);
            if !id.is_empty()
                && id.len() <= 256
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_:.-/=+@".contains(&b))
            {
                format!("[转发消息 id={id}]")
            } else {
                "[转发消息]".into()
            }
        }
        "reply" => {
            let parts = [value(&p["quote"]["sender"]), value(&p["quote"]["text"])];
            let label = parts
                .iter()
                .filter(|x| !x.is_empty())
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join("：");
            if label.is_empty() {
                "[引用消息]".into()
            } else {
                format!("[引用 {label}]")
            }
        }
        t => format!("[{t}]"),
    }
}
#[napi]
pub fn render_onebot(parts: Vec<V>) -> V {
    let (mut text, mut plain) = (String::new(), String::new());
    for part in parts {
        let label = segment(&part);
        text.push_str(&label);
        if part["type"] != "reply" {
            plain.push_str(&label)
        }
    }
    json!({"text":trim(&text),"plain":trim(&plain)})
}
#[napi]
pub fn wake_priority(reason: String) -> u32 {
    match reason.split(':').next().unwrap_or_default() {
        "private" => 100,
        "atMention" => 90,
        "question" => 80,
        "speaker" => 75,
        "nameMention" => 70,
        "keyword" => 60,
        "anyMessage" => 50,
        "replyCheck" => 40,
        "timeout" => 30,
        "proactiveCheck" => 20,
        _ => 0,
    }
}
#[napi]
pub fn timer_wake(reason: String) -> bool {
    matches!(
        reason.split(':').next(),
        Some("timeout" | "replyCheck" | "proactiveCheck" | "bootstrap" | "admin" | "play")
    )
}
#[napi]
pub fn defer_wake(mut backlog: Vec<V>, reason: String, seq: f64) -> Vec<V> {
    if !backlog
        .iter()
        .any(|v| v["reason"] == reason && v["seq"].as_f64() == Some(seq))
    {
        backlog.push(json!({"reason":reason,"seq":seq as i64}));
        backlog.drain(..backlog.len().saturating_sub(20));
    }
    backlog
}
// Never acknowledge unread messages hidden behind a private fast reply.
// The caller supplies already compacted messages, in oldest-first unread
// order and newest-first recent order. Truncation always respects UTF-16.
#[napi]
pub fn wake_packet(input: V) -> V {
    let limit = input["maxChars"].as_u64().unwrap_or(6000).clamp(500, 20000) as usize;
    let count = input["unreadCount"].as_u64().unwrap_or_default() as usize;
    let last = input["last"].as_u64().unwrap_or_default();
    let mut cursor = input["through"].as_u64().unwrap_or_default();
    let mut seen: BTreeSet<_> = input["seen"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(V::as_u64)
        .collect();
    let mut packet = json!({"messages":[],"recent":[],"unreadCount":count,"includedUnreadCount":0,"readThroughSeq":cursor,"partial":count>0});
    for field in ["messages", "recent"] {
        for item in input[field].as_array().into_iter().flatten() {
            let inserted = item["seq"].as_u64().filter(|n| seen.insert(*n));
            let mut next = cursor;
            while next < last && seen.contains(&(next + 1)) {
                next += 1
            }
            packet[field].as_array_mut().unwrap().push(item.clone());
            let n = packet["messages"].as_array().unwrap().len();
            packet["includedUnreadCount"] = json!(n);
            packet["readThroughSeq"] = json!(next);
            packet["partial"] = json!(n < count);
            if packet.to_string().encode_utf16().count() > limit {
                packet[field].as_array_mut().unwrap().pop();
                let n = packet["messages"].as_array().unwrap().len();
                packet["includedUnreadCount"] = json!(n);
                packet["readThroughSeq"] = json!(cursor);
                packet["partial"] = json!(n < count);
                if let Some(i) = inserted {
                    seen.remove(&i);
                }
                break;
            }
            cursor = next;
        }
    }
    packet["recent"].as_array_mut().unwrap().reverse();
    packet
}

// Return 0 for admission or the delay for the next quota check. Busy and
// deferred checks must not consume a slot; play has its own quota.
#[napi]
pub fn wake_delay(reason: String, times: Vec<f64>, now: f64, minute: f64, hour: f64) -> u32 {
    if reason == "play" {
        return 0;
    }
    let mut wait: f64 = 0.;
    for (limit, window) in [(minute, 60000.), (hour, 3600000.)] {
        if limit <= 0. {
            continue;
        }
        let mut count = 0;
        let mut oldest = f64::INFINITY;
        for &time in &times {
            if now - time < window {
                count += 1;
                oldest = oldest.min(time)
            }
        }
        if count as f64 >= limit {
            wait = wait.max(window - (now - oldest) + 500.)
        }
    }
    if wait > 0. {
        wait.round().clamp(1000., 60000.) as u32
    } else {
        0
    }
}
#[napi]
pub fn lease_status(flags: u32, started: f64, now: f64, lease: f64) -> String {
    for (mask, name) in [
        (1, "pendingWakeTimer"),
        (2, "pendingWakeKey"),
        (4, "promptRunning"),
        (8, "promptQueued"),
    ] {
        if flags & mask != 0 {
            return name.into();
        }
    }
    if !started.is_finite() || started <= 0. {
        "unknown"
    } else if now - started < lease {
        "turn"
    } else {
        "expired"
    }
    .into()
}
#[napi]
pub fn turn_counter(prev: f64, threshold: f64, in_progress: bool, reset: bool) -> V {
    let every = threshold.clamp(2., 200.);
    let due = prev + 1. >= every && !in_progress;
    json!({"every":every,"count":if due && reset{0.}else{prev+1.},"due":due})
}
#[napi]
pub fn can_send(
    allowed: bool,
    policy: String,
    current: String,
    session: String,
    actual: String,
) -> bool {
    allowed && policy == current && (session.is_empty() || session == actual)
}
// A notice has no message id. Never infer the peer from a nickname, or
// forward the customizable OneBot action/suffix as a user instruction.
#[napi]
pub fn private_poke_action(input: V) -> &'static str {
    let me = value(&input["account"]);
    let peer = value(&input["peer"]);
    let valid =
        |id: &str| !id.starts_with('0') && id.bytes().all(|b| b.is_ascii_digit()) && !id.is_empty();
    let seq = input["seq"].as_u64().unwrap_or(0);
    let last = input["last"].as_u64().unwrap_or(0);
    if !valid(&me)
        || !valid(&peer)
        || me == peer
        || input["key"] != format!("private:{peer}")
        || input["target"] != me
        || input["toSelf"] != true
        || !input["group"].is_null()
        || seq == 0
        || last < seq
    {
        return "agent";
    }
    // The fixed line can still be in flight after a later text reply.
    // Only the caller holding its actual delivery promise can settle it.
    if input["fixed"] == true {
        return "receipt";
    }
    if last == seq {
        return "fast";
    }
    // A newer confirmed exchange already superseded the notice. Only
    // consume it when the separate QQ poke was also acknowledged.
    if input["returned"] == true && input["answered"].as_u64() == Some(last) {
        return "covered";
    }
    "agent"
}

#[napi]
pub fn full_fast_candidate(
    text: String,
    private_chat: bool,
    enabled: bool,
    has_key: bool,
    max_len: f64,
    media: bool,
    forward: bool,
) -> bool {
    enabled
        && has_key
        && !(private_chat && (media || forward))
        && super::fast::fast_eligible(text, max_len)
}
#[napi]
pub fn format_reply(text: String) -> String {
    trim(
        trim(&text)
            .trim_start_matches(['"', '“', '「'])
            .trim_end_matches(['"', '”', '」']),
    )
    .to_owned()
}
#[napi]
pub fn drawing_question(text: String) -> bool {
    use regex::Regex;
    use std::sync::LazyLock;
    static ASK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"[吗么嘛呢]\s*[?.!。]*$|\?$|能不能|会不会|可不可以|能否").unwrap()
    });
    static DRAW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:(?:对了|顺便问一下|大肥鱼)[\s,、:]*)*(?:你\s*)?(?:(?:现在|目前)\s*)?(?:能不能|会不会|可不可以|能否|可以|能|会)\s*(?:画画|画图|画图片|绘画|生图)(?:[吗么嘛呢])?[\s?.!。]*$").unwrap()
    });
    ASK.is_match(trim(&text)) && DRAW.is_match(trim(&text))
}
#[napi]
pub fn cover_directed(
    private_chat: bool,
    quote_bot: bool,
    at_bot: bool,
    input: String,
    has_choice: bool,
    mentions_other: bool,
) -> bool {
    private_chat
        || quote_bot
        || at_bot
        || trim(&input)
            .strip_prefix('@')
            .unwrap_or(trim(&input))
            .starts_with("大肥鱼")
        || (has_choice && !mentions_other)
}
