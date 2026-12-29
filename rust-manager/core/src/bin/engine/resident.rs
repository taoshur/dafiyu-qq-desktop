//! Rust owns the public listener, gateway, lock, stop capability and alarm clock.
//! A versioned compatibility worker borrows live events through anonymous pipes.
use super::*;
use futures_util::{SinkExt, StreamExt};
use std::{
    io::ErrorKind,
    os::windows::io::{AsRawHandle, OwnedHandle},
    process::Stdio,
    sync::atomic::{AtomicUsize, Ordering},
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    net::{windows::named_pipe::ClientOptions, TcpStream},
    process::{Child, ChildStdin, Command},
    sync::mpsc,
    task::JoinSet,
};
use tokio_tungstenite::tungstenite::Message;
use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
#[path = "console.rs"]
mod console;
#[path = "direct.rs"]
mod direct;
#[path = "../../telemetry.rs"]
mod telemetry;
fn record(status: &Status, native: bool, raw: V) {
    let mut s = status.lock().unwrap();
    let seq = s["routeSeq"].as_u64().unwrap_or(0).saturating_add(1);
    s["routeSeq"] = json!(seq);
    if !s["routes"].is_array() {
        s["routes"] = json!([])
    }
    let rows = s["routes"].as_array_mut().unwrap();
    if rows.len() >= 128 {
        rows.remove(0);
    }
    rows.push(telemetry::clean(&raw, native, seq));
}
#[path = "feeds.rs"]
mod feeds;
#[path = "growth.rs"]
mod growth;
#[path = "warmth.rs"]
mod warmth;
type Tx = mpsc::Sender<Event>;
enum Event {
    Message(V),
    Answer(String, String, Option<V>),
    Note(Box<direct::notes::Note>),
    Extraction(Result<(usize, u32)>),
    Fallback(V),
    Api(TcpStream, Vec<u8>),
    Worker(u32, V),
    Lost(u32),
    Alarm(&'static str),
    FeedPoll(Box<Result<feeds::Poll>>),
    FeedItems(V),
    Growth(Option<usize>),
    Online,
    Offline,
}
struct Worker {
    child: Child,
    input: ChildStdin,
    _guard: OwnedHandle,
    pipe: String,
    ready: bool,
    exiting: bool,
    since: Instant,
    open: Arc<AtomicUsize>,
}
fn command(res: &Path) -> Command {
    let mut c = Command::new(res.join("SnowLuma/node.exe"));
    c.env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("DAFIYU_BRIDGE_STOP_KEY")
        .env_remove("DAFIYU_TASK_ID")
        .env("DAFIYU_NATIVE", "1")
        .creation_flags(0x08000000)
        .kill_on_drop(true)
        .stderr(Stdio::null());
    c
}
fn nonce() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| err("无法创建进程通道"))?;
    Ok(bytes.iter().map(|v| format!("{v:02x}")).collect())
}
impl Worker {
    async fn start(res: &Path, events: Tx, agenda: &V) -> Result<Self> {
        let secret = nonce()?;
        let pipe = format!(r"\\.\pipe\dafiyu-compat-{secret}");
        let mut child = command(res)
            .arg("--max-semi-space-size=2")
            .arg("--optimize-for-size")
            .arg("--import")
            .arg(
                url::Url::from_file_path(res.join("full-engine.mjs"))
                    .map_err(|_| err("运行组件路径无效"))?
                    .as_str(),
            )
            .arg(std::env::current_dir().map_err(err)?.join("src/bridge.js"))
            .env("DAFIYU_TASK_ID", &secret)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(err)?;
        let guard = tools::contain(&child)?;
        let id = child.id().ok_or_else(|| err("工作进程启动失败"))?;
        let stdout = child.stdout.take().unwrap();
        let input = child.stdin.take().unwrap();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Some(payload) = line.strip_prefix(&secret) {
                    if let Ok(v) = serde_json::from_str::<V>(payload) {
                        if events.send(Event::Worker(id, v)).await.is_err() {
                            return;
                        }
                    }
                }
            }
            let _ = events.send(Event::Lost(id)).await;
        });
        let mut worker = Self {
            child,
            input,
            _guard: guard,
            pipe,
            ready: false,
            exiting: false,
            since: Instant::now(),
            open: Arc::new(AtomicUsize::new(0)),
        };
        worker.write(json!({"agenda":agenda})).await?;
        Ok(worker)
    }
    async fn write(&mut self, v: V) -> Result<()> {
        let mut bytes = v.to_string().into_bytes();
        bytes.push(b'\n');
        timeout(Duration::from_secs(4), self.input.write_all(&bytes))
            .await
            .map_err(|_| err("工作进程超时"))?
            .map_err(err)
    }
    async fn submit(&mut self, data: V) -> bool {
        if self.write(data).await.is_ok() {
            return true;
        }
        // The pipe might have accepted a partial or a complete frame. Its
        // outcome is unknown. Do not replay it or discard the rest of the queue.
        self.exiting = true;
        log("兼容进程连接中断，未重发结果未知的请求");
        let _ = self.child.start_kill();
        false
    }
    fn relay(&self, mut stream: TcpStream, request: Vec<u8>) {
        let Some(pid) = self.child.id() else { return };
        let path = self.pipe.clone();
        let pending = self.open.clone();
        pending.fetch_add(1, Ordering::Relaxed);
        tokio::spawn(async move {
            let _ = timeout(Duration::from_secs(600), async {
                let mut backend = loop {
                    match ClientOptions::new().open(&path) {
                        Ok(p) => break p,
                        Err(e)
                            if e.raw_os_error() == Some(231) || e.kind() == ErrorKind::NotFound =>
                        {
                            tokio::time::sleep(Duration::from_millis(20)).await
                        }
                        _ => return,
                    }
                };
                let mut owner = 0;
                if unsafe { GetNamedPipeServerProcessId(backend.as_raw_handle(), &mut owner) } == 0
                    || owner != pid
                {
                    return;
                }
                if backend.write_all(&request).await.is_ok() {
                    let _ = tokio::io::copy_bidirectional(&mut stream, &mut backend).await;
                }
            })
            .await;
            pending.fetch_sub(1, Ordering::Relaxed);
        });
    }
}
async fn response(mut socket: TcpStream, code: &str, body: String) {
    let head=format!("HTTP/1.1 {code}\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",body.len());
    let _ = socket.write_all(head.as_bytes()).await;
    let _ = socket.write_all(body.as_bytes()).await;
}
fn activity_tail() -> String {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut file) = fs::File::open("state/qq-activity.log") else {
        return String::new();
    };
    let start = file
        .metadata()
        .map(|m| m.len().saturating_sub(256 * 1024))
        .unwrap_or(0);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return String::new();
    }
    let mut bytes = Vec::new();
    if file.take(256 * 1024).read_to_end(&mut bytes).is_err() {
        return String::new();
    }
    let raw = String::from_utf8_lossy(&bytes);
    let mut tail = raw
        .lines()
        .skip(usize::from(start != 0))
        .filter(|x| !x.is_empty())
        .collect::<Vec<_>>();
    if tail.len() > 100 {
        tail.drain(..tail.len() - 100);
    }
    tail.join("\n")
}
async fn client(mut socket: TcpStream, port: u16, status: Status, events: Tx) {
    let mut data = vec![0; 16384];
    let mut n = 0;
    loop {
        let Ok(size) = socket.read(&mut data[n..]).await else {
            return;
        };
        if size == 0 {
            return;
        }
        n += size;
        if data[..n].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    data.truncate(n);
    let end = data.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let Ok(head) = std::str::from_utf8(&data[..end]) else {
        return;
    };
    let mut lines = head.split("\r\n");
    let req = lines.next().unwrap_or_default();
    let mut hosts = 0;
    let mut private = false;
    let mut token_header = None;
    let mut compact_status = false;
    for line in lines {
        let Some((k, v)) = line.split_once(':') else {
            return;
        };
        if k.trim() != k {
            return;
        }
        match k.to_ascii_lowercase().as_str() {
            "host" => {
                hosts += 1;
                if !["localhost", "127.0.0.1", "[::1]"]
                    .iter()
                    .any(|h| v.trim().eq_ignore_ascii_case(&format!("{h}:{port}")))
                {
                    return response(socket, "403 Forbidden", "{}".into()).await;
                }
            }
            "x-dafiyu-status" => compact_status = v.trim() == "metrics",
            "x-console-token" => {
                if token_header.is_some() {
                    return;
                }
                token_header = Some(v.trim())
            }
            "x-agent-token" | "x-agent-call" | "origin" => private = true,
            _ => {}
        }
    }
    if hosts != 1 {
        return;
    }
    let activity = req == "GET /api/socialV2/activity HTTP/1.1";
    let projection = console::route(req);
    if (projection.is_some() || activity || req == "GET /api/status HTTP/1.1") && !private {
        let config = read("config.json");
        let key = config.as_ref().ok().and_then(|cfg| token(cfg).ok());
        if !key.is_some_and(|s| {
            token_header.is_some_and(|v| {
                s.len() == v.len()
                    && s.bytes().zip(v.bytes()).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0
            })
        }) {
            return response(socket, "403 Forbidden", "{}".into()).await;
        }
        let mut current = status.lock().unwrap().clone();
        if let Some(target) = projection {
            if current["nativeDispatch"] == true && current["adapterRunning"] == false {
                if let Ok(c) = config {
                    let endpoint = target.to_owned();
                    // Large histories shouldn't block the gateway or the async runtime.
                    if let Ok(Some(value)) =
                        tokio::task::spawn_blocking(move || console::projection(&endpoint, &c))
                            .await
                    {
                        return response(socket, "200 OK", value.to_string()).await;
                    }
                }
            }
            let _ = events.send(Event::Api(socket, data)).await;
            return;
        }
        if activity && current["adapterRunning"] != true {
            return response(
                socket,
                "200 OK",
                json!({"ok":true,"paused":current["socialV2Paused"]}).to_string(),
            )
            .await;
        }
        if activity {
            let _ = events.send(Event::Api(socket, data)).await;
            return;
        }
        current.as_object_mut().unwrap().remove("boundAccount");
        if compact_status {
            // Desktop probes never display chat log text. Leave the console contract intact.
            current.as_object_mut().unwrap().remove("activity");
        } else {
            current["activity"] = json!(activity_tail());
        }
        let body = current.to_string();
        return response(socket, "200 OK", body).await;
    }
    // Preserve the exact request, including the original Host and agent scope.
    let _ = events.send(Event::Api(socket, data)).await;
}
async fn serve(listener: TcpListener, port: u16, status: Status, events: Tx) {
    let limit = Arc::new(tokio::sync::Semaphore::new(24));
    while let Ok((socket, _)) = listener.accept().await {
        if let Ok(permit) = limit.clone().try_acquire_owned() {
            let future = client(socket, port, status.clone(), events.clone());
            tokio::spawn(async move {
                let _permit = permit;
                let _ = timeout(Duration::from_secs(3), future).await;
            });
        }
    }
}
async fn session(
    res: &Path,
    cfg: &V,
    events: &Tx,
    status: &Status,
    out: &mut mpsc::Receiver<V>,
) -> Result<()> {
    let url = gateway::endpoint(cfg)?;
    let mut socket = match timeout(Duration::from_secs(5), gateway::connect(&url, cfg)).await {
        Ok(Ok(s)) => s,
        _ => {
            if !cfg["snowluma"]["homeDir"].is_string() {
                return Err(err("网关未就绪"));
            }
            let found = timeout(
                Duration::from_secs(6),
                command(res)
                    .arg(res.join("resident.mjs"))
                    .arg("--endpoint")
                    .output(),
            )
            .await
            .map_err(|_| err("等待 WS 配置超时"))?
            .map_err(err)?;
            let data: V =
                serde_json::from_slice(&found.stdout).map_err(|_| err("WS 配置不可用"))?;
            let c = json!({"snowluma":data});
            let u = gateway::endpoint(&c)?;
            timeout(Duration::from_secs(5), gateway::connect(&u, &c))
                .await
                .map_err(|_| err("网关未就绪"))??
        }
    };
    let mut last = Instant::now();
    let began = last;
    let mut tick = tokio::time::interval(Duration::from_secs(10));
    let mut account = String::new();
    let mut early = VecDeque::<V>::new();
    let probe = nonce()?;
    socket
        .send(Message::Text(
            json!({"action":"get_login_info","params":{},"echo":probe})
                .to_string()
                .into(),
        ))
        .await
        .map_err(err)?;
    loop {
        tokio::select! {
        _=tick.tick()=>{
          if last.elapsed()>Duration::from_secs(100)||account.is_empty()&&began.elapsed()>Duration::from_secs(9){return Err(err("等待网关心跳超时"))}
        },
        Some(action)=out.recv()=>{
           timeout(Duration::from_secs(4),socket.send(Message::Text(action.to_string().into()))).await.map_err(|_|err("网关发送超时"))?.map_err(err)?;
        },
        raw=socket.next()=>{
           let msg=raw.ok_or_else(||err("连接断开"))?.map_err(err)?;last=Instant::now();
           if msg.is_close(){return Err(err("连接关闭"))}
           if !msg.is_text()||msg.len()>16*1024*1024{continue}
           let Ok(frame)=serde_json::from_slice::<V>(&msg.into_data())else{continue};
           if frame["echo"]==probe{
              account=scalar(&frame["data"]["user_id"]);
              if frame["retcode"]!=0||account.parse::<u64>().unwrap_or(0)==0{return Err(err("网关账号未就绪"))}
              {
                let mut state=status.lock().unwrap();
                if state["boundAccount"].as_str().is_some_and(|a|a!=account){return Err(err("账号已变更，请停止后重新核对配置"))}
                state["boundAccount"]=json!(account);
                state["snowluma"]=json!({"connected":true,"good":true,"accountOnline":true});
              }
              events.send(Event::Online).await.map_err(err)?;
              while let Some(v)=early.pop_front(){
                if scalar(&v["self_id"])==account && !(v["post_type"]=="message"&&scalar(&v["user_id"])==account){
                    events.send(Event::Message(v)).await.map_err(err)?;
                }
              }
              continue
           }
           if frame["meta_event_type"]=="heartbeat"{
             let mut s=status.lock().unwrap();
             for (k,f) in [("good","good"),("online","accountOnline")]{
               if frame["status"][k].is_boolean(){s["snowluma"][f]=frame["status"][k].clone()}
             }
             continue
           }
           if frame["post_type"]=="meta_event"{continue}
           if frame["post_type"].is_string() && account.is_empty(){
             if early.len()>=128{return Err(err("等待登录时网关积压"))}
             early.push_back(frame); continue
           }
           if frame["post_type"].is_string()&&!frame["self_id"].is_null()&&scalar(&frame["self_id"])!=account{continue}
           if frame["post_type"]=="message"&&(scalar(&frame["self_id"])!=account||scalar(&frame["user_id"])==account){continue}
           events.send(Event::Message(frame)).await.map_err(err)?;
        }
        }
    }
}
async fn gateway_loop(
    cfg: V,
    root: PathBuf,
    events: Tx,
    status: Status,
    mut out: mpsc::Receiver<V>,
) {
    loop {
        let _ = session(&root, &cfg, &events, &status, &mut out).await;
        status.lock().unwrap()["snowluma"] =
            json!({"connected":false,"accountOnline":false,"good":false});
        let _ = events.send(Event::Offline).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        while out.try_recv().is_ok() {}
    }
}

fn blank(cfg: &V) -> V {
    let role = optional("state/current-role.json").unwrap_or_default();
    let pkg = optional("package.json").unwrap_or_default();
    json!({"replyEnabled":cfg["socialV2"]["enabled"]!=false,"role":role["role"],"roleMode":role["mode"].as_str().unwrap_or("active"),
 "ownerQQ":cfg["ownerQQ"],"allowGroups":cfg["allow"]["groups"],"allowPrivate":cfg["allow"]["private"],
 "bridgeVersion":pkg["version"],"fixedSingingProtocol":pkg["dafiyuCapabilities"]["fixedSinging"],
 "socialV2Paused":optional("state/social-v2.json").unwrap_or_default()["paused"]==true,
 "nativeCore":env!("CARGO_PKG_VERSION"),"fullEngine":{"engine":"rust-resident","contract":1},
 "dshReady":false,"adapterRunning":false,"activity":[],"snowluma":{"connected":false,"accountOnline":false,"good":false},
 "fastStats":{"active":0,"queued":0,"sent":0,"failed":0,"routed":0,"attempted":0},"fastTimings":{"samples":0}})
}
fn overlay(status: &Status, data: &V, base: &V) {
    let mut s = status.lock().unwrap();
    if let Some(obj) = data.as_object() {
        for (k, v) in obj {
            s[k] = v.clone();
        }
    }
    if s["nativeDispatch"] == true {
        for field in ["attempted", "routed", "sent", "failed"] {
            if let Some(n) = data["fastStats"][field].as_u64() {
                s["fastStats"][field] =
                    json!(n.saturating_add(base["fastStats"][field].as_u64().unwrap_or_default()));
            }
        }
        if let Some(counters) = base["fullEngine"]["counters"].as_object() {
            for (field, value) in counters {
                if let Some(n) = value.as_u64() {
                    s["fullEngine"]["counters"][field] = json!(n.saturating_add(
                        data["fullEngine"]["counters"][field]
                            .as_u64()
                            .unwrap_or_default()
                    ));
                }
            }
        }
    }
    s["fullEngine"]["engine"] = json!("rust-resident");
}
// A reply reminder can sleep outside the adapter. Claim it once before handing
// control back. Its absence in a stale/crashed worker cannot replay a send.
fn claim_checks(agenda: &mut V, account: &str, at: i64) -> V {
    let mut checks = json!({});
    if let Some(map) = agenda.as_object_mut() {
        map.retain(|k, v| {
            let Some(tag) = k.strip_prefix("reply:") else {
                return true;
            };
            if let Some((who, key)) = tag.split_once(':') {
                if who == account
                    && !who.is_empty()
                    && key.split_once(':').is_some_and(|(kind, id)| {
                        matches!(kind, "private" | "group")
                            && id.parse::<u64>().is_ok_and(|id| id > 0)
                    })
                    && v.as_i64()
                        .is_some_and(|due| due >= at - 90000 && due <= at + 86400000)
                {
                    checks[key] = v.clone();
                }
            }
            false
        });
    }
    checks
}
#[test]
fn check_expiry_and_isolation() {
    let mut a = json!({"reply:11:private:22":101000,"reply:22:group:33":102000,"reply:11:group:2":1,"sleep:private:22":9999});
    assert_eq!(
        claim_checks(&mut a, "11", 100000),
        json!({"private:22":101000})
    );
    assert_eq!(a, json!({"sleep:private:22":9999}));
    assert_eq!(claim_checks(&mut a, "11", 100000), json!({}));
}
// The worker borrows the entire state file. While delivery is already in flight,
// spend at most three free slots on unrelated texts before yielding to media.
const MEDIA_BYPASS: usize = 3;

enum Admission {
    Accepted,
    Busy,
    Handoff,
}

fn dispatch_ready(
    waiting: &mut VecDeque<Event>,
    account: &str,
    budget: &mut usize,
    mut admit: impl FnMut(&V, &str, &str, bool) -> Admission,
) {
    let mut held = std::collections::HashSet::new();
    let mut media = false;
    let mut i = 0;
    while i < waiting.len() {
        let f = match &waiting[i] {
            Event::Alarm("feeds" | "growth" | "friends" | "memory" | "maintenance")
            | Event::FeedItems(_) => {
                i += 1;
                continue;
            }
            Event::Message(f) if f["post_type"] == "message" => f,
            _ => break,
        };
        let Some((key, mid)) = direct::identity(f) else {
            break;
        };
        let private_media = f["message_type"] == "private"
            && !account.is_empty()
            && scalar(&f["self_id"]) == account
            && scalar(&f["user_id"]) != account
            && f["message"].as_array().is_some_and(|parts| {
                !parts.is_empty()
                    && parts
                        .iter()
                        .all(|p| matches!(p["type"].as_str(), Some("image" | "face")))
            });
        if private_media && *budget == 0 {
            // Preserve duplicate suppression, even when the worker can start now.
            if !held.contains(&key) && matches!(admit(f, &key, &mid, false), Admission::Accepted) {
                waiting.remove(i);
                continue;
            }
            break;
        }
        if private_media {
            media = true;
        } else if !held.contains(&key) {
            if media && (*budget == 0 || f["message_type"] != "private" || !direct::ordinary_text(f)) {
                break;
            }
            match admit(f, &key, &mid, media) {
                Admission::Accepted => {
                    if media {
                        *budget -= 1;
                    }
                    waiting.remove(i);
                    continue;
                }
                Admission::Handoff => break,
                Admission::Busy => (),
            }
        }
        // Later messages must not overtake an earlier turn of the same chat.
        held.insert(key);
        i += 1;
    }
}

#[test]
fn independent_messages_respect_media_order_and_budget() {
    let msg = |uid, id, kind, text: &str| {
        Event::Message(json!({"post_type":"message",
        "message_type":"private","user_id":uid,"self_id":9,"message_id":id,
        "message":[{"type":kind,"data":{"text":text}}]}))
    };
    let text = |uid, id| msg(uid, id, "text", "早安");
    let mut q = VecDeque::from([msg(1, 1, "image", ""), text(1, 2), text(2, 3), text(3, 4)]);
    let mut seen = Vec::new();
    let mut budget = 1;
    for _ in 0..2 {
        dispatch_ready(&mut q, "9", &mut budget, |f, _, _, _| {
            if f["message_id"] == 1 {
                return Admission::Handoff;
            }
            seen.push(f["message_id"].clone());
            Admission::Accepted
        });
    }
    assert_eq!(seen, vec![json!(3)]);
    assert_eq!(q.len(), 3);
    assert_eq!(budget, 0);
    dispatch_ready(&mut q, "9", &mut budget, |f, _, _, _| {
        assert_eq!(f["message_id"], 1);
        Admission::Busy
    });
    assert_eq!(q.len(), 3);
    for barrier in [
        Event::Alarm("stop"),
        Event::Fallback(json!({})),
        Event::Message(json!({"post_type":"notice"})),
        msg(4, 6, "text", "/指令"),
    ] {
        let mut pending = VecDeque::from([msg(1, 5, "face", ""), barrier, text(2, 7)]);
        dispatch_ready(&mut pending, "9", &mut { MEDIA_BYPASS }, |_, _, _, _| {
            panic!("crossed barrier")
        });
    }
    let mut busy = VecDeque::from([text(1, 8), text(1, 9), text(2, 10)]);
    dispatch_ready(&mut busy, "9", &mut budget, |f, _, _, _| {
        match f["message_id"].as_u64() {
            Some(8) => Admission::Busy,
            Some(10) => Admission::Accepted,
            _ => panic!("overtook same key"),
        }
    });
    assert_eq!(busy.len(), 2);
}
pub async fn run() -> Result<()> {
    let root = std::env::current_dir().map_err(err)?;
    let exe = std::env::current_exe().map_err(err)?;
    let res = exe.parent().ok_or_else(|| err("无资源目录"))?.to_owned();
    let key = std::env::var("DAFIYU_BRIDGE_STOP_KEY").unwrap_or_default();
    if key.len() != 32
        || !key.bytes().all(|x| x.is_ascii_hexdigit())
        || std::env::args_os().nth(1).map(PathBuf::from) != Some(root.join("config.json"))
    {
        return Err(err("请从管理器启动"));
    }
    let cfg = read("config.json")?;
    gateway::endpoint(&cfg)?;
    let port = cfg["consolePort"].as_u64().unwrap_or(3100);
    if !(1..=65535).contains(&port) {
        return Err(err("端口无效"));
    }
    let port = port as u16;
    for rel in ["scripts/start-bridge.mjs", "src/native.js"] {
        if !crate::bridge_abi::compatible(
            rel,
            &fs::read(root.join(rel)).map_err(err)?,
            &fs::read(res.join("qq-bridge").join(rel)).map_err(err)?,
        ) {
            return Err(err("请先迁移旧版配置"));
        }
    }
    let check = timeout(
        Duration::from_secs(8),
        command(&res)
            .arg(res.join("full-engine.mjs"))
            .arg("--check-contract")
            .env("DAFIYU_CHECK_RESIDENT", "1")
            .status(),
    )
    .await
    .map_err(|_| err("适配器验证超时"))?
    .map_err(err)?;
    if !check.success() {
        return Err(err("兼容性验证未通过"));
    }
    fs::create_dir_all("state").map_err(err)?;
    let acl = root.join("scripts/harden-state-acl.mjs");
    if acl.is_file() {
        let _ = timeout(
            Duration::from_secs(8),
            command(&res).arg(acl).arg("--quiet").status(),
        )
        .await;
    }
    let _hold = lock()?;
    if token(&cfg).is_err() && !Path::new("state/console-token").exists() {
        use std::io::Write;
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open("state/console-token")
            .map_err(err)?;
        f.write_all(nonce()?.as_bytes()).map_err(err)?;
    }
    token(&cfg)?;
    let relay = supervisor::relay_io::local_port(cfg["dsh"]["baseUrl"].as_str().unwrap_or(""), "")
        .map_err(err)?;
    let target = std::env::var("DSH_PROXY_TARGET")
        .unwrap_or_default()
        .parse::<u16>()
        .unwrap_or_default();
    let _relay = supervisor::relay_io::start(
        relay,
        target.into(),
        std::env::var("DAFIYU_DSH_EXE").unwrap_or_default(),
    )
    .await
    .map_err(err)?;
    let listener = TcpListener::bind(("127.0.0.1", port)).await.map_err(err)?;
    let mut window = warmth::Window::new(
        &std::env::var("DAFIYU_CHAT_POLICY").unwrap_or_default(),
        &cfg,
    );
    let mut snapshot = blank(&cfg);
    let embedded = std::env::var_os("DAFIYU_HARNESS_HOME").is_some();
    let host_idle = cfg["harnessIdleSeconds"].as_u64().map(|n|Duration::from_secs(n.clamp(3,300)));
    snapshot["embeddedHarness"] = json!(embedded);
    snapshot["harnessAccount"] = json!(embedded && std::env::var("DAFIYU_HARNESS_ACCOUNT").as_deref()==Ok("1"));
    snapshot["chatPolicy"] = json!(window.policy.name());
    snapshot["adapterReady"] = json!(false);
    snapshot["adapterBusy"] = json!(false);
    snapshot["adapterStarts"] = json!(0);
    let status = Arc::new(Mutex::new(snapshot));
    let (stop, mut quit) = watch::channel(false);
    let (events, mut incoming) = mpsc::channel(128);
    let (out, commands) = mpsc::channel(128);
    let mut pool = JoinSet::new();
    pool.spawn(stop_pipe(key, stop));
    pool.spawn({
        let s = status.clone();
        let tx = events.clone();
        async move {
            serve(listener, port, s, tx).await;
            Err(err("控制台异常退出"))
        }
    });
    pool.spawn({
        let s = status.clone();
        let tx = events.clone();
        let path = res.clone();
        let c = cfg.clone();
        async move {
            gateway_loop(c, path, tx, s, commands).await;
            Err(err("网关退出"))
        }
    });
    let primary = std::env::var("DAFIYU_DIRECT").as_deref() == Ok("1");
    let mut direct = direct::Direct::default();
    direct.stock_growth = primary && growth::stock(&root, &res);
    status.lock().unwrap()["nativeGrowth"] = json!(direct.stock_growth);
    let mut maintenance_at = now() + 15000;
    let mut ledger_retry = Instant::now() + Duration::from_secs(2);
    let mut maintenance: Option<tokio::task::JoinHandle<()>> = None;
    if primary {
        archive::init();
        tokio::task::spawn_blocking(model_http::warm_client);
        let mut s = status.lock().unwrap();
        s["nativeDispatch"] = json!(true);
        s["nativeReceived"] = json!(0);
        s["nativeSent"] = json!(0);
        s["nativeExtracted"] = json!(0);
        s["nativeBusy"] = json!(false);
        s["fullEngine"]["counters"] = json!({});
        s["fullEngine"]["replyLanes"] = json!(0);
        drop(s);
        if cfg["socialV2"]["memory"]["enabled"] != false
            && cfg["socialV2"]["memory"]["extract"] == true
            && archive::compatible(&cfg)
        {
            if let Ok(file) = archive::location(&cfg) {
                let _ = archive::review(&file, &cfg, "");
            }
        }
    }
    let mut worker: Option<Worker> = None;
    let mut worker_base = V::Null;
    let mut friend_probe: Option<(String, i64)> = None;
    let mut waiting = VecDeque::new();
    let mut media_budget = MEDIA_BYPASS;
    let mut recent = std::collections::HashSet::new();
    let mut order: VecDeque<(Instant, String)> = VecDeque::new();
    let mut retry = Instant::now();
    let mut sleep_backoff = Duration::ZERO;
    let mut next_report = Instant::now();
    let mut tick = tokio::time::interval(Duration::from_millis(200));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut adapter_retry = Instant::now();
    let mut adapter_failures = 0u32;
    let mut prewarm = false;
    let mut last = Instant::now();
    let mut agenda = optional("state/resident-timers.json")?;
    let mut friends = now() + 20000;
    let mut feed_state = feeds::State::default();
    let mut feed_polling = false;
    let mut feed_failures = 0u32;
    let mut feeds = now() + 60000;
    let mut extract_at = now() + 5000;
    let mut feed_backoff = 0i64;
    let mut growth_at = now() + 60000;
    let started = Instant::now();
    let mut stop_requested = false;
    let mut scheduled = optional("state/social-v2.json")?["conversations"]
        .as_object()
        .is_some_and(|c| {
            !c.is_empty()
                && (!primary
                    || c.iter().any(|(k, st)| {
                        !st["wakeConfig"]["sleepUntil"].is_null()
                            && agenda[format!("sleep:{k}")].is_null()
                            || cfg["socialV2"]["proactive"]["enabled"] != false
                                && agenda[k].is_null()
                    }))
        });

    log("Rust 驻留引擎开始监听");
    loop {
        let event = tokio::select! {
                  _=quit.changed(),if !stop_requested=>{if !*quit.borrow(){return Err(err("停止通道关闭"))} stop_requested=true;None},
                  _=pool.join_next(),if !stop_requested=>{if !*quit.borrow(){return Err(err("服务任务意外结束"))}stop_requested=true;None},
                  _=tick.tick()=>{
                     let t=now();
                     // Idle: publish counters once per second. Timer checks and I/O remain immediate.
                     if worker.is_some() || !waiting.is_empty() || Instant::now()>=next_report {
                        next_report=Instant::now()+Duration::from_secs(1);
                        let mut state=status.lock().unwrap();
                        state["uptimeSec"]=json!(started.elapsed().as_secs());
                        state["queuedWork"]=json!(waiting.len());
                        state["savedTimers"]=json!(if worker.is_none(){agenda.as_object().map_or(0,|m|m.len())}else{0});
                        state["adapterSec"]=json!(worker.as_ref().map_or(0,|w|w.since.elapsed().as_secs()));
                     }
                     if primary {
                        direct.expire(&status,false);
                        if !stop_requested&&worker.is_none(){direct.tick_stickers(&status,&out);}
                        if friend_probe.as_ref().is_some_and(|(_,due)|*due<=t){
                            friend_probe=None;
                            friends=t+60000;
                        }
                        if !stop_requested && worker.is_none() && Instant::now()>=ledger_retry && maintenance.as_ref().is_none_or(|job| job.is_finished()) {
                            ledger_retry=Instant::now()+Duration::from_secs(15);
                            if let Ok(current)=read("config.json"){
                                let metrics=status.clone();
                                maintenance=Some(tokio::spawn(async move {
                                let replay=archive::retry(&current).await;
                                {
                                    let mut s=metrics.lock().unwrap();
                                    s["retryReadFailed"]=json!(replay.is_err());
                                    if let Ok(info)=&replay {
                                        s["retryPending"]=info["pending"].clone();
                                        let restored=s["retryRestored"].as_u64().unwrap_or(0)+info["restored"].as_u64().unwrap_or(0);
                                        s["retryRestored"]=json!(restored);
                                    }
                                }
                                let account={
                                    let s=metrics.lock().unwrap();
                                    if s["snowluma"]["accountOnline"]==true{scalar(&s["boundAccount"])}else{String::new()}
                                };
                                tokio::task::spawn_blocking(move||{
                                    if let Ok(n)=store::Store::resume_pending(Path::new("state/text-engine.sqlite"),&current,&account){
                                        if n>0{log(&format!("已补写旧项目待入库消息 {n} 条"))}
                                    }
                                    archive::maintain(&current)
                                }).await.ok();
                                }));
                            }
                        }
                     }
                     // A fully native growth pass no longer wakes the worker. Bound the delay
                     // for compatibility-only usage accounting and group vocabulary updates.
                     if primary && !stop_requested && worker.is_none() && t>=maintenance_at {
                        maintenance_at=t+15000;
                        if waiting.is_empty() && direct::maintenance_due(){waiting.push_back(Event::Alarm("maintenance"));}
                     }
                     let online=status.lock().unwrap()["snowluma"]["accountOnline"]==true;
                     // Saving a config can briefly expose an incomplete file. Only defer due jobs.
                     let jobs_due = !stop_requested && (t>=growth_at || t>=extract_at || online && t>=feeds && t>=feed_backoff);
                     let config=jobs_due.then(||read("config.json").ok()).flatten();
                     if jobs_due && config.is_none() {
                        if t>=growth_at {growth_at=t+1500;}
                        if t>=extract_at {extract_at=t+1500;}
                        if t>=feeds {feeds=t+1500;}
                        None
                     }else if !stop_requested && t>=growth_at {
                        let current=config.as_ref().unwrap();
                        growth_at=t+1800000;
                        if current["socialV2"]["growth"]["enabled"]==false {None}
                        else if direct.stock_growth {
                            let cfg=current.clone();let tx=events.clone();
                            tokio::spawn(async move{
                                let changes=tokio::task::spawn_blocking(move||growth::evaluate(&cfg).ok()).await.unwrap_or(None);
                                let _=tx.send(Event::Growth(changes)).await;
                            });
                            None
                        }else{Some(Event::Alarm("growth"))}
                     }else if !stop_requested && t>=extract_at {
                        let current=config.as_ref().unwrap();
                        let mem=&current["socialV2"]["memory"];
                        extract_at=t+mem["intervalMs"].as_i64().unwrap_or(60000).clamp(5000,86400000);
                        let file=Path::new(mem["dbPath"].as_str().filter(|s|!s.is_empty()).unwrap_or("state/memory.db"));
                        if mem["ingest"]!=false && mem["enabled"]!=false && mem["extract"]==true && store::Store::extraction_due(file,mem){
                            if primary&&mem["observeOnly"]!=false&&current["socialV2"]["fastPath"]["apiKey"].is_string(){
                                if !direct.extracting {
                                    let c=current.clone();let tx=events.clone();
                                    direct.extracting=true;
                                    status.lock().unwrap()["extracting"]=json!(true);
                                    tokio::spawn(async move{
                                        let result=archive::extract(c).await;
                                        let _=tx.send(Event::Extraction(result)).await;
                                    });
                                }
                                None
                            }else{Some(Event::Alarm("memory"))}
                        }else{None}
                     }
                     else if !stop_requested&&online&&t>=friends {
                        friends=t+300000;
                        if primary && worker.is_none(){
                            let echo=nonce()?;
                            if out.try_send(json!({"action":"get_doubt_friends_add_request","params":{},"echo":echo})).is_ok(){
                                friend_probe=Some((echo,t+12000));
                            }else{friends=t+30000}
                            None
                        }else{Some(Event::Alarm("friends"))}
                     }
                     else if !stop_requested&&online&&t>=feeds&&t>=feed_backoff{
                       let current=config.as_ref().unwrap();
                       let feed_cfg=&current["socialV2"]["qzone"]["watch"];
                       feeds=t+feed_cfg["intervalMs"].as_i64().unwrap_or(60000).clamp(30000,86400000);
                       let s=status.lock().unwrap();
                       if feed_cfg["enabled"]==false || s["replyEnabled"]==false || s["socialV2Paused"]==true || feed_polling {None}
                       else if primary && feeds::supported(current){
                            let me=scalar(&s["boundAccount"]);
                            let c=current.clone();
                            let tx=events.clone();
                            if waiting.len()<240 && feeds::pending(&me,&scalar(&c["ownerQQ"])) {
            waiting.push_back(Event::FeedItems(json!({"account":me,"owner":scalar(&c["ownerQQ"]),"posts":[],"comments":[]})));
        }
        let state=feed_state.clone();
                            feed_polling=true;
                            tokio::spawn(async move{
                                let result=feeds::poll(state,c,me).await;
                                let _=tx.send(Event::FeedPoll(Box::new(result))).await;
                            });
                            None
                       }else{Some(Event::Alarm("feeds"))}
                     }else if !stop_requested&&worker.is_none()&&(scheduled||agenda.as_object().is_some_and(|x|x.values().any(|n|n.as_i64().is_some_and(|v|v<=t))) ){
                       scheduled=false;Some(Event::Alarm("resume"))
                     }else{None}
                  },
                  next=incoming.recv()=>next,
                };
        match event {
            Some(Event::Growth(Some(n))) => {
                let mut s = status.lock().unwrap();
                s["growthChecks"] = json!(s["growthChecks"].as_u64().unwrap_or(0) + 1);
                s["growthChanges"] = json!(n);
            }
            Some(Event::Growth(None)) => {
                if !stop_requested {
                    waiting.push_back(Event::Alarm("growth"));
                }
            }
            Some(Event::Answer(k, id, result)) => {
                direct
                    .answer(k, id, result, &out, &status, &mut waiting)
                    .await;
            }
            Some(Event::Note(n)) => direct.note(n, &status),
            Some(Event::Extraction(result)) => {
                direct.extracting = false;
                let mut state = status.lock().unwrap();
                state["extracting"] = json!(false);
                match result {
                    Ok((n, 0)) => {
                        state["extractAttempts"] = json!(0);
                        state["nativeExtracted"] =
                            json!(state["nativeExtracted"].as_u64().unwrap_or_default() + n as u64)
                    }
                    Ok((_, tries)) => {
                        extract_at = extract_at.max(now() + (1_i64 << tries.min(5)) * 15000);
                        state["extractAttempts"] = json!(tries);
                    }
                    Err(_) => {
                        extract_at = extract_at.max(now() + 15000);
                        log("记忆批次变化或不可用，已保留原进度")
                    }
                }
            }
            Some(Event::FeedPoll(result)) => {
                feed_polling = false;
                let mut s = status.lock().unwrap();
                match *result {
                    Ok(p)
                        if !stop_requested
                            && s["snowluma"]["accountOnline"] == true
                            && s["replyEnabled"] != false
                            && s["socialV2Paused"] != true
                            && read("config.json").is_ok_and(|c| {
                                feeds::valid(&p, &c, &scalar(&s["boundAccount"]))
                            }) =>
                    {
                        feed_failures = 0;
                        feed_backoff = 0;
                        s["feedPollAt"] = json!(now());
                        s["feedPolls"] = json!(s["feedPolls"].as_u64().unwrap_or_default() + 1);
                        if p.payload.is_null() || waiting.len() < 250 {
                            // A failed durable enqueue must not advance the feed cursor.
                            if feeds::stage_notice(&p).is_err()
                                || p.state.save(Path::new("state")).is_err()
                            {
                                s["feedSaveFailures"] =
                                    json!(s["feedSaveFailures"].as_u64().unwrap_or(0) + 1);
                                log("空间进度未保存，本轮不触发提醒");
                                continue;
                            }
                            feed_state = p.state;
                            if !p.payload.is_null() {
                                let mut payload = p.payload;
                                payload["account"] = json!(p.me);
                                waiting.push_back(Event::FeedItems(payload));
                            }
                        }
                    }
                    Err(_) => {
                        feed_failures = feed_failures.saturating_add(1);
                        feed_backoff = now() + 60000 * (1_i64 << (feed_failures - 1).min(4));
                        if feed_failures == 1 {
                            log("空间动态暂不可用，保留已读位置并退避重试");
                        }
                    }
                    _ => {}
                }
                s["feedFailures"] = json!(feed_failures);
            }
            Some(Event::Worker(pid, v)) => {
                let Some(task) = worker.as_mut().filter(|w| w.child.id() == Some(pid)) else {
                    continue;
                };
                if v["ready"] == true {
                    let account = scalar(&status.lock().unwrap()["boundAccount"]);
                    let mut next = agenda.clone();
                    let checks = claim_checks(&mut next, &account, now());
                    if next != agenda && direct::save("state/resident-timers.json", &next).is_ok() {
                        agenda = next;
                        if !checks.as_object().unwrap().is_empty() {
                            task.submit(json!({"task":"restoreChecks","items":checks}))
                                .await;
                        }
                    }
                    sleep_backoff = Duration::ZERO;
                    task.ready = true;
                    adapter_failures = 0;
                    let mut s = status.lock().unwrap();
                    s["adapterReady"] = json!(true);
                    s["adapterInitFailures"] = json!(0);
                    s["adapterStartupMs"] = json!(task.since.elapsed().as_millis() as u64);
                    last = Instant::now();
                }
                if v["busy"] == true {
                    // Long tool calls may veto sleep repeatedly. A shutdown bypasses the idle delay.
                    sleep_backoff = (sleep_backoff + Duration::from_secs(5)).min(Duration::from_secs(25));
                    task.exiting = false;
                    retry = Instant::now() + Duration::from_millis(300);
                    last = Instant::now();
                }
                if let Some(at) = v["memoryBackoff"].as_i64() {
                    extract_at = extract_at.max(at);
                }
                if v["trace"].is_object() {
                    record(&status, false, v["trace"].clone());
                }
                if let Some(at) = v["feedBackoff"].as_i64() {
                    feed_backoff = at;
                }
                if v["state"].is_object() {
                    overlay(&status, &v["state"], &worker_base)
                }
                if v["out"].is_object() {
                    if status.lock().unwrap()["snowluma"]["connected"] == true {
                        out.send(v["out"].clone()).await.map_err(err)?
                    } else {
                        let _=task.submit(json!({"event":{"status":"failed","retcode":-1,"echo":v["out"]["echo"]}})).await;
                    }
                }
                if v["saved"].is_object() {
                    let account = scalar(&status.lock().unwrap()["boundAccount"]);
                    let mut saved = json!({});
                    for (key, value) in v["saved"].as_object().unwrap() {
                        if let Some(conv) = key.strip_prefix("reply:") {
                            if !account.is_empty() {
                                saved[format!("reply:{account}:{conv}")] = value.clone();
                            }
                        } else {
                            saved[key] = value.clone();
                        }
                    }
                    direct::save("state/resident-timers.json", &saved)?;
                    agenda = saved;
                }
            }
            Some(Event::Lost(pid)) => {
                let Some(mut task) = worker.take() else {
                    continue;
                };
                if task.child.id() != Some(pid) {
                    worker = Some(task);
                    continue;
                }
                let ok = timeout(Duration::from_secs(3), task.child.wait())
                    .await
                    .is_ok_and(|r| r.is_ok_and(|s| s.code() == Some(23)));
                {
                    let mut s = status.lock().unwrap();
                    for name in ["adapterRunning", "adapterReady", "adapterBusy", "dshReady","harnessStarting"] {
                        s[name] = json!(false);
                    }
                }
                if !ok {
                    log("兼容任务异常结束，不重复执行已提交请求");
                    if !task.ready && !primary {
                        return Err(err("兼容任务初始化失败"));
                    }
                    if !task.ready {
                        adapter_failures = adapter_failures.saturating_add(1);
                        adapter_retry =
                            Instant::now() + Duration::from_secs(1 << adapter_failures.min(6));
                        status.lock().unwrap()["adapterInitFailures"] = json!(adapter_failures);
                        log("兼容组件未就绪，保留未提交队列，Rust 文字服务继续运行");
                    }
                }
            }
            Some(Event::Offline) => {
                direct.expire(&status, true);
                prewarm = false;
            }
            Some(Event::Online) => {
                let s = status.lock().unwrap();
                if !primary
                    && !stop_requested
                    && window.policy != warmth::Policy::Eco
                    && s["replyEnabled"] != false
                    && s["socialV2Paused"] != true
                    && s["snowluma"]["accountOnline"] == true
                {
                    window.touch(Instant::now());
                    prewarm = worker.as_ref().is_none_or(|w| w.exiting);
                }
            }
            Some(Event::Message(v)) if v.get("echo").is_some() && v.get("post_type").is_none() => {
                if friend_probe
                    .as_ref()
                    .is_some_and(|(echo, _)| v["echo"].as_str() == Some(echo))
                {
                    friend_probe = None;
                    if v["retcode"] == 0 {
                        let list = v["data"]
                            .as_array()
                            .or_else(|| v["data"]["requests"].as_array());
                        if list.is_some_and(|xs| !xs.is_empty()) && !stop_requested {
                            waiting.push_back(Event::Alarm("friends"));
                        } else {
                            status.lock().unwrap()["friendPollAt"] = json!(now())
                        }
                    }
                } else if primary && direct.sticker_ack(&v, &status, worker.is_none()) {
                    // The sticker subsystem owns only its own echoes.
                } else if primary && direct.confirm(&v, &status, &mut waiting, &events) {
                    // Committed only on a matching OneBot acknowledgement.
                } else if let Some(task) = worker.as_mut().filter(|w| !w.exiting) {
                    let _ = task.submit(json!({"event":v})).await;
                }
            }
            Some(v) if !stop_requested => {
                if let Event::Message(frame) = &v {
                    if frame["post_type"] == "message" && !scalar(&frame["message_id"]).is_empty() {
                        while order
                            .front()
                            .is_some_and(|(t, _)| t.elapsed() >= Duration::from_secs(300))
                            || order.len() >= 32768
                        {
                            if let Some((_, old)) = order.pop_front() {
                                recent.remove(&old);
                            }
                        }
                        let id = [
                            "self_id",
                            "message_type",
                            "group_id",
                            "user_id",
                            "message_id",
                        ]
                        .map(|k| scalar(&frame[k]))
                        .join("/");
                        if !recent.insert(id.clone()) {
                            record(
                                &status,
                                true,
                                json!({"kind":frame["message_type"],"lane":"policy","outcome":"duplicate"}),
                            );
                            let mut s = status.lock().unwrap();
                            s["gatewayDuplicates"] =
                                json!(s["gatewayDuplicates"].as_u64().unwrap_or(0) + 1);
                            continue;
                        }
                        order.push_back((Instant::now(), id));
                    }
                }
                if primary && worker.is_none() {
                    if let Event::Message(f) = &v {
                        if matches!(
                            f["notice_type"].as_str(),
                            Some("friend_recall" | "group_recall")
                        ) {
                            let is_group = f["notice_type"] == "group_recall";
                            let before = waiting.len();
                            waiting.retain(|p|!matches!(p,Event::Message(x)|Event::Fallback(x) if x["post_type"]=="message"&&x["message_id"]==f["message_id"]&&
                                (if is_group{x["group_id"]==f["group_id"]}else{x["user_id"]==f["user_id"]&&x["message_type"]=="private"})));
                            if waiting.len() != before {
                                record(
                                    &status,
                                    true,
                                    json!({"kind":if is_group{"group"}else{"private"},"lane":"policy","outcome":"recalled"}),
                                );
                                continue;
                            }
                            if direct.recall(f, &status) {
                                continue;
                            }
                        }
                    }
                }
                if waiting.len() >= 256 {
                    return Err(err("网关处理队列已满"));
                }
                if matches!(&v,Event::Message(f) if f["post_type"]=="message") {
                    window.touch(Instant::now());
                    status.lock().unwrap()["adapterBusy"] = json!(true);
                }
                sleep_backoff = Duration::ZERO;
                waiting.push_back(v);
                last = Instant::now();
            }
            _ => {}
        }
        if primary && stop_requested && worker.is_none() {
            // No more sends after the owner requests shutdown. Keep unextracted rows for restart.
            direct.cancel(&status);
            break;
        }
        if primary && worker.is_none() {
            if direct.idle() {
                media_budget = 0;
            }
            if !waiting.is_empty() {
                let me = scalar(&status.lock().unwrap()["boundAccount"]);
                dispatch_ready(&mut waiting, &me, &mut media_budget, |f, key, mid, bypass| {
                    if bypass && direct.pending_tool(key) {
                        return Admission::Handoff;
                    }
                    if !direct.available(key, mid) {
                        Admission::Busy
                    } else if direct.admission(f, &status, &events, &mut agenda) {
                        Admission::Accepted
                    } else {
                        Admission::Handoff
                    }
                });
            }
            if waiting.is_empty() {
                media_budget = MEDIA_BYPASS;
            }
            {
                let mut s = status.lock().unwrap();
                s["fastStats"]["active"] = json!(direct.flights_len());
                s["fastStats"]["queued"] = json!(waiting
                    .iter()
                    .filter(|x| matches!(x, Event::Message(_)))
                    .count());
                s["nativeBusy"] = json!(!direct.idle() || direct.extracting || !waiting.is_empty());
                s["adapterBusy"] = json!(false);
            }
            if !direct.idle() {
                continue;
            }
        }
        if worker.is_none() && (!waiting.is_empty() || (prewarm && !stop_requested)) {
            prewarm = false;
            if Instant::now() < adapter_retry {
                continue;
            }
            direct.handoff();
            match Worker::start(&res, events.clone(), &agenda).await {
                Ok(task) => worker = Some(task),
                Err(e) if !primary => return Err(e),
                Err(_) => {
                    adapter_failures = adapter_failures.saturating_add(1);
                    adapter_retry =
                        Instant::now() + Duration::from_secs(1 << adapter_failures.min(6));
                    status.lock().unwrap()["adapterInitFailures"] = json!(adapter_failures);
                    log("兼容组件未能启动，稍后重试");
                    continue;
                }
            }
            if primary
                && direct::has_post()
                && !waiting
                    .iter()
                    .any(|x| matches!(x, Event::Alarm("maintenance")))
            {
                waiting.push_front(Event::Alarm("maintenance"))
            }
            let mut s = status.lock().unwrap();
            s["nativeBusy"] = json!(false);
            worker_base = json!({"fastStats":s["fastStats"],"fullEngine":s["fullEngine"]});
            s["adapterTrigger"] = json!(match waiting
                .iter()
                .find(|x| !matches!(x, Event::Alarm("maintenance")))
            {
                Some(Event::Alarm(name)) => *name,
                Some(Event::FeedItems(_)) => "feedItems",
                Some(Event::Api(..)) => "console",
                Some(Event::Message(_) | Event::Fallback(_)) => "message",
                _ => "maintenance",
            });
            s["adapterStarts"] = json!(s["adapterStarts"].as_u64().unwrap_or_default() + 1);
            s["adapterRunning"] = json!(true);
            s["adapterBusy"] = json!(true);
        }
        let Some(task) = worker.as_mut() else {
            if stop_requested {
                break;
            }
            continue;
        };
        if !task.ready && task.since.elapsed() > Duration::from_secs(if embedded { 75 } else { 25 }) {
            if !primary {
                return Err(err("初始化超时"));
            }
            // This child has received only its timer snapshot, no user requests.
            let _ = task.child.start_kill();
            continue;
        }
        if !task.ready || task.exiting {
            continue;
        }
        while let Some(req) = waiting.pop_front() {
            let data = match req {
                Event::Fallback(frame) => json!({"fallback":frame}),
                Event::Message(frame) => json!({"event":frame}),
                Event::Api(socket, head) => {
                    task.relay(socket, head);
                    continue;
                }
                Event::FeedItems(items) => json!({"task":"feedItems","items":items}),
                Event::Alarm(job) => json!({"task":job}),
                _ => continue,
            };
            if !task.submit(data).await {
                break;
            }
        }
        if task.exiting {
            continue;
        }
        if (stop_requested && Instant::now() >= retry
            || !stop_requested
                && last.elapsed()
                    >= if primary {
                        if embedded && status.lock().unwrap()["dshReady"] == true {
                            host_idle.unwrap_or(window.idle.min(Duration::from_secs(5))) + sleep_backoff
                        } else { window.idle.min(Duration::from_secs(5)) + sleep_backoff }
                    } else {
                        window.idle
                    }
                && (primary
                    || !window.retain(
                        Instant::now(),
                        status.lock().unwrap()["snowluma"]["accountOnline"] == true,
                    )))
            && task.open.load(Ordering::Relaxed) == 0
        {
            let _ = task
                .submit(json!({"stop":stop_requested,"sleep":!stop_requested}))
                .await;
            task.exiting = true;
        }
    }
    if let Some(job) = maintenance { let _ = job.await; }
    log("Rust 驻留引擎已保存退出");
    Ok(())
}
