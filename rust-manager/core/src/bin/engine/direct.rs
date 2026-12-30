//! When the adapter sleeps, Rust is the sole owner of the existing social state.
//! The compatibility worker may only take over after all native deliveries settle.
use super::*;
use crate::archive::clip;
use std::{collections::HashSet, io::Write};
#[path = "notes.rs"]
pub(super) mod notes;
#[path = "stickers.rs"]
mod stickers;
#[path = "usage.rs"]
mod usage;
const FILE: &str = "state/social-v2.json";
const PEOPLE: &str = "state/persons.json";
const NOTES: &str = "state/native-post.json";
const TIMERS: &str = "state/resident-timers.json";
pub(super) fn save(file: &str, value: &V) -> Result<()> {
    let tmp = format!("{file}.{}.tmp", nonce()?);
    let f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(err)?;
    let result = (|| -> Result<()> {
        // The serializer writes many small tokens. Buffer them before the atomic rename.
        let mut f = std::io::BufWriter::with_capacity(32768, f);
        serde_json::to_writer(&mut f, value).map_err(err)?;
        f.flush().map_err(err)?;
        drop(f);
        fs::rename(&tmp, file).map_err(err)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
fn object(path: &str) -> Result<V> {
    let v = optional(path)?;
    if v.is_null() && !Path::new(path).exists() {
        return Ok(json!({}));
    }
    if !v.is_object() {
        return Err(err("state format"));
    }
    Ok(v)
}
fn push(st: &mut V, k: &str, m: V, max: usize) -> Result<()> {
    if st[k].is_null() {
        st[k] = json!([])
    }
    let a = st[k].as_array_mut().ok_or("invalid array")?;
    a.push(m);
    if a.len() > max {
        a.drain(..a.len() - max);
    }
    Ok(())
}
fn inc(st: &mut V, k: &str) {
    st[k] = json!(st[k].as_u64().unwrap_or_default().saturating_add(1))
}
fn chance() -> f64 {
    let mut b = [0u8; 4];
    let _ = getrandom::fill(&mut b);
    u32::from_le_bytes(b) as f64 / 4294967296.
}
fn permitted(cfg: &V, kind: &str, id: &str) -> bool {
    let list = |key: &str| {
        cfg[key]
            .get(kind)
            .or_else(|| cfg[key].get(format!("{kind}s")))
    };
    let matches = |v: &V| scalar(v) == id;
    let denied = list("deny").is_some_and(|v| v.as_array().is_none_or(|xs| xs.iter().any(matches)));
    !denied
        && list("allow")
            .and_then(V::as_array)
            .is_some_and(|xs| xs.iter().any(matches))
}
pub(super) fn identity(f: &V) -> Option<(String, String)> {
    let group = f["message_type"] == "group" || f["notice_type"] == "group_recall";
    let id = scalar(if group { &f["group_id"] } else { &f["user_id"] });
    let mid = scalar(&f["message_id"]);
    if id.parse::<u64>().ok()? == 0 || mid.parse::<i64>().ok()? == 0 {
        return None;
    }
    Some((
        format!("{}:{id}", if group { "group" } else { "private" }),
        mid,
    ))
}
fn new_state() -> Result<V> {
    Ok(
        json!({"recentMessages":[],"unread":[],"agentToken":nonce()?,"lastUnreadSeq":0,"lastReadThroughSeq":0,"activeTopics":[],"pendingThoughts":[],"memberImpressions":{},"wakeTimes":[],"sendTimes":[],"stickerCollectTimes":[],"bootstrapSent":false}),
    )
}
fn activity(key: &str, n: usize) {
    if let Ok(mut file) = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open("state/qq-activity.log")
    {
        let _ = writeln!(
            file,
            "{} {} [reserved2] Rust 快通道已回复 {} 字",
            now(),
            key,
            n
        );
    }
}
fn posts(note: V) -> Result<()> {
    let mut v = optional(NOTES)?;
    if v.is_null() {
        v = json!([])
    }
    let a = v.as_array_mut().ok_or("invalid maintenance queue")?;
    if a.len() >= 1024 {
        return Err(err("maintenance queue full"));
    }
    a.push(note);
    save(NOTES, &v)
}
pub(super) fn maintenance_due() -> bool {
    if !has_post() {
        return false;
    }
    optional(NOTES).ok().is_some_and(|v| {
        v.as_array().is_some_and(|a| {
            !a.is_empty()
                && (a.len() >= 64
                    || a[0]["at"]
                        .as_i64()
                        .is_none_or(|at| now().saturating_sub(at) > 1800000))
        })
    })
}
pub(super) fn has_post() -> bool {
    Path::new(NOTES).is_file()
}
fn profile(mut people: V, key: &str, m: &V, nickname: &str) -> Result<()> {
    let user = scalar(&m["userId"]);
    let t = now();
    let p = &mut people[&user];
    if p.is_null() {
        *p = json!({"qq":user,"names":{},"traits":[],"groups":[],"firstSeenAt":t,"noteCount":0})
    }
    if !p.is_object() || !p["names"].is_null() && !p["names"].is_object() {
        return Err(err("invalid profile"));
    }
    inc(p, "msgCount");
    p["lastSeenAt"] = json!(t);
    p["names"][key] = m["sender"].clone();
    if key.starts_with("group:")
        && !p["groups"]
            .as_array()
            .is_some_and(|a| a.iter().any(|x| x == key))
    {
        push(p, "groups", json!(key), usize::MAX)?
    } else if key.starts_with("private:") && !nickname.is_empty() && p["nickname"].is_null() {
        p["nickname"] = json!(nickname)
    }
    save(PEOPLE, &people)
}
fn fallback_memory(st: &V, people: &V) -> String {
    let mut lines = Vec::new();
    for (key, title) in [
        ("activeTopics", "【进行中的话题】"),
        ("pendingThoughts", "【你想说但还没说的】"),
    ] {
        let mut items: Vec<_> = st[key]
            .as_array()
            .into_iter()
            .flatten()
            .rev()
            .filter(|x| {
                x["text"].is_string() && x["expiresAt"].as_i64().is_none_or(|t| t == 0 || t > now())
            })
            .take(10)
            .collect();
        if items.is_empty() {
            continue;
        }
        lines.push(title.to_string());
        items.reverse();
        for v in items {
            lines.push(format!(
                "- {}",
                clip(&scalar(&v["text"]).replace(['\n', '\r'], " "), 180)
            ))
        }
    }
    let mut seen = HashSet::new();
    for m in st["recentMessages"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .take(60)
    {
        let id = scalar(&m["userId"]);
        let p = &people[&id];
        let Some(traits) = p["traits"].as_array().filter(|a| !a.is_empty()) else {
            continue;
        };
        if !seen.insert(id.clone()) {
            continue;
        }
        if seen.len() == 1 {
            lines.push("【对群友的印象】（按 QQ 号记录，跨群共享）".into())
        }
        let name = p["nickname"]
            .as_str()
            .or(m["sender"].as_str())
            .unwrap_or("群友");
        lines.push(format!(
            "- {name}（{id}）：{}",
            traits
                .iter()
                .filter_map(V::as_str)
                .collect::<Vec<_>>()
                .join("、")
        ));
        if seen.len() == 10 {
            break;
        }
    }
    lines.join("\n")
}
pub(super) struct Turn {
    key: String,
    mid: String,
    cfg: V,
    role: V,
    account: String,
    card: String,
    frame: V,
    preface: Option<String>,
    start: Instant,
    queued_ms: u64,
    preparation_ms: u64,
    memory_ms: u64,
    draft: V,
    diary_fact: V,
    context_sizes: [usize; 4],
    recall_counts: [usize; 2],
    kind: String,
    dest: u64,
    body: String,
    command: Option<(&'static str, String)>,
}
// Explicit group mentions are safe to strip only for this account. Mixed
// recipients, forwards, quoted messages and attachments need the full context.
pub(super) fn ordinary_text(f: &V) -> bool {
    plain_text(f, false, "").is_some_and(|s| !s.starts_with('/') && tools::command(&s).is_none())
}
fn plain_text(f: &V, group: bool, me: &str) -> Option<String> {
    let mut text = String::new();
    let mut mentioned = false;
    for p in f["message"].as_array()? {
        match p["type"].as_str()? {
            "text" => text.push_str(p["data"]["text"].as_str()?),
            "at" if group && !mentioned && !me.is_empty() && scalar(&p["data"]["qq"]) == me => {
                mentioned = true
            }
            _ => return None,
        }
    }
    let body = text.trim();
    if body.is_empty() || (mentioned && body.starts_with('/')) {
        return None;
    }
    Some(body.to_owned())
}
impl Turn {
    fn prepare(
        f: &V,
        me: &str,
        agenda: &mut V,
        received: Option<i64>,
        mut session: V,
        previous: Option<&tools::Followup>,
        stock_growth: bool,
    ) -> Result<Option<Self>> {
        let admitted = now();
        let start = Instant::now();
        let cfg = read("config.json")?;
        let role = object("state/current-role.json")?;
        let s = &cfg["socialV2"];
        let fast = &s["fastPath"];
        let kind = f["message_type"].as_str().ok_or("kind")?;
        let user = scalar(&f["user_id"]);
        let (key, mid) = identity(f).ok_or("invalid id")?;
        let dest = key.split_once(':').unwrap().1;
        let group = kind == "group";
        let owner = user == scalar(&cfg["ownerQQ"]);
        if !matches!(kind, "group" | "private")
            || !permitted(&cfg, kind, dest)
            || me.is_empty()
            || scalar(&f["self_id"]) != me
            || user == me
            || user.parse::<u64>().unwrap_or(0) == 0
            || !f["sender"]["user_id"].is_null() && user != scalar(&f["sender"]["user_id"])
            || !owner && role["mode"] == "silent"
            || s["enabled"] == false
            || fast["enabled"] == false
            || scalar(&fast["apiKey"]).is_empty()
        {
            return Ok(None);
        }
        let Some(text) = plain_text(f, group, me) else {
            return Ok(None);
        };
        let limit = fast[if group { "maxChars" } else { "maxCharsPrivate" }]
            .as_f64()
            .unwrap_or(if group { 120. } else { 160. });
        static EXTRA: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(r"(?i)角色|换人设|翻唱|点歌|点一首|歌单|放歌|来首|听歌|版本|发图|表情|转发|视频|语音|照片|文件|音频|mp3|ｍｐ３|帮我|打开|撤回|\[CQ:|二维码|选第|选这|我想听|来一首").unwrap()
        });
        // All singing paths share the same library, delivery guard and verified
        // send budget, including the first request after the worker sleeps.
        if tools::command(&text).is_some_and(|(kind, _)| kind == "cover")
            || matches!(text.as_str(), "取消点歌" | "重发上首" | "再发一次文件")
        {
            return Ok(None);
        }
        let follow = previous.and_then(|p| p.resolve(me, &key, &text));
        let command = tools::command(&text)
            .map(|(k, v)| (k, v.to_owned()))
            .or(follow)
            .filter(|(kind, _)| {
                owner
                    && !group
                    && s["enabled"] != false
                    && std::env::var("DAFIYU_OWNER_TOOLS").as_deref() == Ok("1")
                    && user == scalar(&f["sender"]["user_id"])
                    && tools::allowed(&cfg, kind)
            });
        let diary_candidate = command.is_none()
            && !group
            && owner
            && text.encode_utf16().count() as f64 <= limit
            && !text.starts_with('/')
            && s["diary"]["enabled"] != false
            && s["diary"]["autoSend"] != true
            && s["tools"]["diary"] != false
            && s["tools"]["sendMessage"] != false
            && user == scalar(&f["sender"]["user_id"]);
        let explicit = shared::diary_action(&text);
        if command.is_none()
            && !(diary_candidate && explicit)
            && (!shared::fast_eligible(text.clone(), limit)
                || text.encode_utf16().count() > if group { 200 } else { 512 }
                || EXTRA.is_match(&text))
        {
            return Ok(None);
        }
        if session["paused"] == true
            || !session["conversations"].is_null() && !session["conversations"].is_object()
        {
            return Ok(None);
        }
        let st = &mut session["conversations"][&key];
        let mut write_diary = false;
        if command.is_none() && !group {
            let rows = st["recentMessages"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default();
            let work = &st["dialogWork"];
            if !shared::action_topic(&text, rows, admitted).is_empty()
                || crate::dialog::photo_reference(&text, rows, admitted).is_some()
            {
                return Ok(None);
            }
            write_diary = diary_candidate
                && (!work.is_object() || (work["account"] == me && work["key"] == key))
                && crate::dialog::diary_context::intent(&text, rows, admitted) == "write";
            if explicit && !write_diary {
                return Ok(None);
            }
        }
        if st.is_null() {
            if s["wake"]["recommendedDefaultInfinite"] == false {
                return Ok(None);
            }
            *st = new_state()?;
            st["wakeConfig"] = console::defaults(&cfg);
        }
        // Numbered selections must reach the same menu after worker sleep.
        if st["songMenus"].as_array().is_some_and(|menus| {
            menus.iter().any(|m| {
                m["who"] == user
                    && m["choices"].is_array()
                    && m["until"].as_i64().is_some_and(|end| end > now())
            })
        }) {
            return Ok(None);
        }
        if !st.is_object()
            || !st["pendingOwnerCover"].is_null()
                && st["pendingOwnerCover"]["at"]
                    .as_i64()
                    .is_none_or(|at| now().saturating_sub(at) <= 1800000)
            || !st["recentMessages"].is_array()
            || !st["unread"].is_array()
        {
            return Ok(None);
        }
        if s["memory"]["recallV4"] == false {
            return Ok(None);
        }
        let nick = f["sender"]["card"]
            .as_str()
            .filter(|x| !x.is_empty())
            .or(f["sender"]["nickname"].as_str())
            .filter(|x| !x.is_empty())
            .unwrap_or("群友");
        let sender = if group { nick } else { "私聊" };
        let seq = st["lastUnreadSeq"]
            .as_u64()
            .unwrap_or(0)
            .checked_add(1)
            .ok_or("seq")?;
        let at = received.unwrap_or_else(now);
        let card = if role["role"].is_string() {
            route::role(&cfg)?
        } else {
            String::new()
        };
        let mut draft = V::Null;
        if write_diary {
            if !st["unread"].as_array().is_some_and(Vec::is_empty) {
                return Ok(None);
            }
            let card = crate::dialog::card_for(&card, &text, true, false, fast, "");
            let Some(task) = crate::dialog::diary_task::draft(
                &text,
                st["recentMessages"].as_array().unwrap(),
                at,
                seq,
                me,
                &key,
                &card,
            ) else {
                return Ok(None);
            };
            draft = task;
        }
        let m = json!({"seq":seq,"messageId":mid,"sender":sender,"userId":user,"text":text,"plain":text,"tail":text,"quoteTargetIsSelf":false,"isOwner":owner,"ownerLabel":if owner{format!("管理员（ownerQQ {user}）")}else{String::new()},"isSelf":false,"media":[],"hasMedia":false,"forwardIds":[],"hasForward":false,"time":at});
        let count = |name: &str, default: u64, max: u64| {
            s["context"][name].as_u64().unwrap_or(default).clamp(1, max) as usize
        };
        st["lastUnreadSeq"] = json!(seq);
        st["lastIncomingAt"] = json!(at);
        for k in [
            "preSleepWaitSatisfiedAt",
            "preSleepWaitObservedAt",
            "preSleepWaitAccumMs",
        ] {
            st[k] = json!(0)
        }
        push(
            st,
            "recentMessages",
            m.clone(),
            count("recentLimit", 100, 200),
        )?;
        // Arrival order is independent of the previous model's completion time.
        if received.is_some() {
            let recent = st["recentMessages"].as_array_mut().ok_or("recent")?;
            let index = recent
                .iter()
                .position(|m| m["isSelf"] == true && m["time"].as_i64().is_some_and(|t| t >= at));
            if let Some(i) = index {
                let item = recent.pop().unwrap();
                recent.insert(i, item)
            }
        }
        push(st, "unread", m.clone(), count("unreadLimit", 30, 100))?;
        let people = object(PEOPLE)?;
        let db = match archive::turn_db(&cfg) {
            Ok(db) => db,
            Err(_) => return Ok(None),
        };
        // Explicit owner tools do not submit a chat prompt or use retrieved memories.
        let mut diary_fact = V::Null;
        let mut context_sizes = [0; 4];
        let mut recall_counts = [0; 2];
        let (body, memory_ms) = if command.is_some() {
            (String::new(), 0)
        } else if write_diary {
            let body = crate::dialog::diary_task::request(
                &draft,
                fast["model"].as_str().unwrap_or("deepseek-chat"),
                fast["stream"] != false,
            );
            draft.as_object_mut().unwrap().remove("messages");
            (body.to_string(), 0)
        } else {
            let memory_start = Instant::now();
            let casual = !group && crate::dialog::exchange::light(&text);
            let old = if group {
                fallback_memory(st, &people)
            } else if casual {
                String::new()
            } else {
                fallback_memory(st, &V::Null)
            };
            let recall = if casual {
                archive::Recall::default()
            } else {
                archive::recall(db.as_ref(), &cfg, &key, st)?
            };
            let retrieved = &recall.text;
            let memory_ms = memory_start.elapsed().as_millis() as u64;
            let memory = if retrieved.is_empty() {
                old
            } else {
                let keep = old
                    .split_once("【对群友的印象】")
                    .map(|(a, _)| a.trim())
                    .unwrap_or(old.trim());
                if group {
                    format!("{keep}\n{retrieved}")
                } else {
                    format!("{retrieved}\n{keep}")
                }
                .trim()
                .to_string()
            };
            let context = if !group {
                crate::dialog::prepare(crate::dialog::Input {
                    st,
                    fast,
                    text: &text,
                    seq,
                    now: at,
                    owner,
                    card: &card,
                    memory: &memory,
                    me,
                    key: &key,
                    diary_path: (s["diary"]["enabled"] != false && s["tools"]["diary"] != false)
                        .then_some("state/diary.db"),
                })
            } else {
                let history = st["recentMessages"].as_array().unwrap();
                let n = fast["historyCount"].as_u64().unwrap_or(10).clamp(1, 200) as usize;
                let history = history
                    .iter()
                    .skip(history.len().saturating_sub(n))
                    .map(|m| {
                        format!(
                            "{}：{}",
                            if m["isSelf"] == true {
                                "我"
                            } else {
                                m["sender"].as_str().unwrap_or("群友")
                            },
                            m["text"].as_str().or(m["plain"].as_str()).unwrap_or("")
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                json!({"card":crate::dialog::card_for(&card,&text,owner,true,fast,&history),
                   "memory":crate::dialog::fit_memory(&memory,fast["memoryChars"].as_u64().unwrap_or(800) as usize),
                   "summary":clip(&scalar(&st["summary"]),400),"history":history})
            };
            let stream = fast["stream"].as_bool().unwrap_or_else(|| {
                fast["baseUrl"].as_str().is_none_or(|s| {
                    url::Url::parse(s).is_ok_and(|u| u.host_str() == Some("api.deepseek.com"))
                })
            });
            recall_counts = recall.finish(
                db.as_ref(),
                &cfg,
                context["memory"].as_str().unwrap_or_default(),
            );
            context_sizes = ["card", "history", "memory", "summary"].map(|k| {
                context[k]
                    .as_str()
                    .unwrap_or_default()
                    .encode_utf16()
                    .count()
            });
            diary_fact = context["diaryFact"].clone();
            let body = shared::chat_body(
                json!({"model":fast["model"].as_str().unwrap_or("deepseek-chat"),"stream":stream,"role":role["role"],"card":context["card"],"private":!group,"owner":owner,"memory":context["memory"],"summary":context["summary"],"diaryFact":context["diaryFact"],"study":context["study"],"traversal":context["traversal"],"history":context["history"],"text":text,"sender":nick}),
            );
            (body, memory_ms)
        };
        let dest = dest.parse::<u64>().map_err(err)?;
        let mut timers = agenda.clone();
        let cancelled = timers
            .as_object_mut()
            .and_then(|a| a.remove(&format!("reply:{me}:{key}")))
            .is_some();
        if s["proactive"]["enabled"] != false && timers[&key].is_null() {
            let min = s["proactive"]["checkIntervalMinMs"]
                .as_i64()
                .unwrap_or(1800000)
                .clamp(60000, 2147483647);
            let max = s["proactive"]["checkIntervalMaxMs"]
                .as_i64()
                .unwrap_or(5400000)
                .clamp(min, 2147483647);
            if !timers.is_object() && !timers.is_null() {
                return Ok(None);
            }
            timers[&key] = json!(at + min + (chance() * (max - min) as f64) as i64);
        }
        if cancelled || timers != *agenda {
            save(TIMERS, &timers)?;
            *agenda = timers;
        }
        save(FILE, &session)?;
        if archive::ingest(db, &cfg, &key, &m).is_err() {
            log("记忆暂未写入，消息仍在原会话缓存")
        }
        if profile(people, &key, &m, nick).is_err() {
            log("人物档案暂未更新")
        }
        let native_growth = owner
            || s["growth"]["enabled"] == false
            || stock_growth && growth::note(&cfg, &key, &user, &text, at);
        if !native_growth || group {
            if posts(json!({"key":key,"mid":mid,"inbound":true,"at":at,"growthDone":native_growth}))
                .is_err()
            {
                log("成长任务暂未保存")
            }
        }
        Ok(Some(Self {
            cfg,
            preface: None,
            card,
            role,
            account: me.into(),
            start,
            queued_ms: received.map_or(0, |t| admitted.saturating_sub(t).max(0) as u64),
            preparation_ms: start.elapsed().as_millis() as u64,
            memory_ms,
            draft,
            diary_fact,
            context_sizes,
            recall_counts,
            kind: kind.into(),
            dest,
            mid,
            key,
            body,
            command,
            frame: f.clone(),
        }))
    }
    fn valid(&self, status: &Status) -> bool {
        let s = status.lock().unwrap();
        if s["boundAccount"] != self.account || s["snowluma"]["accountOnline"] != true {
            return false;
        }
        drop(s);
        read("config.json").ok().as_ref() == Some(&self.cfg)
            && object("state/current-role.json").ok().as_ref() == Some(&self.role)
            && (self.card.is_empty() || route::role(&self.cfg).ok().as_ref() == Some(&self.card))
            && object(FILE).is_ok_and(|v| {
                v["paused"] != true
                    && v["conversations"][&self.key]["recentMessages"]
                        .as_array()
                        .is_some_and(|a| {
                            a.iter()
                                .any(|m| m["messageId"] == self.mid && m["recalled"] != true)
                        })
            })
    }
}

fn trace_turn(status: &Status, t: &Turn, outcome: &str, trace: &V, ack: Option<(u64, u64)>) {
    record(
        status,
        true,
        json!({"kind":t.kind,"lane":if t.command.is_some() || t.draft.is_object(){"tool"}else{"fast"},
        "outcome":outcome,"queue":t.queued_ms,"prepare":t.preparation_ms,"memory":t.memory_ms,
        "cardChars":t.context_sizes[0],"historyChars":t.context_sizes[1],
        "memoryChars":t.context_sizes[2],"memoryFound":t.recall_counts[0],"memoryUsed":t.recall_counts[1],"summaryChars":t.context_sizes[3],
        "inputTokens":trace["data"]["usage"]["prompt_tokens"],"outputTokens":trace["data"]["usage"]["completion_tokens"],
        "cachedTokens":trace["data"]["usage"]["prompt_cache_hit_tokens"].as_u64()
            .or_else(||trace["data"]["usage"]["prompt_tokens_details"]["cached_tokens"].as_u64()),
        "firstToken":trace["firstMs"],"modelComplete":trace["completeMs"],
        "send":ack.map(|a|a.0),"gateway":ack.map(|a|a.1),"total":t.queued_ms+t.start.elapsed().as_millis() as u64}),
    );
}
// Hold only explicit sentence openers. Independent conversations never wait.
fn preface(f: &V) -> bool {
    f["message_type"] == "private"
        && plain_text(f, false, "").is_some_and(|s| {
            matches!(
                s.trim_end_matches(['，', ',', '…', '：', ':']),
                "我跟你说" | "跟你说个事" | "我跟你讲" | "有件事想跟你说"
            )
        })
}
struct Flight {
    gate: Option<Arc<tokio::sync::Mutex<bool>>>,
    turn: Turn,
    abort: tokio::task::AbortHandle,
    ack: Option<(String, Instant, V, String)>,
}
#[derive(Default)]
pub(super) struct Direct {
    flights: HashMap<String, Flight>,
    stickers: stickers::Stickers,
    arrivals: HashMap<(String, String), i64>,
    times: VecDeque<[u64; 5]>,
    stages: VecDeque<[u64; 2]>,
    follow: Option<tools::Followup>,
    pub extracting: bool,
    pub stock_growth: bool,
    notes: HashMap<(String, bool), tokio::task::AbortHandle>,
}
impl Direct {
    pub fn flights_len(&self) -> usize {
        self.flights.len()
    }
    pub fn idle(&self) -> bool {
        self.flights.is_empty() && !self.stickers.busy()
    }
    pub fn tick_stickers(&mut self, s: &Status, out: &mpsc::Sender<V>) {
        self.stickers.tick(s, out, &self.flights)
    }
    pub fn sticker_ack(&mut self, v: &V, s: &Status, writable: bool) -> bool {
        self.stickers.confirm(v, s, writable)
    }
    pub fn admission(&mut self, f: &V, status: &Status, tx: &Tx, agenda: &mut V) -> bool {
        let Some((key, mid)) = identity(f) else {
            return false;
        };
        let me = scalar(&status.lock().unwrap()["boundAccount"]);
        let Ok(session) = object(FILE) else {
            return false;
        };
        if session["conversations"][&key]["recentMessages"]
            .as_array()
            .is_some_and(|a| a.iter().any(|m| m["messageId"] == mid))
        {
            record(
                status,
                true,
                json!({"kind":f["message_type"],"lane":"policy","outcome":"duplicate"}),
            );
            inc(&mut status.lock().unwrap(), "gatewayDuplicates");
            return true;
        }
        // The network task takes the same gate immediately before dispatch.
        // Never abort a request already submitted or coalesce tools, media or commands.
        let gate = self.flights.get(&key).and_then(|job| job.gate.clone());
        let guard = if let Some(g) = gate.as_ref() {
            let Ok(active) = g.try_lock() else {
                return false;
            };
            if *active
                || f["message_type"] != "private"
                || preface(f)
                || !ordinary_text(f)
                || self.follow.as_ref().is_some_and(|v| v.key == key)
                || self.flights[&key].turn.account != me
            {
                return false;
            }
            Some(active)
        } else {
            None
        };
        let Ok(Some(mut turn)) = Turn::prepare(
            f,
            &me,
            agenda,
            self.arrivals.remove(&(key.clone(), mid.clone())),
            session,
            self.follow.as_ref(),
            self.stock_growth,
        ) else {
            return false;
        };
        if self.follow.as_ref().is_some_and(|x| x.key == key) {
            self.follow = None;
        }
        if let Some(mut active) = guard {
            *active = true;
            let first = self.flights.remove(&key).unwrap();
            first.abort.abort();
            turn.preface = Some(first.turn.mid);
            inc(&mut status.lock().unwrap(), "mergedPrefaces");
        }
        let fast = &turn.cfg["socialV2"]["fastPath"];
        let (base, token, deadline) = (
            fast["baseUrl"]
                .as_str()
                .unwrap_or("https://api.deepseek.com")
                .to_string(),
            scalar(&fast["apiKey"]),
            fast["timeoutMs"].as_u64().unwrap_or(15000).clamp(1, 120000),
        );
        // The in-flight turn needs identity and policy, never the full prompt again.
        let body = std::mem::take(&mut turn.body);
        let command = turn.command.clone();
        let tool_cfg = command.as_ref().map(|_| turn.cfg.clone());
        let events = tx.clone();
        let conv = key.clone();
        let gate = (command.is_none() && preface(f) && fast["mergePrefaces"] != false)
            .then(|| Arc::new(tokio::sync::Mutex::new(false)));
        let delay = gate.clone();
        let task = tokio::spawn(async move {
            if let Some(gate) = delay {
                tokio::time::sleep(Duration::from_millis(380)).await;
                let mut active = gate.lock().await;
                if *active {
                    return;
                }
                *active = true;
            }
            let result = if let Some((kind, param)) = command {
                let cfg = tool_cfg.unwrap();
                let allowed = store::Store::open(&cfg)
                    .and_then(|mut db| {
                        db.login(&me);
                        db.reserve_tool(kind, &cfg)
                    })
                    .unwrap_or(false);
                let (reply, part) = if allowed {
                    tools::render(kind, &param).await
                } else {
                    let text = "工具调用次数已达上限或配额不可用，请稍后再试。";
                    (text.to_owned(), json!({"type":"text","data":{"text":text}}))
                };
                Some(json!({"localPart":part,"data":{"choices":[{"message":{"content":reply}}]}}))
            } else {
                timeout(
                    Duration::from_millis(deadline),
                    model_http::perform(base, token, body),
                )
                .await
                .ok()
                .and_then(|r| r.ok())
            };
            let _ = events.send(Event::Answer(conv, mid, result)).await;
        });
        let merged = turn.preface.is_some();
        self.flights.insert(
            key,
            Flight {
                gate,
                turn,
                abort: task.abort_handle(),
                ack: None,
            },
        );
        let mut s = status.lock().unwrap();
        if !merged {
            for name in ["attempted", "routed"] {
                inc(&mut s["fastStats"], name)
            }
        }
        inc(&mut s, "nativeReceived");
        true
    }
    pub fn pending_tool(&self, key: &str) -> bool {
        self.follow.as_ref().is_some_and(|p| p.key == key)
    }
    pub fn available(&mut self, key: &str, mid: &str) -> bool {
        let flight = self.flights.get(key);
        if let Some(g) = flight.and_then(|v| v.gate.as_ref()) {
            if g.try_lock().is_ok_and(|started| !*started) {
                return true;
            }
        }
        if self.flights.len() >= 6 || flight.is_some() {
            if self.arrivals.len() < 256 {
                self.arrivals
                    .entry((key.to_owned(), mid.to_owned()))
                    .or_insert_with(now);
            }
            return false;
        }
        true
    }
    pub fn cancel(&mut self, status: &Status) {
        self.handoff();
        for (_, job) in self.flights.drain() {
            trace_turn(
                status,
                &job.turn,
                if job.ack.is_some() {
                    "unknown"
                } else {
                    "failed"
                },
                &V::Null,
                None,
            );
            job.abort.abort()
        }
    }
    pub fn handoff(&mut self) {
        self.follow = None;
        self.arrivals.clear();
        for (_, h) in self.notes.drain() {
            h.abort()
        }
    }
    pub fn note(&mut self, n: Box<notes::Note>, s: &Status) {
        if self.notes.remove(&(n.key.clone(), n.digest)).is_some() && n.commit(s).is_err() {
            log("摘要或画像暂未提交，保留原进度")
        }
    }
    pub fn recall(&mut self, f: &V, status: &Status) -> bool {
        let Some((key, mid)) = identity(f) else {
            return false;
        };
        if self
            .follow
            .as_ref()
            .is_some_and(|x| x.key == key && x.mid == mid)
        {
            self.follow = None;
        }
        let Ok(mut session) = object(FILE) else {
            return false;
        };
        let st = &mut session["conversations"][&key];
        if !st.is_object() {
            return false;
        }
        let mut found = false;
        for k in ["recentMessages", "unread"] {
            for m in st[k]
                .as_array_mut()
                .into_iter()
                .flatten()
                .filter(|m| m["messageId"] == mid)
            {
                found = true;
                m["text"] = json!("[该消息已被撤回]");
                m["plain"] = m["text"].clone();
                m["recalled"] = json!(true);
                m["tail"] = json!("");
                m["media"] = json!([]);
                m["hasMedia"] = json!(false);
                m["forwardIds"] = json!([]);
                m["hasForward"] = json!(false);
            }
        }
        if self.flights.get(&key).is_some_and(|job| {
            (job.turn.mid == mid || job.turn.preface.as_ref() == Some(&mid)) && job.ack.is_none()
        }) {
            if let Some(job) = self.flights.remove(&key) {
                trace_turn(status, &job.turn, "recalled", &V::Null, None);
                job.abort.abort()
            }
        }
        if found && key.starts_with("private:") && st["dialogWork"].is_object() {
            st["dialogWork"] = V::Null;
        }
        found && save(FILE, &session).is_ok()
    }
    pub async fn answer(
        &mut self,
        key: String,
        mid: String,
        res: Option<V>,
        out: &mpsc::Sender<V>,
        status: &Status,
        waiting: &mut VecDeque<Event>,
    ) {
        if !self
            .flights
            .get(&key)
            .is_some_and(|f| f.turn.mid == mid && f.ack.is_none())
        {
            return;
        }
        let mut job = self.flights.remove(&key).unwrap();
        let t = &job.turn;
        if !t.valid(status) {
            trace_turn(status, t, "failed", &V::Null, None);
            inc(&mut status.lock().unwrap()["fastStats"], "failed");
            return;
        }
        let trace = res.unwrap_or_default();
        let data = &trace["data"];
        if data["usage"].is_object() {
            let fp = &t.cfg["socialV2"]["fastPath"];
            let host =
                url::Url::parse(fp["baseUrl"].as_str().unwrap_or("https://api.deepseek.com"))
                    .ok()
                    .and_then(|u| u.host_str().map(String::from))
                    .unwrap_or_default();
            usage::record(
                json!({"usage":data["usage"],"key":key,"channel":"fast-reply","model":data["model"].as_str().or(fp["model"].as_str()).unwrap_or("deepseek-chat"),"provider":host,"at":now()}),
            );
        }
        let mut text = data["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or("")
            .trim()
            .trim_start_matches(['"', '“', '「'])
            .trim_end_matches(['"', '”', '」'])
            .trim();
        let diary_reply;
        if t.draft.is_object() {
            if !object(FILE)
                .is_ok_and(|v| v["conversations"][&key]["lastUnreadSeq"] == t.draft["seq"])
            {
                trace_turn(status, t, "superseded", &trace, None);
                return;
            }
            if [
                &t.cfg["consoleToken"],
                &t.cfg["socialV2"]["fastPath"]["apiKey"],
                &t.cfg["snowluma"]["accessToken"],
            ]
            .iter()
            .any(|v| v.as_str().is_some_and(|s| s.len() > 7 && text.contains(s)))
            {
                text = ""
            }
            diary_reply = crate::dialog::diary_task::finish(
                Path::new("state/diary.db"),
                &t.draft,
                text,
                now(),
            );
            text = &diary_reply;
        }
        if text.is_empty()
            || (t.command.is_none() && !shared::action_claims(text, "").is_empty())
            || text.encode_utf16().count() > 4096
            || text.to_ascii_lowercase().contains("[cq:")
            || [
                &t.cfg["consoleToken"],
                &t.cfg["socialV2"]["fastPath"]["apiKey"],
                &t.cfg["snowluma"]["accessToken"],
            ]
            .iter()
            .any(|v| v.as_str().is_some_and(|s| s.len() > 7 && text.contains(s)))
        {
            inc(&mut status.lock().unwrap()["fastStats"], "failed");
            if t.command.is_none() {
                waiting.push_front(Event::Fallback(t.frame.clone()));
            } else {
                trace_turn(status, t, "failed", &trace, None);
            }
            return;
        }
        let text = crate::dialog::diary_context::checked_reply(text, &t.diary_fact);
        let mut parts = vec![];
        if t.command.is_some() {
            parts.push(trace["localPart"].clone());
        } else {
            if t.kind == "private" {
                parts.push(json!({"type":"reply","data":{"id":mid}}))
            }
            parts.push(json!({"type":"text","data":{"text":text}}));
        }
        let mut params = json!({"message":parts});
        params[if t.kind == "private" {
            "user_id"
        } else {
            "group_id"
        }] = json!(t.dest);
        let Ok(echo) = nonce() else {
            trace_turn(status, t, "failed", &trace, None);
            return;
        };
        let frame = json!({"action":format!("send_{}_msg",t.kind),"params":params,"echo":echo});
        let sent = Instant::now();
        if out.send(frame).await.is_err() {
            trace_turn(status, t, "failed", &trace, None);
            return;
        }
        let reply = text.to_string();
        let mut trace = trace;
        trace["enqueueMs"] = json!(sent.elapsed().as_millis() as u64);
        job.ack = Some((echo, sent, trace, reply));
        self.flights.insert(key, job);
    }
    pub fn confirm(
        &mut self,
        frame: &V,
        status: &Status,
        _waiting: &mut VecDeque<Event>,
        tx: &Tx,
    ) -> bool {
        let Some(key) = self
            .flights
            .iter()
            .find(|(_, j)| j.ack.as_ref().is_some_and(|a| frame["echo"] == a.0))
            .map(|(k, _)| k.clone())
        else {
            return false;
        };
        let job = self.flights.remove(&key).unwrap();
        let (_, sent, trace, reply) = job.ack.unwrap();
        if frame["retcode"] != 0 || frame["status"] == "failed" {
            inc(&mut status.lock().unwrap()["fastStats"], "failed");
            trace_turn(status, &job.turn, "failed", &trace, None);
            log("网关未确认发送，不重投");
            return true;
        }
        let t = job.turn;
        let enqueue = trace["enqueueMs"].as_u64().unwrap_or_default();
        trace_turn(
            status,
            &t,
            "confirmed",
            &trace,
            Some((
                enqueue,
                (sent.elapsed().as_millis() as u64).saturating_sub(enqueue),
            )),
        );
        if let Some((kind, param)) = &t.command {
            if trace["localPart"]["type"] == "image" {
                self.follow = Some(tools::Followup {
                    key: t.key.clone(),
                    mid: t.mid.clone(),
                    account: t.account.clone(),
                    when: Instant::now(),
                    kind,
                    param: param.clone(),
                });
            }
            inc(&mut status.lock().unwrap(), "nativeTools")
        }
        self.times.push_back([
            t.queued_ms,
            trace["firstMs"].as_u64().unwrap_or(u64::MAX),
            trace["completeMs"].as_u64().unwrap_or(0),
            sent.elapsed().as_millis() as u64,
            (t.start.elapsed().as_millis() as u64).saturating_add(t.queued_ms),
        ]);
        if self.times.len() > 128 {
            self.times.pop_front();
        }
        {
            let mut s = status.lock().unwrap();
            inc(&mut s, "nativeSent");
            inc(&mut s["fastStats"], "sent");
            inc(&mut s["fullEngine"]["counters"], "done");
            inc(&mut s["fullEngine"]["counters"], "fast");
            s["fastTimings"] = gateway::snapshot(&self.times);
            self.stages.push_back([t.preparation_ms, t.memory_ms]);
            if self.stages.len() > 128 {
                self.stages.pop_front();
            }
            for (idx, label) in ["prepare", "memory"].iter().enumerate() {
                let mut xs = self.stages.iter().map(|r| r[idx]).collect::<Vec<_>>();
                xs.sort_unstable();
                let n = xs.len();
                s["fastTimings"][*label] = json!({"meanMs":xs.iter().sum::<u64>()/n as u64,"p50Ms":xs[(n-1)/2],"p95Ms":xs[(n*95).div_ceil(100)-1]});
            }
            s["lastNativeReply"] = json!({"prepare":t.preparation_ms,"memory":t.memory_ms,"queue":t.queued_ms,"gateway":self.times.back().unwrap()[3],"total":self.times.back().unwrap()[4],"model":trace["completeMs"]});
            s["nativePrepareP95"] = s["fastTimings"]["prepare"]["p95Ms"].clone();
        }
        match finish(&t, &reply, &mut self.notes, tx) {
            Ok(true) => self.stickers.schedule(t),
            Ok(false) => {}
            Err(_) => log("回复已发送，会话写入异常，禁止重发"),
        }
        activity(&key, reply.chars().count());
        true
    }
    pub fn expire(&mut self, status: &Status, offline: bool) {
        if offline {
            self.stickers.offline()
        }
        self.flights.retain(|_, job| {
            if offline
                || job
                    .ack
                    .as_ref()
                    .is_some_and(|a| a.1.elapsed() > Duration::from_secs(12))
            {
                job.abort.abort();
                trace_turn(
                    status,
                    &job.turn,
                    if job.ack.is_some() {
                        "unknown"
                    } else {
                        "failed"
                    },
                    &V::Null,
                    None,
                );
                inc(&mut status.lock().unwrap()["fastStats"], "failed");
                false
            } else {
                true
            }
        });
    }
}
fn finish(
    t: &Turn,
    reply: &str,
    jobs: &mut HashMap<(String, bool), tokio::task::AbortHandle>,
    tx: &Tx,
) -> Result<bool> {
    let mut session = object(FILE)?;
    let st = &mut session["conversations"][&t.key];
    if !st.is_object() {
        return Err(err("会话已更新"));
    }
    let covered = |m: &V| {
        m["messageId"] == t.mid || t.preface.as_ref().is_some_and(|id| m["messageId"] == *id)
    };
    let mut fast_seqs = Vec::new();
    let mut trivial = true;
    let mut important = false;
    for m in st["recentMessages"]
        .as_array_mut()
        .into_iter()
        .flatten()
        .filter(|m| covered(m))
    {
        let msg = m["text"].as_str().unwrap_or_default();
        trivial &= crate::dialog::exchange::low_signal(msg);
        important |= [
            "我决定",
            "我改主意",
            "取消了",
            "不再喜欢",
            "请记住",
            "记得提醒我",
            "改到下周",
        ]
        .iter()
        .any(|w| msg.contains(w));
        if let Some(seq) = m["seq"].as_u64() {
            fast_seqs.push(seq);
        }
        m["answeredBy"] = json!("fast")
    }
    if let Some(a) = st["unread"].as_array_mut() {
        a.retain(|m| !covered(m))
    }
    let body = clip(reply, 200);
    let s = &t.cfg["socialV2"];
    push(
        st,
        "recentMessages",
        json!({"sender":"我","fastReplySeqs":fast_seqs,"text":body,"plain":body,"isSelf":true,"isOwner":true,"ownerLabel":"我","quoteTargetIsSelf":false,"time":now()}),
        s["context"]["recentLimit"]
            .as_u64()
            .unwrap_or(100)
            .clamp(1, 200) as usize,
    )?;
    let mut due = Vec::new();
    for (setting, count, every, default) in [
        (
            "summary",
            "turnsSinceSummary",
            if t.kind == "private" {
                "everyTurnsPrivate"
            } else {
                "everyTurns"
            },
            if t.kind == "private" { 5 } else { 20 },
        ),
        ("memoryDigest", "turnsSinceDigest", "everyTurns", 10),
    ] {
        if s[setting]["enabled"] == false {
            continue;
        }
        if t.kind == "private" && ((trivial && !fast_seqs.is_empty()) || t.command.is_some()) {
            continue;
        }
        inc(st, count);
        let turns = st[count].as_u64().unwrap_or_default();
        let threshold = s[setting][every].as_u64().unwrap_or(default).clamp(2, 200);
        // Preserve explicit user cadence. For defaults, handle corrections
        // sooner and bound the wait on sparse conversations at the next turn.
        let early = t.kind == "private"
            && setting == "summary"
            && s[setting][every].is_null()
            && turns >= 2
            && (important
                || st["summaryAt"]
                    .as_i64()
                    .is_some_and(|at| now().saturating_sub(at) > 3600000));
        if turns >= threshold || early {
            if setting == "memoryDigest" {
                st["digestDue"] = json!(true);
                st["digestDueAt"] = json!(now());
                st[count] = json!(0)
            }
            due.push(setting == "memoryDigest");
        }
    }
    save(FILE, &session)?;
    if t.kind == "private" {
        if jobs.keys().any(|(conv, _)| conv == &t.key) {
            due.clear()
        } else if due.contains(&false) {
            due.retain(|&is_digest| !is_digest)
        }
    }
    for digest in due {
        let key = (t.key.clone(), digest);
        if jobs.len() < 8 && !jobs.contains_key(&key) {
            jobs.insert(
                key,
                notes::Note::start(t, &session["conversations"][&t.key], digest, tx)?,
            );
        }
    }
    let sticker = &s["autoSticker"];
    let pick = t.command.is_none()
        && sticker["enabled"] != false
        && chance() < sticker["probability"].as_f64().unwrap_or(0.35);
    let pick = pick
        && optional("state/stickers.json").is_ok_and(|v| {
            v.as_array()
                .is_some_and(|a| a.iter().any(|entry| entry["url"].is_string()))
        });

    Ok(pick)
}

#[cfg(test)]
mod routing_tests {
    use super::*;
    #[test]
    fn at_only_this_account() {
        let mut f = json!({"message":[{"type":"at","data":{"qq":1234}},{"type":"text","data":{"text":" 早 "}}]});
        assert_eq!(plain_text(&f, true, "1234").as_deref(), Some("早"));
        assert!(plain_text(&f, true, "2345").is_none());
        assert!(plain_text(&f, false, "1234").is_none());
        f["message"][0]["data"]["qq"] = json!("all");
        assert!(plain_text(&f, true, "1234").is_none());
        f["message"][0]["type"] = json!("image");
        assert!(plain_text(&f, true, "1234").is_none());
    }
}
