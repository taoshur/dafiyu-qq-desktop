use super::*;
use crate::policy;


#[napi]
pub fn wake_reason(input: V) -> Option<String> {
    policy::wake(&input)
}
#[napi]
pub fn segment_media(input: V) -> Vec<V> {
    media(&input)
}
#[napi]
pub fn read_cursor(last: f64, through: f64, lowest: f64, seen: Vec<f64>) -> f64 {
    let mut n = through.max((lowest - 1.).min(last));
    let mut values = seen;
    values.sort_by(f64::total_cmp);
    for s in values {
        if s == n + 1. && s <= last {
            n = s
        }
    }
    n
}
#[napi]
pub fn candidate_quality(x:V)->V {crate::shared::candidate_quality(x)}
#[napi]
pub struct RateBook(Mutex<HashMap<String, f64>>);
#[napi]
impl RateBook {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self(Mutex::new(HashMap::new()))
    }
    #[napi]
    pub fn get(&self, key: String) -> f64 {
        self.0
            .lock()
            .unwrap()
            .get(&key)
            .copied()
            .unwrap_or_default()
    }
    #[napi]
    pub fn take(&self, key: String, limit: f64) -> bool {
        let mut rows = self.0.lock().unwrap();
        let n = rows.get(&key).copied().unwrap_or_default();
        if !(n < limit) {
            return false;
        }
        rows.insert(key, n + 1.);
        true
    }
    #[napi]
    pub fn mark(&self, key: String, now: f64) {
        self.0.lock().unwrap().insert(key, now);
    }
    #[napi]
    pub fn remaining(&self, key: String, cooldown: f64, now: f64) -> f64 {
        (cooldown - (now - self.get(key))).max(0.)
    }
    #[napi]
    pub fn snapshot(&self) -> V {
        json!(*self.0.lock().unwrap())
    }
}

// Keep service IDs as strings, including values larger than JS safe integers.
#[napi]
pub fn mention_target(
    work: String,
    comment: String,
    root: String,
    level: f64,
    raw: String,
) -> Option<V> {
    let valid =
        |s: &str| !s.is_empty() && !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit());
    if !valid(&work) || !valid(&comment) || (!valid(&root) && level >= 2.) {
        return None;
    }
    let root = if valid(&root) { root } else { comment.clone() };
    let reply = if root == comment {
        String::new()
    } else {
        comment
    };
    let url = match raw.split('?').next().unwrap_or("") {
        "" => format!("https://www.douyin.com/video/{work}"),
        v => v.to_owned(),
    };
    Some(json!({"awemeId":work,"root":root,"replyTo":reply,"url":url}))
}
#[napi]
pub fn finding_id(id: String, raw: String) -> String {
    if !id.trim().is_empty() {
        return format!("douyin:{}", id.trim());
    }
    let input = raw.trim();
    let clean = match url::Url::parse(input) {
        Ok(mut url) => {
            url.set_fragment(None);
            url.set_query(None);
            url.to_string()
        }
        Err(_) => input.split(['?', '#']).next().unwrap_or("").to_owned(),
    };
    if clean.is_empty() {
        String::new()
    } else {
        format!("douyin:url:{clean}")
    }
}
#[napi]
pub fn write_permission(
    action: String,
    enabled: bool,
    confirm_required: bool,
    confirmed: bool,
    quota: bool,
    cooling: bool,
) -> V {
    let reason = if !matches!(action.as_str(), "comment" | "dm") {
        "unknown-action"
    } else if !enabled {
        "disabled"
    } else if confirm_required && !confirmed {
        "confirm-required"
    } else if !quota {
        "daily-limit"
    } else if cooling {
        "cooldown"
    } else {
        return json!({"ok":true});
    };
    json!({"ok":false,"reason":reason})
}

use policy::summary;
fn either<'a>(v: &'a V, a: &str, b: &str) -> &'a V {
    if v[a].is_null() {
        &v[b]
    } else {
        &v[a]
    }
}
pub fn media(parts: &V) -> Vec<V> {
    parts.as_array().into_iter().flatten().filter_map(|p|{
 let kind=p["type"].as_str()?;
 if !matches!(kind,"image"|"mface"|"face"){return None}
 let d=&p["data"];
 let caption=summary(&media_string(&d["summary"]));
 if kind=="face"{return Some(json!({"kind":"face","faceId":media_string(&d["id"]),"url":media_string(&d["url"]),"summary":caption}))}
 let sticker=kind=="mface";
 Some(json!({"kind":if sticker{"sticker"}else{"image"},"file":media_string(&d["file"]),"url":media_string(&d["url"]),
 "subType":if sticker{"1".to_owned()}else{media_string(either(d,"sub_type","subType"))},
 "summary":caption,"emojiId":media_string(either(d,"emoji_id","emojiId")),"emojiPackageId":media_string(either(d,"emoji_package_id","emojiPackageId")),"emojiKey":media_string(&d["key"])}))
 }).collect()
}
fn media_string(x: &V) -> String {
    match x {
        V::String(t) => t.clone(),
        V::Number(_) | V::Bool(_) => x.to_string(),
        _ => String::new(),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn segments() {
        let v = media(
            &json!([{"type":"mface","data":{"emoji_id":42,"summary":"\u{1}你好\n\n世界"}},{"type":"image","data":{"sub_type":0,"emojiPackageId":"12"}}]),
        );
        assert_eq!(v[0]["summary"], "你好 世界");
        assert_eq!(v[0]["emojiId"], "42");
        assert_eq!(v[1]["subType"], "0");
        assert_eq!(summary(&format!("{}🌕", "a".repeat(59))).len(), 59)
    }
}
