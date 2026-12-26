//! Complete bridge dispatcher. JS owns SDK objects and effects, never ticket order,
//! admission or precedence. Do not store prompts or account IDs in diagnostics.
use super::*;
use crate::fast::ReplyQueue;
use std::collections::BTreeMap;
fn s<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn id(x: &str) -> bool {
    x.parse::<u64>().is_ok_and(|n| n > 0 && n.to_string() == x)
}
fn command(text: &str, owner: bool, silent: bool, pending: bool) -> &'static str {
    if owner && pending {
        return "answer";
    }
    if !owner && silent {
        return "silent";
    }
    if !owner
        && [
            "进入角色扮演",
            "退出角色扮演",
            "切换角色",
            "设置角色",
            "改角色",
            "换角色",
            "关闭角色扮演",
            "开启角色扮演",
        ]
        .iter()
        .any(|t| text.contains(t))
    {
        return "denyRole";
    }
    if !text.starts_with('/') {
        return "message";
    }
    if !owner {
        return "denyCommand";
    }
    match text {
        "/reset" | "/new" => "reset",
        "/status" => "status",
        "/role" => "role",
        x if x.starts_with("/role ") => "role",
        "/silent" | "/quiet" => "quiet",
        "/active" | "/speak" => "active",
        _ => "message",
    }
}
#[derive(Default)]
struct Lane {
    waiting: VecDeque<(u32, bool)>,
    active: Option<u32>,
}
#[derive(Default)]
struct Scheduler {
    lanes: HashMap<String, Lane>,
    head: HashMap<u32, String>,
    slots: ReplyQueue,
    seq: u32,
}
impl Scheduler {
    fn submit(&mut self, key: String, owner: bool) -> (u32, bool) {
        self.seq = self.seq.wrapping_add(1);
        let ticket = self.seq;
        let lane = self.lanes.entry(key.clone()).or_default();
        if lane.active.is_some() {
            lane.waiting.push_back((ticket, owner));
            return (ticket, false);
        }
        lane.active = Some(ticket);
        self.head.insert(ticket, key);
        (ticket, self.slots.enter(ticket, owner))
    }
    fn finish(&mut self, ticket: u32) -> Result<Vec<u32>> {
        let key = self
            .head
            .remove(&ticket)
            .ok_or_else(|| err("stale reply ticket"))?;
        let mut wake = Vec::with_capacity(1);
        if let Some(id) = self.slots.leave() {
            wake.push(id)
        }
        let lane = self.lanes.get_mut(&key).unwrap();
        if let Some((id, owner)) = lane.waiting.pop_front() {
            lane.active = Some(id);
            self.head.insert(id, key);
            if self.slots.enter(id, owner) {
                wake.push(id)
            }
        } else {
            self.lanes.remove(&key);
        }
        Ok(wake)
    }
}
#[napi]
#[derive(Default)]
pub struct FullEngine {
    seen: Dedup,
    queue: Scheduler,
    counts: BTreeMap<&'static str, u64>,
}
impl FullEngine {
    fn count(&mut self, name: &'static str) {
        *self.counts.entry(name).or_default() += 1
    }
}
#[napi]
impl FullEngine {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }
    #[napi]
    pub fn snapshot(&self) -> V {
        json!({"engine":"rust-full","contract":1,"counters":self.counts,"replyLanes":self.queue.lanes.len()})
    }
    #[napi]
    pub fn receive(&mut self, v: V) -> Result<String> {
        let (kind, target, user, me, other) = (
            s(&v, "kind"),
            s(&v, "id"),
            s(&v, "user"),
            s(&v, "bot"),
            s(&v, "sender"),
        );
        let result = if !matches!(kind, "private" | "group")
            || !id(target)
            || !id(user)
            || (!other.is_empty() && other != user)
            || (kind == "private" && target != user)
            || user == me
        {
            "ignore"
        } else if v["mid"].is_string()
            && self.seen.duplicate(
                format!("{kind}:{target}"),
                s(&v, "mid").into(),
                v["now"].as_f64().unwrap_or_default(),
            )?
        {
            "duplicate"
        } else if v["allowed"] == true {
            "receive"
        } else if kind == "private" && v["denied"] != true {
            "friend"
        } else {
            "deny"
        };
        self.count(result);
        Ok(result.into())
    }
    #[napi]
    pub fn dispatch(&mut self, v: V) -> V {
        let owner = id(s(&v, "owner")) && s(&v, "user") == s(&v, "owner");
        let text = s(&v, "text");
        let mut action = command(text, owner, v["silent"] == true, v["pending"] == true);
        if v["allowed"] != true || (text.is_empty() && v["quote"] != true) {
            action = "ignore"
        }
        self.count(action);
        json!({"action":action,"owner":owner})
    }
    // An effect that handled the message ends the turn. No second attempt on
    // a positive receipt, even when a later bookkeeping operation fails.
    #[napi]
    pub fn next_action(&mut self, last: String, v: V) -> Result<String> {
        let private = v["private"] == true;
        let action = if v["handled"] == true {
            "done"
        } else if v["active"] != true {
            "cancelled"
        } else {
            match last.as_str() {
                "start" if private => "ownerCover",
                "start" | "ownerCover" => "sharedCover",
                "sharedCover" if private => "drawing",
                "sharedCover" | "drawing" => "fast",
                "fast" if v["bootstrap"] != true => "bootstrap",
                "fast" => "wake",
                _ => return Err(err("unknown turn transition")),
            }
        };
        self.count(action);
        Ok(action.into())
    }
    #[napi]
    pub fn admit(&mut self, key: String, owner: bool) -> V {
        let (ticket, ready) = self.queue.submit(key, owner);
        json!({"ticket":ticket,"ready":ready})
    }
    #[napi]
    pub fn finish(&mut self, ticket: u32) -> Result<Vec<u32>> {
        self.queue.finish(ticket)
    }
    #[napi]
    pub fn approval(&self, text: String) -> Option<String> {
        match text.trim().to_ascii_lowercase().as_str() {
            "通过" | "同意" | "允许" | "批准" | "yes" | "y" | "approve" | "ok" => {
                Some("allowed-once".into())
            }
            "拒绝" | "不同意" | "不允许" | "驳回" | "no" | "n" | "reject" | "deny" => {
                Some("rejected".into())
            }
            _ => None,
        }
    }
    #[napi]
    pub fn answers(&self, questions: Vec<V>, text: String) -> Vec<V> {
        let t = text.trim().to_lowercase();
        questions
            .iter()
            .map(|q| {
                let opt = q["options"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|a| s(a, "label").trim().to_lowercase() == t);
                if let Some(o) = opt {
                    json!({"id":q["id"],"selected":[o["label"]]})
                } else {
                    json!({"id":q["id"],"selected":[],"custom":text})
                }
            })
            .collect()
    }
    #[napi]
    pub fn completion_body(&self, v: V) -> String {
        crate::shared::chat_body(v)
    }
}

// Move-out on flush lets new arrivals accumulate independently. Requeue the
// undelivered suffix ahead of those arrivals without dropping media/options.
#[napi]
#[derive(Default)]
pub struct PromptQueue {
    items: HashMap<String, Vec<String>>,
    order: VecDeque<String>,
}
#[napi]
impl PromptQueue {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }
    #[napi]
    pub fn put(&mut self, key: String, rows: Vec<String>) {
        if !self.items.contains_key(&key) {
            self.order.push_back(key.clone())
        }
        self.items.insert(key, rows);
    }
    #[napi]
    pub fn get(&self, key: String) -> Vec<String> {
        self.items.get(&key).cloned().unwrap_or_default()
    }
    #[napi]
    pub fn remove(&mut self, key: String) {
        self.items.remove(&key);
        self.order.retain(|k| k != &key);
    }
    #[napi]
    pub fn clear(&mut self) {
        self.items.clear();
        self.order.clear()
    }
    #[napi]
    pub fn keys(&self) -> Vec<String> {
        self.order.iter().cloned().collect()
    }
    #[napi]
    pub fn size(&self) -> u32 {
        self.items.len() as u32
    }
    #[napi]
    pub fn push(&mut self, key: String, row: String, limit: u32, retry: bool) -> Result<String> {
        let prompt: V = serde_json::from_str(&row).map_err(err)?;
        if !prompt["promptText"].is_string() || limit == 0 {
            return Err(err("invalid prompt"));
        }
        if !self.items.contains_key(&key) {
            self.order.push_back(key.clone())
        }
        let items = self.items.entry(key).or_default();
        if retry
            && items.iter().any(|r| {
                serde_json::from_str::<V>(r).is_ok_and(|v| v["promptText"] == prompt["promptText"])
            })
        {
            return Ok("duplicate".into());
        }
        let full = items.len() >= limit as usize;
        if full {
            items.remove(0);
        }
        items.push(row);
        Ok(if full { "overflow" } else { "queued" }.into())
    }
    #[napi]
    pub fn restore(&mut self, key: String, mut rest: Vec<String>) {
        if let Some(new) = self.items.remove(&key) {
            rest.extend(new)
        } else {
            self.order.push_back(key.clone())
        }
        self.items.insert(key, rest);
    }
}
