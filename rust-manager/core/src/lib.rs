use napi::{Error, Result};
use napi_derive::napi;
use serde_json::{json, Value as V};
use std::{
    collections::{HashMap, VecDeque},
    sync::Mutex,
    time::Duration,
};
#[allow(dead_code)]
mod dialog;
mod shared;
mod bindings;
mod approval;
mod desktop;
mod fast;
mod full;
mod dsh;
mod onebot;
mod media_probe;
mod operations;
mod completion;
mod sessions;
mod host;
mod outbox;
mod memory;
mod tasks;
mod transport;
mod lifecycle;

fn err(s: impl ToString) -> Error {
    Error::from_reason(s.to_string())
}
#[napi]
pub fn core_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[derive(Default)]
struct Window {
    ids: HashMap<(String, String), u64>,
    fifo: VecDeque<((String, String), u64)>,
}
#[napi]
pub struct Dedup(Mutex<Window>);
#[napi]
impl Dedup {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self(Mutex::new(Window::default()))
    }
    #[napi]
    pub fn duplicate(&self, conversation: String, id: String, ms: f64) -> Result<bool> {
        let mut w = self.0.lock().map_err(|_| err("dedup lock"))?;
        let now = ms as u64;
        while w
            .fifo
            .front()
            .is_some_and(|(_, t)| now.saturating_sub(*t) >= 300_000)
        {
            let (k, t) = w.fifo.pop_front().unwrap();
            if w.ids.get(&k) == Some(&t) {
                w.ids.remove(&k);
            }
        }
        let k = (conversation, id);
        if w.ids.contains_key(&k) {
            return Ok(true);
        }
        if w.fifo.len() >= 32768 {
            if let Some((old, _)) = w.fifo.pop_front() {
                w.ids.remove(&old);
            }
        }
        w.ids.insert(k.clone(), now);
        w.fifo.push_back((k, now));
        Ok(false)
    }
}
impl Default for Dedup {
    fn default() -> Self {
        Self::new()
    }
}

#[napi]
pub fn role_sections(text: String) -> V {
    use regex::Regex;
    use std::sync::LazyLock;
    static HEAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(#{1,6})\s+(.*)$").unwrap());
    static V1: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)[\[〔（(]\s*(?:一代|1\s*代|v1|reserved)\s*[\]〕）)]").unwrap()
    });
    static V2: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)[\[〔（(]\s*(?:二代|2\s*代|v2|reserved2)\s*[\]〕）)]").unwrap()
    });
    static SPACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[ \t]{2,}").unwrap());
    let mut sections = Vec::new();
    for line in text.split('\n') {
        if let Some(h) = HEAD.captures(line) {
            let mode = if V2.is_match(&h[2]) {
                "v2"
            } else if V1.is_match(&h[2]) {
                "v1"
            } else {
                "all"
            };
            let title = SPACE
                .replace_all(&V1.replace_all(&V2.replace_all(&h[2], ""), ""), " ")
                .trim()
                .to_string();
            sections
                .push(json!({"mode":mode,"heading":title,"lines":[format!("{} {}",&h[1],title)]}));
        } else {
            if sections.is_empty() {
                sections.push(json!({"mode":"all","heading":null,"lines":[]}))
            }
            sections.last_mut().unwrap()["lines"]
                .as_array_mut()
                .unwrap()
                .push(json!(line));
        }
    }
    V::Array(sections)
}

#[napi]
pub fn allowed(id: String, deny: Vec<String>, allow: Vec<String>, empty: bool) -> bool {
    !deny.contains(&id)
        && if allow.is_empty() {
            empty
        } else {
            allow.contains(&id)
        }
}
mod relay;
mod relay_io;
mod policy;
mod logic;
