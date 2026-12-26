//! Automated local reviews only. Operator approval, audit and undo stay in their caller's transaction.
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
    if count == 0 {
        return Ok(false);
    }
    let stated = num("self_stated") == 1.;
    let mut score = num("confidence");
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
    if score < min {
        return Ok(false);
    }
    let conf = if num("confidence") == 0. {
        0.7
    } else {
        num("confidence")
    };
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
        let existing=db.query_row("SELECT id FROM facts WHERE status='active' AND subject_qq=? AND scope=? AND attr=? AND value=? AND visibility=? LIMIT 1",params![qq,conv,attr,value,vis],|r|r.get::<_,i64>(0)).optional().map_err(err)?;
        if let Some(found) = existing {
            found
        } else {
            // Do not automatically replace conflicting single-valued facts. Keep the suggestion pending.
            if ty!="multi" && db.query_row("SELECT EXISTS(SELECT 1 FROM facts WHERE status='active' AND subject_qq=? AND scope=? AND attr=? AND kind IN ('single','temporal'))",params![qq,conv,attr],|r|r.get::<_,bool>(0)).map_err(err)?{return Ok(false)}
            db.execute("INSERT INTO facts(subject_qq,subject_name,attr,value,kind,confidence,scope,visibility,status,importance,activation,last_recalled_at,reinforcement_count,lifecycle_state,valid_from,valid_to,source_type,source_key,source_conv,source_msg_id,created_at,updated_at)
 VALUES(?,?,?,?,?,?,?,?,'active',?,1,NULL,0,'active',?,NULL,'auto:approved',?,?,NULL,?,?)",
 params![qq,row["subject_name"].as_str(),attr,value,ty,conf,conv,vis,weight,now,key,conv,now,now]).map_err(err)?;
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
        let found=db.query_row("SELECT id FROM events WHERE summary=? AND happened_at IS ? AND scope=? AND visibility=? AND retracted_at IS NULL LIMIT 1",params![summary,when,conv,vis],|r|r.get::<_,i64>(0)).optional().map_err(err)?;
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
                sp.commit().map_err(err)?;
            }
            Err(_) => {
                sp.finish().map_err(err)?;
                failed += 1;
            }
        }
    }
    tx.commit().map_err(err)?;
    Ok(json!({"applied":applied,"failed":failed}))
}
