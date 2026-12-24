use super::*;
use serde::Deserialize;
use std::collections::HashMap;
use windows_sys::Win32::NetworkManagement::IpHelper::*;
pub type Listeners = HashMap<u16, u32>;
pub fn listeners() -> Result<Listeners> {
    // The IPv4 OWNER_PID table starts with a DWORD count and six DWORDs per row.
    let mut buffer = vec![0u32; 2048];
    for _ in 0..4 {
        let mut bytes = (buffer.len() * 4) as u32;
        let rc = unsafe {
            GetExtendedTcpTable(
                buffer.as_mut_ptr().cast(),
                &mut bytes,
                0,
                2,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if rc == 122 {
            buffer.resize(bytes as usize / 4 + 64, 0);
            continue;
        }
        ensure!(rc == 0, "端口表读取失败 {rc}");
        ensure!(buffer[0] as usize <= (buffer.len() - 1) / 6, "端口表异常");
        let mut out = HashMap::new();
        for row in buffer[1..].as_chunks::<6>().0.iter().take(buffer[0] as usize) {
            let port = u16::from_be(row[2] as u16);
            if row[1] == 0x0100007f || row[1] == 0 && !out.contains_key(&port) {
                out.insert(port, row[5]);
            }
        }
        return Ok(out);
    }
    bail!("端口表忙")
}
#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "PascalCase")]
pub struct Proc {
    pub process_id: u32,
    pub parent_process_id: u32,
    pub name: String,
    pub executable_path: Option<String>,
    pub command_line: Option<String>,
    pub creation_date: Option<String>,
}
impl Proc {
    pub fn path(&self) -> &str {
        self.executable_path.as_deref().unwrap_or_default()
    }
    pub fn cmd(&self) -> &str {
        self.command_line.as_deref().unwrap_or_default()
    }
    pub fn start(&self) -> i64 {
        let t = self.creation_date.as_deref().unwrap_or_default();
        if let (Some(s), Some(offset)) = (t.get(..21), t.get(21..)) {
            if let (Ok(d), Ok(z)) = (
                chrono::NaiveDateTime::parse_from_str(s, "%Y%m%d%H%M%S%.f"),
                offset.parse::<i64>(),
            ) {
                return d.and_utc().timestamp_millis() - 60000 * z;
            }
        }
        0
    }
    pub fn sig(&self, name: &str) -> bool {
        self.cmd()
            .split(|c: char| c.is_whitespace() || "\"'=()[]{}\\/".contains(c))
            .any(|part| part.eq_ignore_ascii_case(name))
    }
    pub fn matches(&self, r: &Value) -> bool {
        let norm = |s: &str| {
            s.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase()
        };
        r["pid"] == self.process_id
            && self.start() > 0
            && self
                .start()
                .abs_diff(r["startMs"].as_i64().unwrap_or_default())
                <= 1000
            && !self.path().is_empty()
            && self.path().eq_ignore_ascii_case(txt(&r["exe"]))
            && (r["parentPid"].as_u64().unwrap_or_default() == 0
                || r["parentPid"] == self.parent_process_id)
            && if txt(&r["cmdline"]).is_empty() {
                !txt(&r["signature"]).is_empty() && self.sig(txt(&r["signature"]))
            } else {
                norm(self.cmd()) == norm(txt(&r["cmdline"]))
            }
    }
}
pub type Procs = HashMap<u32, Proc>;
pub fn processes(ids: &[u32], include_node: bool) -> Result<Procs> {
    let mut filters = vec!["Name='DeepSeek Harness.exe'".to_string()];
    if include_node {
        filters.push("Name='node.exe'".into());
    }
    for &pid in ids.iter().filter(|&&n| n > 0).take(16) {
        filters.push(format!("ProcessId={pid}"));
    }
    let wmi = wmi::WMIConnection::new()?;
    let data:Vec<Proc>=wmi.raw_query(format!("SELECT Name, ProcessId, ParentProcessId, ExecutablePath, CommandLine, CreationDate FROM Win32_Process WHERE {}",filters.join(" OR ")))?;
    Ok(data.into_iter().map(|p| (p.process_id, p)).collect())
}
pub fn legacy() -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::*,
    };
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return true;
        }
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut ok = Process32FirstW(snapshot, &mut entry);
        let mut found = ok == 0;
        while ok != 0 {
            let len = entry
                .szExeFile
                .iter()
                .position(|n| *n == 0)
                .unwrap_or(entry.szExeFile.len());
            if String::from_utf16_lossy(&entry.szExeFile[..len])
                .eq_ignore_ascii_case("Dafiyu Control Center.exe")
            {
                found = true;
                break;
            }
            ok = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
        found
    }
}
pub fn records(home: &Path) -> Value {
    let mut r = config::load(home.join("state/services.json"));
    if r["services"].is_object() {
        r["services"].take()
    } else {
        json!({})
    }
}
pub fn token(repo: &Path) -> Option<String> {
    let cfg = config::load(repo.join("config.json"));
    let mut s = txt(&cfg["consoleToken"]).trim().to_owned();
    if s.len() < 16 {
        s = fs::read_to_string(repo.join("state/console-token"))
            .ok()?
            .trim()
            .to_owned();
    }
    ((16..=128).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'))
    .then_some(s)
}
fn local(timeout: u64) -> ureq::Agent {
    ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_millis(timeout)))
        .build()
        .into()
}
fn status(repo: &Path, port: u16) -> Option<Value> {
    let mut res = local(1200)
        .get(format!("http://127.0.0.1:{port}/api/status"))
        .header("x-console-token", token(repo)?)
        .call()
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let v: Value = res
        .body_mut()
        .with_config()
        .limit(2097152)
        .read_json()
        .ok()?;
    (v["dshReady"].is_boolean() && v["mode"].is_string()).then_some(v)
}
fn qq(state: &Value, online: bool) -> Value {
    let q = &state["snowluma"];
    let (state, label) = if !online {
        ("offline", "桥接未就绪")
    } else if q["connected"] == false {
        ("offline", "桥接未连接 QQ 网关")
    } else if q["accountOnline"] == false {
        return json!({"state":"offline","label":"QQ 账号离线","needsLogin":true});
    } else if q["good"] == false || q["silent"] == true || q["degraded"] == true {
        ("degraded", "QQ 接收链路异常")
    } else if q["connected"] == true && q["accountOnline"] == true && q["good"] == true {
        ("ready", "QQ 已连接")
    } else {
        ("unknown", "QQ 连接待确认")
    };
    json!({"state":state,"label":label})
}
pub fn ports(repo: &Path) -> [u16; 5] {
    let c = config::summary(repo);
    let p = &c["ports"];
    let val = |k: &str, d: u16| p[k].as_u64().map(|n| n as u16).unwrap_or(d);
    [
        val("snowlumaHttp", 3000),
        val("snowlumaWs", 3001),
        5099,
        val("console", 3100),
        val("dshRelay", 3080),
    ]
}
fn dsh_port(map: &Listeners, procs: &Procs, exe: &str) -> Option<(u16, u32)> {
    let agent = local(350);
    let mut c: Vec<_> = map
        .iter()
        .filter(|(_, pid)| {
            procs
                .get(pid)
                .is_some_and(|p| p.path().eq_ignore_ascii_case(exe))
        })
        .collect();
    c.sort_by_key(|(port, _)| std::cmp::Reverse(**port));
    for (&port, &pid) in c.into_iter().take(6) {
        if let Ok(mut r) = agent.get(format!("http://127.0.0.1:{port}/")).call() {
            if r.status() == 401
                && r.body_mut()
                    .with_config()
                    .limit(65536)
                    .read_to_string()
                    .unwrap_or_default()
                    .to_lowercase()
                    .contains("dsh web authentication required")
            {
                return Some((port, pid));
            }
        }
    }
    None
}
fn environment(s: &Value, cfg: &Value, repo: &Path, sl: &Path) -> Value {
    let mut list = vec![];
    let mut add = |id: &str, label: &str, ok: bool, detail: String, severe: bool| {
        list.push(json!({"id":id,"label":label,"state":if ok{"ok"}else if severe{"bad"}else{"warn"},"detail":detail,"hint":if ok{""}else{"请检查安装位置和环境配置"}}));
    };
    add(
        "node",
        "Node.js 兼容运行时",
        true,
        env!("DF_NODE").into(),
        true,
    );
    add(
        "repo",
        "qq-bridge 目录",
        repo.join("package.json").is_file(),
        repo.display().to_string(),
        true,
    );
    add(
        "config",
        "config.json",
        cfg["valid"] == true,
        if cfg["valid"] == true {
            "已加载"
        } else {
            "未找到或格式无效"
        }
        .into(),
        true,
    );
    let missing: Vec<_> = ["@snowluma/sdk", "@snowluma/mcp", "js-yaml"]
        .into_iter()
        .filter(|k| !repo.join("node_modules").join(k).is_dir())
        .collect();
    add(
        "deps",
        "运行依赖",
        missing.is_empty(),
        if missing.is_empty() {
            "依赖已安装".into()
        } else {
            format!("缺少 {}", missing.join(", "))
        },
        true,
    );
    for (id, label, path) in [
        ("state", "状态目录", repo.join("state")),
        ("backups", "备份目录", repo.join("backups")),
        ("memory", "记忆数据库", db::location(repo)),
        ("dsh", "DSH 桌面应用", PathBuf::from(txt(&s["dshExe"]))),
    ] {
        add(id, label, path.exists(), path.display().to_string(), false);
    }
    add(
        "snowluma",
        "SnowLuma 安装",
        sl.join("node.exe").is_file() && sl.join("index.mjs").is_file(),
        sl.display().to_string(),
        true,
    );
    json!(list)
}
pub fn snapshot(ctx: &Context, s: &Value) -> Result<Value> {
    let start = Instant::now();
    let repo = Path::new(txt(&s["repoRoot"]));
    let sl = Path::new(txt(&s["snowlumaRoot"]));
    let exe = txt(&s["dshExe"]);
    let cfg = config::summary(repo);
    let ports = ports(repo);
    let [http, ws, web, console, relay] = ports;
    let map = listeners()?;
    let rec = records(&ctx.home);
    let lock = fs::read_to_string(repo.join("state/bridge.lock"))
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok());
    let mut ids: Vec<u32> = ports.iter().filter_map(|p| map.get(p).copied()).collect();
    ids.extend(lock);
    for id in ["snowluma", "bridge", "dsh"] {
        if let Some(n) = rec[id]["pid"].as_u64() {
            ids.push(n as u32);
        }
    }
    let procs = processes(&ids, false);
    let known = procs.is_ok();
    let procs = procs.unwrap_or_default();
    let owner = |port: u16| map.get(&port).and_then(|pid| procs.get(pid));
    let root = |id: &str| {
        procs
            .get(&(rec[id]["pid"].as_u64()? as u32))
            .filter(|x| x.matches(&rec[id]))
    };
    let snow_exe = sl.join("node.exe");
    let snow_ok =
        |p: &Proc| p.path().eq_ignore_ascii_case(&snow_exe.to_string_lossy()) && p.sig("index.mjs");
    let snow = [http, ws, web]
        .into_iter()
        .filter_map(owner)
        .find(|p| snow_ok(p));
    let invalid = [http, ws, web]
        .iter()
        .any(|&port| map.contains_key(&port) && !owner(port).is_some_and(snow_ok));
    let bridge =
        owner(console).filter(|p| p.sig("bridge.js") && p.name.eq_ignore_ascii_case("node.exe"));
    let locked = lock
        .and_then(|pid| procs.get(&pid))
        .filter(|p| p.sig("bridge.js"));
    let trusted = bridge.filter(|p| locked.is_none_or(|l| l.process_id == p.process_id));
    let (state, dsh) = std::thread::scope(|scope| {
        let handle = scope.spawn(|| dsh_port(&map, &procs, exe));
        let status = trusted
            .and_then(|_| status(repo, console))
            .unwrap_or_default();
        (status, handle.join().unwrap_or_default())
    });
    let verified = !state.is_null();
    let relay_ok = bridge.zip(owner(relay)).is_some_and(|(b, r)| {
        (r.sig("dsh-port-proxy.mjs") && r.parent_process_id > 0 && r.parent_process_id == b.parent_process_id)
            || (r.sig("start-bridge.mjs") && b.parent_process_id == r.process_id && r.process_id > 0)
    });
    let dsh_proc = dsh
        .and_then(|(_, pid)| procs.get(&pid))
        .or_else(|| procs.values().find(|p| p.path().eq_ignore_ascii_case(exe)));
    let offline = if known {
        ("stopped", "未检测到服务")
    } else {
        ("unknown", "进程信息不可用")
    };
    let snow_state =
        if invalid || map.contains_key(&http) && map.contains_key(&ws) && map[&http] != map[&ws] {
            ("degraded", "端口归属不一致")
        } else if map.contains_key(&http) && map.contains_key(&ws) {
            ("running", "OneBot HTTP 和 WebSocket 已就绪")
        } else if map.contains_key(&http) || map.contains_key(&ws) {
            ("degraded", "OneBot 尚未全部就绪")
        } else if snow.is_some() || root("snowluma").is_some() {
            ("starting", "等待 QQ 登录或端口就绪")
        } else {
            offline
        };
    let bridge_state = if verified && relay_ok {
        ("running", "控制台和 DSH 中继已就绪")
    } else if verified {
        ("degraded", "控制台已验证，中继待确认")
    } else if map.contains_key(&console) {
        ("degraded", "控制台端口已占用，身份待确认")
    } else if locked.is_some() || map.contains_key(&relay) || root("bridge").is_some() {
        ("starting", "等待控制台就绪")
    } else {
        offline
    };
    let dsh_state = if dsh.is_some() {
        ("running", "Web 接口已就绪")
    } else if dsh_proc.is_some() {
        ("degraded", "进程在线，Web 接口待确认")
    } else {
        offline
    };
    let mut plan = vec![];
    let mut services = vec![];
    for (id, name, role, order, proc, state_pair, endpoints, notes) in [
        (
            "snowluma",
            "SnowLuma",
            "QQ 网关",
            1,
            snow,
            snow_state,
            vec![("HTTP", http), ("WebSocket", ws), ("WebUI", web)],
            "OneBot v11 网关",
        ),
        (
            "dsh",
            "DeepSeek Harness",
            "智能体宿主",
            2,
            dsh_proc,
            dsh_state,
            dsh.map(|(p, _)| vec![("Web", p)]).unwrap_or_default(),
            "动态检测 Web 端口，默认不主动启动",
        ),
        (
            "bridge",
            "qq-bridge",
            if state["nativeCore"]=="2.1.0" {"Rust 桥接 2.1"} else {"消息桥接"},
            3,
            bridge.or(locked),
            bridge_state,
            vec![("控制台", console), ("DSH 中继", relay)],
            "由 supervisor 管理桥接与中继",
        ),
    ] {
        let owned = root(id).is_some_and(|r| {
            endpoints
                .iter()
                .filter(|(_, p)| map.contains_key(p))
                .all(|(_, port)| {
                    owner(*port).is_some_and(|p| {
                        p.process_id == r.process_id
                            || p.parent_process_id == r.process_id && p.start() >= r.start()
                    })
                })
        });
        let eps:Vec<_>=endpoints.iter().map(|(label,p)|json!({"port":p,"label":label,"open":map.contains_key(p),"pid":map.get(p)})).collect();
        let numbers: Vec<_> = endpoints.iter().map(|(_, p)| p).collect();
        let pid = proc.or_else(|| root(id)).map(|p| p.process_id);
        plan.push(json!({"id":id,"name":name,"role":role,"order":order,"ports":numbers,"detectOnlyByDefault":id=="dsh","notes":notes}));
        services.push(json!({"id":id,"name":name,"role":role,"pid":pid,"ports":numbers,"endpoints":eps,"state":state_pair.0,"detail":state_pair.1,"owned":owned,"instanceDetected":pid.is_some(),"consoleVerified":id=="bridge"&&verified}));
    }
    let qq = qq(&state, map.contains_key(&console));
    let singing = singing::status(repo, &qq, state["dshReady"] == true);
    Ok(
        json!({"at":now(),"elapsedMs":start.elapsed().as_millis(),"mockMode":false,"services":services,"plan":plan,"qq":qq,"singing":singing,
        "ports":{"snowlumaHttp":http,"snowlumaWs":ws,"console":console,"dshRelay":relay},"dsh":{"process":dsh_proc.map(|p|json!({"pid":p.process_id,"name":p.name})),"port":dsh.map(|d|d.0),"ownerPid":dsh.map(|d|d.1)},
        "config":cfg,"env":environment(s,&cfg,repo,sl),"paths":{"repoRoot":repo,"snowlumaRoot":sl,"dshExe":exe}}),
    )
}
