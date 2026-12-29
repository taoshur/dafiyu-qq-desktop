use super::*;
struct Fixture {
    dir: PathBuf,
    ctx: Context,
}
static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
impl Fixture {
    fn new() -> Self {
        let dir = env::temp_dir().join(format!(
            "dafiyu-unit-{}-{}-{}",
            std::process::id(),
            now(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&dir).unwrap();
        let ctx = Context::new(dir.clone(), dir.clone(), false, false, true).unwrap();
        system::fixture(&ctx).unwrap();
        Self { dir, ctx }
    }
    fn call(&self, key: &str, p: Value) -> Value {
        self.ctx.run(key, p).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        if self.dir.parent() == Some(env::temp_dir().as_path())
            && self
                .dir
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("dafiyu-unit-")
        {
            fs::remove_dir_all(&self.dir).unwrap();
        }
    }
}
#[test]
fn unknown_and_internal_channels_are_not_public() {
    let t = Fixture::new();
    assert_eq!(include_str!("../channels.tmp").lines().count(), 100);
    for key in [
        "@idle",
        "@migration-record",
        "@recover",
        "@stopOwned",
        "@startup",
        "exec",
        "unknown",
        "update:check",
        "update:download",
        "update:status",
        "component:check",
        "component:update",
    ] {
        assert!(t.ctx.run(key, json!({})).is_err());
    }
}
#[test]
fn retired_review_actions_cannot_write_settings() {
    let t = Fixture::new();
    let settings = t.ctx.settings();
    let repo = Path::new(txt(&settings["repoRoot"]));
    let path = repo.join("config.json");
    let before = fs::read(&path).unwrap();
    let edit = json!({"enabled":true, "minConfidence":0.1});
    for key in ["memory:review", "memory:auto-review-save"] {
        assert!(t.ctx.run(key, edit.clone()).is_err());
    }
    assert!(config::social(repo, "memory:auto-review-save", &edit).is_err());
    assert!(t.call("memory:auto-review-get", Value::Null)["kinds"].is_array());
    assert_eq!(fs::read(path).unwrap(), before);
}
#[test]
fn migration_only_allows_install_and_reuse() {
    let t = Fixture::new();
    for action in ["upgrade", "upgrade-now", "rollback", ""] {
        let error = t
            .ctx
            .run("migration:apply", json!({"action": action}))
            .unwrap_err();
        assert!(error.to_string().contains("原样接入"));
    }
}
#[test]
fn old_manager_forces_read_only() {
    let t = Fixture::new();
    let ctx = Context::new(t.dir.clone(), t.dir.clone(), true, true, false).unwrap();
    assert_eq!(ctx.run("app:info", Value::Null).unwrap()["safeMode"], true);
    for key in [
        "migration:apply",
        "control:set-enabled",
        "settings:save",
        "memory:confirmed-create",
        "singing:cache",
        "singing:generate",
        "douyin:run",
        "diary:set-enabled",
        "backups:create",
    ] {
        assert!(ctx.run(key, json!({"enabled":true})).is_err());
    }
    assert!(!t.dir.join("config/pre-rust-v2.bak").exists());
}
#[test]
fn same_pid_is_not_ownership() {
    let p = health::Proc {
        process_id: 99,
        parent_process_id: 42,
        name: "node.exe".into(),
        executable_path: Some("C:\\工具\\node.exe".into()),
        command_line: Some("node index.mjs".into()),
        creation_date: Some("20261224100000.000000+480".into()),
    };
    let mut r =
        json!({"pid":99,"parentPid":42,"startMs":p.start(),"exe":p.path(),"signature":"index.mjs"});
    assert!(p.matches(&r));
    assert!(!p.sig("dex.mjs"));
    r["parentPid"] = json!(19);
    assert!(!p.matches(&r));
    r["parentPid"] = json!(42);
    r["startMs"] = json!(p.start() - 1001);
    assert!(!p.matches(&r));
}
#[test]
fn log_redaction_and_limits() {
    let t = Fixture::new();
    assert!(!files::redact("Authorization: Bearer fixture").contains("fixture"));
    for count in [0, 501, -1] {
        assert!(t
            .ctx
            .run("logs:tail", json!({"source":"bridge","lines":count}))
            .is_err());
    }
    assert!(!t
        .call("logs:tail", json!({"source":"bridge","lines":2}))
        .to_string()
        .contains("private-test"));
}
#[test]
fn log_follow_checks_file_and_line_count() {
    let t = Fixture::new();
    let log = t.dir.join("test-bridge/state/bridge.log");
    fs::write(&log, "one\ntwo\n").unwrap();
    let tail = |lines, previous| {
        t.call(
            "logs:tail",
            json!({"source":"bridge","lines":lines,"previous":previous}),
        )
    };
    let first = tail(2, Value::Null);
    assert_eq!(tail(2, first.clone())["unchanged"], true);
    assert_eq!(tail(1, first.clone())["lines"], json!(["two"]));
    fs::write(&log, "one\ntwo\nthree\n").unwrap();
    assert_eq!(tail(2, first)["lines"], json!(["two", "three"]));
}
#[test]
fn config_does_not_reveal_or_erase_key() {
    let t = Fixture::new();
    let file = t.dir.join("test-bridge/config.json");
    for k in ["secret-for-test", ""] {
        let out = t.call(
            "chat-settings:save",
            json!({"enabled":true,"apiKey":k,"baseUrl":"https://example.com/v1/chat/completions"}),
        );
        assert_eq!(out["hasApiKey"], true);
        assert!(!out.to_string().contains("secret-for-test"));
    }
    assert_eq!(
        config::read(&file).unwrap()["socialV2"]["fastPath"]["apiKey"],
        "secret-for-test"
    );
    assert!(!t
        .call("config:summary", Value::Null)
        .to_string()
        .contains("secret-for-test"));
    fs::write(&file, b"{bad").unwrap();
    assert!(t.ctx.run("friend-settings:save", json!({})).is_err());
    assert_eq!(fs::read(file).unwrap(), b"{bad");
}
#[test]
fn migration_and_invalid_import() {
    let t = Fixture::new();
    let file = t.dir.join("config/config.json");
    let data = fs::read(&file).unwrap();
    t.call("settings:save", json!({"theme":"auto","ownerTitle":"测试"}));
    let current=t.call("settings:get", json!({}));
    assert_eq!(current["harnessAccount"],false);
    t.call("settings:save",current);
    assert!(t.ctx.run("settings:save",json!({"harnessAccount":true})).is_err());
    assert_eq!(
        fs::read(t.dir.join("config/pre-rust-v2.bak")).unwrap(),
        data
    );
    let import = t.dir.join("settings.json");
    config::save(&import,&json!({"format":"dafiyu-config","formatVersion":1,"settings":{"theme":"light","apiKey":"no","autoRecovery":true}})).unwrap();
    let out = t.call("data:config-preview", json!({"path":import}));
    assert_eq!(out["diff"].as_array().unwrap().len(), 2);
    assert!(out["imported"]["apiKey"].is_null());
    assert_eq!(t.ctx.settings()["autoRecovery"], false);
    t.call("data:config-import", json!({"path":import}));
    assert_eq!(t.ctx.settings()["autoRecovery"], true);
    assert_eq!(config::load(&file)["preserve"], "yes");
    assert!(t
        .ctx
        .run("settings:save", json!({"dshExe":"not-absolute"}))
        .is_err());
}
#[test]
fn custom_and_test_dbs_are_separate() {
    let t = Fixture::new();
    assert_eq!(
        t.call("memory:status", json!({"mode":"test"}))["exists"],
        false
    );
    assert_eq!(
        t.call("memory:list", json!({"type":"facts","q":"%_"}))["total"],
        1
    );
    assert_eq!(
        t.call("memory:list", json!({"type":"facts","q":"%' OR 1=1 --"}))["total"],
        0
    );
    assert_eq!(
        t.call(
            "memory:list",
            json!({"type":"facts","dateFrom":"2020-01-01"})
        )["total"],
        0
    );
    assert_eq!(
        t.call("memory:status", json!({"quick":true}))["counts"]["messages"],
        1
    );
    assert_eq!(
        t.call("memory:candidate", json!({"id":1}))["evidence"][0]["text"],
        "你好"
    );
}
#[test]
fn backup_rejects_escape_and_damaged_manifest() {
    let t = Fixture::new();
    let backup = t.call("backups:create", json!({}));
    let dir = PathBuf::from(txt(&backup["dir"]));
    assert_eq!(t.call("backups:verify", backup.clone())["ok"], true);
    config::save(
        &dir.join("manifest.json"),
        &json!({"files":[{"path":"../config.json"}]}),
    )
    .unwrap();
    assert_eq!(t.call("backups:verify", backup.clone())["ok"], false);
    assert!(t.ctx.run("backups:restore-drill", backup).is_err());
}
#[test]
fn tasks_cannot_modify_machine_in_fixture() {
    let t = Fixture::new();
    assert!(t
        .ctx
        .run("autostart:register", json!({"confirm":true}))
        .is_err());
    assert_eq!(
        t.call("control:stop", json!({"id":"snowluma"}))["ok"],
        false
    );
    assert_eq!(
        t.call("services:action", json!({"id":"bridge","action":"start"}))["simulated"],
        true
    );
}
#[test]
fn allowed_ui_origins() {
    for url in [
        "http://127.0.0.1:3100",
        "http://tauri.localhost.evil.invalid",
        "https://localhost",
        "file:///etc/hosts",
    ] {
        assert!(!desktop::local(&tauri::Url::parse(url).unwrap()));
    }
    assert!(desktop::local(
        &tauri::Url::parse("http://tauri.localhost/index.html").unwrap()
    ));
}

#[test]
fn performance_privacy_retention_and_readonly_diagnostics() {
    let t = Fixture::new();
    performance::validate_fixture(&t.ctx).unwrap();
    let changed = t.call("settings:save", json!({"bridgeRecovery":true}));
    assert_eq!(t.ctx.settings()["bridgeRecovery"], true, "{changed}");
    assert_ne!(t.ctx.settings()["autoRecovery"], true);
}

#[test]
fn independent_growth_and_external_db_restore_in_isolation() {
    let t = Fixture::new();
    let repo = t.dir.join("test-bridge");
    let mut config = config::read(repo.join("config.json")).unwrap();
    let other = env::var_os("DF_SECOND_VOLUME_TEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| t.dir.clone());
    let scratch = other.join(format!("df-backup-qa-{}-{}", std::process::id(), now()));
    fs::create_dir(&scratch).unwrap();
    let memory = scratch.join("external memory.db");
    let growth = scratch.join("growth.db");
    fs::copy(repo.join("state/custom.db"), &memory).unwrap();
    config["socialV2"]["memory"]["dbPath"] = json!(&memory);
    config["socialV2"]["growth"] = json!({"dbPath":growth});
    config::save(&repo.join("config.json"), &config).unwrap();
    let g = rusqlite::Connection::open(&growth).unwrap();
    g.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE traits(id INTEGER PRIMARY KEY, updated_at INTEGER); INSERT INTO traits VALUES(42,78)").unwrap();
    let scope = t.call("memory:list", json!({"type":"coverage","mode":"prod"}));
    assert_eq!(scope["items"][0]["external"], true);
    assert_eq!(scope["items"][1]["external"], true);
    let snapshot = t.call("backups:create", json!({}));
    let dir = PathBuf::from(txt(&snapshot["dir"]));
    assert!(dir.join("growth.db").is_file());
    g.execute_batch("INSERT INTO traits VALUES(43,79)").unwrap();
    let restored = t.call("backups:restore-drill", snapshot.clone());
    assert_eq!(
        restored["checked"],
        json!(["memory.db", "growth.db", "diary.db"])
    );
    assert_eq!(restored["counts"]["facts"], 1);
    assert_eq!(
        g.query_row("SELECT count(*) FROM traits", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert!(!t.dir.join("state/restore-drill.db").exists());
    fs::write(dir.join("growth.db"), b"incomplete").unwrap();
    assert!(t.ctx.run("backups:restore-drill", snapshot).is_err());
    drop(g);
    fs::remove_file(&growth).unwrap();
    let data = t.call("memory:list", json!({"type":"coverage","mode":"prod"}));
    assert_eq!(data["items"][1]["exists"], false);
    assert!(!growth.exists());
    fs::remove_file(memory).unwrap();
    for name in [
        "external memory.db-shm",
        "external memory.db-wal",
        "growth.db-shm",
        "growth.db-wal",
    ] {
        let file = scratch.join(name);
        if file.is_file() {
            fs::remove_file(file).unwrap()
        }
    }
    fs::remove_dir(scratch).unwrap();
}
#[test]
fn timeline_respects_schema_and_is_read_only() {
    let t = Fixture::new();
    let read = || t.call("memory:list", json!({"type":"insights","mode":"prod"}));
    assert_eq!(read()["unsupported"], json!(["facts", "events"]));
    let db = rusqlite::Connection::open(t.dir.join("test-bridge/state/custom.db")).unwrap();
    db.execute_batch("ALTER TABLE facts ADD COLUMN visibility DEFAULT 'global';
        ALTER TABLE facts ADD COLUMN scope DEFAULT 'global';
        ALTER TABLE facts ADD COLUMN source_conv;
        ALTER TABLE facts ADD COLUMN source_msg_id;
        ALTER TABLE facts ADD COLUMN kind DEFAULT 'multi';
        ALTER TABLE facts ADD COLUMN confidence DEFAULT 0.9;
        UPDATE facts SET value='喜欢茶';
        INSERT INTO facts(id,subject_qq,attr,value,status,created_at) VALUES(2,'100','测试','不喜欢茶','active',4);
        ALTER TABLE events ADD COLUMN importance;
        ALTER TABLE events ADD COLUMN retracted_at;
        ALTER TABLE events ADD COLUMN scope;
        INSERT INTO events(summary,importance) VALUES('important',0.9),('minor',0.2);").unwrap();
    let view = read();
    assert_eq!(view["pairs"][0]["kind"], "preference");
    assert_eq!(view["pairs"][0]["newer"]["id"], 2);
    assert_eq!(view["events"].as_array().unwrap().len(), 1);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM facts WHERE status='active'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
}
