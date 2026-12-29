//! One bounded, read-only poll at a time. The bridge worker receives only
//! new items, never the baseline or the local API credential.
use super::*;
use futures_util::StreamExt;
use std::collections::VecDeque;
use std::sync::LazyLock;
use url::Url;

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(20))
        .pool_max_idle_per_host(1)
        .build()
        .expect("feed client")
});
fn endpoint(cfg: &V) -> Option<Url> {
    let base = cfg["snowluma"]["httpUrl"]
        .as_str()
        .filter(|v| !v.is_empty())
        .unwrap_or("http://127.0.0.1:3000");
    let mut u = Url::parse(base).ok()?;
    if u.scheme() != "http"
        || !matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        || !u.username().is_empty()
        || u.password().is_some()
        || u.path() != "/"
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return None;
    }
    if u.host_str() == Some("localhost") {
        u.set_host(Some("127.0.0.1")).ok()?;
    }
    Some(u)
}
async fn post(cfg: &V, method: &str, body: V) -> Result<V> {
    // Bound both attempts together. Only these two read operations can retry.
    if !matches!(method, "get_qzone_feeds" | "get_qzone_msg_detail") {
        return Err(err("unsupported feed method"));
    }
    tokio::time::timeout(Duration::from_secs(20), async {
        let first = fetch(cfg, method, &body, 12).await;
        if !matches!(first.as_ref().err().map(String::as_str), Some("connection" | "interrupted" | "transient")) {
            return first;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
        fetch(cfg, method, &body, 8).await
    }).await.map_err(|_| err("timeout"))?
}
async fn fetch(cfg: &V, method: &str, body: &V, seconds: u64) -> Result<V> {
    let mut u = endpoint(cfg).ok_or("endpoint")?;
    u.set_path(method);
    let mut req = HTTP.post(u).timeout(Duration::from_secs(seconds)).json(body);
    if let Some(k) = cfg["snowluma"]["accessToken"]
        .as_str()
        .filter(|v| !v.is_empty())
    {
        req = req.bearer_auth(k)
    }
    let response = req
        .send()
        .await
        .map_err(|_| err("connection"))?;
    if !response.status().is_success() {
        return Err(err(if matches!(response.status().as_u16(), 500 | 502 | 503 | 504) { "transient" } else { "http" }));
    }
    let mut stream = response.bytes_stream();
    let mut raw = Vec::new();
    while let Some(part) = stream.next().await {
        let part = part.map_err(|_| err("interrupted"))?;
        if raw.len() + part.len() > 2 * 1024 * 1024 {
            return Err(err("limit"));
        }
        raw.extend_from_slice(&part);
    }
    let v: V = serde_json::from_slice(&raw).map_err(|_| err("json"))?;
    if v["status"] != "ok" || v["retcode"] != 0 {
        return Err(err("gateway"));
    }
    Ok(v["data"].clone())
}
#[derive(Default, Clone)]
pub(super) struct State {
    scope: (String, String),
    seeded: bool,
    posts: VecDeque<String>,
    comments: std::collections::BTreeMap<String, VecDeque<String>>,
    threads: VecDeque<String>,
    next_comments: i64,
}
fn fresh(keys: &mut VecDeque<String>, id: String) -> bool {
    if id.is_empty() || id.len() > 256 || keys.contains(&id) {
        return false;
    }
    keys.push_back(id);
    if keys.len() > 300 {
        keys.pop_front();
    }
    true
}
fn text(v: &V, n: usize) -> String {
    v.as_str().unwrap_or_default().chars().take(n).collect()
}
impl State {
    fn checkpoint(&self, root: &Path) -> Result<std::path::PathBuf> {
        let (me, owner) = &self.scope;
        if [me, owner]
            .iter()
            .any(|k| k.parse::<u64>().unwrap_or(0) == 0 || k.len() > 20)
        {
            return Err(err("scope"));
        }
        Ok(root.join(format!("feed-progress-{me}-{owner}.json")))
    }
    fn load(&mut self, root: &Path) {
        let Ok(file) = self.checkpoint(root) else {
            return;
        };
        if !fs::metadata(&file).is_ok_and(|m| m.len() <= 2_000_000) {
            return;
        }
        let Some(v) = fs::read(file)
            .ok()
            .and_then(|b| serde_json::from_slice::<V>(&b).ok())
        else {
            return;
        };
        if v["schema"] != 1 || v["scope"] != json!(self.scope) {
            return;
        }
        let Ok(posts) = serde_json::from_value::<VecDeque<String>>(v["posts"].clone()) else {
            return;
        };
        let Ok(threads) = serde_json::from_value::<VecDeque<String>>(v["threads"].clone()) else {
            return;
        };
        let Ok(comments) = serde_json::from_value::<
            std::collections::BTreeMap<String, VecDeque<String>>,
        >(v["comments"].clone()) else {
            return;
        };
        if posts.len() > 300
            || threads.len() > 32
            || threads.len() != comments.len()
            || threads
                .iter()
                .any(|k| !comments.get(k).is_some_and(|v| v.len() <= 300))
        {
            return;
        }
        self.posts = posts;
        self.threads = threads;
        self.comments = comments;
        self.seeded = true;
    }
    pub(super) fn save(&self, root: &Path) -> Result<()> {
        let file = self.checkpoint(root)?;
        let tmp = file.with_extension(format!("{}.tmp", nonce()?));
        let value = json!({"schema":1,"scope":self.scope,"posts":self.posts,"threads":self.threads,"comments":self.comments});
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(err)?;
        let result = (|| {
            {
                let mut out = std::io::BufWriter::with_capacity(16384, &mut f);
                serde_json::to_writer(&mut out, &value).map_err(err)?;
                std::io::Write::flush(&mut out).map_err(err)?;
            }
            f.sync_all().map_err(err)?;
            drop(f);
            fs::rename(&tmp, &file).map_err(err)
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result
    }
    fn batch(&mut self, list: &[V]) -> (Vec<V>, Vec<String>) {
        let mut posts = Vec::new();
        let mut own = Vec::new();
        for f in list.iter().take(10) {
            let id = scalar(&f["key"]);
            let who = scalar(&f["uin"]);
            if who.parse::<u64>().unwrap_or(0) == 0
                || id.is_empty()
                || id.len() > 128
                || id.starts_with("advertisement")
            {
                continue;
            }
            if who == self.scope.1 && own.len() < 2 && !own.contains(&id) {
                own.push(id.clone())
            }
            if !fresh(&mut self.posts, id.clone()) || !self.seeded || who == self.scope.0 {
                continue;
            }
            posts.push(json!({"tid":id,"uin":who,"nickname":text(&f["nickname"],128),
              "time":scalar(&f["time"]).parse::<i64>().unwrap_or_default(),"html":text(&f["html"],16384)}));
        }
        self.seeded = true;
        (posts, own)
    }
    fn replies(&mut self, tid: &str, list: &[V], dst: &mut Vec<V>) {
        // Only a successful detail response establishes this post's baseline.
        let seeded = self.comments.contains_key(tid);
        self.threads.retain(|id| id != tid);
        self.threads.push_back(tid.to_owned());
        if self.threads.len() > 32 {
            if let Some(old) = self.threads.pop_front() {
                self.comments.remove(&old);
            }
        }
        let seen = self.comments.entry(tid.to_owned()).or_default();
        for c in list.iter().take(20) {
            let id = scalar(&c["comment_id"]);
            let who = scalar(&c["uin"]);
            if id.is_empty()
                || who.parse::<u64>().unwrap_or(0) == 0
                || who == self.scope.0
                || who == self.scope.1
                || id.len() > 128
                || !fresh(seen, id.clone())
                || !seeded
            {
                continue;
            }
            dst.push(json!({"tid":tid,"ownerUin":self.scope.1,"fromUin":who,"fromName":text(&c["name"],128),
                "text":text(&c["content"],120),"time":scalar(&c["time"]).parse::<i64>().unwrap_or_default()}));
        }
    }
}
pub(super) struct Poll {
    pub state: State,
    pub payload: V,
    pub cfg: V,
    pub me: String,
}
pub(super) fn supported(cfg: &V) -> bool {
    endpoint(cfg).is_some()
}
pub(super) fn valid(p: &Poll, cfg: &V, account: &str) -> bool {
    p.me == account
        && p.cfg["ownerQQ"] == cfg["ownerQQ"]
        && p.cfg["snowluma"] == cfg["snowluma"]
        && p.cfg["socialV2"]["qzone"] == cfg["socialV2"]["qzone"]
}
pub(super) async fn poll(mut state: State, cfg: V, me: String) -> Result<Poll> {
    let owner = scalar(&cfg["ownerQQ"]);
    let scope = (me.clone(), owner.clone());
    if owner.parse::<u64>().unwrap_or(0) == 0 || me.parse::<u64>().unwrap_or(0) == 0 {
        return Err(err("scope"));
    }
    if state.scope != scope {
        state = State {
            scope,
            ..Default::default()
        };
    }
    if !state.seeded {
        state.load(Path::new("state"));
    }
    let data = post(&cfg, "get_qzone_feeds", json!({"page_num":1,"count":10})).await?;
    let (posts, own) = state.batch(data["feeds"].as_array().ok_or("feeds")?);
    let w = &cfg["socialV2"]["qzone"]["watch"];
    let mut comments = vec![];
    if w["comments"] != false && now() >= state.next_comments && !own.is_empty() {
        state.next_comments = now()
            + w["commentIntervalMs"]
                .as_i64()
                .unwrap_or(300000)
                .clamp(60000, 86400000);
        for tid in own {
            let detail=post(&cfg,"get_qzone_msg_detail",json!({"tid":tid,"target_uin":owner.parse::<u64>().unwrap_or_default(),"pos":0,"num":20})).await;
            if let Some(list) = detail.as_ref().ok().and_then(|v| v["comments"].as_array()) {
                state.replies(&tid, list, &mut comments);
            } else {
                log("空间评论读取失败，保留上次进度");
            }
        }
    }
    let payload =
        if owner.parse::<u64>().unwrap_or(0) == 0 || posts.is_empty() && comments.is_empty() {
            V::Null
        } else {
            json!({"owner":owner,"posts":posts,"comments":comments})
        };
    Ok(Poll {
        state,
        payload,
        cfg,
        me,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn baseline_and_comment_dedup_survive_worker_release() {
        let mut s = State {
            scope: ("10".into(), "20".into()),
            ..Default::default()
        };
        let a = json!([{"key":"old","uin":20},{"key":"advertisement-1","uin":30}]);
        let (p, o) = s.batch(a.as_array().unwrap());
        assert!(p.is_empty());
        assert_eq!(o, ["old"]);
        let b = json!([{"key":"old","uin":20},{"key":"new","uin":30},{"key":"mine","uin":10}]);
        assert_eq!(s.batch(b.as_array().unwrap()).0.len(), 1);
        assert!(s.batch(b.as_array().unwrap()).0.is_empty());
        let mut r = vec![];
        for _ in 0..2 {
            s.replies(
                "old",
                json!([{"comment_id":1,"uin":20},{"comment_id":2,"uin":30}])
                    .as_array()
                    .unwrap(),
                &mut r,
            );
        }
        assert!(r.is_empty());
        s.replies("old", &[json!({"comment_id":3,"uin":30})], &mut r);
        assert_eq!(r.len(), 1);
    }
    #[test]
    fn cold_start_and_ten_restarts() {
        let root = std::env::temp_dir().join(format!("df-feed-{}", nonce().unwrap()));
        fs::create_dir(&root).unwrap();
        let mut seen = vec![];
        for n in 0..=10 {
            let mut s = State {
                scope: ("10".into(), "20".into()),
                ..Default::default()
            };
            s.load(&root);
            let posts = [json!({"key":"first","uin":20})];
            assert!(s.batch(&posts).0.is_empty());
            s.replies(
                "first",
                &[json!({"comment_id":1,"uin":30,"content":"private"})],
                &mut seen,
            );
            if n >= 3 {
                s.replies("first", &[json!({"comment_id":2,"uin":30})], &mut seen);
            }
            assert_eq!(seen.len(), usize::from(n >= 3));
            s.replies("second", &[json!({"comment_id":2,"uin":30})], &mut seen);
            s.save(&root).unwrap();
            assert!(!fs::read_to_string(s.checkpoint(&root).unwrap())
                .unwrap()
                .contains("private"));
        }
        let mut other = State {
            scope: ("11".into(), "20".into()),
            ..Default::default()
        };
        other.load(&root);
        assert!(!other.seeded);
        other.scope.0 = "10".into();
        fs::write(other.checkpoint(&root).unwrap(), b"{").unwrap();
        other.load(&root);
        assert!(!other.seeded);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn reject_untrusted_feed_endpoints() {
        for u in [
            "http://remote.invalid/",
            "http://user@localhost/",
            "http://localhost:3000/?token=x",
        ] {
            assert!(!supported(&json!({"snowluma":{"httpUrl":u}})));
        }
    }
}

// Write the delivery intent before moving the feed cursor. The adapter consumes
// only its own account/owner files and records receipt before removing them.
fn inbox(me: &str, owner: &str) -> Result<PathBuf> {
    if [me, owner]
        .iter()
        .any(|id| id.parse::<u64>().unwrap_or(0) == 0 || !id.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(err("invalid feed account"));
    }
    Ok(Path::new("state").join(format!("space-inbox-{me}-{owner}")))
}
pub(super) fn pending(me: &str, owner: &str) -> bool {
    if inbox(me, owner).is_err() {
        return false;
    }
    let ledger = Path::new("state").join(format!("space-pending-{me}-{owner}.json"));
    if fs::symlink_metadata(&ledger).is_ok_and(|m| m.is_file() && m.len() < 1024 * 1024)
        && fs::read(ledger)
            .ok()
            .and_then(|b| serde_json::from_slice::<V>(&b).ok())
            .is_some_and(|v| v["rows"].as_array().is_some_and(|a| !a.is_empty()))
    {
        return true;
    }
    inbox(me, owner)
        .ok()
        .and_then(|p| fs::read_dir(p).ok())
        .is_some_and(|mut it| {
            it.any(|x| x.is_ok_and(|f| f.path().extension().is_some_and(|v| v == "json")))
        })
}
pub(super) fn stage_notice(p: &Poll) -> Result<()> {
    if p.payload.is_null() {
        return Ok(());
    }
    let dir = inbox(&p.me, &scalar(&p.payload["owner"]))?;
    fs::create_dir_all(&dir).map_err(err)?;
    if dir.canonicalize().map_err(err)?.parent()
        != Some(Path::new("state").canonicalize().map_err(err)?.as_path())
    {
        return Err(err("invalid inbox path"));
    }
    if fs::read_dir(&dir).map_err(err)?.take(65).count() >= 64 {
        return Err(err("inbox full"));
    }
    let mut notice = p.payload.clone();
    notice["at"] = json!(now());
    notice["account"] = json!(&p.me);
    static TAGS: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?is)<[^>]*>|https?://\S+").unwrap());
    for post in notice["posts"].as_array_mut().into_iter().flatten() {
        let plain = TAGS
            .replace_all(post["html"].as_str().unwrap_or(""), " ")
            .chars()
            .take(320)
            .collect::<String>();
        post["html"] = json!(plain);
    }
    for comment in notice["comments"].as_array_mut().into_iter().flatten() {
        let plain = TAGS
            .replace_all(comment["text"].as_str().unwrap_or(""), " ")
            .chars()
            .take(120)
            .collect::<String>();
        comment["text"] = json!(plain);
    }
    let dest = dir.join(format!("{}.json", nonce()?));
    let tmp = dest.with_extension("tmp");
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(err)?;
    use std::io::Write;
    let result = f
        .write_all(notice.to_string().as_bytes())
        .and_then(|_| f.sync_all());
    drop(f);
    if let Err(e) = result.and_then(|_| fs::rename(&tmp, &dest)) {
        let _ = fs::remove_file(tmp);
        return Err(err(e));
    }
    Ok(())
}
