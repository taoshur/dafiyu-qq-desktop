use super::*;
use crate::knowledge::{field, group, norm, relation};
use std::collections::{HashMap, HashSet};

fn similar(x: &str, y: &str) -> bool {
    let grams = |s: &str| -> HashSet<(char, char)> { s.chars().zip(s.chars().skip(1)).collect() };
    if x.chars().count() < 7 || y.chars().count() < 7 {
        return false;
    }
    let a = grams(x);
    let b = grams(y);
    let n = a.intersection(&b).count();
    n >= 5 && 10 * n >= 4 * (a.len() + b.len())
}
fn pairs(rows: &[Value]) -> (Vec<Value>, bool) {
    let mut buckets = HashMap::new();
    let mut pairs = vec![];
    let mut clipped = false;
    for (i, a) in rows.iter().enumerate() {
        let Some(key) = group(a) else { continue };
        let ids: &mut Vec<usize> = buckets.entry(key).or_default();
        for j in ids.iter().rev().take(32) {
            let b = &rows[*j];
            let kind = relation(a, b).or_else(|| {
                similar(&norm(field(a, "value")), &norm(field(b, "value"))).then_some("similar")
            });
            if let Some(kind) = kind {
                pairs.push(json!({"kind":kind,"newer":b,"older":a}));
                if pairs.len() >= 80 {
                    return (pairs, true);
                }
                break;
            }
        }
        clipped |= ids.len() >= 32;
        ids.push(i);
    }
    (pairs, clipped)
}
pub fn inspect(file: &Path) -> Result<Value> {
    ensure!(file.is_file(), "未找到当前记忆库");
    let db = db::open(file)?;
    db.execute_batch("BEGIN")?;
    let health: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    ensure!(health == "ok", "数据库完整性检查未通过，请先保留原文件");
    let has = |t: &str| db.table_exists(None, t).unwrap_or(false);
    let mut result = json!({"healthy":true,"pairs":[],"events":[],"pending":[],"unsupported":[]});
    let queries=[
      ("facts","SELECT id,subject_qq,attr,value,scope,visibility,kind,confidence,source_conv,source_msg_id,created_at,updated_at FROM facts WHERE status='active' AND length(value)<=256 ORDER BY created_at DESC,id DESC LIMIT 1501"),
      ("events","SELECT id,substr(summary,1,150) AS summary,importance,happened_at,scope FROM events WHERE retracted_at IS NULL AND importance>=0.8 ORDER BY importance DESC,happened_at DESC LIMIT 8"),
      ("memory_candidates","SELECT id,subject_qq,attr,substr(value,1,120) AS value,substr(summary,1,120) AS summary,scope,kind,confidence,created_at FROM memory_candidates WHERE status='pending' ORDER BY created_at DESC,id DESC LIMIT 60")
    ];
    for (table, sql) in queries {
        if !has(table) || db.prepare(sql).is_err() {
            result["unsupported"]
                .as_array_mut()
                .unwrap()
                .push(json!(table));
            continue;
        }
        let mut rows = db::rows(&db, sql, &[])?;
        match table {
            "facts" => {
                let more = rows.len() > 1500;
                rows.truncate(1500);
                let (items, cut) = pairs(&rows);
                result["pairs"] = json!(items);
                result["partial"] = json!(cut || more);
                result["scanned"] = json!(rows.len());
            }
            "events" => result["events"] = json!(rows),
            _ => result["pending"] = json!(rows),
        }
    }
    Ok(result)
}
#[test]
fn report_links_only_matching_scopes() {
    let a = json!({"id":2,"attr":"喜好","value":"喜欢草莓","subject_qq":"11","scope":"group:22","visibility":"group","source_conv":"group:22"});
    let mut b = a.clone();
    b["id"] = json!(1);
    b["value"] = json!("不喜欢草莓");
    let mut c = b.clone();
    c["scope"] = json!("group:23");
    let (p, _) = pairs(&[a, b, c]);
    assert_eq!(p.len(), 1);
    assert_eq!(p[0]["kind"], "preference");
    assert!(similar("平时最喜欢喝热咖啡", "平时最喜欢喝热咖啡呀"));
}
