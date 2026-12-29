//! Derive short-lived context only from visible turns. Never write inferred facts to SQLite.
use super::*;
const HOUR: i64 = 3_600_000;

pub(super) fn literal(t: &str) -> bool {
    !has(
        t,
        &[
            "假如",
            "假设",
            "如果",
            "比如",
            "开玩笑",
            "逗你",
            "你说",
            "转述",
            "听说",
            "她说",
            "他说",
            "验证码",
            "密码",
            "身份证",
            "？",
            "?",
            "“",
            "「",
            "『",
            "\"",
            "假装",
            "例如",
            "要是",
            "是不是",
            "其实没有",
            "并不是",
        ],
    )
}
fn correction(t: &str) -> Option<(&str, bool)> {
    if !literal(t) {
        return None;
    }
    let t = t
        .trim()
        .trim_end_matches(['。', '！', '!', '呀', '啊', '啦']);
    for (head, like) in [
        ("我现在不喜欢", false),
        ("我不再喜欢", false),
        ("我已经不喜欢", false),
        ("我不喜欢", false),
        ("我现在喜欢", true),
        ("我喜欢", true),
    ] {
        if let Some(rest) = t.strip_prefix(head) {
            let obj = rest.trim_end_matches('了').trim();
            if (2..=18).contains(&obj.chars().count())
                && !obj.contains(['，', '。', '、', '但', '吗', '吧', '和', '：', ',', '\n'])
            {
                return Some((obj, like));
            }
        }
    }
    None
}
#[derive(Default)]
pub(super) struct Evidence<'a> {
    preferences: Vec<(&'a str, bool)>,
    changed: Vec<&'static str>,
    pub notes: Vec<String>,
}
impl Evidence<'_> {
    pub fn keep(&self, line: &str) -> bool {
        !self.preferences.iter().any(|(obj, like)| {
            let opposite = if *like {
                line.contains("不喜欢") || line.contains("讨厌")
            } else {
                line.contains("喜欢") && !line.contains("不喜欢")
            };
            opposite && line.contains(obj)
        }) && !self.changed.iter().any(|key| {
            topics::topic(line) == Some(*key)
                && (topics::plan(line)
                    || has(
                        line,
                        &[
                            "今天", "周一", "周二", "周三", "周四", "周五", "周六", "周日", "点钟",
                            "原定", "安排",
                        ],
                    ))
        })
    }
}
pub(super) fn gather<'a>(i: &Input<'a>, rows: &'a [V], history: &str, kind: Kind) -> Evidence<'a> {
    let mut out = Evidence::default();
    if i.me.is_empty() || i.now <= 0 || !i.key.starts_with("private:") || kind == Kind::Greeting {
        return out;
    }
    let user = rows
        .iter()
        .rev()
        .filter(|m| eligible(m, i.seq) && m["isSelf"] != true)
        .take(48)
        .filter_map(|m| Some((line(m), i.now.checked_sub(safe_integer(&m["time"])?)?)))
        .filter(|(_, age)| (0..14 * 24 * HOUR).contains(age));
    let mut seen = HashSet::new();
    for (text, age) in std::iter::once((i.text, 0)).chain(user) {
        if !literal(text) {
            continue;
        }
        if let Some((obj, like)) = correction(text) {
            if !out.preferences.iter().any(|(key, _)| *key == obj) {
                out.preferences.push((obj, like));
                if kind == Kind::Recall
                    && age > 0
                    && !history.contains(text)
                    && out.notes.len() < 2
                    && (i.text.contains(obj) || has(i.text, &["喜欢什么", "偏好", "爱好"]))
                {
                    out.notes.push(format!("近期本人说过：{}", trim(text, 40)))
                }
            }
        }
        if let Some(key) = topics::topic(text) {
            if seen.insert(key)
                && (topics::closed(text)
                    || has(text, &["改到", "改成", "推迟到", "延期到", "提前到"]))
            {
                out.changed.push(key);
            }
        }
    }
    if has(
        i.text,
        &["答应", "约好", "承诺", "说好了", "你说过", "还欠"],
    ) {
        if let Some(m) = rows.iter().rev().take(60).find(|m| {
            let text = line(m);
            eligible(m, i.seq)
                && m["isSelf"] == true
                && literal(text)
                && has(
                    text,
                    &["我答应", "我会", "说好了", "我帮你", "我陪你", "我记得要"],
                )
                && safe_integer(&m["time"])
                    .is_some_and(|at| (0..7 * 24 * HOUR).contains(&i.now.saturating_sub(at)))
                && out.keep(text)
        }) {
            if !history.contains(line(m)) {
                out.notes
                    .push(format!("我曾说过（不代表已完成）：{}", trim(line(m), 80)))
            }
        }
    }
    // Reference only captions already present in this conversation. No URL, file
    // path or additional call to a vision model. Never jump over a recalled image.
    if has(
        i.text,
        &[
            "刚才的图",
            "刚刚的图",
            "这张图",
            "上张图",
            "那张图",
            "那张截图",
            "刚才的表情",
            "刚才那张",
            "第二张",
            "第三张",
        ],
    ) {
        if let Some(m) = rows.iter().rev().take(12).find(|m| {
            m["isSelf"] != true
                && (m["recalled"] == true
                    || m["hasMedia"] == true
                    || m["media"].as_array().is_some_and(|list| !list.is_empty()))
        }) {
            if eligible(m, i.seq)
                && safe_integer(&m["time"])
                    .is_some_and(|at| (0..HOUR / 2).contains(&i.now.saturating_sub(at)))
            {
                let mut descriptions = Vec::new();
                for (n, media) in m["media"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(4)
                    .enumerate()
                {
                    let x = s(&media["summary"]).trim();
                    if !x.is_empty()
                        && !has(x, &["/", "\\", "验证码", "密码", "身份证", "[图片]"])
                        && !x.chars().any(char::is_control)
                        && !history.contains(x)
                    {
                        descriptions.push(format!("图{}「{}」", n + 1, trim(x, 36)));
                    }
                }
                if !descriptions.is_empty() {
                    out.notes.push(format!(
                        "上一条附图说明（非原图，不猜图中文字）：{}",
                        descriptions.join("、")
                    ));
                }
            }
        }
    }
    if has(
        i.text,
        &[
            "咱俩",
            "我们熟",
            "我们认识",
            "我们聊过",
            "我们一起",
            "我们的经历",
            "我们之前",
        ],
    ) {
        let mut exchanges = 0;
        let mut answered = false;
        for m in rows.iter().rev().take(60).filter(|m| eligible(m, i.seq)) {
            if m["isSelf"] == true {
                answered = true
            } else if answered {
                exchanges += 1;
                answered = false
            }
        }
        if exchanges > 0 {
            out.notes.push(format!(
                "此处近期可见{}轮交流，只引用有记录的共同话题，不推断认识时长或亲密关系。",
                exchanges
            ));
        }
    }
    out
}

// Do not infer a user's mood as a durable attribute. A new, explicit cue wins.
pub(super) fn tone(text: &str, rows: &[V], seq: u64, now: i64) -> &'static str {
    if !literal(text)
        || has(
            text,
            &[
                "没事了",
                "已经好了",
                "好多了",
                "不难过",
                "不伤心",
                "不紧张",
                "不焦虑",
                "不担心",
                "建议",
                "怎么办",
                "怎么做",
                "帮我想",
            ],
        )
    {
        return "";
    }
    if classify(text) == Kind::Emotion
        || has(
            text,
            &["好累", "没考好", "好失落", "别讲道理", "只想说说", "摔碎了"],
        )
    {
        return "先回应对方在意的具体细节，别急着讲道理或给建议。";
    }
    if has(text, &["嗯嗯", "唉", "是啊", "嗯。", "还有呢"])
        && rows
            .iter()
            .rev()
            .find(|m| eligible(m, seq) && m["isSelf"] != true)
            .is_some_and(|m| {
                safe_integer(&m["time"])
                    .is_some_and(|at| (0..HOUR / 2).contains(&now.saturating_sub(at)))
                    && literal(line(m))
                    && classify(line(m)) == Kind::Emotion
            })
    {
        return "接着听对方说，别催促或擅自下结论。";
    }
    if has(
        text,
        &[
            "我通过了",
            "我考过了",
            "拿奖了",
            "我成功了",
            "我做到了",
            "太开心了",
        ],
    ) {
        return "跟对方一起开心，接住这件具体的事。";
    }
    ""
}
