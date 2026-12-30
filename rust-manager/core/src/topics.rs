//! Reconstruct open plans only from this conversation's bounded history.
//! No parallel copy of private messages or identifiers survives a recall.
use super::*;
const HOUR: i64 = 3600000;
const TERMS: &[(&str, &[&str])] = &[
    ("考试", &["考试", "考完", "备考", "期末考", "考得", "考了"]),
    ("答辩", &["答辩", "上去讲", "上台讲", "答完辩"]),
    ("聚餐", &["约饭", "聚餐", "吃饭", "饭局"]),
    ("报告", &["报告", "交作业", "论文"]),
    ("面试", &["面试", "复试", "面完了"]),
    ("作品", &["作品", "画展", "交稿"]),
    ("比赛", &["比赛", "决赛", "参赛"]),
    ("出行", &["旅行", "旅游", "出游", "出发"]),
    ("就医", &["看病", "复诊", "挂号", "医院"]),
    ("会议", &["开会", "会议"]),
    (
        "订阅支付",
        &["办卡", "银行卡", "借记卡", "订阅", "续费", "年费"],
    ),
];
pub(super) fn topic(text: &str) -> Option<&'static str> {
    let mut hits = TERMS.iter().filter(|(_, words)| has(text, words));
    let first = hits.next()?.0;
    hits.next().is_none().then_some(first)
}
pub(super) fn closed(text: &str) -> bool {
    !has(
        text,
        &[
            "没取消",
            "不取消",
            "没有取消",
            "未取消",
            "别取消",
            "还没",
            "没完成",
            "如果",
            "开玩笑",
            "逗你",
            "假如",
            "是否",
            "要不要",
            "？",
            "?",
        ],
    ) && (cancelled(text)
        || has(
            text,
            &[
                "考完了",
                "答完辩",
                "答辩完了",
                "面完了",
                "汇报完了",
                "交完了",
                "已经结束",
                "已经交了",
                "已完成",
                "结束了",
                "取消了",
            ],
        ))
}
pub(super) fn plan(t: &str) -> bool {
    has(
        t,
        &[
            "明天",
            "后天",
            "今晚",
            "等会",
            "待会",
            "约好",
            "打算",
            "记得提醒",
            "答应",
            "一会儿",
            "稍后",
            "周末",
            "下周",
            "下星期",
            "下月",
            "下个月",
            "提前到",
            "延期到",
            "改到",
            "推迟到",
            "改成",
            "准备去",
        ],
    ) && !has(
        t,
        &[
            "如果",
            "假如",
            "开玩笑",
            "假设",
            "？",
            "?",
            "别人的",
            "验证码",
            "密码",
            "身份证",
        ],
    )
}
fn ttl(t: &str) -> i64 {
    if has(t, &["下个月", "下月"]) {
        60 * 24 * HOUR
    } else if has(t, &["下周", "下星期", "周末"]) {
        14 * 24 * HOUR
    } else if has(t, &["后天"]) {
        72 * HOUR
    } else if t.contains("明天") {
        48 * HOUR
    } else if has(t, &["等会", "待会", "一会儿", "稍后"]) {
        4 * HOUR
    } else {
        24 * HOUR
    }
}
pub(super) fn select<'a>(i: &Input<'a>, history: &str, kind: Kind) -> String {
    let work = &i.st["dialogWork"];
    let cursor = sequence(&work["seq"]);
    let mut notes = Vec::new();
    let rows = i.st["recentMessages"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let before = rows
        .iter()
        .position(|m| m["isSelf"] != true && sequence(&m["seq"]) == Some(i.seq))
        .unwrap_or(rows.len());
    let rows = &rows[..before];
    let t = i.text;
    let mut plans: Vec<(&str, &'a str, i64)> = vec![];
    let mut update = |raw: &'a str, at: i64, stored: bool| {
        let key = topic(raw).unwrap_or("");
        if closed(raw) {
            // Ambiguous cancellation suppresses reminders until clarified.
            plans.retain(|(k, _, _)| !key.is_empty() && !k.is_empty() && *k != key);
        } else if stored || plan(raw) {
            plans.retain(|(k, _, _)| *k != key);
            if (0..ttl(raw)).contains(&i.now.saturating_sub(at)) {
                plans.push((key, raw, at))
            }
        }
    };
    let valid = i.now > 0
        && !i.me.is_empty()
        && work["account"] == i.me
        && work["key"] == i.key
        && cursor.is_some_and(|q| q < i.seq)
        && safe_integer(&work["until"]).is_some_and(|t| t > i.now && t - i.now <= 24 * HOUR)
        && !rows
            .iter()
            .any(|m| m["recalled"] == true && sequence(&m["seq"]) <= cursor);
    let mut inserted = false;
    let mut recent_closed = false;
    let insert_note = |update: &mut dyn FnMut(&'a str, i64, bool)| {
        let f = s(&work["follow"]).trim();
        if valid && !f.is_empty() && !(awaiting_photo(f) && received_photo(work, rows, i.seq)) {
            update(
                f,
                safe_integer(&work["until"]).unwrap_or_default() - 24 * HOUR,
                true,
            )
        }
    };

    for m in rows
        .iter()
        .filter(|m| m["isSelf"] != true && eligible(m, i.seq))
    {
        if !inserted && sequence(&m["seq"]) > cursor {
            insert_note(&mut update);
            inserted = true
        }
        let raw = line(m);
        if closed(raw)
            && sequence(&m["seq"]) > cursor
            && (topic(raw).is_none() || topic(raw) == topic(s(&work["topic"])))
        {
            recent_closed = true
        }
        if let Some(at) = safe_integer(&m["time"]).filter(|at| *at > 0 && *at <= i.now) {
            update(raw, at, false)
        } else if closed(raw) {
            update(raw, i.now, false)
        }
    }
    if !inserted {
        insert_note(&mut update)
    }
    if closed(t) || plan(t) {
        update(t, i.now, false)
    }
    let requested = topic(t);
    let back = has(t, &["我回来了", "刚回来", "到家啦", "到家了"]);
    let ambiguous = back
        || has(
            t,
            &["那件事", "结束了", "那个", "后来呢", "然后呢", "怎么样了"],
        );
    if valid && !closed(t) {
        let a = s(&work["topic"]).trim();
        if !recent_closed
            && !a.is_empty()
            && !history.contains(a)
            && (requested.is_none() || topic(a) == requested)
            && !(ambiguous && plans.len() > 1)
        {
            notes.push(format!("话题：{}", trim(a, 80)))
        }
        let mood = s(&work["mood"]).trim();
        if kind == Kind::Emotion
            && !mood.is_empty()
            && !history.contains(mood)
            && safe_integer(&work["until"]).unwrap_or_default() - i.now >= 20 * HOUR
        {
            notes.push(format!("当时的情绪：{}", trim(mood, 80)))
        }
    }
    let follow = matches!(kind, Kind::Recall | Kind::Follow | Kind::Emotion);
    if back && plans.len() == 1 && requested.is_none() {
        let (_, value, at) = plans[0];
        let age = i.now.saturating_sub(at);
        if (HOUR / 2..=48 * HOUR).contains(&age)
            && !has(value, &["下周", "下月", "下星期", "下个月", "后天"])
        {
            notes.push("可自然问候此前安排，不能假定已完成或结果。".into())
        }
    }
    if requested.is_some() || follow || ambiguous || valid {
        if requested.is_none() && ambiguous && plans.len() > 1 {
            notes.push("有多项可能关联的安排，先询问指哪一件，不猜测。".to_owned());
        }
        for (_, value, at) in plans
            .iter()
            .rev()
            .filter(|(key, _, _)| requested.is_none_or(|k| *key == k))
            .take(3)
        {
            if *value == t || history.contains(value) {
                continue;
            }
            if closed(t) && requested.is_none() {
                continue;
            }

            notes.push(format!(
                "此前提过（约{}小时前，进度未知）：{}",
                i.now.saturating_sub(*at) / HOUR,
                trim(value, 84)
            ))
        }
    }
    notes.join("\n")
}
