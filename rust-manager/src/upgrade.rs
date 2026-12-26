//! Existing desktop profiles retain all keys and point at the original working
//! directories. A missing external volume must never turn into a new empty bot.
use super::*;
use rusqlite::{Connection, OpenFlags};
use std::io::Write;
fn first(home: &Path) -> PathBuf {
    home.join("config/pre-rust-v4.bak")
}
pub fn preserve(home: &Path) -> Result<()> {
    let file = home.join("config/config.json");
    if !file.try_exists()? {
        return Ok(());
    }
    let raw = fs::read(&file)?;
    let saved: Value =
        serde_json::from_str(std::str::from_utf8(&raw)?.trim_start_matches('\u{feff}'))?;
    ensure!(saved.is_object(), "管理器配置无效");
    let bak = first(home);
    if bak.try_exists()? {
        config::read(&bak)?;
        return Ok(());
    }
    let tmp = bak.with_extension(format!("save-{}-{}", std::process::id(), now()));
    let mut f = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&tmp)?;
    f.write_all(&raw)?;
    f.sync_all()?;
    drop(f);
    // Multiple manager launches can race before the single-instance hook.
    if let Err(error) = fs::hard_link(&tmp, &bak) {
        if !bak.try_exists()? {
            let _ = fs::remove_file(&tmp);
            return Err(error.into());
        }
    }
    fs::remove_file(tmp)?;
    config::read(&bak)?;
    Ok(())
}
fn custom(cfg: &Value) -> bool {
    let path = txt(&cfg["socialV2"]["memory"]["dbPath"]).replace('\\', "/");
    !path.trim().is_empty() && path != "state/memory.db" && path != "./state/memory.db"
}
pub fn guard(repo: &Path) -> Result<()> {
    ensure!(
        repo.is_absolute() && repo.is_dir(),
        "原 QQ Bridge 路径不可用，请先核对盘符"
    );
    let project =
        config::read(repo.join("config.json")).context("原桥接配置缺失或无法解析，已暂停启动")?;
    let mem = &project["socialV2"]["memory"];
    if !mem["dbPath"].is_null() {
        ensure!(mem["dbPath"].is_string(), "记忆路径无效");
    }
    // Older projects may omit ingest or use the database only for retrieval.
    // Protect their configured path before either launcher can create a fresh DB.
    if custom(&project)
        && (mem["ingest"] != false || mem["retrieval"] == true || mem["extract"] == true)
        && mem["enabled"] != false
    {
        let path = db::location(repo);
        ensure!(
            path.is_absolute() && path.is_file(),
            "找不到自定义记忆库，已暂停启动。请核对原盘符和配置路径"
        );
        let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.query_row("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('messages','facts','events') LIMIT 1",[],|_| Ok(())).context("自定义记忆库结构未识别，请检查原库")?;
    }
    Ok(())
}
pub fn info(home: &Path, s: &Value) -> Value {
    if !first(home).is_file() {
        return Value::Null;
    }
    let old = config::load(first(home));
    if old["repoRoot"] != s["repoRoot"] || !old["repoRoot"].is_string() {
        return Value::Null;
    }
    let repo = Path::new(txt(&s["repoRoot"]));
    let project = config::load(repo.join("config.json"));
    let db = db::location(repo);
    let version = config::load(repo.join("package.json"));
    json!({"bridgeVersion":txt(&version["version"]),"originalMemory":db,"found":db.is_file(),"custom":custom(&project),"componentReady":repo.join("src/bridge.js").is_file() && Path::new(txt(&s["snowlumaRoot"])).join("index.mjs").is_file()})
}
#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let p = env::temp_dir().join(format!(
            "df-v4-{}",
            windows::core::GUID::new().unwrap().to_u128()
        ));
        fs::create_dir_all(p.join("config")).unwrap();
        p
    }
    #[test]
    fn preserve_first_copy_and_unknown_keys() {
        let p = fixture();
        let f = p.join("config/config.json");
        let data="\u{feff}{\"oldPlugin\":42,\"repoRoot\":\"E:\\\\旧版 1.3\\\\桥接\",\"snowlumaRoot\":\"D:\\\\SnowLuma\"}\r\n";
        fs::write(&f, data).unwrap();
        preserve(&p).unwrap();
        let settings = config::settings(&p, false);
        assert!(settings.get("nativeText").is_none());
        assert!(settings.get("nativeFull").is_none());
        assert!(settings.get("nativeResident").is_none());
        let saved=config::update(&p,&json!({"nativeFull":true,"nativeText":true,"nativeResident":true,"textTools":true,"theme":"light"})).unwrap();
        assert_eq!(saved["theme"], "light");
        assert_eq!(saved["residentTools"], false);
        assert!(saved.get("nativeFull").is_none());
        config::update(&p, &json!({"residentTools":true})).unwrap();
        let changed = config::update(&p, &json!({"repoRoot":p})).unwrap();
        assert_eq!(changed["residentTools"], false);
        assert_eq!(settings["repoRoot"], r"E:\旧版 1.3\桥接");
        assert_eq!(settings["snowlumaRoot"], r"D:\SnowLuma");
        config::update(&p, &json!({"theme":"light"})).unwrap();
        assert_eq!(config::read(&f).unwrap()["oldPlugin"], 42);
        preserve(&p).unwrap();
        assert_eq!(fs::read_to_string(first(&p)).unwrap(), data);
        fs::remove_dir_all(p).unwrap();
    }
    #[test]
    fn missing_disk_never_creates_database() {
        let p = fixture();
        let file = p.join("旧记忆库.db");
        config::save(
            &p.join("config.json"),
            &json!({"socialV2":{"memory":{"dbPath":file,"ingest":true}}}),
        )
        .unwrap();
        assert!(guard(&p).is_err());
        for mem in [
            json!({"dbPath":file}),
            json!({"dbPath":file,"ingest":false,"retrieval":true}),
        ] {
            config::save(&p.join("config.json"), &json!({"socialV2":{"memory":mem}})).unwrap();
            assert!(guard(&p).is_err());
            assert!(!file.exists());
            assert!(!p.join("state/memory.db").exists());
        }
        Connection::open(&file)
            .unwrap()
            .execute_batch("CREATE TABLE messages(id INTEGER);")
            .unwrap();
        guard(&p).unwrap();
        assert_eq!(db::location(&p), file);
        assert!(!p.join("state/memory.db").exists());
        fs::remove_dir_all(p).unwrap();
    }
    #[test]
    fn invalid_profile_stays_untouched() {
        let p = fixture();
        fs::write(p.join("config/config.json"), "{").unwrap();
        assert!(preserve(&p).is_err());
        assert!(!first(&p).exists());
        fs::remove_dir_all(p).unwrap();
    }
    #[test]
    pub(crate) fn historical_profiles() {
        // The migration suite modifies these same fixtures. Validate the original
        // profiles exactly once before either test can observe migrated files.
        static CHECK: std::sync::Once = std::sync::Once::new();
        CHECK.call_once(check_historical_profiles);
    }
    fn check_historical_profiles() {
        let Some(base) = env::var_os("DF_V1_FIXTURES") else {
            return;
        };
        let base = PathBuf::from(base);
        for tag in fs::read_dir(&base).unwrap() {
            let home = tag.unwrap().path();
            let original = fs::read(home.join("config/config.json")).unwrap();
            preserve(&home).unwrap();
            let s = config::settings(&home, false);
            assert!(s.get("nativeText").is_none());
            assert!(s.get("nativeFull").is_none());
            assert_eq!(s["repoRoot"], json!(home.join("旧机器人")));
            assert_eq!(
                s["snowlumaRoot"],
                json!(home.join("另一个目录").join("SnowLuma"))
            );
            assert_eq!(s["theme"], "light");
            assert_eq!(s["ownerTitle"], "旧版称呼");
            assert_eq!(s["botAutostart"], true);
            assert_eq!(s["controlEnabled"], true);
            let info = info(&home, &s);
            assert_eq!(
                info["originalMemory"],
                json!(home.join("独立库").join("history.db"))
            );
            assert_eq!(info["found"], true);
            guard(Path::new(txt(&s["repoRoot"]))).unwrap();
            assert_eq!(fs::read(home.join("config/config.json")).unwrap(), original);
            assert_eq!(fs::read(first(&home)).unwrap(), original);
            assert!(!home.join("旧机器人/state/memory.db").exists());
        }
    }
}
