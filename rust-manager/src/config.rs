use super::*;
use std::io::Write;

pub const FIELDS: [&str; 14] = [
    "ownerTitle",
    "theme",
    "repoRoot",
    "snowlumaRoot",
    "dshExe",
    "controlEnabled",
    "managerAutostart",
    "botAutostart",
    "autoRecovery",
    "bridgeRecovery",
    "resourceMode",
    "residentTools",
    "embeddedHarness",
    "harnessAccount",
];
pub fn read(path: impl AsRef<Path>) -> Result<Value> {
    let s = fs::read_to_string(path)?;
    let v: Value = serde_json::from_str(s.trim_start_matches('\u{feff}'))?;
    ensure!(v.is_object(), "配置格式无效");
    Ok(v)
}
pub fn load(path: impl AsRef<Path>) -> Value {
    read(path).unwrap_or_else(|_| json!({}))
}
pub fn save(path: &Path, v: &Value) -> Result<()> {
    let tmp = path.with_extension(format!("tmp-{}-{}", std::process::id(), now()));
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)?;
    let result = (|| -> Result<()> {
        {
            let mut out = std::io::BufWriter::new(&mut f);
            serde_json::to_writer_pretty(&mut out, v)?;
            out.flush()?;
        }
        f.write_all(b"\n")?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
pub fn settings(home: &Path, safe: bool) -> Value {
    let raw = load(home.join("config/config.json"));
    let user = PathBuf::from(env::var_os("USERPROFILE").unwrap_or_default());
    let mut s = json!({"resourceMode":"balanced","schemaVersion":1,"safeMode":safe,"ownerTitle":"爸爸","theme":"dark",
        "repoRoot":user.join("qq-bridge"),"snowlumaRoot":user.join("SnowLuma"),
        "dshExe":PathBuf::from(env::var_os("LOCALAPPDATA").unwrap_or_default()).join(r"Programs\DeepSeek Harness\DeepSeek Harness.exe")});
    for k in FIELDS.into_iter().chain(["onboardingDismissed"]) {
        if s[k].is_string() {
            if !txt(&raw[k]).is_empty() {
                s[k] = raw[k].clone();
            }
        } else {
            s[k] = json!(raw[k] == true);
        }
    }
    if !matches!(txt(&s["resourceMode"]), "eco" | "balanced" | "performance") {
        s["resourceMode"] = json!("balanced");
    }
    if raw["profileMigrationV1"] == true {
        s["profileMigrationV1"] = json!(true);
    }
    if raw["migrationOrigin"].is_string() {
        s["migrationOrigin"] = raw["migrationOrigin"].clone();
    }
    if safe {
        s["controlEnabled"] = json!(false);
    }
    s
}
fn subset(p: &Value) -> Result<Value> {
    let mut out = json!({});
    for (i, k) in FIELDS.iter().copied().enumerate() {
        let Some(v) = p.get(k) else { continue };
        if i < 5 || k == "resourceMode" {
            ensure!(v.is_string() && txt(v).len() <= 6000, "字段 {k} 无效");
            let value = txt(v).trim();
            if k == "resourceMode" {
                ensure!(
                    matches!(value, "eco" | "balanced" | "performance"),
                    "资源模式无效"
                );
            }
            if k == "theme" {
                ensure!(matches!(value, "dark" | "light" | "auto"), "主题值无效");
            }
            if k == "ownerTitle" {
                out[k] = json!(if value.is_empty() {
                    "爸爸".to_owned()
                } else {
                    value
                        .replace(['\n', '\r', '\t'], " ")
                        .chars()
                        .take(16)
                        .collect()
                });
            } else {
                out[k] = json!(value);
            }
        } else {
            ensure!(v.is_boolean(), "字段 {k} 必须是布尔值");
            out[k] = v.clone();
        }
    }
    ensure!(out != json!({}), "没有可导入的配置");
    Ok(out)
}
pub fn harness_ready(repo: &Path, res: &Path, account: bool) -> Result<()> {
    ensure!(res.join("harness/runtime.mjs").is_file()
        && res.join("harness/node_modules/@deepseek-ai/dsh/lib/bin.js").is_file(),
        "此安装包未包含内置 DSH");
    if account {
        ensure!(res.join("harness/account.mjs").is_file(),"缺少账号登录组件");
        return Ok(());
    }
    let config = read(repo.join("config.json"))?;
    let fast = &config["socialV2"]["fastPath"];
    ensure!(fast["enabled"] == true
        && !txt(&fast["apiKey"]).trim().is_empty()
        && matches!(txt(&fast["baseUrl"]).trim_end_matches('/'),
              "https://api.deepseek.com" | "https://api.deepseek.com/v1"),
        "内置 DSH 需要已启用的 DeepSeek 官方快通道和 API Key");
    Ok(())
}

pub fn update(home: &Path, p: &Value) -> Result<Value> {
    let file = home.join("config/config.json");
    let mut data = if file.exists() {
        read(&file)?
    } else {
        json!({})
    };
    let baseline = settings(home, false);
    let patch =
        if p.as_object().is_some_and(|x| x.len() == 1) && p["onboardingDismissed"].is_boolean() {
            json!({})
        } else {
            subset(p)?
        };
    for (k, v) in patch.as_object().unwrap() {
        if matches!(k.as_str(), "repoRoot" | "snowlumaRoot" | "dshExe") && baseline[k] != *v {
            let path = Path::new(txt(v));
            ensure!(
                path.is_absolute()
                    && if k == "dshExe" {
                        path.is_file() && txt(v).to_lowercase().ends_with(".exe")
                    } else {
                        path.is_dir()
                    },
                "路径无效或不存在：{k}"
            );
        }
        data[k] = v.clone();
    }
    // Keep historical keys private for rollback. They no longer select a runtime.
    if baseline["repoRoot"] != data["repoRoot"] && data["repoRoot"].is_string() {
        data.as_object_mut().unwrap().remove("migrationOrigin");
        data["residentTools"] = json!(false);
        data["embeddedHarness"] = json!(false);
        data["harnessAccount"] = json!(false);
    }
    if let Some(b) = p["onboardingDismissed"].as_bool() {
        data["onboardingDismissed"] = json!(b);
    }
    if data["schemaVersion"].is_null() {
        data["schemaVersion"] = json!(1);
    }
    if file.exists() && !home.join("config/pre-rust-v2.bak").exists() {
        fs::copy(&file, home.join("config/pre-rust-v2.bak"))?;
    }
    save(&file, &data)?;
    Ok(settings(home, false))
}
pub fn transfer(home: &Path, s: &Value, ch: &str, p: &Value) -> Result<Value> {
    let dialog = rfd::FileDialog::new().add_filter("JSON 配置", &["json"]);
    let cancel = json!({"ok":false,"cancelled":true});
    if ch == "data:config-pick" {
        return Ok(dialog
            .pick_file()
            .map(|f| json!({"ok":true,"path":f}))
            .unwrap_or(cancel));
    }
    if ch == "data:config-export" {
        let Some(file) = dialog.set_file_name("dafiyu-config.json").save_file() else {
            return Ok(cancel);
        };
        ensure!(
            file.extension().is_some_and(|e| e == "json"),
            "请选择 JSON 文件"
        );
        save(
            &file,
            &json!({"format":"dafiyu-config","formatVersion":1,"appVersion":VERSION,"exportedAt":chrono::Utc::now().to_rfc3339(),"settings":subset(s)?}),
        )?;
        return Ok(json!({"ok":true,"path":file,"bytes":file.metadata()?.len()}));
    }
    let file = Path::new(txt(&p["path"]));
    ensure!(
        file.extension().is_some_and(|e| e == "json") && file.metadata()?.len() < 1024 * 1024,
        "请选择 JSON 配置文件"
    );
    let data = read(file)?;
    ensure!(
        data["format"] == "dafiyu-config" && data["formatVersion"] == 1,
        "不支持的配置格式"
    );
    let patch = subset(&data["settings"])?;
    let diff: Vec<_> = patch
        .as_object()
        .unwrap()
        .iter()
        .filter(|(k, v)| s[k] != **v)
        .map(|(k, v)| json!({"key":k,"before":s[k],"after":v}))
        .collect();
    let mut out = json!({"ok":true,"path":file,"imported":patch,"diff":diff,"meta":{"appVersion":data["appVersion"],"exportedAt":data["exportedAt"]}});
    if ch == "data:config-import" {
        out["settings"] = update(home, &patch)?;
    }
    Ok(out)
}
pub fn summary(repo: &Path) -> Value {
    let f = repo.join("config.json");
    let Ok(v) = read(&f) else {
        return json!({"exists":f.exists(),"valid":false});
    };
    let social = &v["socialV2"];
    let m = &social["memory"];
    let fast = &social["fastPath"];
    let port = |v: &Value, d: u16| {
        tauri::Url::parse(txt(v))
            .ok()
            .and_then(|u| u.port())
            .unwrap_or(d)
    };
    let voice = social["voice"]["enabled"] == true;
    let owner = v["ownerQQ"]
        .as_u64()
        .or_else(|| txt(&v["ownerQQ"]).parse().ok())
        .unwrap_or(0)
        > 0;
    let default = |v: &Value, d: &str| {
        if txt(v).is_empty() {
            d.to_owned()
        } else {
            txt(v).to_owned()
        }
    };
    let host = tauri::Url::parse(&default(&fast["baseUrl"], "https://api.deepseek.com"))
        .map(|u| u.host_str().unwrap_or_default().to_owned())
        .unwrap_or_default();
    json!({"exists":true,"valid":true,"ports":{"snowlumaHttp":port(&v["snowluma"]["httpUrl"],3000),"snowlumaWs":port(&v["snowluma"]["wsUrl"],3001),"console":v["consolePort"].as_u64().or_else(||txt(&v["consolePort"]).parse().ok()).filter(|n|(1..65536).contains(n)).unwrap_or(3100),"dshRelay":port(&v["dsh"]["baseUrl"],3080)},
    "paths":{"snowlumaHome":txt(&v["snowluma"]["homeDir"]),"voiceDir":txt(&social["voice"]["dir"]),"growthDb":default(&social["growth"]["dbPath"],"state/memory.db")},
    "flags":{"observeOnly":social["growth"]["observeOnly"]!=false,"voiceEnabled":voice,"allowRemote":v["dsh"]["allowRemote"]==true,"hasOwnerQQ":owner,"hasSnowlumaToken":!txt(&v["snowluma"]["accessToken"]).is_empty(),"hasConsoleToken":!txt(&v["consoleToken"]).is_empty()},
    "memory":{"observeOnly":m["observeOnly"]!=false,"retrieval":m["retrieval"]==true,"extract":m["extract"]==true,"ingest":m["ingest"]==true,"dbPath":default(&m["dbPath"],"state/memory.db"),"model":default(&m["model"],txt(&fast["model"])),"hasApiKey":!txt(&fast["apiKey"]).is_empty(),"apiHost":host,"voiceEnabled":voice,"ownerConfigured":owner}})
}
pub fn social(repo: &Path, ch: &str, p: &Value) -> Result<Value> {
    let path = repo.join("config.json");
    let write = ch.ends_with("save") || ch == "diary:set-enabled";
    let mut data = if write { read(&path)? } else { load(&path) };
    let v = &mut data["socialV2"];
    ensure!(v.is_null() || v.is_object(), "socialV2 无效");
    let mut result = if ch.starts_with("friend-") {
        let f = &mut v["friendRequest"];
        ensure!(f.is_null() || f.is_object(), "好友配置无效");
        if write {
            f["autoApprove"] = json!(p["autoApprove"] == true);
            f["autoApproveMaxPerDay"] = json!(p["maxPerDay"].as_i64().unwrap_or(5).max(1));
        }
        json!({"autoApprove":f["autoApprove"]==true,"maxPerDay":f["autoApproveMaxPerDay"].as_i64().unwrap_or(5).max(1)})
    } else if ch.starts_with("memory:") {
        ensure!(ch == "memory:auto-review-get", "记忆自动整理设置只读");
        ensure!(
            v["memory"].is_null() || v["memory"].is_object(),
            "记忆配置无效"
        );
        let item = &v["memory"]["autoReview"];
        let kinds: Vec<_> = item["kinds"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(txt)
                    .filter(|&s| s == "fact" || s == "event")
                    .collect()
            })
            .unwrap_or(vec!["fact", "event"]);
        json!({"enabled":item["enabled"]==true,"minConfidence":item["minConfidence"].as_f64().unwrap_or(0.55).clamp(0.05,1.0),"maxPerDay":item["maxPerDay"].as_i64().unwrap_or(0).max(0),"kinds":kinds})
    } else if ch == "diary:set-enabled" {
        for k in ["tools", "diary"] {
            ensure!(v[k].is_null() || v[k].is_object(), "日记设置格式异常");
        }
        v["diary"]["enabled"] = json!(p["enabled"] == true);
        v["tools"]["diary"] = v["diary"]["enabled"].clone();
        json!({"enabled":p["enabled"]==true})
    } else {
        ensure!(
            v["fastPath"].is_null() || v["fastPath"].is_object(),
            "对话设置格式异常"
        );
        if write {
            let f = &mut v["fastPath"];
            f["enabled"] = json!(p["enabled"] != false);
            if let Some(base) = p["baseUrl"].as_str() {
                let url = tauri::Url::parse(base.trim())?;
                ensure!(
                    matches!(url.scheme(), "https" | "http")
                        && url.username().is_empty()
                        && url.password().is_none(),
                    "接口地址无效"
                );
                f["baseUrl"] = json!(base
                    .trim()
                    .trim_end_matches('/')
                    .trim_end_matches("/chat/completions")
                    .trim_end_matches("/models"));
            }
            for k in ["model", "apiKey"] {
                let val = txt(&p[k]).trim();
                if !val.is_empty() {
                    f[k] = json!(val);
                }
            }
        }
        let f = &v["fastPath"];
        json!({"enabled":f["enabled"]!=false,"model":f["model"].as_str().unwrap_or("deepseek-chat"),"baseUrl":f["baseUrl"].as_str().unwrap_or("https://api.deepseek.com"),"hasApiKey":!txt(&f["apiKey"]).trim().is_empty()})
    };
    if write {
        save(&path, &data)?;
        result["needsBridgeRestart"] = json!(true);
    }
    Ok(result)
}

pub struct Resources {
    pub sample_s: u64,
    pub cache_s: u64,
    pub worker_s: u64,
    pub watch_ms: u64,
    pub health_ms: u64,
    pub refresh_ms: u64,
}
pub fn resources(s: &Value) -> Resources {
    let (sample_s, cache_s, worker_s, watch_ms, health_ms, refresh_ms) =
        match txt(&s["resourceMode"]) {
            "eco" => (60, 8, 30, 500, 1500, 10000),
            "performance" => (15, 2, 180, 150, 450, 3000),
            _ => (30, 4, 60, 250, 750, 5000),
        };
    Resources {
        sample_s,
        cache_s,
        worker_s,
        watch_ms,
        health_ms,
        refresh_ms,
    }
}
#[test]
fn resource_profiles() {
    assert_eq!(resources(&json!({})).sample_s, 30);
    assert!(subset(&json!({"resourceMode":"fast"})).is_err());
    for (mode, secs) in [("eco", 60), ("balanced", 30), ("performance", 15)] {
        let s = subset(&json!({"resourceMode":mode})).unwrap();
        assert_eq!(resources(&s).sample_s, secs);
    }
}
