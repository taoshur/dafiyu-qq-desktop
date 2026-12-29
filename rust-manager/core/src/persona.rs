//! Pure projection. Keep the original card untouched. Unknown layouts use the legacy budget.
use super::{has, trim};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
type Sections = HashMap<String, Vec<String>>;
struct Entry {
    source: String,
    sections: Option<Arc<Sections>>,
}
static LAST: Mutex<Option<Entry>> = Mutex::new(None);

fn parse(card: &str) -> Option<Arc<Sections>> {
    let mut it = card.trim_start_matches('\u{feff}').lines();
    if it.next()?.trim() != "# 大肥鱼" {
        return None;
    }
    let mut map = Sections::new();
    let mut id = String::new();
    for raw in it {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(h) = line.strip_prefix("## ") {
            id = h
                .split_whitespace()
                .next()?
                .trim_end_matches('.')
                .to_owned();
            if !matches!(id.as_str(), "0.1" | "0.5") && !id.parse::<u8>().is_ok_and(|n| n <= 17) {
                return None;
            }
            if map.insert(id.clone(), vec![line.into()]).is_some() {
                return None;
            }
        } else {
            map.get_mut(&id)?.push(line.into())
        }
    }
    for (key, title) in [
        ("0", "最高优先级"),
        ("1", "性格总览"),
        ("8", "怎么说话"),
        ("9", "和爸爸"),
        ("10", "和群友"),
        ("13", "绝对不做"),
        ("14", "示例"),
    ] {
        let rows = map.get(key)?;
        if rows.len() < 2 || !rows[0].contains(title) {
            return None;
        }
    }
    Some(Arc::new(map))
}
fn cached(card: &str) -> Option<Arc<Sections>> {
    // Exact comparison also detects same-size edits within one filesystem timestamp.
    let mut guard = LAST.lock().ok()?;
    if let Some(entry) = guard.as_ref().filter(|v| v.source == card) {
        return entry.sections.clone();
    }
    let sections = parse(card);
    *guard = Some(Entry {
        source: card.into(),
        sections: sections.clone(),
    });
    sections
}
pub(super) fn select(
    card: &str,
    text: &str,
    owner: bool,
    group: bool,
    limit: usize,
    history: &str,
) -> String {
    if limit < 600 || card.len() > 262144 {
        return trim(card, limit);
    }
    let Some(map) = cached(card) else {
        return trim(card, limit);
    };
    let greeting = super::small(text);
    // Reserve space for a relationship boundary and the output rule before optional examples.
    let reserved = map["9"]
        .iter()
        .filter(|s| owner && s.contains("边界："))
        .map(|s| s.encode_utf16().count() + 1)
        .sum::<usize>()
        + 38;
    let budget = limit.min(if greeting { 950 } else { 1800 });
    if reserved + 560 > budget {
        return trim(card, limit);
    }
    let mut left = budget - reserved;
    let mut lines = vec![];
    let mut add = |line: &str| {
        let n = line.encode_utf16().count() + 1;
        if n <= left {
            left -= n;
            lines.push(line.to_string())
        }
    };
    // Stable prefix, never paraphrase a rule or split an example.
    let mut section = |id: &str, n: usize| {
        if let Some(rows) = map.get(id) {
            for line in rows.iter().take(n + 1) {
                add(line)
            }
        }
    };
    section("0", 4);
    section("1", 3);
    section("8", 2);
    section("13", 5);
    if owner {
        section("9", if greeting { 1 } else { 5 })
    }
    if group {
        section("10", 4)
    }
    if !greeting {
        for (id, words, n) in [
            (
                "0.1",
                &["外貌", "长什么样", "自画像", "头发", "衣服", "鲸尾", "长相"][..],
                3,
            ),
            ("0.5", &["抖音"], 3),
            (
                "12",
                &[
                    "累", "伤心", "生气", "高兴", "难过", "焦虑", "委屈", "开心", "紧张",
                ],
                3,
            ),
            ("7", &["偷懒", "饭钱", "白饭", "摸鱼"], 2),
            ("6", &["游戏", "玩什么", "在玩"], 2),
            ("3", &["傲娇", "夸你", "真棒"], 2),
            ("2", &["可爱", "撒娇"], 2),
            ("5", &["好奇", "新鲜"], 1),
            ("11", &["表情", "语音"], 2),
            ("15", &["签名", "空间"], 2),
            ("16", &["画图", "画画"], 2),
            ("17", &["加好友"], 2),
        ] {
            if has(text, words) {
                section(id, n)
            }
        }
        // Keep the example in its own relationship. Suppress recently used punchlines.
        if !group {
            let t = text.trim_matches(|c: char| c.is_whitespace() || "！？!?。呀啊".contains(c));
            if t.chars().count() >= 3 {
                for row in map["14"].iter().skip(1) {
                    let Some((q, a)) = row.split_once('→') else {
                        continue;
                    };
                    let q = q.trim_start_matches(['-', ' ']).trim();
                    if q.starts_with("爸爸：") != owner || q.starts_with("别人") {
                        continue;
                    }
                    let query = q.trim_start_matches("爸爸：").trim();
                    if query.chars().count() >= 3
                        && t.contains(query)
                        && !history.contains(a.trim())
                    {
                        add("语气参考，勿照抄：");
                        add(row);
                        break;
                    }
                }
            }
        }
    }
    if owner {
        for rule in map["9"].iter().filter(|s| s.contains("边界：")) {
            lines.push(rule.clone())
        }
    }
    lines.push("直接说话，不加括号动作或旁白。回忆约定时保留原来的事项名称。".into());
    if lines.len() < 4 {
        return trim(card, limit);
    }
    lines.join("\n")
}
