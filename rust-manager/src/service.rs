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
fn busy(repo: &Path) -> &'static str {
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
        ("bridge", "watchdog"),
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
            "bridge" => ports[3..].iter().any(|port| map.contains_key(port)),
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
        if id == "snowluma" {
            return start_snow(ctx, s, &p, &ports);
        }
    }
    // Retain the controller's full process-tree recheck, busy confirmation and watchdog handshake.
    ctx.worker.call(ch, p)
}
fn start_snow(ctx: &Context, s: &Value, p: &Value, ports: &[u16; 5]) -> Result<Value> {
    let dir = Path::new(txt(&s["snowlumaRoot"]));
    let exe = dir.join("node.exe");
    ensure!(
        dir.is_absolute() && dir.join("index.mjs").is_file() && exe.is_file(),
        "请先安装 SnowLuma"
    );
    let mut cmd = Command::new(&exe);
    cmd.current_dir(dir)
        .arg("index.mjs")
        .creation_flags(0x08000200)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(password) = p["env"].get("SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD") {
        ensure!(
            (8..=128).contains(&txt(password).encode_utf16().count()),
            "初始密码需要 8–128 位"
        );
        cmd.env("SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD", txt(password));
    }
    let mut child = cmd.spawn()?;
    let pid = child.id();
    let saved = (|| -> Result<Value> {
        let procs = health::processes(&[pid], false)?;
        let proc = procs.get(&pid).context("SnowLuma 已提前退出")?;
        ensure!(
            proc.start() > 0
                && proc.sig("index.mjs")
                && proc.path().eq_ignore_ascii_case(&exe.to_string_lossy()),
            "无法核对 SnowLuma 身份"
        );
        let record = json!({"id":"snowluma","pid":pid,"parentPid":proc.parent_process_id,"exe":proc.path(),"startMs":proc.start(),"cmdline":proc.cmd(),"signature":"index.mjs","startedAt":chrono::Utc::now().to_rfc3339()});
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
        state["services"]["snowluma"] = record.clone();
        config::save(&f, &state)?;
        let file = ctx.home.join("state/control-intent.json");
        if file.exists() {
            let mut data = config::read(&file)?;
            if let Some(items) = data["services"].as_object_mut() {
                items.remove("snowluma");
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
    for _ in 0..240 {
        if child.try_wait()?.is_some() {
            return Ok(json!({"ok":false,"reason":"SnowLuma 启动后提前退出，请查看日志"}));
        }
        let map = health::listeners()?;
        if map.get(&ports[2]) == Some(&pid) {
            let ready = ports[..2].iter().all(|port| map.get(port) == Some(&pid));
            return Ok(
                json!({"ok":true,"record":record,"starting":!ready,"reason":"WebUI 已就绪，请在 5099 登录 QQ"}),
            );
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Ok(
        json!({"ok":false,"record":record,"reason":"60 秒内 WebUI 未就绪，进程仍受托管，可检查日志或手动停止"}),
    )
}
pub fn route(ctx: &Context, s: &Value, ch: &str, p: Value) -> Result<Value> {
    let repo = Path::new(txt(&s["repoRoot"]));
    match ch {
        "control:state" => {
            let path = repo.join("state/watchdog.disabled");
            let mut records = health::records(&ctx.home);
            for record in records.as_object_mut().unwrap().values_mut() {
                if let Some(r) = record.as_object_mut() {
                    r.retain(|k, _| {
                        matches!(
                            k.as_str(),
                            "id" | "pid" | "startedAt" | "startMs" | "parentPid"
                        )
                    });
                }
            }
            Ok(
                json!({"enabled":s["controlEnabled"],"sentinel":{"path":path,"exists":path.exists(),"marker":config::load(ctx.home.join("state/watchdog-sentinel.json"))},"records":records,"definitions":["snowluma","bridge","dsh"]}),
            )
        }
        "watchdog:status" => Ok(watchdog(ctx, repo)),
        "startup:status" => Ok(startup()),
        "control:preflight" => preflight(ctx, s, repo),
        "startup:info" => Ok(
            json!({"canRegister":!ctx.safe&&!ctx.test,"settings":{"managerAutostart":s["managerAutostart"],"botAutostart":s["botAutostart"],"autoRecovery":s["autoRecovery"]},"boundary":{"managerRunning":true,"managerAutostart":s["managerAutostart"],"botAutostart":s["botAutostart"],"autoRecovery":s["autoRecovery"],"afterManagerExit":{"servicesKeepRunning":true,"autoRecoveryContinues":false,"bridgeFallback":"原 qq-bridge-watchdog","snowluma":"无自动恢复","dsh":"无自动恢复"}},"intents":intent(ctx),"autostart":auto(ctx,"autostart:status",&p)?,"recovery":recovery(ctx,s,8)?}),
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
pub fn schedule(ctx: Arc<Context>) {
    std::thread::spawn(move || {
        let log = |e: anyhow::Error| {
            let _ = fs::write(
                ctx.home.join("logs/rust-background.log"),
                files::redact(&e.to_string()),
            );
        };
        if !ctx.writable() {
            return;
        }
        if config::load(ctx.home.join("state/douyin/config.json"))["enabled"] == true {
            if let Err(e) = ctx.worker.call("@startup", Value::Null) {
                log(e);
            }
        }
        if let Err(e) = startup_bot(&ctx) {
            log(e);
        }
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
    fs::copy(resources().join("SnowLuma/node.exe"), dir.join("node.exe"))?;
    fs::write(dir.join("index.mjs"),format!("import net from 'node:net';net.createServer(s=>s.end()).listen({port},'127.0.0.1');setTimeout(()=>process.exit(0),40000);"))?;
    let ports = [port, port, port, 0, 0];
    let state = start_snow(ctx, &ctx.settings(), &json!({}), &ports)?;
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
    config::update(&ctx.home, &json!({"controlEnabled":false}))?;
    Ok(json!({"spawn":true,"identity":true,"busyGuard":true,"stop":true,"stopIntent":true}))
}
