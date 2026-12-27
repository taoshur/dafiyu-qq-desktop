//! Full dispatcher with SDK adapter, or standalone low-resource text engine.
#[path = "../approval.rs"]
mod approval;
#[path = "../bridge_abi.rs"]
mod bridge_abi;
#[path = "../memory.rs"]
#[allow(dead_code)]
mod memory;
#[path = "../outbox.rs"]
mod outbox;
#[path = "../dialog.rs"]
mod dialog;
#[path = "../shared.rs"]
mod shared;
#[path = "engine/supervisor.rs"]
mod supervisor;
use serde_json::{json, Value as V};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{windows::named_pipe::ServerOptions, TcpListener},
    sync::watch,
    time::timeout,
};
type Result<T> = std::result::Result<T, String>;
fn err(x: impl ToString) -> String {
    x.to_string()
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn read(p: &str) -> Result<V> {
    let txt = fs::read_to_string(p).map_err(|_| format!("无法读取 {p}"))?;
    serde_json::from_str(txt.trim_start_matches('\u{feff}'))
        .map_err(|_| format!("JSON 格式有误 {p}"))
}
fn optional(p: &str) -> Result<V> {
    if Path::new(p).try_exists().map_err(err)? {
        read(p)
    } else {
        Ok(V::Null)
    }
}
#[path = "engine/archive.rs"]
mod archive;
#[path = "engine/gateway.rs"]
mod gateway;
#[path = "../model_http.rs"]
mod model_http;
#[path = "../policy.rs"]
mod policy;
#[path = "engine/resident.rs"]
mod resident;
#[path = "engine/route.rs"]
mod route;
#[path = "engine/store.rs"]
mod store;
#[path = "engine/tools.rs"]
mod tools;
use route::{scalar, Inbound};
type Status = Arc<Mutex<V>>;
fn log(message: &str) {
    use std::io::Write;
    if let Ok(mut f) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open("state/text-engine.log")
    {
        let _ = writeln!(f, "{} [rust-chat] {}", now(), message);
    }
}
fn token(c: &V) -> Result<String> {
    let mut s = scalar(&c["consoleToken"]);
    if s.trim().len() < 16 {
        s = fs::read_to_string("state/console-token").unwrap_or_default()
    }
    let t = s.trim();
    if !(16..=128).contains(&t.len())
        || !t
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return Err(err("请先用完整桥接初始化本地控制台"));
    }
    Ok(t.into())
}
async fn status_server(server: TcpListener, key: String, state: Status) {
    let admission = Arc::new(tokio::sync::Semaphore::new(12));
    while let Ok((mut io, _)) = server.accept().await {
        let Ok(slot) = admission.clone().try_acquire_owned() else {
            continue;
        };
        let k = key.clone();
        let s = state.clone();
        tokio::spawn(async move {
            let _slot = slot;
            let _=timeout(Duration::from_secs(2),async{
 let mut buf=[0u8;8192];let mut used=0;
 while used<buf.len(){
 let n=io.read(&mut buf[used..]).await.unwrap_or(0);if n==0{return}
 used+=n;if buf[..used].windows(4).any(|v|v==b"\r\n\r\n"){break}
 }
 let Ok(head)=std::str::from_utf8(&buf[..used])else{return};
 let head=head.split("\r\n\r\n").next().unwrap_or_default();
 let ok=head.lines().next()==Some("GET /api/status HTTP/1.1") && head.lines().any(|l|l.split_once(':').is_some_and(|(name,v)|name.eq_ignore_ascii_case("x-console-token")&&v.trim()==k));
 let (code,body)=if ok{("200 OK",s.lock().unwrap().to_string())}else{("403 Forbidden","{}".into())};
 let response=format!("HTTP/1.1 {code}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len());
 let _=io.write_all(response.as_bytes()).await;
 }).await;
        });
    }
}
async fn stop_pipe(key: String, stop: watch::Sender<bool>) -> Result<()> {
    let name = format!(r"\\.\pipe\dafiyu-bridge-stop-v1-{}", std::process::id());
    let mut server = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .create(&name)
        .map_err(err)?;
    loop {
        server.connect().await.map_err(err)?;
        let mut incoming = [0u8; 32];
        if matches!(
            timeout(Duration::from_secs(1), server.read_exact(&mut incoming)).await,
            Ok(Ok(_))
        ) && incoming == key.as_bytes()
        {
            let _ = server.write_all(b"1").await;
            stop.send_replace(true);
            return Ok(());
        }
        server.disconnect().map_err(err)?;
    }
}
fn lock() -> Result<fs::File> {
    use std::{io::Write, os::windows::fs::OpenOptionsExt};
    let path = PathBuf::from("state/bridge.lock");
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        // Windows removes this instance's own lock on last handle close, even
        // on an abrupt process exit. Never reclaim somebody else's PID file.
        .custom_flags(0x04000000)
        .open(&path)
        .map_err(|_| err("已有桥接或残留锁，未重复启动"))?;
    write!(f, "{}", std::process::id()).map_err(err)?;
    Ok(f)
}
async fn run() -> Result<()> {
    let cfg = read("config.json")?;
    let key = token(&cfg)?;
    let fast = &cfg["socialV2"]["fastPath"];
    if cfg["socialV2"]["enabled"] == false
        || fast["enabled"] != true
        || ["apiKey", "model", "baseUrl"]
            .iter()
            .any(|k| scalar(&fast[*k]).trim().is_empty())
    {
        return Err(err("独立文字模式需要已配置的快速通道"));
    }
    let session = optional("state/social-v2.json")?;
    if session["paused"] == true {
        return Err(err("原会话已暂停"));
    }
    let role = route::role(&cfg)?;
    let port = cfg["consolePort"].as_u64().unwrap_or(3100);
    if !(1..=65535).contains(&port) {
        return Err(err("控制台端口无效"));
    }
    let launch = std::env::var("DAFIYU_BRIDGE_STOP_KEY").map_err(|_| err("请从管理器启动"))?;
    if launch.len() != 32 || !launch.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(err("退出通道参数无效"));
    }
    let url = gateway::endpoint(&cfg)?;
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port as u16))
        .await
        .map_err(|_| err("控制台端口已占用"))?;
    let _lock = lock()?;
    let mut store = store::Store::open(&cfg)?;
    let status = Arc::new(Mutex::new(
        json!({"mode":"native-text","nativeCore":env!("CARGO_PKG_VERSION"),"dshReady":false,
 "snowluma":{"connected":false,"good":false,"accountOnline":false},"fastStats":{"active":0,"queued":0,"failed":0,"sent":0,"routed":0,"attempted":0},"fastTimings":{"samples":0},"pendingMemory":store.pending()}),
    ));
    let (stop, mut quit) = watch::channel(false);
    let mut pipe = tokio::spawn(stop_pipe(launch, stop));
    let mut http = tokio::spawn(status_server(listener, key, status.clone()));
    log("独立文字引擎启动");
    let mut retry = 1;
    loop {
        let started = Instant::now();
        tokio::select! {
        _=&mut pipe=>{if !*quit.borrow(){return Err(err("停止通道不可用"))}break},
        _=&mut http=>return Err(err("状态通道不可用")),
        result=gateway::serve(&cfg,&session,&role,&url,&mut store,&status,quit.clone())=>{if let Err(msg)=result{log(&msg)}}
        }
        if *quit.borrow() {
            break;
        }
        {
            let mut s = status.lock().unwrap();
            s["snowluma"] = json!({"connected":false,"good":false,"accountOnline":false});
            s["fastStats"]["queued"] = json!(0);
            s["fastStats"]["active"] = json!(0);
        }
        if started.elapsed() > Duration::from_secs(60) {
            retry = 1
        }
        tokio::select! {_=quit.changed()=>break,_=tokio::time::sleep(Duration::from_secs(retry))=>{}}
        retry = (retry * 2).min(30);
    }
    let until = Instant::now() + Duration::from_secs(2);
    while Instant::now() < until && matches!(store.flush(),Ok(n) if n>0) {}
    if store.pending() > 0 {
        log("尚有未写入消息，下次同账号启动后继续");
    }

    log("独立文字引擎已停止");
    Ok(())
}
#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    if std::env::var("DAFIYU_RESIDENT").as_deref() == Ok("1") {
        if let Err(e) = resident::run().await {
            log(&e);
            eprintln!("{e}");
            std::process::exit(1)
        }
        return;
    }
    if std::env::args_os()
        .nth(1)
        .as_deref()
        .is_some_and(|p| Path::new(p).ends_with("scripts/start-bridge.mjs"))
    {
        std::process::exit(supervisor::run(true).await.unwrap_or_else(|e| {
            eprintln!("full bridge: {e}");
            1
        }));
    }
    if let Err(message) = run().await {
        log(&message);
        eprintln!("{message}");
        std::process::exit(1)
    }
}
