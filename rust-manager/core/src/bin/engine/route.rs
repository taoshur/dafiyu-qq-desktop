use super::*;
use std::path::Component;
pub fn scalar(v: &V) -> String {
    if let Some(x) = v.as_str() {
        x.to_string()
    } else if v.is_i64() || v.is_u64() {
        v.to_string()
    } else {
        String::new()
    }
}
fn qq(v: &V) -> Option<String> {
    let x = scalar(v);
    x.parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == x)
        .map(|_| x)
}
fn ids<'a>(cfg: &'a V, kind: &str) -> Option<&'a [V]> {
    let v = if kind == "private" {
        cfg.get("private").or(cfg.get("privates"))
    } else {
        cfg.get("groups").or(cfg.get("group"))
    };
    match v {
        None if cfg.is_null() || cfg.is_object() => Some(&[]),
        Some(v) => v
            .as_array()
            .filter(|a| a.iter().all(|n| qq(n).is_some()))
            .map(Vec::as_slice),
        _ => None,
    }
}
fn allowed(c: &V, kind: &str, id: &str) -> bool {
    let matches = |v: &V| scalar(v) == id;
    ids(&c["deny"], kind).is_some_and(|d| !d.iter().any(matches))
        && ids(&c["allow"], kind).is_some_and(|a| a.iter().any(matches))
}
#[derive(Clone)]
pub struct Inbound {
    pub conv: String,
    pub key: String,
    pub user: String,
    pub group: bool,
    pub dest: u64,
    pub body: String,
    pub time: i64,
    pub owner: bool,
}
#[derive(Default)]
pub struct Features {
    pub wake: bool,
    pub media: bool,
    pub tools: bool,
    pub nickname: String,
}
#[cfg(test)]
pub fn parse(c: &V, evt: &V, me: &str, session: &V) -> Option<Inbound> {
    parse_with(c, evt, me, session, &Features::default())
}
pub fn parse_with(c: &V, evt: &V, me: &str, session: &V, features: &Features) -> Option<Inbound> {
    if evt["post_type"] != "message"
        || me.is_empty()
        || qq(&evt["self_id"])? != me
        || session["paused"] == true
    {
        return None;
    }
    let who = qq(&evt["user_id"])?;
    if who == me || ids(&c["deny"], "private")?.iter().any(|n| scalar(n) == who) {
        return None;
    }
    let kind = evt["message_type"].as_str()?;
    let group = kind == "group";
    let dest = match kind {
        "private" => who.clone(),
        "group" => qq(&evt["group_id"])?,
        _ => return None,
    };
    if !allowed(c, kind, &dest) {
        return None;
    }
    let conv = format!("{kind}:{dest}");
    let mid = scalar(&evt["message_id"]);
    let n = mid.parse::<i64>().ok()?;
    if n == 0 || n.to_string() != mid {
        return None;
    }
    let mut at = false;
    let mut body = String::new();
    let mut captions = Vec::new();
    if let Some(parts) = evt["message"].as_array() {
        for p in parts {
            match p["type"].as_str()? {
                "at" if scalar(&p["data"]["qq"]) == me => at = true,
                "text" => body.push_str(p["data"]["text"].as_str()?),
                "image" | "face" | "mface" | "video" | "record"
                    if features.media && captions.len() < 6 =>
                {
                    let kind = match p["type"].as_str()? {
                        "image" => "图片",
                        "video" => "视频",
                        "record" => "语音",
                        _ => "表情",
                    };
                    let label = policy::summary(p["data"]["summary"].as_str().unwrap_or_default());
                    captions.push(if label.is_empty() {
                        format!("[{kind}]")
                    } else {
                        format!("[{kind}说明：{label}]")
                    });
                }
                _ => return None,
            }
        }
    } else {
        body = evt["message"].as_str()?.to_owned()
    }
    let plain = body.trim();
    let owner = scalar(&c["ownerQQ"]) == who;
    let command = features.tools
        && owner
        && !group
        && captions.is_empty()
        && tools::command(plain).is_some_and(|(kind, _)| tools::allowed(c, kind));
    let body = format!("{}{}", plain, captions.concat());
    let fast = &c["socialV2"]["fastPath"];
    let max = if group {
        &fast["maxChars"]
    } else {
        fast.get("maxCharsPrivate").unwrap_or(&fast["maxChars"])
    };
    if body.is_empty()
        || body.contains("[CQ:")
        || (body.starts_with('/') && !command)
        || (!command && body.chars().count() > max.as_u64().unwrap_or(240).min(4096) as usize)
    {
        return None;
    }
    let wake = &session["conversations"][&conv]["wakeConfig"];
    // Only explicit per-conversation triggers. A media caption must never wake a group.
    if group && features.wake && !at {
        let t = &wake["triggers"];
        if !t.is_object() || plain.is_empty() || policy::wake(&json!({"triggers":t,"text":plain,"id":who,"name":features.nickname,"question":plain.ends_with(['?','？'])})).is_none(){return None}
    } else if group && !at {
        return None;
    } else if wake.is_object() && wake["mode"] != "active" {
        let t = &wake["triggers"];
        if !(t["anyMessage"] == true
            || at && t["atMention"] == true
            || t["speakerIds"]
                .as_array()
                .is_some_and(|ids| ids.iter().any(|q| scalar(q) == who))
            || t["keywords"].as_array().is_some_and(|words| {
                words
                    .iter()
                    .filter_map(V::as_str)
                    .any(|w| !w.is_empty() && body.contains(w))
            })
            || t["question"] == true && body.ends_with(['?', '？']))
        {
            return None;
        }
    }
    let stamp = evt["time"]
        .as_i64()
        .filter(|t| *t > 0)
        .and_then(|t| {
            if t < 100000000000 {
                t.checked_mul(1000)
            } else {
                Some(t)
            }
        })
        .unwrap_or_else(now);
    Some(Inbound {
        conv,
        key: format!("mid:{mid}"),
        user: who,
        group,
        dest: dest.parse().ok()?,
        body,
        time: stamp,
        owner,
    })
}
pub fn role(cfg: &V) -> Result<String> {
    let state = optional("state/current-role.json")?;
    let name = state["role"]
        .as_str()
        .or(cfg["role"].as_str())
        .unwrap_or("")
        .trim();
    if name.is_empty() {
        return Ok("你是大肥鱼，请用自然简短的中文聊天。".into());
    }
    let mut parts = Path::new(name).components();
    if !matches!(parts.next(), Some(Component::Normal(_)))
        || parts.next().is_some()
        || name.contains([':', '\\', '/'])
    {
        return Err(err("角色名无效"));
    }
    let file = Path::new("roles").join(format!("{}.md", name.trim_end_matches(".md")));
    if !file
        .canonicalize()
        .map_err(|_| err("找不到原角色文件"))?
        .starts_with(Path::new("roles").canonicalize().map_err(err)?)
    {
        return Err(err("角色不在角色目录"));
    }
    let data = fs::read_to_string(file).map_err(|_| err("无法读取角色"))?;
    if data.len() > 256 * 1024 {
        return Err(err("角色文件过大"));
    }
    Ok(data)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn cfg() -> V {
        json!({"allow":{"private":[42],"groups":[44]},"ownerQQ":"42"})
    }
    fn event() -> V {
        json!({"post_type":"message","message_type":"private","user_id":"42","self_id":99,"message_id":-42,"message":"你好","time":1798176899204_i64})
    }
    #[test]
    fn timestamp_and_limits() {
        let a = parse(&cfg(), &event(), "99", &V::Null).unwrap();
        assert_eq!(a.time, 1798176899204);
        assert!(a.owner);
        assert_eq!(a.key, "mid:-42");
        assert!(parse(&cfg(), &event(), "98", &V::Null).is_none());
    }
    #[test]
    fn group_requires_mention() {
        let mut v = event();
        v["message_type"] = json!("group");
        v["group_id"] = json!(44);
        assert!(parse(&cfg(), &v, "99", &V::Null).is_none());
        v["message"] =
            json!([{"type":"at","data":{"qq":"99"}},{"type":"text","data":{"text":"你好"}}]);
        assert!(parse(&cfg(), &v, "99", &V::Null).is_some());
    }
    #[test]
    fn access() {
        for d in [
            json!({"private":[42]}),
            json!({"privates":[42]}),
            json!({"private":"42"}),
        ] {
            let mut c = cfg();
            c["deny"] = d;
            assert!(parse(&c, &event(), "99", &V::Null).is_none());
        }
        assert!(parse(&cfg(), &event(), "99", &json!({"paused":true})).is_none());
        assert!(parse(&json!({"allowAllWhenEmpty":true}), &event(), "99", &V::Null).is_none());
    }
}
