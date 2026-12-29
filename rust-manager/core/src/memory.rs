#[path = "knowledge.rs"]
pub(crate) mod knowledge;
use super::*;
use regex::Regex;
use rusqlite::{params, types::ValueRef, Connection, OpenFlags};
use std::{
    collections::HashSet,
    sync::{LazyLock, OnceLock},
};
static CONCEPTS: OnceLock<Vec<(String, Vec<String>)>> = OnceLock::new();
static STOP: OnceLock<HashSet<String>> = OnceLock::new();

pub fn dictionary(entries: Vec<(String, Vec<String>)>, stop: Vec<String>) {
    let _ = CONCEPTS.set(entries);
    let _ = STOP.set(stop.into_iter().collect());
}
fn tokens(input: &str) -> Vec<String> {
    let mut text = String::with_capacity(input.len());
    for ch in input.chars() {
        let c = if ('！'..='～').contains(&ch) {
            char::from_u32(ch as u32 - 0xfee0).unwrap()
        } else {
            ch
        };
        if c.is_whitespace()
            || c.is_ascii_punctuation()
            || matches!(c,'\u{3000}'..='\u{303f}'|'\u{ff00}'..='\u{ffef}'|'\u{feff}')
        {
            if !text.is_empty() && !text.ends_with(' ') {
                text.push(' ')
            }
        } else {
            text.push(c)
        }
    }
    let text = text.trim_end().to_lowercase();
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |s: String| {
        if seen.insert(s.clone()) {
            out.push(s)
        }
    };
    let cjk = |c: char| matches!(c,'\u{3400}'..='\u{4dbf}'|'\u{4e00}'..='\u{9fff}');
    for part in text.split_whitespace() {
        if part.bytes().all(|c| c.is_ascii_alphanumeric()) {
            if part.len() >= 2 {
                add(part.to_owned())
            }
            continue;
        }
        let mut chars = part.chars().peekable();
        while let Some(a) = chars.next() {
            if cjk(a) {
                let mut s = a.to_string();
                if let Some(&b) = chars.peek().filter(|&&c| cjk(c)) {
                    s.push(b);
                    if STOP.get().is_some_and(|set| set.contains(&s)) {
                        continue;
                    }
                }
                add(s);
            }
        }
    }
    if let Some(entries) = CONCEPTS.get() {
        for (key, words) in entries {
            if words.iter().any(|s| text.contains(s)) {
                add(format!("concept:{key}"))
            }
        }
    }
    out
}

pub fn tokenize(text: String) -> Vec<String> {
    tokens(&text)
}
fn num(v: &V, d: f64) -> f64 {
    v.as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|n| n.is_finite())
        .unwrap_or(d)
}
fn s(v: &V) -> String {
    match v {
        V::Null => String::new(),
        V::String(t) => t.clone(),
        _ => v.to_string(),
    }
}

pub(super) fn lifecycle(row: &V, now: f64, cfg: &V) -> (f64, f64) {
    let val = |k: &str| num(&row[k], 0.);
    let first = |keys: [&str; 3]| keys.into_iter().map(val).find(|n| *n != 0.).unwrap_or(0.);
    let cat = s(&row["category"]).to_lowercase();
    let tau = (num(&cfg["tauDays"], 30.)
        * match cat.as_str() {
            "trait" | "habit" | "profile" | "relationship" => 2.,
            "plan" => 0.5,
            "tech" => 0.25,
            _ => 1.,
        })
    .max(1.);
    let mut last = val("last_recalled_at").max(val("activation_updated_at"));
    if last == 0. {
        last = first(["updated_at", "happened_at", "created_at"])
    }
    if last == 0. {
        last = now
    }
    let base = if val("activation") == 0. {
        1.
    } else {
        val("activation")
    };
    let activation = (base * (-(now - last).max(0.) / 86400000. / tau).exp())
        .max((val("importance") * 0.3).min(0.3))
        .clamp(0., 1.);
    let penalty = if val("importance") >= num(&cfg["protectImportance"], 0.8)
        || activation >= num(&cfg["dormantThreshold"], 0.35)
    {
        0.
    } else if activation >= num(&cfg["archiveThreshold"], 0.15) {
        0.1
    } else {
        0.25
    };
    (activation, penalty)
}
#[allow(clippy::too_many_arguments)] // Fixed N-API signature avoids wrapping the candidate pool in another JS object.
                                     // Select at read time only. Keep all historical evidence, and leave explicit
                                     // date queries alone. A weaker assertion cannot replace a stronger one.
fn stale_facts(pool: &[V], now: f64, historical: bool) -> HashSet<usize> {
    let mut omitted = HashSet::new();
    let mut groups = HashMap::new();
    for (i, item) in pool.iter().enumerate() {
        if item["type"] != "fact" {
            continue;
        }
        let a = &item["row"];
        if a["status"].as_str().is_some_and(|x| x != "active")
            || (!historical
                && (num(&a["valid_from"], 0.) > now || num(&a["valid_to"], f64::INFINITY) <= now))
        {
            omitted.insert(i);
            continue;
        }
        if historical || a["kind"] == "temporal" {
            continue;
        }
        let Some(k) = knowledge::group(a) else {
            continue;
        };
        let prior: &mut Vec<usize> = groups.entry(k).or_default();
        for &j in prior.iter().rev().take(48) {
            let b = &pool[j]["row"];
            if knowledge::relation(a, b).is_none() {
                continue;
            }
            let stamp = |x: &V| num(&x["created_at"], 0.).max(num(&x["valid_from"], 0.));
            let (recent, old, idx) = if stamp(a) > stamp(b) {
                (a, b, j)
            } else {
                (b, a, i)
            };
            let conf = num(&recent["confidence"], 0.);
            if stamp(old) > 0.
                && stamp(recent) > stamp(old)
                && conf >= 0.7
                && conf >= num(&old["confidence"], 0.)
            {
                omitted.insert(idx);
            }
        }
        prior.push(i);
    }
    omitted
}
#[test]
fn changed_preferences_preserve_history_and_scope() {
    let a = json!({"type":"fact","row":{"scope":"global","visibility":"global","subject_qq":"12345","attr":"喜好","value":"喜欢茶","created_at":1,"confidence":0.8}});
    let mut b = a.clone();
    b["row"]["value"] = json!("不喜欢茶");
    b["row"]["created_at"] = json!(2);
    let mut c = a.clone();
    c["row"]["scope"] = json!("group:44");
    let mut rows = vec![a, b, c];
    assert_eq!(stale_facts(&rows, 10., false), HashSet::from([0]));
    assert!(stale_facts(&rows, 10., true).is_empty());
    rows[1]["row"]["confidence"] = json!(0.3);
    assert!(stale_facts(&rows, 10., false).is_empty());
}

pub fn recall(
    pool: &[V],
    query: Vec<String>,
    qqs: Vec<String>,
    range: Option<V>,
    now: f64,
    cfg: V,
    w: V,
    limit: u32,
) -> V {
    static QQ: LazyLock<Regex> = LazyLock::new(|| Regex::new("[0-9]{5,12}").unwrap());
    let mut scored = Vec::with_capacity(pool.len());
    for (idx, item) in pool.iter().enumerate() {
        let row = &item["row"];
        let fact = item["type"] == "fact";
        let fields = if fact {
            ["attr", "value", "subject_name"]
        } else {
            ["summary", "detail", "participants"]
        };
        let relevance = if query.is_empty() {
            0.0
        } else {
            let rt: HashSet<_> = tokens(&fields.map(|k| s(&row[k])).join(" "))
                .into_iter()
                .collect();
            (query.iter().filter(|q| rt.contains(*q)).count() as f64 / query.len().min(12) as f64)
                .min(1.)
        };
        let val = |k: &str| num(&row[k], 0.);
        let first = |keys: [&str; 3]| keys.into_iter().map(val).find(|n| *n != 0.).unwrap_or(0.);
        let conf = num(&row["confidence"], 0.5).clamp(0., 1.);
        let imp = num(&row["importance"], 0.5).clamp(0., 1.);
        let (activation, penalty) = lifecycle(row, now, &cfg);
        let time = if let Some(r) = &range {
            if !fact
                && val("happened_at") >= num(&r["from"], 0.)
                && val("happened_at") <= num(&r["to"], 0.)
            {
                1.
            } else {
                0.
            }
        } else {
            let stamp = first(["happened_at", "updated_at", "created_at"]);
            if stamp == 0. {
                0.
            } else {
                1. / (1. + (now - stamp).max(0.) / 2592000000.)
            }
        };
        let person = if fact {
            !row["subject_qq"].is_null() && qqs.contains(&s(&row["subject_qq"]))
        } else {
            QQ.find_iter(&s(&row["participants"]))
                .any(|m| qqs.iter().any(|q| q == m.as_str()))
        };
        let score = num(&w["relevance"], 0.4) * relevance
            + num(&w["confidence"], 0.25) * conf
            + num(&w["importance"], 0.15) * imp
            + num(&w["time"], 0.1) * time
            + num(&w["activation"], 0.1) * activation
            + if person { 0.08 } else { 0. }
            - penalty;
        let mut subject = s(&row["subject_qq"]);
        if subject.is_empty() {
            subject = s(&row["subject_name"])
        }
        let trim = |k: &str| {
            s(&row[k])
                .split_whitespace()
                .collect::<String>()
                .to_lowercase()
        };
        let key = if fact {
            format!("f:{subject}:{}:{}", s(&row["attr"]), trim("value"))
        } else {
            format!("e:{}", trim("summary").chars().take(80).collect::<String>())
        };
        let life = row["lifecycle_state"].as_str().unwrap_or("active");
        scored.push((score,idx,key,fact.then_some(subject),json!({"score":score,"relevance":relevance,"confidence":conf,"importance":imp,"activation":activation,"person":person as i32,"time":time,"lifecycle":life})));
    }
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    let omitted = stale_facts(pool, now, range.is_some());
    let mut seen = HashSet::new();
    let mut counts = HashMap::new();
    let mut picked = Vec::new();
    if cfg["protectImportantRecall"] != false {
        if let Some((index, v)) = scored.iter().enumerate().find(|(_, v)| {
            let row = &pool[v.1]["row"];
            v.3.is_none()
                && num(&row["importance"], 0.) >= 0.8
                && num(&v.4["relevance"], 0.) > 0.
                && num(&row["happened_at"], 0.) > 0.
                && now - num(&row["happened_at"], 0.) > 2592000000.
        }) {
            seen.insert(&v.2);
            picked.push(index);
        }
    }
    if range.is_some() {
        for (i, v) in scored
            .iter()
            .enumerate()
            .filter(|(_, v)| v.3.is_none())
            .take(2)
        {
            if seen.insert(&v.2) {
                picked.push(i)
            }
        }
    }
    for (i, v) in scored.iter().enumerate() {
        if picked.len() >= limit as usize {
            break;
        }
        if !omitted.contains(&v.1) && !seen.contains(&v.2) {
            if let Some(sub) = &v.3 {
                let count = counts.entry(sub).or_insert(0);
                if *count >= 3 {
                    continue;
                }
                *count += 1
            }
            seen.insert(&v.2);
            picked.push(i);
        }
        if picked.len() >= limit as usize {
            break;
        }
    }
    picked.truncate(limit as usize);
    json!({"selected":picked,"order":scored.iter().map(|v|v.1).collect::<Vec<_>>(),"metrics":scored.iter().map(|v|&v.4).collect::<Vec<_>>()})
}

pub(super) fn rows(db: &Connection, sql: &str, args: impl rusqlite::Params) -> Result<Vec<V>> {
    let mut st = db.prepare_cached(sql).map_err(err)?;
    let names = st
        .column_names()
        .iter()
        .map(|n| n.to_string())
        .collect::<Vec<_>>();
    let mut cursor = st.query(args).map_err(err)?;
    let mut out = vec![];
    while let Some(row) = cursor.next().map_err(err)? {
        let mut v = json!({});
        for (i, key) in names.iter().enumerate() {
            v[key] = match row.get_ref(i).map_err(err)? {
                ValueRef::Text(bytes) => {
                    let raw = String::from_utf8_lossy(bytes);
                    if matches!(key.as_str(), "mood" | "highlights") {
                        serde_json::from_str(&raw).unwrap_or(json!([]))
                    } else {
                        json!(raw)
                    }
                }
                ValueRef::Integer(n) => json!(n),
                ValueRef::Real(f) => json!(f),
                _ => V::Null,
            }
        }
        out.push(v);
    }
    Ok(out)
}

pub fn diary(path: String, op: String, v: V) -> Result<V> {
    let write = op == "save";
    if !write && !std::path::Path::new(&path).exists() {
        return Ok(if op == "list" { json!([]) } else { V::Null });
    }
    let mut db = if write {
        Connection::open(path)
    } else {
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
    }
    .map_err(err)?;
    db.busy_timeout(Duration::from_millis(750)).map_err(err)?;
    db.execute_batch("PRAGMA trusted_schema=OFF;PRAGMA cache_size=-1024")
        .map_err(err)?;
    if op == "list" {
        return Ok(V::Array(rows(&db,"SELECT date,title,substr(body,1,180) AS preview,mood,source_messages,source_events,source_facts,created_at,updated_at FROM diary_entries ORDER BY date DESC LIMIT ?",[num(&v["limit"],120.).clamp(1.,365.) as i64])?));
    }
    let date = s(&v["date"]);
    if op=="inspiration" {
        let (account,conv)=(s(&v["account"]),s(&v["conv"]));
        if account.is_empty() || conv.is_empty() || !db.table_exists(None,"diary_origins").map_err(err)? {
            return Ok(json!([]))
        }
        return Ok(V::Array(rows(&db,"SELECT d.date,substr(d.title,1,60) AS title,substr(d.body,1,100) AS impression FROM diary_entries d JOIN diary_origins o ON o.date=d.date AND o.updated_at=d.updated_at WHERE o.account=? AND o.conv=? AND d.date<=? ORDER BY d.date DESC LIMIT 2",params![account,conv,date])?));
    }
    if write {
        let tx = db.transaction().map_err(err)?;
        tx.execute_batch(include_str!("diary.sql")).map_err(err)?;
        tx.execute("INSERT INTO diary_entries(date,title,body,mood,highlights,source_messages,source_events,source_facts,model,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(date) DO UPDATE SET title=excluded.title,body=excluded.body,mood=excluded.mood,highlights=excluded.highlights,source_messages=excluded.source_messages,source_events=excluded.source_events,source_facts=excluded.source_facts,model=excluded.model,updated_at=excluded.updated_at",params![date,s(&v["title"]),s(&v["body"]),v["mood"].to_string(),v["highlights"].to_string(),num(&v["sourceMessages"],0.),num(&v["sourceEvents"],0.),num(&v["sourceFacts"],0.),s(&v["model"]),num(&v["now"],0.) as i64,num(&v["now"],0.) as i64]).map_err(err)?;
        tx.execute("INSERT OR REPLACE INTO diary_origins(date,account,conv,updated_at) VALUES(?,?,?,?)",params![date,s(&v["account"]),s(&v["conv"]),num(&v["now"],0.) as i64]).map_err(err)?;
        tx.commit().map_err(err)?;
    }
    Ok(
        rows(&db, "SELECT * FROM diary_entries WHERE date=?", [date])?
            .pop()
            .unwrap_or(V::Null),
    )
}

pub fn growth_context(
    traits: Vec<String>,
    topics: Vec<String>,
    mood: Option<String>,
    rel: Option<V>,
) -> String {
    let mut lines = Vec::new();
    if !traits.is_empty() {
        lines.push(format!("【慢慢养成的样子】{}", traits.join("·")))
    }
    if !topics.is_empty() {
        lines.push(format!(
            "【最近常碰的】{}（可以自然带出，不用刻意提）",
            topics.join("·")
        ))
    }
    if let Some(m) = mood {
        lines.push(format!("【此刻情绪】{m}"))
    }
    if let Some(r) = rel {
        let f = num(&r["familiarity"], 0.);
        let level = if f > 0.6 {
            "熟"
        } else if f > 0.3 {
            "认识"
        } else {
            "不熟"
        };
        let all: Vec<String> = serde_json::from_str(&s(&r["shared_topics"])).unwrap_or_default();
        let recent = &all[all.len().saturating_sub(2)..];
        let suffix = if recent.is_empty() {
            String::new()
        } else {
            format!("·常聊{}", recent.join("/"))
        };
        lines.push(format!("【和 TA 的关系】{level}{suffix}"));
    }
    lines.join("\n")
}

// Read a single WAL snapshot. Score IDs before projecting rows, to avoid
// constructing one JS object and preparing one SQL statement per token match.

#[allow(clippy::too_many_arguments)] // Fixed N-API signature avoids wrapping the candidate pool in another JS object.
pub fn search(
    path: String,
    conv: String,
    qqs: Vec<String>,
    text: String,
    limit: u32,
    now: f64,
    range: Option<V>,
    own: Option<String>,
) -> Result<String> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    db.busy_timeout(Duration::from_millis(250)).map_err(err)?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;PRAGMA cache_size=-1536;BEGIN",
    )
    .map_err(err)?;
    serde_json::to_string(&search_rows(&db, conv, qqs, text, limit, now, range, own)?).map_err(err)
}

// The standalone engine already owns a connection and a read transaction.
// Only the JS API needs the JSON encoding of its results.
#[allow(clippy::too_many_arguments)]
pub(crate) fn search_rows(
    db: &Connection,
    conv: String,
    qqs: Vec<String>,
    text: String,
    limit: u32,
    now: f64,
    range: Option<V>,
    own: Option<String>,
) -> Result<Vec<V>> {
    use rusqlite::{params_from_iter, types::Value};
    let scope = if conv.starts_with("private:") {
        "((scope='global' AND visibility='global') OR (scope=? AND visibility IN ('private','group','global')))"
    } else {
        "visibility IN ('group','global') AND (scope='global' OR scope=?)"
    };
    let active = format!("status='active' AND {scope}");
    let visible = format!("retracted_at IS NULL AND {scope}");
    let limit = i64::from(limit.clamp(1, 4096));
    let mut positions = HashMap::new();
    let mut candidates: Vec<(bool, i64, f64)> = vec![];
    let mut bump = |fact: bool, id: i64, points: f64| {
        let i = *positions.entry((fact, id)).or_insert_with(|| {
            candidates.push((fact, id, 0.));
            candidates.len() - 1
        });
        candidates[i].2 += points;
    };
    let mut collect =
        |sql: &str, args: &[&dyn rusqlite::ToSql], is_fact: bool, score: f64| -> Result<()> {
            let mut st = db.prepare_cached(sql).map_err(err)?;
            let mut q = st.query(args).map_err(err)?;
            while let Some(r) = q.next().map_err(err)? {
                bump(is_fact, r.get(0).map_err(err)?, score)
            }
            Ok(())
        };
    for qq in &qqs {
        collect(
            &format!("SELECT id,updated_at FROM facts WHERE subject_qq=? AND {active}"),
            &[qq, &conv],
            true,
            3.,
        )?;
    }
    let (lo, hi) = range
        .as_ref()
        .map(|r| (num(&r["from"], 0.), num(&r["to"], 0.)))
        .unwrap_or_default();
    let date =
        "happened_at BETWEEN ? AND ? AND happened_at IS NOT NULL AND time_precision!='unknown'";
    if range.is_some() {
        collect(&format!("SELECT id,happened_at FROM events WHERE {date} AND {visible} ORDER BY happened_at DESC LIMIT ?"),&[&lo,&hi,&conv,&(limit*4).max(60)],false,2.5)?;
    }
    for qq in &qqs {
        let name = format!("%\"{qq}\"%");
        let n = (limit * 3).max(40);
        if range.is_some() {
            collect(&format!("SELECT id FROM events WHERE participants LIKE ? AND {date} AND {visible} ORDER BY happened_at DESC LIMIT ?"),&[&name,&lo,&hi,&conv,&n],false,2.)?;
        } else {
            collect(&format!("SELECT id FROM events WHERE participants LIKE ? AND {visible} ORDER BY happened_at DESC LIMIT ?"),&[&name,&conv,&n],false,2.)?;
        }
    }
    let mut args: Vec<Value> = tokens(&text)
        .into_iter()
        .take(24)
        .map(Value::Text)
        .collect();
    if !args.is_empty() {
        let marks = vec!["?"; args.len()].join(",");
        args.push(Value::Integer((limit * 6).max(80)));
        let mut st=db.prepare(&format!("SELECT ref_type,ref_id,COUNT(*) AS hits FROM memory_tokens WHERE token IN ({marks}) GROUP BY ref_type, ref_id ORDER BY hits DESC LIMIT ?")).map_err(err)?;
        let mut q = st.query(params_from_iter(args)).map_err(err)?;
        while let Some(row) = q.next().map_err(err)? {
            bump(
                row.get::<_, String>(0).map_err(err)? == "fact",
                row.get(1).map_err(err)?,
                row.get::<_, f64>(2).map_err(err)? * 1.5,
            )
        }
    }
    let fact_sql = format!(
        "SELECT scope,subject_qq,subject_name,updated_at FROM facts WHERE id=? AND {active}"
    );
    let event_sql =
        format!("SELECT happened_at,time_precision FROM events WHERE id=? AND {visible}");
    let mut facts = db.prepare(&fact_sql).map_err(err)?;
    let mut events = db.prepare(&event_sql).map_err(err)?;
    let mut ranked = vec![];
    for (fact, id, score) in candidates {
        let mut st = if fact { &mut facts } else { &mut events }
            .query(params![id, conv])
            .map_err(err)?;
        let Some(r) = st.next().map_err(err)? else {
            continue;
        };
        let (stamp, who) = if fact {
            let global = r.get::<_, String>(0).map_err(err)? == "global";
            let subject = r
                .get::<_, Option<String>>(1)
                .map_err(err)?
                .unwrap_or_default();
            let visible =
                (!subject.is_empty() && qqs.contains(&subject)) || own.as_ref() == Some(&subject);
            if !visible && (global || (!qqs.is_empty() && !subject.is_empty())) {
                continue;
            }
            let who = if subject.is_empty() {
                r.get::<_, Option<String>>(2)
                    .map_err(err)?
                    .unwrap_or_default()
            } else {
                subject
            };
            (r.get::<_, Option<f64>>(3).map_err(err)?, Some(who))
        } else {
            let at = r.get::<_, Option<f64>>(0).map_err(err)?;
            if range.is_some()
                && (r.get::<_, String>(1).map_err(err)? == "unknown"
                    || !at.is_some_and(|t| t >= lo && t <= hi))
            {
                continue;
            }
            (at, None)
        };
        let days = (now - stamp.filter(|t| *t != 0.).unwrap_or(now)).max(0.) / 86400000.;
        ranked.push((score * (1. / (1. + days / 14.)), id, who))
    }
    ranked.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut per_subject = HashMap::new();
    let mut results = vec![];
    for (score, id, who) in ranked {
        let (kind, sql) = if let Some(subject) = who {
            let n = per_subject.entry(subject).or_insert(0);
            if *n >= 4 {
                continue;
            }
            *n += 1;
            ("fact", "SELECT * FROM facts WHERE id=?")
        } else {
            ("event", "SELECT * FROM events WHERE id=?")
        };
        if let Some(row) = rows(db, sql, [id])?.pop() {
            results.push(json!({"type":kind,"score":score,"row":row}))
        }
        if results.len() >= limit as usize {
            break;
        }
    }
    Ok(results)
}

// N-API can represent a JS safe integer outside the 32-bit range as a JSON double.
// Preserve milliseconds and long sequence IDs without accepting fractions or rounding.
pub(super) fn safe_integer(v: &V) -> Option<i64> {
    v.as_f64()
        .filter(|n| n.is_finite() && n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0)
        .map(|n| n as i64)
}
// Reuse one connection per memory hook. A duplicate must not advance its cursor.

pub struct MessageWriter(Mutex<Option<Connection>>);

impl MessageWriter {
    pub fn new(file: String) -> Result<Self> {
        let db =
            Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(err)?;
        db.busy_timeout(Duration::from_millis(60)).map_err(err)?;
        db.pragma_update(None, "foreign_keys", true).map_err(err)?;
        Ok(Self(Mutex::new(Some(db))))
    }

    pub fn close(&self) -> Result<()> {
        self.0.lock().map_err(|_| err("memory writer lock"))?.take();
        Ok(())
    }

    pub fn ingest(&self, msg: V) -> Result<bool> {
        let mut guard = self.0.lock().map_err(|_| err("memory writer lock"))?;
        let db = guard.as_mut().ok_or_else(|| err("writer closed"))?;
        Self::ingest_on(db, msg)
    }

    pub(crate) fn ingest_on(db: &mut Connection, msg: V) -> Result<bool> {
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(err)?;
        let conv = msg["conv"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| err("missing conversation"))?;
        let key = msg["key"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| err("missing message key"))?;
        let seq = if msg["seq"].is_null() {
            None
        } else {
            Some(safe_integer(&msg["seq"]).ok_or_else(|| err("invalid sequence"))?)
        };
        let sent = safe_integer(&msg["sent"]).ok_or_else(|| err("missing timestamp"))?;
        let at = safe_integer(&msg["at"]).unwrap_or(sent);
        let changed=tx.prepare_cached("INSERT OR IGNORE INTO messages
            (conv_key,msg_key,seq,sender_qq,sender_name,text,media_note,sent_at,is_self,is_owner,extracted)
            VALUES(?,?,?,?,?,?,?,?,?,?,0)").map_err(err)?.execute(params![conv,key,seq,
            msg["qq"].as_str(),msg["name"].as_str(),msg["text"].as_str(),msg["media"].as_str(),
            sent,msg["self"]==true,msg["owner"]==true]).map_err(err)?;
        if changed == 1 {
            tx.prepare_cached("INSERT INTO extract_cursors(conv_key,last_msg_key,last_seq,updated_at) VALUES(?,?,?,?)
                ON CONFLICT(conv_key) DO UPDATE SET last_msg_key=excluded.last_msg_key,
                last_seq=MAX(COALESCE(extract_cursors.last_seq,0),COALESCE(excluded.last_seq,0)),updated_at=excluded.updated_at")
                .map_err(err)?.execute(params![conv,key,seq,at]).map_err(err)?;
        }
        tx.commit().map_err(err)?;
        Ok(changed == 1)
    }
}

// Worker queries are separate from the chat connection. Preserve the exact queue window,
// including interleaved conversations, so retry keys are unchanged.
fn extraction_db(path: String, write: bool) -> Result<Connection> {
    let db = Connection::open_with_flags(
        path,
        if write {
            OpenFlags::SQLITE_OPEN_READ_WRITE
        } else {
            OpenFlags::SQLITE_OPEN_READ_ONLY
        },
    )
    .map_err(err)?;
    db.busy_timeout(Duration::from_millis(350)).map_err(err)?;
    db.execute_batch("PRAGMA trusted_schema=OFF;PRAGMA foreign_keys=ON;PRAGMA cache_size=-1024")
        .map_err(err)?;
    Ok(db)
}

pub async fn extract_window(path: String, limit: u32, context: u32) -> Result<V> {
    tokio::task::spawn_blocking(move || {
        if limit == 0 || limit > 1000 || context > 1000 {
            return Err(err("invalid extraction window"));
        }
        let mut db = extraction_db(path, false)?;
        let tx = db.transaction().map_err(err)?;
        let mut batch = rows(
            &tx,
            "SELECT * FROM messages WHERE extracted=0 ORDER BY id LIMIT ?",
            [limit],
        )?;
        if batch.is_empty() {
            return Ok(V::Null);
        }
        let key = batch[0]["conv_key"]
            .as_str()
            .ok_or_else(|| err("invalid chat"))?
            .to_string();
        batch.retain(|m| m["conv_key"] == key);
        let mut previous = rows(
            &tx,
            "SELECT * FROM messages WHERE conv_key=? AND id<? ORDER BY id DESC LIMIT ?",
            params![key, batch[0]["id"].as_i64(), context],
        )?;
        previous.reverse();
        Ok(json!({"convKey":key,"rows":batch,"contextRows":previous}))
    })
    .await
    .map_err(|_| err("memory reader unavailable"))?
}

pub async fn extraction_failure(
    path: String,
    key: String,
    conv: String,
    ids: Vec<f64>,
    reason: String,
    maximum: u32,
    now: i64,
) -> Result<u32> {
    tokio::task::spawn_blocking(move||{
  if ids.is_empty() || ids.len()>1000 || maximum==0 || ids.iter().any(|n|!n.is_finite()||*n<1.||*n>9007199254740991.||n.fract()!=0.){return Err(err("invalid message IDs"))}
  let ids:Vec<i64>=ids.into_iter().map(|n|n as i64).collect();
  if ids.windows(2).any(|p|p[0]>=p[1]){return Err(err("unordered message IDs"))}
  let mut db=extraction_db(path,true)?;
  let tx=db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(err)?;
  let mut seqs=vec![];
  {
   let mut stmt=tx.prepare("SELECT seq FROM messages WHERE id=? AND conv_key=? AND extracted=0").map_err(err)?;
   for id in &ids {seqs.push(stmt.query_row(params![id,conv],|row|row.get::<_,Option<i64>>(0)).map_err(|_|err("batch already resolved or changed"))?);}
  }
  let reason:String=reason.chars().take(300).collect();
  tx.execute("INSERT INTO extraction_batches(batch_key,conv_key,from_seq,to_seq,status,attempts,last_error,created_at,updated_at)
     VALUES(?,?,?,?,'failed',1,?,?,?) ON CONFLICT(batch_key) DO UPDATE SET status='failed',attempts=attempts+1,last_error=excluded.last_error,updated_at=excluded.updated_at",
     params![key,conv,seqs[0],seqs[seqs.len()-1],reason,now,now]).map_err(err)?;
  let attempts:u32=tx.query_row("SELECT attempts FROM extraction_batches WHERE batch_key=?",[&key],|r|r.get(0)).map_err(err)?;
  if attempts>=maximum{
    tx.execute("INSERT INTO extract_dead_letters(batch_key,conv_key,message_ids,attempts,error,created_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(batch_key) DO UPDATE SET message_ids=excluded.message_ids,attempts=excluded.attempts,error=excluded.error,created_at=excluded.created_at",
      params![key,conv,serde_json::to_string(&ids).map_err(err)?,attempts,reason,now]).map_err(err)?;
    for id in ids{
      if tx.execute("UPDATE messages SET extracted=2 WHERE id=? AND conv_key=? AND extracted=0",params![id,conv]).map_err(err)?!=1{return Err(err("batch changed"))}
    }
  }
  tx.commit().map_err(err)?;
  Ok(attempts)
 }).await.map_err(|_|err("memory transaction unavailable"))?
}
