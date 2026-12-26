//! Per-request cancellation. Never replay a completion or forward credentials after a redirect.
use super::{err, json, Duration, Result, V};
use futures_util::StreamExt;
use std::{sync::LazyLock, time::Instant};

use url::Url;
static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .no_proxy()
        .pool_max_idle_per_host(6)
        .pool_idle_timeout(Duration::from_secs(90))
        .tcp_nodelay(true)
        .build()
        .expect("model transport")
});
#[allow(dead_code)]
pub(super) fn warm_client() {
    LazyLock::force(&CLIENT);
}
const LIMIT: usize = 4 * 1024 * 1024;

#[derive(Default)]
struct Stream {
    pending: Vec<u8>,
    content: String,
    meta: V,
    first: Option<u64>,
    done: bool,
    event: String,
}
impl Stream {
    fn consume(&mut self, line: &[u8], ms: u64) -> Result<()> {
        let line = std::str::from_utf8(line)
            .map_err(|_| err("invalid event encoding"))?
            .trim_end_matches('\r')
            .trim_start_matches('\u{feff}');
        if let Some(part) = line.strip_prefix("data:") {
            if !self.event.is_empty() {
                self.event.push('\n');
            }
            self.event.push_str(part.trim_start());
        } else if line.is_empty() && !self.event.is_empty() {
            let raw = std::mem::take(&mut self.event);
            if raw.trim() == "[DONE]" {
                self.done = true;
                return Ok(());
            }
            let v: V = serde_json::from_str(&raw).map_err(|_| err("invalid model event"))?;
            if !v["error"].is_null() {
                return Err(err("model returned error"));
            }
            if let Some(t) = v["choices"][0]["delta"]["content"]
                .as_str()
                .filter(|t| !t.is_empty())
            {
                self.first.get_or_insert(ms);
                self.content.push_str(t);
            }
            for k in ["usage", "model", "created"] {
                if !v[k].is_null() {
                    self.meta[k] = v[k].clone()
                }
            }
        }
        Ok(())
    }
    fn feed(&mut self, bytes: &[u8], ms: u64) -> Result<()> {
        // Scan each new byte once. A long line delivered in tiny pieces must
        // not keep rescanning or copying its accumulated prefix.
        for part in bytes.split_inclusive(|b| *b == b'\n') {
            let Some(line) = part.strip_suffix(b"\n") else {
                self.pending.extend_from_slice(part);
                break;
            };
            if self.pending.is_empty() {
                self.consume(line, ms)?;
            } else {
                let mut joined = std::mem::take(&mut self.pending);
                joined.extend_from_slice(line);
                self.consume(&joined, ms)?;
                joined.clear();
                self.pending = joined;
            }
            if self.done {
                break;
            }
        }
        Ok(())
    }
}
pub(super) async fn perform(base: String, token: String, body: String) -> Result<V> {
    let url = Url::parse(&base).map_err(|_| err("invalid model endpoint"))?;
    if !(url.scheme() == "https"
        || (url.scheme() == "http"
            && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(err("invalid model endpoint"));
    }
    let started = Instant::now();
    let resp = CLIENT
        .post(format!("{}/chat/completions", base.trim_end_matches('/')))
        .bearer_auth(token)
        .header("content-type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|_| err("model connection failed"))?;
    if !resp.status().is_success() {
        return Err(err(format!("model HTTP {}", resp.status().as_u16())));
    }
    let sse = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| {
            s.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("text/event-stream")
        });
    let mut stream = resp.bytes_stream();
    let mut raw = Vec::new();
    let mut parser = Stream::default();
    let mut size = 0;
    let ms = || started.elapsed().as_millis() as u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| err("model response interrupted"))?;
        size += chunk.len();
        if size > LIMIT {
            return Err(err("model response too large"));
        }
        if sse {
            parser.feed(&chunk, ms())?;
            if parser.done {
                break;
            }
        } else {
            raw.extend_from_slice(&chunk)
        }
    }
    let data = if sse {
        if !parser.done {
            parser.feed(b"\n\n", ms())?
        }
        if !parser.done {
            return Err(err("incomplete model stream"));
        }
        let mut v = parser.meta;
        v["choices"] = json!([{"message":{"content":parser.content}}]);
        v
    } else {
        serde_json::from_slice::<V>(&raw).map_err(|_| err("invalid model JSON"))?
    };
    let mut trace = json!({"firstMs":parser.first,"completeMs":ms(),"streamed":sse});
    trace["data"] = data;
    Ok(trace)
}

#[cfg(test)]
mod fragmented_stream {
    use super::Stream;
    #[test]
    fn partial_lines_and_multibyte_tokens() {
        let expected = "很长的消息🐟".repeat(4096);
        let data=format!("data: {{\"choices\":[{{\"delta\":{{\"content\":\"{expected}\"}}}}]}}\r\n\r\ndata: [DONE]\n\n");
        for step in [1, 7, 8192, data.len()] {
            let mut parser = Stream::default();
            for part in data.as_bytes().chunks(step) {
                parser.feed(part, 42).unwrap()
            }
            assert!(parser.done && parser.pending.is_empty());
            assert_eq!(parser.content, expected);
            assert_eq!(parser.first, Some(42));
        }
    }
}
