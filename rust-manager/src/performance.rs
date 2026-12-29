use super::*;
use std::collections::HashMap;
use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME},
    System::{Diagnostics::ToolHelp::*, ProcessStatus::*, Threading::*},
};
const DAY: u64 = 86_400_000;
#[derive(Default)]
pub struct Monitor {
    last: Option<Instant>,
    prev: HashMap<(u32, u64), u64>,
    current: Value,
    missed: u8,
    last_probe: Option<(u32, i64, u16)>,
    repo: String,
    last_check: Option<Instant>,
    check: Value,
}
pub(super) fn usage(pid: u32) -> Option<(u64, u64, u64)> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut mem: PROCESS_MEMORY_COUNTERS_EX = std::mem::zeroed();
        let [mut birth, mut exit, mut kernel, mut user] = [FILETIME::default(); 4];
        let ok = GetProcessTimes(handle, &mut birth, &mut exit, &mut kernel, &mut user) != 0
            && K32GetProcessMemoryInfo(
                handle,
                (&mut mem as *mut PROCESS_MEMORY_COUNTERS_EX).cast(),
                std::mem::size_of_val(&mem) as u32,
            ) != 0;
        CloseHandle(handle);
        let ticks = |f: FILETIME| (f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64;
        ok.then(|| {
            (
                ticks(birth),
                ticks(kernel) + ticks(user),
                mem.PrivateUsage as u64,
            )
        })
    }
}
fn tree() -> Result<HashMap<u32, u32>> {
    unsafe {
        let h = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        ensure!(
            h != windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE,
            "进程快照失败"
        );
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of_val(&e) as u32;
        let mut parents = HashMap::new();
        let mut more = Process32FirstW(h, &mut e);
        while more != 0 {
            parents.insert(e.th32ProcessID, e.th32ParentProcessID);
            more = Process32NextW(h, &mut e);
        }
        CloseHandle(h);
        Ok(parents)
    }
}
fn project(v: &Value, keys: &[&str]) -> Value {
    if !v.is_object() {
        return Value::Null;
    }
    let mut out = json!({});
    for key in keys {
        if let Some(x) = v[*key].as_u64() {
            out[*key] = json!(x)
        }
    }
    out
}
fn series(home: &Path, point: Option<&Value>, at: u64) -> Result<Value> {
    let db = rusqlite::Connection::open(home.join("cache/performance.sqlite"))?;
    db.busy_timeout(Duration::from_millis(150))?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS samples(t INTEGER PRIMARY KEY,mb REAL,cpu REAL,ms REAL)",
    )?;
    let minute = at / 60000;
    if let Some(p) = point {
        db.execute(
            "INSERT OR IGNORE INTO samples VALUES(?,?,?,?)",
            rusqlite::params![
                minute,
                p["mb"].as_f64(),
                p["cpu"].as_f64(),
                p["timings"]["total"]["meanMs"].as_f64()
            ],
        )?;
        db.execute(
            "DELETE FROM samples WHERE t<=? OR t>?",
            [minute.saturating_sub(DAY / 60000), minute],
        )?;
        return Ok(Value::Null);
    }
    let mut q =
        db.prepare("SELECT t*60000,mb,cpu,ms FROM samples WHERE t>? AND t<=? ORDER BY t")?;
    let rows = q.query_map([minute.saturating_sub(1440), minute], |r| {
        Ok(json!([
            r.get::<_, i64>(0)?,
            r.get::<_, f64>(1)?,
            r.get::<_, Option<f64>>(2)?,
            r.get::<_, Option<f64>>(3)?
        ]))
    })?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<Vec<_>>>()?))
}
fn check(repo: &Path) -> Result<Value> {
    let db = db::open(&db::location(repo))?;
    let integrity = db.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0))? == "ok";
    if !integrity {
        return Ok(json!({"ok":false}));
    }
    let (missing,duplicates,conflicts)=db.query_row("WITH pending AS
 (SELECT conv_key,subject_qq,attr,value FROM memory_candidates WHERE status='pending' AND kind='fact'),
 grouped AS (SELECT count(*) AS n,count(DISTINCT value) AS variants FROM pending WHERE coalesce(subject_qq,'')!='' AND value IS NOT NULL GROUP BY conv_key,subject_qq,attr)
 SELECT (SELECT count(*) FROM pending WHERE coalesce(subject_qq,'')=''),coalesce(sum(n-variants),0),coalesce(sum(variants>1),0) FROM grouped",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?)))?;
    Ok(
        json!({"ok":true,"missing":missing,"duplicates":duplicates,"conflicts":conflicts,"at":now()}),
    )
}
fn record_probe(m: &mut Monitor, target: Option<(u32, i64, u16)>, success: bool) {
    if target.is_none() || target != m.last_probe || success {
        m.missed = 0;
    }
    if target.is_some() && !success {
        m.missed = m.missed.saturating_add(1);
    }
    m.last_probe = target;
}

fn trusted_console<'a>(
    listener: Option<&'a health::Proc>,
    root: Option<&health::Proc>,
    lock: Option<u32>,
    res: &Path,
) -> Option<&'a health::Proc> {
    if health::native_console(listener, root, res) {
        return listener;
    }
    listener.filter(|p| {
        p.sig("bridge.js")
            && p.name.eq_ignore_ascii_case("node.exe")
            && (root.is_some_and(|r| r.process_id == p.parent_process_id)
                || Some(p.process_id) == lock)
    })
}

fn route_view(raw: &Value) -> Value {
    let rows = raw["routes"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .take(128)
        .map(|r| telemetry::clean(r, r["engine"] == "rust", r["seq"].as_u64().unwrap_or(0)))
        .collect::<Vec<_>>();
    let mut timing = json!({});
    for key in telemetry::FIELDS {
        let mut ms = rows
            .iter()
            .filter(|r| r["outcome"] == "confirmed" && r["lane"] == "fast")
            .filter_map(|r| r[key].as_u64())
            .collect::<Vec<_>>();
        ms.sort_unstable();
        let n = ms.len();
        if n > 0 {
            timing[key] = json!({"count":n,"meanMs":ms.iter().sum::<u64>()/n as u64,"p50Ms":ms[(n-1)/2],"p95Ms":ms[(95*n).div_ceil(100)-1]})
        }
    }
    json!({"rows":rows,"timing":timing,"running":raw["adapterRunning"].as_bool(),
        "starts":raw["adapterStarts"].as_u64(),"feedFailures":raw["feedSaveFailures"].as_u64(),
        "space":project(&raw["noticeStats"],&["pending","accepted","expired","overflow"])})
}
fn sample(ctx: &Context, m: &mut Monitor) -> Result<()> {
    let s = ctx.settings();
    let repo = Path::new(txt(&s["repoRoot"]));
    if m.repo != txt(&s["repoRoot"]) {
        *m = Monitor {
            repo: txt(&s["repoRoot"]).to_string(),
            ..Default::default()
        };
    }
    if m.last
        .is_some_and(|x| x.elapsed() < Duration::from_secs(config::resources(&s).cache_s))
    {
        return Ok(());
    }
    let at = now();
    let rec = health::records(&ctx.home);
    let map = health::listeners()?;
    let [http, ws, web, console, _] = health::ports(repo);
    let mut ids: Vec<u32> = [http, ws, web, console]
        .iter()
        .filter_map(|p| map.get(p).copied())
        .collect();
    let mut roots = HashMap::from([(std::process::id(), "manager")]);
    for id in ["bridge", "snowluma", "dsh"] {
        if let Some(pid) = rec[id]["pid"].as_u64() {
            ids.push(pid as u32)
        }
    }
    let ps = health::processes(&ids, false)?;
    for id in ["bridge", "snowluma", "dsh"] {
        if let Some(p) = ps
            .get(&(rec[id]["pid"].as_u64().unwrap_or(0) as u32))
            .filter(|p| p.matches(&rec[id]))
        {
            roots.insert(p.process_id, id);
        }
    }
    let owner = |port| map.get(&port).and_then(|pid| ps.get(pid));
    let snow = Path::new(txt(&s["snowlumaRoot"])).join("node.exe");
    for p in [http, ws, web].into_iter().filter_map(owner) {
        if p.sig("index.mjs") && p.path().eq_ignore_ascii_case(&snow.to_string_lossy()) {
            roots.insert(p.process_id, "snowluma");
        }
    }
    let lock = fs::read_to_string(repo.join("state/bridge.lock"))
        .ok()
        .and_then(|l| l.trim().parse::<u32>().ok());
    let root = rec["bridge"]["pid"]
        .as_u64()
        .and_then(|id| ps.get(&(id as u32)))
        .filter(|p| roots.get(&p.process_id) == Some(&"bridge"));
    let trusted = trusted_console(owner(console), root, lock, &resources());
    if let Some(p) = trusted {
        roots.insert(p.process_id, "bridge");
    }
    let parents = tree()?;
    let started = Instant::now();
    let div = m.last.map(|t| {
        t.elapsed().as_secs_f64()
            * 1e7
            * std::thread::available_parallelism().map_or(1, usize::from) as f64
    });
    let mut next = HashMap::new();
    let mut groups = json!({});
    let mut mb = 0.;
    let mut cpu = 0.;
    let mut measured = false;
    for id in ["manager", "bridge", "snowluma", "dsh"] {
        let mut n = 0;
        let mut private = 0;
        let mut ticks = 0;
        let mut known = false;
        let mut todo: Vec<_> = roots
            .iter()
            .filter_map(|(&pid, &k)| (k == id).then_some((pid, 0)))
            .collect();
        while let Some((pid, parent_birth)) = todo.pop() {
            let Some((birth, time, bytes)) = usage(pid) else {
                continue;
            };
            if birth < parent_birth || next.insert((pid, birth), time).is_some() {
                continue;
            }
            n += 1;
            private += bytes;
            if let Some(prev) = m.prev.get(&(pid, birth)) {
                ticks += time.saturating_sub(*prev);
                known = true;
            }
            todo.extend(parents.iter().filter_map(|(&child, &parent)| {
                (parent == pid && !roots.contains_key(&child)).then_some((child, birth))
            }));
        }
        if n > 0 {
            let value = private as f64 / 1048576.;
            let pct = div.filter(|_| known).map(|d| 100. * ticks as f64 / d);
            mb += value;
            cpu += pct.unwrap_or_default();
            measured |= known;
            groups[id] = json!({"count":n,"mb":value,"cpu":pct});
        }
    }
    m.last = Some(started);
    m.prev = next;
    let state = trusted.and_then(|_| health::status(repo, console));
    let raw = state.as_ref().unwrap_or(&Value::Null);
    let mut qq = health::qq(raw, state.is_some());
    if state.is_none() && owner(console).is_some() {
        let label = if trusted.is_none() {
            "桥接端口归属未核实"
        } else {
            "桥接状态读取失败"
        };
        qq = json!({"state":"unknown","label":label});
    }
    let mut timings = json!({});
    for k in [
        "beforeQueue",
        "queue",
        "prepare",
        "memory",
        "model",
        "send",
        "sendWait",
        "gateway",
        "firstToken",
        "modelComplete",
        "total",
    ] {
        timings[k] = project(&raw["fastTimings"][k], &["p50Ms", "p95Ms", "meanMs"]);
    }
    let stats = project(
        &raw["fastStats"],
        &["attempted", "routed", "sent", "failed", "active", "queued"],
    );
    record_probe(
        m,
        trusted.map(|p| (p.process_id, p.start(), console)),
        state.is_some(),
    );
    let warn = if m.missed >= 3 {
        "连续三次未能读取桥接状态，请检查控制台与日志。"
    } else if state.is_some() && matches!(txt(&qq["state"]), "degraded" | "offline") {
        txt(&qq["label"])
    } else {
        ""
    };
    m.current = json!({"at":at,"groups":groups,"mb":mb,"cpu":measured.then_some(cpu),"qq":qq,"alert":warn,"timings":timings,"stats":stats,"routes":route_view(raw),"native":txt(&raw["nativeCore"])});
    if ctx.writable() && series(&ctx.home, Some(&m.current), at).is_err() {
        m.current["historyError"] = json!(true);
    }
    Ok(())
}
fn trend(history: &Value, at: u64, uptime: u64) -> &'static str {
    let Some(rows) = history.as_array() else {
        return "";
    };
    let Some(window) = rows.last_chunk::<5>() else {
        return "";
    };
    let start = window[0][0].as_u64().unwrap_or(0);
    if start < at.saturating_sub(uptime)
        || !(240000..360000).contains(&at.saturating_sub(start))
        || window
            .iter()
            .enumerate()
            .any(|(i, r)| r[0].as_u64() != Some(start + i as u64 * 60000))
    {
        return "";
    }
    if window
        .iter()
        .all(|r| r[2].as_f64().is_some_and(|x| x >= 80.0))
    {
        return "连续五次分钟采样的 CPU 占用达到 80%，可查看各进程占用。";
    }
    let mem = window.each_ref().map(|r| r[1].as_f64().unwrap_or(f64::NAN));
    if mem.windows(2).all(|r| r[1] > r[0]) && mem[4] - mem[0] >= 256.0 {
        return "五次分钟采样中私有内存持续上升，累计增加至少 256 MB。请留意是否有大型任务在运行。";
    }
    ""
}
#[test]
fn sustained_alerts() {
    let mut h = json!([
        [60000, 50, 1],
        [120000, 150, 2],
        [180000, 250, 5],
        [240000, 280, 2],
        [300000, 350, 1]
    ]);
    assert_ne!(trend(&h, 310000, 310000), "");
    assert_eq!(trend(&h, 310000, 100000), "");
    h[1][0] = json!(90000);
    assert_eq!(trend(&h, 310000, 310000), "");
}
pub fn report(ctx: &Context) -> Result<Value> {
    if ctx.test || ctx.safe {
        return Ok(json!({"isolated":true,"history":[]}));
    }
    let mut m = ctx.performance.lock().unwrap();
    sample(ctx, &mut m)?;
    if m.last_check
        .is_none_or(|i| i.elapsed() > Duration::from_secs(600))
    {
        m.check = check(Path::new(&m.repo)).unwrap_or(Value::Null);
        m.last_check = Some(Instant::now());
    }
    let history = if ctx.writable() {
        series(&ctx.home, None, now()).ok()
    } else {
        None
    };
    let settings = ctx.settings();
    let alert = history
        .as_ref()
        .map(|h| trend(h, now(), ctx.start.elapsed().as_millis() as u64))
        .unwrap_or("");
    Ok(
        json!({"current":m.current,"history":history,"memory":m.check,"trend":alert,"mode":settings["resourceMode"],"refreshMs":config::resources(&settings).refresh_ms}),
    )
}
pub fn schedule(ctx: Arc<Context>) {
    if ctx.test || ctx.safe {
        return;
    }
    std::thread::spawn(move || {
        let mut storage_check = None::<Instant>;
        loop {
            std::thread::sleep(Duration::from_secs(
                config::resources(&ctx.settings()).sample_s,
            ));
            if ctx.exit.load(Ordering::Relaxed) {
                break;
            }
            if storage_check.is_none_or(|at| at.elapsed() >= Duration::from_secs(86400)) {
                maintenance::scheduled(&ctx);
                storage_check = Some(Instant::now());
            }
            if let Ok(mut m) = ctx.performance.try_lock() {
                let _ = sample(&ctx, &mut m);
            }
        }
    });
}

#[cfg(test)]
pub(super) fn validate_fixture(ctx: &Context) -> Result<()> {
    let home = &ctx.home;
    let repo = home.join("perf-fixture");
    fs::create_dir_all(repo.join("state"))?;
    let db = rusqlite::Connection::open(repo.join("state/memory.db"))?;
    db.execute_batch(
        "CREATE TABLE memory_candidates(kind,status,conv_key,subject_qq,attr,value);
 INSERT INTO memory_candidates VALUES
 ('fact','pending','group:1',NULL,'city','a'),
 ('fact','pending','group:1','12345','city','a'),
 ('fact','pending','group:1','12345','city','a'),
 ('fact','pending','group:1','12345','city','b'),
 ('fact','pending','group:2','12345','city','c'),
 ('fact','applied','group:2','12345','city','c');",
    )?;
    let checked = check(&repo)?;
    for k in ["duplicates", "conflicts", "missing"] {
        assert_eq!(checked[k], 1);
    }
    let at = now();
    let point = json!({"mb":52.3,"cpu":1.3,"timings":{"total":{"meanMs":32}}});
    for time in [at - DAY, at - 60000, at, at] {
        series(home, Some(&point), time)?;
    }
    let data = series(home, None, at)?;
    assert_eq!(data.as_array().unwrap().len(), 2);
    assert_eq!(data[1][3], 32.0);
    assert_eq!(
        project(&json!({"failed":1,"token":"redacted"}), &["failed"]),
        json!({"failed":1})
    );
    assert_eq!(report(ctx)?["isolated"], true);
    let mut monitor = Monitor::default();
    sample(ctx, &mut monitor)?;
    assert!(monitor.current["groups"]["manager"]["mb"].as_f64().unwrap() > 0.);
    assert!(monitor.current["cpu"].is_null());
    monitor.last = Some(Instant::now() - Duration::from_secs(6));
    sample(ctx, &mut monitor)?;
    assert!(monitor.current["cpu"].is_number());
    assert!(monitor.current["stats"].is_null());
    assert!(tree()?.contains_key(&std::process::id()));
    assert!(usage(std::process::id()).unwrap().2 > 0);
    Ok(())
}

#[test]
fn console_selection_supports_resident_without_readable_lock() {
    let dir = Path::new(r"C:\test\resources");
    let exe = dir.join("dafiyu-chat.exe").to_string_lossy().to_string();
    let p = health::Proc {
        process_id: 42,
        name: "dafiyu-chat.exe".into(),
        executable_path: Some(exe.clone()),
        command_line: Some(format!("\"{exe}\" scripts/start-bridge.mjs")),
        ..Default::default()
    };
    assert!(trusted_console(Some(&p), Some(&p), None, dir).is_some());
    assert!(trusted_console(Some(&p), None, Some(42), dir).is_none());
    assert!(trusted_console(Some(&p), Some(&p), None, Path::new(r"C:\other")).is_none());
    assert!(trusted_console(None, Some(&p), None, dir).is_none());
    let other = health::Proc {
        process_id: 77,
        ..Default::default()
    };
    assert!(trusted_console(Some(&other), Some(&p), None, dir).is_none());
    let node = health::Proc {
        process_id: 70,
        parent_process_id: 45,
        name: "node.exe".into(),
        command_line: Some("node.exe src/bridge.js".into()),
        ..Default::default()
    };
    assert!(trusted_console(Some(&node), None, Some(70), dir).is_some());
    assert!(trusted_console(Some(&node), Some(&p), None, dir).is_none());
    let parent = health::Proc {
        process_id: 45,
        ..Default::default()
    };
    assert!(trusted_console(Some(&node), Some(&parent), None, dir).is_some());
}
#[test]
fn only_consecutive_failed_probes_for_the_same_console_count() {
    let mut m = Monitor::default();
    let a = Some((42, 100, 3100));
    for _ in 0..4 {
        record_probe(&mut m, None, false);
    }
    assert_eq!(m.missed, 0);
    for _ in 0..3 {
        record_probe(&mut m, a, false);
    }
    assert_eq!(m.missed, 3);
    record_probe(&mut m, Some((42, 101, 3100)), false);
    assert_eq!(m.missed, 1);
    record_probe(&mut m, a, true);
    assert_eq!(m.missed, 0);
    record_probe(&mut m, a, false);
    record_probe(&mut m, None, false);
    assert_eq!(m.missed, 0);
}

#[test]
fn timing_window_excludes_tools_unknowns_and_secrets() {
    let rows = (0..140)
        .map(|i| {
            json!({"seq":i,"engine":"rust","lane":if i==138{"tool"}else{"fast"},
        "outcome":if i==139{"unknown"}else{"confirmed"},"total":i,"secret":"do not store"})
        })
        .collect::<Vec<_>>();
    let view = route_view(&json!({"routes":rows}));
    assert_eq!(view["rows"].as_array().unwrap().len(), 128);
    assert_eq!(view["timing"]["total"]["count"], 126);
    assert_eq!(view["timing"]["total"]["p95Ms"], 131);
    assert!(!view.to_string().contains("secret"));
}
