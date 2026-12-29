//! Automatic consolidation with scoped evidence. Never overwrite manual edits.
use super::*;
use crate::memory::{rows, tokenize};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::sync::LazyLock;

fn importance(category: &str, confidence: f64) -> f64 {
    let base = match category.to_ascii_lowercase().as_str() {
        "trait" => 0.9,
        "habit" | "profile" => 0.75,
        "relationship" => 0.8,
        "plan" => 0.6,
        "preference" => 0.55,
        "tech" => 0.2,
        _ => 0.5,
    };
    base * (0.7 + 0.3 * confidence.clamp(0., 1.))
}

// A correction must be a later, unambiguous first-person statement. Never
// infer a change from a model score alone, a group quote or a repeated batch.
fn correction(
    db: &Connection,
    row: &V,
    qq: &str,
    attr: &str,
    value: &str,
    ty: &str,
    when: i64,
) -> Result<Option<Vec<i64>>> {
    use crate::memory::knowledge::{norm, relation};
    let conv = row["conv_key"].as_str().unwrap_or_default();
    let prior=rows(db,"SELECT * FROM facts WHERE subject_qq=? AND scope=? AND visibility=? AND attr=? AND status='active' AND (valid_to IS NULL OR valid_to>?) ORDER BY id DESC LIMIT 65",params![qq,conv,row["visibility"].as_str(),attr,when])?;
    if prior.len() > 64 {
        return Ok(None);
    }
    let current = json!({"kind":ty,"value":value});
    let mut ids = Vec::new();
    for old in prior {
        if !matches!(relation(&current, &old), Some("single" | "preference")) {
            if ty == "single" && old["kind"] == "single" {
                return Ok(None);
            }
            continue;
        }
        if old["manual_override"] == 1
            || old["source_type"] != "auto:approved"
            || old["source_conv"] != conv
            || old["created_at"].as_i64().unwrap_or(i64::MAX) >= when
            || row["self_stated"] != 1
            || row["confidence"].as_f64().unwrap_or_default() < 0.85
            || conv != format!("private:{qq}")
        {
            return Ok(None);
        }
        ids.push(old["id"].as_i64().ok_or_else(|| err("missing fact id"))?);
    }
    if !ids.is_empty() {
        let messages=rows(db,"SELECT text FROM messages WHERE conv_key=? AND batch_key=? AND sender_qq=? AND is_self=0 ORDER BY id DESC LIMIT 64",params![conv,row["batch_key"].as_str(),qq])?;
        let target = norm(value);
        let explicit = messages.iter().any(|m| {
            let t = norm(m["text"].as_str().unwrap_or_default());
            t.starts_with('我')
                && t.ends_with(&target)
                && ["我现在", "我改成", "我已经", "我不再", "我改为", "我又喜欢"]
                    .iter()
                    .any(|s| t.starts_with(s))
                && ![
                    "他说",
                    "她说",
                    "如果",
                    "假如",
                    "暂时",
                    "今天",
                    "这周",
                    "哈哈",
                    "开玩笑",
                    "不是",
                    "没有",
                    "别记",
                    "“",
                    "\"",
                    "？",
                    "?",
                ]
                .iter()
                .any(|s| t.contains(s))
                && !t
                    .strip_suffix(&target)
                    .is_some_and(|prefix| prefix.ends_with('不'))
        });
        if !explicit {
            return Ok(None);
        }
    }
    Ok(Some(ids))
}

// A model may turn a plan into a purchase, or take a joke literally.
// Only examine the candidate speaker's evidence in this batch.
fn provisional(attr: &str, value: &str, evidence: &[V]) -> bool {
    let any = |s: &str, words: &[&str]| words.iter().any(|w| s.contains(*w));
    let tentative = [
        "想买",
        "想开通",
        "打算",
        "还没买",
        "还没开通",
        "考虑买",
        "准备买",
        "准备开通",
        "可能会",
        "二选一",
        "还没决定",
        "假如",
        "假设",
        "开玩笑",
        "逗你的",
    ];
    if any(value, &tentative) || any(attr, &["购买意向", "暂时打算"]) {
        return true;
    }
    let purchase = [attr, value].iter().any(|s| {
        any(
            s,
            &[
                "购买", "已买", "买了", "开通", "订阅", "付费", "会员", "下单",
            ],
        )
    });
    let texts = evidence
        .iter()
        .filter_map(|m| m["text"].as_str())
        .map(str::trim);
    // Standalone retractions apply to the immediately preceding statement only.
    let mut retract = false;
    for text in texts {
        let joke = any(text, &["开玩笑", "逗你的", "逗你玩", "骗你的", "瞎说的"]);
        let relevant = (value.chars().count() >= 2 && text.contains(value))
            || (purchase
                && any(
                    text,
                    &["买", "开通", "订阅", "会员", "下单", "付费", "续费"],
                ));
        if relevant {
            return retract
                || joke
                || any(text, &tentative)
                || (purchase
                    && any(
                        text,
                        &[
                            "想订",
                            "要不要",
                            "如果",
                            "没买",
                            "没开通",
                            "没订",
                            "没下单",
                            "或者",
                            "还是",
                            "考虑",
                            "纠结",
                            "想开",
                            "？",
                            "?",
                        ],
                    ));
        }
        retract = joke && text.chars().count() <= 12;
    }
    false
}

#[cfg(test)]
#[test]
fn provisional_private_facts() {
    let check = |a, v, lines: &[&str]| {
        let evidence: Vec<_> = lines
            .iter()
            .map(|t| serde_json::json!({"text":t}))
            .collect();
        provisional(a, v, &evidence)
    };
    assert!(check("订阅", "甲", &["我自己用", "想买甲或者乙"]));
    assert!(check("订阅", "甲方案", &["甲方案或者乙方案"]));
    assert!(check("职业", "飞行员", &["逗你的", "我是飞行员"]));
    assert!(!check("订阅", "甲", &["我已经买了甲", "想买甲或者乙"]));
    assert!(!check("专业", "电子", &["想买甲或者乙", "我学电子"]));
}

fn apply(db: &Connection, row: &V, now: i64, min: f64) -> Result<bool> {
    let text = |k: &str| row[k].as_str().unwrap_or("");
    let num = |k: &str| row[k].as_f64().unwrap_or_default();
    let conv = text("conv_key");
    let group = conv.starts_with("group:");
    let kind = text("kind");
    let quality = text("quality");
    static VALID: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"\bvalid\b").unwrap());
    if text("source_type") != "auto"
        || !text("reason").is_empty()
        || !VALID.is_match(quality)
        || [
            "privacy_risk",
            "ops_event",
            "over_inference",
            "uncertain",
            "misattribution",
            "expired_event",
        ]
        .iter()
        .any(|s| quality.contains(s))
        || (!group && !conv.starts_with("private:"))
        || text("scope") != conv
        || text("visibility") != if group { "group" } else { "private" }
        || row["expires_at"].as_i64().is_some_and(|at| at <= now)
    {
        return Ok(false);
    }
    let id = row["id"].as_i64().ok_or_else(|| err("candidate id"))?;
    let (count, batch_time): (i64, Option<i64>) = db
        .query_row(
            "SELECT count(*),max(sent_at) FROM messages WHERE batch_key=? AND conv_key=?",
            params![text("batch_key"), conv],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(err)?;
    if count == 0
        || text("batch_key").is_empty()
        || num("confidence") <= 0.
        || num("confidence") > 1.
    {
        return Ok(false);
    }
    let stated = num("self_stated") == 1.;
    let mut score = num("confidence");
    // Independent repeats from the same speaker can corroborate a weak but valid hint.
    if kind == "fact" && score >= 0.45 && score < min && stated && !text("subject_qq").is_empty() {
        let repeats:i64=db.query_row("SELECT count(DISTINCT c.batch_key) FROM memory_candidates c WHERE c.conv_key=?1 AND c.scope=?1 AND c.visibility=?2 AND c.subject_qq=?3 AND c.attr=?4 AND c.value=?5 AND c.source_type='auto' AND c.quality='valid' AND c.self_stated=1 AND c.status='pending' AND c.confidence>=0.45 AND c.created_at>=?6 AND EXISTS(SELECT 1 FROM messages m WHERE m.conv_key=c.conv_key AND m.batch_key=c.batch_key AND m.is_self=0 AND m.sender_qq=c.subject_qq)",params![conv,text("visibility"),text("subject_qq"),text("attr"),text("value"),now-14*86400000_i64],|r|r.get(0)).map_err(err)?;
        score += 0.05 * (repeats - 1).clamp(0, 2) as f64;
    }
    if stated {
        score += 0.03
    }
    for threshold in [2., 3.] {
        if num("evidence_count") >= threshold {
            score += 0.03
        }
    }
    if count >= 2 {
        score += 0.02
    }
    if group && !stated && kind == "fact" {
        score -= 0.05
    }
    score = score.clamp(0., 0.99);
    if score < min.max(0.55) {
        return Ok(false);
    }
    let conf = num("confidence");
    let weight = importance(text("category"), conf);
    let key = format!("cand:{id}");
    let vis = text("visibility");
    let mut index = None;
    let rid = if kind == "fact" {
        let attr = text("attr").trim();
        let value = text("value").trim();
        if attr.is_empty() || value.is_empty() {
            return Ok(false);
        }
        let mut qq = text("subject_qq").to_owned();
        if qq.is_empty() && !text("subject_name").is_empty() {
            let (n, who): (i64, Option<String>) = db
                .query_row(
                    "SELECT count(DISTINCT qq),min(qq) FROM aliases WHERE name=? AND conv_key=?",
                    params![text("subject_name"), conv],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(err)?;
            if n != 1 {
                return Ok(false);
            }
            qq = who.unwrap_or_default();
        }
        if !(5..=12).contains(&qq.len()) || !qq.bytes().all(|b| b.is_ascii_digit()) {
            return Ok(false);
        }
        let ty = match text("kind_of_fact") {
            _ if !row["expires_at"].is_null() => "temporal",
            "single" => "single",
            "temporal" => "temporal",
            _ => "multi",
        };
        let expiry = row["expires_at"].as_i64();
        if ty == "temporal" && expiry.is_none_or(|end| end <= now) {
            return Ok(false);
        }
        let verified=db.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE batch_key=? AND conv_key=? AND sender_qq=? AND is_self=0)",params![text("batch_key"),conv,qq],|r|r.get::<_,bool>(0)).map_err(err)?;
        if !verified || (!group && conv != format!("private:{qq}")) {
            return Ok(false);
        }
        if !group && ty != "temporal" {
            let evidence = rows(db,
                "SELECT text FROM messages WHERE batch_key=? AND conv_key=? AND sender_qq=? AND is_self=0 ORDER BY id DESC LIMIT 64",
                params![text("batch_key"), conv, qq])?;
            if provisional(attr, value, &evidence) {
                return Ok(false);
            }
        }
        let existing=rows(db,"SELECT * FROM facts WHERE status='active' AND subject_qq=? AND scope=? AND attr=? AND value=? AND visibility=? AND (valid_to IS NULL OR valid_to>?) LIMIT 1",params![qq,conv,attr,value,vis,now])?;
        if let Some(record) = existing.first() {
            let found = record["id"]
                .as_i64()
                .ok_or_else(|| err("missing fact id"))?;
            if let Some(until) = expiry.filter(|_| record["manual_override"] != 1) {
                db.execute("UPDATE facts SET valid_to=max(valid_to,?1) WHERE id=?2 AND kind='temporal' AND source_type='auto:approved' AND valid_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM memory_candidates c WHERE c.applied_ref_type='fact' AND c.applied_ref_id=?2 AND c.batch_key=?3)",params![until,found,text("batch_key")]).map_err(err)?;
            }
            found
        } else {
            // Respect removal and explicit edits even when a later extraction repeats the text.
            if db.query_row("SELECT EXISTS(SELECT 1 FROM facts WHERE subject_qq=? AND scope=? AND visibility=? AND attr=? AND value=? AND status='retracted')",params![qq,conv,vis,attr,value],|r|r.get::<_,bool>(0)).map_err(err)? {return Ok(false)}
            let Some(replace) = correction(db, row, &qq, attr, value, ty, batch_time.unwrap_or(0))?
            else {
                return Ok(false);
            };
            db.execute("INSERT INTO facts(subject_qq,subject_name,attr,value,kind,confidence,scope,visibility,status,importance,activation,last_recalled_at,reinforcement_count,lifecycle_state,valid_from,valid_to,source_type,source_key,source_conv,source_msg_id,created_at,updated_at)
 VALUES(?,?,?,?,?,?,?,?,'active',?,1,NULL,0,'active',?,?,'auto:approved',?,?,NULL,?,?)",
 params![qq,row["subject_name"].as_str(),attr,value,ty,conf,conv,vis,weight,now,expiry,key,conv,now,now]).map_err(err)?;
            let created = db.last_insert_rowid();
            for old in replace {
                db.execute("UPDATE facts SET status='superseded',valid_to=?,superseded_by=?,updated_at=? WHERE id=? AND status='active'",params![now,created,now,old]).map_err(err)?;
                db.execute(
                    "UPDATE facts SET supersedes_id=? WHERE id=?",
                    params![old, created],
                )
                .map_err(err)?;
            }
            index = Some(format!("{} {} {}", attr, value, text("subject_name")));
            db.last_insert_rowid()
        }
    } else if kind == "event" {
        let summary = text("summary").trim();
        if summary.is_empty() {
            return Ok(false);
        }
        let when = row["happened_at"].as_i64().or(batch_time);
        let precision = if row["happened_at"].is_i64() {
            text("time_precision")
        } else if when.is_some() {
            "approx"
        } else {
            "unknown"
        };
        let participants = if text("participants").is_empty() {
            "[]"
        } else {
            text("participants")
        };
        if !serde_json::from_str::<V>(participants).is_ok_and(|v| v.is_array()) {
            return Ok(false);
        }
        if db.query_row("SELECT EXISTS(SELECT 1 FROM events WHERE summary=? AND scope=? AND visibility=? AND retracted_at IS NOT NULL AND coalesce(detail,'')=?)",params![summary,conv,vis,text("detail")],|r|r.get::<_,bool>(0)).map_err(err)? {return Ok(false)}
        let found=db.query_row("SELECT id FROM events WHERE summary=?1 AND (happened_at IS ?2 OR (?3='approx' AND time_precision='approx' AND abs(happened_at-?2)<1800000 AND date(happened_at/1000,'unixepoch','localtime')=date(?2/1000,'unixepoch','localtime'))) AND scope=?4 AND visibility=?5 AND retracted_at IS NULL AND coalesce(participants,'[]')=?6 AND coalesce(detail,'')=?7 LIMIT 1",params![summary,when,precision,conv,vis,participants,text("detail")],|r|r.get::<_,i64>(0)).optional().map_err(err)?;
        if let Some(eid) = found {
            eid
        } else {
            db.execute("INSERT INTO events(happened_at,time_precision,summary,detail,participants,scope,visibility,confidence,importance,activation,last_recalled_at,reinforcement_count,lifecycle_state,source_type,source_key,source_conv,source_msg_id,created_at)
 VALUES(?,?,?,?,?,?,?,?,?,1,NULL,0,'active','auto:approved',?,?,NULL,?)",params![when,precision,summary,row["detail"].as_str(),participants,conv,vis,conf,weight,key,conv,now]).map_err(err)?;
            index = Some(format!("{} {}", summary, text("detail")));
            db.last_insert_rowid()
        }
    } else {
        return Ok(false);
    };
    if let Some(content) = index {
        let mut stmt = db
            .prepare_cached(
                "INSERT OR IGNORE INTO memory_tokens(token,ref_type,ref_id) VALUES (?,?,?)",
            )
            .map_err(err)?;
        for token in tokenize(content) {
            stmt.execute(params![token, kind, rid]).map_err(err)?;
        }
    }
    let reason = format!(
        "auto-review: effective={score:.2} base={:.2}",
        num("confidence")
    );
    if db.execute("UPDATE memory_candidates SET status='applied',applied_at=?,applied_ref_type=?,applied_ref_id=?,reason=? WHERE id=? AND status='pending'",params![now,kind,rid,reason,id]).map_err(err)?!=1{return Err(err("候选状态已变化"))}
    Ok(true)
}

pub fn review_pending(
    file: String,
    batch: String,
    minimum: f64,
    maximum: u32,
    day_start: i64,
    now: i64,
) -> Result<V> {
    if !(0.0..=1.0).contains(&minimum) || day_start > now {
        return Err(err("invalid review limits"));
    }
    let mut db =
        Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(err)?;
    db.busy_timeout(Duration::from_millis(60)).map_err(err)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;")
        .map_err(err)?;
    let mut tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut remaining = if maximum == 0 {
        u32::MAX
    } else {
        let used=tx.query_row("SELECT count(*) FROM memory_candidates WHERE status='applied' AND reason LIKE 'auto-review%' AND COALESCE(applied_at,created_at)>=?",[day_start],|r|r.get::<_,u32>(0)).map_err(err)?;
        maximum.saturating_sub(used)
    };
    // Preserve original evidence and reason. Archived candidates never enter recall.
    let archived=tx.execute("UPDATE memory_candidates SET status='rejected', reason='auto:archived '||coalesce(reason,'expired') WHERE source_type='auto' AND status='pending' AND (expires_at<=? OR created_at<?)",params![now,now-14*86400000_i64]).map_err(err)?;
    // External references have no verified QQ evidence. Keep them available for local lookup only.
    let archived=archived+tx.execute("UPDATE memory_candidates SET status='rejected',reason='auto:external '||coalesce(reason,'') WHERE status='pending' AND source_type IN ('maibot','douyin')",[]).map_err(err)?;
    let mut applied = 0;
    let mut failed = 0;
    let list=rows(&tx,"SELECT * FROM memory_candidates WHERE status='pending' AND source_type='auto' AND COALESCE(reason,'')='' AND (?1='' OR batch_key=?1) ORDER BY id LIMIT 200",[batch])?;
    for row in list {
        if remaining == 0 {
            break;
        }
        let sp = tx.savepoint().map_err(err)?;
        match apply(&sp, &row, now, minimum) {
            Ok(true) => {
                sp.commit().map_err(err)?;
                applied += 1;
                remaining -= 1;
            }
            Ok(false) => {
                sp.execute("UPDATE memory_candidates SET reason='auto:watch' WHERE id=? AND status='pending' AND coalesce(reason,'')=''",[row["id"].as_i64()]).map_err(err)?;
                sp.commit().map_err(err)?;
            }
            Err(_) => {
                sp.finish().map_err(err)?;
                failed += 1;
            }
        }
    }
    tx.commit().map_err(err)?;
    Ok(json!({"applied":applied,"failed":failed,"archived":archived}))
}
