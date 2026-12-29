//! Side-by-side data migration. The only commit point is the atomic desktop settings rename.
use super::*;
use rusqlite::{backup::Backup, Connection, OpenFlags};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    os::windows::fs::MetadataExt,
};
type Index = BTreeMap<PathBuf, (u64, u64)>;
fn regular(p: &Path) -> Result<fs::Metadata> {
    let m = p.symlink_metadata()?;
    ensure!(
        m.file_attributes() & 0x400 == 0 && (m.is_dir() || m.is_file()),
        "发现链接或特殊文件，请先核对迁移目录"
    );
    Ok(m)
}
fn scan(root: &Path, relative: &Path, project: bool, index: &mut Index) -> Result<()> {
    let here = root.join(relative);
    regular(&here)?;
    for entry in fs::read_dir(&here)? {
        let item = entry?;
        let path = relative.join(item.file_name());
        let name = item.file_name().to_string_lossy().to_lowercase();
        if project
            && relative.as_os_str().is_empty()
            && matches!(
                name.as_str(),
                ".git"
                    | "node_modules"
                    | "scripts"
                    | "src"
                    | "public"
                    | "package.json"
                    | "package-lock.json"
                    | ".npmrc"
            )
        {
            continue;
        }
        let meta = regular(&item.path())?;
        if name == "bridge.lock" && relative.as_os_str().eq_ignore_ascii_case("state") {
            ensure!(meta.is_file(), "桥接锁不是普通文件，已暂停迁移");
            continue;
        }
        if meta.is_dir() {
            index.insert(path.clone(), (0, 0));
            scan(root, &path, project, index)?
        } else {
            index.insert(path, (meta.file_size(), meta.last_write_time()));
        }
    }
    Ok(())
}
fn index(root: &Path, project: bool) -> Result<Index> {
    let mut entries = Index::new();
    scan(root, Path::new(""), project, &mut entries)?;
    Ok(entries)
}
fn hash(f: &Path) -> Result<[u8; 32]> {
    let mut input = fs::File::open(f)?;
    let mut digest = Sha256::new();
    std::io::copy(&mut input, &mut digest)?;
    Ok(digest.finalize().into())
}
fn copy(from: &Path, to: &Path) -> Result<()> {
    ensure!(!to.try_exists()?, "迁移目录已有同名文件");
    let mut data = fs::File::open(from)?;
    let mut dest = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)?;
    std::io::copy(&mut data, &mut dest)?;
    dest.flush()?;
    drop(dest);
    ensure!(hash(from)? == hash(to)?, "文件复制后校验不一致，未切换");
    Ok(())
}
fn sql_file(p: &Path) -> Result<bool> {
    let mut head = [0u8; 16];
    let mut f = fs::File::open(p)?;
    Ok(f.read(&mut head)? == 16 && &head == b"SQLite format 3\0")
}
fn counts(db: &Connection) -> Result<BTreeMap<String, i64>> {
    let ok: String = db.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    ensure!(ok == "ok", "数据库完整性检查失败");
    let mut out = BTreeMap::new();
    let mut q = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )?;
    for name in q.query_map([], |r| r.get::<_, String>(0))? {
        let name = name?;
        let sql = format!("SELECT count(*) FROM \"{}\"", name.replace('"', "\"\""));
        out.insert(name, db.query_row(&sql, [], |r| r.get(0))?);
    }
    Ok(out)
}
fn snapshot(src: &Path, dst: &Path) -> Result<BTreeMap<String, i64>> {
    regular(src)?;
    ensure!(
        !dst.try_exists()? && sql_file(src)?,
        "数据库不存在或格式异常，已保留原设置"
    );
    let source = Connection::open_with_flags(src, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    source.execute_batch("PRAGMA trusted_schema=OFF;BEGIN;")?;
    let expected = counts(&source)?;
    let mut dest = Connection::open(dst)?;
    let start = Instant::now();
    let backup = Backup::new(&source, &mut dest)?;
    loop {
        use rusqlite::backup::StepResult;
        match backup.step(256)? {
            StepResult::Done => break,
            StepResult::More => {}
            _ => std::thread::sleep(Duration::from_millis(50)),
        }
        ensure!(
            start.elapsed() < Duration::from_secs(120),
            "数据库忙，未切换"
        );
    }
    drop(backup);
    dest.execute_batch("PRAGMA trusted_schema=OFF;")?;
    ensure!(expected == counts(&dest)?, "迁移前后表或记录数不一致");
    source.execute_batch("COMMIT;")?;
    Ok(expected)
}
// Old bridge versions create this file exclusively and write String(process.pid).
// A crash can leave it behind. Never delete it or inherit it in the new project.
#[derive(Debug, PartialEq, Eq)]
struct StaleLock {
    pid: u32,
    created: u64,
    modified: u64,
}
fn inspect_lock(repo: &Path) -> Result<Option<StaleLock>> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_INVALID_PARAMETER},
        Storage::FileSystem::{FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ},
        System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE},
    };
    let path = repo.join("state/bridge.lock");
    let file = match fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
    {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e).context("无法读取桥接锁，请正常停止旧桥接并保留锁文件"),
    };
    let meta = file.metadata()?;
    let invalid = "无法识别 state/bridge.lock，请保留文件并核对旧桥接状态";
    ensure!(
        meta.is_file() && meta.file_attributes() & 0x400 == 0 && (1..=10).contains(&meta.len()),
        "{invalid}"
    );
    let mut value = String::new();
    file.take(11).read_to_string(&mut value).context(invalid)?;
    let pid = value
        .parse::<u32>()
        .ok()
        .filter(|&n| n > 0 && n.to_string() == value)
        .context(invalid)?;
    // Access denied, PID reuse and all other inconclusive cases must block migration.
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if !handle.is_null() {
        unsafe { CloseHandle(handle) };
        bail!("桥接锁记录的 PID {pid} 仍存在。请正常停止旧桥接，勿按 PID 强制结束进程");
    }
    ensure!(
        unsafe { GetLastError() } == ERROR_INVALID_PARAMETER,
        "无法确认桥接锁记录的 PID {pid} 已退出，请保留锁文件并核对旧桥接状态"
    );
    Ok(Some(StaleLock {
        pid,
        created: meta.creation_time(),
        modified: meta.last_write_time(),
    }))
}
fn check(repo: &Path) -> Result<Option<StaleLock>> {
    ensure!(repo.is_absolute() && repo.is_dir(), "旧项目目录不可用");
    let lock = inspect_lock(repo)?;
    let listeners = health::listeners()?;
    for port in &health::ports(repo)[3..] {
        ensure!(
            !listeners.contains_key(port),
            "桥接或中继端口 {port} 仍被占用，请正常停止原服务后重试"
        );
    }
    Ok(lock)
}
fn db_stamp(p: &Path) -> Result<Vec<(u64, u64)>> {
    [p.to_owned(), PathBuf::from(format!("{}-wal", p.display()))]
        .iter()
        .map(|f| {
            if !f.try_exists()? {
                return Ok((0, 0));
            }
            let m = regular(f)?;
            Ok(if m.file_size() == 0 {
                (0, 0)
            } else {
                (m.file_size(), m.last_write_time())
            })
        })
        .collect()
}
fn sidecar(p: &Path) -> Result<bool> {
    let name = p.file_name().context("文件名无效")?.to_string_lossy();
    for tail in ["-shm", "-wal", "-journal"] {
        if let Some(base) = name.strip_suffix(tail) {
            let db = p.with_file_name(base);
            if db.is_file() && sql_file(&db)? {
                return Ok(true);
            }
        }
    }
    Ok(false)
}
fn stable(mut x: Index) -> Index {
    x.retain(|p, m| {
        !p.to_string_lossy().ends_with("-shm")
            && !(m.0 == 0 && p.to_string_lossy().ends_with("-wal"))
    });
    x
}
fn rebase(v: &mut Value, old: &Path, new: &Path) {
    match v {
        Value::Object(map) => {
            for item in map.values_mut() {
                rebase(item, old, new)
            }
        }
        Value::Array(list) => {
            for item in list {
                rebase(item, old, new)
            }
        }
        Value::String(s) if Path::new(s).is_absolute() => {
            if let Ok(rel) = Path::new(s).strip_prefix(old) {
                let target = new.join(rel);
                if target.exists() {
                    *s = target.to_string_lossy().to_string()
                }
            }
        }
        _ => {}
    }
}
// Retry rows are bound to an exact absolute path. Change only rows belonging
// to this database in the verified copy. Keep other targets and payloads intact.
fn retarget(dst: &Path, old: &Path, new: &Path) -> Result<usize> {
    let mut total = 0;
    for (name, table) in [
        ("memory-pending.sqlite", "retry"),
        ("text-engine.sqlite", "turns"),
    ] {
        let path = dst.join("state").join(name);
        if !path.try_exists()? {
            continue;
        }
        let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.execute_batch("PRAGMA trusted_schema=OFF;")?;
        let tx = db.transaction()?;
        let before = counts(&tx)?;
        if !before.contains_key(table) {
            continue;
        }
        let targets = tx
            .prepare(&format!(
                "SELECT DISTINCT target FROM {table} WHERE target IS NOT NULL"
            ))?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let to = if table == "turns" {
            new.canonicalize()?
        } else {
            new.to_owned()
        };
        for target in targets {
            let item = Path::new(&target);
            if item == old
                || item.is_absolute()
                    && item
                        .canonicalize()
                        .is_ok_and(|p| Some(p) == old.canonicalize().ok())
            {
                total += tx.execute(
                    &format!("UPDATE {table} SET target=? WHERE target=?"),
                    [to.to_string_lossy().as_ref(), target.as_str()],
                )?;
            }
        }
        ensure!(before == counts(&tx)?, "待写入项目数量不一致");
        tx.commit()?;
    }
    Ok(total)
}
// Only consider a saved Electron profile. Never scan disks and choose the first
// matching bot. schemaVersion=1 is also used by newer Rust installations.
fn legacy_profile(home: &Path) -> Result<Option<PathBuf>> {
    let file = home.join("config/config.json");
    if !file.try_exists()? {
        return Ok(None);
    }
    let d = config::read(&file)?;
    if d["profileMigrationV1"] == true
        || d["migrationOrigin"].is_string()
        || ["resourceMode", "bridgeRecovery"]
            .iter()
            .any(|&k| d.get(k).is_some())
        || home.join("config/pre-rust-v2.bak").try_exists()?
        || d["schemaVersion"].as_u64().is_some_and(|n| n > 1)
        || !d["repoRoot"].is_string()
        || !d["snowlumaRoot"].is_string()
        || !d["controlEnabled"].is_boolean()
        || !d["managerAutostart"].is_boolean()
    {
        return Ok(None);
    }
    let src = PathBuf::from(txt(&d["repoRoot"]));
    if src.as_os_str().is_empty() {
        return Ok(None);
    }
    ensure!(
        src.is_absolute() && src.is_dir(),
        "原 QQ Bridge 不可用，请核对盘符和项目路径"
    );
    let package = config::read(src.join("package.json"))
        .context("无法核对原 QQ Bridge 版本，请检查项目路径")?;
    let version = txt(&package["version"]);
    let old = version == "0.2.0-r4"
        || version
            .strip_prefix("0.2.0-r4-custom.")
            .and_then(|v| v.parse::<u32>().ok())
            .is_some_and(|n| (1..=9).contains(&n));
    if package["name"] != "qq-bridge" || !old {
        return Ok(None);
    }
    ensure!(
        src.join("src/bridge.js").is_file() && src.join("scripts/start-bridge.mjs").is_file(),
        "原 QQ Bridge 文件不完整，请核对项目路径"
    );
    let snow = Path::new(txt(&d["snowlumaRoot"]));
    ensure!(
        snow.is_absolute() && snow.join("index.mjs").is_file(),
        "找不到原 SnowLuma，请核对盘符和安装位置"
    );
    Ok(Some(src))
}
fn automatically(
    home: &Path,
    parent: &Path,
    bundle: &Path,
    can_switch: impl Fn() -> bool,
) -> Result<Value> {
    let Some(source) = legacy_profile(home)? else {
        return Ok(Value::Null);
    };
    let _lease = lease(home)?;
    ensure!(
        can_switch(),
        "旧管理器或自动拉起任务仍在运行，或无法确认其状态。请退出旧管理器并停用旧桥接自动拉起任务"
    );
    ensure!(
        bundle.join("src/dafiyu-core.node").is_file()
            && bundle
                .join("node_modules/@snowluma/sdk/package.json")
                .is_file(),
        "随包桥接缺少运行依赖，请检查安装文件"
    );
    let check_source = || -> Result<()> {
        ensure!(
            can_switch() && legacy_profile(home)?.as_ref() == Some(&source),
            "旧项目或服务状态发生变化，已暂停迁移"
        );
        Ok(())
    };
    let report = migrate_checked(home, bundle, parent, check_source)?;
    Ok(
        json!({"state":"copied","verified":verified_counts(&report),"files":report["files"],"databases":report["databases"],"destination":report["destination"]}),
    )
}
fn lease(home: &Path) -> Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .share_mode(0)
        .custom_flags(0x04000000)
        .open(home.join("config/profile-migration.lock"))
        .context("另一个迁移任务正在运行或无法创建迁移锁")
}
// Only counts from a completed migration are exposed. Paths and tokens stay local.
fn verified_counts(report: &Value) -> Value {
    let mut counts = json!({});
    for k in [
        "files",
        "databases",
        "messages",
        "facts",
        "events",
        "candidates",
        "retryRows",
        "roles",
        "settings",
        "persons",
        "traits",
        "relationships",
        "diary",
    ] {
        if let Some(n) = report[k].as_u64() {
            counts[k] = json!(n);
        }
    }
    counts
}

pub fn summary(settings: &Value) -> Value {
    let current = Path::new(txt(&settings["repoRoot"]));
    let Some(parent) = current.parent() else {
        return Value::Null;
    };
    if !settings["migrationOrigin"].is_string() || current.file_name() != Some("qq-bridge".as_ref())
    {
        return Value::Null;
    }
    let report = config::load(parent.join("verified.json"));
    if report["destination"] != settings["repoRoot"]
        || report["original"] != settings["migrationOrigin"]
    {
        return Value::Null;
    }
    verified_counts(&report)
}

pub fn retry(ctx: &Arc<Context>, request: &Value) -> Result<Value> {
    let _writes = ctx.writes.lock().unwrap();
    ensure!(
        !ctx.test
            && !ctx.exit.load(Ordering::SeqCst)
            && ctx.writable()
            && request["confirmed"] == true
            && ctx.profile_startup.lock().unwrap()["state"] == "blocked",
        "仅可重试本次已暂停的迁移"
    );
    let src = legacy_profile(&ctx.home)?.context("当前项目已变化，请重新打开管理器")?;
    ensure!(
        src == Path::new(txt(&request["source"])),
        "当前项目已变化，请刷新"
    );
    ctx.worker.release_idle();
    ensure!(ctx.worker.absent(), "请等待辅助任务结束再重试");
    let parent = PathBuf::from(env::var_os("LOCALAPPDATA").context("缺少本机应用数据目录")?)
        .join("DafiyuProfiles");
    *ctx.profile_startup.lock().unwrap() = json!({"state":"checking"});
    let outcome = automatically(&ctx.home, &parent, &resources().join("qq-bridge"), || {
        !ctx.exit.load(Ordering::SeqCst)
            && ctx.writable()
            && service::watchdog_available()
            && legacy_profile(&ctx.home).ok().flatten().as_ref() == Some(&src)
    })
    .and_then(|v| {
        ensure!(v["state"] == "copied", "原项目已变更，未重新迁移");
        Ok(v)
    });
    *ctx.snapshot.lock().unwrap() = None;
    *ctx.profile_startup.lock().unwrap() = match &outcome {
        Ok(value) => value.clone(),
        Err(e) => json!({"state":"blocked","reason":files::redact(&format!("{e:#}"))}),
    };
    if outcome.is_ok() && !ctx.exit.load(Ordering::SeqCst) {
        service::schedule(ctx.clone());
    }
    outcome
}

pub(super) fn lock_state(repo: &Path) -> &'static str {
    match inspect_lock(repo) {
        Ok(None) => "absent",
        Ok(Some(_)) => "stale",
        Err(_) => "unverified",
    }
}
pub fn pending(ctx: &Context) -> bool {
    ctx.profile_startup.lock().unwrap()["state"] == "checking"
}
// Called once after the single-instance plugin has accepted this process.
// Run the file work off the window thread, ahead of snapshots and service starts.
pub fn startup(ctx: Arc<Context>) {
    if ctx.test || ctx.safe {
        return;
    }
    *ctx.profile_startup.lock().unwrap() = json!({"state":"checking"});
    std::thread::spawn(move || {
        let result = {
            let _writes = ctx.writes.lock().unwrap();
            let parent = env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .context("缺少本机应用数据目录");
            parent.and_then(|p| {
                automatically(
                    &ctx.home,
                    &p.join("DafiyuProfiles"),
                    &resources().join("qq-bridge"),
                    || {
                        !ctx.exit.load(Ordering::SeqCst)
                            && ctx.writable()
                            && service::watchdog_available()
                    },
                )
            })
        };
        let allow_start = result.is_ok();
        *ctx.profile_startup.lock().unwrap() = result.unwrap_or_else(
            |e| json!({"state":"blocked","reason":files::redact(&format!("{e:#}"))}),
        );
        if !ctx.exit.load(Ordering::SeqCst) {
            if allow_start {
                service::schedule(ctx.clone());
            }
            performance::schedule(ctx);
        }
    });
}

fn migrate(home: &Path, bundle: &Path, parent: &Path) -> Result<Value> {
    migrate_checked(home, bundle, parent, || Ok(()))
}
fn migrate_checked(
    home: &Path,
    bundle: &Path,
    parent: &Path,
    verify: impl Fn() -> Result<()>,
) -> Result<Value> {
    let desktop = home.join("config/config.json");
    let original = fs::read(&desktop)?;
    let mut next = config::read(&desktop)?;
    let old = config::settings(home, false);
    verify()?;
    let src = Path::new(txt(&old["repoRoot"]));
    let original_lock = check(src)?;
    ensure!(
        src.join("package.json").is_file()
            && config::read(src.join("package.json"))?["name"] == "qq-bridge",
        "未识别原 QQ Bridge"
    );
    ensure!(
        Path::new(txt(&old["snowlumaRoot"])).is_dir(),
        "找不到原 SnowLuma 目录，未切换"
    );
    let bridge_bytes = fs::read(src.join("config.json"))?;
    let mut cfg = config::read(src.join("config.json"))?;
    let growth_name = txt(&cfg["socialV2"]["growth"]["dbPath"]).trim();
    let growth = if !growth_name.is_empty() {
        Some(src.join(growth_name))
    } else {
        None
    };
    let growth_before = growth.as_deref().map(db_stamp).transpose()?;
    if let Some(path) = &growth {
        ensure!(
            path.is_file() && sql_file(path)?,
            "指定的成长库缺失或格式错误，未切换"
        );
    }
    let mem = db::location(src);
    let has = mem.try_exists()?;
    ensure!(
        has || (txt(&cfg["socialV2"]["memory"]["dbPath"]).trim().is_empty()
            && cfg["socialV2"]["memory"]["ingest"] != true),
        "指定的记忆库缺失，未切换"
    );
    let before = db_stamp(&mem)?;
    fs::create_dir_all(parent)?;
    ensure!(
        !parent.canonicalize()?.starts_with(src.canonicalize()?)
            && !parent.canonicalize()?.starts_with(bundle.canonicalize()?),
        "迁移目录不可在原项目或运行包内"
    );
    let folder = parent.join(format!("profile-{}-{}", now(), std::process::id()));
    fs::create_dir(&folder)?;
    let dst = folder.join("qq-bridge");
    fs::create_dir(&dst)?;
    copy(&desktop, &folder.join("desktop.before.json"))?;
    copy(&src.join("config.json"), &folder.join("bridge.before.json"))?;
    let mut files = 0;
    let mut databases = 0;
    let mut tables = BTreeMap::new();
    let mut extras = json!({});
    let initial = index(src, true)?;
    let mut mapped = None;
    let mut growth_dst = None;
    for rel in initial.keys() {
        let from = src.join(rel);
        let to = dst.join(rel);
        if from.is_dir() {
            fs::create_dir_all(&to)?;
            continue;
        }
        if rel == Path::new("config.json") || sidecar(&from)? {
            continue;
        }
        if sql_file(&from)? {
            let data = snapshot(&from, &to)?;
            if rel == Path::new("state/diary.db") {
                if let Some(n) = data.get("diary_entries").or_else(|| data.get("diary")) {
                    extras["diary"] = json!(n);
                }
            }
            if Some(from.as_path()) == growth.as_deref() {
                for k in ["traits", "relationships"] {
                    if let Some(n) = data.get(k) {
                        extras[k] = json!(n);
                    }
                }
            }
            if let Some(g) = &growth {
                if from.canonicalize()? == g.canonicalize()? {
                    growth_dst = Some(to.clone())
                }
            }
            if has && from.canonicalize()? == mem.canonicalize()? {
                tables = data;
                mapped = Some(to.clone())
            }
            databases += 1;
        } else {
            copy(&from, &to)?
        }
        files += 1;
    }
    // Use the shipped code and dependencies. Never overwrite a user file with a template.
    for rel in index(bundle, false)?.keys() {
        let from = bundle.join(rel);
        let to = dst.join(rel);
        if from.is_dir() {
            fs::create_dir_all(&to)?;
            continue;
        }
        if to.try_exists()? {
            continue;
        }
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)?
        }
        fs::copy(&from, &to)?;
    }
    if has && mapped.is_none() {
        let database = folder.join("original-memory.sqlite");
        tables = snapshot(&mem, &database)?;
        databases += 1;
        mapped = Some(database)
    }
    rebase(&mut cfg, src, &dst);
    if let Some(g) = &growth {
        if has && mem.canonicalize()? == g.canonicalize()? {
            growth_dst = mapped.clone();
        }
        if growth_dst.is_none() {
            let copy = folder.join("original-growth.sqlite");
            let growth_counts = snapshot(g, &copy)?;
            for k in ["traits", "relationships"] {
                if let Some(n) = growth_counts.get(k) {
                    extras[k] = json!(n);
                }
            }
            growth_dst = Some(copy);
            databases += 1;
        }
        let target = growth_dst.as_ref().context("未能核对成长库")?;
        if dst.join(txt(&cfg["socialV2"]["growth"]["dbPath"])) != *target {
            cfg["socialV2"]["growth"]["dbPath"] = json!(target);
        }
        ensure!(
            dst.join(txt(&cfg["socialV2"]["growth"]["dbPath"]))
                .canonicalize()?
                == target.canonicalize()?,
            "成长库路径异常"
        );
    }
    if let Some(ref file) = mapped {
        ensure!(
            tables.contains_key("messages")
                || tables.contains_key("facts")
                || tables.contains_key("events"),
            "无法识别原记忆库，未切换"
        );
        let original_path = txt(&cfg["socialV2"]["memory"]["dbPath"]);
        if dst.join(if original_path.is_empty() {
            "state/memory.db"
        } else {
            original_path
        }) != *file
        {
            cfg["socialV2"]["memory"]["dbPath"] = json!(file);
        }
    }
    config::save(&dst.join("config.json"), &cfg)?;
    ensure!(
        config::read(dst.join("config.json"))? == cfg,
        "配置校验失败"
    );
    let mut redirected = 0;
    if let Some(db) = mapped {
        redirected = retarget(&dst, &mem, &db)?;
        ensure!(
            db::location(&dst).canonicalize()? == db.canonicalize()?,
            "新项目指向了错误的记忆库"
        )
    }
    upgrade::guard(&dst)?;
    ensure!(
        dst.join("src/bridge.js").is_file() && dst.join("scripts/start-bridge.mjs").is_file(),
        "随包桥接运行文件不完整"
    );
    let mut report = json!({"original":src,"destination":dst,"files":files,"databases":databases,"retryRows":redirected,"messages":tables.get("messages"),"facts":tables.get("facts"),"events":tables.get("events"),"candidates":tables.get("memory_candidates")});
    report["roles"] = json!(initial
        .keys()
        .filter(|p| p.starts_with("roles") && dst.join(p).is_file())
        .count());
    report["settings"] = json!(cfg.as_object().map_or(0, |obj| obj.len()));
    for k in ["persons", "traits", "relationships", "diary"] {
        if let Some(n) = extras.get(k) {
            report[k] = n.clone();
        } else if let Some(n) = tables.get(k) {
            report[k] = json!(n);
        }
    }
    config::save(&folder.join("verified.json"), &report)?;
    ensure!(
        stable(index(src, true)?) == stable(initial)
            && db_stamp(&mem)? == before
            && growth.as_deref().map(db_stamp).transpose()? == growth_before
            && fs::read(src.join("config.json"))? == bridge_bytes
            && fs::read(&desktop)? == original
            && hash(&src.join("config.json"))? == hash(&folder.join("bridge.before.json"))?,
        "原数据在迁移期间发生变化，未切换"
    );
    verify()?;
    ensure!(
        check(src)? == original_lock,
        "迁移期间桥接锁发生变化，未切换项目"
    );
    ensure!(fs::read(&desktop)? == original, "桌面设置已变化，未切换");
    next["profileMigrationV1"] = json!(true);
    next["repoRoot"] = json!(dst);
    // Preserve settings verbatim. Project selection is independent of retired launch flags.
    next["migrationOrigin"] = json!(src);
    config::save(&desktop, &next)?;
    Ok(report)
}
pub fn apply(home: &Path, expected: &str, undo: bool) -> Result<Value> {
    let _lease = lease(home)?;
    ensure!(
        service::watchdog_available(),
        "请先停用旧桥接的自动拉起任务，并退出旧管理器"
    );
    let parent = PathBuf::from(env::var_os("LOCALAPPDATA").context("缺少本机应用数据目录")?)
        .join("DafiyuProfiles");
    run(
        home,
        expected,
        undo,
        &parent,
        &resources().join("qq-bridge"),
    )
}
fn run(home: &Path, expected: &str, undo: bool, parent: &Path, bundle: &Path) -> Result<Value> {
    let file = home.join("config/config.json");
    let mut raw = config::read(&file)?;
    ensure!(txt(&raw["repoRoot"]) == expected, "配置已变化，请刷新");
    if undo {
        let current = PathBuf::from(expected);
        let folder = current.parent().context("路径无效")?;
        ensure!(
            folder.parent() == Some(parent)
                && current.file_name() == Some(std::ffi::OsStr::new("qq-bridge")),
            "当前项目没有可用的迁移记录"
        );
        let verified = config::read(folder.join("verified.json"))?;
        let saved = config::read(folder.join("desktop.before.json"))?;
        ensure!(
            verified["destination"] == expected
                && verified["original"] == saved["repoRoot"]
                && raw["migrationOrigin"] == saved["repoRoot"],
            "无法核对原项目"
        );
        let original = Path::new(txt(&saved["repoRoot"]));
        check(&current)?;
        check(original)?;
        upgrade::guard(original)?;
        copy(&file, &folder.join(format!("before-return-{}.json", now())))?;
        for k in ["repoRoot", "residentTools", "embeddedHarness", "migrationOrigin"] {
            if let Some(v) = saved.get(k) {
                raw[k] = v.clone()
            } else {
                raw.as_object_mut().unwrap().remove(k);
            }
        }
        raw["profileMigrationV1"] = json!(true);
        config::save(&file, &raw)?;
        return Ok(json!({"destination":original,"kept":current}));
    }
    ensure!(
        !raw["migrationOrigin"].is_string(),
        "当前项目已迁移，不能重复复制"
    );
    migrate(home, bundle, parent)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn exited_pid() -> String {
        use std::os::windows::process::CommandExt;
        let mut child = std::process::Command::new(env::current_exe().unwrap())
            .arg("--list")
            .stdout(std::process::Stdio::null())
            .creation_flags(0x08000000)
            .spawn()
            .unwrap();
        let pid = child.id().to_string();
        assert!(child.wait().unwrap().success());
        drop(child);
        pid
    }

    #[test]
    fn migration_lock_requires_confirmed_exit_and_idle_ports() {
        let repo = env::temp_dir().join(format!(
            "df-lock-{}",
            windows::core::GUID::new().unwrap().to_u128()
        ));
        fs::create_dir_all(repo.join("state")).unwrap();
        let lock = repo.join("state/bridge.lock");
        assert_eq!(inspect_lock(&repo).unwrap(), None);
        for value in [
            "",
            "0",
            "01",
            "123\n",
            "+123",
            "4294967296",
            "12345678901",
            "unknown",
        ] {
            fs::write(&lock, value).unwrap();
            assert!(inspect_lock(&repo).is_err());
            assert_eq!(fs::read_to_string(&lock).unwrap(), value);
        }
        fs::write(&lock, std::process::id().to_string()).unwrap();
        assert!(inspect_lock(&repo)
            .unwrap_err()
            .to_string()
            .contains("仍存在"));
        let pid = exited_pid();
        fs::write(&lock, &pid).unwrap();
        assert_eq!(inspect_lock(&repo).unwrap().unwrap().pid.to_string(), pid);
        let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = socket.local_addr().unwrap().port();
        for settings in [
            json!({"consolePort":port}),
            json!({"consolePort":61281,"dsh":{"baseUrl":format!("http://127.0.0.1:{port}")}}),
        ] {
            config::save(&repo.join("config.json"), &settings).unwrap();
            assert!(check(&repo)
                .unwrap_err()
                .to_string()
                .contains(&port.to_string()));
        }
        assert_eq!(fs::read_to_string(&lock).unwrap(), pid);
        fs::remove_dir_all(&repo).unwrap();
    }
    #[test]
    fn skip_non_legacy() {
        let home = env::temp_dir().join(format!(
            "df-probe-{}",
            windows::core::GUID::new().unwrap().to_u128()
        ));
        fs::create_dir_all(home.join("config")).unwrap();
        let cfg = home.join("config/config.json");
        let pkg = home.join("package.json");
        let check = || {
            assert!(
                automatically(&home, &home, &home, || panic!("should never start copy"))
                    .unwrap()
                    .is_null()
            )
        };
        check();
        config::save(&cfg, &json!({"schemaVersion":1})).unwrap();
        check();
        let mut d = json!({"schemaVersion":1,"repoRoot":home,"snowlumaRoot":home,"controlEnabled":true,"managerAutostart":false});
        config::save(&cfg, &d).unwrap();
        config::save(
            &pkg,
            &json!({"name":"qq-bridge","version":"0.2.0-r4-custom.10"}),
        )
        .unwrap();
        check();
        config::save(&pkg, &json!({"name":"qq-bridge","version":"0.2.0-r4"})).unwrap();
        d["profileMigrationV1"] = json!(true);
        config::save(&cfg, &d).unwrap();
        check();
        d.as_object_mut().unwrap().remove("profileMigrationV1");
        config::save(&cfg, &d).unwrap();
        assert!(legacy_profile(&home).is_err());
        config::save(&home.join("config/pre-rust-v2.bak"), &d).unwrap();
        check();
    }
    #[test]
    fn migrate_profiles() {
        crate::upgrade::tests::historical_profiles();
        let Some(root) = env::var_os("DF_V1_FIXTURES") else {
            return;
        };
        let base = PathBuf::from(root);
        let bundle = PathBuf::from(env::var_os("DF_TEST_BUILD").unwrap_or_else(|| "stage".into()))
            .join("resources/qq-bridge");
        let mut count = 0;
        for e in fs::read_dir(&base).unwrap() {
            let home = e.unwrap().path();
            let old = home.join("旧机器人");
            let cfg = home.join("config/config.json");
            let mut data = config::read(&cfg).unwrap();
            data["future"] = json!({"preserve":true});
            // Conflicting historic selections must neither block migration nor change its data.
            if count % 4 != 0 {
                data["nativeText"] = json!(count % 4 == 1 || count % 4 == 3);
                data["nativeFull"] = json!(count % 4 == 2 || count % 4 == 3);
                data["nativeResident"] = json!(count % 4 == 3);
                data["residentTools"] = json!(count % 2 == 1);
            }
            config::save(&cfg, &data).unwrap();
            let file = old.join("config.json");
            let mut settings = config::read(&file).unwrap();
            let internal = count % 4 >= 2;
            if internal {
                fs::create_dir_all(old.join("state")).unwrap();
                snapshot(&db::location(&old), &old.join("state/memory.db")).unwrap();
                settings["socialV2"]["memory"]
                    .as_object_mut()
                    .unwrap()
                    .remove("dbPath");
                config::save(&file, &settings).unwrap();
            }
            let separate = count % 2 == 0;
            let g = if separate {
                home.join("独立库/growth.sqlite")
            } else {
                db::location(&old)
            };
            let growth_db = Connection::open(&g).unwrap();
            growth_db.execute_batch("CREATE TABLE growth_probe(value TEXT); INSERT INTO growth_probe VALUES('preserved');").unwrap();
            growth_db
                .execute_batch("CREATE TABLE IF NOT EXISTS relationships(id INTEGER);")
                .unwrap();
            drop(growth_db);
            settings["socialV2"]["growth"] = json!({"dbPath":g,"enabled":true});
            settings["allow"] = json!({"groups":[1111]});
            settings["socialV2"]["fastPath"] = json!({"model":"fixture","enabled":true});
            settings["socialV2"]["memory"]["observeOnly"] = json!(true);
            config::save(&file, &settings).unwrap();
            fs::create_dir_all(old.join("roles")).unwrap();
            fs::create_dir_all(old.join("state")).unwrap();
            fs::write(old.join("roles/原角色.md"), "原角色").unwrap();
            fs::create_dir_all(old.join("assets/子目录")).unwrap();
            fs::write(old.join("assets/子目录/附件.bin"), [0, 1, 2, 255]).unwrap();
            fs::write(old.join("state/sessions.json"), br#"{"session":"history"}"#).unwrap();
            fs::write(
                old.join("state/current-role.json"),
                r#"{"role":"原角色","mode":"active"}"#,
            )
            .unwrap();
            fs::write(old.join("state/social-v2.json"), r#"{"paused":true}"#).unwrap();
            let diary = Connection::open(old.join("state/diary.db")).unwrap();
            diary.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE diary(id INTEGER);INSERT INTO diary VALUES(42)").unwrap();
            let retries = Connection::open(old.join("state/memory-pending.sqlite")).unwrap();
            retries
                .execute_batch("CREATE TABLE retry(target TEXT,mid TEXT,payload TEXT);")
                .unwrap();
            retries
                .execute(
                    "INSERT INTO retry VALUES(?,'99','preserved')",
                    [db::location(&old).to_string_lossy().as_ref()],
                )
                .unwrap();
            drop(retries);
            let original = fs::read(&file).unwrap();
            let manager = fs::read(&cfg).unwrap();
            let mut broken = settings.clone();
            broken["socialV2"]["memory"]["dbPath"] = json!(home.join("missing/history.db"));
            config::save(&file, &broken).unwrap();
            assert!(automatically(&home, &home.join("profiles"), &bundle, || true).is_err());
            assert_eq!(fs::read(&cfg).unwrap(), manager);
            config::save(&file, &settings).unwrap();
            fs::write(old.join("state/bridge.lock"), "test").unwrap();
            assert!(automatically(&home, &home.join("profiles"), &bundle, || true).is_err());
            assert_eq!(fs::read(&cfg).unwrap(), manager);
            let lock = old.join("state/bridge.lock");
            fs::write(&lock, std::process::id().to_string()).unwrap();
            assert!(automatically(&home, &home.join("profiles"), &bundle, || true).is_err());
            assert_eq!(fs::read(&cfg).unwrap(), manager);
            fs::remove_file(&lock).unwrap();
            let stale = if count % 2 == 0 {
                // The short lock test covers a real exited process. Avoid PID reuse
                // between successive checks during the longer copy fixtures.
                Some("2147483644".to_owned())
            } else {
                None
            };
            if let Some(pid) = &stale {
                if count == 0 {
                    let passes = std::cell::Cell::new(0);
                    let changed =
                        migrate_checked(&home, &bundle, &home.join("changed-lock"), || {
                            passes.set(passes.get() + 1);
                            if passes.get() == 2 {
                                fs::write(&lock, pid)?;
                            }
                            Ok(())
                        });
                    assert!(changed.unwrap_err().to_string().contains("桥接锁发生变化"));
                    assert_eq!(fs::read(&cfg).unwrap(), manager);
                }
                fs::write(&lock, pid).unwrap();
            }
            let parent = home.join("profiles");
            if count == 0 {
                // Fault at the final switch. A complete copy must not make it active.
                let passes = std::cell::Cell::new(0);
                let failed = migrate_checked(&home, &bundle, &home.join("interrupted"), || {
                    passes.set(passes.get() + 1);
                    ensure!(passes.get() < 2, "simulated write interruption");
                    Ok(())
                });
                assert!(failed
                    .unwrap_err()
                    .to_string()
                    .contains("simulated write interruption"));
                assert_eq!(passes.get(), 2);
                assert_eq!(fs::read(&cfg).unwrap(), manager);
                assert_eq!(fs::read(&file).unwrap(), original);
                let blocked = home.join("not-a-directory");
                fs::write(&blocked, b"fixture").unwrap();
                assert!(migrate_checked(&home, &bundle, &blocked, || Ok(())).is_err());
                assert_eq!(fs::read(&cfg).unwrap(), manager);
            }
            let released = || true;
            let locked = lease(&home).unwrap();
            assert!(automatically(&home, &parent, &bundle, released).is_err());
            drop(locked);
            assert!(automatically(&home, &parent, &bundle, || false).is_err());
            assert_eq!(fs::read(&cfg).unwrap(), manager);
            let status = automatically(&home, &parent, &bundle, released).unwrap();
            assert_eq!(status["state"], "copied");
            let folder = PathBuf::from(txt(&status["destination"]));
            let out = config::read(folder.parent().unwrap().join("verified.json")).unwrap();
            assert!(
                automatically(&home, &parent, &bundle, || panic!("already migrated"))
                    .unwrap()
                    .is_null()
            );
            assert_eq!(fs::read_dir(&parent).unwrap().count(), 1);
            let new = PathBuf::from(txt(&out["destination"]));
            assert!(!new.join("state/bridge.lock").exists());
            assert_eq!(fs::read_to_string(&lock).ok(), stale);
            assert_eq!(out["messages"], 1);
            assert_eq!(status["verified"]["messages"], 1);
            assert_eq!(status["verified"]["roles"], 1);
            assert_eq!(status["verified"]["diary"], 1);
            assert_eq!(status["verified"]["relationships"], 0);
            assert_eq!(summary(&config::read(&cfg).unwrap()), status["verified"]);
            assert!(status["verified"].get("original").is_none());
            assert!(run(&home, new.to_str().unwrap(), false, &parent, &bundle).is_err());
            assert_eq!(
                fs::read(new.join("assets/子目录/附件.bin")).unwrap(),
                [0, 1, 2, 255]
            );
            assert_eq!(
                config::read(new.join("state/sessions.json")).unwrap()["session"],
                "history"
            );
            assert_eq!(
                config::read(new.join("state/current-role.json")).unwrap()["role"],
                "原角色"
            );
            assert_eq!(out["databases"], if separate { 4 } else { 3 });
            assert_eq!(out["retryRows"], 1);
            for dir in [&new, &old] {
                let retries = db::open(&dir.join("state/memory-pending.sqlite")).unwrap();
                let value = retries
                    .query_row(
                        "SELECT target FROM retry WHERE mid='99' AND payload='preserved'",
                        [],
                        |r| r.get::<_, String>(0),
                    )
                    .unwrap();
                assert_eq!(PathBuf::from(value), db::location(dir));
            }
            assert_eq!(
                config::read(new.join("config.json")).unwrap()["allow"],
                settings["allow"]
            );
            assert_eq!(
                fs::read_to_string(new.join("roles/原角色.md")).unwrap(),
                "原角色"
            );
            assert_eq!(
                config::read(new.join("state/social-v2.json")).unwrap()["paused"],
                true
            );
            assert_eq!(
                db::open(&new.join("state/diary.db"))
                    .unwrap()
                    .query_row("SELECT id FROM diary", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                42
            );
            let changed = config::read(&cfg).unwrap();
            assert_eq!(changed["repoRoot"], json!(new));
            let visible = config::settings(&home, false);
            for key in ["nativeText", "nativeResident", "nativeFull"] {
                assert!(visible.get(key).is_none());
            }
            assert_eq!(visible["residentTools"], data["residentTools"] == true);
            for (k, v) in data.as_object().unwrap() {
                if k != "repoRoot" {
                    assert_eq!(&changed[k], v)
                }
            }
            let mut copy = config::read(new.join("config.json")).unwrap();
            if internal {
                assert!(copy["socialV2"]["memory"].get("dbPath").is_none());
            } else {
                copy["socialV2"]["memory"]["dbPath"] =
                    settings["socialV2"]["memory"]["dbPath"].clone();
            }
            let target = PathBuf::from(txt(&copy["socialV2"]["growth"]["dbPath"]));
            assert_ne!(target, g);
            assert_eq!(target == db::location(&new), !separate);
            assert_eq!(
                db::open(&target)
                    .unwrap()
                    .query_row("SELECT value FROM growth_probe", [], |r| r
                        .get::<_, String>(0))
                    .unwrap(),
                "preserved"
            );
            copy["socialV2"]["growth"]["dbPath"] = json!(g);
            assert_eq!(copy, settings);
            assert_eq!(fs::read(&file).unwrap(), original);
            assert_ne!(db::location(&old), db::location(&new));
            let m = db::open(&db::location(&new)).unwrap();
            assert_eq!(
                m.query_row("SELECT text FROM messages", [], |r| r.get::<_, String>(0))
                    .unwrap(),
                "fixture"
            );

            let parent = home.join("profiles");
            assert!(run(&home, "outdated", true, &parent, &bundle).is_err());
            let extra = new.join("state/after-copy.txt");
            fs::write(&extra, b"keep").unwrap();
            let restored = run(&home, new.to_str().unwrap(), true, &parent, &bundle).unwrap();
            assert_eq!(restored["destination"], json!(old));
            data["profileMigrationV1"] = json!(true);
            assert_eq!(config::read(&cfg).unwrap(), data);
            assert!(automatically(&home, &parent, &bundle, || panic!(
                "manual return must stay put"
            ))
            .unwrap()
            .is_null());
            assert_eq!(fs::read(&extra).unwrap(), b"keep");
            assert_eq!(fs::read(&file).unwrap(), original);
            count += 1
        }
        assert!(count >= 16);
    }
}
