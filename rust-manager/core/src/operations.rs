//! Pure decisions shared by transient compatibility workers. No network or disk I/O.
use super::*;
use std::sync::Arc;

// A reply has a hard deadline including model time already spent in silence.
// Ordinary observation gets one bounded quiet period after the first batch.
#[napi]
pub fn wait_step(v: V) -> V {
    let n = |k: &str| v[k].as_i64().unwrap_or_default().max(0);
    let now = n("now");
    let start = n("start");
    let elapsed = now.saturating_sub(start).max(0);
    let remaining = n("timeoutMs").saturating_sub(elapsed);
    let quiet = n("quietMs");
    let seq = n("seq");
    let baseline = n("baseline");
    let mut last = n("lastNewAt");
    let mut arrived = v["arrived"] == true;
    let delay = if v["replyWait"] == true {
        last = match n("incoming") {
            0 => start,
            t => t.min(now),
        };
        arrived = seq > baseline;
        100.min(remaining).min(quiet.saturating_sub(now - last))
    } else {
        if !arrived && remaining > 0 && seq > baseline && n("count") >= n("minNew").max(1) {
            arrived = true;
            last = now;
        }
        if arrived {
            if seq > n("observed") {
                last = now;
            }
            let hard = remaining
                .saturating_add(n("maxQuietMs"))
                .saturating_add(5000);
            200.min(hard).min(quiet.saturating_sub(now - last))
        } else {
            300.min(remaining)
        }
    };
    json!({"delay":delay.max(0),"arrived":arrived,"lastNewAt":last,"observed":seq.max(n("observed"))})
}

// Multiple handles can point to the same encoded list. Bound both the
// number of handles and their (conservatively counted) retained bytes.
#[napi]
#[derive(Default)]
pub struct MediaIndex {
    entries: HashMap<String, Arc<str>>,
    order: VecDeque<String>,
    bytes: usize,
}
#[napi]
impl MediaIndex {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }
    #[napi]
    pub fn put(&mut self, refs: Vec<String>, data: String, cap: u32) {
        let data: Arc<str> = Arc::from(data);
        for key in refs {
            if let Some(old) = self.entries.insert(key.clone(), data.clone()) {
                self.bytes -= old.len();
            } else {
                self.order.push_back(key.clone());
                self.bytes += key.len();
            }
            self.bytes += data.len();
            while self.order.len() > cap.min(500) as usize || self.bytes > 4 * 1024 * 1024 {
                let Some(k) = self.order.pop_front() else {
                    break;
                };
                if let Some(old) = self.entries.remove(&k) {
                    self.bytes -= k.len() + old.len();
                }
            }
        }
    }
    #[napi]
    pub fn lookup(&self, key: String) -> Option<String> {
        self.entries.get(&key).map(|x| x.to_string())
    }
    #[napi]
    pub fn remove(&mut self, key: String) {
        if let Some(old) = self.entries.remove(&key) {
            self.bytes -= key.len() + old.len();
            self.order.retain(|k| k != &key);
        }
    }
}

// One message only. Identity includes every transport field. Return indices,
// never URLs or local paths, and count repeated images against output limits.
#[napi]
pub fn media_plan(items: Vec<String>, cap: u32) -> Vec<u32> {
    let mut first = HashMap::new();
    items
        .into_iter()
        .enumerate()
        .map(|(i, key)| {
            if i >= cap as usize || key.is_empty() {
                return 0;
            }
            *first.entry(key).or_insert(i as u32 + 1)
        })
        .collect()
}

#[napi]
pub fn growth_action(name: String, args: String, age: f64) -> V {
    let (kind, mut topic, traits) = if name.starts_with("android__") {
        if name.contains("android_close") {
            return V::Null;
        }
        ("play", "消消乐".to_owned(), vec!["playful"])
    } else if name.contains("bili_reply") {
        ("comment", "B站".into(), vec!["curious"])
    } else if ["bili_search", "bili_hot", "bili_video"]
        .iter()
        .any(|s| name.contains(s))
    {
        ("video", "B站".into(), vec!["curious"])
    } else if name.contains("qzone") || name.contains("signature") {
        ("expression", "QQ空间".into(), vec!["cute"])
    } else if name.contains("qq_sing") {
        ("sing", "唱歌".into(), vec!["playful", "curious"])
    } else {
        return V::Null;
    };
    if kind == "video" {
        if let Some((q, _)) = args
            .split_once("\"keyword\":\"")
            .and_then(|(_, r)| r.split_once('"'))
        {
            if (1..=20).contains(&q.encode_utf16().count()) {
                topic.push('·');
                topic.push_str(q);
            }
        }
    }
    let read = match name.as_str() {
        "android__android_adb" => !args
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .any(|t| t == "input"),
        "android__android_status"
        | "android__android_screenshot"
        | "android__android_ui"
        | "android__android_capture_share"
        | "snowluma__qq_qzone_feeds"
        | "snowluma__qq_qzone_detail"
        | "bilibili__bili_search"
        | "bilibili__bili_hot_videos"
        | "bilibili__bili_hot_buzzwords"
        | "bilibili__bili_rank"
        | "bilibili__bili_weekly_hot"
        | "bilibili__bili_video_info"
        | "bilibili__bili_comments"
        | "bilibili__bili_danmaku"
        | "bilibili__bili_subtitle"
        | "bilibili__bili_user_info"
        | "bilibili__bili_user_videos"
        | "bilibili__bili_video_zones" => true,
        _ => false,
    };
    let (signal, source, evidence, weight) = if age < 600000.0 {
        ("instruction", "tool-directed", "", 0.0)
    } else if read {
        ("explore", "tool-read", "explore", 0.5)
    } else {
        ("participate", "tool", "behavior", 1.0)
    };
    json!({"kind":kind,"topic":topic,"traits":traits,"signal":signal,"source":source,"evidence":evidence,"weight":weight})
}

#[napi]
pub fn replay_wake(reason: String, seq: f64, unread: Vec<f64>) -> String {
    match reason.as_str() {
        "timeout" => "sleep",
        "replyCheck" => "reply",
        "proactiveCheck" => "expired",
        _ if onebot::timer_wake(reason.clone()) => "timer",
        _ if unread.iter().any(|v| *v >= seq) => "replayed",
        _ => "skipped",
    }
    .into()
}
#[napi]
pub fn proactive_chance(
    base: f64,
    idle: f64,
    threshold: f64,
    thought: bool,
    recent_reply: bool,
    hour: u32,
    recent_posts: u32,
) -> f64 {
    if idle < threshold {
        return 0.0;
    }
    let mut chance = if base.is_finite() {
        base.clamp(0., 1.)
    } else {
        0.4
    };
    if thought {
        chance = (chance * 1.4).min(1.)
    }
    if recent_reply {
        chance *= 0.5
    }
    if !(8..23).contains(&hour) {
        chance *= 0.3
    }
    if recent_posts >= 5 {
        chance *= 0.3
    }
    chance
}
#[napi]
pub fn observation_step(
    reply: bool,
    arrived: bool,
    elapsed: f64,
    quiet_for: f64,
    quiet_ms: f64,
    idle: f64,
    timeout: f64,
    window: f64,
) -> V {
    let quiet = (reply || arrived && quiet_ms > 0.) && quiet_for >= quiet_ms;
    let satisfied = !reply
        && if arrived {
            quiet && quiet_for >= window
        } else {
            elapsed >= window && idle >= window
        };
    json!({"quiet":quiet,"preSleepSatisfiedNow":satisfied,"observed":!reply&&arrived&&!satisfied&&timeout>=window})
}
