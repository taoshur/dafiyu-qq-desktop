use super::*;
use crate::db::{location, open, rows};

pub fn query(home: &Path, repo: &Path, ch: &str, p: &Value) -> Result<Value> {
    let file = if p["mode"] == "test" && ch != "memory:review-audit" {
        home.join("state/memory-test.db")
    } else {
        location(repo)
    };
    let exists = file.is_file();
    if ch == "memory:source" {
        let mut out = json!({"exists":exists,"source":null,"evidence":[]});
        if !exists {
            return Ok(out);
        }
        let db = open(&file)?;
        let table = if p["type"] == "event" {
            "events"
        } else {
            "facts"
        };
        let Some(row) = rows(
            &db,
            &format!("SELECT * FROM {table} WHERE id=?"),
            &[p["id"].as_i64().unwrap_or_default().into()],
        )?
        .pop() else {
            return Ok(out);
        };
        let mut keys = vec![];
        if let Some(key) = row["batch_key"].as_str().filter(|s| !s.is_empty()) {
            keys.push(key.to_owned());
        }
        if let Some(id) = txt(&row["source_key"])
            .strip_prefix("cand:")
            .and_then(|n| n.parse::<i64>().ok())
        {
            if let Ok(batch) = db.query_row(
                "SELECT batch_key FROM memory_candidates WHERE id=?",
                [id],
                |r| r.get::<_, String>(0),
            ) {
                if !keys.contains(&batch) {
                    keys.push(batch);
                }
            }
        }
        let select="SELECT id,seq,sender_qq,sender_name,text,media_note,sent_at,is_self,is_owner FROM messages";
        let mut evidence = vec![];
        for key in &keys {
            evidence = rows(
                &db,
                &format!("{select} WHERE batch_key=? ORDER BY id LIMIT 30"),
                &[key.clone().into()],
            )?;
            if !evidence.is_empty() {
                break;
            }
        }
        if evidence.is_empty() {
            if let Some(id) = row["source_msg_id"].as_i64() {
                evidence = rows(&db, &format!("{select} WHERE id=? LIMIT 1"), &[id.into()])?;
            }
        }
        if evidence.is_empty() && !txt(&row["source_conv"]).is_empty() {
            let at = row["happened_at"]
                .as_i64()
                .or_else(|| row["created_at"].as_i64())
                .unwrap_or(now() as i64);
            evidence = rows(
                &db,
                &format!("{select} WHERE conv_key=? AND sent_at<=? ORDER BY sent_at DESC LIMIT 20"),
                &[txt(&row["source_conv"]).to_owned().into(), at.into()],
            )?;
            evidence.reverse();
        }
        out["evidence"] = json!(evidence);
        out["source"] = json!({"type":txt(&row["source_type"]),"key":txt(&row["source_key"]),"conv":txt(&row["source_conv"]),"msgId":row["source_msg_id"],"batchKey":keys.first().cloned().unwrap_or_default()});
        return Ok(out);
    }
    let review = ch == "memory:review-audit";
    let table = if review {
        "memory_review_audit"
    } else {
        "memory_change_audit"
    };
    let mut out = json!({"exists":exists,"rows":[]});
    if !exists {
        return Ok(out);
    }
    let db = open(&file)?;
    if !db.table_exists(None, table)? {
        return Ok(out);
    }
    let mut args = vec![];
    let mut condition = "";
    if review {
        if let Some(id) = p["candidateId"].as_i64() {
            condition = "WHERE candidate_id=?";
            args.push(id.into());
        }
        args.push(50.into());
    } else {
        if let Some(id) = p["id"]
            .as_i64()
            .filter(|_| p["type"] == "fact" || p["type"] == "event")
        {
            condition = "WHERE table_name=? AND row_id=?";
            args.push(format!("{}s", txt(&p["type"])).into());
            args.push(id.into());
        }
        args.push(p["limit"].as_i64().unwrap_or(30).clamp(1, 100).into());
    }
    let mut results = rows(
        &db,
        &format!("SELECT * FROM {table} {condition} ORDER BY id DESC LIMIT ?"),
        &args,
    )?;
    if !review {
        for r in &mut results {
            for key in ["before", "after"] {
                r[key] = serde_json::from_str(txt(&r[format!("{key}_json")]))
                    .unwrap_or_else(|_| json!({}));
            }
        }
    }
    out["rows"] = json!(results);
    Ok(out)
}
