use super::*;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use windows::{
    core::{Interface, BSTR},
    Win32::System::{Com::*, TaskScheduler::*, Variant::VARIANT},
};

struct Com;
impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}
fn task(name: &str) -> Result<Value> {
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let _com = Com;
        let scheduler: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
        let empty = VARIANT::default();
        scheduler.Connect(&empty, &empty, &empty, &empty)?;
        let folder = scheduler.GetFolder(&BSTR::from("\\"))?;
        let task = match folder.GetTask(&BSTR::from(name)) {
            Ok(t) => t,
            Err(e) if e.code().0 as u32 == 0x80070002 => {
                return Ok(
                    json!({"name":name,"task":name,"exists":false,"enabled":false,"matches":false}),
                )
            }
            Err(e) => return Err(e.into()),
        };
        let enabled = task.Enabled()?.0 != 0;
        let state = match task.State()? {
            TASK_STATE_DISABLED => "Disabled",
            TASK_STATE_RUNNING => "Running",
            TASK_STATE_READY => "Ready",
            TASK_STATE_QUEUED => "Queued",
            _ => "Unknown",
        };
        let mut matches = false;
        if name == "DafiyuManager" {
            let def = task.Definition()?;
            let actions = def.Actions()?;
            let triggers = def.Triggers()?;
            let a: IExecAction = actions.get_Item(1)?.cast()?;
            let mut exe = BSTR::default();
            let mut args = BSTR::default();
            let mut kind = TASK_TRIGGER_TYPE2::default();
            a.Path(&mut exe)?;
            a.Arguments(&mut args)?;
            triggers.get_Item(1)?.Type(&mut kind)?;
            let mut ac = 0;
            let mut tc = 0;
            actions.Count(&mut ac)?;
            triggers.Count(&mut tc)?;
            matches = kind == TASK_TRIGGER_LOGON
                && ac == 1
                && tc == 1
                && args.to_string().trim() == "--hidden"
                && exe
                    .to_string()
                    .trim_matches('"')
                    .eq_ignore_ascii_case(&env::current_exe()?.to_string_lossy());
        }
        let age = task.LastRunTime().ok().filter(|&d| d > 36526.).map(|d| {
            let local = chrono::Local::now()
                .naive_local()
                .and_utc()
                .timestamp_millis();
            local
                .saturating_sub(((d - 25569.) * 86400000.) as i64)
                .max(0)
        });
        Ok(
            json!({"name":name,"task":name,"exists":true,"enabled":enabled,"state":state,"matches":matches,"age":age}),
        )
    }
}
fn auto(ctx: &Context, ch: &str, p: &Value) -> Result<Value> {
    const NAME: &str = "DafiyuManager";
    let command = format!("\"{}\" --hidden", env::current_exe()?.display());
    let file = ctx.home.join("state/autostart.json");
    let marker = config::load(&file);
    let owned = marker["owned"] == true && marker["command"] == command;
    let item = match task(NAME) {
        Ok(t) => t,
        Err(e) => {
            return Ok(json!({"ok":false,"taskName":NAME,"state":"error","reason":e.to_string()}))
        }
    };
    let state = if item["exists"] != true {
        "absent"
    } else if item["matches"] != true {
        "conflict"
    } else if owned {
        "registered"
    } else {
        "registered-unowned"
    };
    if ch == "autostart:status" {
        return Ok(
            json!({"state":state,"taskName":NAME,"expectedCommand":command,"existing":item,"owned":owned,"reason":if state=="conflict"{"同名任务指向其他版本，请先从原管理器关闭登录自启。"}else{""}}),
        );
    }
    ensure!(
        p["confirm"] == true && !ctx.test && ctx.writable(),
        "仅允许正式版确认后修改登录任务"
    );
    let register = ch == "autostart:register";
    if state == "conflict" || !register && state == "registered-unowned" {
        return Ok(json!({"ok":false,"reason":"拒绝覆盖或删除其他版本创建的任务"}));
    }
    if register == (item["exists"] == true) {
        return Ok(json!({"ok":true,"action":"unchanged","state":state}));
    }
    let run = |args: &[&str]| -> Result<()> {
        let tool = PathBuf::from(env::var_os("SystemRoot").context("SystemRoot")?)
            .join("System32/schtasks.exe");
        let out = Command::new(tool)
            .args(args)
            .stdin(Stdio::null())
            .creation_flags(0x08000000)
            .output()?;
        ensure!(
            out.status.success(),
            "登录任务修改失败，未获得权限或存在同名任务"
        );
        Ok(())
    };
    if register {
        run(&[
            "/Create", "/TN", NAME, "/TR", &command, "/SC", "ONLOGON", "/RL", "LIMITED",
        ])?;
        let result = (|| -> Result<()> {
            ensure!(task(NAME)?["matches"] == true, "任务核验失败");
            config::save(
                &file,
                &json!({"owned":true,"command":command,"createdAt":chrono::Utc::now().to_rfc3339()}),
            )
        })();
        if result.is_err() && task(NAME)?["matches"] == true {
            let _ = run(&["/Delete", "/TN", NAME, "/F"]);
        }
        result?;
    } else {
        ensure!(task(NAME)?["matches"] == true && owned, "任务归属已变化");
        run(&["/Delete", "/TN", NAME, "/F"])?;
        ensure!(task(NAME)?["exists"] == false, "任务仍存在");
        fs::remove_file(file)?;
    }
    Ok(json!({"ok":true,"action":if register{"created"}else{"removed"},"taskName":NAME}))
}
fn startup() -> Value {
    let mut errors = vec![];
    let mut query = |k: &str| {
        task(k).unwrap_or_else(|e| {
            errors.push(format!("{k}: {e}"));
            json!({"task":k,"exists":false,"enabled":false})
        })
    };
    let bridge = query("qq-bridge");
    let watchdog = query("qq-bridge-watchdog");
    let manager = query("DafiyuManager");
    let path = PathBuf::from(env::var_os("APPDATA").unwrap_or_default())
        .join(r"Microsoft\Windows\Start Menu\Programs\Startup\snowluma-start.vbs");
    json!({"qqBridge":bridge,"watchdog":watchdog,"managerAutostart":manager,"snowlumaStartup":{"path":path,"exists":path.is_file()},"originalAutostartDisabled":bridge["enabled"]==false&&!path.is_file()&&errors.is_empty(),"managerAutostartReady":manager["matches"]==true&&manager["enabled"]==true,"errors":errors,"checkedAt":now()})
}
fn watchdog(ctx: &Context, repo: &Path) -> Value {
    let mut cached = ctx.watchdog.lock().unwrap();
    let item = if let Some((t, v)) = &*cached {
        if t.elapsed() < Duration::from_secs(60) {
            Some(v.clone())
        } else {
            None
        }
    } else {
        None
    };
    let item = item.unwrap_or_else(|| {
        let v = task("qq-bridge-watchdog").unwrap_or_else(|e| json!({"error":e.to_string()}));
        *cached = Some((Instant::now(), v.clone()));
        v
    });
    let path = repo.join("state/watchdog.disabled");
    let exists = path.exists();
    let age = item["age"].as_u64().or_else(|| {
        files::meta(&repo.join("state/watchdog.log"))["mtimeMs"]
            .as_u64()
            .filter(|&n| n > 0)
            .map(|n| now().saturating_sub(n))
    });
    let (v, h) = if item["error"].is_string() {
        ("unknown", "无法查询看门狗任务")
    } else if item["exists"] != true {
        ("missing", "未找到原看门狗任务，桥接崩溃后需手动恢复")
    } else if item["enabled"] != true {
        ("disabled", "看门狗任务已禁用")
    } else if exists {
        ("sentinel", "用户或管理器已主动暂停看门狗")
    } else if age.is_some_and(|n| n > 900000) {
        ("silent", "看门狗超过 15 分钟未运行")
    } else {
        ("ok", "")
    };
    json!({"task":item,"sentinel":{"path":path,"exists":exists},"lastRunAgeMs":age,"verdict":v,"hint":h,"checkedAt":now()})
}
fn intent(ctx: &Context) -> Value {
    let data = config::load(ctx.home.join("state/control-intent.json"));
    if data["services"].is_object() {
        data["services"].clone()
    } else {
        json!({})
    }
}
pub(super) fn busy(repo: &Path) -> &'static str {
    let mut min = u64::MAX;
    for name in [
        "bridge.log",
        "qq-activity.log",
        "tool-calls.jsonl",
        "memory.db-wal",
    ] {
        let m = files::meta(&repo.join("state").join(name));
        let Some(at) = m["mtimeMs"]
            .as_u64()
            .filter(|n| *n > 0 && *n <= now() + 300000)
        else {
            return "unknown";
        };
        min = min.min(now().saturating_sub(at));
    }
    if min <= 10000 {
        "busy"
    } else if min < 30000 {
        "unknown"
    } else {
        "idle"
    }
}
fn recovery(ctx: &Context, s: &Value, limit: usize) -> Result<Value> {
    let repo = Path::new(txt(&s["repoRoot"]));
    let state = ctx.home.join("state");
    let records = health::records(&ctx.home);
    let intents = intent(ctx);
    let ids: Vec<u32> = ["bridge", "snowluma", "dsh"]
        .iter()
        .filter_map(|k| records[*k]["pid"].as_u64().map(|n| n as u32))
        .collect();
    let procs = health::processes(&ids, false)?;
    let map = health::listeners()?;
    let ports = health::ports(repo);
    let activity = busy(repo);
    let mut states = vec![];
    let mut owners = vec![];
    for (id, owner) in [
        (
            "bridge",
            if s["bridgeRecovery"] == true && watchdog_available() {
                "manager"
            } else {
                "watchdog"
            },
        ),
        ("snowluma", "manager"),
        ("dsh", "none"),
    ] {
        owners.push(json!({"id":id,"owner":owner}));
        let r = &records[id];
        let Some(pid) = r["pid"].as_u64() else {
            continue;
        };
        let proc = procs.get(&(pid as u32));
        let online = match id {
            "snowluma" => map.contains_key(&ports[0]) || map.contains_key(&ports[1]),
            "bridge" => map.contains_key(&ports[3]),
            _ => false,
        };
        let (kind, reason) = if intents[id]["intent"] == "stopped-by-user" {
            ("stopped-by-user", "用户主动停止")
        } else if proc.is_none() {
            ("crashed", "托管进程已退出")
        } else if !proc.is_some_and(|p| p.matches(r)) {
            ("unknown", "进程身份不符")
        } else if id == "dsh" {
            ("unknown", "动态端口，请查看总览")
        } else if !online {
            ("degraded", "端口未就绪")
        } else if activity != "idle" {
            (activity, "忙碌或无法确认空闲")
        } else {
            ("healthy", "进程与端口正常")
        };
        states.push(json!({"id":id,"owner":owner,"state":kind,"reason":reason}));
    }
    let (history, _) =
        files::tail(&state.join("recovery-history.jsonl"), 65536).unwrap_or_default();
    let mut entries: Vec<Value> = history
        .lines()
        .rev()
        .filter_map(|l| serde_json::from_str(l).ok())
        .take(limit)
        .collect();
    entries.reverse();
    Ok(
        json!({"state":config::load(state.join("recovery-state.json")),"history":entries,"ownership":owners,"states":states}),
    )
}
// Only an explicit, confirmed choice queues a switch. Never wake a stopped bridge.
pub(super) fn queue_auth(ctx: &Arc<Context>) {
    let target = ctx.settings();
    let rec = health::records(&ctx.home)["bridge"].clone();
    let generation = {
        let mut switch = ctx.auth_switch.lock().unwrap();
        switch.0 += 1;
        switch.1 = "";
        if target["embeddedHarness"] != true || rec["resident"] != true
            || rec["signature"] != "dafiyu-chat.exe" || !rec["startMs"].is_number() {
            return;
        }
        switch.1 = "waiting";
        switch.0
    };
    let ctx = Arc::clone(ctx);
    std::thread::spawn(move || {
        let result = apply_auth(&ctx, generation, &target, &rec).unwrap_or("manual");
        let mut switch = ctx.auth_switch.lock().unwrap();
        if switch.0 == generation { switch.1 = result; }
    });
}

fn auth_idle(s: &Value) -> bool {
    s["nativeBusy"] == false && s["adapterBusy"] == false && s["extracting"] != true
        && s["queuedWork"] == 0 && s["retryPending"] == 0 && s["harnessStarting"] != true
        && s["socialV2Paused"] == false
}

fn apply_auth(ctx: &Context, generation: u64, target: &Value, rec: &Value) -> Result<&'static str> {
    let repo = Path::new(txt(&target["repoRoot"]));
    let ports = health::ports(repo);
    let mut quiet = None;
    let deadline = Instant::now() + std::time::Duration::from_secs(300);
    while Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let Ok(_lock) = ctx.writes.try_lock() else { quiet = None; continue };
        let current = ctx.settings();
        if ctx.auth_switch.lock().unwrap().0 != generation || !ctx.writable() || ctx.test
            || ctx.exit.load(Ordering::SeqCst) || ctx.recovering.load(Ordering::SeqCst)
            || current["controlEnabled"] != true || current["embeddedHarness"] != true
            || current["repoRoot"] != target["repoRoot"] || current["harnessAccount"] != target["harnessAccount"]
            || health::records(&ctx.home)["bridge"] != *rec || migration::pending(ctx)
            || intent(ctx)["bridge"]["intent"] == "stopped-by-user" {
            return Ok("");
        }
        let map = health::listeners()?;
        if !ports[3..].iter().all(|p| map.get(p).is_some_and(|pid| rec["pid"] == *pid)) {
            return Ok("manual");
        }
        let Some(s) = health::status(repo, ports[3]) else { quiet = None; continue };
        if s["embeddedHarness"] != true || !s["harnessAccount"].is_boolean() { return Ok("manual"); }
        if s["harnessAccount"] == target["harnessAccount"] { return Ok(""); }
        if !auth_idle(&s) || !ports[..2].iter().all(|p| map.contains_key(p)) {
            quiet = None;
            continue;
        }
        let activity = json!([s["nativeReceived"],s["nativeSent"],s["adapterStarts"],s["routeSeq"]]);
        if quiet.as_ref() != Some(&activity) { quiet = Some(activity); continue; }
        if !watchdog_available() || !unified_compatible(repo, &resources())? { return Ok("manual"); }
        verify_bridge_scope(repo, true)?;
        config::harness_ready(repo, &resources(), current["harnessAccount"] == true)?;
        upgrade::guard(repo)?;
        if !ctx.writable() || ctx.exit.load(Ordering::SeqCst) { return Ok(""); }
        // Use the pinned process and authenticated shutdown pipe. No forced stop.
        let Some(stop) = stop::bridge(ctx, repo, &ports, rec, false)? else { return Ok("manual") };
        if stop["needsConfirm"] == true { quiet = None; continue; }
        if stop["ok"] != true { return Ok("manual"); }
        *ctx.snapshot.lock().unwrap() = None;
        let started = control(ctx, &current, "control:start", json!({"id":"bridge"}));
        *ctx.snapshot.lock().unwrap() = None;
        if !started.is_ok_and(|r| r["ok"] == true) { return Ok("startFailed"); }
        return Ok("");
    }
    Ok("manual")
}

#[test]
fn auth_only_switches_when_confirmed_idle() {
    let s = json!({"nativeBusy":false,"adapterBusy":false,"queuedWork":0,"retryPending":0,"socialV2Paused":false});
    assert!(auth_idle(&s));
    assert!(!auth_idle(&Value::Null));
    for field in ["nativeBusy","adapterBusy","extracting","harnessStarting","socialV2Paused","queuedWork","retryPending"] {
        let mut busy = s.clone();
        busy[field] = json!(true);
        assert!(!auth_idle(&busy));
    }
}

fn control(ctx: &Context, s: &Value, ch: &str, p: Value) -> Result<Value> {
    let id = txt(&p["id"]);
    ensure!(matches!(id, "bridge" | "snowluma" | "dsh"), "未知服务");
    if ch == "services:action" {
        ensure!(
            matches!(txt(&p["action"]), "start" | "stop" | "restart"),
            "未知操作"
        );
        return Ok(
            json!({"ok":true,"simulated":true,"service":id,"action":p["action"],"message":"仅预览，未执行服务操作","plan":["核对进程归属与端口","检查依赖和活动任务","执行操作后复查健康状态"]}),
        );
    }
    if s["controlEnabled"] != true {
        return Ok(json!({"ok":false,"reason":"请先启用真实控制"}));
    }
    ensure!(!ctx.test, "隔离环境不操作真实服务");
    let repo = Path::new(txt(&s["repoRoot"]));
    let rec = health::records(&ctx.home);
    let record = &rec[id];
    let ports = health::ports(repo);
    let map = health::listeners()?;
    let pid = record["pid"].as_u64().unwrap_or_default() as u32;
    let procs = health::processes(&[pid], true)?;
    if ch == "control:stop" {
        if !procs.get(&pid).is_some_and(|proc| proc.matches(record)) {
            return Ok(
                json!({"ok":false,"identity":false,"external":true,"reason":"未找到身份一致的托管进程，拒绝停止"}),
            );
        }
        if id == "bridge" && (p["force"] != true || record["signature"] == "dafiyu-chat.exe") {
            if let Some(result) = stop::bridge(ctx, repo, &ports, record, p["confirmBusy"] == true)?
            {
                return Ok(result);
            }
            ensure!(
                record["signature"] != "dafiyu-chat.exe",
                "Rust 引擎退出通道未确认，已保留进程"
            );
        }
    } else {
        if procs.get(&pid).is_some_and(|proc| proc.matches(record)) {
            return Ok(json!({"ok":false,"already":true,"reason":"服务已经启动"}));
        }
        let occupied = match id {
            "snowluma" => {
                ports[..3].iter().any(|port| map.contains_key(port))
                    || procs.values().any(|p| {
                        p.sig("index.mjs")
                            && p.path().eq_ignore_ascii_case(
                                &Path::new(txt(&s["snowlumaRoot"]))
                                    .join("node.exe")
                                    .to_string_lossy(),
                            )
                    })
            }
            "bridge" => {
                ports[3..].iter().any(|port| map.contains_key(port))
                    || procs.values().any(|p| {
                        p.sig("start-bridge.mjs")
                            && p.cmd().replace('/', "\\").to_lowercase().contains(
                                &repo
                                    .join("scripts/start-bridge.mjs")
                                    .to_string_lossy()
                                    .replace('/', "\\")
                                    .to_lowercase(),
                            )
                    })
            }
            _ => procs
                .values()
                .any(|p| p.path().eq_ignore_ascii_case(txt(&s["dshExe"]))),
        };
        if occupied {
            return Ok(
                json!({"ok":false,"external":true,"reason":"检测到已有实例或端口冲突，未重复启动"}),
            );
        }
        if id == "bridge" && !ports[..2].iter().all(|port| map.contains_key(port)) {
            return Ok(
                json!({"ok":false,"dependency":"snowluma","reason":"请先等待 OneBot HTTP 和 WebSocket 就绪"}),
            );
        }
        if matches!(id, "snowluma" | "bridge") {
            if id == "bridge" {
                upgrade::guard(repo)?;
            }
            return start_managed(ctx, s, &p, &ports, id);
        }
    }
    // Retain the controller's full process-tree recheck, busy confirmation and watchdog handshake.
    ctx.worker.call(ch, p)
}
pub(super) fn managed_listener(proc: &health::Proc, record: &Value, child_sig: &str) -> bool {
    proc.matches(record)
        || (record["pid"] == proc.parent_process_id
            && proc.parent_process_id != 0
            && proc.start() >= record["startMs"].as_i64().unwrap_or(i64::MAX)
            && proc.start() > 0
            && !proc.path().is_empty()
            && (proc.path().eq_ignore_ascii_case(txt(&record["exe"]))
                || (child_sig == "index.mjs"
                    && record["signature"] == "index.mjs"
                    && txt(&record["exe"]).eq_ignore_ascii_case(
                        &resources().join("dafiyu-host.exe").to_string_lossy(),
                    )
                    && proc.path().eq_ignore_ascii_case(txt(&record["snowNode"])))
                || (child_sig == "bridge.js"
                    && record["signature"] == "start-bridge.mjs"
                    && ["dafiyu-host.exe", "dafiyu-chat.exe"].iter().any(|exe| {
                        txt(&record["exe"])
                            .eq_ignore_ascii_case(&resources().join(exe).to_string_lossy())
                    })
                    && proc.path().eq_ignore_ascii_case(
                        &resources()
                            .join("SnowLuma")
                            .join("node.exe")
                            .to_string_lossy(),
                    )))
            && proc.sig(child_sig))
}

pub(super) fn recover_pause(ctx: &Context, repo: &Path, port: u16) -> Result<Value> {
    let marker = ctx.home.join("state/watchdog-sentinel.json");
    let pause = repo.join("state/watchdog.disabled");
    let data = config::load(&marker);
    let kept = |reason: &str| Ok(json!({"ok":false,"kept":true,"reason":reason}));
    if data["createdByDesktop"] != true || Path::new(txt(&data["sentinelPath"])) != pause {
        return kept("缺少此安装目录的桌面暂停记录，保留现状");
    }
    let rec = &health::records(&ctx.home)["bridge"];
    let Some(pid) = rec["pid"].as_u64().and_then(|n| u32::try_from(n).ok()) else {
        return kept("未找到托管桥接记录");
    };
    let Some(&owner) = health::listeners()?.get(&port) else {
        return kept("桥接尚未运行，保留暂停状态");
    };
    let procs = health::processes(&[pid, owner], false)?;
    if !procs.get(&pid).is_some_and(|p| p.matches(rec))
        || !procs
            .get(&owner)
            .is_some_and(|p| managed_listener(p, rec, "bridge.js"))
    {
        return kept("无法确认当前桥接身份，保留暂停状态");
    }
    let meta = fs::symlink_metadata(&pause)?;
    if !meta.is_file()
        || meta.len() != 0
        || meta.modified()? > fs::symlink_metadata(&marker)?.modified()?
        || config::load(&marker) != data
        || health::listeners()?.get(&port) != Some(&owner)
    {
        return kept("暂停文件或桥接状态已改变，保留现状");
    }
    fs::remove_file(pause)?;
    fs::remove_file(marker)?;
    Ok(json!({"ok":true,"removed":true,"reason":"桥接已在运行，已恢复 watchdog"}))
}
// Old and locally edited launchers continue to run their own startup logic.
fn packaged_bridge(repo: &Path, res: &Path) -> bool {
    use sha2::{Digest, Sha256};
    if !res.join("dafiyu-host.exe").is_file() || !res.join("SnowLuma/node.exe").is_file() {
        return false;
    }
    let pair = |rel: &str| -> Option<(Vec<u8>, Vec<u8>)> {
        let local = repo.join(rel);
        let stock = res.join("qq-bridge").join(rel);
        for path in [&local, &stock] {
            let meta = path.symlink_metadata().ok()?;
            if !meta.is_file() || meta.len() == 0 || meta.len() > 32 * 1024 * 1024 {
                return None;
            }
        }
        Some((fs::read(local).ok()?, fs::read(stock).ok()?))
    };
    if !pair("scripts/start-bridge.mjs").is_some_and(|(a, b)| a == b) {
        return false;
    }
    let Some((loader, stock_loader)) = pair("src/native.js") else {
        return false;
    };
    if !crate::bridge_abi::compatible("src/native.js", &loader, &stock_loader) {
        return false;
    }
    let Some((addon, stock_addon)) = pair("src/dafiyu-core.node") else {
        return false;
    };
    if loader == stock_loader {
        return addon == stock_addon;
    }
    if String::from_utf8_lossy(&loader).contains("core.coreVersion() !== '4.2.0'") {
        return format!("{:x}", Sha256::digest(&addon))
            == "e14aa3bb3a98a1a431f2207f951d249011a4ebf5b876ac60e9ff67070f5e626a";
    }
    // Known 4.1.0 release and automatic migration builds. The original
    // bridge still loads its own matching addon. Never mix these pairs.
    matches!(
        format!("{:x}", Sha256::digest(&addon)).as_str(),
        "2bff97e7ce2f783617eb64f9441f89a4007faf2f0fea4f35f7e1f581194a210a"
            | "00da311e94a235a8acd4b593ded6c2a4bf68263ebaaf886e1bd395c2ddc7b92f"
    )
}
#[test]
fn hosted_41_bridge_keeps_its_own_loader() {
    let Some(base) = env::var_os("DF_TEST_BUILD") else {
        return;
    };
    let Some(old) = env::var_os("DF_OLD_BUILD") else {
        return;
    };
    let res = PathBuf::from(base).join("resources");
    let old = PathBuf::from(old).join("resources/qq-bridge");
    assert!(packaged_bridge(&old, &res));
    assert!(packaged_bridge(&res.join("qq-bridge"), &res));
}
// Only select a transport before launch. Never retry a failed or live process
// with another launcher: it may already have a lock, a session or pending sends.
fn unified_compatible(repo: &Path, res: &Path) -> Result<bool> {
    if !repo.is_absolute() || !repo.join("src/bridge.js").is_file() {
        return Ok(false);
    }
    for rel in ["scripts/start-bridge.mjs", "src/native.js"] {
        let local = repo.join(rel);
        if !local
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() < 1024 * 1024)
            || !crate::bridge_abi::compatible(
                rel,
                &fs::read(local)?,
                &fs::read(res.join("qq-bridge").join(rel))?,
            )
        {
            return Ok(false);
        }
    }
    let cfg = config::read(repo.join("config.json"))?;
    let ws = cfg["snowluma"]["wsUrl"]
        .as_str()
        .unwrap_or("ws://127.0.0.1:3001");
    if !tauri::Url::parse(ws).is_ok_and(|u| {
        u.scheme() == "ws"
            && matches!(u.host_str(), Some("127.0.0.1" | "localhost"))
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
    }) {
        return Ok(false);
    }
    for rel in [
        "dafiyu-chat.exe",
        "SnowLuma/node.exe",
        "resident.mjs",
        "songbook.mjs",
        "full-engine.mjs",
        "qq-bridge/src/dafiyu-core.node",
        "qq-bridge/src/space-tools.js",
    ] {
        ensure!(
            res.join(rel).is_file(),
            "缺少消息桥接组件 {rel}，请修复管理器安装"
        );
    }
    // This read-only probe assembles the local modules without running bridge.js.
    // Only a contract mismatch can select the compatibility launcher.
    let mut probe = Command::new(res.join("SnowLuma/node.exe"));
    probe
        .current_dir(repo)
        .arg(res.join("full-engine.mjs"))
        .arg("--check-contract")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("DAFIYU_TASK_ID")
        .env_remove("DAFIYU_BRIDGE_STOP_KEY")
        .env("DAFIYU_NATIVE", "1")
        .env("DAFIYU_CHECK_RESIDENT", "1")
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = probe.spawn()?;
    let until = Instant::now() + Duration::from_secs(8);
    loop {
        if let Some(exit) = child.try_wait()? {
            if exit.code() == Some(78) {
                return Ok(false);
            }
            ensure!(exit.success(), "桥接组件检查失败，请检查安装文件");
            return Ok(true);
        }
        if Instant::now() >= until {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("桥接组件检查超时，暂未启动")
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}
// Legacy metadata is checked only at startup, never for message dispatch.
// A previously restricted project must not silently start replying to its entire allow list.
fn verify_bridge_scope(repo: &Path, resident: bool) -> Result<()> {
    let marker = repo.join("state/mode.json");
    if marker.try_exists()? {
        let saved = config::read(&marker).ok();
        ensure!(saved.as_ref().is_some_and(|v| matches!(txt(&v["mode"]), "reserved2" | "simulation")),
            "无法确认旧项目的回复权限，已暂停启动。请核对主人、白名单和好友自动授权，确认后将 state/mode.json 移出项目留存。");
    }
    if !resident {
        let entry = repo.join("src/bridge.js");
        if entry.try_exists()? {
            let code = fs::read_to_string(entry)?;
            ensure!(
                !code.contains("/api/mode") && !code.contains("let currentMode ="),
                "旧版消息路由无法安全启动。请先查看总览的迁移提示，停止旧桥接后从托盘退出并重新打开管理器，或在设置中复制并迁移到新项目。"
            );
        }
    }
    Ok(())
}

#[test]
fn ambiguous_legacy_access_cannot_expand() {
    let dir = std::env::temp_dir().join(format!(
        "df-access-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(dir.join("state")).unwrap();
    let file = dir.join("state/mode.json");
    assert!(verify_bridge_scope(&dir, true).is_ok());
    for raw in [r#"{"mode":"old"}"#, "{}", "invalid"] {
        fs::write(&file, raw).unwrap();
        assert!(verify_bridge_scope(&dir, true).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), raw);
    }
    fs::write(&file, r#"{"mode":"reserved2"}"#).unwrap();
    assert!(verify_bridge_scope(&dir, true).is_ok());
    fs::create_dir(dir.join("src")).unwrap();
    fs::write(dir.join("src/bridge.js"), "legacy /api/mode").unwrap();
    assert!(verify_bridge_scope(&dir, false).is_err());
    fs::remove_dir_all(dir).unwrap();
}

// A custom or partially upgraded install must keep the vendor supervisor.
fn slim_snow_host(dir: &Path, host: &Path) -> bool {
    use sha2::{Digest, Sha256};
    if !host.is_file() {
        return false;
    }
    let Ok(pins) = serde_json::from_str::<std::collections::BTreeMap<String, String>>(
        include_str!("../scripts/snow-runtime.json"),
    ) else {
        return false;
    };
    pins.len() == 6
        && pins.iter().all(|(name, expected)| {
            let path = dir.join(name);
            if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
                return false;
            }
            let Ok(mut f) = fs::File::open(path) else {
                return false;
            };
            let mut digest = Sha256::new();
            std::io::copy(&mut f, &mut digest).is_ok()
                && format!("{:x}", digest.finalize()) == *expected
        })
}

// Only the tested distribution inherits these V8 flags (also in its child).
// Stream the digest once per eco launch without buffering the full executable.
fn known_snow_node(node: &Path) -> bool {
    use sha2::{Digest, Sha256};
    if !node.metadata().is_ok_and(|m| m.len() == 93_915_464) {
        return false;
    }
    let Ok(mut file) = fs::File::open(node) else {
        return false;
    };
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).is_ok()
        && format!("{:x}", hash.finalize())
            == "d702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5"
}

fn eco_snow_node(mode: &str, known: bool) -> bool {
    known && mode == "eco"
}
#[test]
fn snow_flags_require_eco_and_known_node() {
    let node = Path::new(env!("CARGO_MANIFEST_DIR")).join("../vendor/SnowLuma/node.exe");
    assert!(!eco_snow_node("balanced", true));
    assert!(!eco_snow_node("performance", true));
    assert!(!eco_snow_node("eco", false));
    assert!(eco_snow_node("eco", true));
    assert!(!known_snow_node(Path::new("Cargo.toml")));
    if node.exists() {
        assert!(known_snow_node(&node));
    }
    assert!(!slim_snow_host(Path::new("src"), Path::new("Cargo.toml")));
}

fn start_managed(ctx: &Context, s: &Value, p: &Value, ports: &[u16; 5], id: &str) -> Result<Value> {
    let snow = id == "snowluma";
    ensure!(snow || id == "bridge", "未知服务");
    let repo = Path::new(txt(&s["repoRoot"]));
    let resident =
        !snow && unified_compatible(repo, &resources())? && (ctx.test || watchdog_available());
    if !snow {
        verify_bridge_scope(repo, resident)?;
    }
    let hosted = !snow && !resident && packaged_bridge(repo, &resources());
    let (dir, exe, script, signature, port, seconds) = if snow {
        let dir = Path::new(txt(&s["snowlumaRoot"]));
        (
            dir,
            dir.join("node.exe"),
            "index.mjs",
            "index.mjs",
            ports[2],
            60,
        )
    } else if resident {
        (
            Path::new(txt(&s["repoRoot"])),
            resources().join("dafiyu-chat.exe"),
            "config.json",
            "dafiyu-chat.exe",
            ports[3],
            10,
        )
    } else {
        (
            Path::new(txt(&s["repoRoot"])),
            if hosted {
                resources().join("dafiyu-host.exe")
            } else {
                resources().join("SnowLuma").join("node.exe")
            },
            "scripts/start-bridge.mjs",
            "start-bridge.mjs",
            ports[3],
            25,
        )
    };
    ensure!(
        dir.is_absolute() && dir.join(script).is_file() && exe.is_file(),
        "缺少服务启动文件"
    );
    // This IPC protocol is specific to our Windows Node build. Check each
    // file only once on launch; unknown installations keep the upstream entry.
    let host = resources().join("dafiyu-host.exe");
    let known = snow && known_snow_node(&exe);
    let eco = eco_snow_node(txt(&s["resourceMode"]), known);
    let native_snow = known && !ctx.test && slim_snow_host(dir, &host);
    let exe = if native_snow { host } else { exe };
    let mut cmd = Command::new(&exe);
    if native_snow {
        cmd.arg(if eco { "--snow-eco" } else { "--snow" });
    } else if eco {
        cmd.args(["--optimize-for-size", "--max-semi-space-size=4"]);
    }
    cmd.env_remove("DAFIYU_SNOW_STOP_KEY");
    if snow {
        cmd.env_remove("SNOWLUMA_UPDATE_ROOT")
            .env_remove("NODE_CHANNEL_FD")
            .env_remove("NODE_CHANNEL_SERIALIZATION_MODE")
            .env_remove("DAFIYU_BRIDGE_STOP_KEY");
    }
    cmd.current_dir(dir)
        .arg(dir.join(script))
        .creation_flags(0x08000200)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.env_remove("DAFIYU_HARNESS_HOME").env_remove("DAFIYU_HARNESS_ACCOUNT");
    if resident && s["embeddedHarness"] == true {
        let account = s["harnessAccount"] == true;
        config::harness_ready(dir, &resources(),account)?;
        if account { cmd.env("DAFIYU_HARNESS_ACCOUNT","1"); }
        cmd.env("DAFIYU_HARNESS_HOME", ctx.home.join(if account {"harness-account"} else {"harness"}));
    }
    cmd.env("DAFIYU_RESIDENT", if resident { "1" } else { "0" });
    if resident {
        cmd.env("DAFIYU_CHAT_POLICY", txt(&s["resourceMode"]))
            .env("DAFIYU_DIRECT", "1")
            .env(
                "DAFIYU_OWNER_TOOLS",
                if s["residentTools"] == true { "1" } else { "0" },
            );
    }
    if resident && ctx.test {
        for name in [
            "USERPROFILE",
            "HOME",
            "TEMP",
            "TMP",
            "APPDATA",
            "LOCALAPPDATA",
            "DSH_HOME",
        ] {
            cmd.env(name, dir);
        }
        cmd.env_remove("DSH_PROXY_PORT")
            .env_remove("DSH_PROXY_TARGET");
    }
    if !snow {
        let mut paths = vec![if hosted {
            resources().join("SnowLuma")
        } else {
            exe.parent().unwrap().to_owned()
        }];
        paths.extend(env::split_paths(&env::var_os("PATH").unwrap_or_default()));
        cmd.env("PATH", env::join_paths(paths)?)
            .env("DAFIYU_DSH_EXE", txt(&s["dshExe"]));
    }
    if let Some(password) = p["env"].get("SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD") {
        ensure!(
            snow && (8..=128).contains(&txt(password).encode_utf16().count()),
            "仅 SnowLuma 允许设置 8–128 位初始密码"
        );
        cmd.env("SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD", txt(password));
    }
    // Per-launch capability for the local stop pipe. Kept out of process arguments,
    // user settings and renderer-visible service records.
    let stop_key = if snow && !native_snow {
        None
    } else {
        let key = format!("{:?}", windows::core::GUID::new()?).replace('-', "");
        cmd.env(
            if snow {
                "DAFIYU_SNOW_STOP_KEY"
            } else {
                "DAFIYU_BRIDGE_STOP_KEY"
            },
            &key,
        );
        Some(key)
    };
    let mut child = cmd.spawn()?;
    let pid = child.id();
    let saved = (|| -> Result<Value> {
        let procs = health::processes(&[pid], false)?;
        let proc = procs.get(&pid).context("服务已提前退出")?;
        ensure!(
            proc.start() > 0
                && proc.sig(signature)
                && proc
                    .path()
                    .eq_ignore_ascii_case(&exe.to_string_lossy().replace('/', "\\")),
            "无法核对服务身份 {signature}"
        );
        let mut record = json!({"id":id,"pid":pid,"parentPid":proc.parent_process_id,"exe":proc.path(),"startMs":proc.start(),"cmdline":proc.cmd(),"signature":signature,"resident":resident,"startedAt":chrono::Utc::now().to_rfc3339()});
        if native_snow {
            record["snowNode"] = json!(dir.join("node.exe"));
        }
        let f = ctx.home.join("state/services.json");
        let mut state = if f.exists() {
            config::read(&f)?
        } else {
            json!({})
        };
        ensure!(
            state["services"].is_null() || state["services"].is_object(),
            "服务记录损坏"
        );
        if let Some(key) = &stop_key {
            config::save(
                &ctx.home.join(if snow {
                    "state/snow-stop.json"
                } else {
                    "state/bridge-stop.json"
                }),
                &json!({"pid":pid,"startMs":proc.start(),"key":key}),
            )?;
        }
        state["services"][id] = record.clone();
        config::save(&f, &state)?;
        let file = ctx.home.join("state/control-intent.json");
        if file.exists() {
            let mut data = config::read(&file)?;
            if let Some(items) = data["services"].as_object_mut() {
                items.remove(id);
                config::save(&file, &data)?;
            }
        }
        Ok(record)
    })();
    if saved.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let record = saved?;
    let deadline = Instant::now() + Duration::from_secs(seconds);
    while Instant::now() < deadline && !ctx.exit.load(Ordering::Relaxed) {
        if child.try_wait()?.is_some() {
            return Ok(
                json!({"ok":false,"reason":if resident {"消息桥接启动失败，请核对项目配置、网关和端口，详情见项目 state/text-engine.log"} else {"服务启动后提前退出，请查看日志"}}),
            );
        }
        let map = health::listeners()?;
        if let Some(&owner) = map.get(&port) {
            let ids: Vec<_> = ports.iter().filter_map(|p| map.get(p).copied()).collect();
            let mut procs = health::processes(&ids, false)?;
            if native_snow {
                health::include_snow_parent(&mut procs, &record, &ids)?;
            }
            let matches = |id: &u32| {
                procs.get(id).is_some_and(|p| {
                    if native_snow {
                        health::native_snow_listener(p, &record, &procs)
                    } else {
                        managed_listener(p, &record, if snow { "index.mjs" } else { "bridge.js" })
                    }
                })
            };
            if matches(&owner) && child.try_wait()?.is_none() {
                if resident
                    && !health::status(dir, port).is_some_and(|v| {
                        v["fullEngine"]["engine"] == "rust-resident"
                            && v["nativeDispatch"] == true
                            && v["fullEngine"]["contract"] == 1
                    })
                {
                    std::thread::sleep(Duration::from_millis(200));
                    continue;
                }
                let ready = !snow
                    || (map.get(&ports[0]) == map.get(&ports[1])
                        && map.get(&ports[0]).is_some_and(matches));
                if !snow && !resident && dir.join("state/watchdog.disabled").exists() {
                    let _ = recover_pause(ctx, &dir, port);
                }
                return Ok(json!({"ok":true,"record":record,"starting":!ready,
                    "reason":if ready {"服务端口已就绪"} else {"WebUI 已就绪，请在 5099 登录 QQ"}}));
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Ok(
        json!({"ok":false,"record":record,"reason":format!("端口 {port} 尚未就绪，进程仍受托管，可检查日志或手动停止")}),
    )
}
pub fn route(ctx: &Context, s: &Value, ch: &str, p: Value) -> Result<Value> {
    let repo = Path::new(txt(&s["repoRoot"]));
    match ch {
        "control:recover-sentinel" => recover_pause(ctx, repo, health::ports(repo)[3]),
        "control:state" => {
            let path = repo.join("state/watchdog.disabled");
            let mut records = health::records(&ctx.home);
            for record in records.as_object_mut().unwrap().values_mut() {
                if let Some(r) = record.as_object_mut() {
                    r.retain(|k, _| {
                        matches!(
                            k.as_str(),
                            "id" | "pid" | "startedAt" | "startMs" | "parentPid" | "resident"
                        )
                    });
                }
            }
            Ok(
                json!({"enabled":s["controlEnabled"],"authSwitch":ctx.auth_switch.lock().unwrap().1,"sentinel":{"path":path,"exists":path.exists(),"marker":config::load(ctx.home.join("state/watchdog-sentinel.json"))},"records":records,"definitions":["snowluma","bridge","dsh"]}),
            )
        }
        "watchdog:status" => Ok(watchdog(ctx, repo)),
        "startup:status" => Ok(startup()),
        "control:preflight" => preflight(ctx, s, repo),
        "startup:info" => Ok(
            json!({"canRegister":!ctx.safe&&!ctx.test,"settings":{"bridgeRecovery":s["bridgeRecovery"],"managerAutostart":s["managerAutostart"],"botAutostart":s["botAutostart"],"autoRecovery":s["autoRecovery"]},"boundary":{"managerRunning":true,"managerAutostart":s["managerAutostart"],"botAutostart":s["botAutostart"],"autoRecovery":s["autoRecovery"],"afterManagerExit":{"servicesKeepRunning":true,"autoRecoveryContinues":false,"bridgeFallback":"原 qq-bridge-watchdog","snowluma":"无自动恢复","dsh":"无自动恢复"}},"intents":intent(ctx),"autostart":auto(ctx,"autostart:status",&p)?,"recovery":recovery(ctx,s,8)?}),
        ),
        "recovery:status" => recovery(ctx, s, 20),
        "control:start" | "control:stop" | "services:action" => control(ctx, s, ch, p),
        _ => auto(ctx, ch, &p),
    }
}
fn startup_bot(ctx: &Context) -> Result<()> {
    for id in ["snowluma", "bridge"] {
        let s = ctx.settings();
        if s["botAutostart"] != true
            || s["controlEnabled"] != true
            || ctx.exit.load(Ordering::Relaxed)
        {
            break;
        }
        if intent(ctx)[id]["intent"] == "stopped-by-user" {
            continue;
        }
        if id == "bridge" {
            for _ in 0..90 {
                if ctx.exit.load(Ordering::Relaxed) || !ctx.writable() {
                    return Ok(());
                }
                if health::snapshot(ctx, &s)?["services"][0]["state"] == "running" {
                    break;
                }
                std::thread::sleep(Duration::from_secs(2));
            }
            if health::snapshot(ctx, &s)?["services"][0]["state"] != "running" {
                return Ok(());
            }
        }
        let _guard = ctx.writes.lock().unwrap();
        if ctx.writable() && ctx.settings() == s && intent(ctx)[id]["intent"] != "stopped-by-user" {
            control(ctx, &s, "control:start", json!({"id":id}))?;
        }
    }
    Ok(())
}
fn log_background(home: &Path, msg: &str) -> Result<()> {
    use std::io::Write;
    let dir = home.join("logs");
    fs::create_dir_all(&dir)?;
    let f = dir.join("rust-background.log");
    let body: String = msg.chars().take(4096).collect();
    let line = format!("{} {}\n", now(), body.replace(['\r', '\n'], " "));
    if f.metadata()
        .is_ok_and(|m| m.len() + line.len() as u64 > 1024 * 1024)
    {
        fs::rename(&f, dir.join("rust-background.previous.log"))?;
    }
    fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(f)?
        .write_all(line.as_bytes())?;
    Ok(())
}
pub fn schedule(ctx: Arc<Context>) {
    std::thread::spawn(move || {
        let log = |e: anyhow::Error| {
            let _ = log_background(&ctx.home, &files::redact(&e.to_string()));
        };
        if !ctx.writable() {
            return;
        }
        let dy = ctx.home.join("state/douyin");
        let cfg = config::load(dy.join("config.json"));
        let writes = &cfg["writes"];
        if cfg["enabled"] == true
            && ((writes["dm"] == true && writes["autoDm"] == true)
                || (writes["commentMention"]["enabled"] == true
                    && dy.join("cookie-rust.dpapi").is_file()))
        {
            if let Err(e) = ctx.worker.call("@startup", Value::Null) {
                log(e);
            }
        }
        if let Err(e) = startup_bot(&ctx) {
            log(e);
        }
        let mut guard = BridgeGuard::default();
        loop {
            std::thread::sleep(Duration::from_secs(30));
            if ctx.exit.load(Ordering::Relaxed) {
                return;
            }
            if !ctx.writable() {
                ctx.worker.shutdown();
                continue;
            }
            let s = ctx.settings();
            ctx.worker
                .reap(Duration::from_secs(config::resources(&s).worker_s));
            if let Err(e) = guard.tick(&ctx, &s) {
                log(e);
            }
            if s["autoRecovery"] != true
                || s["controlEnabled"] != true
                || intent(&ctx)["snowluma"]["intent"] == "stopped-by-user"
            {
                continue;
            }
            let rec = health::records(&ctx.home);
            let Some(pid) = rec["snowluma"]["pid"].as_u64() else {
                continue;
            };
            if !health::processes(&[pid as u32], false)
                .is_ok_and(|ps| !ps.contains_key(&(pid as u32)))
            {
                continue;
            }
            let repo = Path::new(txt(&s["repoRoot"]));
            if busy(repo) != "idle"
                || !health::listeners()
                    .is_ok_and(|m| health::ports(repo)[..3].iter().all(|p| !m.contains_key(p)))
            {
                continue;
            }
            // Preserve the shared recovery lease and persistent attempt budget across upgrades.
            if let Ok(_guard) = ctx.writes.try_lock() {
                if ctx.writable() && !ctx.exit.load(Ordering::Relaxed) {
                    if let Err(e) = ctx.worker.call("@recover", Value::Null) {
                        log(e);
                    }
                }
            }
        }
    });
}
fn preflight(ctx: &Context, s: &Value, repo: &Path) -> Result<Value> {
    let mut checks = vec![];
    let mut push = |id: &str, label: &str, state: &str, detail: &str| {
        checks.push(json!({"id":id,"label":label,"state":state,"detail":detail}))
    };
    let backups = files::backups(ctx, repo, "backups:list", &Value::Null)?;
    if let Some(b) = backups
        .as_array()
        .into_iter()
        .flatten()
        .find(|v| v["desktop"] == true)
    {
        let verify = files::backups(ctx, repo, "backups:verify", b)?;
        let ok = verify["ok"] == true;
        push(
            "backup",
            "最近备份",
            if ok { "ok" } else { "bad" },
            if ok {
                txt(&b["name"])
            } else {
                txt(&verify["errors"][0])
            },
        );
    } else {
        push("backup", "最近备份", "warn", "未找到桌面备份，建议先备份");
    }
    let rec = health::records(&ctx.home);
    let ids: Vec<_> = rec
        .as_object()
        .unwrap()
        .values()
        .filter_map(|r| r["pid"].as_u64().map(|n| n as u32))
        .collect();
    let procs = health::processes(&ids, false)?;
    for id in ["snowluma", "dsh", "bridge"] {
        let r = &rec[id];
        let (kind, detail) = match r["pid"].as_u64() {
            Some(n) if procs.get(&(n as u32)).is_some_and(|p| p.matches(r)) => {
                ("ok", "进程身份匹配")
            }
            Some(_) => ("bad", "进程已退出或身份不符"),
            None => ("ok", "没有托管记录"),
        };
        push(&format!("process:{id}"), id, kind, detail);
    }
    let ports = health::ports(repo);
    let map = health::listeners()?;
    let mut desc = vec![];
    for port in [ports[0], ports[1], ports[3]] {
        desc.push(format!(
            "{port} {}",
            if map.contains_key(&port) {
                "已监听"
            } else {
                "未监听"
            }
        ));
    }
    push(
        "ports",
        "端口状态",
        if ports[..2].iter().all(|p| map.contains_key(p)) {
            "ok"
        } else {
            "warn"
        },
        &desc.join(" / "),
    );
    let paused = repo.join("state/watchdog.disabled").exists();
    push(
        "watchdog",
        "看门狗",
        if paused { "warn" } else { "ok" },
        if paused {
            "存在禁用哨兵"
        } else {
            "未设置哨兵"
        },
    );
    let launcher = repo.join("start-qq-bridge-hidden.vbs").is_file();
    push(
        "launcher",
        "原启动器",
        if launcher { "ok" } else { "warn" },
        if launcher {
            "原启动器可用"
        } else {
            "未找到原启动器"
        },
    );
    let dup = map.contains_key(&ports[3]);
    push(
        "duplicate",
        "重复实例检查",
        if dup { "warn" } else { "ok" },
        if dup {
            "控制台已监听，不会重复启动"
        } else {
            "控制台端口空闲"
        },
    );
    Ok(
        json!({"ok":checks.iter().all(|c|c["state"]!="bad"),"checks":checks,"enabled":s["controlEnabled"],"at":now()}),
    )
}
// Run both the real dispatcher and compatibility worker, with no live
// config, model credentials, gateway or DSH installation.
fn fixture_unified(ctx: &Context) -> Result<u128> {
    ensure!(ctx.test && flag("--self-test"), "只能使用隔离环境");
    let repo = ctx.home.join("消息桥接 测试");
    fs::create_dir(&repo)?;
    let source = resources().join("qq-bridge");
    fn copy_safe(from: &Path, to: &Path) -> Result<()> {
        let meta = from.symlink_metadata()?;
        if meta.is_dir() {
            fs::create_dir(to)?;
            for item in fs::read_dir(from)? {
                let item = item?;
                copy_safe(&item.path(), &to.join(item.file_name()))?;
            }
        } else {
            ensure!(meta.is_file(), "不支持测试文件链接");
            fs::copy(from, to)?;
        }
        Ok(())
    }
    for item in [
        "src",
        "scripts",
        "node_modules",
        "roles",
        "public",
        "package.json",
    ] {
        copy_safe(&source.join(item), &repo.join(item))?;
    }
    let listener = || std::net::TcpListener::bind(("127.0.0.1", 0));
    let endpoint = listener()?;
    let relay = listener()?;
    let console = listener()?;
    let url = format!("127.0.0.1:{}", endpoint.local_addr()?.port());
    let ports = [
        0,
        0,
        0,
        console.local_addr()?.port(),
        relay.local_addr()?.port(),
    ];
    config::save(
        &repo.join("config.json"),
        &json!({
            "dsh":{"baseUrl":format!("http://127.0.0.1:{}",ports[4]),"authToken":"fixture-only"},
            "snowluma":{"wsUrl":format!("ws://{url}"),"httpUrl":format!("http://{url}"),"homeDir":repo,"followDiscoveredEndpoint":false,"accessToken":"fixture"},
            "consolePort":ports[3],"consoleToken":"fixture-only-full-engine",
            "socialV2":{"memory":{"enabled":false},"growth":{"enabled":false},"sticker":{"enabled":false}},
            "allowAllWhenEmpty":false
        }),
    )?;
    let mut settings = ctx.settings();
    settings["repoRoot"] = json!(repo);
    settings["dshExe"] = json!(ctx.home.join("fixture-dsh-none.exe"));
    // Old config imports and callers must not change launch selection.
    settings["nativeFull"] = json!(true);
    settings["nativeText"] = json!(true);
    settings["nativeResident"] = json!(false);
    let path = repo.join("config.json");
    let config_before = fs::read(&path)?;
    let mut remote = config::read(&path)?;
    remote["snowluma"]["wsUrl"] = json!("ws://192.0.2.1:3001");
    config::save(&path, &remote)?;
    ensure!(
        !unified_compatible(&repo, &resources())?,
        "远程地址不应使用本机网关"
    );
    fs::write(&path, &config_before)?;
    let code = repo.join("src/bridge.js");
    let original = fs::read(&code)?;
    fs::write(&code, "// custom bridge")?;
    ensure!(
        !unified_compatible(&repo, &resources())?,
        "定制代码必须保留"
    );
    fs::write(&code, original)?;
    drop((relay, console));
    let res = start_managed(ctx, &settings, &json!({}), &ports, "bridge")?;
    ensure!(res["ok"] == true, "驻留引擎启动失败 {res}");
    let snap = health::snapshot(ctx, &settings);
    let begin = Instant::now();
    let first = stop::bridge(ctx, &repo, &ports, &res["record"], false)?;
    let quit = if first
        .as_ref()
        .is_some_and(|value| value["needsConfirm"] == true)
    {
        stop::bridge(ctx, &repo, &ports, &res["record"], true)?
    } else {
        first
    };
    ensure!(
        quit.is_some_and(|v| v["ok"] == true) && !health::listeners()?.contains_key(&ports[4]),
        "驻留引擎退出失败"
    );
    let snap = snap?;
    let row = &snap["services"][2];
    ensure!(
        row["role"] == "消息桥接"
            && snap["residentEngine"]["nativeDispatch"] == true
            && fs::read(&path)? == config_before
            && row["owned"] == true
            && row["consoleVerified"] == true
            && snap["residentEngine"]["adapterRunning"].is_boolean(),
        "驻留归属或状态异常 {row}"
    );
    Ok(begin.elapsed().as_millis())
}
pub fn fixture_service(ctx: &Context) -> Result<Value> {
    ensure!(ctx.test && flag("--self-test"), "只能使用隔离环境");
    let dir = ctx.home.join("test-snow");
    ensure!(
        Path::new(txt(&ctx.settings()["snowlumaRoot"])) == dir,
        "测试目录不匹配"
    );
    let port = std::net::TcpListener::bind(("127.0.0.1", 0))?
        .local_addr()?
        .port();
    fs::copy(
        resources().join("SnowLuma").join("node.exe"),
        dir.join("node.exe"),
    )?;
    fs::write(dir.join("index.mjs"),format!("import net from 'node:net';net.createServer(s=>s.end()).listen({port},'127.0.0.1');setTimeout(()=>process.exit(0),40000);"))?;
    let ports = [port, port, port, 0, 0];
    let state = start_managed(ctx, &ctx.settings(), &json!({}), &ports, "snowluma")?;
    ensure!(state["ok"] == true, "启动隔离服务失败 {state}");
    let rec = &state["record"];
    let pid = rec["pid"].as_u64().context("无 PID")? as u32;
    let procs = health::processes(&[pid], false)?;
    let proc = procs.get(&pid).context("测试节点不在进程表")?;
    ensure!(
        proc.matches(rec) && health::listeners()?.get(&port) == Some(&pid),
        "进程归属核验"
    );
    let mut fake = rec.clone();
    fake["startMs"] = json!(1);
    ensure!(!proc.matches(&fake), "应拒绝复用的 PID");
    config::update(&ctx.home, &json!({"controlEnabled":true}))?;
    let busy = ctx.worker.call("control:stop", json!({"id":"snowluma"}))?;
    ensure!(busy["needsConfirm"] == true, "忙碌保护不工作");
    let stopped = ctx.worker.call(
        "control:stop",
        json!({"id":"snowluma","confirmBusy":true,"force":true}),
    )?;
    ensure!(
        stopped["ok"] == true && !health::listeners()?.contains_key(&port),
        "停止隔离子进程失败 {stopped}"
    );
    ensure!(
        intent(ctx)["snowluma"]["intent"] == "stopped-by-user",
        "停止意图未持久化"
    );
    // Exercise the same supervisor/child topology as a real bridge, on an
    // ephemeral loopback port, without importing a live configuration.
    let repo = ctx.home.join("test-bridge");
    ensure!(
        Path::new(txt(&ctx.settings()["repoRoot"])) == repo,
        "测试桥接目录不匹配"
    );
    let console = std::net::TcpListener::bind(("127.0.0.1", 0))?
        .local_addr()?
        .port();
    fs::create_dir_all(repo.join("scripts"))?;
    fs::create_dir_all(repo.join("src"))?;
    fs::write(
        repo.join("scripts/start-bridge.mjs"),
        r#"import {spawn} from 'node:child_process';
        const p=spawn(process.execPath,['src/bridge.js'],{stdio:'ignore',windowsHide:true});
        p.on('exit',()=>process.exit());setTimeout(()=>process.exit(),35000);"#,
    )?;
    fs::write(repo.join("src/bridge.js"),format!("require('node:net').createServer(s=>s.end()).listen({console},'127.0.0.1');setTimeout(()=>process.exit(),30000);"))?;
    let state = start_managed(
        ctx,
        &ctx.settings(),
        &json!({}),
        &[0, 0, 0, console, 0],
        "bridge",
    )?;
    ensure!(
        state["ok"] == true
            && health::listeners()?
                .get(&console)
                .is_some_and(|pid| state["record"]["pid"] != *pid),
        "桥接子进程识别失败 {state}"
    );
    let pause = repo.join("state/watchdog.disabled");
    fs::create_dir_all(repo.join("state"))?;
    fs::write(&pause, "")?;
    let marker = ctx.home.join("state/watchdog-sentinel.json");
    config::save(
        &marker,
        &json!({"createdByDesktop":true,"sentinelPath":repo.join("other")}),
    )?;
    ensure!(
        recover_pause(ctx, &repo, console)?["kept"] == true && pause.exists(),
        "跨目录误释放"
    );
    config::save(
        &marker,
        &json!({"createdByDesktop":true,"sentinelPath":pause}),
    )?;
    ensure!(
        recover_pause(ctx, &repo, console)?["removed"] == true && !pause.exists(),
        "恢复暂停失败"
    );
    let begin = Instant::now();
    let stopped = ctx.worker.call("@stopOwned", Value::Null)?;
    ensure!(
        stopped[0]["ok"] == true && !health::listeners()?.contains_key(&console),
        "停止隔离桥接失败 {stopped}"
    );
    let legacy_ms = begin.elapsed().as_millis();
    let test_entry = resources().join("qq-bridge/src/dafiyu-core.node");
    fs::write(
        repo.join("src/bridge.js"),
        format!(
            r#"
      const addon=require({});
      (async()=>{{
       const stop=addon.waitBridgeStop(process.env.DAFIYU_BRIDGE_STOP_KEY);
       const server=require('node:net').createServer(s=>s.end()).listen({},'127.0.0.1');
       setTimeout(()=>process.exit(2),25000);
       await stop;
       require('node:fs').writeFileSync('saved.ok','saved');
       process.exit(23);
      }})();
    "#,
            serde_json::to_string(&test_entry)?,
            console
        ),
    )?;
    let ports = [0, 0, 0, console, 0];
    let managed = start_managed(ctx, &ctx.settings(), &json!({}), &ports, "bridge")?;
    ensure!(managed["ok"] == true, "协作停止测试启动失败");
    let mut wrong = managed["record"].clone();
    wrong["startMs"] = json!(0);
    ensure!(
        stop::bridge(ctx, &repo, &ports, &wrong, true)?.is_none(),
        "旧启动时间被错误接受"
    );
    fs::write(repo.join("state/qq-activity.log"), "fixture")?;
    ensure!(
        stop::bridge(ctx, &repo, &ports, &managed["record"], false)?.is_none(),
        "忙碌检查未生效"
    );
    let begin = Instant::now();
    let native =
        stop::bridge(ctx, &repo, &ports, &managed["record"], true)?.context("未启用原生退出")?;
    ensure!(
        native["ok"] == true
            && repo.join("saved.ok").is_file()
            && intent(ctx)["bridge"]["intent"] == "stopped-by-user"
            && !health::listeners()?.contains_key(&console),
        "原生退出未完成 {native}"
    );
    let native_ms = begin.elapsed().as_millis();
    ensure!(!packaged_bridge(&repo, &resources()), "旧版误用新监督程序");
    for file in [
        "scripts/start-bridge.mjs",
        "src/native.js",
        "src/dafiyu-core.node",
    ] {
        fs::copy(resources().join("qq-bridge").join(file), repo.join(file))?;
    }
    let original_config = fs::read(repo.join("config.json"))?;
    let relay = std::net::TcpListener::bind(("127.0.0.1", 0))?
        .local_addr()?
        .port();
    config::save(
        &repo.join("config.json"),
        &json!({"dsh":{"baseUrl":format!("http://127.0.0.1:{relay}")}}),
    )?;
    let hosted = start_managed(ctx, &ctx.settings(), &json!({}), &ports, "bridge")?;
    ensure!(
        hosted["ok"] == true && txt(&hosted["record"]["exe"]).ends_with("dafiyu-host.exe"),
        "新监督程序未启动 {hosted}"
    );
    let begin = Instant::now();
    let result = stop::bridge(ctx, &repo, &ports, &hosted["record"], true)?;
    let host_ms = begin.elapsed().as_millis();
    ensure!(
        result.is_some_and(|v| v["ok"] == true) && !health::listeners()?.contains_key(&relay),
        "新监督程序退出失败"
    );
    fs::write(repo.join("scripts/start-bridge.mjs"), "// locally edited")?;
    ensure!(
        !packaged_bridge(&repo, &resources()),
        "未保留自定义启动脚本"
    );
    fs::write(repo.join("config.json"), original_config)?;

    ensure!(
        !unified_compatible(&repo, &resources())?,
        "定制启动器未保留"
    );
    config::update(&ctx.home, &json!({"controlEnabled":false}))?;
    Ok(
        json!({"spawn":true,"identity":true,"busyGuard":true,"stop":true,"stopIntent":true,
        "unifiedQuitMs":fixture_unified(ctx)?,"unifiedOwned":true,"hostQuitMs":host_ms,"hostOwned":true,"bridgeChild":true,"bridgeQuitMs":legacy_ms,"nativeQuitMs":native_ms}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snow_process_chain_requires_known_node_and_parent() {
        let node = |pid, parent| health::Proc {
            process_id: pid,
            parent_process_id: parent,
            executable_path: Some(r"C:\runtime\node.exe".into()),
            command_line: Some("node.exe index.mjs".into()),
            creation_date: Some("20261224010101.000000+000".into()),
            ..Default::default()
        };
        let p = node(101, 99);
        let root = json!({"pid":99,"exe":resources().join("dafiyu-host.exe"),"signature":"index.mjs","snowNode":p.path(),"startMs":p.start()-50});
        let mut ps = health::Procs::new();
        assert!(health::native_snow_listener(&p, &root, &ps));
        let worker = node(102, 101);
        assert!(!health::native_snow_listener(&worker, &root, &ps));
        ps.insert(101, p);
        assert!(health::native_snow_listener(&worker, &root, &ps));
        assert!(!health::native_snow_listener(&node(103, 102), &root, &ps));
        for (i, mut bad) in [node(101, 88), node(101, 99), node(101, 99), node(101, 99)]
            .into_iter()
            .enumerate()
        {
            match i {
                1 => bad.executable_path = Some(r"D:\other\node.exe".into()),
                2 => bad.command_line = Some("node.exe other.js".into()),
                3 => bad.creation_date = Some("20261224010201.000000+000".into()),
                _ => (),
            }
            ps.insert(101, bad);
            assert!(!health::native_snow_listener(&worker, &root, &ps));
        }
    }
    #[test]
    fn managed_ports_require_same_exe_parent_start_and_signature() {
        let mut p = health::Proc {
            process_id: 101,
            parent_process_id: 99,
            executable_path: Some(r"C:\runtime\node.exe".into()),
            command_line: Some("node.exe index.mjs".into()),
            creation_date: Some("20261224010101.000000+000".into()),
            ..Default::default()
        };
        let mut root = json!({"pid":99,"exe":p.path(),"startMs":p.start()-50});
        assert!(managed_listener(&p, &root, "index.mjs"));
        assert!(!managed_listener(&p, &root, "bridge.js"));
        root["startMs"] = json!(p.start() + 5);
        assert!(!managed_listener(&p, &root, "index.mjs"));
        root["startMs"] = json!(p.start() - 50);
        p.parent_process_id = 102;
        assert!(!managed_listener(&p, &root, "index.mjs"));
        p.parent_process_id = 99;
        p.executable_path = Some(r"D:\elsewhere\node.exe".into());
        assert!(!managed_listener(&p, &root, "index.mjs"));
    }
}

pub(super) fn watchdog_available() -> bool {
    task("qq-bridge-watchdog")
        .is_ok_and(|t| t["exists"] == false || (t["enabled"] == false && t["state"] == "Disabled"))
}
#[derive(Default)]
struct BridgeGuard {
    armed: Value,
    misses: u8,
    stable: u8,
}
fn reserve_attempt(b: &mut Value, at: u64) -> bool {
    let mut times: Vec<u64> = b["times"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_u64)
        .filter(|t| at.saturating_sub(*t) < 3600000)
        .collect();
    let failures = b["failures"].as_u64().unwrap_or_default();
    if times.len() >= 3 || failures >= 5 {
        return false;
    }
    times.push(at);
    *b = json!({"times":times,"failures":failures+1});
    true
}
impl BridgeGuard {
    fn observe(&mut self, rec: &Value, alive: Option<bool>) -> bool {
        match alive {
            Some(true) => {
                self.stable = if self.armed == *rec {
                    self.stable.saturating_add(1)
                } else {
                    1
                };
                self.armed = rec.clone();
                self.misses = 0;
                false
            }
            Some(false) => {
                *self = Self::default();
                false
            }
            None if self.armed == *rec && !rec.is_null() => {
                self.stable = 0;
                self.misses = self.misses.saturating_add(1);
                self.misses >= 2
            }
            _ => {
                *self = Self::default();
                false
            }
        }
    }
    fn tick(&mut self, ctx: &Context, s: &Value) -> Result<()> {
        let state = ctx.home.join("state");
        let intent_file = state.join("control-intent.json");
        let stopped = || -> Result<bool> {
            Ok(intent_file.try_exists()?
                && config::read(&intent_file)?["services"]["bridge"]["intent"] == "stopped-by-user")
        };
        if s["bridgeRecovery"] != true
            || s["controlEnabled"] != true
            || ctx.test
            || ctx.safe
            || stopped()?
        {
            *self = Self::default();
            return Ok(());
        }
        let repo = Path::new(txt(&s["repoRoot"]));
        let rec = health::records(&ctx.home)["bridge"].clone();
        let native = rec["signature"] == "dafiyu-chat.exe";
        // Never turn a crashed standalone text process into a full-access bot.
        // Only recover a resident bridge or an established original launcher.
        if native != (rec["resident"] == true)
            || (!native
                && (rec["signature"] != "start-bridge.mjs"
                    || txt(&rec["exe"]).eq_ignore_ascii_case(
                        &resources().join("dafiyu-chat.exe").to_string_lossy(),
                    )))
        {
            return Ok(());
        }
        let script = repo
            .join(if native {
                "config.json"
            } else {
                "scripts/start-bridge.mjs"
            })
            .to_string_lossy()
            .replace('/', "\\")
            .to_lowercase();
        if !repo.is_absolute()
            || !txt(&rec["cmdline"])
                .replace('/', "\\")
                .to_lowercase()
                .contains(&script)
        {
            *self = Self::default();
            return Ok(());
        }
        let pid = rec["pid"].as_u64().context("无托管进程")? as u32;
        let ps = health::processes(&[pid], false)?;
        let ready = self.observe(
            &rec,
            ps.get(&pid).map(|p| {
                p.matches(&rec)
                    && p.sig(if native {
                        "dafiyu-chat.exe"
                    } else {
                        "start-bridge.mjs"
                    })
            }),
        );
        let file = state.join("bridge-recovery.json");
        if self.stable == 4 && file.try_exists()? {
            let mut b = config::read(&file)?;
            if b["failures"] != 0 && health::listeners()?.contains_key(&health::ports(repo)[3]) {
                b["failures"] = json!(0);
                config::save(&file, &b)?;
            }
        }
        if !ready {
            return Ok(());
        }
        let Ok(_guard) = ctx.writes.try_lock() else {
            return Ok(());
        };
        if !ctx.writable()
            || ctx.exit.load(Ordering::Relaxed)
            || ctx.settings() != *s
            || stopped()?
            || health::records(&ctx.home)["bridge"] != rec
            || !watchdog_available()
        {
            return Ok(());
        }
        let sentinel = repo.join("state/watchdog.disabled");
        if sentinel.try_exists()? {
            let marker = config::load(state.join("watchdog-sentinel.json"));
            if marker["createdByDesktop"] != true
                || Path::new(txt(&marker["sentinelPath"])) != sentinel
            {
                return Ok(());
            }
        }
        let lease = state.join("recovery-lease.json");
        if lease.try_exists()? {
            let l = config::read(lease)?;
            if now().saturating_sub(l["heartbeatAt"].as_u64().unwrap_or(u64::MAX))
                <= l["ttlMs"].as_u64().unwrap_or(30000)
            {
                return Ok(());
            }
        }
        let map = health::listeners()?;
        let ports = health::ports(repo);
        if ports[3..].iter().any(|p| map.contains_key(p)) {
            return Ok(());
        }
        let mut ids = vec![pid];
        let lock = repo.join("state/bridge.lock");
        if lock.try_exists()? {
            ids.push(fs::read_to_string(lock)?.trim().parse::<u32>()?);
        }
        let snow = Path::new(txt(&s["snowlumaRoot"])).join("node.exe");
        let procs = health::processes(&ids, true)?;
        if ids.iter().any(|i| procs.contains_key(i))
            || procs
                .values()
                .any(|p| p.sig("bridge.js") || p.sig("start-bridge.mjs"))
            || !ports[..2].iter().all(|port| {
                map.get(port).and_then(|id| procs.get(id)).is_some_and(|p| {
                    p.sig("index.mjs") && p.path().eq_ignore_ascii_case(&snow.to_string_lossy())
                })
            })
        {
            return Ok(());
        }
        for f in [
            "bridge.log",
            "qq-activity.log",
            "tool-calls.jsonl",
            "memory.db-wal",
        ] {
            let path = repo.join("state").join(f);
            if path.try_exists()?
                && now().saturating_sub(files::meta(&path)["mtimeMs"].as_u64().unwrap_or(u64::MAX))
                    < 30000
            {
                return Ok(());
            }
        }
        let mut b = if file.try_exists()? {
            config::read(&file)?
        } else {
            json!({})
        };
        let at = now();
        if !reserve_attempt(&mut b, at) {
            return Ok(());
        }
        config::save(&file, &b)?;
        ctx.recovering.store(true,Ordering::SeqCst);
        let result = control(ctx, s, "control:start", json!({"id":"bridge"}));
        ctx.recovering.store(false,Ordering::SeqCst);
        let ok = result
            .as_ref()
            .is_ok_and(|r| r["ok"] == true && r["starting"] != true);
        if let Ok(r) = &result {
            if r["record"].is_object() {
                self.armed = r["record"].clone();
            }
        }
        self.misses = 0;
        use std::io::Write;
        let row = json!({"at":at,"service":"bridge","result":if ok{"recovered"}else{"failed"},"durationMs":now().saturating_sub(at),"failures":if ok{json!(0)}else{b["failures"].clone()},"reason":if ok{"托管桥接退出，已重新就绪"}else{"暂未确认就绪，请检查运行日志"}});
        writeln!(
            fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(state.join("recovery-history.jsonl"))?,
            "{row}"
        )?;
        Ok(())
    }
}
#[test]
fn guarded_restart_policy() {
    let mut g = BridgeGuard::default();
    let a = json!({"pid":7,"startMs":100});
    let b = json!({"pid":7,"startMs":200});
    assert!(!g.observe(&a, None));
    assert!(!g.observe(&a, None));
    assert!(!g.observe(&a, Some(true)));
    assert!(!g.observe(&a, None));
    assert!(g.observe(&a, None));
    assert!(!g.observe(&b, None));
    g.observe(&a, Some(true));
    g.observe(&a, Some(false));
    assert!(!g.observe(&a, None));
    assert!(!g.observe(&a, None));
    let mut v = json!({});
    for t in 0..3 {
        assert!(reserve_attempt(&mut v, t))
    }
    assert!(!reserve_attempt(&mut v, 3));
    assert!(reserve_attempt(&mut v, 3600000));
    assert!(reserve_attempt(&mut v, 3600001));
    assert!(!reserve_attempt(&mut v, 7200000));
}
