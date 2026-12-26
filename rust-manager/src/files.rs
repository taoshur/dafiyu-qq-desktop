use super::*;
use regex::Regex;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    sync::LazyLock,
};

pub fn meta(f: &Path) -> Value {
    match f.metadata() {
        Ok(m) => {
            json!({"exists":true,"size":m.len(),"mtimeMs":m.modified().ok().and_then(|d|d.duration_since(std::time::UNIX_EPOCH).ok()).map(|t|t.as_millis()).unwrap_or_default()})
        }
        Err(_) => json!({"exists":false,"size":0,"mtimeMs":0}),
    }
}
pub fn redact(text: &str) -> String {
    static SECRET: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)(token|password|secret|authorization|cookie|api[_-]?key|console[_-]?key)["']?\s*[=:]\s*.*|Bearer\s+\S+|sk-[a-z0-9_-]{8,}"#).unwrap()
    });
    SECRET.replace_all(text, "$1<redacted>").into_owned()
}
pub fn tail(path: &Path, limit: u64) -> Result<(String, bool)> {
    let mut f = File::open(path)?;
    let start = f.metadata()?.len().saturating_sub(limit);
    f.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::new();
    f.take(limit).read_to_end(&mut buf)?;
    let offset = if start > 0 {
        buf.iter()
            .position(|&c| c == b'\n')
            .map(|n| n + 1)
            .unwrap_or(buf.len())
    } else {
        0
    };
    Ok((
        String::from_utf8_lossy(&buf[offset..]).into_owned(),
        start > 0,
    ))
}
pub fn logs(repo: &Path, sl: &Path, ch: &str, p: &Value) -> Result<Value> {
    static SNOW: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^snowluma-\d{4}-\d{2}-\d{2}\.log$").unwrap());
    let state = repo.join("state");
    let mut items = vec![];
    for (id, label, name) in [
        ("bridge", "桥接", "bridge.log"),
        ("activity", "QQ 活动", "qq-activity.log"),
        ("watchdog", "看门狗", "watchdog.log"),
        ("growth", "成长报告", "growth-report.log"),
        ("snowluma", "SnowLuma", "snowluma.log"),
    ] {
        if ch == "logs:tail" && p["source"] != id {
            continue;
        }
        let f = if id == "snowluma" {
            let dir = sl.join("logs");
            fs::read_dir(&dir)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|e| SNOW.is_match(&e.file_name().to_string_lossy()))
                .map(|e| e.path())
                .max()
                .unwrap_or(dir.join(name))
        } else {
            state.join(name)
        };
        let mut entry = meta(&f);
        entry["label"] = json!(label);
        entry["file"] = json!(f);
        if ch == "logs:tail" {
            let n = p["lines"].as_u64().unwrap_or_default() as usize;
            ensure!((1..=500).contains(&n), "行数必须是 1–500");
            let previous = &p["previous"];
            if previous["file"] == entry["file"]
                && previous["size"] == entry["size"]
                && previous["exists"] == entry["exists"]
                && previous["mtimeMs"] == entry["mtimeMs"]
                && previous["limit"] == n
                && entry["mtimeMs"] != 0
            {
                return Ok(json!({"unchanged":true}));
            }
            entry["limit"] = json!(n);
            let (s, cut) = if f.is_file() {
                tail(&f, 262144)?
            } else {
                Default::default()
            };
            let mut rev = s.lines().rev();
            let mut lines: Vec<_> = rev.by_ref().take(n).map(redact).collect();
            lines.reverse();
            entry["source"] = json!(id);
            entry["truncated"] = json!(cut || rev.next().is_some());
            entry["lines"] = json!(lines);
            return Ok(entry);
        }
        entry["id"] = json!(id);
        items.push(entry);
    }
    ensure!(ch == "logs:list", "未知日志来源");
    Ok(Value::Array(items))
}
#[path = "export.rs"]
mod export;
fn hash(file: &Path) -> Result<String> {
    let mut hasher = Sha256::new();
    std::io::copy(&mut File::open(file)?, &mut hasher)?;
    Ok(format!("{:x}", hasher.finalize()))
}
fn walk(dir: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    use std::os::windows::fs::MetadataExt;
    if dir.symlink_metadata()?.file_attributes() & 0x400 != 0 {
        return Ok(());
    }
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        let m = path.symlink_metadata()?;
        if m.file_attributes() & 0x400 != 0 {
            continue;
        }
        if m.is_dir() {
            walk(&path, out)?;
        } else if m.is_file() {
            out.push(path);
        }
    }
    Ok(())
}
fn roots(repo: &Path) -> [PathBuf; 2] {
    [repo.join("backups"), PathBuf::from(r"D:\qq-bridge-backups")]
}
fn list(repo: &Path) -> Value {
    let mut list = vec![];
    for root in roots(repo) {
        for e in fs::read_dir(&root).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let dir = e.path();
            if name.starts_with('.') || !e.file_type().is_ok_and(|ty| ty.is_dir()) {
                continue;
            }
            let m = config::read(dir.join("manifest.json")).ok();
            let mut files = vec![];
            let _ = walk(&dir, &mut files);
            let size: u64 = files
                .iter()
                .filter_map(|f| f.metadata().ok())
                .map(|m| m.len())
                .sum();
            list.push(json!({"name":name,"dir":dir,"root":root,"size":size,"mtimeMs":meta(&dir)["mtimeMs"],"desktop":m.is_some(),"manifest":m.map(|v|json!({"createdAt":v["createdAt"],"files":v["files"].as_array().map(Vec::len).unwrap_or_default(),"sqlite":v["sqlite"],"databases":v["databases"]}))}));
        }
    }
    list.sort_by_key(|v| std::cmp::Reverse(v["mtimeMs"].as_u64()));
    list.truncate(50);
    json!(list)
}
const SNAPSHOTS: [&str; 5] = [
    "memory.db",
    "growth.db",
    "diary.db",
    "state/text-engine.sqlite",
    "state/memory-pending.sqlite",
];
fn sources(repo: &Path) -> Vec<(PathBuf, &'static str)> {
    let main = db::location(repo);
    let growth = repo.join(txt(&config::summary(repo)["paths"]["growthDb"]));
    let mut result = vec![(main.clone(), SNAPSHOTS[0])];
    if growth != main
        && !main
            .canonicalize()
            .is_ok_and(|p| growth.canonicalize().ok() == Some(p))
    {
        result.push((growth, SNAPSHOTS[1]));
    }
    for name in &SNAPSHOTS[2..] {
        result.push((
            repo.join(if *name == "diary.db" {
                "state/diary.db"
            } else {
                name
            }),
            *name,
        ))
    }
    result
}
fn descriptor(repo: &Path, path: &Path, name: &str) -> Value {
    let external = match (path.canonicalize(), repo.canonicalize()) {
        (Ok(a), Ok(b)) => !a.starts_with(b),
        _ => !path.starts_with(repo),
    };
    json!({"name":name,"path":path,"external":external,"exists":path.is_file()})
}
pub fn coverage(repo: &Path) -> Value {
    let mut items = sources(repo)
        .into_iter()
        .map(|(p, n)| descriptor(repo, &p, n))
        .collect::<Vec<_>>();
    for name in ["config.json", "state/sessions.json", "state/social-v2.json"] {
        items.push(descriptor(repo, &repo.join(name), name));
    }
    let rows = list(repo);
    let recent = rows.as_array().and_then(|a| {
        a.iter()
            .find(|r| r["desktop"] == true && Path::new(txt(&r["root"])) == repo.join("backups"))
    });
    json!({"repo":repo,"items":items,"recent":recent})
}
// File SHA-256 covers every byte. Also report record totals, highest key and last timestamp per user table.
fn inventory(file: &Path) -> Result<Value> {
    let db = db::open(file)?;
    let mut tables = json!({});
    let mut q=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%'")?;
    for name in q.query_map([], |r| r.get::<_, String>(0))? {
        let name = name?;
        let mut cols = db.prepare("SELECT name,pk FROM pragma_table_info(?1)")?;
        let mut keys = vec![];
        let mut times = vec![];
        let quote = |x: &str| format!("\"{}\"", x.replace('"', "\"\""));
        for row in cols.query_map([&name], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })? {
            let (key, pk) = row?;
            if pk > 0 {
                keys.push(quote(&key))
            }
            if matches!(
                key.as_str(),
                "created_at" | "updated_at" | "happened_at" | "timestamp" | "ts" | "at"
            ) {
                times.push(quote(&key))
            }
        }
        let mut item = json!({"rows":db.query_row(&format!("SELECT count(*) FROM {}",quote(&name)),[],|r|r.get::<_,i64>(0))?});
        for (label, columns) in [("keys", keys), ("latest", times)] {
            for col in columns {
                let sql = format!("SELECT CAST(max({col}) AS TEXT) FROM {}", quote(&name));
                let val: Option<String> = db.query_row(&sql, [], |r| r.get(0))?;
                // Primary keys can contain account names. Compare digests only.
                item[label][&col] = if label == "keys" {
                    json!(val.map(|v| format!("{:x}", Sha256::digest(v.as_bytes()))))
                } else {
                    json!(val)
                };
            }
        }
        tables[&name] = item;
    }
    Ok(tables)
}
fn drill(home: &Path, dir: &Path, manifest: &Value) -> Result<Value> {
    let tmp = home
        .join("state")
        .join(format!("drill-{}-{}", std::process::id(), now()));
    fs::create_dir_all(tmp.parent().context("无效目录")?)?;
    fs::create_dir(&tmp)?;
    let result = (|| -> Result<Value> {
        let mut checked = vec![];
        let mut main = json!({});
        for name in SNAPSHOTS {
            let Some(entry) = manifest["files"]
                .as_array()
                .and_then(|v| v.iter().find(|v| v["path"] == name))
            else {
                continue;
            };
            let src = child(dir, name)?;
            let dst = tmp.join(name);
            fs::create_dir_all(dst.parent().context("无效快照目录")?)?;
            fs::copy(&src, &dst)?;
            ensure!(
                hash(&dst)? == entry["sha256"],
                "恢复演练文件校验失败 {name}"
            );
            let counts = integrity(&dst)?;
            ensure!(
                inventory(&src)? == inventory(&dst)?,
                "主键、数量或时间核对失败 {name}"
            );
            if name == "memory.db" {
                main = counts
            }
            checked.push(name);
        }
        ensure!(!checked.is_empty(), "该备份没有数据库快照");
        Ok(json!({"ok":true,"integrity":"ok","counts":main,"checked":checked}))
    })();
    fs::remove_dir_all(tmp)?;
    result
}
fn integrity(file: &Path) -> Result<Value> {
    let db = db::open(file)?;
    let check: String = db.query_row("PRAGMA integrity_check(1)", [], |r| r.get(0))?;
    ensure!(check == "ok", "数据库完整性检查失败");
    let mut counts = json!({});
    for (k, t) in [
        ("facts", "facts"),
        ("events", "events"),
        ("messages", "messages"),
        ("pendingRows", "memory_candidates"),
        ("traits", "traits"),
        ("versions", "trait_versions"),
        ("evidence", "trait_evidence"),
        ("journal", "growth_journal"),
        ("candidates", "growth_candidates"),
    ] {
        counts[k] = json!(if db.table_exists(None, t)? {
            db.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| {
                r.get::<_, i64>(0)
            })?
        } else {
            0
        });
    }
    Ok(counts)
}
fn child(dir: &Path, rel: &str) -> Result<PathBuf> {
    ensure!(
        !rel.is_empty()
            && !rel.contains(':')
            && Path::new(rel)
                .components()
                .all(|c| matches!(c, std::path::Component::Normal(_))),
        "非法相对路径"
    );
    let file = dir.join(rel).canonicalize()?;
    ensure!(
        file.starts_with(dir.canonicalize()?) && file.is_file(),
        "路径越界"
    );
    Ok(file)
}
fn verify(dir: &Path) -> Result<Value> {
    let m = config::read(child(dir, "manifest.json")?)?;
    let files = m["files"].as_array().context("无效清单")?;
    let mut errors = vec![];
    let mut checked = 0;
    for item in files {
        let name = txt(&item["path"]);
        let result = (|| -> Result<()> {
            let f = child(dir, name)?;
            ensure!(
                item["size"] == f.metadata()?.len() && item["sha256"] == hash(&f)?,
                "大小或哈希不一致"
            );
            Ok(())
        })();
        match result {
            Ok(()) => checked += 1,
            Err(e) => errors.push(format!("{name}：{e}")),
        }
    }
    for name in SNAPSHOTS.into_iter().skip(1) {
        if files.iter().any(|f| f["path"] == name) {
            if let Err(error) = child(dir, name).and_then(|f| integrity(&f)) {
                errors.push(format!("{name} {error}"))
            }
        }
    }
    for item in m["databases"].as_array().into_iter().flatten() {
        if item["exists"] == true && !files.iter().any(|f| f["path"] == item["name"]) {
            errors.push(format!("缺少快照 {}", item["name"]))
        }
    }
    let mut counts = Value::Null;
    if !m["sqlite"].is_null() || dir.join("memory.db").exists() {
        match child(dir, "memory.db").and_then(|f| integrity(&f)) {
            Ok(c) => {
                counts = c;
                if let Some(expected) = m["sqlite"]["counts"].as_object() {
                    for (k, v) in expected {
                        if counts[k] != *v {
                            errors.push(format!("数据库 {k} 数量不一致"));
                        }
                    }
                }
            }
            Err(e) => errors.push(e.to_string()),
        }
    }
    Ok(
        json!({"ok":errors.is_empty(),"errors":errors,"checked":checked,"counts":counts,"integrity":!counts.is_null(),"createdAt":m["createdAt"],"manifest":m}),
    )
}
fn create(repo: &Path) -> Result<Value> {
    ensure!(repo.is_dir(), "项目目录不存在");
    let root = repo.join("backups");
    fs::create_dir_all(&root)?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S-%3f").to_string();
    let dir = root.join(format!("desktop-{stamp}"));
    let tmp = root.join(format!(".rs-{stamp}-{}", std::process::id()));
    fs::create_dir(&tmp)?;
    let result = (|| -> Result<Value> {
        let mut targets = vec![];
        for name in [
            "config.json",
            "state/social-v2.json",
            "state/stickers.json",
            "state/persons.json",
            "state/slang.json",
            "state/mode.json",
            "state/current-role.json",
            "state/sessions.json",
            "state/feedback.json",
            "state/memory-baseline.json",
        ] {
            if repo.join(name).is_file() {
                targets.push(repo.join(name));
            }
        }
        for name in ["roles", "state/agents", "state/shares", "state/slang-agent"] {
            if repo.join(name).is_dir() {
                walk(&repo.join(name), &mut targets)?;
            }
        }
        for src in targets {
            if src
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("log") || s.eq_ignore_ascii_case("tmp"))
            {
                continue;
            }
            let rel = src.strip_prefix(repo)?;
            let dst = tmp.join(rel);
            fs::create_dir_all(dst.parent().unwrap())?;
            fs::copy(child(repo, &rel.to_string_lossy())?, dst)?;
        }
        singing::backup(repo, &tmp)?;
        let mut sql = Value::Null;
        let mut databases = vec![];
        for (src, name) in sources(repo) {
            databases.push(descriptor(repo, &src, name));
            if !src.try_exists()? {
                continue;
            }
            ensure!(src.is_file(), "数据库路径无效 {name}");
            let db = rusqlite::Connection::open_with_flags(
                src,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )?;
            db.busy_timeout(Duration::from_secs(8))?;
            let out = tmp.join(name);
            fs::create_dir_all(out.parent().context("备份路径无效")?)?;
            db.execute("VACUUM INTO ?1", [out.to_string_lossy().as_ref()])?;
            let counts = integrity(&out)?;
            if name == "memory.db" {
                sql = json!({"method":"sqlite-vacuum-into","counts":counts,"integrity":true});
            }
        }
        let mut all = vec![];
        walk(&tmp, &mut all)?;
        all.sort();
        let mut size = 0;
        let mut files = vec![];
        for path in all {
            let len = path.metadata()?.len();
            size += len;
            files.push(json!({"path":path.strip_prefix(&tmp)?.to_string_lossy().replace('\\',"/"),"size":len,"sha256":hash(&path)?}));
        }
        ensure!(!files.is_empty(), "没有找到可备份的数据");
        let date = chrono::Utc::now().to_rfc3339();
        config::save(
            &tmp.join("manifest.json"),
            &json!({"version":2,"databases":databases,"createdAt":date,"appVersion":VERSION,"repoRoot":repo,"method":"desktop-backup","files":files,"sqlite":sql}),
        )?;
        fs::write(tmp.join("README.txt"),"含敏感配置，请妥善保管。数据库为 SQLite 一致性快照，曲库源文件和模型需单独保留。恢复前请停止服务并另行备份。")?;
        let checked = verify(&tmp)?;
        ensure!(checked["ok"] == true, "备份自检失败");
        fs::rename(&tmp, &dir)?;
        Ok(
            json!({"dir":dir,"createdAt":date,"files":files.len(),"sizeBytes":size,"sqlite":sql["counts"],"verify":checked}),
        )
    })();
    if result.is_err() && tmp.parent() == Some(root.as_path()) {
        let _ = fs::remove_dir_all(tmp);
    }
    result
}
pub fn backups(ctx: &Context, repo: &Path, ch: &str, p: &Value) -> Result<Value> {
    if ch == "backups:list" {
        return Ok(list(repo));
    }
    if ch == "backups:create" {
        return create(repo);
    }
    let dir = if ch == "backups:export-latest" {
        let rows = list(repo);
        let row = rows
            .as_array()
            .and_then(|a| a.iter().find(|v| v["desktop"] == true))
            .context("没有可导出的桌面备份，请先备份")?;
        PathBuf::from(txt(&row["dir"])).canonicalize()?
    } else {
        PathBuf::from(txt(&p["dir"])).canonicalize()?
    };
    ensure!(
        roots(repo).iter().any(|r| r
            .canonicalize()
            .is_ok_and(|b| dir.starts_with(&b) && dir != b)),
        "请选择备份目录"
    );
    let check = verify(&dir).unwrap_or_else(|e| json!({"ok":false,"errors":[e.to_string()]}));
    if ch == "backups:verify" {
        return Ok(check);
    }
    if matches!(ch, "backups:export" | "backups:export-latest") {
        ensure!(check["ok"] == true, "备份清单校验失败，无法导出");
        return export::save(&dir, &check["manifest"]);
    }
    ensure!(check["ok"] == true, "备份校验失败，拒绝恢复演练");
    drill(&ctx.home, &dir, &check["manifest"])
}
