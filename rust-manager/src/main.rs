#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![recursion_limit = "384"]
use anyhow::{bail, ensure, Context as AnyContext, Result};
use serde_json::{json, Value};
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Webview};
#[path = "../core/src/bridge_abi.rs"]
mod bridge_abi;
mod config;
mod db;
#[path = "../core/src/knowledge.rs"]
mod knowledge;
mod insights;
#[path="../core/src/telemetry.rs"]
mod telemetry;
mod desktop;
mod evidence;
mod files;
mod health;
mod home;
mod ledger;
mod agent;
mod performance;
mod maintenance;
mod service;
mod singing;
mod stop;
mod system;
mod upgrade;
mod migration;
mod diagnostics;
mod worker;
const VERSION: &str = env!("CARGO_PKG_VERSION");
fn txt(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn flag(name: &str) -> bool {
    env::args().any(|arg| arg == name)
}
fn resources() -> PathBuf {
    env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .join("resources")
}
struct Context {
    home: PathBuf,
    safe: bool,
    legacy: bool,
    worker: worker::Worker,
    start: Instant,
    writes: Mutex<()>,
    auth_switch: Mutex<(u64, &'static str)>,
    profile_startup: Mutex<Value>,
    exit: AtomicBool,
    recovering: AtomicBool,
    performance: Mutex<performance::Monitor>,
    warm_generation: std::sync::atomic::AtomicU64,
    watch_generation: std::sync::atomic::AtomicU64,
    embed: Mutex<String>,
    watchdog: Mutex<Option<(Instant, Value)>>,
    snapshot: Mutex<Option<(Instant, Value)>>,
    daily: Mutex<Option<ledger::Daily>>,
    test: bool,
}
impl Context {
    fn new(
        home: PathBuf,
        resources: PathBuf,
        safe: bool,
        legacy: bool,
        test: bool,
    ) -> Result<Self> {
        if !safe {
            for folder in ["state", "config", "logs", "cache"] {
                fs::create_dir_all(home.join(folder))?;
            }
        }
        Ok(Self {
            worker: worker::Worker::new(&home, &resources, safe),
            home,
            safe,
            legacy,
            start: Instant::now(),
            writes: Mutex::new(()),
            auth_switch: Default::default(),
            profile_startup: Mutex::new(Value::Null),
            exit: AtomicBool::new(false),
            recovering: AtomicBool::new(false),
            performance: Default::default(),
            warm_generation: Default::default(),
            watch_generation: Default::default(),
            embed: Mutex::new(String::new()),
            watchdog: Mutex::new(None),
            snapshot: Mutex::new(None),
            daily: Mutex::new(None),
            test,
        })
    }
    fn writable(&self) -> bool {
        !self.safe && (self.test || !health::legacy())
    }
    fn settings(&self) -> Value {
        config::settings(&self.home, self.safe)
    }
    fn run(&self, ch: &str, p: Value) -> Result<Value> {
        ensure!(
            include_str!("../channels.tmp").lines().any(|k| k == ch),
            "未知接口"
        );
        ensure!(ch=="app:info" || !migration::pending(self),"正在核对旧项目，请等待迁移完成");
        let readonly = matches!(
            ch,
            "app:info"
                | "settings:get"
                | "logs:list"
                | "logs:tail"
                | "config:summary"
                | "control:preflight"
                | "control:state"
                | "health:snapshot"
                | "watchdog:status"
                | "setup:status"
                | "memory:list"
                | "memory:candidate"
                | "memory:status"
                | "memory:growth"
                | "memory:dead-letters"
                | "memory:auto-review-get"
                | "memory:source"
                | "memory:review-audit"
                | "memory:change-audit"
                | "install:catalog"
                | "diary:get"
                | "diary:list"
                | "friend-settings:get"
                | "chat-settings:get"
                | "services:action"
                | "backups:list"
                | "backups:verify"
                | "settings:find-installations"
                | "clipboard:write"
                | "app:open-external"
                | "bilibili:status"
                | "recovery:status"
                | "startup:info"
                | "startup:status"
                | "autostart:status"
        );
        let mutation = matches!(
            ch,
            "settings:save"
                | "control:set-enabled"
                | "control:start"
                | "control:stop"
                | "control:recover-sentinel"
                | "control:start-original"
                | "migration:apply"
                | "install:start"
                | "data:config-import"
                | "friend-settings:save"
                | "chat-settings:save"
                | "diary:set-enabled"
                | "memory:retry-dead"
                | "singing:settings"
                | "backups:export"
                | "backups:export-latest"
                | "backups:create"
                | "backups:restore-drill"
                | "autostart:register"
                | "autostart:unregister"
        );
        let _guard = if mutation {
            Some(self.writes.lock().unwrap())
        } else {
            None
        };
        ensure!(
            readonly || self.writable(),
            "只读保护中，请退出旧版后重开 Rust 管理器"
        );
        ensure!(!matches!(ch,"memory:review"|"memory:auto-review-save"),"记忆由系统自动整理，如需纠错请编辑事实或事件");
        if ch=="singing:cache" {
            ensure!(!self.test && !migration::pending(self),"迁移或测试期间不可整理成品");
        }
        if matches!(ch, "control:start"|"control:start-original") {
            ensure!(self.profile_startup.lock().unwrap()["state"]!="blocked","迁移已暂停，请先到总览处理旧项目");
        }
        let s = self.settings();
        let repo = Path::new(txt(&s["repoRoot"]));
        let sl = Path::new(txt(&s["snowlumaRoot"]));
        let home = &self.home;
        let result=match ch{
            "app:info"=>Ok(json!({"profileStartup":self.profile_startup.lock().unwrap().clone(),"name":"大肥鱼 · Rust 控制台","version":VERSION,"phase":"Windows x64","node":env!("DF_NODE"),"uptimeSec":self.start.elapsed().as_secs(),"mockMode":false,"backupEnabled":!self.safe,"restoreEnabled":false,"safeMode":self.safe,"reason":if self.legacy{"旧版管理器正在运行，当前只读。请从旧版托盘选择仅退出管理器，再重新打开 Rust 版。"}else{"安全模式已开启，服务控制和写入已暂停。"},"controlEnabled":s["controlEnabled"],"paths":{"userData":home,"config":home.join("config/config.json"),"logs":home.join("logs")}})),
            "settings:get"=>{let mut view=s.clone();view["existingProfile"]=upgrade::info(home,&s);view["migrationOrigin"]=config::load(home.join("config/config.json"))["migrationOrigin"].clone();view["migrationSummary"]=migration::summary(&view);Ok(view)},
            "settings:save"=>{
                ensure!(p.get("harnessAccount").is_none() || p["harnessAccount"]==s["harnessAccount"], "请从智能体页面切换授权方式");
                if p["embeddedHarness"]==true && s["embeddedHarness"]!=true {
                    config::harness_ready(Path::new(txt(&s["repoRoot"])), &resources(),s["harnessAccount"]==true)?;
                }
                config::update(home,&p)
            },
            "control:set-enabled"=>{let on=p["enabled"]==true;config::update(home,&json!({"controlEnabled":on}))?;Ok(json!({"enabled":on}))},
            "settings:find-installations"=>{
                let manual=p["chooseFolder"]==true;
                let rows=system::discover(&s,manual,self.test)?;
                if !rows.is_null() && self.writable(){
                    self.worker.call("@migration-record",json!({"rows":&rows,"append":manual}))?;
                }
                Ok(rows)
            },
            "install:status" if self.worker.absent()=>Ok(Value::Null),
            "memory:retry-dead"=>db::retry_dead(home,repo,&p),
            "install:pick-target"=>Ok(json!(rfd::FileDialog::new().set_title("选择组件安装目录（空文件夹）").pick_folder())),
            "migration:apply" if matches!(txt(&p["action"]),"profile-copy"|"profile-return")=>{
                self.worker.release_idle();
                ensure!(!self.test && p["confirmed"]==true && self.worker.absent(),"需先关闭正在运行的辅助任务，稍后重试");
                ensure!(p["action"]!="profile-copy" || self.profile_startup.lock().unwrap()["state"]!="blocked","请在总览重试自动迁移");
                let result=migration::apply(home,txt(&p["source"]),p["action"]=="profile-return")?;
                *self.profile_startup.lock().unwrap()=Value::Null;
                Ok(result)
            },
            "migration:apply"=>{
                ensure!(matches!(p["action"].as_str(),Some("fresh" | "reuse")),"只支持全新安装和原样接入");
                if p["action"]=="fresh" {ensure!(p["licenseAccepted"]==true,"请先接受 SnowLuma LICENSE 和 EULA");}
                self.worker.call(ch,p)
            },
            "config:summary"=>Ok(config::summary(repo)),
            "data:config-pick"|"data:config-preview"|"data:config-import"|"data:config-export"=>config::transfer(home,&s,ch,&p),
            "logs:list"|"logs:tail"=>files::logs(repo,sl,ch,&p),
            "friend-settings:get"|"friend-settings:save"|"chat-settings:get"|"chat-settings:save"|"memory:auto-review-get"|"diary:set-enabled"=>config::social(repo,ch,&p),
            "diary:list"|"diary:get"=>db::diary(repo,ch,&p),
            "memory:list"|"memory:status"|"memory:candidate"|"memory:dead-letters"|"memory:growth"=>db::memory(home,repo,ch,&p),
            "memory:source"|"memory:review-audit"|"memory:change-audit"=>evidence::query(home,repo,ch,&p),
            "install:catalog"=>{let mut data:Value=serde_json::from_str(include_str!("../catalog.tmp"))?;
                data["defaultRoot"]=json!(PathBuf::from(env::var_os("LOCALAPPDATA").context("缺少本地目录")?).join("Dafiyu/components"));Ok(data)},
            "memory:maibot-pick"|"memory:qqbridge-pick"=>Ok(rfd::FileDialog::new().set_title("选择记忆数据库").add_filter("SQLite",&["db","sqlite","sqlite3"]).pick_file().map(|file|json!({"ok":true,"path":file})).unwrap_or(json!({"ok":false,"cancelled":true}))),
            "backups:export"|"backups:export-latest"|"backups:list"|"backups:create"|"backups:verify"|"backups:restore-drill"=>files::backups(self,repo,ch,&p),
            "health:snapshot"=>{
                let mut cache=self.snapshot.lock().unwrap();
                if let Some((t,v))=&*cache{if p["fresh"] != true && t.elapsed()<Duration::from_millis(config::resources(&s).health_ms){return Ok(v.clone());}}
                let v=health::snapshot(self,&s)?;*cache=Some((Instant::now(),v.clone()));Ok(v)
            },
            "setup:status"=>{let map=health::listeners()?;Ok(json!({"snowlumaRoot":sl,"repoRoot":repo,"bridgeInstalled":repo.join("src/bridge.js").is_file(),"webuiInitialized":sl.join("config/webui.json").is_file(),"bridgeTokenReady":health::token(repo).is_some(),"controlEnabled":s["controlEnabled"],"snowlumaOnline":map.contains_key(&5099),"bridgeOnline":map.contains_key(&health::ports(repo)[3])}))},
            "clipboard:write"=>{let text=txt(&p["text"]);let len=text.encode_utf16().count();ensure!((1..=20000).contains(&len),"文本为空或过长");arboard::Clipboard::new()?.set_text(text)?;Ok(json!({"ok":true,"length":len}))},
            "app:open-external"=>{let url=tauri::Url::parse(txt(&p["url"]))?;ensure!(url.origin().ascii_serialization()=="https://github.com"&&url.path().starts_with("/taoshur/dafiyu-qq-desktop/releases")&&url.username().is_empty(),"仅允许项目发布页");worker::shell(url.as_str())?;Ok(json!({"ok":true}))},
            "control:recover-sentinel"|"control:state"|"control:preflight"|"control:start"|"control:stop"|"services:action"|"recovery:status"|"startup:info"|"startup:status"|"watchdog:status"|"autostart:status"|"autostart:register"|"autostart:unregister"=>service::route(self,&s,ch,p),
            "bilibili:status"|"bilibili:ack"=>system::bili(home,repo,ch,&p),
            "environment:detect"=>self.worker.call("@environment",json!({"snapshot":self.run("health:snapshot",Value::Null)?,"network":!self.test&&p["network"]!=false})),
            _=>self.worker.call(ch,p)
        };
        if mutation {
            *self.snapshot.lock().unwrap() = None;
        }
        result
    }
}
#[tauri::command]
async fn dispatch(
    webview: Webview,
    app: AppHandle,
    channel: String,
    payload: Value,
) -> std::result::Result<Value, String> {
    if webview.label() != "main" || !webview.url().is_ok_and(|u| desktop::local(&u)) {
        return Err("仅限本地控制台".into());
    }
    let ctx = app.state::<Arc<Context>>().inner().clone();
    if channel == "health:watch" {
        desktop::watch_services(ctx, webview, payload == true);
        return Ok(json!(true));
    }
    if ctx.test && channel == "qa:report" {
        let phase = txt(&payload["phase"]);
        if !matches!(
            phase,
            "dom" | "overview" | "rendered" | "reopened" | "failed"
        ) {
            return Err("未知阶段".into());
        }
        let _ = config::save(
            &ctx.home.join(format!("{phase}.json")),
            &json!({"elapsedMs":ctx.start.elapsed().as_millis(),"detail":payload}),
        );
        desktop::smoke(app, phase.to_owned());
        return Ok(json!(true));
    }
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(op)=channel.strip_prefix("agent:") {
            agent::handle(&ctx,op,&payload)
        } else if channel == "home:daily" {
            ledger::daily(&ctx)
        } else if channel == "home:harness-probe" {
            home::probe(&ctx, &payload)
        } else if channel == "home:pause" {
            home::pause(&ctx, &payload)
        } else if channel == "health:diagnostics" {
            diagnostics::inspect(&ctx, payload["save"]==true)
        } else if channel == "migration:apply" && payload["action"]=="profile-retry" {
            migration::retry(&ctx, &payload)
        } else if channel == "health:storage" {
            maintenance::request(&ctx,txt(&payload["action"]))
        } else if channel == "health:performance" {
            performance::report(&ctx)
        } else if channel.starts_with("embed:") {
            desktop::embed(&app, &ctx, &channel, &payload)
        } else {
            ctx.run(&channel, payload)
        }
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| files::redact(&format!("{e:#}")))
}
fn start() -> Result<()> {
    if env::args().nth(1).as_deref() == Some("--platform") {
        return worker::platform(&env::args().nth(2).unwrap_or_default());
    }
    let test = flag("--self-test") || flag("--smoke");
    let legacy = !test && health::legacy();
    let home = if test {
        let home = env::temp_dir().join(format!("df-rust-qa-{}-{}", std::process::id(), now()));
        fs::create_dir(&home)?;
        home
    } else {
        PathBuf::from(env::var_os("APPDATA").context("APPDATA 缺失")?).join("dafiyu-desktop")
    };
    let protected = !test && !legacy && !flag("--inspect") && !flag("--safe-mode") && upgrade::preserve(&home).is_err();
    let ctx = Arc::new(Context::new(
        home,
        resources(),
        protected || legacy || flag("--safe-mode") || flag("--inspect"),
        legacy,
        test,
    )?);
    if flag("--inspect") {
        return system::inspect(&ctx);
    }
    if test {
        system::fixture(&ctx)?;
    }
    if flag("--self-test") {
        let r = system::check(&ctx);
        ctx.worker.shutdown();
        return r;
    }
    desktop::run(ctx)
}
fn main() {
    if let Err(e) = start() {
        if !flag("--platform") {
            let _ = fs::write(
                env::temp_dir().join("dafiyu-rust-error.log"),
                files::redact(&format!("{e:#}")),
            );
        }
        std::process::exit(1);
    }
}
#[cfg(test)]
mod tests;
