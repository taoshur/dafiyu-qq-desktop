//! Shared context selection for resident and adapter private replies.
#[path = "diary_context.rs"]
pub(crate) mod diary_context;
#[path = "diary_task.rs"]
pub(crate) mod diary_task;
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
// Preserve the meaning of each line: never send a truncated negation or date.
pub fn fit_memory(text: &str, mut remaining: usize) -> String {
    let mut lines = Vec::new();
    let mut heading = None;
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if line.starts_with('【') && line.ends_with('】') {
            heading = Some(line);
            continue;
        }
        let cost = line.encode_utf16().count()
            + usize::from(!lines.is_empty())
            + heading.map_or(0, |s: &str| s.encode_utf16().count() + 1);
        if cost > remaining {
            continue;
        }
        remaining -= cost;
        if let Some(title) = heading.take() {
            lines.push(title)
        }
        lines.push(line);
    }
    lines.join("\n")
}

pub fn noise(t: &str) -> bool {
    let t = t.trim_matches(|c: char| c.is_whitespace() || "。！？!~～，,.?".contains(c));
    t.chars().count() >= 2 && (t.chars().all(|c| c == '哈') || t.chars().all(|c| c == '嘻'))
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
    ) || t == "哈"
        || noise(t)
}
// Only explicit references can extend a photo discussion. A different
// incoming topic, gap, recall or attachment ends it immediately.
pub fn photo_reference(text: &str, rows: &[V], now: i64) -> Option<u64> {
    use std::sync::LazyLock;
    static QUESTION: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(concat!(
            r"(?:看不懂|没看懂|听不懂|解释|说了?什么|在说啥|什么意思).{0,8}(?:她|他|它|图)|",
            r"(?:他|她|它|图里|图上|上面)(?:在|是)?说(?:了?什么|的|啥)|",
            r"(?:这|那|刚才|上)(?:张)?(?:图|截图)|",
            r"第[一二三四五六七八九十百零两0-9]{1,4}(?:条|题|行|段|页|点|项|个知识点)|",
            r"^(?:你|麻烦你|请)?(?:能不能|能|可以)?(?:帮我|给我)?(?:翻译(?:一下|下)?|译成(?:中文|英文))",
            r"(?:吗|嘛)?[？?。！!]*$|^(?:这|那|我)?(?:个)?(?:看不懂|什么意思|写的什么|怎么解|怎么做)(?:啊|呀|呢|嘛|吗|[？?。！!🥹🥺])*$"
        )).unwrap()
    });
    let related = |t: &str| {
        let t = t.trim();
        t.len() <= 240
            && !t.starts_with('/')
            && QUESTION.is_match(t)
            && !has(
                t,
                &[
                    "不用翻译",
                    "别翻译",
                    "不翻译",
                    "换个话题",
                    "另一张",
                    "翻译软件",
                    "不说了",
                    "讲完了",
                    "我会了",
                    "做完了",
                ],
            )
    };
    if !related(text) {
        return None;
    }
    let mut last = None;
    for m in rows
        .iter()
        .rev()
        .take(16)
        .filter(|m| m["isSelf"] != true)
        .take(3)
    {
        let seq = sequence(&m["seq"]).filter(|x| *x > 0)?;
        let age = now.checked_sub(safe_integer(&m["time"])?)?;
        if !(0..=600_000).contains(&age)
            || m["recalled"] == true
            || m["hasForward"] == true
            || last.is_some_and(|prev| prev != seq + 1)
        {
            return None;
        }
        let media = m["media"].as_array().map(Vec::as_slice).unwrap_or_default();
        if !media.is_empty() {
            let image = &media[0];
            return (media.len() == 1
                && image["kind"] == "image"
                && image["emojiId"].is_null()
                && (image["subType"].is_null()
                    || image["subType"] == 0
                    || image["subType"] == "0")
                && !s(&image["summary"]).contains("动画表情"))
            .then_some(seq);
        }
        if m["hasMedia"] == true || !related(line(m)) {
            return None;
        }
        last = Some(seq);
    }
    None
}

// This is evidence of receipt only. Never infer that an image was
// understood, or close unrelated plans just because a photo arrived.
fn received_photo(work: &V, rows: &[V], seq: u64) -> bool {
    let Some(cursor) = sequence(&work["seq"]) else {
        return false;
    };
    rows.iter().any(|m| {
        m["isSelf"] != true
            && eligible(m, seq)
            && sequence(&m["seq"]).is_some_and(|q| q > cursor)
            && m["media"].as_array().is_some_and(|ms| {
                ms.iter().any(|img| {
                    img["kind"] == "image"
                        && img["emojiId"].is_null()
                        && (img["subType"].is_null()
                            || img["subType"] == 0
                            || img["subType"] == "0")
                        && !s(&img["summary"]).contains("动画表情")
                })
            })
    })
}
fn awaiting_photo(t: &str) -> bool {
    has(t, &["图", "照片"])
        && has(
            t,
            &[
                "等待",
                "等对方",
                "让对方发",
                "要求先看",
                "还没发",
                "尚未提供",
                "还没收到",
                "等发",
                "等看",
            ],
        )
}

pub fn related_query(text: &str) -> String {
    let mut out = text.to_owned();
    for set in [
        &["生日", "出生日期", "过生日"][..],
        &["喜欢", "偏好", "爱好"],
        &["讨厌", "不喜欢", "反感"],
        &["忌口", "过敏", "不能吃"],
        &["约好", "约定", "答应", "承诺"],
        &["考试", "期末", "备考", "考完", "考得"],
        &["答辩", "上台讲", "上去讲", "答完辩", "汇报"],
        &["作业", "实验报告", "交报告", "交作业"],
        &["聚餐", "约饭", "饭局"],
        &["面试", "复试", "面完"],
        &["旅行", "旅游", "出行"],
        &["计划", "打算", "安排"],
        &["办卡", "银行卡", "借记卡", "订阅", "续费", "年费"],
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
fn follows_turn(text: &str) -> bool {
    text.starts_with("发了QQ表情（")
        || (text.chars().count() <= 24
            && (has(
                text,
                &[
                    "我用",
                    "自己用",
                    "我刚说",
                    "改主意",
                    "说错了",
                    "我说的是",
                    "不是这个",
                    "前者",
                    "后者",
                    "或者",
                    "二选一",
                ],
            ) || text.starts_with("不是")
                || text.starts_with("就选")))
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
            "没考好",
            "好失落",
            "好累",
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
            "你答应",
            "你说过",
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
            "上去讲",
            "上台讲",
            "答完辩",
            "面完了",
            "考完了",
            "怎么样了",
            "说到哪",
            "前面",
            "为什么",
            "怎么办",
            "你觉得呢",
            "再说说",
            "第二个",
        ],
    ) || follows_turn(text)
        || text.chars().count() > 72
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
#[path = "persona.rs"]
pub mod persona;
fn role(card: &str, text: &str, owner: bool, limit: usize) -> String {
    if !card.contains("<!--qq-if:") {
        return persona::select(card, text, owner, false, limit, "");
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
#[path = "continuity.rs"]
mod continuity;
#[path = "exchange.rs"]
pub(crate) mod exchange;
#[path = "explain.rs"]
pub(crate) mod explain;
#[path = "topics.rs"]
mod topics;

// Only close a specific existing plan from a literal first-person completion.
pub(crate) fn closes_plan(plan: &str, text: &str) -> bool {
    let Some(topic) = topics::topic(plan) else {
        return false;
    };
    text.starts_with('我')
        && continuity::literal(text)
        && topics::closed(text)
        && !has(
            text,
            &[
                "他们",
                "朋友",
                "同学",
                "明年",
                "去年",
                "上次",
                "可能",
                "以为",
                "差点",
                "没考完",
                "没交完",
                "没结束",
                "不确定",
            ],
        )
        && topics::topic(text) == Some(topic)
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
    pub diary_path: Option<&'a str>,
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
        return json!({"history":"","summary":"","memory":"","card":card_for(i.card,i.text,i.owner,false,i.fast,"")});
    }
    // Recheck diary status before light turns (emoji, acknowledgments).
    if let Some(fact) = diary_context::verify(&i, &rows[..before]) {
        let history = select(
            &rows[..before],
            i.seq,
            n.min(cap(&i.fast["historyCount"], n)).min(6),
            b.min(340),
        );
        let mut result = output(i, history, String::new(), 0, "", "");
        result["diaryFact"] = fact;
        return result;
    }
    if let Some((history, checked)) = explain::context(&i, &rows[..before]) {
        let mut result = output(i, history, String::new(), 0, "", "");
        result["study"] = json!(true);
        if !checked.is_empty() {
            result["traversal"] = json!(checked);
        }
        return result;
    }
    // A vocative alone does not refer to an old task or an identity dispute.
    if exchange::vocative(i.text) {
        return output(i, String::new(), String::new(), 0, "", "");
    }
    let tone = if i.me.is_empty() || !i.key.starts_with("private:") {
        ""
    } else {
        continuity::tone(i.text, &rows[..before], i.seq, i.now)
    };
    // Emoji and acknowledgements carry no retrieval query. A delayed greeting
    // must not revive an old task, even if the daily note is still valid.
    if exchange::light(i.text) {
        let recent = &rows[..before];
        let start = recent
            .iter()
            .rposition(|m| {
                safe_integer(&m["time"])
                    .is_some_and(|at| i.now > 0 && i.now.saturating_sub(at) > 900_000)
            })
            .map_or(0, |n| n + 1);
        let history = select(
            &recent[start..],
            i.seq,
            n.min(6).min(cap(&i.fast["historyCount"], n)),
            b.min(400),
        );
        return output(i, history, String::new(), 0, "", tone);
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
    let evidence = continuity::gather(&i, &rows[..before], &history, kind);
    let received = received_photo(work, &rows[..before], i.seq);
    let summary = s(&i.st["summary"])
        .split_inclusive(['。', '！', '；', '\n'])
        .filter(|part| {
            evidence.keep(part) && !history.contains(part) && !(received && awaiting_photo(part))
        })
        .collect::<String>();
    if m > 0 {
        let work = topics::select(&i, &history, kind);
        let query = exchange::focus(i.text, &history, kind);
        for row in work
            .lines()
            .chain(evidence.notes.iter().map(String::as_str))
            .chain(
                i.memory
                    .lines()
                    .filter(|line| evidence.keep(line) && exchange::relevant(line, &query)),
            )
        {
            let t = row.trim();
            if t.strip_prefix("- ").is_some_and(|v| {
                !v.is_empty()
                    && (work.contains(v)
                        || history
                            .lines()
                            .any(|l| continuity::literal(l) && l.contains(v)))
            }) {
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
        let memory = fit_memory(&chunks.join("\n"), m.min(cap(&i.fast["memoryChars"], m)));
        return output(i, history, memory, a, &summary, tone);
    }
    output(i, history, String::new(), a, &summary, "")
}
pub fn card_for(
    card: &str,
    text: &str,
    owner: bool,
    group: bool,
    fast: &V,
    history: &str,
) -> String {
    let limit = cap(&fast["roleChars"], 4000);
    if card.contains("<!--qq-if:") {
        return role(card, text, owner, limit);
    }
    if fast["dynamicPersona"] == false {
        return trim(card, limit);
    }
    persona::select(card, text, owner, group, limit, history)
}
fn output(i: Input<'_>, history: String, memory: String, a: usize, summary: &str, tone: &str) -> V {
    let mut selected = card_for(i.card, i.text, i.owner, false, i.fast, &history);
    if !tone.is_empty()
        && !selected.is_empty()
        && i.fast["dynamicPersona"] != false
        && selected.encode_utf16().count() + tone.encode_utf16().count() + 1
            <= self::cap(&i.fast["roleChars"], 4000)
    {
        selected.push('\n');
        selected.push_str(tone)
    }
    // Count context in UTF-16 like the adapter. Preserve identity and the newest turns.
    let cap: usize = match classify(i.text) {
        Kind::Greeting => 1200,
        Kind::Normal => 3000,
        Kind::Follow => 3650,
        Kind::Recall => 3900,
        Kind::Emotion => 4200,
    };
    let remaining =
        cap.saturating_sub(selected.encode_utf16().count() + history.encode_utf16().count());
    let memory = fit_memory(&memory, remaining);
    let summary = exchange::summary(
        i.text,
        &history,
        summary,
        a.min(remaining.saturating_sub(memory.encode_utf16().count())),
    );
    json!({"history":history,"summary":summary,"memory":memory,"card":selected})
}
