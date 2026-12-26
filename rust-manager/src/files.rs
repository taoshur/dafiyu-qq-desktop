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
            list.push(json!({"name":name,"dir":dir,"root":root,"size":size,"mtimeMs":meta(&dir)["mtimeMs"],"desktop":m.is_some(),"manifest":m.map(|v|json!({"createdAt":v["createdAt"],"files":v["files"].as_array().map(Vec::len).unwrap_or_default(),"sqlite":v["sqlite"]}))}));
        }
    }
    list.sort_by_key(|v| std::cmp::Reverse(v["mtimeMs"].as_u64()));
    list.truncate(50);
    json!(list)
}
fn integrity(file: &Path) -> Result<Value> {
    let db = db::open(file)?;
    let check: String = db.query_row("PRAGMA integrity_check(1)", [], |r| r.get(0))?;
    ensure!(check == "ok", "数据库完整性检查失败");
    let mut counts = json!({});
    for (k, t) in [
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
        for (src, name) in [
            (db::location(repo), "memory.db"),
            (repo.join("state/diary.db"), "diary.db"),
            (
                repo.join("state/text-engine.sqlite"),
                "state/text-engine.sqlite",
            ),
            (
                repo.join("state/memory-pending.sqlite"),
                "state/memory-pending.sqlite",
            ),
        ] {
            if !src.is_file() {
                continue;
            }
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
            &json!({"version":1,"createdAt":date,"appVersion":VERSION,"repoRoot":repo,"method":"desktop-backup","files":files,"sqlite":sql}),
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
    let src = child(&dir, "memory.db")?;
    let dst = ctx.home.join("state/restore-drill.db");
    let tmp = dst.with_extension(format!("{}.tmp", now()));
    fs::copy(&src, &tmp)?;
    ensure!(hash(&src)? == hash(&tmp)?, "恢复演练校验失败");
    fs::rename(tmp, &dst)?;
    let db = db::open(&dst)?;
    let mut counts = json!({});
    let integrity: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    for t in ["facts", "events", "messages", "traits"] {
        counts[t] = json!(db
            .query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r
                .get::<_, i64>(0))
            .ok());
    }
    Ok(
        json!({"ok":integrity=="ok","integrity":integrity,"counts":counts,"source":src,"target":dst}),
    )
}
