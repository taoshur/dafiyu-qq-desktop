use super::*;
use futures_util::{SinkExt, StreamExt};
use napi_derive::napi;
use std::sync::LazyLock;
use tokio::{
    sync::{mpsc, oneshot, Mutex as AsyncMutex},
    time::timeout,
};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message},
};
use url::Url;

pub(super) fn local(url: &str, scheme: &str) -> Result<Url> {
    let u = Url::parse(url).map_err(|_| err("invalid endpoint"))?;
    if u.scheme() != scheme
        || !matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
        || !u.username().is_empty()
        || u.password().is_some()
        || u.fragment().is_some()
    {
        return Err(err("仅支持本地服务"));
    }
    Ok(u)
}
// Never follow a redirect carrying the gateway token, or retry ambiguous sends.
pub(super) static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .pool_max_idle_per_host(4)
        .pool_idle_timeout(Duration::from_secs(45))
        .tcp_nodelay(true)
        .timeout(Duration::from_secs(15))
        .build()
        .expect("HTTP client")
});
#[napi]
pub async fn send_onebot(base: String, action: String, token: String, body: String) -> Result<V> {
    if !matches!(action.as_str(), "send_private_msg" | "send_group_msg") {
        return Err(err("unknown action"));
    }
    let url = local(&format!("{}/{action}", base.trim_end_matches('/')), "http")?;
    // Preserve per-chat ordering in the bridge. Limit only independent local HTTP sends.
    static SLOTS: LazyLock<tokio::sync::Semaphore> =
        LazyLock::new(|| tokio::sync::Semaphore::new(8));
    let _slot = timeout(Duration::from_secs(3), SLOTS.acquire())
        .await
        .map_err(|_| err("发送队列已满"))?
        .map_err(err)?;
    let mut r = HTTP
        .post(url)
        .header("content-type", "application/json")
        .body(body);
    if !token.is_empty() {
        r = r.bearer_auth(token)
    }
    let mut response = r
        .send()
        .await
        .map_err(|_| err("OneBot 发送未确认，请核对发送记录"))?;
    let status = response.status();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| err("OneBot 响应中断"))? {
        if bytes.len() + chunk.len() > 1024 * 1024 {
            return Err(err("OneBot 响应过大"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let parsed: V =
        serde_json::from_slice(&bytes).map_err(|_| err(format!("OneBot 响应异常 {status}")))?;
    if !status.is_success() || parsed["status"] != "ok" || parsed["retcode"] != 0 {
        return Err(err(format!(
            "OneBot {action} 失败 {status}, retcode={}",
            parsed["retcode"].as_i64().unwrap_or(-1)
        )));
    }
    Ok(parsed["data"].clone())
}

#[napi]
pub struct Channel {
    out: mpsc::Sender<String>,
    input: AsyncMutex<mpsc::Receiver<V>>,
    stop: Mutex<Option<oneshot::Sender<()>>>,
}
#[napi]
impl Channel {
    #[napi]
    pub fn write(&self, s: String) -> Result<()> {
        if s.len() > 32 << 20 {
            return Err(err("WebSocket 帧过大"));
        }
        self.out
            .try_send(s)
            .map_err(|_| err("WebSocket 已关闭或发送队列已满"))
    }
    #[napi]
    pub async fn next_frames(&self) -> Vec<V> {
        // Never wait to fill a batch. Keep the existing four-frame backpressure.
        let mut rx = self.input.lock().await;
        let Some(first) = rx.recv().await else {
            return Vec::new();
        };
        let mut frames = vec![first];
        while frames.len() < 4 {
            match rx.try_recv() {
                Ok(frame) => frames.push(frame),
                Err(_) => break,
            }
        }
        frames
    }
    #[napi]
    pub async fn next_frame(&self) -> Option<V> {
        self.input.lock().await.recv().await
    }
    #[napi]
    pub fn stop(&self) {
        if let Ok(mut guard) = self.stop.lock() {
            guard.take();
        }
    }
}

#[napi]
pub async fn open_channel(endpoint: String, cookie: String) -> Result<Channel> {
    let u = local(&endpoint, "ws")?;
    let mut req = u
        .as_str()
        .into_client_request()
        .map_err(|_| err("WebSocket 请求错误"))?;
    if !cookie.is_empty() {
        req.headers_mut()
            .insert("cookie", cookie.parse().map_err(|_| err("无效会话头"))?);
    }
    let cfg = WebSocketConfig::default()
        .max_frame_size(Some(32 << 20))
        .max_message_size(Some(32 << 20));
    let (mut socket, _) = timeout(
        Duration::from_secs(10),
        connect_async_with_config(req, Some(cfg), true),
    )
    .await
    .map_err(|_| err("WebSocket 连接超时"))?
    .map_err(|e| match e {
        tokio_tungstenite::tungstenite::Error::Http(r) => {
            err(format!("WebSocket HTTP {}", r.status()))
        }
        _ => err("WebSocket 连接失败"),
    })?;
    let (out, mut queue) = mpsc::channel::<String>(32);
    let (tx, rx) = mpsc::channel::<V>(4);
    let (stop, end) = oneshot::channel::<()>();
    tokio::spawn(async move {
        let pump = async {
            loop {
                let msg = tokio::select! {
                s=queue.recv()=>{let Some(text)=s else{break};
                if !matches!(timeout(Duration::from_secs(15),socket.send(Message::Text(text.into()))).await,Ok(Ok(()))){break} continue;},
                frame=socket.next()=>frame
                };
                let frame = match msg {
                    Some(Ok(Message::Text(t))) => json!({"data":t.as_str()}),
                    Some(Ok(Message::Binary(b))) => match String::from_utf8(b.to_vec()) {
                        Ok(s) => json!({"data":s}),
                        Err(_) => break,
                    },
                    Some(Ok(Message::Close(c))) => {
                        let close = c
                            .map(|f| json!({"code":u16::from(f.code),"reason":f.reason.as_str()}))
                            .unwrap_or(json!({"code":1005}));
                        let _ = tx.send(close).await;
                        break;
                    }
                    Some(Ok(Message::Ping(_))) => {
                        if socket.flush().await.is_err() {
                            break;
                        }
                        continue;
                    }
                    Some(Ok(_)) => continue,
                    _ => break,
                };
                if tx.send(frame).await.is_err() {
                    break;
                }
            }
        };
        tokio::select! {_ = end=>{}, _ = pump=>{}}
        let _ = timeout(Duration::from_secs(1), socket.close(None)).await;
    });
    Ok(Channel {
        out,
        input: AsyncMutex::new(rx),
        stop: Mutex::new(Some(stop)),
    })
}

// Bridge tools use a different trust boundary than the QQ gateway.
// Mark every call as an agent call, including calls without a session token.
#[napi]
pub async fn agent_request(
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body: Option<String>,
    timeout_ms: u32,
) -> Result<V> {
    let url = local(&url, "http")?;
    if url.host_str() != Some("127.0.0.1") || !url.path().starts_with("/api/") {
        return Err(err("invalid agent endpoint"));
    }
    let mut r = match method.as_str() {
        "GET" => HTTP.get(url),
        "POST" => HTTP.post(url),
        _ => return Err(err("invalid agent method")),
    };
    for (key, val) in headers {
        if matches!(
            key.as_str(),
            "x-agent-token" | "x-console-token" | "content-type"
        ) {
            r = r.header(key, val);
        }
    }
    if let Some(data) = body {
        r = r.body(data)
    }
    let mut res = r
        .header("x-agent-call", "1")
        .timeout(Duration::from_millis(timeout_ms.clamp(1, 3600000) as u64))
        .send()
        .await
        .map_err(|_| err("桥接工具请求中断，未重试"))?;
    let status = res.status().as_u16();
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| err("桥接工具响应中断"))? {
        if data.len() + chunk.len() > 48 << 20 {
            return Err(err("工具返回体过大"));
        }
        data.extend_from_slice(&chunk)
    }
    let body: V = serde_json::from_slice(&data).map_err(|_| err("桥接工具响应不是 JSON"))?;
    Ok(json!({"status":status,"body":body}))
}
