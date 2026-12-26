//! The original memory search uses Shanghai calendar days even on a PC in another zone.
use super::*;
use regex::Regex;
use std::sync::LazyLock;
const DAY: i64 = 86_400_000;
const ZONE: i64 = 28_800_000;

fn num(s: &str) -> Option<i64> {
    let digit = |x: &str| match x {
        "一" => 1,
        "二" | "两" => 2,
        "三" => 3,
        "四" => 4,
        "五" => 5,
        "六" => 6,
        "七" => 7,
        "八" => 8,
        "九" => 9,
        _ => 0,
    };
    let n = if let Some((a, b)) = s.split_once('十') {
        (if a.is_empty() { 1 } else { digit(a) }) * 10 + digit(b)
    } else {
        s.parse().unwrap_or_else(|_| digit(s))
    };
    (1..=1000000).contains(&n).then_some(n)
}
pub(super) fn parse(db: &Connection, s: &str, t: i64, cfg: &V) -> Option<V> {
    static RULES: LazyLock<Vec<Regex>> = LazyLock::new(|| {
        [
            r"(20[0-9]{2})[-/年]([0-9]{1,2})[-/月]([0-9]{1,2})",
            r"([0-9]{1,2})月([0-9]{1,2})[日号]?(?:到|至|-|~)([0-9]{1,2})",
            r"([0-9]{1,2})月([0-9]{1,2})",
            r"(?:^|[^0-9])([0-9]{1,2})/([0-9]{1,2})(?:$|[^0-9])",
            r"([一二两三四五六七八九十0-9]+)天前",
        ]
        .iter()
        .map(|s| Regex::new(s).unwrap())
        .collect()
    });
    let s = s.split_whitespace().collect::<String>();
    let has = |words: &[&str]| words.iter().any(|w| s.contains(w));
    let day = (t + ZONE).div_euclid(DAY);
    let start = day * DAY - ZONE;
    let span = |a: i64, b: i64| Some(json!({"from":a,"to":b-1}));
    let days = |a: i64, b: i64| span(start - a * DAY, start + (1 - b) * DAY);
    let utc = |fmt: &str| {
        db.query_row(
            "SELECT strftime(?1,?2/1000,'unixepoch')",
            params![fmt, start + ZONE],
            |r| r.get::<_, String>(0),
        )
        .ok()
    };
    let midnight = |date: &str, m: i64, d: i64| {
        db.query_row(
            "SELECT unixepoch(?1,?2,?3)*1000-28800000",
            params![date, format!("{m} months"), format!("{d} days")],
            |r| r.get::<_, i64>(0),
        )
        .ok()
    };
    for (idx, re) in RULES[..4].iter().enumerate() {
        if let Some(c) = re.captures(&s) {
            let n = |k: usize| c.get(k)?.as_str().parse::<i64>().ok();
            let year = if idx == 0 {
                c[1].to_owned()
            } else {
                utc("%Y")?
            };
            let jan = format!("{year}-01-01");
            let month = n(1 + usize::from(idx == 0))? - 1;
            let from = n(2 + usize::from(idx == 0))?;
            let to = if idx == 1 { n(3)? } else { from };
            return span(midnight(&jan, month, from - 1)?, midnight(&jan, month, to)?);
        }
    }
    for (k, delta) in [
        ("大前天", 3),
        ("前天", 2),
        ("昨天", 1),
        ("昨日", 1),
        ("今天", 0),
        ("今日", 0),
    ] {
        if s.contains(k) {
            return days(delta, delta);
        }
    }
    let mon = (day + 3).rem_euclid(7);
    if has(&["上周", "上个星期", "上星期"]) {
        return days(mon + 7, mon + 1);
    }
    if has(&["本周", "这周", "这个星期"]) {
        return days(mon, 0);
    }
    if has(&["上个月", "上月"]) {
        let first = utc("%Y-%m-01")?;
        return span(midnight(&first, -1, 0)?, midnight(&first, 0, 0)?);
    }
    if let Some(n) = RULES[4].captures(&s).and_then(|c| num(&c[1])) {
        return days(n, n);
    }
    if has(&["一周前", "一个星期前"]) {
        return days(7, 7);
    }
    let window = cfg["timeFuzzyDays"]
        .as_i64()
        .filter(|&x| x != 0)
        .unwrap_or(7)
        .clamp(2, 14);
    if has(&["前几天", "前些天"]) {
        return days(window, 1);
    }
    if has(&["最近几天", "这几日", "这几天"]) {
        return days(window - 1, 0);
    }
    if has(&["最近一周", "近一周", "过去一周", "最近7天"]) {
        return days(6, 0);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn calendar_and_intervals() {
        let db = Connection::open_in_memory().unwrap();
        let t = 1709222400000i64; // 2024-03-01 00:00 in Shanghai
        let cfg = json!({"timeFuzzyDays":3});
        for (query, from, to) in [
            ("2月29日", 1, 1),
            ("2024/2/29", 1, 1),
            ("2月27日至29日", 3, 1),
            ("2/29", 1, 1),
            ("上月", 29, 1),
            ("本周", 4, 0),
            ("上周", 11, 5),
            ("前几天", 3, 1),
            ("最近几天", 2, 0),
            ("大前天", 3, 3),
            ("一周前", 7, 7),
            ("二十一天前", 21, 21),
            ("昨日", 1, 1),
            ("今天", 0, 0),
        ] {
            assert_eq!(
                parse(&db, query, t, &cfg),
                Some(json!({"from":t-from*DAY,"to":t+(1-to)*DAY-1})),
                "{query}"
            );
        }
        assert_eq!(parse(&db, "普通消息", t, &cfg), None);
        assert_eq!(parse(&db, "昨日", t, &cfg), parse(&db, "今日", t - 1, &cfg));
    }
}
