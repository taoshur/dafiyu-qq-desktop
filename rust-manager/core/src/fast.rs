use super::*;
use regex::Regex;
use std::sync::LazyLock;

#[napi]
pub fn action_claims(text: String, context: String) -> Vec<String> {
    crate::shared::action_claims(&text, &context)
}
#[napi]
pub fn action_topic(text: String, recent: Vec<V>, now: f64) -> String {
    crate::shared::action_topic(&text, &recent, now as i64).into()
}
#[napi]
pub fn fast_eligible(text: String, limit: f64) -> bool {
    crate::shared::fast_eligible(text, limit)
}
#[napi]
pub fn group_card(input: V) -> String {
    let text = |k: &str| input[k].as_str().unwrap_or_default();
    crate::dialog::card_for(
        text("card"),
        text("text"),
        input["owner"] == true,
        true,
        &input["limits"],
        text("history"),
    )
}
#[napi]
pub fn low_signal_turn(text: String) -> bool {
    crate::dialog::exchange::low_signal(&text)
}
#[napi]
pub fn private_context(input: V) -> V {
    let text = |k: &str| input[k].as_str().unwrap_or_default();
    crate::dialog::prepare(crate::dialog::Input {
        st: &input["state"],
        fast: &input["limits"],
        text: text("text"),
        seq: crate::dialog::sequence(&input["seq"]).unwrap_or_default(),
        now: crate::memory::safe_integer(&input["now"]).unwrap_or_default(),
        owner: input["owner"] == true,
        card: text("card"),
        memory: text("memory"),
        me: text("account"),
        key: text("key"),
        diary_path: input["diaryPath"].as_str(),
    })
}

// Bounded samples only. No message, credential, or conversation identifiers.
#[napi]
pub struct FastMetrics(Mutex<VecDeque<[u32; 9]>>);

#[napi]
impl FastMetrics {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self(Mutex::new(VecDeque::with_capacity(256)))
    }

    #[napi]
    pub fn record(
        &self,
        before_queue: u32,
        queue: u32,
        prepare: u32,
        model: u32,
        send: u32,
        send_wait: Option<u32>,
        gateway: Option<u32>,
        first: Option<u32>,
        complete: Option<u32>,
    ) -> Result<()> {
        let mut q = self.0.lock().map_err(|_| err("timing lock"))?;
        if q.len() == 256 {
            q.pop_front();
        }
        q.push_back([
            before_queue,
            queue,
            prepare,
            model,
            send,
            send_wait.unwrap_or_default(),
            gateway.unwrap_or_default(),
            first.unwrap_or(u32::MAX),
            complete.unwrap_or(u32::MAX),
        ]);
        Ok(())
    }

    #[napi]
    pub fn snapshot(&self) -> Result<V> {
        let q = self.0.lock().map_err(|_| err("timing lock"))?;
        let mut out = json!({"samples":q.len()});
        if !q.is_empty() {
            for (i, name) in [
                "beforeQueue",
                "queue",
                "prepare",
                "model",
                "send",
                "sendWait",
                "gateway",
                "firstToken",
                "modelComplete",
                "total",
            ]
            .iter()
            .enumerate()
            {
                let mut times: Vec<_> = q
                    .iter()
                    .map(|row| {
                        if i == 9 {
                            row[..5].iter().fold(0u32, |a, b| a.saturating_add(*b))
                        } else {
                            row[i]
                        }
                    })
                    .collect();
                if i == 7 || i == 8 {
                    times.retain(|n| *n != u32::MAX);
                    if times.is_empty() {
                        continue;
                    }
                }
                times.sort_unstable();
                let p = |n: usize| times[(times.len() * n).div_ceil(100) - 1];
                out[*name] = json!({"p50Ms":p(50),"p95Ms":p(95),"meanMs":times.iter().map(|x|*x as u64).sum::<u64>()/times.len() as u64});
            }
        }
        Ok(out)
    }
}

// Only conversation heads enter this queue. Within a lane, oldest ticket wins;
// after three priority grants an ordinary waiter gets the next available slot.
#[napi]
#[derive(Default)]
pub struct ReplyQueue {
    active: u32,
    burst: u8,
    priority: VecDeque<u32>,
    ordinary: VecDeque<u32>,
}
#[napi]
impl ReplyQueue {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            active: 0,
            burst: 0,
            priority: VecDeque::new(),
            ordinary: VecDeque::new(),
        }
    }
    #[napi]
    pub fn enter(&mut self, ticket: u32, owner: bool) -> bool {
        if self.active < 6 {
            self.active += 1;
            return true;
        }
        if owner {
            self.priority.push_back(ticket)
        } else {
            self.ordinary.push_back(ticket)
        }
        false
    }
    #[napi]
    pub fn leave(&mut self) -> Option<u32> {
        if !self.priority.is_empty() && (self.burst < 3 || self.ordinary.is_empty()) {
            self.burst = self.burst.saturating_add(1);
            return self.priority.pop_front();
        }
        self.burst = 0;
        if let Some(id) = self.ordinary.pop_front() {
            return Some(id);
        }
        self.active = self.active.saturating_sub(1);
        None
    }
}

#[napi]
pub fn fast_history(items: Vec<V>, private_chat: bool, seq: f64, count: u32) -> String {
    let mut lines: Vec<_> = items
        .iter()
        .rev()
        .filter(|m| {
            !private_chat || m["isSelf"] == true || m["seq"].as_f64().is_some_and(|v| v <= seq)
        })
        .take(count as usize)
        .map(|m| {
            let name = if m["isSelf"] == true {
                "我"
            } else {
                m["sender"]
                    .as_str()
                    .filter(|v| !v.is_empty())
                    .unwrap_or("群友")
            };
            let body = m["text"]
                .as_str()
                .filter(|v| !v.is_empty())
                .or_else(|| m["plain"].as_str())
                .unwrap_or("");
            format!("{name}：{body}")
        })
        .collect();
    lines.reverse();
    lines.join("\n")
}

#[napi]
pub fn message_segments(body: String, reply: String, mention: String) -> Result<V> {
    static CQ: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u:\[cq:)").unwrap());
    let mut parts = vec![];
    let rid = reply.trim();
    let at = mention.trim();
    if !rid.is_empty() {
        let digits = rid.strip_prefix('-').unwrap_or(rid);
        if digits.is_empty()
            || digits.starts_with('0')
            || !digits.bytes().all(|c| c.is_ascii_digit())
        {
            return Err(err("引用消息编号无效"));
        }
        parts.push(json!({"type":"reply","data":{"id":rid}}));
    }
    if !at.is_empty() {
        if !at.bytes().all(|c| c.is_ascii_digit()) {
            return Err(err("仅允许指定 QQ 号"));
        }
        parts.push(json!({"type":"at","data":{"qq":at}}));
    }
    parts.push(json!({"type":"text","data":{"text":CQ.replace_all(&body,"[CQ：")}}));
    Ok(V::Array(parts))
}
