//! Cooperative stop for a managed, idle bridge. This path has no kill capability.
use super::*;
use std::{
    io::Write,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows_sys::Win32::System::{
    Pipes::GetNamedPipeServerProcessId,
    Threading::{OpenProcess, WaitForMultipleObjects, PROCESS_SYNCHRONIZE},
};

pub(super) fn pin(pid: u32) -> Option<OwnedHandle> {
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if handle.is_null() {
        None
    } else {
        Some(unsafe { OwnedHandle::from_raw_handle(handle) })
    }
}
pub fn bridge(
    ctx: &Context,
    repo: &Path,
    ports: &[u16; 5],
    rec: &Value,
    confirmed: bool,
) -> Result<Option<Value>> {
    let dir = ctx.home.join("state");
    let keyfile = dir.join("bridge-stop.json");
    let launch = config::load(&keyfile);
    let key = txt(&launch["key"]);
    let Some(pid) = rec["pid"].as_u64().and_then(|n| u32::try_from(n).ok()) else {
        return Ok(None);
    };
    let resident = rec["resident"] == true;
    let native = rec["signature"] == "dafiyu-chat.exe";
    if pid == 0
        || launch["pid"] != pid
        || rec["startMs"] != launch["startMs"]
        || key.len() != 32
        || !key.bytes().all(|b| b.is_ascii_hexdigit())
        || (!native && !confirmed && service::busy(repo) != "idle")
    {
        return Ok(None);
    }
    let map = health::listeners()?;
    let Some(&child) = map.get(&ports[3]) else {
        return Ok(None);
    };
    if (child == pid) != native
        || child == 0
        || (rec["child"].is_object() && rec["child"]["pid"] != child)
    {
        return Ok(None);
    }
    let (Some(parent_handle), Some(child_handle)) = (pin(pid), pin(child)) else {
        return Ok(None);
    };
    let list = health::processes(&[pid, child], false)?;
    let (Some(parent), Some(worker)) = (list.get(&pid), list.get(&child)) else {
        return Ok(None);
    };
    let script = repo
        .join(if native {
            "config.json"
        } else {
            "scripts/start-bridge.mjs"
        })
        .to_string_lossy()
        .replace('/', "\\")
        .to_lowercase();
    if !parent.matches(rec)
        || !parent.sig(if native {
            "dafiyu-chat.exe"
        } else {
            "start-bridge.mjs"
        })
        || (native
            && !parent
                .path()
                .eq_ignore_ascii_case(&resources().join("dafiyu-chat.exe").to_string_lossy()))
        || !parent
            .cmd()
            .replace('/', "\\")
            .to_lowercase()
            .contains(&script)
        || (!native && (worker.parent_process_id != pid || !worker.sig("bridge.js")))
        || !service::managed_listener(worker, rec, "bridge.js")
        || (rec["child"].is_object() && !worker.matches(&rec["child"]))
    {
        return Ok(None);
    }
    // Don't bypass the compatibility controller for an active tool or an unfamiliar descendant.
    let tree = health::service_tree(&ctx.home)?;
    if tree.iter().any(|p| {
        let pp = &p["parentPid"];
        if resident
            && pp == pid
            && txt(&p["exe"]).eq_ignore_ascii_case(
                &resources()
                    .join("SnowLuma/node.exe")
                    .to_string_lossy()
                    .replace('/', "\\"),
            )
            && txt(&p["cmdline"])
                .replace('/', "\\")
                .to_lowercase()
                .contains(
                    &repo
                        .join("src/bridge.js")
                        .to_string_lossy()
                        .replace('/', "\\")
                        .to_lowercase(),
                )
        {
            return false;
        }
        (pp == pid || pp == child)
            && p["pid"] != child
            && !txt(&p["name"]).eq_ignore_ascii_case("conhost.exe")
    }) {
        return Ok(None);
    }
    let Ok(mut pipe) = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(format!(r"\\.\pipe\dafiyu-bridge-stop-v1-{child}"))
    else {
        return Ok(None);
    };
    let mut server = 0;
    ensure!(
        unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut server) } != 0
            && server == child,
        "无法核验桥接退出通道"
    );
    ensure!(
        ctx.writable()
            && health::listeners()?.get(&ports[3]) == Some(&child)
            && health::records(&ctx.home)["bridge"] == *rec
            && config::load(&keyfile) == launch,
        "桥接状态发生变化"
    );
    let activity = if resident {
        health::status(repo, ports[3]).map(|s| {
            s["nativeBusy"] == true
                || s["extracting"] == true
                || (s["adapterRunning"] != false && s["adapterBusy"] != false)
        })
    } else if native {
        health::status(repo, ports[3])
            .map(|s| s["fastStats"]["active"] != 0 || s["fastStats"]["queued"] != 0)
    } else {
        match service::busy(repo) {
            "idle" => Some(false),
            "busy" => Some(true),
            _ => None,
        }
    };
    if !confirmed && activity != Some(false) {
        return Ok(Some(json!({"ok":false,"needsConfirm":true,
                "busy":if activity.is_some() { "busy" } else { "unknown" },
                "reasons":[if activity.is_some() { "桥接正在处理消息、工具或记忆任务" } else { "控制台暂时没有返回活动状态" }],
                "reason":"停止前需要确认当前任务"})));
    }
    let pause = repo.join("state/watchdog.disabled");
    let marker = dir.join("watchdog-sentinel.json");
    let created = if native {
        false
    } else {
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&pause)
        {
            Ok(file) => {
                drop(file);
                let data = json!({"createdByDesktop":true,"sentinelPath":pause,"operationId":format!("stop-bridge-{}",now()),"createdAt":chrono::Utc::now().to_rfc3339()});
                if let Err(e) = config::save(&marker, &data) {
                    let _ = fs::remove_file(&pause);
                    return Err(e);
                }
                true
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => false,
            Err(e) => return Err(e.into()),
        }
    };
    let handles = [parent_handle.as_raw_handle(), child_handle.as_raw_handle()];
    let sent = pipe.write_all(key.as_bytes()).is_ok();
    let finished = sent
        && unsafe { WaitForMultipleObjects(if native { 1 } else { 2 }, handles.as_ptr(), 1, 8000) }
            == 0;
    if !finished {
        if created {
            let _ = service::recover_pause(ctx, repo, ports[3]);
        }
        return Ok(Some(
            json!({"ok":false,"needsForce":!native,"cooperativeOnly":native,"reason":"桥接未确认退出，请检查正在运行的任务后重试"}),
        ));
    }
    let path = dir.join("services.json");
    let mut records = config::read(&path)?;
    ensure!(
        records["services"]["bridge"] == *rec,
        "托管记录发生变化，保留新记录"
    );
    let intent = dir.join("control-intent.json");
    let mut control = if intent.try_exists()? {
        config::read(&intent)?
    } else {
        json!({})
    };
    ensure!(
        control["services"].is_null() || control["services"].is_object(),
        "停止意图文件无效"
    );
    control["services"]["bridge"] =
        json!({"intent":"stopped-by-user","at":now(),"reason":"user-stop"});
    config::save(&intent, &control)?;
    records["services"]
        .as_object_mut()
        .context("托管文件错误")?
        .remove("bridge");
    config::save(&path, &records)?;
    if config::load(&keyfile) == launch {
        let _ = fs::remove_file(keyfile);
    }
    Ok(Some(
        json!({"ok":true,"forced":false,"sentinel":created,"cooperative":true}),
    ))
}

// Wait for a tracked owner to exit, with a periodic rescan for new listeners.
pub fn wait_for_change(owners: &[OwnedHandle], ms: u64) -> bool {
    if owners.is_empty() {
        std::thread::sleep(Duration::from_millis(ms));
        return false;
    }
    let handles = owners.iter().map(|h| h.as_raw_handle()).collect::<Vec<_>>();
    let which =
        unsafe { WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, ms as u32) };
    if which == u32::MAX {
        std::thread::sleep(Duration::from_millis(ms));
    }
    which < handles.len() as u32
}
