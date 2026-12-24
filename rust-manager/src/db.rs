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
        out["counts"] = json!({"facts":count("SELECT COUNT(*) FROM facts WHERE status='active'")?,"events":count(event)?,"messages":count("SELECT COUNT(*) FROM messages")?,"pending":count("SELECT COUNT(*) FROM memory_candidates WHERE status='pending'")?,"applied":count("SELECT COUNT(*) FROM memory_candidates WHERE status='applied'")?});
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
