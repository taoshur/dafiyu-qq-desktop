//! Deterministic comparisons. Never infer identity from a nickname or join
//! memories across private conversations, groups or visibility levels.
use serde_json::Value;
pub fn norm(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect::<String>()
        .trim_end_matches(['。', '！', '!'])
        .to_string()
}
pub fn field<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("").trim()
}
pub fn group(v: &Value) -> Option<(String, String, String, String, String)> {
    let qq = field(v, "subject_qq");
    let a = norm(field(v, "attr"));
    let scope = field(v, "scope");
    let vis = field(v, "visibility");
    if qq.is_empty()
        || qq == "0"
        || !qq.bytes().all(|b| b.is_ascii_digit())
        || a.is_empty()
        || scope.is_empty()
        || !matches!(vis, "private" | "group" | "global")
        || field(v, "value").is_empty()
    {
        return None;
    }
    let conv = if vis == "global" {
        ""
    } else {
        field(v, "source_conv")
    };
    if vis != "global" && conv.is_empty() && scope == "global" {
        return None;
    }
    Some((qq.into(), a, scope.into(), vis.into(), conv.into()))
}
fn preference(value: &str) -> Option<(&str, bool)> {
    for (prefix, yes) in [
        ("现在不喜欢", false),
        ("已经不喜欢", false),
        ("又喜欢", true),
        ("不再喜欢", false),
        ("不喜欢", false),
        ("喜欢", true),
        ("现在喜欢", true),
    ] {
        if let Some(obj) = value.strip_prefix(prefix) {
            let obj = obj.trim_end_matches('了');
            if !obj.is_empty() {
                return Some((obj, yes));
            }
        }
    }
    None
}
pub fn relation(a: &Value, b: &Value) -> Option<&'static str> {
    let x = norm(field(a, "value"));
    let y = norm(field(b, "value"));
    if x.is_empty() || y.is_empty() {
        return None;
    }
    // Time-limited constraints cannot supersede a stable preference.
    if field(a, "kind") == "temporal" || field(b, "kind") == "temporal" {
        return None;
    }
    if x == y {
        return Some("duplicate");
    }
    if let (Some((l, p)), Some((r, q))) = (preference(&x), preference(&y)) {
        if l == r && p != q {
            return Some("preference");
        }
    }
    let temporary = |s: &str| {
        ["暂时", "最近", "这几天", "这周", "目前先", "今天", "这两天"]
            .iter()
            .any(|t| s.starts_with(t))
    };
    if temporary(&x) || temporary(&y) {
        return None;
    }
    if field(a, "kind") == "single" && field(b, "kind") == "single" {
        return Some("single");
    }
    None
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn guarded_comparisons() {
        let a = json!({"subject_qq":"12345","attr":"偏好","scope":"global","visibility":"private","source_conv":"private:12345","value":"喜欢 咖啡。"});
        let mut b = a.clone();
        b["value"] = json!("不再喜欢咖啡了");
        assert_eq!(relation(&a, &b), Some("preference"));
        b["value"] = json!("不喜欢奶茶");
        assert_eq!(relation(&a, &b), None);
        b["value"] = json!("喜欢咖啡");
        assert_eq!(relation(&a, &b), Some("duplicate"));
        b["source_conv"] = json!("private:45678");
        assert_ne!(group(&a), group(&b));
        b["subject_qq"] = Value::Null;
        assert!(group(&b).is_none());
    }
}

#[test]
fn short_breaks_do_not_replace_preferences() {
    let a = serde_json::json!({"kind":"single","value":"喜欢咖啡"});
    let b = serde_json::json!({"kind":"single","value":"最近不喝咖啡"});
    assert!(relation(&a, &b).is_none());
    let c = serde_json::json!({"value":"已经不喜欢咖啡了"});
    assert_eq!(relation(&a, &c), Some("preference"));
}
