//! Snapshot a completed exchange, let the network run outside the actor,
//! then commit on the actor only if the same messages are still present.
use super::*;
pub(crate) struct Note {
    pub key: String,
    pub digest: bool,
    config: V,
    account: String,
    summary: V,
    history: Vec<V>,
    turns: u64,
    max: usize,
    response: Option<V>,
}
impl Note {
    pub fn start(t: &Turn, st: &V, digest: bool, tx: &Tx) -> Result<tokio::task::AbortHandle> {
        let conf = &t.cfg["socialV2"]["summary"];
        let n = if digest {
            40
        } else {
            conf["maxInputMessages"]
                .as_u64()
                .unwrap_or(40)
                .clamp(10, 100) as usize
        };
        let all = st["recentMessages"].as_array().ok_or("history")?;
        let history = all[all.len().saturating_sub(n)..].to_vec();
        let mut note = Self {
            key: t.key.clone(),
            digest,
            config: t.cfg.clone(),
            account: t.account.clone(),
            summary: st["summary"].clone(),
            history,
            turns: st["turnsSinceSummary"].as_u64().unwrap_or_default(),
            max: conf["maxChars"].as_u64().unwrap_or(800).clamp(200, 2000) as usize,
            response: None,
        };
        let events = tx.clone();
        Ok(tokio::spawn(async move {
            note.response = note.request().await.ok();
            let _ = events.send(Event::Note(Box::new(note))).await;
        })
        .abort_handle())
    }
    async fn request(&self) -> Result<V> {
        let transcript = self
            .history
            .iter()
            .map(|m| {
                let name = if m["isSelf"] == true {
                    "我"
                } else {
                    m["sender"].as_str().unwrap_or("群友")
                };
                let txt = m["text"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .or(m["plain"].as_str())
                    .unwrap_or("");
                format!(
                    "{name}：{}",
                    clip(txt, if self.digest { 4000 } else { 120 })
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        let fast = &self.config["socialV2"]["fastPath"];
        let prompt = if self.digest {
            concat!("总结下面这段 QQ 群聊，输出严格 JSON，不要代码块：",
            r#"{"topic":"一句话总结最近在聊什么","users":[{"name":"发言者名字","traits":["性格","兴趣","爱好","在意的事","说话风格"]}]}。"#,
            "traits 要写成简短标签（每条 2~10 字），覆盖性格/兴趣/爱好/在意的事/说话风格，每人 3~8 条，不要复述原话。").to_string()+"\n\n"+&transcript
        } else {
            let prev = self
                .summary
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| format!("\n\n【之前的摘要】\n{s}"))
                .unwrap_or_default();
            format!("你是聊天记录压缩器。把下面的 QQ 群聊（可能包含之前的摘要）压成一段中文摘要，最多 {} 字。保留：正在聊的话题、发生的事、约定和结论、每个人的关键动态和情绪；去掉：寒暄、重复的话、表情包。用平铺的叙述，不要分条、不要小标题、不要评价。{prev}\n\n【聊天记录】\n{transcript}",self.max)
        };
        let mut body = json!({"model":fast["model"].as_str().unwrap_or("deepseek-chat"),"temperature":0.3,
            "max_tokens":if self.digest{500}else{(self.max*3).div_ceil(2).min(1200)},"messages":[{"role":"user","content":prompt}]});
        if self.digest {
            body["response_format"] = json!({"type":"json_object"})
        }
        let ms = if self.digest {
            20000
        } else {
            self.config["socialV2"]["summary"]["timeoutMs"]
                .as_u64()
                .unwrap_or(30000)
                .clamp(1, 120000)
        };
        timeout(
            Duration::from_millis(ms),
            model_http::perform(
                fast["baseUrl"]
                    .as_str()
                    .unwrap_or("https://api.deepseek.com")
                    .into(),
                scalar(&fast["apiKey"]),
                body.to_string(),
            ),
        )
        .await
        .map_err(err)?
    }
    pub fn commit(self, status: &Status) -> Result<()> {
        let result = self.response.ok_or("timeout")?;
        if read("config.json")? != self.config
            || status.lock().unwrap()["boundAccount"] != self.account
        {
            return Err(err("changed"));
        }
        let mut session = object(FILE)?;
        if session["paused"] == true {
            return Err(err("paused"));
        }
        let st = &mut session["conversations"][&self.key];
        let recent = st["recentMessages"].as_array().ok_or("history")?;
        if self.history.is_empty()
            || !recent
                .windows(self.history.len())
                .any(|a| a == self.history)
        {
            return Err(err("stale"));
        }
        let data = &result["data"];
        let text = data["choices"][0]["message"]["content"]
            .as_str()
            .ok_or("empty")?
            .trim();
        if text.is_empty() {
            return Err(err("empty"));
        }
        if self.digest {
            let note: V = serde_json::from_str(
                text.trim_start_matches("\x60\x60\x60json")
                    .trim_end_matches("\x60\x60\x60")
                    .trim(),
            )
            .map_err(err)?;
            if !note.is_object() || st["digestDue"] != true {
                return Err(err("invalid"));
            }
            if let Some(topic) = note["topic"].as_str().filter(|s| !s.is_empty()) {
                push(
                    st,
                    "activeTopics",
                    json!({"text":clip(topic,80),"lastMentionAt":now()}),
                    10,
                )?;
            }
            if st["memberImpressions"].is_null() {
                st["memberImpressions"] = json!({})
            }
            let people = st["memberImpressions"].as_object_mut().ok_or("profile")?;
            for u in note["users"].as_array().into_iter().flatten().take(10) {
                let Some(name) = u["name"].as_str() else {
                    continue;
                };
                if matches!(
                    name,
                    "" | "我"
                        | "自己"
                        | "你"
                        | "对方"
                        | "私聊对方"
                        | "大肥鱼"
                        | "__proto__"
                        | "constructor"
                        | "prototype"
                ) || name.chars().count() > 20
                    || !self
                        .history
                        .iter()
                        .any(|m| m["isSelf"] != true && m["sender"] == name)
                {
                    continue;
                }
                let prev = &people.get(name).cloned().unwrap_or_default();
                let mut traits = Vec::new();
                for x in prev["traits"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(10)
                    .chain(u["traits"].as_array().into_iter().flatten().take(5))
                    .filter_map(V::as_str)
                {
                    let label = clip(x.trim(), 20);
                    if !label.is_empty() && !traits.contains(&label) {
                        traits.push(label)
                    }
                }
                people.insert(name.to_string(),json!({"traits":traits,"noteCount":prev["noteCount"].as_u64().or(prev["interactionCount"].as_u64()).unwrap_or_default().saturating_add(1),"msgCount":prev["msgCount"].as_u64().unwrap_or_default(),"lastSeenAt":now()}));
            }
            st["digestDue"] = json!(false);
            st["digestDueAt"] = json!(0);
        } else {
            if self.summary != st["summary"] {
                return Err(err("stale"));
            }
            st["summary"] = json!(clip(text, self.max));
            st["summaryAt"] = json!(now());
            st["turnsSinceSummary"] = json!(st["turnsSinceSummary"]
                .as_u64()
                .unwrap_or_default()
                .saturating_sub(self.turns));
        }
        save(FILE, &session)?;
        if data["usage"].is_object() {
            let fast = &self.config["socialV2"]["fastPath"];
            let host = url::Url::parse(
                fast["baseUrl"]
                    .as_str()
                    .unwrap_or("https://api.deepseek.com"),
            )
            .ok()
            .and_then(|v| v.host_str().map(String::from));
            posts(
                json!({"key":self.key,"usage":data["usage"],"channel":if self.digest{"fast-digest"}else{"fast-summary"},"model":data["model"].as_str().or(fast["model"].as_str()).unwrap_or("deepseek-chat"),"provider":host,"at":now()}),
            )?;
        }
        inc(
            &mut status.lock().unwrap(),
            if self.digest {
                "nativeDigests"
            } else {
                "nativeSummaries"
            },
        );
        Ok(())
    }
}
