//! Direct mode uses the existing V4 database and the same Rust writer, recall,
//! review limits and persistent retry ledger as the compatibility bridge.
use super::*;
use rusqlite::{params, Connection, OpenFlags};
use sha1::{Digest, Sha1};
use std::collections::HashSet;
#[path = "dates.rs"]
mod dates;
type Dict = (Vec<(String, Vec<String>)>, Vec<String>);
pub fn init() {
    let (entries, stop): Dict =
        serde_json::from_str(include_str!("dictionary.json")).expect("bundled dictionary");
    memory::dictionary(entries, stop);
}
pub fn location(c: &V) -> Result<String> {
    let value = &c["socialV2"]["memory"]["dbPath"];
    if !value.is_null() && !value.is_string() {
        return Err(err("记忆库路径无效"));
    }
    let path = value
        .as_str()
        .filter(|p| !p.is_empty())
        .unwrap_or("state/memory.db");
    let p = std::path::absolute(path).map_err(err)?;
    if !p.is_file() {
        if path != "state/memory.db" && path != r"state\memory.db" {
            return Err(err("未找到原记忆库"));
        }
        let fresh = Path::new("state").join(format!("memory-{}.new", std::process::id()));
        let result = (|| -> Result<()> {
            let db = Connection::open(&fresh).map_err(err)?;
            db.execute_batch("BEGIN IMMEDIATE").map_err(err)?;
            db.execute_batch(include_str!("memory.sql")).map_err(err)?;
            db.execute_batch("INSERT INTO meta VALUES('schema_version','4.0.0'),('concept_index_v1','1');COMMIT;PRAGMA journal_mode=WAL;").map_err(err)?;
            drop(db);
            fs::hard_link(&fresh, &p).map_err(err)
        })();
        let _ = fs::remove_file(&fresh);
        result?;
    }
    Ok(p.to_string_lossy().to_string())
}
fn open(path: &str) -> Result<Connection> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(err)?;
    db.busy_timeout(Duration::from_millis(55)).map_err(err)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA cache_size=-768;")
        .map_err(err)?;
    Ok(db)
}
pub fn compatible(c: &V) -> bool {
    if c["socialV2"]["memory"]["ingest"] == false {
        return true;
    }
    location(c)
        .and_then(|p| open(&p))
        .is_ok_and(|db| valid_schema(&db))
}
fn valid_schema(db: &Connection) -> bool {
    db.prepare("SELECT msg_key,batch_key,is_owner FROM messages LIMIT 0")
        .is_ok()
        && db
            .prepare("SELECT last_msg_key FROM extract_cursors LIMIT 0")
            .is_ok()
        && db
            .prepare(
                "SELECT dedupe_key,quality,category,evidence_count FROM memory_candidates LIMIT 0",
            )
            .is_ok()
        && db.prepare("SELECT activation FROM facts LIMIT 0").is_ok()
}
// No process-wide cache. Each turn re-resolves the configured file so
// migration, account switches and restored snapshots cannot share a handle.
pub struct TurnDb {
    file: String,
    db: Connection,
}
pub fn turn_db(c: &V) -> Result<Option<TurnDb>> {
    let cfg = &c["socialV2"]["memory"];
    let writes = cfg["ingest"] != false;
    if !writes && (cfg["enabled"] == false || cfg["retrieval"] != true) {
        return Ok(None);
    }
    let file = location(c)?;
    let db = open(&file)?;
    if writes && !valid_schema(&db) {
        return Err(err("记忆库结构不兼容"));
    }
    Ok(Some(TurnDb { file, db }))
}
const SPOOL: &str = "state/memory-pending.sqlite";
pub fn ingest(conn: Option<TurnDb>, c: &V, key: &str, m: &V) -> Result<()> {
    if c["socialV2"]["memory"]["ingest"] == false {
        return Ok(());
    }
    let TurnDb { file, mut db } = conn.ok_or_else(|| err("missing turn database"))?;
    let payload = json!({"conv":key,"key":format!("mid:{}",scalar(&m["messageId"])),"seq":null,"qq":m["userId"],"name":m["sender"],"text":m["plain"],"media":"","sent":m["time"],"self":false,"owner":m["isOwner"]});
    if memory::MessageWriter::ingest_on(&mut db, payload.clone()).is_err() {
        outbox::retain_message(SPOOL.into(), file, payload)?;
    }
    Ok(())
}
pub async fn retry(c: &V) -> Result<V> {
    if c["socialV2"]["memory"]["ingest"] != false && Path::new(SPOOL).is_file() {
        return outbox::drain_messages(SPOOL.into(), location(c)?).await;
    }
    Ok(json!({"pending":0,"restored":0}))
}
pub fn clip(x: &str, n: usize) -> String {
    let mut left = n;
    x.chars()
        .take_while(|c| {
            if left < c.len_utf16() {
                false
            } else {
                left -= c.len_utf16();
                true
            }
        })
        .collect()
}
fn label(v: &V, k: &str) -> String {
    scalar(&v[k])
}
fn date(db: &Connection, ms: i64, format: &str) -> String {
    db.query_row(
        "SELECT strftime(?1,?2/1000,'unixepoch','localtime')",
        params![format, ms],
        |r| r.get::<_, String>(0),
    )
    .unwrap_or_default()
}
#[derive(Default)]
pub struct Recall {
    pub text: String,
    entries: Vec<(String, bool, V)>,
}
impl Recall {
    pub fn finish(&self, conn: Option<&TurnDb>, c: &V, context: &str) -> [usize; 2] {
        let cfg = &c["socialV2"]["memory"];
        let life = lifecycle_cfg(cfg);
        let time = now();
        let mut used = 0;
        let mut matched = HashSet::new();
        for (line, fact, row) in &self.entries {
            if !context.lines().any(|s| s.trim() == line) || !matched.insert(line) {
                continue;
            }
            used += 1;
            if let Some(turn) = conn.filter(|_| {
                cfg["lifecycleEnabled"] != false && cfg["lifecycle"]["enabled"] != false
            }) {
                let db = &turn.db;
                let table = if *fact { "facts" } else { "events" };
                let mut updated = row.clone();
                let (a, _) = memory::lifecycle(row, time as f64, &life);
                let a = (a + cfg["recallBoost"].as_f64().unwrap_or(0.08)).clamp(0., 1.);
                updated["activation"] = json!(a);
                updated["last_recalled_at"] = json!(time);
                let (_, p) = memory::lifecycle(&updated, time as f64, &life);
                let _=db.execute(&format!("UPDATE {table} SET last_recalled_at=?1,activation=?2,activation_updated_at=?1,lifecycle_state=?3 WHERE id=?4 AND activation_updated_at IS ?5"),
                    params![time,a,phase(p),row["id"].as_i64(),row["activation_updated_at"].as_i64()]);
            }
        }
        [self.entries.len(), used]
    }
}
pub fn recall(conn: Option<&TurnDb>, c: &V, key: &str, st: &V) -> Result<Recall> {
    let cfg = &c["socialV2"]["memory"];
    if cfg["retrieval"] != true || cfg["enabled"] == false {
        return Ok(Recall::default());
    }
    let mut speakers = Vec::new();
    let mut texts = Vec::new();
    let history = st["recentMessages"].as_array().ok_or("no messages")?;
    for m in history
        .iter()
        .skip(history.len().saturating_sub(12))
        .filter(|m| m["isSelf"] != true && m["recalled"] != true)
    {
        let id = label(m, "userId");
        if speakers.len() < 4
            && (5..=12).contains(&id.len())
            && id.parse::<u64>().is_ok()
            && !speakers.contains(&id)
        {
            speakers.push(id)
        }
        let text = label(m, "text");
        let text = if text.is_empty() {
            label(m, "plain")
        } else {
            text
        };
        if !text.is_empty() {
            texts.push(text)
        }
    }
    let topics: Vec<_> = st["activeTopics"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|t| {
            t["expiresAt"]
                .as_i64()
                .is_none_or(|at| at == 0 || at > now())
        })
        .map(|t| label(t, "text"))
        .collect();
    let last = |xs: &[String]| xs[xs.len().saturating_sub(3)..].join(" ");
    let text = if key.starts_with("private:") {
        let latest = texts.last().map(String::as_str).unwrap_or_default();
        let query = crate::dialog::related_query(&clip(latest, 120));
        let prior = &texts[..texts.len().saturating_sub(1)];
        clip(&format!("{} {} {}", query, last(&topics), last(prior)), 260)
    } else {
        clip(&format!("{} {}", last(&texts), last(&topics)), 260)
    };
    let time = now();
    let db = &conn.ok_or_else(|| err("missing turn database"))?.db;
    let range = texts
        .last()
        .and_then(|s| dates::parse(db, s, time, cfg))
        .or_else(|| dates::parse(db, &text, time, cfg));
    let snapshot = db.unchecked_transaction().map_err(err)?;
    let pool = memory::search_rows(
        &snapshot,
        key.into(),
        speakers.clone(),
        text.clone(),
        240,
        time as f64,
        range.clone(),
        cfg["selfQq"].as_str().map(String::from),
    )?;
    snapshot.commit().map_err(err)?;
    if pool.is_empty() {
        return Ok(Recall::default());
    }
    let mut entries = Vec::new();
    let mut weights =
        json!({"relevance":0.4,"confidence":0.25,"importance":0.15,"time":0.1,"activation":0.1});
    if let Some(w) = cfg["recallWeights"].as_object() {
        weights.as_object_mut().unwrap().extend(w.clone())
    }
    let life = lifecycle_cfg(cfg);
    let mut opts = life.clone();
    opts["protectImportantRecall"] = json!(cfg["protectImportantRecall"] != false);
    let ranking = memory::recall(
        &pool,
        memory::tokenize(text).into_iter().take(32).collect(),
        speakers,
        range,
        time as f64,
        opts,
        weights,
        30,
    );
    let mut budget = cfg["injectBudgetTokens"]
        .as_i64()
        .unwrap_or(600)
        .clamp(1, 16000);
    let mut require_match = false;
    if key.starts_with("private:") {
        use crate::dialog::{classify, Kind};
        let latest = texts.last().map(String::as_str).unwrap_or_default();
        let cap = match classify(latest) {
            Kind::Greeting => 0,
            Kind::Normal
                if ["喜欢", "讨厌", "忌口", "爱好", "过敏"]
                    .iter()
                    .any(|s| latest.contains(s)) =>
            {
                300
            }
            Kind::Normal => {
                require_match = true;
                150
            }
            Kind::Follow => 200,
            Kind::Emotion => 300,
            Kind::Recall => 600,
        };
        budget = budget.min(cap);
    }
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let mut counts = HashMap::new();
    for index in ranking["selected"].as_array().into_iter().flatten() {
        let Some(pos) = index
            .as_u64()
            .and_then(|n| ranking["order"][n as usize].as_u64())
        else {
            continue;
        };
        let Some(item) = pool.get(pos as usize) else {
            continue;
        };
        if require_match
            && index.as_u64().is_some_and(|n| {
                ranking["metrics"][n as usize]["relevance"]
                    .as_f64()
                    .unwrap_or(0.)
                    == 0.
            })
        {
            continue;
        }
        let row = &item["row"];
        let fact = item["type"] == "fact";
        let line = if fact {
            let qq = label(row, "subject_qq");
            let mut who = label(row, "subject_name");
            let id = if qq.is_empty() {
                who.clone()
            } else {
                qq.clone()
            };
            let n = counts.entry(id.clone()).or_insert(0);
            let value = label(row, "value");
            if *n >= 3 || !seen.insert((id.clone(), label(row, "attr"), norm(&value))) {
                continue;
            }
            *n += 1;
            if who.is_empty()
                || who.parse::<u64>().is_ok()
                || matches!(who.as_str(), "私聊" | "私聊对方")
            {
                who = if id.is_ascii() && id.len() >= 4 {
                    format!("QQ***{}", &id[id.len() - 4..])
                } else {
                    "某人".into()
                };
            }
            let src = match row["source_type"].as_str() {
                Some("legacy:impressions") => "旧印象",
                Some("legacy:persons") => "旧档案",
                Some(s) => s,
                None => "记录",
            };
            format!(
                "- {who}：{}={}（{:.1}·{src}）",
                label(row, "attr"),
                clip(&value, 60),
                row["confidence"].as_f64().unwrap_or_default()
            )
        } else {
            let mut day = "[日期不确定]".to_string();
            if let Some(t) = row["happened_at"]
                .as_i64()
                .filter(|_| row["time_precision"] != "unknown")
            {
                day = date(db, t, "%m-%d");
                if row["time_precision"] == "approx" {
                    day.insert(0, '~')
                }
            }
            let summary = clip(&label(row, "summary"), 70);
            let detail = clip(&label(row, "detail"), 50);
            let extra = if !summary.contains(&clip(&detail, 10)) {
                format!("（{detail}）")
            } else {
                String::new()
            };
            format!("- {day} {summary}{extra}")
        };
        let han = line.chars().filter(|c| ('一'..='鿿').contains(c)).count();
        let cost =
            (han as f64 / 1.5 + (line.encode_utf16().count() + 1 - han) as f64 / 4.).ceil() as i64;
        if cost > budget {
            continue;
        }
        budget -= cost;
        entries.push((line.clone(), fact, row.clone()));
        result.push(line);
        if result.len() >= 10 {
            break;
        }
    }
    Ok(Recall {
        text: if result.is_empty() {
            String::new()
        } else {
            format!("【相关记忆】\n{}", result.join("\n"))
        },
        entries,
    })
}

fn clean(o: &V, k: &str, n: usize) -> String {
    clip(
        &label(o, k).split_whitespace().collect::<Vec<_>>().join(" "),
        n,
    )
}
fn norm(v: &str) -> String {
    v.to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && !"，。！？、,.!?".contains(*c))
        .collect()
}
fn stamp(db: &Connection, v: &V, text: &str, base: i64) -> (Option<i64>, &'static str) {
    if let Some(t) = v.as_i64().filter(|v| *v > 0 && *v < 8640000000000000) {
        return (Some(if t < 100000000000 { t * 1000 } else { t }), "day");
    }
    if let Some(d) = v
        .as_str()
        .filter(|d| d.len() == 10 && d.as_bytes()[4] == b'-' && d.as_bytes()[7] == b'-')
    {
        if let Ok(t) = db.query_row("SELECT unixepoch(?1,'utc')*1000", [d], |r| {
            r.get::<_, i64>(0)
        }) {
            return (Some(t), "day");
        }
    }
    for (word, n) in [("大前天", 3), ("前天", 2), ("昨天", 1), ("今天", 0)] {
        if text.contains(word) {
            return (Some(base - n * 86400000), "approx");
        }
    }
    (None, "unknown")
}
fn has_trace(db: &Connection, table: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name='trace_id')",
        [table],
        |r| r.get(0),
    )
    .map_err(err)
}

// Only bounded labels leave this module. Never record model answers, URLs or SQL values.
fn failure_class(reason: &str) -> &'static str {
    match reason {
        "timeout" => "模型超时",
        "model response interrupted" | "model connection failed" => "模型网络异常",
        "model HTTP 401" | "model HTTP 403" => "模型认证失败",
        "model HTTP 429" => "模型限流",
        "invalid model endpoint" => "模型地址配置异常",
        "JSON" | "invalid model JSON" | "empty" | "missing arrays" => "模型返回格式异常",
        s if s.starts_with("model HTTP 5") => "模型服务暂不可用",
        s if s.starts_with("model ") => "模型请求失败",
        s if s.contains("locked") || s.contains("busy") => "记忆库正忙",
        s if s.contains("no such") || s.contains("has no column") => "记忆库结构不兼容",
        _ => "记忆事务写入失败",
    }
}

fn commit(path: &str, batch: &V, id: &str, answer: &V, usage: &V) -> Result<usize> {
    let mut db = open(path)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let rows = batch["rows"]
        .as_array()
        .filter(|a| !a.is_empty())
        .ok_or("empty")?;
    let conv = batch["convKey"].as_str().ok_or("conv")?;
    let base = rows.last().unwrap()["sent_at"].as_i64().unwrap_or_else(now);
    let t = now();
    let visibility = if conv.starts_with("private:") {
        "private"
    } else {
        "group"
    };
    // Migrated projects may have either audit column, both or neither.
    // Inspect in the transaction. Never migrate tables as a side effect of extraction.
    let candidate_trace = has_trace(&tx, "memory_candidates")?;
    let candidate_sql=format!("INSERT INTO memory_candidates(kind,subject_qq,subject_name,attr,value,summary,detail,participants,confidence,scope,visibility,kind_of_fact,happened_at,time_precision,dedupe_key,batch_key,conv_key,source_type,status,reason,quality,category,evidence_count,self_stated,expires_at,created_at{column})
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?10,'auto',?17,?18,?19,?20,?21,?22,?23,?24{slot}) ON CONFLICT(dedupe_key) DO NOTHING",column=if candidate_trace {",trace_id"} else {""},slot=if candidate_trace {",?25"} else {""});
    let mut totals = [0i64; 2];
    let mut invalid = 0;
    let people: HashSet<_> = rows
        .iter()
        .chain(batch["contextRows"].as_array().into_iter().flatten())
        .map(|r| label(r, "sender_qq"))
        .collect();
    for (i, (field, kind, limit)) in [("facts", "fact", 20), ("events", "event", 10)]
        .into_iter()
        .enumerate()
    {
        for o in answer[field].as_array().into_iter().flatten().take(limit) {
            let fact = i == 0;
            let (qq, name, attr, value, summary, detail) = (
                clean(o, "subject_qq", 12),
                clean(o, "subject_name", 40),
                clean(o, "attr", 40),
                clean(o, "value", 200),
                clean(o, "summary", 200),
                clean(o, "detail", 400),
            );
            if fact && (attr.is_empty() || value.is_empty() || (qq.is_empty() && name.is_empty()))
                || !fact && summary.is_empty()
            {
                invalid += 1;
                continue;
            }
            let text = if fact {
                format!("{attr} {value}")
            } else {
                format!("{summary} {detail}")
            };
            let (when, precision) = stamp(&tx, &o["happened_at"], &text, base);
            let cat = clean(o, "category", 20);
            let category = if cat.is_empty() {
                if fact {
                    "preference"
                } else {
                    "social"
                }
            } else {
                &cat
            };
            let subject = people.contains(&qq) && !qq.is_empty();
            let evidence = o["evidence_count"].as_i64().unwrap_or(0).clamp(0, 9999);
            let mut judge = shared::candidate_quality(
                json!({"kind":kind,"text":text,"category":category,"certainty":o["certainty"],"selfStated":o["self_stated"]==true,"subject":!name.is_empty()||subject,"now":t,"happened":when,"expires":o["expires_at"],"ttl":o["ttl_days"],"evidence":evidence}),
            );
            if fact && !subject && judge["decision"] != "reject" {
                judge["reason"] = json!("unverified_subject");
                judge["quality"] = json!("misattribution")
            }
            let status = if judge["decision"] == "reject" {
                "rejected"
            } else {
                "pending"
            };
            let key = if fact {
                format!(
                    "f|{qq}|{}|{}|{}|{conv}|{id}",
                    norm(&name),
                    norm(&attr),
                    norm(&value)
                )
            } else {
                let day = when
                    .and_then(|ms| {
                        tx.query_row("SELECT date(?1/1000,'unixepoch')", [ms], |r| {
                            r.get::<_, String>(0)
                        })
                        .ok()
                    })
                    .unwrap_or_default();
                format!("e|{conv}|{}|{day}|{}|{id}", norm(&summary), norm(&detail))
            };
            let participants: Vec<_> = o["participants"]
                .as_array()
                .into_iter()
                .flatten()
                .map(scalar)
                .filter(|n| people.contains(n) && !n.is_empty())
                .take(10)
                .collect();
            let mode = if !fact {
                ""
            } else if !judge["expiresAt"].is_null() {
                "temporal"
            } else {
                match o["kind"].as_str() {
                    Some("single") => "single",
                    Some("temporal") => "temporal",
                    _ => "multi",
                }
            };
            let values = params![
                kind,
                (fact && subject).then_some(&qq),
                (fact && !name.is_empty()).then_some(&name),
                fact.then_some(&attr),
                fact.then_some(&value),
                (!fact).then_some(&summary),
                (!fact && !detail.is_empty()).then_some(&detail),
                (!fact).then(|| json!(participants).to_string()),
                o["confidence"].as_f64().unwrap_or(0.6).clamp(0., 1.),
                conv,
                visibility,
                mode,
                when,
                precision,
                key,
                id,
                status,
                judge["reason"].as_str(),
                judge["quality"].as_str(),
                category,
                evidence,
                o["self_stated"] == true,
                judge["expiresAt"].as_f64(),
                t,
                format!("extract-{id}")
            ];
            let count = tx
                .execute(
                    &candidate_sql,
                    &values[..if candidate_trace { 25 } else { 24 }],
                )
                .map_err(err)?;
            totals[i] += count as i64;
        }
    }
    for r in rows {
        if tx.execute("UPDATE messages SET extracted=1,batch_key=? WHERE id=? AND conv_key=? AND msg_key IS ? AND extracted=0 AND text IS ?",params![id,r["id"].as_i64(),conv,r["msg_key"].as_str(),r["text"].as_str()]).map_err(err)?!=1{return Err(err("batch changed"))}
    }
    if let Some(qq) = conv.strip_prefix("private:") {
        // Do not change manually curated records, ambiguous plans or other people's plans.
        let plans=memory::rows(&tx,"SELECT f.* FROM facts f WHERE f.kind='temporal' AND f.status='active' AND f.source_type='auto:approved' AND f.scope=? AND f.source_conv=f.scope AND f.visibility='private' AND f.subject_qq=? AND f.valid_to>? AND EXISTS(SELECT 1 FROM memory_candidates c WHERE c.applied_ref_type='fact' AND c.applied_ref_id=f.id AND c.category='plan' AND c.status='applied') LIMIT 65",params![conv,qq,t])?;
        if plans.len() <= 64 {
            for msg in rows
                .iter()
                .filter(|m| m["sender_qq"] == qq && m["is_self"] == 0)
            {
                let text = label(msg, "text");
                let mut matches = plans.iter().filter(|p| {
                    p["manual_override"] != 1
                        && msg["sent_at"].as_i64() > p["created_at"].as_i64()
                        && crate::dialog::closes_plan(
                            &format!("{} {}", label(p, "attr"), label(p, "value")),
                            &text,
                        )
                });
                if let (Some(p), None) = (matches.next(), matches.next()) {
                    tx.execute(
                        "UPDATE facts SET valid_to=?1,updated_at=?1 WHERE id=?2 AND valid_to>?1",
                        params![t, p["id"].as_i64()],
                    )
                    .map_err(err)?;
                }
            }
        }
    }
    let traced = has_trace(&tx, "extraction_batches")?;
    let sql = if traced {
        "INSERT INTO extraction_batches(batch_key,conv_key,from_seq,to_seq,status,attempts,created_at,updated_at,trace_id) VALUES(?,?,?,?,'done',0,?,?,?)"
    } else {
        "INSERT INTO extraction_batches(batch_key,conv_key,from_seq,to_seq,status,attempts,created_at,updated_at) VALUES(?,?,?,?,'done',0,?,?)"
    };
    let values = params![
        id,
        conv,
        rows[0]["seq"].as_i64(),
        rows.last().unwrap()["seq"].as_i64(),
        t,
        t,
        format!("extract-{id}")
    ];
    // An old project may carry additional audit columns, references or triggers.
    // Update the same row on retry, without replacing its original creation time.
    let audit = if traced {
        ",trace_id=coalesce(extraction_batches.trace_id,excluded.trace_id)"
    } else {
        ""
    };
    let upsert=format!("{sql} ON CONFLICT(batch_key) DO UPDATE SET status='done',
        attempts=0,last_error=NULL,updated_at=excluded.updated_at,
        from_seq=excluded.from_seq,to_seq=excluded.to_seq{audit}
        WHERE extraction_batches.conv_key IS excluded.conv_key AND extraction_batches.status<>'done'");
    if tx
        .execute(&upsert, &values[..if traced { 7 } else { 6 }])
        .map_err(err)?
        != 1
    {
        return Err(err("batch changed"));
    }
    tx.execute("INSERT INTO extract_stats(day,batches,messages,facts,events,invalid,prompt_tokens,completion_tokens,updated_at) VALUES(date('now'),1,?,?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET batches=batches+1,messages=messages+excluded.messages,facts=facts+excluded.facts,events=events+excluded.events,invalid=invalid+excluded.invalid,prompt_tokens=prompt_tokens+excluded.prompt_tokens,completion_tokens=completion_tokens+excluded.completion_tokens,updated_at=excluded.updated_at",params![rows.len(),totals[0],totals[1],invalid,usage["prompt_tokens"].as_i64().unwrap_or(0),usage["completion_tokens"].as_i64().unwrap_or(0),t]).map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(rows.len())
}

pub fn review(path: &str, c: &V, key: &str) -> Result<()> {
    let r = &c["socialV2"]["memory"]["autoReview"];
    if c["socialV2"]["memory"]["extract"] == false || c["socialV2"]["memory"]["ingest"] == false {
        return Ok(());
    }
    let start = open(path)?
        .query_row(
            "SELECT unixepoch('now','localtime','start of day','utc')*1000",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map_err(err)?;
    approval::review_pending(
        path.into(),
        key.into(),
        r["minConfidence"]
            .as_f64()
            .filter(|n| *n > 0.)
            .unwrap_or(0.55)
            .min(1.),
        r["maxPerDay"].as_u64().unwrap_or(0).min(u32::MAX as u64) as u32,
        start,
        now(),
    )?;
    Ok(())
}
fn recalled_keys(state: &V, conv: &str) -> HashSet<String> {
    state["conversations"][conv]["recentMessages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["recalled"] == true)
        .filter_map(|m| {
            let id = scalar(&m["messageId"]);
            (!id.is_empty()).then(|| format!("mid:{id}"))
        })
        .collect()
}
#[test]
fn recalled_messages_are_scoped() {
    let st = json!({"conversations":{"private:42":{"recentMessages":[{"messageId":"8","recalled":true},{"messageId":"9"}]}}});
    assert_eq!(
        recalled_keys(&st, "private:42"),
        HashSet::from(["mid:8".to_owned()])
    );
    assert!(recalled_keys(&st, "group:42").is_empty());
}
pub async fn extract(c: V) -> Result<(usize, u32)> {
    let mem = &c["socialV2"]["memory"];
    let fp = &c["socialV2"]["fastPath"];
    let file = location(&c)?;
    let batch = memory::extract_window(
        file.clone(),
        mem["batchSize"].as_u64().unwrap_or(30).clamp(1, 1000) as u32,
        mem["contextSize"].as_u64().unwrap_or(12).min(1000) as u32,
    )
    .await?;
    let Some(rows) = batch["rows"].as_array().filter(|r| !r.is_empty()) else {
        return Ok((0, 0));
    };
    let conv = label(&batch, "convKey");
    let hash = format!(
        "{}|{}|{}|{}",
        conv,
        label(&rows[0], "msg_key"),
        label(rows.last().unwrap(), "msg_key"),
        rows.len()
    );
    let id = format!("{:x}", Sha1::digest(hash.as_bytes()))[..20].to_owned();
    // The original rows remain intact for local audit. A recall during model
    // generation invalidates the batch rather than accepting outdated evidence.
    let recalled = recalled_keys(&optional("state/social-v2.json")?, &conv);
    let hidden = |r: &V| recalled.contains(&label(r, "msg_key"));
    // Only skip complete batches of recalled messages or laughter. Short replies like
    // “好” and “取消了” may confirm or cancel an earlier plan. Never drop media.
    if rows.iter().all(|r| {
        let text = label(r, "text");
        hidden(r) || (crate::dialog::noise(&text) && label(r, "media_note").trim().is_empty())
    }) {
        let current = read("config.json")?;
        if current["socialV2"]["memory"] != *mem {
            return Err(err("settings changed"));
        }
        return commit(
            &file,
            &batch,
            &id,
            &json!({"facts":[],"events":[]}),
            &V::Null,
        )
        .map(|n| (n, 0));
    }
    let mut prompt = include_str!("extract.txt").replace(
        "@scope",
        if conv.starts_with("private:") {
            "private(这段是私聊)"
        } else {
            "group(这段是群聊)"
        },
    );
    prompt.push_str("\n假设、转述、玩笑、机器人猜测不得记成说话人事实。明确区分长期偏好和临时限制，临时状态标记 temporal，不用短期例外覆盖长期偏好。仅以本人原话作为自述证据，保留更正。\n");
    {
        let db = open(&file)?;
        for (field, heading) in [
            ("contextRows", "【前文（只作理解背景，不要重复抽取）】"),
            ("rows", "【待抽取的新消息】"),
        ] {
            let Some(list) = batch[field].as_array().filter(|a| !a.is_empty()) else {
                continue;
            };
            prompt.push_str(heading);
            for r in list.iter().filter(|r| !hidden(r)) {
                let day = date(&db, r["sent_at"].as_i64().unwrap_or_else(now), "%m-%d");
                let who = if r["is_owner"] == 1 {
                    "主人".to_owned()
                } else {
                    label(r, "sender_name")
                };
                let qq = label(r, "sender_qq");
                let text = label(r, "text");
                let line = format!(
                    "\n[{day}][{who}{}] {}",
                    if qq.is_empty() {
                        String::new()
                    } else {
                        format!("(QQ{qq})")
                    },
                    if text.is_empty() {
                        label(r, "media_note")
                    } else {
                        text
                    }
                );
                prompt.push_str(&clip(&line, 301))
            }
            prompt.push_str("\n\n")
        }
    }
    let payload = json!({"model":mem["model"].as_str().or(fp["model"].as_str()).unwrap_or("deepseek-chat"),"messages":[{"role":"system","content":"你是记忆抽取器，只输出 JSON。"},{"role":"user","content":prompt.trim_end()}],"temperature":0.1,"max_tokens":800,"response_format":{"type":"json_object"},"stream":false});
    let work = async {
        let trace = timeout(
            Duration::from_millis(
                mem["timeoutMs"]
                    .as_u64()
                    .unwrap_or(60000)
                    .clamp(100, 180000),
            ),
            model_http::perform(
                fp["baseUrl"]
                    .as_str()
                    .unwrap_or("https://api.deepseek.com")
                    .into(),
                label(fp, "apiKey"),
                payload.to_string(),
            ),
        )
        .await
        .map_err(|_| err("timeout"))??;
        let raw = trace["data"]["choices"][0]["message"]["content"]
            .as_str()
            .ok_or("empty")?;
        let data: V = serde_json::from_str(
            raw.trim()
                .trim_start_matches("\x60\x60\x60json")
                .trim_end_matches("\x60\x60\x60")
                .trim(),
        )
        .map_err(|_| err("JSON"))?;
        if !data["facts"].is_array() && !data["events"].is_array() {
            return Err(err("missing arrays"));
        }
        let current = read("config.json")?;
        if current["socialV2"]["memory"] != *mem || current["socialV2"]["fastPath"] != *fp {
            return Err(err("settings changed"));
        }
        if recalled_keys(&optional("state/social-v2.json")?, &conv) != recalled {
            return Err(err("batch changed"));
        }
        commit(&file, &batch, &id, &data, &trace["data"]["usage"])
    }
    .await;
    match work {
        Ok(n) => {
            if review(&file, &c, &id).is_err() {
                log("记忆整理暂不可用，已保留原始记录以便重试")
            };
            Ok((n, 0))
        }
        Err(reason) if matches!(reason.as_str(), "batch changed" | "settings changed") => {
            Err(reason)
        }
        Err(reason) => {
            let class = failure_class(&reason);
            let current = read("config.json")?;
            if current["socialV2"]["memory"] != *mem || current["socialV2"]["fastPath"] != *fp {
                return Err(err("settings changed"));
            }
            let ids = rows.iter().filter_map(|r| r["id"].as_f64()).collect();
            let attempts = memory::extraction_failure(
                file,
                id,
                conv,
                ids,
                class.into(),
                mem["maxAttempts"].as_u64().unwrap_or(3).clamp(1, 1000) as u32,
                now(),
            )
            .await?;
            let limit = mem["maxAttempts"].as_u64().unwrap_or(3).clamp(1, 1000);
            let action = if u64::from(attempts) >= limit {
                "已保留批次，等待手动重试"
            } else {
                "稍后自动重试"
            };
            log(&format!(
                "记忆提取第 {attempts}/{limit} 次失败，{class}，{action}"
            ));
            Ok((0, attempts))
        }
    }
}
fn lifecycle_cfg(cfg: &V) -> V {
    let mut opts = cfg.clone();
    opts["tauDays"] = json!(cfg["decayTauDays"]
        .as_f64()
        .or(cfg["lifecycle"]["tauDays"].as_f64())
        .unwrap_or(30.));
    opts
}
fn phase(penalty: f64) -> &'static str {
    if penalty >= 0.25 {
        "archived"
    } else if penalty > 0. {
        "dormant"
    } else {
        "active"
    }
}
// The same decay formula drives ranking and persistence. A sweep never deletes rows.
fn sweep(db: &Connection, cfg: &V, t: i64) -> Result<usize> {
    let opts = lifecycle_cfg(cfg);
    let interval = (cfg["sweepHours"].as_f64().unwrap_or(6.).max(0.) * 3600000.) as i64;
    let due = |db: &Connection| -> Result<bool> {
        let last: i64 = db
            .query_row(
                "SELECT COALESCE(MAX(last_at),0) FROM memory_lifecycle_sweeps",
                [],
                |r| r.get(0),
            )
            .map_err(err)?;
        Ok(t.saturating_sub(last) >= interval)
    };
    if !due(db)? {
        return Ok(0);
    }
    let tx = db.unchecked_transaction().map_err(err)?;
    if !due(&tx)? {
        return Ok(0);
    }
    let mut n = 0;
    for (table, filter) in [("facts", " WHERE status='active'"), ("events", "")] {
        let mut update=tx.prepare(&format!("UPDATE {table} SET activation=?,activation_updated_at=?,lifecycle_state=? WHERE id=?")).map_err(err)?;
        let mut last = i64::MIN;
        loop {
            let condition = if filter.is_empty() { " WHERE" } else { " AND" };
            let time = if table == "facts" {
                "updated_at"
            } else {
                "happened_at"
            };
            let rows=memory::rows(&tx,&format!("SELECT id,activation,importance,activation_updated_at,last_recalled_at,created_at,{time} FROM {table}{filter}{condition} id>? ORDER BY id LIMIT 128"),[last])?;
            for row in &rows {
                last = row["id"].as_i64().ok_or("invalid lifecycle id")?;
                let (a, p) = memory::lifecycle(row, t as f64, &opts);
                n += update.execute(params![a, t, phase(p), last]).map_err(err)?;
            }
            if rows.len() < 128 {
                break;
            }
        }
    }
    tx.execute("INSERT INTO memory_lifecycle_sweeps(id,last_at) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET last_at=excluded.last_at",[t]).map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(n)
}
pub fn maintain(c: &V) {
    let cfg = &c["socialV2"]["memory"];
    static NEXT: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
    let time = now();
    if time >= NEXT.load(std::sync::atomic::Ordering::Relaxed)
        && cfg["enabled"] != false
        && cfg["extract"] == true
        && cfg["ingest"] != false
    {
        NEXT.store(time + 3600000, std::sync::atomic::Ordering::Relaxed);
        if let Ok(path) = location(c) {
            if Path::new(&path).is_file() {
                let _ = review(&path, c, "");
            }
        }
    }
    if cfg["enabled"] == false
        || cfg["retrieval"] != true
        || cfg["lifecycleEnabled"] == false
        || cfg["lifecycle"]["enabled"] == false
    {
        return;
    }
    let path = cfg["dbPath"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("state/memory.db");
    if Path::new(path).is_file() {
        if let Ok(db) = open(path) {
            let _ = sweep(&db, cfg, now());
        }
    }
}
#[cfg(test)]
mod lifecycle_tests {
    use super::*;
    #[test]
    fn decay_is_transactional_and_never_deletes() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("memory.sql")).unwrap();
        db.execute_batch("INSERT INTO events(id,summary,created_at,importance) VALUES(1,'test',1,0.1),(2,'important',1,0.9)").unwrap();
        let cfg = json!({});
        assert_eq!(sweep(&db, &cfg, 1800000000000).unwrap(), 2);
        assert_eq!(sweep(&db, &cfg, 1800000000001).unwrap(), 0);
        let rows = memory::rows(&db, "SELECT lifecycle_state FROM events ORDER BY id", []).unwrap();
        assert_eq!(
            rows,
            json!([{"lifecycle_state":"archived"},{"lifecycle_state":"active"}])
                .as_array()
                .unwrap()
                .clone()
        );
    }
}

#[cfg(test)]
mod schema_tests {
    use super::*;
    #[test]
    fn private_errors_stay_private() {
        for (why, label) in [
            ("timeout", "模型超时"),
            ("model HTTP 429", "模型限流"),
            ("database is locked", "记忆库正忙"),
            ("JSON", "模型返回格式异常"),
            (
                "table extraction_batches has no column named trace_id",
                "记忆库结构不兼容",
            ),
            ("sensitive detail", "记忆事务写入失败"),
        ] {
            assert_eq!(failure_class(why), label);
        }
    }
    #[test]
    fn mixed_audit_schemas_are_compatible_and_atomic() {
        for mask in 0..4 {
            let file = std::env::temp_dir().join(format!(
                "df44-audit-{}-{}-{mask}.db",
                std::process::id(),
                now()
            ));
            let path = file.to_str().unwrap();
            let db = Connection::open(path).unwrap();
            db.execute_batch(include_str!("memory.sql")).unwrap();
            for (bit, table) in [(1, "memory_candidates"), (2, "extraction_batches")] {
                if mask & bit == 0 {
                    db.execute_batch(&format!("ALTER TABLE {table} DROP COLUMN trace_id"))
                        .unwrap();
                }
            }
            assert!(compatible(&json!({"socialV2":{"memory":{"dbPath":path}}})));
            db.execute("INSERT INTO messages(id,conv_key,msg_key,seq,text,sent_at,sender_qq) VALUES(1,'private:123456','a',1,'test',?1,'123456')",[now()]).unwrap();
            let batch = json!({"convKey":"private:123456","rows":[{"id":1,"seq":1,"text":"test","msg_key":"a","sent_at":now(),"sender_qq":"123456"}]});
            let input = json!({"events":[{"summary":"参加了一场篮球友谊赛","participants":["123456"]}],"facts":[]});
            assert_eq!(commit(path, &batch, "batch", &input, &V::Null).unwrap(), 1);
            assert!(commit(path, &batch, "batch", &input, &V::Null).is_err());
            for (bit, table) in [(1, "memory_candidates"), (2, "extraction_batches")] {
                assert_eq!(has_trace(&db, table).unwrap(), mask & bit != 0);
                let condition = if mask & bit == 0 {
                    "1"
                } else {
                    "trace_id='extract-batch'"
                };
                assert_eq!(
                    db.query_row(
                        &format!("SELECT COUNT(*) FROM {table} WHERE {condition}"),
                        [],
                        |r| r.get::<_, i64>(0)
                    )
                    .unwrap(),
                    1
                );
            }
            drop(db);
            std::fs::remove_file(file).unwrap();
        }
    }
    #[test]
    #[ignore = "requires a read-only legacy snapshot copied to a temporary database"]
    fn simulate_legacy_retry_on_disposable_copy() {
        let source = std::path::PathBuf::from(std::env::var("DF_SNAPSHOT_TEST").unwrap());
        let file =
            std::env::temp_dir().join(format!("df44-retry-{}-{}.db", std::process::id(), now()));
        std::fs::copy(&source, &file).unwrap();
        let result = std::panic::catch_unwind(|| {
            let db = Connection::open(&file).unwrap();
            assert_eq!(
                db.query_row("select count(*) from extract_dead_letters", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                1
            );
            assert!(db
                .prepare("SELECT trace_id FROM extraction_batches")
                .is_err());
            let key: String = db
                .query_row("SELECT batch_key FROM extract_dead_letters", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(db.execute("UPDATE messages SET extracted=0 WHERE id IN(SELECT value FROM extract_dead_letters,json_each(message_ids)) AND extracted=2",[]).unwrap(),3);
            db.execute("DELETE FROM extract_dead_letters WHERE batch_key=?", [&key])
                .unwrap();
            let before: (i64, i64) = db
                .query_row(
                    "SELECT rowid,created_at FROM extraction_batches WHERE batch_key=?",
                    [&key],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            let path = file.to_str().unwrap();
            let b = tokio::runtime::Runtime::new()
                .unwrap()
                .block_on(memory::extract_window(path.into(), 30, 12))
                .unwrap();
            assert_eq!(
                commit(path, &b, &key, &json!({"facts":[],"events":[]}), &V::Null).unwrap(),
                3
            );
            let after:(i64,i64)=db.query_row("SELECT rowid,created_at FROM extraction_batches WHERE batch_key=? AND status='done' AND last_error IS NULL",[&key],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
            assert_eq!(before, after);
            assert_eq!(
                db.query_row(
                    "SELECT count(*) FROM messages WHERE batch_key=? AND extracted=1",
                    [&key],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                3
            );
        });
        std::fs::remove_file(file).unwrap();
        assert!(result.is_ok());
    }
}

#[test]
fn direct_turn_releases_snapshot_and_deduplicates() {
    let root = std::env::temp_dir().join(format!("df45-turn-{}-{}", std::process::id(), now()));
    fs::create_dir(&root).unwrap();
    let path = root.join("fixture.db");
    let cfg = json!({"socialV2":{"memory":{"dbPath":path,"retrieval":true,"ingest":true}}});
    assert!(turn_db(&cfg).is_err());
    assert!(!path.exists());
    let db = Connection::open(&path).unwrap();
    assert!(turn_db(&cfg).is_err());
    db.execute_batch(include_str!("memory.sql")).unwrap();
    let msg = json!({"messageId":"12","userId":"123456","time":1798200000123_i64,"sender":"甲","plain":"测试","isOwner":true});
    let key = "private:123456";
    for _ in 0..2 {
        let turn = turn_db(&cfg).unwrap();
        let context = json!({"recentMessages":[msg]});
        recall(turn.as_ref(), &cfg, key, &context).unwrap();
        assert!(turn.as_ref().unwrap().db.is_autocommit());
        ingest(turn, &cfg, key, &msg).unwrap();
    }
    let row: (u32, i64) = db
        .query_row("SELECT COUNT(*),MAX(sent_at) FROM messages", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .unwrap();
    assert_eq!(row, (1, 1798200000123));
    let mut off = cfg.clone();
    off["socialV2"]["memory"]["ingest"] = json!(false);
    off["socialV2"]["memory"]["retrieval"] = json!(false);
    assert!(turn_db(&off).unwrap().is_none());
    drop(db);
    fs::remove_file(path).unwrap();
    fs::remove_dir(root).unwrap();
}

// Offline only. Simulate extraction, preference changes and history without a model.
#[cfg(test)]
mod memory_411 {
    use super::*;
    #[test]
    fn selected_lines_only_strengthen_once_in_final_context() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("memory.sql")).unwrap();
        db.execute(
            "INSERT INTO facts(id,attr,value,created_at,updated_at) VALUES(1,'偏好','喜欢茶',1,1)",
            [],
        )
        .unwrap();
        let turn = TurnDb {
            file: String::new(),
            db,
        };
        let selection = Recall {
            text: String::new(),
            entries: vec![("- 喜欢茶".into(), true, json!({"id":1}))],
        };
        let cfg = json!({"socialV2":{"memory":{}}});
        assert_eq!(selection.finish(Some(&turn), &cfg, "- 喜欢"), [1, 0]);
        let count = || {
            turn.db
                .query_row("SELECT count(last_recalled_at) FROM facts", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap()
        };
        assert_eq!(count(), 0);
        assert_eq!(
            selection.finish(Some(&turn), &cfg, "备注\n- 喜欢茶"),
            [1, 1]
        );
        assert_eq!(count(), 1);
        assert_eq!(
            crate::dialog::fit_memory("【相关记忆】\n- 不喜欢咖啡\n- 茶", 10),
            "【相关记忆】\n- 茶"
        );
    }
    #[test]
    fn automatic_evidence_correction_and_plan_closure() {
        let file = std::env::temp_dir().join(format!("df411-{}-{}.db", std::process::id(), now()));
        let path = file.to_str().unwrap();
        let db = Connection::open(path).unwrap();
        db.execute_batch(include_str!("memory.sql")).unwrap();
        db.execute_batch("ALTER TABLE facts ADD COLUMN manual_override INTEGER DEFAULT 0")
            .unwrap();
        let cfg = json!({"socialV2":{"memory":{"dbPath":path,"extract":true,"autoReview":{"enabled":false}}}});
        let conv = "private:123456";
        let feed = |id: i64, text: &str, facts: V| {
            let at = now() + id * 100;
            let key = id.to_string();
            db.execute("INSERT INTO messages(id,conv_key,msg_key,seq,text,sent_at,sender_qq) VALUES(?1,?2,?3,?1,?4,?5,'123456')",params![id,conv,key,text,at]).unwrap();
            let batch = json!({"convKey":conv,"rows":[{"id":id,"seq":id,"text":text,"msg_key":key,"sent_at":at,"sender_qq":"123456","is_self":0}]});
            commit(
                path,
                &batch,
                &key,
                &json!({"facts":facts,"events":[]}),
                &V::Null,
            )
            .unwrap();
            review(path, &cfg, &key).unwrap();
        };
        let preference = |v: &str| json!([{"subject_qq":"123456","attr":"口味","value":v,"self_stated":true,"confidence":0.95,"category":"preference"}]);
        let n = |sql: &str| db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        feed(1, "我喜欢咖啡", preference("喜欢咖啡"));
        feed(2, "他说我现在不喜欢咖啡了", preference("不喜欢咖啡了"));
        assert_eq!(n("SELECT count(*) FROM facts"), 1);
        feed(3, "我现在不喜欢咖啡了", preference("不喜欢咖啡了"));
        assert_eq!(n("SELECT count(*) FROM facts WHERE status='superseded' AND superseded_by IS NOT NULL"),1);
        db.execute(
            "UPDATE facts SET manual_override=1 WHERE status='active'",
            [],
        )
        .unwrap();
        feed(4, "我现在喜欢咖啡", preference("喜欢咖啡"));
        assert_eq!(
            n("SELECT count(*) FROM facts WHERE status='active' AND value='不喜欢咖啡了'"),
            1
        );
        feed(
            5,
            "我明天答辩",
            json!([{"subject_qq":"123456","attr":"计划","value":"明天答辩","category":"plan","self_stated":true,"confidence":0.94}]),
        );
        assert_eq!(
            n("SELECT count(*) FROM facts WHERE kind='temporal' AND valid_to>created_at"),
            1
        );
        feed(6, "我同学答辩完了", json!([]));
        assert_eq!(
            n("SELECT count(*) FROM facts WHERE kind='temporal' AND valid_to>updated_at"),
            1
        );
        feed(7, "我答辩完了", json!([]));
        assert_eq!(
            n("SELECT count(*) FROM facts WHERE kind='temporal' AND valid_to=updated_at"),
            1
        );
        db.execute(
            "UPDATE memory_candidates SET created_at=1 WHERE status='pending'",
            [],
        )
        .unwrap();
        review(path, &cfg, "").unwrap();
        assert_eq!(
            n("SELECT count(*) FROM memory_candidates WHERE reason LIKE 'auto:archived%'"),
            2
        );
        assert_eq!(n("SELECT count(*) FROM messages"), 7);
        drop(db);
        fs::remove_file(file).unwrap();
    }
}
