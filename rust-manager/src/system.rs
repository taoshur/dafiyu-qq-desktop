use super::*;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Read;

pub fn discover(s: &Value, manual: bool, isolated: bool) -> Result<Value> {
    let mut queue = VecDeque::new();
    let mut seen = HashSet::new();
    let mut candidates = HashMap::new();
    let mut add = |key: &str, dir: &Path, running: bool, data: bool| {
        let id = format!("{key}:{}", dir.to_string_lossy().to_lowercase());
        let rec = candidates
            .entry(id)
            .or_insert(json!({"key":key,"location":dir,"running":false,"hasData":false}));
        if running {
            rec["running"] = json!(true);
        }
        if data {
            rec["hasData"] = json!(true);
        }
    };
    let mut inspect = |d: &Path, running: &str| {
        if d.join("node.exe").is_file() && d.join("index.mjs").is_file() {
            add(
                "snowlumaRoot",
                d,
                running == "snowlumaRoot",
                d.join("config/webui.json").is_file(),
            );
        }
        if d.join("package.json").is_file()
            && (d.join("scripts/start-bridge.mjs").is_file() || d.join("config.json").is_file())
            && d.join("src/bridge.js").is_file()
        {
            add(
                "repoRoot",
                d,
                running == "repoRoot",
                d.join("config.json").is_file(),
            );
        }
        if d.join("DeepSeek Harness.exe").is_file() {
            add(
                "dshExe",
                &d.join("DeepSeek Harness.exe"),
                running == "dshExe",
                false,
            );
        }
    };
    let processes = if isolated {
        Default::default()
    } else {
        health::processes(&[], true).unwrap_or_default()
    };
    for p in processes.values() {
        if let Some(d) = Path::new(p.path()).parent() {
            if p.sig("index.mjs") {
                inspect(d, "snowlumaRoot");
            }
            if p.name.eq_ignore_ascii_case("DeepSeek Harness.exe") {
                inspect(d, "dshExe");
            }
        }
        if p.sig("start-bridge.mjs") || p.sig("bridge.js") {
            for arg in p
                .cmd()
                .split('"')
                .flat_map(|v| [v].into_iter().chain(v.split_whitespace()))
            {
                let f = Path::new(arg);
                if f.is_absolute()
                    && (f.ends_with("scripts/start-bridge.mjs") || f.ends_with("src/bridge.js"))
                {
                    if let Some(d) = f.parent().and_then(Path::parent) {
                        inspect(d, "repoRoot");
                    }
                }
            }
        }
    }
    for key in ["repoRoot", "snowlumaRoot"] {
        queue.push_back((PathBuf::from(txt(&s[key])), 0));
    }
    if isolated {
        // Fixtures only scan the selected test roots.
    } else if manual {
        let Some(folder) = rfd::FileDialog::new()
            .set_title("选择查找目录")
            .pick_folder()
        else {
            return Ok(Value::Null);
        };
        queue.push_back((folder, 0));
    } else {
        let user = PathBuf::from(env::var_os("USERPROFILE").unwrap_or_default());
        let local = PathBuf::from(env::var_os("LOCALAPPDATA").unwrap_or_default());
        for dir in [
            user.join("Desktop"),
            user.join("Documents"),
            user.join("Downloads"),
            local.join("Programs"),
            local.join("Dafiyu/components"),
            user,
        ] {
            queue.push_back((dir, 0));
        }
        for c in 'A'..='Z' {
            let drive = format!("{c}:\\");
            let wide: Vec<_> = drive.encode_utf16().chain([0]).collect();
            if unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(wide.as_ptr()) } == 3
            {
                queue.push_back((PathBuf::from(drive), 0));
            }
        }
    }
    while let Some((dir, depth)) = queue.pop_front() {
        if seen.len() >= 1400 {
            break;
        }
        if !dir.is_absolute() || !seen.insert(dir.to_string_lossy().to_lowercase()) {
            continue;
        }
        inspect(&dir, "");
        if depth >= if manual { 6 } else { 3 } {
            continue;
        }
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            if seen.len() + queue.len() >= 1400 {
                break;
            }
            let n = entry.file_name().to_string_lossy().to_lowercase();
            if n.starts_with('.')
                || matches!(
                    n.as_str(),
                    "node_modules"
                        | "windows"
                        | "users"
                        | "appdata"
                        | "programdata"
                        | "system volume information"
                        | "$recycle.bin"
                        | "resources"
                        | "vendor"
                        | "windowsapps"
                        | "state"
                        | "backups"
                        | "dist"
                )
            {
                continue;
            }
            if entry.file_type().is_ok_and(|ty| ty.is_dir()) {
                queue.push_back((entry.path(), depth + 1));
            }
        }
    }
    let exe = Path::new(txt(&s["dshExe"]));
    if exe.is_file() {
        add("dshExe", exe, false, false);
    }
    let mut result: Vec<_> = candidates.into_values().collect();
    result.sort_by_key(|v| {
        (
            v["running"] != true,
            v["hasData"] != true,
            txt(&v["location"]).to_owned(),
        )
    });
    Ok(json!(result))
}
fn count_lines(f: &Path) -> Result<u64> {
    let mut file = fs::File::open(f)?;
    let mut buf = vec![0; 65536];
    let mut n = 0;
    let mut last = b'\n';
    loop {
        let size = file.read(&mut buf)?;
        if size == 0 {
            break;
        }
        n += buf[..size].iter().filter(|&&b| b == b'\n').count() as u64;
        last = buf[size - 1];
    }
    Ok(n + u64::from(last != b'\n'))
}
fn clean(v: &Value, fields: &[(&str, usize)]) -> Value {
    let mut out = json!({});
    for &(k, n) in fields {
        if n == 0 {
            out[k] = json!(v[k]
                .as_f64()
                .or_else(|| txt(&v[k]).parse().ok())
                .filter(|&x| x != 0.));
        } else {
            let s = if v[k].is_number() {
                v[k].to_string()
            } else {
                txt(&v[k]).to_owned()
            };
            out[k] = json!(s.chars().take(n).collect::<String>());
        }
    }
    out
}
pub fn bili(home: &Path, repo: &Path, ch: &str, p: &Value) -> Result<Value> {
    let seen = home.join("state/bili-seen.json");
    if ch == "bilibili:ack" {
        let at = p["at"]
            .as_u64()
            .or_else(|| p["at"].as_f64().map(|n| n as u64))
            .filter(|n| *n > 0)
            .unwrap_or_else(now);
        config::save(&seen, &json!({"seenAt":at}))?;
        return Ok(json!({"ok":true,"seenAt":at}));
    }
    let at = config::load(&seen)["seenAt"].as_u64().unwrap_or_default();
    let file = repo.join("state/bili-watch.jsonl");
    let (data, cut) = files::tail(&file, 8388608).unwrap_or_default();
    let mut entries = vec![];
    let mut recent = 0;
    let mut today = 0;
    let mut unread = 0;
    let mut kinds = HashMap::new();
    let mut videos = HashSet::new();
    let mut videos_today = HashSet::new();
    let date = chrono::Local::now().date_naive();
    for line in data.lines().rev() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(timestamp) = v["at"].as_u64().filter(|&n| n > 0) else {
            continue;
        };
        let is_today = chrono::DateTime::from_timestamp_millis(timestamp as i64)
            .is_some_and(|time| time.with_timezone(&chrono::Local).date_naive() == date);
        let kind = v["kind"].as_str().unwrap_or("unknown");
        *kinds.entry(kind.to_owned()).or_insert(0usize) += 1;
        recent += 1;
        if timestamp > at {
            unread += 1;
        }
        if is_today {
            today += 1;
        }
        let id = txt(&v["bvid"]);
        if !id.is_empty() {
            videos.insert(id.to_owned());
            if is_today {
                videos_today.insert(id.to_owned());
            }
        }
        if entries.len() >= 120 {
            continue;
        }
        let mut e = clean(
            &v,
            &[
                ("bvid", 30),
                ("title", 160),
                ("author", 80),
                ("duration", 0),
                ("view", 0),
                ("segments", 0),
                ("chars", 0),
                ("query", 120),
                ("count", 0),
                ("category", 40),
                ("day", 0),
                ("week", 0),
                ("uid", 0),
                ("name", 80),
                ("text", 200),
                ("reply_to", 0),
                ("rpid", 30),
                ("receiver_uid", 0),
                ("images", 0),
                ("dyn_id", 40),
            ],
        );
        e["at"] = json!(timestamp);
        e["kind"] = json!(kind);
        e["scheduled"] = json!(v["scheduled"] == true);
        e["success"] = json!(v["success"] != false);
        e["error"] = json!(v["error"] == true);
        e["items"] = json!(v["items"]
            .as_array()
            .into_iter()
            .flatten()
            .take(20)
            .map(|item| clean(
                item,
                &[("bvid", 20), ("title", 160), ("author", 80), ("play", 0)]
            ))
            .collect::<Vec<_>>());
        entries.push(e);
    }
    entries.sort_by_key(|e| std::cmp::Reverse(e["at"].as_u64()));
    let dir = repo.join("tools/bilibili-mcp");
    let cred = config::read(dir.join("bili_credential.json")).ok();
    let logged = cred.as_ref().is_some_and(|c| {
        ["sessdata", "bili_jct", "buvid3", "dedeuserid"]
            .iter()
            .all(|k| !txt(&c[*k]).is_empty())
    });
    let root = PathBuf::from(env::var_os("USERPROFILE").unwrap_or_default()).join(".dsh/profiles");
    let profiles: Vec<_> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            fs::read_to_string(e.path().join("cordis.patch.yml")).is_ok_and(|s| {
                let s = s.to_lowercase();
                s.contains("bilibili") || s.contains("bili_mcp_tools")
            })
        })
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    Ok(
        json!({"watchLog":file,"entries":entries,"counts":{"total":count_lines(&file).unwrap_or(0),"recent":recent,"windowLimited":cut,"today":today,"todayVideos":videos_today.len(),"videos":videos.len(),"searches":kinds.get("search").copied().unwrap_or(0),"unread":unread},"lastAt":entries.first().map(|e|&e["at"]),"seenAt":at,"mcp":{"serverExists":dir.join("mcp_server.py").is_file(),"pythonExists":repo.join("tools/bili-venv/Scripts/python.exe").is_file() || resources().join("python/python.exe").is_file(),"configured":!profiles.is_empty(),"profiles":profiles},"credential":{"exists":cred.is_some(),"loggedIn":logged},"kinds":kinds}),
    )
}
pub fn fixture(ctx: &Context) -> Result<()> {
    ensure!(ctx.test, "仅限隔离实例");
    let home = &ctx.home;
    let repo = home.join("test-bridge");
    let snow = home.join("test-snow");
    let dsh = home.join("DeepSeek Harness.exe");
    fs::create_dir_all(repo.join("state"))?;
    fs::create_dir_all(&snow)?;
    fs::write(&dsh, [])?;
    if flag("--smoke") {
        fs::create_dir_all(repo.join("src"))?;
        fs::write(repo.join("src/bridge.js"), "// old installation")?;
        config::save(
            &repo.join("package.json"),
            &json!({"name":"qq-bridge","version":"0.2.0-r4-custom.9"}),
        )?;
        fs::write(snow.join("index.mjs"), "// fixture")?;
        fs::write(snow.join("node.exe"), [])?;
    }
    config::save(
        &home.join("config/config.json"),
        &json!({"repoRoot":repo,"snowlumaRoot":snow,"dshExe":dsh,"ownerTitle":"本地测试","theme":"dark","onboardingDismissed":true,"controlEnabled":false,"preserve":"yes"}),
    )?;
    config::save(
        &repo.join("config.json"),
        &json!({"consolePort":49119,"consoleToken":"test-only-not-a-secret","snowluma":{"httpUrl":"http://127.0.0.1:49117","wsUrl":"ws://127.0.0.1:49118"},"dsh":{"baseUrl":"http://127.0.0.1:49120"},"socialV2":{"memory":{"dbPath":"state/custom.db"}}}),
    )?;
    fs::write(
        repo.join("state/bridge.log"),
        "测试\nok\ntoken=private-test\n",
    )?;
    fs::write(
        repo.join("state/bili-watch.jsonl"),
        "{\"at\":121,\"bvid\":\"test\",\"kind\":\"info\",\"title\":\"样例\"}\n",
    )?;
    let db = rusqlite::Connection::open(repo.join("state/custom.db"))?;
    db.execute_batch("PRAGMA journal_mode=WAL;
      CREATE TABLE events(id INTEGER PRIMARY KEY,summary,detail,participants,happened_at,created_at);
      CREATE TABLE facts(id INTEGER PRIMARY KEY,subject_name,subject_qq,attr,value,status,created_at,updated_at);
      INSERT INTO facts VALUES(1,'甲','100','测试','100%_','active',0,1);
      CREATE TABLE messages(id INTEGER PRIMARY KEY,text,batch_key,seq,sender_qq,sender_name,media_note,sent_at,is_self,is_owner);
      CREATE TABLE memory_candidates(id INTEGER PRIMARY KEY,kind,status,batch_key,created_at);
      INSERT INTO memory_candidates VALUES(1,'fact','pending','a',0);
      INSERT INTO messages(id,text,batch_key) VALUES(1,'你好','a');")?;
    if flag("--self-test") {
        db.execute_batch("WITH RECURSIVE seq(x) AS (SELECT 2 UNION ALL SELECT x+1 FROM seq WHERE x<250000) INSERT INTO messages(id,text) SELECT x,zeroblob(900) FROM seq;")?;
    }
    let diary = rusqlite::Connection::open(repo.join("state/diary.db"))?;
    diary.execute_batch("CREATE TABLE diary_entries(date,title,body,mood,highlights,source_messages,source_events,source_facts,updated_at);INSERT INTO diary_entries VALUES('2026-12-24','测试','内容','[]','[]',1,0,0,0);")?;
    Ok(())
}
pub fn check(ctx: &Context) -> Result<()> {
    ensure!(ctx.test, "隔离测试");
    let repo = ctx.home.join("test-bridge");
    let call = |ch: &str| ctx.run(ch, json!({}));
    let mut report = json!({});
    let all = ctx.worker.call("@channels", Value::Null)?;
    let expected = include_str!("../channels.tmp");
    ensure!(all.as_array().is_some_and(|items| items.len() == expected.lines().count()), "兼容接口清单不一致");
    for ch in expected.lines() {
        ensure!(
            all.as_array().unwrap().iter().any(|v| v == ch),
            "兼容接口缺失 {ch}"
        );
    }
    report["channels"] = json!(all.as_array().unwrap().len());
    let mut s = call("settings:get")?;
    s["theme"] = json!("light");
    ctx.run("settings:save", s)?;
    ensure!(
        ctx.home.join("config/pre-rust-v2.bak").is_file()
            && config::read(ctx.home.join("config/config.json"))?["preserve"] == "yes",
        "配置迁移"
    );
    ensure!(
        call("control:state")?["enabled"] == false,
        "真实控制默认关闭"
    );
    ensure!(
        ctx.run("control:start", json!({"id":"bridge"}))?["ok"] == false,
        "控制开关"
    );
    let log = ctx.run("logs:tail", json!({"source":"bridge","lines":2}))?;
    ensure!(
        log["truncated"] == true && !log.to_string().contains("private-test"),
        "日志脱敏"
    );
    ensure!(
        ctx.run("logs:tail", json!({"source":"../config","lines":3}))
            .is_err(),
        "日志白名单"
    );
    ensure!(call("bilibili:status")?["counts"]["unread"] == 1, "B站活动");
    ensure!(call("diary:list")?["entries"][0]["title"] == "测试", "日记");
    ensure!(
        ctx.run("memory:list", json!({"type":"facts","q":"%_"}))?["total"] == 1,
        "记忆筛选"
    );
    ensure!(
        ctx.run("memory:candidate", json!({"id":1}))?["evidence"][0]["text"] == "你好",
        "候选证据"
    );
    let mut timings = vec![];
    for _ in 0..10 {
        let start = Instant::now();
        let snap = health::snapshot(ctx, &ctx.settings())?;
        ensure!(
            !snap.to_string().contains("test-only-not-a-secret")
                && snap["services"].as_array().unwrap().len() == 3,
            "状态快照"
        );
        timings.push(start.elapsed().as_millis());
    }
    report["snapshotMs"] = json!(timings);
    let t = Instant::now();
    let quick = ctx.run("memory:status", json!({"quick":true}))?;
    report["overviewDbMs"] = json!(t.elapsed().as_millis());
    ensure!(
        quick["counts"]["messages"] == 250000 && quick["integrity"].is_null(),
        "独立记忆库"
    );
    let t = Instant::now();
    ensure!(call("memory:status")?["integrity"] == "ok", "完整性检查");
    report["fullDbMs"] = json!(t.elapsed().as_millis());
    let writer = rusqlite::Connection::open(repo.join("state/custom.db"))?;
    writer.execute_batch("INSERT INTO messages(id,text) VALUES(250001,'WAL');")?;
    let b = call("backups:create")?;
    let path = PathBuf::from(txt(&b["dir"]));
    let request = json!({"dir":path});
    let drill = ctx.run("backups:restore-drill", request.clone())?;
    ensure!(
        drill["counts"]["messages"] == 250001 && drill["ok"] == true,
        "WAL 快照恢复演练"
    );
    fs::write(path.join("config.json"), "tampered")?;
    ensure!(
        ctx.run("backups:verify", request.clone())?["ok"] == false
            && ctx.run("backups:restore-drill", request).is_err(),
        "篡改检测"
    );
    ensure!(
        ctx.run("backups:verify", json!({"dir":repo})).is_err(),
        "备份目录越界校验"
    );
    for ch in [
        "watchdog:status",
        "startup:status",
        "startup:info",
        "recovery:status",
        "setup:status",
        "install:catalog",
        "install:status",
        "singing:task",
        "singing:library",
        "douyin:status",
        "friend-settings:get",
        "memory:auto-review-get",
        "chat-settings:get",
    ] {
        let result = call(ch).with_context(|| ch.to_string())?;
        if ch == "startup:status" {
            report["taskErrors"] = result["errors"].clone();
        }
    }
    report["service"] = service::fixture_service(ctx)?;
    report["ok"] = json!(true);
    report["fixture"] = json!(ctx.home);
    config::save(&ctx.home.join("report.json"), &report)?;
    Ok(())
}
pub fn inspect(ctx: &Context) -> Result<()> {
    ensure!(ctx.safe && !ctx.test, "只读检查未开启");
    let file = env::temp_dir().join(format!("df-inspect-{}.json", std::process::id()));
    // Exercise the same sanitized report as the window, without launching a WebView.
    if flag("--diagnostics") {
        return config::save(&file, &diagnostics::inspect(ctx, false)?);
    }
    let s = ctx.settings();
    let snap = health::snapshot(ctx, &s)?;
    let mem = ctx.run("memory:status", json!({"quick":true}))?;
    let items: Vec<_> = snap["services"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| json!({"id":v["id"],"state":v["state"],"owned":v["owned"]}))
        .collect();
    config::save(
        &file,
        &json!({"safe":ctx.safe,"legacy":ctx.legacy,"controlDisabled":s["controlEnabled"]==false,"hasSettings":ctx.home.join("config/config.json").is_file(),"hasProject":snap["config"]["valid"],"memoryFound":mem["exists"],"memoryReadOk":mem["error"].is_null(),"services":items,"qq":snap["qq"]["state"],"singing":snap["singing"]["state"],"statusMs":snap["elapsedMs"]}),
    )
}
