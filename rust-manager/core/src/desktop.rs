use super::*;
use napi_derive::napi;
use regex::Regex;
use sha2::{Digest, Sha256};
use std::sync::LazyLock;
use tokio::io::AsyncReadExt;
#[napi]
pub async fn hash_file(file: String) -> Result<String> {
    let mut f = tokio::fs::File::open(file).await.map_err(err)?;
    let mut buf = vec![0; 65536];
    let mut h = Sha256::new();
    loop {
        let n = f.read(&mut buf).await.map_err(err)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n])
    }
    Ok(format!("{:X}", h.finalize()))
}
#[napi]
pub fn release_asset(assets: Vec<V>, name: String) -> Option<V> {
    assets
        .into_iter()
        .find(|a| a["name"] == name && a["state"] == "uploaded")
}
#[napi]
pub fn trusted_digest(value: String) -> bool {
    let t = value.trim();
    t.len() == 71
        && t.get(..7)
            .is_some_and(|s| s.eq_ignore_ascii_case("sha256:"))
        && t[7..].bytes().all(|c| c.is_ascii_hexdigit())
}
#[napi]
pub fn allowed_download(value: String) -> bool {
    url::Url::parse(&value).is_ok_and(|u| {
        u.scheme() == "https"
            && u.username().is_empty()
            && u.password().is_none()
            && u.port().is_none()
            && u.host_str().is_some_and(|h| {
                ["github.com", "githubusercontent.com"]
                    .iter()
                    .any(|d| h == *d || h.ends_with(&format!(".{d}")))
            })
    })
}
#[napi]
pub fn filter_video(
    has_id: bool,
    title: String,
    duration: f64,
    comments: f64,
    min_duration: f64,
    short: f64,
    low: f64,
) -> V {
    let reason = if !has_id {
        "missing-id"
    } else if title.is_empty() {
        "no-caption"
    } else if duration > 0. && duration < min_duration {
        "too-short"
    } else if (title.encode_utf16().count() as f64) < short && comments < low {
        "too-little-evidence"
    } else {
        ""
    };
    json!({"keep":reason.is_empty(),"reason":reason})
}
#[napi]
pub fn video_score(likes: f64, collect: f64, share: f64, comments: f64, title: String) -> f64 {
    let bounded = |n: f64, max: f64| (n / likes.max(1.) / max).clamp(0., 1.);
    bounded(collect, 0.5) * 0.4
        + bounded(share, 0.3) * 0.3
        + bounded(comments, 0.2) * 0.2
        + (title.encode_utf16().count() as f64 / 80.).min(1.) * 0.1
}
#[napi]
pub fn video_judge(score: f64, min: f64, text: String) -> V {
    let worth = score >= min;
    let category = if text.contains(['猫', '狗', '萌', '宠']) {
        "萌"
    } else if text.contains('笑') || text.contains("沙雕") {
        "好笑"
    } else if text.contains('学') || ["教程", "知识", "英语"].iter().any(|v| text.contains(v))
    {
        "涨知识"
    } else {
        "共鸣"
    };
    json!({"worth":worth,"category":category,"confidence":if worth{(0.55+score).min(0.9)}else{0.2}})
}
#[napi]
pub fn interest(text: String) -> V {
    static RULES: LazyLock<[Regex; 3]> = LazyLock::new(|| {
        [
 "你要|你应该|以后你|必须喜欢|给我喜欢|命令你|帮我(玩|试|测试|看看|试试)|你去(玩|试)|去玩(一下|玩|看)?|试试看|试玩|测试一下|给我(玩|试)",
 "不喜欢|讨厌|没意思|腻了|不想玩|不想看|无聊死",
 "攻略|怎么玩|研究|查一下|搜一下|教程|机制|玩法|出装|流派"
 ].map(|s|Regex::new(s).unwrap())
    });
    if text.trim().is_empty() {
        return V::Null;
    }
    let (kind, weight) = [
        ("instruction", 0.),
        ("dislike", -1.),
        ("explore", 0.5),
        ("mention", 0.),
    ][RULES.iter().position(|r| r.is_match(&text)).unwrap_or(3)];
    json!({"kind":kind,"weight":weight})
}
#[napi]
pub fn inbox(inbox: V) -> Result<Vec<V>> {
    let invalid = || err("invalid session inbox projection");
    let obj = inbox.as_object().ok_or_else(invalid)?;
    let mut items = Vec::new();
    for name in ["next-turn", "next-step"] {
        if let Some(list) = obj.get(name) {
            items.extend_from_slice(list.as_array().ok_or_else(invalid)?)
        }
    }
    Ok(items)
}

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use tokio::io::AsyncWriteExt;
#[napi]
#[derive(Default)]
pub struct Download {
    started: AtomicBool,
    received: AtomicU64,
    total: AtomicU64,
    stop: tokio::sync::Notify,
}
#[napi]
impl Download {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }
    #[napi]
    pub fn cancel(&self) {
        self.stop.notify_one()
    }
    #[napi]
    pub fn progress(&self) -> V {
        json!({"received":self.received.load(Relaxed),"total":self.total.load(Relaxed)})
    }
    #[napi]
    pub async fn run(&self, url: String, path: String) -> Result<V> {
        if self.started.swap(true, Relaxed) {
            return Err(err("更新已开始"));
        }
        let transfer = async {
            let client = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .user_agent("dafiyu-updater")
                .connect_timeout(Duration::from_secs(20))
                .read_timeout(Duration::from_secs(30))
                .timeout(Duration::from_secs(600))
                .build()
                .map_err(err)?;
            let mut u = url::Url::parse(&url).map_err(err)?;
            for _ in 0..=5 {
                if !allowed_download(u.to_string()) {
                    return Err(err("拒绝非 GitHub 下载地址"));
                }
                let mut response = client
                    .get(u.clone())
                    .send()
                    .await
                    .map_err(|e| err(e.without_url()))?;
                if response.status().is_redirection() {
                    let next = response
                        .headers()
                        .get("location")
                        .and_then(|v| v.to_str().ok())
                        .ok_or_else(|| err("重定向地址缺失"))?;
                    u = u.join(next).map_err(err)?;
                    continue;
                }
                if response.status().as_u16() != 200 {
                    return Err(err(format!("更新下载失败 {}", response.status())));
                }
                let total = response.content_length().unwrap_or_default();
                const LIMIT: u64 = 512 << 20;
                if total > LIMIT {
                    return Err(err("更新文件过大"));
                }
                self.total.store(total, Relaxed);
                let mut file = tokio::fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&path)
                    .await
                    .map_err(err)?;
                let mut received = 0;
                while let Some(chunk) = response.chunk().await.map_err(|e| err(e.without_url()))? {
                    received += chunk.len() as u64;
                    if received > LIMIT {
                        return Err(err("更新文件超过限制"));
                    }
                    file.write_all(&chunk).await.map_err(err)?;
                    self.received.store(received, Relaxed);
                }
                file.flush().await.map_err(err)?;
                if received == 0 || (total != 0 && received != total) {
                    return Err(err("更新包大小不符"));
                }
                return Ok(json!({"bytes":received,"total":total}));
            }
            Err(err("重定向次数过多"))
        };
        tokio::select! {biased; _=self.stop.notified()=>Err(err("已取消")),r=transfer=>r}
    }
}
#[napi]
pub fn quiet_now(minute: u32, windows: Vec<String>) -> bool {
    static TIME: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^([0-9]{1,2}):([0-9]{2})\s*-\s*([0-9]{1,2}):([0-9]{2})$").unwrap()
    });
    windows.iter().any(|w| {
        let Some(c) = TIME.captures(w.trim()) else {
            return false;
        };
        let [h, m, hh, mm] = [1usize, 2, 3, 4].map(|i| c[i].parse::<u32>().unwrap_or(99));
        if h > 23 || m > 59 || hh > 23 || mm > 59 {
            return false;
        }
        let (a, b) = (60 * h + m, 60 * hh + mm);
        if a < b {
            minute >= a && minute < b
        } else {
            minute >= a || minute < b
        }
    })
}
