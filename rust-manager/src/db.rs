use super::*;
use rusqlite::{
    params_from_iter,
    types::{Value as Param, ValueRef},
    Connection, OpenFlags,
};
use std::collections::HashSet;
pub fn open(f: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(
        f,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    db.busy_timeout(Duration::from_millis(1500))?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-2048;")?;
    Ok(db)
}
pub(crate) fn rows(db: &Connection, sql: &str, params: &[Param]) -> Result<Vec<Value>> {
    let mut st = db.prepare(sql)?;
    let mut cursor = st.query(params_from_iter(params))?;
    let mut results = Vec::new();
    while let Some(row) = cursor.next()? {
        let mut obj = json!({});
        for (i, name) in row.as_ref().column_names().into_iter().enumerate() {
            obj[name] = match row.get_ref(i)? {
                ValueRef::Integer(n) => json!(n),
                ValueRef::Real(n) => json!(n),
                ValueRef::Text(t) => json!(String::from_utf8_lossy(t)),
                _ => Value::Null,
            };
        }
        results.push(obj);
    }
    Ok(results)
}
fn array(v: &Value) -> Value {
    serde_json::from_str::<Vec<Value>>(txt(v))
        .map(Value::Array)
        .unwrap_or(json!([]))
}
pub fn diary(repo: &Path, ch: &str, p: &Value) -> Result<Value> {
    let file = repo.join("state/diary.db");
    let list = ch == "diary:list";
    let mut entries = if !file.is_file() {
        vec![]
    } else {
        let db = open(&file)?;
        if list {
            rows(&db,"SELECT date,title,substr(body,1,180) AS preview,mood,source_messages,source_events,source_facts,updated_at FROM diary_entries ORDER BY date DESC LIMIT 120",&[])?
        } else {
            rows(
                &db,
                "SELECT * FROM diary_entries WHERE date=? LIMIT 1",
                &[txt(&p["date"]).to_string().into()],
            )?
        }
    };
    for e in &mut entries {
        e["mood"] = array(&e["mood"]);
        if !list {
            e["highlights"] = array(&e["highlights"]);
        }
    }
    if list {
        Ok(
            json!({"enabled":config::load(repo.join("config.json"))["socialV2"]["diary"]["enabled"]!=false,"entries":entries}),
        )
    } else {
        Ok(entries.pop().unwrap_or_default())
    }
}
fn cols(db: &Connection, table: &str) -> HashSet<String> {
    rows(db, &format!("PRAGMA table_info({table})"), &[])
        .unwrap_or_default()
        .iter()
        .map(|r| txt(&r["name"]).to_owned())
        .collect()
}
pub fn location(repo: &Path) -> PathBuf {
    repo.join(
        config::summary(repo)["memory"]["dbPath"]
            .as_str()
            .unwrap_or("state/memory.db"),
    )
}
const OPEN_PLAN:&str="status='active' AND kind='temporal' AND valid_to>CAST(strftime('%s','now') AS INTEGER)*1000 AND EXISTS(SELECT 1 FROM memory_candidates c WHERE c.applied_ref_type='fact' AND c.applied_ref_id=facts.id AND c.status='applied' AND c.category='plan')";

// Only old messages without any batch link qualify as historical. A missing
// table, malformed metadata or an unknown date must not suppress an alert.
fn failure_metadata(db: &Connection, extraction: &mut Value, at: u64) {
    let cutoff = at.saturating_sub(7 * 86_400_000);
    let q = "SELECT COUNT(*), (SELECT COUNT(*) FROM extract_dead_letters)
        FROM messages m WHERE m.extracted=2 AND (m.batch_key IS NULL OR m.batch_key='')
        AND m.sent_at>=1000000000000 AND m.sent_at<?1
        AND NOT EXISTS(SELECT 1 FROM extract_dead_letters d,json_each(d.message_ids) j
                       WHERE d.conv_key=m.conv_key AND j.value=m.id)";
    if let Ok((historical, batches)) = db.query_row(q, [cutoff], |r| {
        Ok((r.get::<_, u64>(0)?, r.get::<_, u64>(1)?))
    }) {
        extraction["historical"] = json!(historical);
        extraction["deadBatches"] = json!(batches);
    }
}
fn status(file: &Path, test: &Path, mode: &str, cfg: &Value, full: bool) -> Value {
    let m = &cfg["memory"];
    let mut out = json!({"mode":mode,"dbPath":file,"testDbPath":test,"testDbExists":test.is_file(),"exists":file.is_file(),
        "observeOnly":m["observeOnly"]!=false,"retrieval":m["retrieval"]==true,"extract":m["extract"]==true,"ingest":m["ingest"]==true,"model":txt(&m["model"]),
        "counts":{"facts":0,"events":0,"messages":0,"pending":0,"applied":0},
        "growth":{"activeTraits":0,"candidateTraits":0,"pendingCandidates":0,"autoApplyExpression":true},
        "file":files::meta(file),"wal":files::meta(&PathBuf::from(format!("{}-wal",file.display()))),
        "integrity":null,"stats":[],"failures":[],"error":null});
    if !file.is_file() {
        return out;
    }
    let result = (|| -> Result<()> {
        let db = open(file)?;
        db.execute_batch("BEGIN")?;
        let count = |sql: &str| db.query_row(sql, [], |r| r.get::<_, i64>(0));
        let event = if cols(&db, "events").contains("retracted_at") {
            "SELECT COUNT(*) FROM events WHERE retracted_at IS NULL"
        } else {
            "SELECT COUNT(*) FROM events"
        };
        // Older databases may lack one of these columns. Unknown is distinct from zero.
        out["todayReceived"] = json!(count("SELECT COUNT(*) FROM messages WHERE is_self=0 AND sent_at>=unixepoch('now','localtime','start of day','utc')*1000 AND sent_at<unixepoch('now','localtime','start of day','+1 day','utc')*1000").ok());
        out["counts"] = json!({"facts":count("SELECT COUNT(*) FROM facts WHERE status='active'")?,"events":count(event)?,"messages":count("SELECT COUNT(*) FROM messages")?,"pending":count("SELECT COUNT(*) FROM memory_candidates WHERE status='pending'")?,"applied":count("SELECT COUNT(*) FROM memory_candidates WHERE status='applied'")?});
        if full && cols(&db, "messages").contains("extracted") {
            out["extraction"]=db.query_row(
                "SELECT COUNT(*) FILTER(WHERE extracted=0),COUNT(*) FILTER(WHERE extracted=1),COUNT(*) FILTER(WHERE extracted=2) FROM messages",
                [],|r| Ok(json!({"pending":r.get::<_,i64>(0)?,"done":r.get::<_,i64>(1)?,"failed":r.get::<_,i64>(2)?})))?;
            failure_metadata(&db, &mut out["extraction"], now());
        }
        if full {
            // All diagnostics are read-only and optional on legacy schemas.
            out["quality"] = json!({
              "plans":count(&format!("SELECT COUNT(*) FROM facts WHERE {OPEN_PLAN}")).ok(),
              "watching":count("SELECT COUNT(*) FROM memory_candidates WHERE status='pending' AND source_type='auto'").ok(),
              "archived":count("SELECT COUNT(*) FROM memory_candidates WHERE status='rejected' AND (reason LIKE 'auto:archived%' OR reason LIKE 'auto:external%')").ok(),
              "superseded":count("SELECT COUNT(*) FROM facts WHERE status='superseded'").ok(),
              "orphaned":count("SELECT COUNT(*) FROM messages m WHERE extracted=2 AND NOT EXISTS (SELECT 1 FROM extract_dead_letters d, json_each(d.message_ids) j WHERE d.conv_key=m.conv_key AND j.value=m.id)").ok(),
              "imports":rows(&db,"SELECT source_type,substr(summary,1,180) AS summary FROM memory_candidates WHERE source_type IN ('maibot','douyin') AND (status='pending' OR reason LIKE 'auto:external%') ORDER BY id DESC LIMIT 30",&[]).unwrap_or_default()
            });
            for (k, q) in [
                ("activeTraits", "traits WHERE status='active'"),
                ("candidateTraits", "traits WHERE status='candidate'"),
                (
                    "pendingCandidates",
                    "growth_candidates WHERE status='pending'",
                ),
            ] {
                out["growth"][k] =
                    json!(count(&format!("SELECT COUNT(*) FROM {q}")).unwrap_or_default());
            }
            out["stats"] = json!(rows(
                &db,
                "SELECT * FROM extract_stats ORDER BY day DESC LIMIT 7",
                &[]
            )
            .unwrap_or_default());
        }
        out["failures"]=json!(rows(&db,"SELECT batch_key,conv_key,status,attempts,last_error,updated_at FROM extraction_batches WHERE status='failed' ORDER BY updated_at DESC LIMIT 8",&[]).unwrap_or_default());
        if full {
            out["integrity"] =
                json!(db.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0))?);
        }
        Ok(())
    })();
    if let Err(e) = result {
        out["error"] = json!(e.to_string());
    }
    out
}
fn day(v: &Value) -> Option<i64> {
    chrono::NaiveDate::parse_from_str(txt(v), "%Y-%m-%d")
        .ok()?
        .and_hms_opt(0, 0, 0)
        .map(|d| d.and_utc().timestamp_millis() - 28800000)
}
fn search(db: &Connection, p: &Value, kind: &str, single: bool) -> Result<Value> {
    let (table,fields,search,subject,date,order)=match kind{
        "facts"=>("facts","id,subject_qq,subject_name,attr,value,kind,confidence,scope,visibility,status,importance,activation,lifecycle_state,last_recalled_at,created_at,updated_at,source_type","subject_name,subject_qq,attr,value","subject_qq,subject_name","created_at","updated_at DESC"),
        "events"=>("events","id,happened_at,time_precision,summary,detail,participants,confidence,scope,visibility,source_type,source_conv,created_at,retracted_at,importance,activation,lifecycle_state,last_recalled_at","summary,detail,participants","participants","happened_at","happened_at DESC,id DESC"),
        _=>("memory_candidates","id,kind,status,subject_qq,subject_name,attr,value,summary,detail,participants,confidence,scope,visibility,quality,reason,happened_at,time_precision,batch_key,conv_key,created_at,applied_at","summary,value,attr,subject_name","subject_qq,subject_name","created_at",match txt(&p["sort"]){"oldest"=>"id ASC","confidence"=>"confidence DESC,id DESC","happened"=>"COALESCE(happened_at,created_at) DESC,id DESC",_=>"id DESC"})
    };
    let names = cols(db, table);
    let mut fields = fields.to_owned();
    if single {
        fields.push_str(",applied_ref_type,applied_ref_id");
    }
    let select = fields
        .split(',')
        .map(|k| {
            if names.contains(k) {
                k.to_owned()
            } else {
                let default = match k {
                    "importance" => "0.5",
                    "activation" => "1",
                    "lifecycle_state" => "'active'",
                    "time_precision" => "'unknown'",
                    _ => "NULL",
                };
                format!("{default} AS {k}")
            }
        })
        .collect::<Vec<_>>()
        .join(",");
    if single {
        let item = rows(
            db,
            &format!("SELECT {select} FROM memory_candidates WHERE id=?"),
            &[p["id"].as_i64().unwrap_or_default().into()],
        )?
        .pop()
        .unwrap_or_default();
        let evidence = if item["batch_key"].is_string() {
            rows(db,"SELECT id,seq,sender_qq,sender_name,text,media_note,sent_at,is_self,is_owner FROM messages WHERE batch_key=? ORDER BY id LIMIT 30",&[txt(&item["batch_key"]).to_string().into()])?
        } else {
            vec![]
        };
        return Ok(json!({"exists":true,"candidate":item,"evidence":evidence}));
    }
    let mut params: Vec<Param> = vec![];
    let mut cond = vec!["1".to_owned()];
    if kind == "facts" {
        if p["plansOnly"] == true {
            if db
                .prepare(&format!("SELECT 1 FROM facts WHERE {OPEN_PLAN}"))
                .is_ok()
            {
                cond.push(OPEN_PLAN.into());
            } else {
                cond.push("0".into());
            }
        }
        cond.push(
            if p["includeDeleted"] == true {
                "status IN ('active','retracted')"
            } else {
                "status='active'"
            }
            .into(),
        );
    } else if kind == "events" {
        if p["includeDeleted"] != true && names.contains("retracted_at") {
            cond.push("retracted_at IS NULL".into());
        }
    } else {
        cond.push("status=?".into());
        params.push(
            match txt(&p["status"]) {
                "applied" => "applied",
                "rejected" => "rejected",
                _ => "pending",
            }
            .to_string()
            .into(),
        );
    }
    for (key, columns, n) in [("q", search, 100), ("subject", subject, 60)] {
        let term = txt(&p[key]).chars().take(n).collect::<String>();
        if term.is_empty() {
            continue;
        }
        let pat = format!(
            "%{}%",
            term.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        let parts: Vec<_> = columns
            .split(',')
            .filter(|k| names.contains(*k))
            .map(|k| {
                params.push(pat.clone().into());
                format!("{k} LIKE ? ESCAPE '\\'")
            })
            .collect();
        ensure!(!parts.is_empty(), "此版本数据库缺少查询字段");
        cond.push(format!("({})", parts.join(" OR ")));
    }
    let date = if kind == "candidates" && names.contains("happened_at") {
        "(CASE WHEN kind='event' THEN happened_at ELSE created_at END)"
    } else {
        date
    };
    for (field, op, add) in [("dateFrom", ">=", 0), ("dateTo", "<", 86400000)] {
        if let Some(t) = day(&p[field]) {
            cond.push(format!("{date} {op} ?"));
            params.push((t + add).into());
        }
    }
    let clause = format!("FROM {table} WHERE {}", cond.join(" AND "));
    let total: i64 = db.query_row(
        &format!("SELECT COUNT(*) {clause}"),
        params_from_iter(&params),
        |r| r.get(0),
    )?;
    params.push(p["limit"].as_i64().unwrap_or(50).clamp(1, 100).into());
    params.push(p["offset"].as_i64().unwrap_or_default().max(0).into());
    let mut data = rows(
        db,
        &format!("SELECT {select} {clause} ORDER BY {order} LIMIT ? OFFSET ?"),
        &params,
    )?;
    for r in &mut data {
        r["type"] = json!(kind.trim_end_matches('s'));
        if kind != "candidates" {
            r["deleted"] = json!(r["status"] == "retracted" || !r["retracted_at"].is_null());
        }
    }
    Ok(json!({"exists":true,"type":kind,"rows":data,"total":total}))
}
pub fn memory(home: &Path, repo: &Path, ch: &str, p: &Value) -> Result<Value> {
    let test = home.join("state/memory-test.db");
    let testing = p["mode"] == "test";
    let file = if testing {
        test.clone()
    } else {
        location(repo)
    };
    if ch == "memory:list" && p["type"] == "coverage" {
        return Ok(files::coverage(repo));
    }
    if ch == "memory:list" && p["type"] == "insights" {
        return insights::inspect(&file);
    }
    if ch == "memory:status" {
        return Ok(status(
            &file,
            &test,
            if testing { "test" } else { "prod" },
            &config::summary(repo),
            p["quick"] != true,
        ));
    }
    let exists = file.is_file();
    if ch == "memory:dead-letters" {
        let mut data = if exists {
            rows(&open(&file)?,"SELECT batch_key,conv_key,message_ids,attempts,error,created_at FROM extract_dead_letters ORDER BY created_at DESC LIMIT 100",&[]).unwrap_or_default()
        } else {
            vec![]
        };
        for r in &mut data {
            let error = txt(&r["error"]).to_lowercase();
            r["hint"] = json!(if error.contains("timestamp") {
                "缺时间，核对原消息"
            } else if error.contains("429") {
                "限流，稍后重试"
            } else if error.contains("401") || error.contains("403") {
                "检查模型授权"
            } else if error.contains("locked") || error.contains("busy") {
                "数据库占用，等待写入结束"
            } else if error.contains("timeout") || error.contains("fetch") {
                "检查网络及模型耗时"
            } else {
                "核对错误和原消息后处理"
            });
            r["messageCount"] = json!(array(&r["message_ids"]).as_array().map(Vec::len));
        }
        return Ok(json!({"exists":exists,"rows":data}));
    }
    if ch == "memory:growth" {
        let mut result = json!({"exists":exists,"traits":[],"candidates":[],"journal":[]});
        if exists {
            let db = open(&file)?;
            for (k,q) in [("traits","SELECT id,trait_key,name,category,description,strength,confidence,evidence_count,distinct_days,status,first_evidence_at,last_evidence_at,updated_at FROM traits ORDER BY status='active' DESC,strength DESC,updated_at DESC LIMIT 80"),
            ("candidates","SELECT id,trait_key,kind,before_strength,proposed_strength,delta,evidence_count,distinct_days,span_days,basis_cursor,reason,status,created_at,reviewed_at,reconcile_state,stale_reason FROM growth_candidates ORDER BY status='pending' DESC,created_at DESC LIMIT 80"),
            ("journal","SELECT id,at,kind,summary,detail,trait_key,confidence,source FROM growth_journal ORDER BY at DESC LIMIT 30")]{
                if db.table_exists(None,q.split(" FROM ").nth(1).unwrap().split_whitespace().next().unwrap())?{result[k]=json!(rows(&db,q,&[])?);}
            }
        }
        return Ok(result);
    }
    let single = ch == "memory:candidate";
    let kind = if single {
        "candidates"
    } else {
        match txt(&p["type"]) {
            "facts" => "facts",
            "events" => "events",
            _ => "candidates",
        }
    };
    if !exists {
        return Ok(if single {
            json!({"exists":false,"candidate":null,"evidence":[]})
        } else {
            json!({"exists":false,"type":kind,"rows":[],"total":0})
        });
    }
    let db = open(&file)?;
    db.execute_batch("BEGIN")?;
    search(&db, p, kind, single)
}

pub fn retry_dead(home: &Path, repo: &Path, p: &Value) -> Result<Value> {
    ensure!(p["confirm"] == true, "重试死信需要显式确认");
    let key = txt(&p["batchKey"]);
    ensure!(!key.trim().is_empty(), "batchKey 为空");
    let file = match p["mode"].as_str() {
        Some("test") => home.join("state/memory-test.db"),
        Some("prod") | None => location(repo),
        _ => anyhow::bail!("记忆库模式无效"),
    };
    let mut db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::from_secs(8))?;
    db.execute_batch("PRAGMA trusted_schema=OFF")?;
    let n = reset_batch(&mut db, key)?;
    Ok(json!({"ok":true,"batchKey":key,"messages":n}))
}
fn reset_batch(db: &mut Connection, key: &str) -> Result<usize> {
    use rusqlite::OptionalExtension;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let raw: String = tx
        .query_row(
            "SELECT message_ids FROM extract_dead_letters WHERE batch_key=?",
            [key],
            |r| r.get(0),
        )
        .optional()?
        .context("死信批次不存在或已重试")?;
    let ids: Vec<Value> = serde_json::from_str(&raw)?;
    ensure!(!ids.is_empty(), "死信批次没有消息，已保留");
    let mut keys = HashSet::new();
    {
        let mut stmt = tx.prepare(
            "UPDATE messages SET extracted=0 WHERE id=?1 AND extracted=2
            AND conv_key=(SELECT conv_key FROM extract_dead_letters WHERE batch_key=?2)
            AND (batch_key IS NULL OR batch_key='' OR batch_key=?2)",
        )?;
        for item in ids {
            let id = item
                .as_i64()
                .or_else(|| txt(&item).parse().ok())
                .filter(|v| *v > 0)
                .context("死信消息编号无效")?;
            if keys.insert(id) {
                ensure!(
                    stmt.execute(rusqlite::params![id, key])? == 1,
                    "消息缺失、会话不符或已经提取，已保留失败批次"
                );
            }
        }
    }
    ensure!(
        tx.execute("DELETE FROM extract_dead_letters WHERE batch_key=?", [key])? == 1,
        "死信批次重复，未操作"
    );
    let has_batches:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='extraction_batches')",[],|row|row.get(0))?;
    if has_batches {
        tx.execute(
            "UPDATE extraction_batches SET attempts=0 WHERE batch_key=? AND status='failed'",
            [key],
        )?;
    }
    tx.commit()?;
    Ok(keys.len())
}
#[test]
fn retry_dead_rollback() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    db.execute_batch("CREATE TABLE extract_dead_letters(batch_key TEXT PRIMARY KEY,message_ids TEXT,conv_key TEXT);CREATE TABLE messages(id INTEGER PRIMARY KEY,extracted INTEGER,conv_key TEXT,batch_key TEXT);
      INSERT INTO messages VALUES(1,2,'a',NULL),(2,2,'a',NULL),(4,1,'a',NULL),(5,2,'b',NULL),(6,2,'a','other');
      INSERT INTO extract_dead_letters VALUES('bad','[1,3]','a'),('ok','[1,2,1]','a'),('done','[1,4]','a'),('scope','[1,5]','a'),('otherkey','[1,6]','a');")?;
    for bad in ["bad", "done", "scope", "otherkey"] {
        assert!(reset_batch(&mut db, bad).is_err());
    }
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM messages WHERE extracted=2 AND id IN (1,2)",
            [],
            |r| r.get::<_, i64>(0)
        )?,
        2
    );
    assert_eq!(reset_batch(&mut db, "ok")?, 2);
    assert!(reset_batch(&mut db, "ok").is_err());
    assert_eq!(
        db.query_row("SELECT count(*) FROM extract_dead_letters", [], |r| r
            .get::<_, i64>(0))?,
        4
    );
    Ok(())
}

#[test]
fn old_unlinked_flags_exclude_retryable_and_recent_messages() -> Result<()> {
    let db = Connection::open_in_memory()?;
    db.execute_batch("CREATE TABLE messages(id INTEGER PRIMARY KEY,extracted,conv_key,sent_at,batch_key);
        CREATE TABLE extract_dead_letters(conv_key,message_ids);
        INSERT INTO messages VALUES(1,2,'a',1700000000000,NULL),(2,2,'a',1700000000000,NULL),
        (3,2,'a',1799999999999,NULL),(4,2,'a',1700000000000,'b'),(5,2,'a',NULL,NULL);
        INSERT INTO extract_dead_letters VALUES ('a','[2]');PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")?;
    let mut e = json!({"failed":5});
    failure_metadata(&db, &mut e, 1800000000000);
    assert_eq!(e["historical"], 1);
    assert_eq!(e["deadBatches"], 1);
    Ok(())
}
