//! Local DSH controls. Return projections only; never expose a credential or prompt.
use super::*;
use sha2::{Digest, Sha256};

const TOOLS: [&str; 5] = [
    "draw",
    "sendVoice",
    "qzoneReply",
    "qzoneImages",
    "webSearch",
];

fn project(c: &Value) -> Value {
    let d = &c["dsh"];
    let v = &c["socialV2"];
    let r = &v["contextRotate"];
    let fast = &v["fastPath"];
    let mut tools = json!({});
    for key in TOOLS {
        tools[key] = json!(if key == "sendVoice" {
            v["tools"][key] == true
        } else {
            v["tools"][key] != false
        });
    }
    json!({
       "provider":d["provider"].as_str().unwrap_or("deepseek-official"),
       "model":d["model"].as_str().unwrap_or("deepseek-flash"),
       "effort":d["reasoningEffort"].as_str().unwrap_or("max"),
       "rotate":r["enabled"]!=false,
       "private":r["privateMaxTokens"].as_u64().unwrap_or(80000),
       "group":r["maxTokens"].as_u64().unwrap_or(150000),
       "idle":c["harnessIdleSeconds"].as_u64().unwrap_or(5),
       "tools":tools,"keySet":!txt(&fast["apiKey"]).trim().is_empty(),
       "official":matches!(txt(&fast["baseUrl"]).trim_end_matches('/'),"https://api.deepseek.com"|"https://api.deepseek.com/v1"),
       "fast":fast["enabled"]==true,
       "drawing":v["imageGen"]["enabled"]!=false&&v["imageGen"]["provider"]=="local"&&v["tools"]["sendImage"]!=false,
       "singing":v["singing"]["enabled"]==true&&v["voice"]["enabled"]==true
    })
}

fn patch(c: &mut Value, p: &Value) -> Result<()> {
    for v in [
        &c["dsh"],
        &c["socialV2"],
        &c["socialV2"]["contextRotate"],
        &c["socialV2"]["tools"],
    ] {
        ensure!(v.is_null() || v.is_object(), "配置格式异常，未写入");
    }
    let before = project(c);
    if p["model"] != before["model"] {
        ensure!(
            matches!(
                txt(&before["provider"]),
                "deepseek-official" | "deepseek-account"
            ) && matches!(txt(&p["model"]), "deepseek-flash" | "deepseek-v4-pro"),
            "不支持该模型"
        );
        c["dsh"]["model"] = p["model"].clone();
    }
    if p["effort"] != before["effort"] {
        ensure!(
            matches!(txt(&p["effort"]), "low" | "high" | "max"),
            "推理强度无效"
        );
        c["dsh"]["reasoningEffort"] = p["effort"].clone();
    }
    for (name, path) in [("private", "privateMaxTokens"), ("group", "maxTokens")] {
        if p[name] == before[name] {
            continue;
        }
        let value = p[name].as_u64().context("请输入整数")?;
        ensure!(
            (20000..=1048576).contains(&value),
            "轮换阈值应在 20,000 到 1,048,576 之间"
        );
        c["socialV2"]["contextRotate"][path] = json!(value);
    }
    ensure!(p["rotate"].is_boolean(), "请设置轮换方式");
    if before["rotate"] != p["rotate"] {
        c["socialV2"]["contextRotate"]["enabled"] = p["rotate"].clone();
    }
    let idle = p["idle"].as_u64().context("请输入休眠秒数")?;
    ensure!((3..=300).contains(&idle), "空闲时间应在 3 到 300 秒之间");
    if before["idle"] != p["idle"] {
        c["harnessIdleSeconds"] = json!(idle);
    }
    for k in TOOLS {
        let flag = &p["tools"][k];
        ensure!(flag.is_boolean(), "工具设置无效");
        if flag != &before["tools"][k] {
            c["socialV2"]["tools"][k] = flag.clone();
        }
    }
    Ok(())
}

fn fingerprint(repo: &Path, embedded: bool, account: bool, c: &Value) -> String {
    format!(
        "{:x}",
        Sha256::digest(json!([repo, embedded, account, project(c)]).to_string())
    )
}
fn sessions(repo: &Path, embedded: bool, account: bool) -> Result<Value> {
    let path = repo.join(if embedded && account {
        "state/sessions-harness-account.json"
    } else if embedded {
        "state/sessions-harness.json"
    } else {
        "state/sessions.json"
    });
    if !path.try_exists()? {
        return Ok(json!([]));
    }
    let index = config::read(path).context("会话索引读取失败")?;
    let state = config::load(repo.join("state/social-v2.json"));
    let mut rows = vec![];
    ensure!(index["sessions"].is_object(), "会话索引格式异常");
    if let Some(map) = index["sessions"].as_object() {
        for (k, id) in map {
            if valid_key(k) && id.is_string() {
                let v = &state["conversations"][k];
                rows.push(json!({"key":k,"id":id,"tokens":v["contextTokens"].as_u64().filter(|x|*x>0),"last":v["lastIncomingAt"].as_u64()}));
            }
        }
    }
    rows.sort_by_key(|v| std::cmp::Reverse(v["last"].as_u64().unwrap_or_default()));
    Ok(Value::Array(rows))
}
fn valid_key(k: &str) -> bool {
    k.split_once(':').is_some_and(|(kind, id)| {
        matches!(kind, "group" | "private")
            && !id.is_empty()
            && id.len() <= 20
            && id.bytes().all(|x| x.is_ascii_digit())
    })
}
fn allowed_login(link: &str) -> bool {
    tauri::Url::parse(link).is_ok_and(|url| {
        url.origin().ascii_serialization() == "https://platform.deepseek.com"
            && url.path() == "/dsh/authorize"
            && url.username().is_empty()
            && url.password().is_none()
    })
}

pub fn handle(ctx: &Arc<Context>, op: &str, p: &Value) -> Result<Value> {
    let _guard = ctx.writes.lock().unwrap();
    let s = ctx.settings();
    let repo = Path::new(txt(&s["repoRoot"]));
    let embedded = s["embeddedHarness"] == true;
    ensure!(repo.is_absolute() && !ctx.safe, "请先接入桥接项目");
    let path = repo.join("config.json");
    let mut cfg = config::read(&path).context("无法读取桥接配置")?;
    let account = s["harnessAccount"] == true;
    let rev = fingerprint(repo, embedded, account, &cfg);
    if op == "read" {
        let rows = sessions(repo, embedded, account);
        return Ok(
            json!({"config":project(&cfg),"revision":rev,"embedded":embedded,"account":account,
          "available":resources().join("harness/preview.mjs").is_file(),
          "sessions":rows.as_ref().ok(),"sessionError":rows.is_err(),
          "role":config::load(repo.join("state/current-role.json"))["role"].as_str().or(cfg["role"].as_str()).unwrap_or("默认人格"),
          "writable":!ctx.test&&ctx.writable()&&!migration::pending(ctx)}),
        );
    }
    ensure!(
        !ctx.test && ctx.writable() && !migration::pending(ctx),
        "当前为只读状态"
    );
    ensure!(p["revision"] == rev, "项目或配置已变化，请重新读取");
    match op {
        "auth" => {
            ensure!(
                p["confirm"] == true && s["controlEnabled"] == true,
                "请开启真实控制并确认授权操作"
            );
            let action = txt(&p["action"]);
            ensure!(
                matches!(
                    action,
                    "login" | "poll" | "cancel" | "logout" | "api" | "use" | "status"
                ),
                "未知授权操作"
            );
            if action == "api" {
                config::harness_ready(repo, &resources(), false)?;
                config::update(&ctx.home, &json!({"harnessAccount":false}))?;
                service::queue_auth(ctx);
                return Ok(json!({"status":"api"}));
            }
            ensure!(
                action != "logout" || !account || !embedded,
                "请先停用内置账号模式并重启回复服务"
            );
            config::harness_ready(repo, &resources(), true)?;
            let input = json!({"repo":repo,"op":if action=="use" {"status"}else{action}});
            drop(_guard);
            let mut result = ctx.worker.call("@agent-account", input)?;
            let _lock = ctx.writes.lock().unwrap();
            let fresh = ctx.settings();
            ensure!(
                fresh["repoRoot"] == s["repoRoot"]
                    && fresh["controlEnabled"] == true
                    && fresh["embeddedHarness"] == s["embeddedHarness"]
                    && fresh["harnessAccount"] == s["harnessAccount"],
                "设置已变化，请刷新"
            );
            if let Some(link) = result["url"].as_str() {
                ensure!(
                    matches!(action, "login" | "poll") && allowed_login(link),
                    "登录地址无效"
                );
                worker::shell(link)?;
            }
            if action == "use" {
                ensure!(result["status"] == "stored", "请先登录 DeepSeek 账号");
                config::update(&ctx.home, &json!({"harnessAccount":true}))?;
                service::queue_auth(ctx);
                result["status"] = json!("account");
            }
            Ok(json!({"status":result["status"]}))
        }
        "save" => {
            let original = cfg.clone();
            patch(&mut cfg, &p["config"])?;
            if cfg != original {
                ensure!(config::read(&path)? == original, "项目已变化，请重新读取");
                config::save(&path, &cfg)?;
            }
            Ok(json!({"revision":fingerprint(repo,embedded,account,&cfg),"changed":cfg!=original}))
        }
        "rotate" => {
            ensure!(
                embedded
                    && valid_key(txt(&p["key"]))
                    && p["id"].is_string()
                    && p["confirm"] == true,
                "请选择内置会话"
            );
            let (port, token) = home::endpoint(
                ctx,
                &json!({"pid":p["pid"],"startMs":p["startMs"],"paused":false}),
            )?;
            let mut resp = health::local(20000)
                .post(format!("http://127.0.0.1:{port}/api/harness/rotate"))
                .header("x-console-token", token)
                .send_json(json!({"key":p["key"],"id":p["id"]}))
                .context("会话繁忙、已变化或桥接尚未切换，请刷新后重试")?;
            let data: Value = resp.body_mut().with_config().limit(4096).read_json()?;
            ensure!(data["ok"] == true, "未确认轮换结果，请刷新");
            Ok(json!({"ok":true}))
        }
        "trial" => {
            ensure!(
                p["confirm"] == true && s["controlEnabled"] == true,
                "请确认测试调用并开启真实控制"
            );
            ensure!(!account, "账号模式下未启用 API 试聊");
            config::harness_ready(repo, &resources(), false)?;
            ensure!(p.to_string().len() <= 48000, "测试内容过长，请清空后重试");
            let input =
                json!({"repo":repo,"messages":p["messages"],"note":p["note"],"role":p["role"]});
            drop(_guard);
            ctx.worker.call("@agent-trial", input)
        }
        _ => bail!("未知的智能体操作"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn login_is_scoped() {
        assert!(allowed_login(
            "https://platform.deepseek.com/dsh/authorize?test=x"
        ));
        assert!(!allowed_login(
            "https://platform.deepseek.com.evil.invalid/dsh/authorize"
        ));
        assert!(!allowed_login(
            "https://platform.deepseek.com@other.invalid/dsh/authorize"
        ));
        assert!(!allowed_login("https://platform.deepseek.com/other"));
        let mut cfg = json!({"dsh":{"provider":"deepseek-account","model":"deepseek-flash"}});
        let mut p = project(&cfg);
        p["model"] = json!("deepseek-v4-pro");
        patch(&mut cfg, &p).unwrap();
        assert_eq!(cfg["dsh"]["provider"], "deepseek-account");
    }
    #[test]
    fn save_is_narrow_and_redacted() {
        let mut c = json!({"socialV2":{"fastPath":{"apiKey":"test-secret"},"tools":{"custom":false}},"dsh":{"extra":42}});
        let mut p = project(&c);
        assert_eq!(p["tools"]["sendVoice"], false);
        assert!(!p.to_string().contains("test-secret"));
        p["effort"] = json!("low");
        p["tools"]["draw"] = json!(false);
        p["idle"] = json!(12);
        patch(&mut c, &p).unwrap();
        assert_eq!(c["dsh"]["extra"], 42);
        assert_eq!(c["socialV2"]["tools"], json!({"custom":false,"draw":false}));
        assert_eq!(c["socialV2"]["fastPath"]["apiKey"], "test-secret");
        assert_eq!(project(&c), p);
        p["idle"] = json!(0);
        assert!(patch(&mut c, &p).is_err());
        let mut first = json!({});
        let mut value = project(&first);
        value["model"] = json!("deepseek-v4-pro");
        value["private"] = json!(50000);
        value["tools"]["webSearch"] = json!(false);
        patch(&mut first, &value).unwrap();
        assert_eq!(value, project(&first));
        assert!(first["socialV2"]["fastPath"].is_null());
        assert!(valid_key("private:123"));
        assert!(!valid_key("private:../config"));
    }
}
