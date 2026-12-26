//! Pure decisions shared between the complete and standalone engines.
use serde_json::Value as V;
#[cfg(test)]
use serde_json::json;
fn string(x: &V) -> String {
    match x {
        V::String(s) => s.clone(),
        V::Number(_) | V::Bool(_) => x.to_string(),
        _ => String::new(),
    }
}
fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}
fn keyword(text: &str, k: &str) -> bool {
    if k.is_empty() {
        return false;
    }
    if k.len() > 4 || !k.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return text.contains(k);
    }
    text.match_indices(k).any(|(i, _)| {
        !text[..i].chars().next_back().is_some_and(word)
            && !text[i + k.len()..].chars().next().is_some_and(word)
    })
}
pub fn wake(input: &V) -> Option<String> {
    let t = &input["triggers"];
    let text = string(&input["text"]).to_lowercase();
    let name = string(&input["name"]).to_lowercase();
    if input["private"] == true {
        return Some("private".into());
    }
    if t["anyMessage"] == true {
        return Some("anyMessage".into());
    }
    if t["atMention"] == true && input["mentioned"] == true {
        return Some("atMention".into());
    }
    if t["nameMention"] == true && !name.is_empty() && text.contains(&name) {
        return Some("nameMention".into());
    }
    for w in t["keywords"].as_array().into_iter().flatten() {
        let value = string(w);
        if keyword(&text, &value.to_lowercase()) {
            return Some(format!("keyword:{value}"));
        }
    }
    if t["question"] == true && input["question"] == true {
        return Some("question".into());
    }
    let id = string(&input["id"]);
    if !id.is_empty()
        && t["speakerIds"]
            .as_array()
            .is_some_and(|v| v.iter().any(|a| string(a) == id))
    {
        let label = string(&input["label"]);
        return Some(format!(
            "speaker:{}",
            if label.is_empty() { id } else { label }
        ));
    }
    if input["chance"] == true {
        return Some("probability".into());
    }
    None
}
pub fn summary(s: &str) -> String {
    let mut result = String::new();
    let mut gap = false;
    for c in s.chars() {
        if matches!(c, '\0'..='\x1f' | '\x7f' | '\u{2028}' | '\u{2029}') {
            gap = true;
            continue;
        }
        if gap {
            result.push(' ');
            gap = false
        }
        result.push(c);
    }
    let mut len = 0;
    result
        .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
        .chars()
        .take_while(|c| {
            len += c.len_utf16();
            len <= 60
        })
        .collect()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keyword_boundaries() {
        let mut v = json!({"triggers":{"keywords":["dS","大肥鱼"]},"text":"ADS DS1 dS_"});
        assert_eq!(wake(&v), None);
        v["text"] = json!("叫DS吧");
        assert_eq!(wake(&v).unwrap(), "keyword:dS");
        v["text"] = json!("大肥鱼");
        assert_eq!(wake(&v).unwrap(), "keyword:大肥鱼");
    }
}
