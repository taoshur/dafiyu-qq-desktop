//! Short conversational cues are local to this turn. Never persist a guess.
use super::*;

fn bare(t: &str) -> &str {
    t.trim_matches(|c: char| c.is_whitespace() || "。！!~～，,.…".contains(c))
}
fn ack(t: &str) -> bool {
    matches!(
        bare(t),
        "好" | "好呀"
            | "好哦"
            | "好喔"
            | "好啊"
            | "好的"
            | "好哒"
            | "好吧"
            | "好嘞"
            | "行"
            | "行吧"
            | "行呀"
            | "嗯"
            | "嗯嗯"
            | "嗯哼"
            | "知道了"
            | "知道啦"
            | "明白了"
            | "收到"
            | "了解了"
            | "ok"
            | "OK"
            | "哦"
            | "哦哦"
            | "噢"
            | "噢噢"
            | "随便吧"
            | "算了"
            | "就这样吧"
    )
}
fn emoji(c: char) -> bool {
    matches!(c as u32,0x1f300..=0x1faff|0x2600..=0x27bf|0x200d|0xfe0f)
}
fn tease(t: &str) -> bool {
    matches!(
        bare(t.trim_end_matches(emoji)),
        "逗你玩" | "逗你的" | "逗你玩呢" | "开玩笑的" | "骗你的"
    )
}
fn pause(t: &str) -> bool {
    matches!(
        bare(t),
        "这个嘛" | "那个嘛" | "怎么说呢" | "你猜" | "你猜呀"
    )
}

pub(crate) fn low_signal(t: &str) -> bool {
    let t = t.trim();
    small(t) || ack(t) || tease(t) || pause(t) || (!t.is_empty() && t.chars().all(emoji))
}

pub(crate) fn vocative(t: &str) -> bool {
    matches!(
        bare(t).trim_end_matches(emoji).trim(),
        "小鱼儿" | "大肥鱼" | "小肥鱼" | "小鱼鱼"
    )
}

pub(crate) fn light(t: &str) -> bool {
    low_signal(t) || vocative(t) || t.starts_with("发了QQ表情（")
}

// Keep explicit recall and personal preferences broad. For a large general
// recall pool, match the current topic before spending the prompt budget.
pub(super) fn focus(text: &str, history: &str, kind: Kind) -> HashSet<String> {
    if kind == Kind::Recall
        || has(
            text,
            &[
                "喜欢", "讨厌", "偏好", "爱好", "过敏", "忌口", "生日", "记得", "还记", "上次",
                "之前",
            ],
        )
    {
        return HashSet::new();
    }
    let mut words = grams(&related_query(text), 2);
    if matches!(kind, Kind::Follow | Kind::Emotion) || words.len() < 3 {
        for t in history.lines().rev().take(4) {
            if let Some((_, body)) = t.split_once('：') {
                words.extend(grams(body, 2));
            }
        }
    }
    words.retain(|x| {
        !matches!(
            x.as_str(),
            "什么"
                | "这个"
                | "那个"
                | "怎么"
                | "今天"
                | "一下"
                | "自己"
                | "一个"
                | "就是"
                | "真的"
                | "现在"
                | "大肥"
                | "肥鱼"
        )
    });
    words
}
pub(super) fn relevant(line: &str, query: &HashSet<String>) -> bool {
    // Free-form user notes have no retrieval metadata. Only filter
    // structured retrieval rows, never custom instructions or profile text.
    let Some(body) = line.trim().strip_prefix("- ") else {
        return true;
    };
    let event = body.trim_start_matches('~');
    let tagged = (body.contains('=') && body.contains('·'))
        || event.starts_with("[日期不确定]")
        || (event.as_bytes().get(2) == Some(&b'-') && event.as_bytes().get(5) == Some(&b' '));
    !tagged || query.is_empty() || !query.is_disjoint(&grams(body, 2))
}

// No model input is interpolated into the system instructions.
pub(crate) fn cue(text: &str, history: &str) -> &'static str {
    let mut replies = history.lines().rev().filter_map(|s| s.strip_prefix("我："));
    let Some(last) = replies.next() else {
        return "";
    };
    if matches!(
        bare(text),
        "能" | "可以呀" | "能呀" | "可以啊" | "不能" | "不行"
    ) && (has(last, &["？", "?", "能不能", "可以吗", "好不好", "吗"])
        || bare(last).ends_with('不'))
    {
        return "这句在回答你上一个问题。只接着那件事说，不另起旧话题，不把答应当作已经做完。";
    }
    if ack(text) {
        if has(
            last,
            &[
                "？",
                "?",
                "要不要",
                "好不好",
                "可以吗",
                "行不行",
                "要我",
                "帮你",
                "约好",
            ],
        ) {
            return "结合上一句理解简短答复，保留尚未履行的约定，不再问相同的问题。";
        }
        if matches!(
            bare(text),
            "算了" | "就这样吧" | "随便吧" | "哦" | "噢" | "行吧" | "好吧"
        ) {
            return "对方可能想收尾，轻轻接住即可，不追问、不劝说，也别猜测对方生气。";
        }
        return "对方已回应，简短自然收尾，不再重复上一轮的提醒、理由或建议，也不用另找问题。";
    }
    if tease(text) {
        return "对方在逗你，顺着玩笑接话，别追问刚才的问题。";
    }
    if pause(text) {
        return "对方在卖关子或斟酌，接住语气，别逼问。";
    }
    if matches!(
        bare(text),
        "想" | "想呀" | "不想" | "我用呀" | "我自己用" | "自己用" | "前者" | "后者"
    ) {
        return "这是对前一个问题的回答，承接选项或用途，意愿和实际完成要区分。";
    }
    if text.starts_with("发了QQ表情（") || (!text.is_empty() && text.chars().all(emoji)) {
        return "顺着对方的表情接话即可，不再复述自己刚说的事或要求，别逐字解释、索要解释或强行拉回旧话题。";
    }
    if has(text, &["再说一遍", "再提醒", "为什么", "怎么", "？", "?"]) {
        return "";
    }
    if let Some(prev) = replies.next() {
        let runs = grams(prev, 4);
        if !runs.is_disjoint(&grams(last, 4)) {
            return "刚才两次回复有重复，接着对方的新信息聊，别反复叮嘱。";
        }
    }
    ""
}
fn grams(t: &str, n: usize) -> HashSet<String> {
    let mut set = HashSet::new();
    for word in t.split(|c: char| !c.is_alphanumeric()) {
        let chars: Vec<_> = word.chars().map(|c| c.to_ascii_lowercase()).collect();
        for part in chars.windows(n) {
            set.insert(part.iter().collect());
        }
    }
    set
}

// Rank complete sentences, then restore chronological order. Explicit subjects
// outweigh incidental overlap with recent replies. Budgets are in UTF-16 units.
pub(crate) fn summary(text: &str, history: &str, raw: &str, limit: usize) -> String {
    if limit == 0 || raw.is_empty() {
        return String::new();
    }
    if ack(text) && history.lines().any(|s| s.starts_with("我：")) {
        return String::new();
    }
    if raw.encode_utf16().count() <= limit {
        return raw.to_owned();
    }
    let query = grams(text, 2);
    let recent = grams(
        &history
            .lines()
            .rev()
            .take(6)
            .map(|s| s.split_once('：').map_or(s, |(_, t)| t))
            .collect::<Vec<_>>()
            .join("\n"),
        2,
    );
    let mut chunks: Vec<_> = raw
        .split_inclusive(['。', '！', '；', '\n', '？'])
        .enumerate()
        .filter(|(_, s)| !s.trim().is_empty())
        .map(|(idx, part)| {
            let words = grams(part, 2);
            let score = query.intersection(&words).take(4).count() * 8
                + recent.intersection(&words).take(5).count()
                + if topics::topic(text).is_some() && topics::topic(text) == topics::topic(part) {
                    6
                } else {
                    0
                };
            (score, idx, part)
        })
        .collect();
    chunks.sort_unstable_by_key(|&(score, idx, _)| std::cmp::Reverse((score, idx)));
    // If the subject is clear, don't fill spare space with unrelated chatter.
    // Keep fallback summaries for genuinely ambiguous follow-ups.
    let best = chunks.first().map_or(0, |c| c.0);
    let minimum = if best >= 6 {
        2
    } else if best >= 2 {
        1
    } else {
        0
    };
    let mut used = HashSet::new();
    let mut chosen = Vec::new();
    let mut left = limit;
    for (score, idx, part) in chunks {
        if score < minimum {
            break;
        }
        if !used.insert(part.trim()) {
            continue;
        }
        let cost = part.encode_utf16().count();
        if cost <= left {
            chosen.push((idx, part.to_owned()));
            left -= cost;
        } else if chosen.is_empty() {
            let mut suffix = String::new();
            for c in part.chars().rev() {
                if c.len_utf16() > left {
                    break;
                }
                suffix.push(c);
                left -= c.len_utf16();
            }
            chosen.push((idx, suffix.chars().rev().collect()));
        }
        if left < 2 {
            break;
        }
    }
    chosen.sort_unstable_by_key(|x| x.0);
    chosen.into_iter().map(|(_, s)| s).collect()
}
