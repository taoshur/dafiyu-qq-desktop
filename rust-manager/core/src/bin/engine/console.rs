//! Read-only console projections while the worker sleeps. Agent and browser
//! requests always retain the bridge's own scope and origin checks.
use super::*;
pub fn route(req: &str) -> Option<&str> {
    let target = req.strip_prefix("GET ")?.strip_suffix(" HTTP/1.1")?;
    let path = target.split('?').next()?;
    matches!(
        path,
        "/api/whitelist"
            | "/api/sessions"
            | "/api/pending"
            | "/api/socialV2/states"
            | "/api/socialV2/state"
            | "/api/socialV2/my-recent"
            | "/api/socialV2/active-members"
            | "/api/socialV2/recent"
            | "/api/socialV2/unread"
    )
    .then_some(target)
}
pub fn defaults(cfg: &V) -> V {
    let w = &cfg["socialV2"]["wake"];
    let active = w["defaultMode"] == "active";
    json!({"mode":if active{"active"}else{"diving"},"infinite":true,"sleepUntil":null,
      "triggers":{"atMention":w["recommendedAtMention"]!=false,"nameMention":w["recommendedNameMention"]!=false,
         "speakerIds":[],"keywords":w["recommendedKeywords"].as_array().cloned().unwrap_or_default(),
         "question":w["recommendedQuestion"]!=false,"poke":w["recommendedPoke"]!=false,"anyMessage":active,
         "probability":w["recommendedProbability"].as_f64().unwrap_or(0.).clamp(0.,1.)},
      "batchWindowMs":w["batchWindowMs"].as_i64().unwrap_or(8000).max(1000),"lastWakeAt":0,
      "wakeCount":0,"noActionCount":0,"confirmedAt":0,"confirmedBy":"default"})
}
fn safety(w: &V) -> Option<V> {
    if w["infinite"] != true && !w["sleepUntil"].is_null() {
        return None;
    }
    let t = &w["triggers"];
    let hard = w["mode"] == "active"
        || ["anyMessage", "atMention", "nameMention", "question", "poke"]
            .iter()
            .any(|k| t[*k] == true)
        || ["keywords", "speakerIds"]
            .iter()
            .any(|k| t[*k].as_array().is_some_and(|a| !a.is_empty()));
    let soft = t["probability"].as_f64().unwrap_or(0.) > 0.;
    Some(
        json!({"hard":hard,"timed":false,"soft":soft,"guaranteed":hard||soft,"stale":now().saturating_sub(w["confirmedAt"].as_i64().unwrap_or(0))>86400000}),
    )
}
fn visible(st: &V) -> u64 {
    let end = st["lastUnreadSeq"].as_u64().unwrap_or(0);
    let lowest = st["unread"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| m["seq"].as_u64())
        .min();
    let mut through = st["lastReadThroughSeq"]
        .as_u64()
        .unwrap_or(0)
        .max(lowest.map(|a| a.saturating_sub(1).min(end)).unwrap_or(end));
    let mut seen: Vec<_> = st["recentMessages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["answeredBy"] == "fast")
        .filter_map(|m| m["seq"].as_u64())
        .collect();
    seen.sort_unstable();
    for seq in seen {
        if seq == through.saturating_add(1) && seq <= end {
            through = seq
        }
    }
    through
}
fn member_list(msgs: &[V], limit: usize) -> Option<Vec<V>> {
    let mut members = Vec::<V>::new();
    let mut positions = HashMap::new();
    for m in msgs {
        if !m.is_object() || m["isSelf"] == true {
            continue;
        }
        let user = scalar(&m["userId"]);
        let sender = m["sender"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or(if user.is_empty() { "未知" } else { &user });
        let key = if user.is_empty() { sender } else { &user };
        let i = *positions.entry(key.to_owned()).or_insert_with(|| {
            members.push(json!({"sender":sender,"count":0,"lastTime":0,"isOwner":false}));
            members.len() - 1
        });
        let row = &mut members[i];
        if !user.is_empty() {
            row["userId"] = json!(user)
        }
        row["count"] = json!(row["count"].as_u64()? + 1);
        if !m["time"].is_null() && m["time"].as_i64()? > row["lastTime"].as_i64()? {
            row["lastTime"] = m["time"].clone()
        }
        if m["isOwner"] == true {
            row["isOwner"] = json!(true)
        }
    }
    members.sort_by_key(|v| std::cmp::Reverse((v["count"].as_u64(), v["lastTime"].as_i64())));
    members.truncate(limit);
    Some(members)
}
#[test]
fn stable_members() {
    let msgs = json!([{"isSelf":true},{"sender":"甲","userId":1,"time":44},{"sender":"乙","userId":"2","time":77},{"sender":"甲二","userId":"1","time":15,"isOwner":true},{"sender":"丙","time":77}]);
    let list = member_list(msgs.as_array().unwrap(), 2).unwrap();
    assert_eq!(
        list[0],
        json!({"sender":"甲","count":2,"lastTime":44,"isOwner":true,"userId":"1"})
    );
    assert_eq!(list[1]["sender"], "乙");
    assert!(route("POST /api/socialV2/my-recent HTTP/1.1").is_none());
}
pub fn projection(target: &str, c: &V) -> Option<V> {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let args: HashMap<_, _> = url::form_urlencoded::parse(query.as_bytes())
        .into_owned()
        .collect();
    match path {
        "/api/whitelist" => {
            let list = |name: &str| {
                c[name]
                    .as_object()
                    .map(|o| json!(o))
                    .unwrap_or(json!({"groups":[],"private":[]}))
            };
            return Some(json!({"ownerQQ":c["ownerQQ"],"allow":list("allow"),"deny":list("deny")}));
        }
        "/api/pending" => return Some(json!({"pending":[]})),
        "/api/sessions" => {
            let v = optional(if std::env::var_os("DAFIYU_HARNESS_HOME").is_some() { if std::env::var("DAFIYU_HARNESS_ACCOUNT").as_deref()==Ok("1") { "state/sessions-harness-account.json" } else { "state/sessions-harness.json" } } else { "state/sessions.json" }).ok()?;
            let owner = format!("private:{}", scalar(&c["ownerQQ"]));
            let items: Vec<_> = v["sessions"]
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(_, v)| v.is_string())
                .map(|(k, v)| json!({"key":k,"sessionId":v,"owner":k==&owner}))
                .collect();
            return Some(json!({"sessions":items}));
        }
        _ => {}
    }
    let data = optional("state/social-v2.json").ok()?;
    let map = data["conversations"].as_object()?;
    let summary = |key: &str, st: &V| -> Option<V> {
        let wc = &st["wakeConfig"];
        if !wc.is_object() {
            return None;
        }
        Some(
            json!({"key":key,"wakeConfig":wc,"unreadCount":st["unread"].as_array()?.len(),"recentCount":st["recentMessages"].as_array()?.len(),
            "lastWakeReason":st["lastWakeReason"].as_str().unwrap_or(""),"lastAiReplyAt":st["lastAiReplyAt"].as_i64().unwrap_or(0)}),
        )
    };
    if path == "/api/socialV2/states" {
        let mut list = Vec::new();
        for (k, st) in map {
            let mut row = summary(k, st)?;
            row["noActionCount"] = json!(st["wakeConfig"]["noActionCount"]
                .as_u64()
                .unwrap_or_default());
            list.push(row)
        }
        return Some(json!({"ok":true,"conversations":list}));
    }
    let key = args.get("key")?.trim();
    let st = map.get(key)?;
    if path == "/api/socialV2/state" {
        let mut row = summary(key, st)?;
        row["ok"] = json!(true);
        row["wakeSafety"] = safety(&st["wakeConfig"])?;
        return Some(row);
    }
    let unread = path == "/api/socialV2/unread";
    let msgs = st[if unread { "unread" } else { "recentMessages" }].as_array()?;
    if matches!(
        path,
        "/api/socialV2/my-recent" | "/api/socialV2/active-members"
    ) {
        let limit = match args.get("limit") {
            None => 10,
            Some(v) => match v.parse::<i64>().ok()? {
                0 => 10,
                n => n.clamp(1, 50) as usize,
            },
        };
        if path.ends_with("/active-members") {
            return Some(json!({"ok":true,"key":key,"members":member_list(msgs,limit.min(20))?}));
        }
        let mut mine: Vec<_> = msgs
            .iter()
            .rev()
            .filter(|m| m["isSelf"] == true)
            .take(limit)
            .collect();
        mine.reverse();
        return Some(json!({"ok":true,"key":key,"messages":mine,"readThroughSeq":visible(st)}));
    }
    let limit = args
        .get("limit")
        .and_then(|n| n.parse::<usize>().ok())
        .filter(|n| *n > 0)
        .unwrap_or(if unread { 30 } else { 20 })
        .min(100);
    let offset = if unread {
        0
    } else {
        args.get("offset").and_then(|n| n.parse().ok()).unwrap_or(0)
    };
    let end = msgs.len().saturating_sub(offset);
    let slice = if unread && args.contains_key("afterSeq") {
        let after = args
            .get("afterSeq")?
            .parse::<u64>()
            .ok()
            .filter(|n| *n <= 9007199254740991)?;
        msgs.iter()
            .filter(|m| m["seq"].as_u64().is_some_and(|s| s > after))
            .take(limit)
            .cloned()
            .collect::<Vec<_>>()
    } else {
        msgs[end.saturating_sub(limit)..end].to_vec()
    };
    let mut result = json!({"ok":true,"key":key,"messages":slice,"readThroughSeq":visible(st)});
    if unread {
        result["unreadCount"] = json!(msgs.len())
    }
    Some(result)
}
