//! No arbitrary paths or recursive removal. Only files generated
//! by our own writers may be considered. Recheck metadata before removal.
use super::*;
use std::{os::windows::fs::MetadataExt, time::SystemTime};
const DAY: u64 = 86400;
fn plain(path: &Path, dir: bool) -> bool {
    path.is_absolute()
        && path.ancestors().all(|part| {
            fs::symlink_metadata(part).is_ok_and(|m| {
                m.file_attributes() & (0x400 | 0x1000 | 0x40000 | 0x400000) == 0
                    && if part == path && !dir {
                        m.is_file()
                    } else {
                        m.is_dir()
                    }
            })
        })
}
fn old(p: &Path, days: u64) -> Option<(SystemTime, u64)> {
    if !plain(p, false) {
        return None;
    }
    let m = fs::symlink_metadata(p).ok()?;
    let stamp = m.modified().ok()?;
    (stamp.elapsed().ok()?.as_secs() >= days * DAY).then_some((stamp, m.len()))
}
fn suffix(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|c| c.is_ascii_hexdigit())
}
fn duplicate(path: &Path) -> bool {
    let Some((name, r)) = path
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.split_once(".json."))
    else {
        return false;
    };
    if !matches!(
        name,
        "social-v2" | "persons" | "native-post" | "resident-timers" | "stickers"
    ) || !r.strip_suffix(".tmp").is_some_and(suffix)
    {
        return false;
    }
    let live = path.with_file_name(format!("{name}.json"));
    if !plain(&live, false) {
        return false;
    }
    let Ok(size) = fs::metadata(path).map(|m| m.len()) else {
        return false;
    };
    size <= 8 * 1024 * 1024
        && fs::metadata(&live).is_ok_and(|m| m.len() == size)
        && fs::read(path).is_ok_and(|v| fs::read(live).is_ok_and(|w| w == v))
}
fn collect(home: &Path, repo: &Path, temp: &Path, remove: bool) -> Value {
    let mut files = [0u64; 3];
    let mut sizes = [0u64; 3];
    let mut cleaned = 0;
    let mut freed = 0;
    let mut consider = |p: &Path, category: usize, days: u64| {
        let Some(meta) = old(p, days) else { return };
        if category == 1 && !duplicate(p) {
            return;
        }
        files[category] += 1;
        sizes[category] += meta.1;
        if remove && old(p, days) == Some(meta) && fs::remove_file(p).is_ok() {
            cleaned += 1;
            freed += meta.1
        }
    };
    for name in ["rust-background.previous.log", "rust-compat.log.1"] {
        consider(&home.join("logs").join(name), 0, 30);
    }
    let state = repo.join("state");
    if plain(&state, true) {
        for entry in fs::read_dir(&state)
            .into_iter()
            .flatten()
            .flatten()
            .take(8192)
        {
            if entry.file_name().to_string_lossy().ends_with(".tmp") {
                consider(&entry.path(), 1, 7)
            }
        }
    }
    if plain(temp, true) {
        for entry in fs::read_dir(temp)
            .into_iter()
            .flatten()
            .flatten()
            .take(16384)
        {
            if !entry
                .file_name()
                .to_string_lossy()
                .strip_prefix("dafiyu-draw-")
                .is_some_and(suffix)
            {
                continue;
            }
            let d = entry.path();
            if !plain(&d, true) {
                continue;
            }
            let Ok(items) = fs::read_dir(&d) else {
                continue;
            };
            let paths = items
                .map(|e| e.map(|e| e.path()))
                .take(3)
                .collect::<std::io::Result<Vec<_>>>();
            let Ok(paths) = paths else { continue };
            if paths.is_empty()
                || paths.iter().any(|p| {
                    !matches!(
                        p.file_name().and_then(|v| v.to_str()),
                        Some("prompt.txt" | "drawing.png")
                    ) || old(p, 7).is_none()
                })
            {
                continue;
            }
            for p in paths {
                consider(&p, 2, 7)
            }
            if remove && plain(&d, true) {
                let _ = fs::remove_dir(&d);
            }
        }
    }
    json!({"files":files,"bytes":sizes,"cleaned":cleaned,"freed":freed})
}
// Read-only inventory runs only on demand, never on the periodic sweep.
// Traverse fixed local directories, skip cloud placeholders and junctions.
fn inventory_dir(root: &Path, exclude: &[&str], budget: &mut usize) -> Value {
    let mut stack = vec![root.to_owned()];
    let (mut bytes, mut count, mut partial) = (0u64, 0u64, false);
    if root.parent().is_none() || root.to_string_lossy().starts_with(r"\\") || !plain(root, true) {
        return Value::Null;
    }
    'scan: while let Some(path) = stack.pop() {
        if !plain(&path, true) {
            partial = true;
            continue;
        }
        let Ok(entries) = fs::read_dir(&path) else {
            partial = true;
            continue;
        };
        for entry in entries {
            if *budget == 0 {
                partial = true;
                break 'scan;
            }
            *budget -= 1;
            let Ok(entry) = entry else {
                partial = true;
                continue;
            };
            if path == root
                && exclude
                    .iter()
                    .any(|key| entry.file_name().eq_ignore_ascii_case(key))
            {
                continue;
            }
            let Ok(m) = entry.metadata() else {
                partial = true;
                continue;
            };
            if m.file_attributes() & (0x400 | 0x1000 | 0x40000 | 0x400000) != 0 {
                partial = true;
                continue;
            }
            if m.is_dir() {
                stack.push(entry.path());
            } else if m.is_file() {
                count += 1;
                bytes = bytes.saturating_add(m.len());
            }
        }
    }
    json!({"bytes":bytes,"count":count,"partial":partial})
}
fn inventory(home: &Path, repo: &Path, snow: &Path) -> Value {
    let mut left = 50000;
    let info =
        |path: &Path, skip: &[&str], remaining: &mut usize| inventory_dir(path, skip, remaining);
    let mut out = json!({});
    out["logs"] = info(&home.join("logs"), &[], &mut left);
    if plain(&repo.join("config.json"), false) {
        let state = repo.join("state");
        let cfg = config::load(repo.join("config.json"));
        let db = txt(&cfg["socialV2"]["memory"]["dbPath"]);
        let db = repo.join(if db.trim().is_empty() {
            "state/memory.db"
        } else {
            db
        });
        if !db.to_string_lossy().starts_with(r"\\") && plain(&db, false) {
            out["database"] = fs::metadata(db)
                .map(|m| json!({"bytes":m.len(),"count":1}))
                .unwrap_or_default();
        }
        out["state"] = info(&state, &["owner-songs", "friend-songs"], &mut left);
        out["shared"] = info(&repo.join("audio"), &[], &mut left);
        out["owner"] = info(&state.join("owner-songs"), &[], &mut left);
        out["friend"] = info(&state.join("friend-songs"), &[], &mut left);
        out["backups"] = info(&repo.join("backups"), &[], &mut left);
    }
    out["resources"] = info(&resources(), &[], &mut left);
    if snow.is_absolute() && snow.parent().is_some() {
        out["snow"] = info(&snow.join("data"), &[], &mut left);
    }
    // Deliberately separate from cleanup. Large virtual environments must
    // never consume the scan budget for personal state or installed files.
    if plain(&repo.join("config.json"), false) {
        let tools = repo.join("tools");
        if plain(&tools,true) {
            let models = ["CosyVoice","GPT-SoVITS","RVC","whisper-models"];
            let envs = ["bili-venv","cosyvoice-venv","demucs-venv","gpt-sovits-venv","rvc-venv"];
            for (group,dirs) in [("models",models.as_slice()),("envs",envs.as_slice())] {
                let (mut count,mut bytes,mut partial)=(0u64,0u64,false);
                for name in dirs {
                    let dir=tools.join(name);
                    if matches!(dir.try_exists(),Ok(false)){continue}
                    let item=info(&dir,&[],&mut 10000);
                    partial|=item.is_null() || item["partial"]==true;
                    count+=item["count"].as_u64().unwrap_or(0);
                    bytes=bytes.saturating_add(item["bytes"].as_u64().unwrap_or(0));
                }
                out[group]=json!({"count":count,"bytes":bytes,"partial":partial});
            }
            let skip=[models.as_slice(),envs.as_slice()].concat();
            out["tools"]=info(&tools,&skip,&mut 10000);
        }
    }
    out
}
fn prefs(ctx: &Context) -> PathBuf {
    ctx.home.join("config/storage.json")
}
pub fn request(ctx: &Context, action: &str) -> Result<Value> {
    ensure!(
        !ctx.test && ctx.writable() && !migration::pending(ctx),
        "当前不可清理"
    );
    let _lock = if matches!(action, "scan" | "inventory") {
        None
    } else {
        Some(ctx.writes.lock().unwrap())
    };
    let settings = ctx.settings();
    let repo = Path::new(txt(&settings["repoRoot"]));
    let file = prefs(ctx);
    if action == "inventory" {
        drop(_lock);
        return Ok(inventory(
            &ctx.home,
            repo,
            Path::new(txt(&settings["snowlumaRoot"])),
        ));
    }
    match action {
        "on" | "off" => config::save(&file, &json!({"auto":action=="on"}))?,
        "scan" | "clean" => {}
        _ => bail!("未知存储管理操作"),
    }
    let mut report = collect(&ctx.home, repo, &env::temp_dir(), action == "clean");
    report["auto"] = json!(config::load(file)["auto"] == true);
    Ok(report)
}
pub fn scheduled(ctx: &Context) {
    if config::load(prefs(ctx))["auto"] == true {
        let _ = request(ctx, "clean");
    }
}
#[cfg(test)]
#[test]
fn storage_retains_unmatched_unique_and_recent_files() {
    use std::time::Duration;
    let root = env::temp_dir().join(format!("df-storage-{}-{}", std::process::id(), now()));
    fs::create_dir(&root).unwrap();
    let dir = root.join("state");
    fs::create_dir(&dir).unwrap();
    let base = dir.join("persons.json");
    fs::write(&base, b"current").unwrap();
    let temp = dir.join(format!("persons.json.{}.tmp", "a".repeat(32)));
    let db = dir.join("memory.db");
    let age = |p: &Path| {
        fs::OpenOptions::new()
            .write(true)
            .open(p)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(10 * DAY))
            .unwrap()
    };
    fs::write(&temp, b"backup").unwrap();
    fs::write(&db, b"protected").unwrap();
    age(&db);
    age(&temp);
    assert_eq!(inventory_dir(&dir, &[], &mut 1)["partial"], true);
    assert_eq!(inventory_dir(&dir, &["persons.json"], &mut 50)["count"], 2);
    fs::write(root.join("config.json"),b"{}").unwrap();
    for (rel,data) in [("tools/RVC/test","abc"),("tools/rvc-venv/test","aa"),("tools/spare/test","z")] {
        let file=root.join(rel);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file,data).unwrap();
    }
    let usage=inventory(&root,&root,&root);
    assert_eq!(usage["models"]["bytes"],3);
    assert_eq!(usage["envs"]["bytes"],2);
    assert_eq!(usage["tools"]["bytes"],1);
    let scan = |remove| collect(&root, &root, &root, remove);
    assert_eq!(scan(true)["cleaned"], 0);
    fs::copy(&base, &temp).unwrap();
    assert_eq!(scan(true)["cleaned"], 0);
    age(&temp);
    assert_eq!(scan(false)["files"][1], 1);
    assert_eq!(scan(true)["cleaned"], 1);
    assert!(db.exists() && base.exists() && !temp.exists());
    fs::remove_file(base).unwrap();
    fs::remove_file(db).unwrap();
    fs::remove_dir(dir).unwrap();
    for rel in ["tools/RVC","tools/rvc-venv","tools/spare"] {
        fs::remove_file(root.join(rel).join("test")).unwrap();
        fs::remove_dir(root.join(rel)).unwrap();
    }
    fs::remove_dir(root.join("tools")).unwrap();
    fs::remove_file(root.join("config.json")).unwrap();
    fs::remove_dir(root).unwrap();
}
