//! Bounded retry ledger for the full bridge. Keep original identifiers; do
//! not acknowledge a sequence collision as a duplicate of a different message.
use super::*;
use rusqlite::{params, Connection, OpenFlags};
use std::path::Path;
fn queue(file: &str) -> Result<Connection> {
    let db = Connection::open(file).map_err(err)?;
    db.busy_timeout(Duration::from_millis(35)).map_err(err)?;
    db.execute_batch("PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS retry(target TEXT NOT NULL,conv TEXT NOT NULL,mid TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(target,conv,mid))").map_err(err)?;
    Ok(db)
}

pub fn retain_message(file: String, target: String, mut data: V) -> Result<bool> {
    let conv = data["conv"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() < 128)
        .ok_or_else(|| err("missing conversation"))?
        .to_owned();
    let mid = data["key"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() < 128)
        .ok_or_else(|| err("missing key"))?
        .to_owned();
    let sent = memory::safe_integer(&data["sent"]).ok_or_else(|| err("invalid time"))?;
    data["sent"] = json!(sent);
    if !data["seq"].is_null() {
        data["seq"] =
            json!(memory::safe_integer(&data["seq"]).ok_or_else(|| err("invalid sequence"))?);
    }
    let raw = data.to_string();
    if !Path::new(&target).is_absolute() || raw.len() > 32768 {
        return Err(err("invalid retry target or record"));
    }
    let db = queue(&file)?;
    let count: i64 = db
        .query_row("SELECT count(*) FROM retry", [], |r| r.get(0))
        .map_err(err)?;
    if count >= 10000 {
        return Err(err("retry limit reached"));
    }
    Ok(db
        .execute(
            "INSERT OR IGNORE INTO retry VALUES(?,?,?,?)",
            params![target, conv, mid, raw],
        )
        .map_err(err)?
        == 1)
}

pub async fn drain_messages(file: String, target: String) -> Result<V> {
    tokio::task::spawn_blocking(move || drain(file, target))
        .await
        .map_err(err)?
}
fn drain(file: String, target: String) -> Result<V> {
    let empty = json!({"pending":0,"restored":0});
    if !Path::new(&file).is_file() {
        return Ok(empty);
    }
    let db = queue(&file)?;
    let mut q = db
        .prepare("SELECT rowid,payload,conv,mid FROM retry WHERE target=? ORDER BY rowid LIMIT 32")
        .map_err(err)?;
    let items = q
        .query_map([&target], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    if items.is_empty() {
        return Ok(empty);
    }
    let mut dest =
        Connection::open_with_flags(&target, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(err)?;
    dest.busy_timeout(Duration::from_millis(60)).map_err(err)?;
    let tx = dest.transaction().map_err(err)?;
    let mut restored = 0;
    let mut done = vec![];
    let mut deferred = vec![];
    for (id, payload, conv, key) in items {
        // A damaged entry must neither be dropped nor starve valid messages behind it.
        let parsed = serde_json::from_str::<V>(&payload).ok();
        let Some((m, sent)) = parsed
            .as_ref()
            .filter(|m| {
                !conv.is_empty()
                    && !key.is_empty()
                    && m["conv"] == conv
                    && m["key"] == key
                    && (m["seq"].is_null() || memory::safe_integer(&m["seq"]).is_some())
            })
            .and_then(|m| memory::safe_integer(&m["sent"]).map(|sent| (m, sent)))
        else {
            deferred.push((id, payload));
            continue;
        };
        let seq = memory::safe_integer(&m["seq"]);
        let insert=tx.execute("INSERT OR IGNORE INTO messages(conv_key,msg_key,seq,sender_qq,sender_name,text,media_note,sent_at,is_self,is_owner,extracted) VALUES(?,?,?,?,?,?,?,?,?,?,0)",params![conv,key,seq,m["qq"].as_str(),m["name"].as_str(),m["text"].as_str(),m["media"].as_str(),sent,m["self"]==true,m["owner"]==true]).map_err(err)?;
        if insert==1{
 tx.execute("INSERT INTO extract_cursors(conv_key,last_msg_key,last_seq,updated_at) VALUES(?,?,?,?) ON CONFLICT(conv_key) DO UPDATE SET last_msg_key=excluded.last_msg_key,last_seq=MAX(COALESCE(last_seq,0),COALESCE(excluded.last_seq,0)),updated_at=excluded.updated_at WHERE COALESCE(updated_at,0)<=excluded.updated_at AND COALESCE(last_seq,0)<=COALESCE(excluded.last_seq,0)",params![conv,key,seq,sent]).map_err(err)?;
 restored+=1;
 }else if !tx.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE conv_key=? AND msg_key=? AND sender_qq IS ? AND sent_at=?)",params![conv,key,m["qq"].as_str(),sent],|r|r.get::<_,bool>(0)).map_err(err)?{deferred.push((id,payload));continue}
        done.push((id, payload))
    }
    tx.commit().map_err(err)?;
    let tx = db.unchecked_transaction().map_err(err)?;
    for (id, payload) in done {
        tx.execute(
            "DELETE FROM retry WHERE rowid=? AND target=? AND payload=?",
            params![id, target, payload],
        )
        .map_err(err)?;
    }
    // Rotate only if another page exists. Never touch message IDs or other targets.
    if !deferred.is_empty()
        && tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM retry WHERE target=? LIMIT 1 OFFSET 32)",
                [&target],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
    {
        for (id, payload) in deferred {
            tx.execute("UPDATE retry SET rowid=(SELECT MAX(rowid)+1 FROM retry) WHERE rowid=? AND target=? AND payload=?",params![id,target,payload]).map_err(err)?;
        }
    }
    tx.commit().map_err(err)?;
    let pending: i64 = db
        .query_row(
            "SELECT count(*) FROM retry WHERE target=?",
            [&target],
            |r| r.get(0),
        )
        .map_err(err)?;
    Ok(json!({"pending":pending,"restored":restored}))
}
