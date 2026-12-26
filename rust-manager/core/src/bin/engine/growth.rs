//! Growth evaluation uses the existing database and version history. Never initialize
//! a new profile from a read path; unsupported schemas go to the compatibility hook.
use super::*;
use regex::Regex;
use rusqlite::{
    params, Connection, OpenFlags, OptionalExtension, Result as Sql, TransactionBehavior,
};
use sha1::{Digest, Sha1};
use std::sync::LazyLock;
const DAY: i64 = 86_400_000;
fn db(c: &V) -> Sql<Connection> {
    let root = &c["socialV2"]["growth"]["dbPath"];
    let path = root
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("state/memory.db");
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::from_millis(45))?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA cache_size=-512;")?;
    Ok(db)
}
fn digest(s: String) -> String {
    format!("{:x}", Sha1::digest(s.as_bytes()))[..20].to_owned()
}
fn clip(s: &str, n: usize) -> String {
    String::from_utf16_lossy(&s.encode_utf16().take(n).collect::<Vec<_>>())
}
fn number(c: &V, k: &str, default: f64) -> f64 {
    c[k].as_f64()
        .or_else(|| c[k].as_str()?.parse().ok())
        .filter(|n| n.is_finite() && *n > 0.)
        .unwrap_or(default)
}
pub(super) fn evaluate(c: &V) -> Sql<usize> {
    let mut conn = db(c)?;
    run(&mut conn, &c["socialV2"]["growth"], now())
}
fn run(conn: &mut Connection, c: &V, at: i64) -> Sql<usize> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut changes = 0;
    let threshold = number(c, "minEvidence", 5.);
    let min_days = number(c, "minDistinctDays", 2.);
    let mut q=tx.prepare("SELECT t.trait_key,t.name,t.strength,t.category,count(e.id),count(distinct e.day),
 (max(e.created_at)-min(e.created_at))/86400000.0,max(e.id),sum(e.id>coalesce(t.evidence_cursor,0))
 FROM traits t JOIN trait_evidence e ON e.trait_key=t.trait_key WHERE t.status IN ('active','candidate')
 AND NOT EXISTS (SELECT 1 FROM growth_candidates g WHERE g.trait_key=t.trait_key AND g.status='pending' AND g.kind='strengthen' AND g.reconcile_state='current') GROUP BY t.id")?;
    let rows = q
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, f64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, f64>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, i64>(8)?,
            ))
        })?
        .collect::<Sql<Vec<_>>>()?;
    drop(q);
    for (key, name, before, cat, count, days, span, cursor, fresh) in rows {
        if (count as f64) < threshold
            || (days as f64) < min_days
            || span < number(c, "minSpanDays", 2.)
            || fresh == 0
        {
            continue;
        }
        let after =
            (before + number(c, "maxAutoDelta", 0.1).min(0.02 * fresh as f64)).clamp(0., 1.);
        if (after - before).abs() < 0.005 {
            continue;
        }
        let reason = format!("证据 {count} 条 / {days} 天 / 跨度 {span:.1} 天");
        tx.execute("INSERT INTO growth_candidates(trait_key,kind,before_strength,proposed_strength,delta,evidence_count,distinct_days,span_days,basis_cursor,reason,status,created_at)
   VALUES(?1,'strengthen',?2,?3,?3-?2,?4,?5,?6,?7,?8,'pending',?9)",params![key,before,after,count,days,span,cursor,reason,at])?;
        changes += 1;
        if c["autoApplyExpression"] == false
            || !matches!(cat.as_str(), "expression" | "interest" | "habit")
        {
            continue;
        }
        let id = tx.last_insert_rowid();
        if tx.execute("UPDATE growth_candidates SET status='applied',applied_at=?1,reviewed_at=?1,reconcile_state='applied',stale_reason=NULL WHERE id=?2 AND reconcile_state='current' AND basis_cursor=?3",params![at,id,cursor])?!=1{return Err(rusqlite::Error::InvalidQuery)}
        tx.execute(
            "UPDATE traits SET strength=?,evidence_cursor=?,updated_at=? WHERE trait_key=?",
            params![after, cursor, at, key],
        )?;
        tx.execute("INSERT INTO growth_reconcile(candidate_id,trait_key,state,snapshot_evidence_count,current_evidence_count,consumed_total,unconsumed_total,ambiguous_total,note,created_at,updated_at) VALUES(?1,?2,'applied',?3,?3,?3,0,0,'应用完成',?4,?4)",params![id,key,count,at])?;
        let ids:String=tx.query_row("SELECT json_group_array(id) FROM (SELECT id FROM trait_evidence WHERE trait_key=? ORDER BY id DESC LIMIT 20)",[&key],|r|r.get(0))?;
        tx.execute("INSERT INTO trait_versions(trait_key,before_strength,after_strength,reason,evidence_ids,source,at) VALUES(?,?,?,?,?,'auto',?)",params![key,before,after,reason,ids,at])?;
        tx.execute("INSERT INTO growth_journal(at,kind,summary,detail,trait_key,before_state,after_state,evidence_ids,confidence,verified,source) VALUES(?,'trait_shift',?,?,?,?,?,?,0.6,0,'auto')",params![at,format!("{name} 略有增强"),format!("强度 {before:.2} → {after:.2}（{reason}）"),key,format!("{before:.2}"),format!("{after:.2}"),ids])?;
    }
    changes += form(&tx, at)?;
    changes += review(&tx, at, threshold, min_days)?;
    let mut q=tx.prepare("SELECT trait_key,strength,last_evidence_at,evidence_count FROM traits WHERE status='active' AND last_evidence_at IS NOT NULL")?;
    let rows = q
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, f64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
            ))
        })?
        .collect::<Sql<Vec<_>>>()?;
    drop(q);
    for (key, before, last, count) in rows {
        let idle = at.saturating_sub(last) as f64 / DAY as f64;
        let (mut grace, rate) = if before >= 0.6 {
            (30., 0.004)
        } else if before >= 0.35 {
            (14., 0.01)
        } else {
            (7., 0.02)
        };
        if count >= 20 && before >= 0.5 {
            grace += 15.
        }
        if idle < grace {
            continue;
        }
        let after = (before - rate * (idle - grace + 1.).min(60.)).max(0.15);
        if (after - before).abs() < 0.004 {
            continue;
        }
        tx.execute(
            "UPDATE traits SET strength=?,updated_at=? WHERE trait_key=?",
            params![after, at, key],
        )?;
        tx.execute("INSERT INTO trait_versions(trait_key,before_strength,after_strength,reason,source,at) VALUES(?,?,?,?,'decay',?)",params![key,before,after,format!("闲置 {idle:.0} 天（宽限 {grace} 天）自然回落"),at])?;
        changes += 1;
    }
    tx.commit()?;
    Ok(changes)
}
fn form(tx: &Connection, at: i64) -> Sql<usize> {
    let mut changes = 0;
    let mut q=tx.prepare("SELECT topic,sum(kind='participate') b,0.5*sum(kind='explore') e,count(distinct date(at/1000,'unixepoch')) d FROM interest_signals WHERE topic IS NOT NULL GROUP BY topic HAVING b>=2 AND b+e>=3 AND d>=2 AND b+e>sum(kind='dislike')")?;
    for row in q.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, f64>(2)?,
            r.get::<_, i64>(3)?,
        ))
    })? {
        let (topic, b, e, d) = row?;
        let key = clip(&format!("interest:{topic}"), 40);
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM traits WHERE trait_key=?)",
            [&key],
            |r| r.get::<_, bool>(0),
        )? {
            continue;
        }
        tx.execute("INSERT INTO traits(trait_key,name,category,description,strength,initial_strength,confidence,created_at,updated_at) VALUES(?1,?2,'interest',?3,0.35,0.35,0.55,?4,?4)",params![key,format!("喜欢{topic}"),format!("来自 {b} 次实际参与 + {e} 分探索，跨 {d} 天"),at])?;
        let mut ids = Vec::new();
        let mut stmt=tx.prepare("SELECT id,kind,conv_key,coalesce(note,''),at FROM interest_signals WHERE topic=? AND kind IN ('participate','explore') ORDER BY id DESC LIMIT 20")?;
        let mut signals = stmt.query([&topic])?;
        while let Some(r) = signals.next()? {
            let id: i64 = r.get(0)?;
            let kind: String = r.get(1)?;
            let conv: Option<String> = r.get(2)?;
            let note: String = r.get(3)?;
            let stamp: i64 = r.get(4)?;
            let (source, weight) = if kind == "participate" {
                ("behavior", 1.)
            } else {
                ("explore", 0.5)
            };
            if tx.execute("INSERT OR IGNORE INTO trait_evidence(trait_key,kind,day,weight,evidence_key,conv_key,note,created_at,source) VALUES(?1,?2,date(?7/1000,'unixepoch'),?3,?4,?5,?6,?7,?8)",params![key,kind,weight,digest(format!("ev|{key}|{id}")),conv,clip(&format!("{topic} {note}"),60),stamp,source])?==1{ids.push(tx.last_insert_rowid())}
        }
        tx.execute("UPDATE traits SET (evidence_count,distinct_days,first_evidence_at,last_evidence_at,evidence_cursor)=(SELECT count(*),count(distinct day),min(created_at),max(created_at),coalesce(max(id),0) FROM trait_evidence WHERE trait_key=?1) WHERE trait_key=?1",[&key])?;
        let detail = format!("实际参与 {b} 次、探索 {e} 分、跨 {d} 天");
        let ids = json!(ids).to_string();
        tx.execute("INSERT INTO trait_versions(trait_key,before_strength,after_strength,reason,evidence_ids,source,at) VALUES(?,0,0.35,?,?,'system',?)",params![key,format!("兴趣形成：{detail}"),ids,at])?;
        tx.execute("INSERT INTO growth_journal(at,kind,summary,detail,trait_key,before_state,after_state,evidence_ids,confidence,verified,source) VALUES(?,'interest_formed',?,?,?,'0.00','0.35',?,0.55,1,'system')",params![at,format!("开始喜欢{topic}"),detail,key,ids])?;
        changes += 1;
    }
    Ok(changes)
}

fn review(tx: &Connection, at: i64, min: f64, days: f64) -> Sql<usize> {
    static READ: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new("(?i)bili_hot|bili_search|bili_video_info|bili_comments|bili_danmaku|bili_subtitle|qzone_feeds|qzone_detail|android_status|android_screenshot|android_ui|android_capture_share").unwrap()
    });
    let mut changes = 0;
    let mut q = tx.prepare("SELECT trait_key,name,strength FROM traits WHERE status='rejected'")?;
    for row in q.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, f64>(2)?,
        ))
    })? {
        let (key, name, before) = row?;
        if tx.query_row("SELECT EXISTS(SELECT 1 FROM growth_candidates WHERE trait_key=? AND kind='review' AND status='pending')",[&key],|r|r.get::<_,bool>(0))?{continue}
        let mut ev=tx.prepare("SELECT id,day,coalesce(note,''),created_at FROM trait_evidence WHERE trait_key=?1 AND kind='behavior' AND source='behavior' AND created_at>max(coalesce((SELECT max(at) FROM trait_versions WHERE source='correction' AND trait_key=?1),0),coalesce((SELECT max(reviewed_at) FROM growth_candidates WHERE kind='review' AND status='rejected' AND trait_key=?1),0)) ORDER BY id")?;
        let mut rows = ev.query([&key])?;
        let mut ids = vec![];
        let mut dates = std::collections::HashSet::new();
        let (mut first, mut last) = (i64::MAX, 0);
        while let Some(r) = rows.next()? {
            if READ.is_match(&r.get::<_, String>(2)?) {
                continue;
            }
            let t: i64 = r.get(3)?;
            first = first.min(t);
            last = last.max(t);
            dates.insert(r.get::<_, String>(1)?);
            ids.push(r.get::<_, i64>(0)?);
        }
        let (n, d) = (ids.len(), dates.len());
        if (n as f64) < min || (d as f64) < days {
            continue;
        }
        let reason = format!(
            "被否决兴趣的新证据复核：纠错后真实参与 {n} 条 / {d} 天（不含只读探索与历史证据）"
        );
        tx.execute("INSERT INTO growth_candidates(trait_key,kind,before_strength,proposed_strength,delta,evidence_count,distinct_days,span_days,reason,status,created_at) VALUES(?1,'review',?2,0.35,0.35-?2,?3,?4,?5,?6,'pending',?7)",params![key,before,n,d,(last-first) as f64/DAY as f64,reason,at])?;
        tx.execute("INSERT INTO growth_journal(at,kind,summary,detail,trait_key,evidence_ids,confidence,verified,source) VALUES(?,'review_requested',?,?,?,?,0.5,0,'system')",params![at,format!("{name} 出现新的真实证据"),reason,key,json!(ids).to_string()])?;
        changes += 1;
    }
    Ok(changes)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("growth_test.sql")).unwrap();
        db.execute_batch("INSERT INTO traits(trait_key,name,category,status,created_at,updated_at) VALUES('p','p','personality','active',1,1),('a','a','habit','active',1,1),('r','r','interest','rejected',1,1);").unwrap();
        for i in 1..=5 {
            db.execute("INSERT INTO trait_evidence(trait_key,kind,source,day,created_at) SELECT trait_key,'behavior','behavior',?1,?1*86400000 FROM traits",[i]).unwrap();
            db.execute("INSERT INTO interest_signals(at,topic,kind,signal_key,created_at,conv_key) VALUES(?1*86400000,'测试','participate',?1,?1,'group:1')",[i]).unwrap();
        }
        db
    }
    #[test]
    fn evidence_is_consumed_once() {
        let mut db = fixture();
        assert_eq!(run(&mut db, &json!({}), 6 * DAY).unwrap(), 4);
        assert_eq!(run(&mut db, &json!({}), 6 * DAY).unwrap(), 0);
        for (key, status) in [("p", "pending"), ("a", "applied"), ("r", "pending")] {
            assert_eq!(
                db.query_row(
                    "SELECT status FROM growth_candidates WHERE trait_key=?",
                    [key],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                status
            );
        }
        assert_eq!(db.query_row("SELECT count(*) FROM trait_evidence WHERE trait_key='interest:测试' AND conv_key='group:1'",[],|r|r.get::<_,usize>(0)).unwrap(),5);
    }
    #[test]
    fn no_partial_growth_on_failed_journal() {
        let mut db = fixture();
        db.execute_batch("DROP TABLE growth_journal").unwrap();
        assert!(run(&mut db, &json!({}), 6 * DAY).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM growth_candidates", [], |r| r
                .get::<_, usize>(0))
                .unwrap(),
            0
        );
    }
}

// Shared with the original hook. Returning false lets the existing hook handle
// unknown schemas and directives whose intent must remain in the tool session.
pub(super) fn note(cfg: &V, key: &str, user: &str, body: &str, at: i64) -> bool {
    let text = clip(body, 300);
    let sig = shared::interest(text.clone());
    if sig["kind"] == "instruction" {
        return false;
    }
    db(cfg)
        .and_then(|mut db| interaction(&mut db, key, user, &text, at, &sig))
        .is_ok()
}
fn interaction(
    db: &mut Connection,
    key: &str,
    user: &str,
    text: &str,
    at: i64,
    sig: &V,
) -> Sql<()> {
    static TOPICS: LazyLock<[(Regex, &str, &str); 6]> = LazyLock::new(|| {
        [
            ("消消乐|游戏|关卡|攻略", "playful", "消消乐"),
            ("B站|哔哩|视频|直播|唱歌|音乐|歌单", "curious", "B站"),
            ("token|白饭|省钱|省点|偷懒|摸鱼", "lazy", "token/白饭"),
            ("撒娇|摸头|可爱|嘿嘿", "cute", "撒娇"),
            ("哼|才不是|随便你|傲娇", "tsundere", "傲娇"),
            ("毒舌|吐槽|就这", "sharp", "吐槽"),
        ]
        .map(|(r, k, t)| (Regex::new(r).unwrap(), k, t))
    });
    static REL: LazyLock<[(Regex, &str); 9]> = LazyLock::new(|| {
        [
            ("消消乐|游戏|关卡|过关|闯关", "游戏"),
            ("B站|哔哩|视频|直播|唱歌|听歌|音乐|歌单", "视频/唱歌"),
            ("吃饭|白饭|好吃|外卖|夜宵|奶茶|火锅", "吃饭"),
            ("上班|加班|工作|通勤|下班|开会", "上班"),
            ("睡觉|熬夜|失眠|困|早起", "睡觉"),
            ("猫|狗|宠物|仓鼠|兔子", "宠物"),
            ("天气|下雨|降温|好热|下雪|台风", "天气"),
            ("考试|学习|作业|上课|复习|论文", "学习"),
            ("出门|逛街|旅行|旅游|看电影|玩去", "出门玩"),
        ]
        .map(|(r, t)| (Regex::new(r).unwrap(), t))
    });
    let hit = TOPICS.iter().find(|x| x.0.is_match(text));
    let mut topics = REL
        .iter()
        .filter(|x| x.0.is_match(text))
        .take(3)
        .map(|x| x.1)
        .collect::<Vec<_>>();
    if let Some((_, _, t)) = hit {
        if !topics.contains(t) {
            topics.push(*t)
        }
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for topic in &topics {
        tx.execute("INSERT INTO relationship_topics(qq,conv_key,topic,mentions,first_at,last_at) VALUES(?1,?2,?3,1,?4,?4) ON CONFLICT(qq,conv_key,topic) DO UPDATE SET mentions=mentions+1,last_at=excluded.last_at",params![user,key,topic,at])?;
    }
    let old=tx.query_row("SELECT familiarity,shared_topics,coalesce(last_interaction,0) FROM relationships WHERE qq=? AND conv_key=?",[user,key],|r|Ok((r.get::<_,f64>(0)?,r.get::<_,String>(1)?,r.get::<_,i64>(2)?))).optional()?;
    let (score, mut shared) = if let Some((v, s, last)) = old {
        (
            (v + if last / DAY == at / DAY { 0. } else { 0.02 }).clamp(0., 0.95),
            serde_json::from_str::<Vec<String>>(&s).map_err(|_| rusqlite::Error::InvalidQuery)?,
        )
    } else {
        (0.15, vec![])
    };
    if !topics.is_empty() {
        let mut q=tx.prepare("SELECT topic FROM relationship_topics WHERE qq=? AND conv_key=? AND mentions>=2 ORDER BY mentions DESC,last_at DESC LIMIT 8")?;
        for t in q.query_map([user, key], |r| r.get::<_, String>(0))? {
            let t = t?;
            if !shared.contains(&t) {
                shared.push(t)
            }
        }
    }
    let list = json!(&shared[shared.len().saturating_sub(8)..]).to_string();
    tx.execute("INSERT INTO relationships(qq,conv_key,familiarity,shared_topics,interactions,last_interaction,updated_at) VALUES(?1,?2,?3,?4,1,?5,?5) ON CONFLICT(qq,conv_key) DO UPDATE SET familiarity=excluded.familiarity,shared_topics=excluded.shared_topics,interactions=interactions+1,last_interaction=excluded.last_interaction,updated_at=excluded.updated_at",params![user,key,score,list,at])?;
    for (words, label, intensity, ttl) in [
        ("真棒|厉害|可爱|喜欢你|谢谢|辛苦了|做得好", "开心", 0.35, 20),
        ("生气|烦|滚|闭嘴|没用|笨|讨厌", "有点闷", 0.3, 15),
    ] {
        if words.split('|').any(|w| text.contains(w)) {
            tx.execute("INSERT INTO affect(conv_key,label,intensity,updated_at,expires_at) VALUES(?,?,?,?,?) ON CONFLICT(conv_key) DO UPDATE SET label=excluded.label,intensity=excluded.intensity,updated_at=excluded.updated_at,expires_at=excluded.expires_at",params![key,label,intensity,at,at+ttl*60_000])?;
            break;
        }
    }
    if let Some((_, k, topic)) = hit.filter(|_| text.encode_utf16().count() >= 6) {
        let kind = scalar(&sig["kind"]);
        let day: String = tx.query_row("SELECT date(?/1000,'unixepoch')", [at], |r| r.get(0))?;
        let hash = digest(format!("sig|{topic}|{kind}|{key}|{day}|{}", clip(text, 40)));
        tx.execute("INSERT OR IGNORE INTO interest_signals(at,topic,kind,source,conv_key,qq,weight,signal_key,note,created_at) VALUES(?1,?2,?3,'chat',?4,?5,?6,?7,?8,?1)",params![at,topic,kind,key,user,sig["weight"].as_f64().unwrap_or(0.),hash,clip(text,120)])?;
        if kind == "explore" {
            let n = clip(text, 60);
            let hash = digest(format!("ev|{k}|{key}|{n}|{day}"));
            if tx.execute("INSERT OR IGNORE INTO trait_evidence(trait_key,kind,day,weight,evidence_key,conv_key,note,created_at,source) VALUES(?,'explore',?,0.5,?,?,?,?,'explore')",params![k,day,hash,key,n,at])?==1{
 tx.execute("UPDATE traits SET (evidence_count,distinct_days,first_evidence_at,last_evidence_at)=(SELECT count(*),count(distinct day),min(created_at),max(created_at) FROM trait_evidence WHERE trait_key=?1),updated_at=?2 WHERE trait_key=?1",params![k,at])?;
 }
        }
    }
    tx.commit()
}
#[test]
fn relationship_caps_and_dedup() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("growth_test.sql")).unwrap();
    let t = "谢谢，游戏攻略真棒";
    let signal = shared::interest(t.into());
    for i in [DAY, DAY + 1, 2 * DAY] {
        interaction(&mut db, "group:5", "8", t, i, &signal).unwrap()
    }
    let (score,n,ev):(f64,i64,i64)=db.query_row("SELECT familiarity,interactions,(SELECT count(*) FROM trait_evidence) FROM relationships",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
    assert!((score - 0.17).abs() < 1e-6);
    assert_eq!((n, ev), (3, 2));
}

pub(super) fn stock(root: &Path, resources: &Path) -> bool {
    ["src/memory/growth.js", "src/memory/growth-hook.js"]
        .iter()
        .all(|rel| {
            let (Ok(local), Ok(base)) = (
                fs::read_to_string(root.join(rel)),
                fs::read_to_string(resources.join("qq-bridge").join(rel)),
            ) else {
                return false;
            };
            local.replace("\r\n", "\n") == base.replace("\r\n", "\n")
        })
}
#[test]
#[ignore = "requires a consistent snapshot, evaluates a disposable copy only"]
fn old_growth_database() {
    let source = PathBuf::from(std::env::var("DF_SNAPSHOT_TEST").unwrap());
    let file = std::env::temp_dir().join(format!("df45-growth-{}.db", nonce().unwrap()));
    fs::copy(&source, &file).unwrap();
    let result = std::panic::catch_unwind(|| {
        let mut db = Connection::open(&file).unwrap();
        let count = |db: &Connection| {
            db.query_row("SELECT count(*) FROM messages", [], |r| {
                r.get::<_, usize>(0)
            })
            .unwrap()
        };
        let before = count(&db);
        run(&mut db, &json!({}), now()).unwrap();
        assert_eq!(count(&db), before);
        assert_eq!(
            db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
    });
    fs::remove_file(file).unwrap();
    result.unwrap();
}
