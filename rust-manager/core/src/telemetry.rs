//! Closed schema for ephemeral diagnostic rows. Never copy a message or error string.
use serde_json::{json, Value};
pub const FIELDS: [&str; 8] = [
    "queue",
    "prepare",
    "memory",
    "firstToken",
    "modelComplete",
    "send",
    "gateway",
    "total",
];
pub fn clean(raw: &Value, native: bool, seq: u64) -> Value {
    let mut row = json!({"seq":seq,"engine":if native{"rust"}else{"adapter"}});
    for (key, options) in [
        ("lane", &["fast", "dsh", "tool", "policy"][..]),
        ("kind", &["private", "group"][..]),
        (
            "outcome",
            &[
                "confirmed",
                "scheduled",
                "silent",
                "failed",
                "unknown",
                "handled",
                "duplicate",
                "recalled",
            ][..],
        ),
    ] {
        let s = raw[key].as_str().unwrap_or_default();
        row[key] = json!(if options.contains(&s) { s } else { "unknown" });
    }
    if raw["fallback"] == true {
        row["fallback"] = json!(true)
    }
    for name in FIELDS {
        if let Some(ms) = raw[name].as_u64().filter(|&x| x <= 86400000) {
            row[name] = json!(ms)
        }
    }
    row
}
#[cfg(test)]
#[test]
fn only_anonymous_milliseconds() {
    let raw = json!({"seq":100,"kind":"secret","lane":"secret","outcome":"confirmed","url":"secret","engine":"rust","send":-1,"total":15});
    let row = clean(&raw, false, 3);
    assert_eq!(
        row,
        json!({"seq":3,"kind":"unknown","lane":"unknown","engine":"adapter","outcome":"confirmed","total":15})
    );
}
