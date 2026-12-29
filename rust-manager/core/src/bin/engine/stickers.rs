//! Only the current owner of social state writes the sticker library.
//! Never fetch remote image URLs or replay a delivery without an acknowledgement.
use super::*;
const FILE_NAME: &str = "state/stickers.json";
fn entries() -> Result<Vec<V>> {
    if !Path::new(FILE_NAME).try_exists().map_err(err)? {
        return Ok(Vec::new());
    }
    if fs::metadata(FILE_NAME).map_err(err)?.len() > 16 * 1024 * 1024 {
        return Err(err("oversize"));
    }
    match read(FILE_NAME)? {
        V::Array(a)
            if a.iter()
                .all(|v| v.is_object() && !scalar(&v["id"]).is_empty()) =>
        {
            Ok(a)
        }
        _ => Err(err("sticker library format")),
    }
}
fn stamp() -> Result<String> {
    rusqlite::Connection::open_in_memory()
        .map_err(err)?
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |r| {
            r.get(0)
        })
        .map_err(err)
}
fn merge(mut old: Vec<V>, items: &[V], limit: usize, time: &str) -> Result<Vec<V>> {
    let mut seen = HashSet::new();
    if items.len() > 500 {
        return Err(err("oversize list"));
    }
    for v in items {
        let id = ["emoji_id", "resId", "id"]
            .iter()
            .map(|k| scalar(&v[*k]).trim().to_owned())
            .find(|v| !v.is_empty())
            .ok_or("sticker id")?;
        if id.len() > 256 || id.chars().any(char::is_control) || !seen.insert(id.clone()) {
            return Err(err("invalid id"));
        }
        let i=old.iter().position(|x|scalar(&x["id"])==id).unwrap_or_else(||{
            old.push(json!({"id":id,"source":"qq","noteScope":"global","localNote":"","tags":[],"usage":"","useCount":0,
            "lastUsedAt":0,"lastContext":"","createdAt":time,"desc":"","md5":"","url":""}));
            old.len()-1
        });
        let e = &mut old[i];
        let res = scalar(&v["resId"]);
        e["resId"] = json!(if res.is_empty() { id } else { res });
        for k in ["url", "md5"] {
            let val = scalar(&v[k]);
            if !val.trim().is_empty() {
                e[k] = json!(if k == "md5" {
                    val.trim().to_ascii_uppercase()
                } else {
                    val.trim().to_owned()
                })
            }
        }
        if let Some(desc) = v["desc"].as_str() {
            let label = desc.split_whitespace().collect::<Vec<_>>().join(" ");
            e["desc"] = json!(label
                .chars()
                .filter(|c| !c.is_control() && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{feff}'))
                .take(200)
                .collect::<String>());
        }
        e["updatedAt"] = json!(time);
    }
    // A truncated page or empty response is never evidence of deletion.
    if !items.is_empty() && items.len() < limit {
        old.retain(|v| v["source"] != "qq" || seen.contains(&scalar(&v["id"])));
    }
    Ok(old)
}
struct Sync {
    account: String,
    echo: String,
    deadline: i64,
    count: usize,
}
struct Pending {
    turn: Turn,
    due: i64,
}
struct Sent {
    account: String,
    key: String,
    id: String,
    deadline: i64,
}
#[derive(Default)]
pub(super) struct Stickers {
    sync: Option<Sync>,
    next: i64,
    recent: HashMap<(String, String), (i64, String)>,
    scheduled: Vec<Pending>,
    sent: HashMap<String, Sent>,
    failures: HashMap<String, (u8, i64)>,
}
impl Stickers {
    pub(super) fn schedule(&mut self, turn: Turn) {
        if self.scheduled.len() < 16 && !self.muted(&turn.key) {
            self.scheduled.push(Pending {
                turn,
                due: now() + 1500 + (chance() * 2200.) as i64,
            });
        }
    }
    fn muted(&self, k: &str) -> bool {
        self.failures
            .get(k)
            .is_some_and(|(n, t)| *n >= 3 && now() - *t < 600000)
    }
    fn failure(&mut self, key: String) {
        let entry = self.failures.entry(key).or_default();
        entry.0 = entry.0.saturating_add(1);
        entry.1 = now();
    }
    pub(super) fn busy(&self) -> bool {
        !self.scheduled.is_empty() || !self.sent.is_empty()
    }
    pub(super) fn offline(&mut self) {
        self.scheduled.clear();
        self.sent.clear();
        self.sync = None;
        self.next = 0;
    }
    pub(super) fn tick(
        &mut self,
        status: &Status,
        out: &mpsc::Sender<V>,
        flights: &HashMap<String, Flight>,
    ) {
        let at = now();
        let me = {
            let s = status.lock().unwrap();
            if s["snowluma"]["accountOnline"] != true {
                return;
            }
            scalar(&s["boundAccount"])
        };
        if self.sync.as_ref().is_some_and(|p| at > p.deadline) {
            self.sync = None;
            self.next = at + 300000
        }
        if self.sync.is_none() && at >= self.next && !me.is_empty() {
            self.next = at + 300000;
            if let Ok(cfg) = read("config.json") {
                let c = &cfg["socialV2"]["sticker"];
                if c["enabled"] != false {
                    let count = c["maxListCount"].as_u64().unwrap_or(100).clamp(1, 500) as usize;
                    if let Ok(echo) = nonce() {
                        if out.try_send(json!({"action":"fetch_custom_face_detail","params":{"count":count},"echo":echo})).is_ok(){
                            self.sync=Some(Sync{account:me.clone(),echo,deadline:at+15000,count});
                        }
                    }
                }
            }
        }
        let expired = self
            .sent
            .iter()
            .filter_map(|(echo, j)| (at >= j.deadline).then_some(echo.clone()))
            .collect::<Vec<_>>();
        for echo in expired {
            if let Some(j) = self.sent.remove(&echo) {
                self.failure(j.key);
                log("表情发送结果未知，不重发");
            }
        }
        for p in std::mem::take(&mut self.scheduled) {
            let t = &p.turn;
            if at > p.due + 5000 || self.muted(&t.key) {
                continue;
            }
            if at < p.due
                || flights.contains_key(&t.key)
                || self.sent.values().any(|s| s.key == t.key)
            {
                self.scheduled.push(p);
                continue;
            }
            if !t.valid(status) || t.cfg["socialV2"]["sticker"]["enabled"] == false {
                continue;
            }
            let previous = self.recent.get(&(t.account.clone(), t.key.clone()));
            if previous.is_some_and(|(when, _)| at - *when < 90_000) {
                continue;
            }
            let Ok(mut pool) = entries() else { continue };
            pool.retain(|x| {
                x["url"].as_str().is_some_and(|u| !u.is_empty())
                    && x["source"] == "qq"
                    && !previous
                        .is_some_and(|(when, id)| at - *when < 600_000 && scalar(&x["id"]) == *id)
            });
            if pool.is_empty() {
                continue;
            }
            let id = scalar(&pool[(chance() * pool.len() as f64) as usize % pool.len()]["id"]);
            let Ok(echo) = nonce() else { continue };
            let mut params = json!({"emoji_id":id});
            params[if t.kind == "group" {
                "group_id"
            } else {
                "user_id"
            }] = json!(t.dest);
            if out
                .try_send(json!({"action":"send_custom_face","params":params,"echo":echo}))
                .is_ok()
            {
                self.sent.insert(
                    echo,
                    Sent {
                        account: t.account.clone(),
                        key: t.key.clone(),
                        id,
                        deadline: at + 12000,
                    },
                );
            }
        }
    }
    pub(super) fn confirm(&mut self, v: &V, status: &Status, writable: bool) -> bool {
        let echo = scalar(&v["echo"]);
        let success = v["status"] == "ok" && v["retcode"] == 0;
        if self.sync.as_ref().is_some_and(|p| p.echo == echo) {
            let p = self.sync.take().unwrap();
            if writable && success && status.lock().unwrap()["boundAccount"] == p.account {
                if let Some(items) = v["data"].as_array() {
                    let result = entries()
                        .and_then(|e| merge(e, items, p.count, &stamp()?))
                        .and_then(|a| save(FILE_NAME, &V::Array(a)));
                    if result.is_ok() {
                        self.next = now() + 1800000;
                        status.lock().unwrap()["stickerSynced"] = json!(items.len());
                    } else {
                        log("表情库格式或同步结果异常，保留原库");
                    }
                }
            }
            return true;
        }
        let Some(j) = self.sent.remove(&echo) else {
            return false;
        };
        if success {
            self.failures.remove(&j.key);
            let at = now();
            self.recent.retain(|_, (t, _)| at - *t < 600_000);
            if self.recent.len() < 256 {
                self.recent
                    .insert((j.account, j.key.clone()), (at, j.id.clone()));
            }
            inc(&mut status.lock().unwrap(), "nativeStickers");
            if writable {
                if let Ok(mut list) = entries() {
                    if let Some(item) = list.iter_mut().find(|v| scalar(&v["id"]) == j.id) {
                        inc(item, "useCount");
                        item["lastUsedAt"] = json!(now());
                        item["lastContext"] = json!("sticker");
                        if let Ok(ts) = stamp() {
                            item["updatedAt"] = json!(ts)
                        }
                        if save(FILE_NAME, &V::Array(list)).is_err() {
                            log("表情已发，统计写入失败")
                        }
                    }
                }
            }
        } else {
            self.failure(j.key)
        }
        true
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserve_notes_and_partial_results() {
        let old = vec![
            json!({"id":"1","noteScope":"group:123","tags":["local"],"source":"qq"}),
            json!({"id":"2","source":"qq"}),
            json!({"id":"3","source":"manual"}),
        ];
        let f = vec![json!({"emoji_id":"1","desc":"a\nb","md5":"aa"})];
        let r = merge(old.clone(), &f, 1, "now").unwrap();
        assert_eq!(r.len(), 3);
        assert_eq!(r[0]["noteScope"], "group:123");
        assert_eq!(r[0]["tags"][0], "local");
        assert_eq!(r[0]["desc"], "a b");
        assert_eq!(merge(old.clone(), &f, 2, "now").unwrap().len(), 2);
        assert!(merge(old.clone(), &[json!({})], 10, "now").is_err());
        assert_eq!(merge(old.clone(), &[], 10, "now").unwrap(), old);
    }
}
