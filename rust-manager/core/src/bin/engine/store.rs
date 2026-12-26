//! A separate outbox keeps incomplete writes durable. The user's database is
//! never created, upgraded or replaced here. Only compatible schemas are used.
use super::*;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
pub struct Store {
    db: Connection,
    destination: Option<PathBuf>,
    account: String,
}
const SCHEMA:&str="PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
CREATE TABLE IF NOT EXISTS turns(account TEXT, conv TEXT, mid TEXT, user TEXT, body TEXT, epoch INTEGER, owner INTEGER, answer TEXT, recalled INTEGER DEFAULT 0, pending INTEGER, target TEXT, PRIMARY KEY(account,conv,mid));
CREATE INDEX IF NOT EXISTS pending ON turns(pending,account);
CREATE INDEX IF NOT EXISTS history ON turns(account,conv,epoch);";
impl Store {
    fn destination(cfg: &V) -> Result<Option<PathBuf>> {
        let mem = &cfg["socialV2"]["memory"];
        let destination = if mem["ingest"] == true && mem["enabled"] != false {
            let file = mem["dbPath"]
                .as_str()
                .map(str::trim)
                .filter(|x| !x.is_empty())
                .unwrap_or("state/memory.db");
            let path = fs::canonicalize(file).map_err(|_| err("找不到原记忆库，请核对项目路径"))?;
            let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(err)?;
            db.prepare("SELECT conv_key,msg_key,sender_qq,text,sent_at,is_self,is_owner,extracted FROM messages LIMIT 0").map_err(|_|err("旧记忆库结构不兼容，请核对迁移状态"))?;
            db.prepare("SELECT conv_key,last_msg_key,updated_at FROM extract_cursors LIMIT 0")
                .map_err(|_| err("旧记忆库缺少提取进度表"))?;
            Some(path)
        } else {
            None
        };
        Ok(destination)
    }

    // A retired lightweight profile can have unsynced writes. Never copy private
    // history into shared context. Only retry rows already bound to this account
    // and canonical database path. Neither file is created during this probe.
    pub fn resume_pending(path: &Path, cfg: &V, account: &str) -> Result<usize> {
        if account.is_empty() || !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return Ok(0);
        }
        let db =
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(err)?;
        db.busy_timeout(Duration::from_millis(35)).map_err(err)?;
        db.execute_batch("PRAGMA trusted_schema=OFF;")
            .map_err(err)?;
        if !db.query_row("SELECT EXISTS(SELECT 1 FROM turns WHERE pending=1 AND account=?1 AND target IS NOT NULL)",[account],|r|r.get::<_,bool>(0)).map_err(err)?{
            return Ok(0)
        }
        let destination = Self::destination(cfg)?;
        Self {
            db,
            destination,
            account: account.to_owned(),
        }
        .flush()
    }
    pub fn open(cfg: &V) -> Result<Self> {
        let destination = Self::destination(cfg)?;
        let db = Connection::open("state/text-engine.sqlite").map_err(err)?;
        db.execute_batch(SCHEMA).map_err(err)?;
        Ok(Self {
            db,
            destination,
            account: String::new(),
        })
    }
    // Only use the bundled worker for current schemas, never upgrade 1.x
    // databases behind the user's back. A busy/read-only store stays pending.
    pub fn due(&self, cfg: &V) -> bool {
        let mem = &cfg["socialV2"]["memory"];
        if mem["extract"] != true || self.account.is_empty() {
            return false;
        }
        let Some(path) = &self.destination else {
            return false;
        };
        Self::extraction_due(path, mem)
    }
    pub fn extraction_due(path: &Path, mem: &V) -> bool {
        let Ok(db) = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
            return false;
        };
        let _ = db.busy_timeout(Duration::from_millis(30));
        for sql in [
            "SELECT batch_key,is_owner,msg_key FROM messages",
            "SELECT time_precision FROM events",
            "SELECT applied_ref_id,quality,category,evidence_count FROM memory_candidates",
            "SELECT subject_qq FROM facts",
            "SELECT 1 FROM memory_tokens",
        ] {
            if db.prepare(sql).is_err() {
                return false;
            }
        }
        let row: rusqlite::Result<(u64, Option<i64>)> = db.query_row(
            "SELECT COUNT(*),MIN(sent_at) FROM messages WHERE extracted=0",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        );
        row.is_ok_and(|(n, old)| {
            n > 0
                && (n >= mem["minBatchSize"].as_u64().unwrap_or(8).max(1)
                    || now().saturating_sub(old.unwrap_or_else(now))
                        >= mem["maxWaitMinutes"]
                            .as_i64()
                            .unwrap_or(120)
                            .clamp(1, 10080)
                            * 60000)
        })
    }
    pub fn login(&mut self, who: &str) {
        self.account = who.into();
    }
    pub fn accept(&self, m: &Inbound) -> Result<bool> {
        let tool = m.body.starts_with('/');
        let dst = self
            .destination
            .as_ref()
            .filter(|_| !tool)
            .map(|p| p.to_string_lossy().into_owned());
        let inserted=self.db.execute("INSERT INTO turns(account,conv,mid,user,body,epoch,owner,pending,target) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account,conv,mid) DO NOTHING",params![self.account,m.conv,m.key,m.user,if tool {""}else{m.body.as_str()},m.time,m.owner,dst.is_some(),dst]).map_err(err)?;
        Ok(inserted == 1)
    }
    // Persistent quotas are scoped to this login. Reconnecting cannot reset them.
    pub fn reserve_tool(&self, kind: &str, cfg: &V) -> Result<bool> {
        let voice = &cfg["socialV2"]["voice"];
        let (minute, hour) = if kind == "cover" {
            (
                voice["maxPerMinute"].as_u64().unwrap_or(2).min(2),
                voice["maxPerHour"].as_u64().unwrap_or(10).min(10),
            )
        } else {
            (1, 6)
        };
        let t = now();
        let tx = self.db.unchecked_transaction().map_err(err)?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS tool_calls(account TEXT,kind TEXT,stamp INTEGER)",
        )
        .map_err(err)?;
        tx.execute("DELETE FROM tool_calls WHERE stamp<?", [t - 3600000])
            .map_err(err)?;
        let (a,b):(u64,u64)=tx.query_row("SELECT COUNT(*),COUNT(CASE WHEN stamp>? THEN 1 END) FROM tool_calls WHERE account=? AND kind=?",params![t-60000,self.account,kind],|r|Ok((r.get(0)?,r.get(1)?))).map_err(err)?;
        if a >= hour || b >= minute {
            return Ok(false);
        }
        tx.execute(
            "INSERT INTO tool_calls VALUES(?,?,?)",
            params![self.account, kind, t],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(true)
    }
    pub fn pending(&self) -> i64 {
        self.db
            .query_row("SELECT count(*) FROM turns WHERE pending=1", [], |r| {
                r.get(0)
            })
            .unwrap_or(-1)
    }
    pub fn flush(&self) -> Result<usize> {
        let Some(ref path) = self.destination else {
            return Ok(0);
        };
        if self.account.is_empty() || self.pending() == 0 {
            return Ok(0);
        }
        let mut query=self.db.prepare("SELECT rowid,conv,mid,user,body,epoch,owner FROM turns WHERE account=? AND pending=1 AND target=? ORDER BY rowid LIMIT 64").map_err(err)?;
        let rows = query
            .query_map(
                params![self.account, path.to_string_lossy().as_ref()],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, bool>(6)?,
                    ))
                },
            )
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?;
        if rows.is_empty() {
            return Ok(0);
        }
        let mut db =
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(err)?;
        db.busy_timeout(Duration::from_millis(35)).map_err(err)?;
        let tx = db.transaction().map_err(err)?;
        for (_, conv, key, user, text, sent, owner) in &rows {
            let n=tx.execute("INSERT INTO messages(conv_key,msg_key,sender_qq,text,sent_at,is_self,is_owner,extracted) VALUES(?,?,?,?,?,0,?,0) ON CONFLICT(conv_key,msg_key) DO NOTHING",params![conv,key,user,text,sent,owner]).map_err(err)?;
            if n > 0 {
                tx.execute("INSERT INTO extract_cursors(conv_key,last_msg_key,updated_at) VALUES(?,?,?) ON CONFLICT(conv_key) DO UPDATE SET last_msg_key=excluded.last_msg_key,updated_at=excluded.updated_at WHERE COALESCE(updated_at,0)<=excluded.updated_at",params![conv,key,sent]).map_err(err)?;
            }
        }
        tx.commit().map_err(err)?;
        let tx = self.db.unchecked_transaction().map_err(err)?;
        for row in &rows {
            tx.execute(
                "UPDATE turns SET pending=0,target=NULL WHERE rowid=?",
                [row.0],
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)?;
        Ok(rows.len())
    }
    // Fetch only approved facts stated by the same private correspondent.
    // No group context, unrelated conversations, archived facts or candidates.
    pub fn facts(&self, m: &Inbound, cfg: &V) -> Vec<String> {
        let mem = &cfg["socialV2"]["memory"];
        if m.group
            || mem["retrieval"] != true
            || mem["observeOnly"] != false
            || mem["enabled"] == false
        {
            return vec![];
        }
        let Some(path) = &self.destination else {
            return vec![];
        };
        let Ok(db) = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
            return vec![];
        };
        let _ = db.busy_timeout(Duration::from_millis(15));
        let Ok(mut q)=db.prepare("SELECT attr,value FROM facts WHERE subject_qq=?1 AND source_conv=?2 AND status='active' AND visibility='private' AND scope IN ('private',?2) AND (valid_to IS NULL OR valid_to>?3) AND (valid_from IS NULL OR valid_from<=?3) AND confidence>=0.8 ORDER BY updated_at DESC LIMIT 8") else{return vec![]};
        let Ok(rows) = q.query_map(params![m.user, m.conv, now()], |row| {
            Ok(
                format!("{} {}", row.get::<_, String>(0)?, row.get::<_, String>(1)?)
                    .chars()
                    .take(128)
                    .collect::<String>(),
            )
        }) else {
            return vec![];
        };
        rows.flatten().collect()
    }
    pub fn history(&self, m: &Inbound, limit: i64) -> Result<Vec<V>> {
        let mut query=self.db.prepare("SELECT body,answer FROM turns WHERE account=? AND conv=? AND recalled=0 AND body <> '' AND answer IS NOT NULL ORDER BY rowid DESC LIMIT ?").map_err(err)?;
        let rows = query
            .query_map(params![self.account, m.conv, limit.clamp(0, 30)], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?;
        let mut out = vec![];
        for (b, a) in rows.iter().rev() {
            out.push(json!({"role":"user","content":b}));
            out.push(json!({"role":"assistant","content":a}));
        }
        Ok(out)
    }
    pub fn answer(&self, m: &Inbound, reply: &str) -> Result<()> {
        self.db
            .execute(
                "UPDATE turns SET answer=? WHERE account=? AND conv=? AND mid=? AND recalled=0",
                params![reply, self.account, m.conv, m.key],
            )
            .map_err(err)?;
        Ok(())
    }
    pub fn recall(&self, conv: &str, mid: &str) -> Result<()> {
        self.db.execute("UPDATE turns SET recalled=1,answer=NULL,body='',pending=0 WHERE account=? AND conv=? AND mid=?",params![self.account,conv,mid]).map_err(err)?;
        Ok(())
    }
    pub fn active(&self, m: &Inbound) -> bool {
        self.db
            .query_row(
                "SELECT recalled FROM turns WHERE account=? AND conv=? AND mid=?",
                params![self.account, m.conv, m.key],
                |r| r.get::<_, bool>(0),
            )
            .optional()
            .ok()
            .flatten()
            == Some(false)
    }
    pub fn trim(&self) {
        let _=self.db.execute("DELETE FROM turns WHERE rowid IN (SELECT rowid FROM turns WHERE pending=0 AND epoch<? LIMIT 500)",[now()-30*86400000_i64]);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resume_preserves_unrelated_accounts_targets_and_history() {
        let dir = std::env::temp_dir().join(format!("df-legacy-{}-{}", std::process::id(), now()));
        fs::create_dir(&dir).unwrap();
        let dest = dir.join("original.db");
        let queue = dir.join("text-engine.sqlite");
        let mut cfg = json!({"socialV2":{"memory":{"dbPath":dest,"ingest":true,"enabled":true}}});
        assert_eq!(Store::resume_pending(&queue, &cfg, "12").unwrap(), 0);
        assert!(!dest.exists() && !queue.exists());
        let db = Connection::open(&dest).unwrap();
        db.execute_batch(include_str!("memory.sql")).unwrap();
        let q = Connection::open(&queue).unwrap();
        q.execute_batch(SCHEMA).unwrap();
        for (account, key, target, pending) in [
            ("12", "mid:1", dest.canonicalize().unwrap(), 1),
            ("23", "mid:2", dest.canonicalize().unwrap(), 1),
            ("12", "mid:3", dir.join("other.db"), 1),
            ("12", "mid:4", dest.canonicalize().unwrap(), 0),
        ] {
            q.execute("INSERT INTO turns VALUES(?,'private:45',?,'45','历史消息',1798176899204,0,'原回复',0,?,?)",params![account,key,pending,target.to_string_lossy()]).unwrap();
        }
        cfg["socialV2"]["memory"]["ingest"] = json!(false);
        assert_eq!(Store::resume_pending(&queue, &cfg, "12").unwrap(), 0);
        cfg["socialV2"]["memory"]["ingest"] = json!(true);
        assert_eq!(Store::resume_pending(&queue, &cfg, "").unwrap(), 0);
        assert_eq!(Store::resume_pending(&queue, &cfg, "12").unwrap(), 1);
        assert_eq!(Store::resume_pending(&queue, &cfg, "12").unwrap(), 0);
        assert_eq!(
            db.query_row("SELECT group_concat(msg_key) FROM messages", [], |r| r
                .get::<_, String>(
                0
            ))
            .unwrap(),
            "mid:1"
        );
        assert_eq!(
            q.query_row("SELECT COUNT(answer),SUM(pending) FROM turns", [], |r| Ok(
                (r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)
            ))
            .unwrap(),
            (4, 2)
        );
        drop(q);
        drop(db);
        fs::remove_file(queue).unwrap();
        fs::remove_file(dest).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn offline_retry_is_idempotent() {
        let p = std::env::temp_dir().join(format!("df-msg-{}-{}.db", std::process::id(), now()));
        let db = Connection::open(&p).unwrap();
        db.execute_batch("CREATE TABLE messages(conv_key,msg_key,sender_qq,text,sent_at,is_self,is_owner,extracted,UNIQUE(conv_key,msg_key));CREATE TABLE extract_cursors(conv_key PRIMARY KEY,last_msg_key,updated_at);BEGIN IMMEDIATE;").unwrap();
        let queue = Connection::open_in_memory().unwrap();
        queue.execute_batch(SCHEMA).unwrap();
        let mut store = Store {
            db: queue,
            destination: Some(p.clone()),
            account: "10".into(),
        };
        let m = Inbound {
            conv: "private:21".into(),
            key: "mid:42".into(),
            user: "21".into(),
            group: false,
            dest: 21,
            body: "你好".into(),
            time: 1798176899204,
            owner: true,
        };
        assert!(store.accept(&m).unwrap());
        assert!(!store.accept(&m).unwrap());
        assert!(store.flush().is_err());
        assert_eq!(store.pending(), 1);
        db.execute_batch("ROLLBACK").unwrap();
        assert_eq!(store.flush().unwrap(), 1);
        store
            .db
            .execute_batch("UPDATE turns SET pending=1")
            .unwrap();
        store
            .db
            .execute("UPDATE turns SET target=?", [p.to_string_lossy().as_ref()])
            .unwrap();
        store.flush().unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM messages", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        db.execute_batch("CREATE TABLE facts(attr,value,subject_qq,source_conv,status,visibility,scope,valid_to,valid_from,confidence,updated_at);
        INSERT INTO facts VALUES ('a','x','21','private:21','active','private','private',NULL,NULL,1,10),
        ('b','y','21','group:9','active','private','private',NULL,NULL,1,10),
        ('c','z','21','private:21','retracted','private','private',NULL,NULL,1,10);").unwrap();
        assert!(store.facts(&m, &V::Null).is_empty());
        let cfg = json!({"socialV2":{"memory":{"retrieval":true,"observeOnly":false}}});
        assert_eq!(store.facts(&m, &cfg), vec!["a x"]);
        store.answer(&m, "你好").unwrap();
        assert_eq!(store.history(&m, 10).unwrap().len(), 2);
        store.login("11");
        assert!(store.history(&m, 10).unwrap().is_empty());
        store.login("10");
        store.recall(&m.conv, &m.key).unwrap();
        assert!(!store.active(&m));
        drop(db);
        fs::remove_file(p).unwrap();
    }
}
