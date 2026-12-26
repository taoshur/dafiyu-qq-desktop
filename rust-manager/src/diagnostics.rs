//! A shareable report is built from constants, never logs or config strings.
use super::*;

fn report(
    snap: &Value,
    job: &Value,
    memory: &Value,
    lock: &str,
    fast: bool,
    readonly: bool,
    attached: bool,
) -> Value {
    let mut rows = Vec::new();
    let mut add = |code: &str, level: &str, label: &str, message: &str, action: &str| {
        rows.push(
            json!({"code":code,"level":level,"label":label,"message":message,"action":action}),
        );
    };
    if readonly {
        add(
            "readonly",
            "warn",
            "管理器",
            "当前为只读模式。退出旧版后重新打开管理器。",
            "config",
        );
    }
    if job["state"] == "blocked" {
        add(
            "migration",
            "error",
            "旧项目迁移",
            "迁移暂停，保留原项目。请先处理总览中的提示。",
            "retry",
        );
    } else if attached {
        add(
            "migration",
            "ok",
            "旧项目迁移",
            "已切换到新副本，可在设置里查看迁移结果。",
            "config",
        );
    } else {
        add("project", "ok", "迁移状态", "本次没有暂停的自动迁移。", "");
    }
    let service = |key: &str| {
        snap["services"]
            .as_array()
            .and_then(|a| a.iter().find(|i| i["id"] == key))
    };
    let stopped = service("bridge").is_some_and(|b| b["state"] == "stopped");
    if stopped && lock == "stale" {
        add(
            "stale",
            "warn",
            "桥接锁",
            "记录的进程已退出。迁移时会复核端口并保留原锁文件。",
            "config",
        );
    } else if stopped && lock == "unverified" {
        add(
            "lock",
            "error",
            "桥接锁",
            "旧进程仍在或锁文件无法核实，请先正常停止旧桥接。",
            "services",
        );
    }
    for (id, name) in [
        ("snowluma", "SnowLuma"),
        ("dsh", "DeepSeek Harness"),
        ("bridge", "QQ Bridge"),
    ] {
        let v = service(id).unwrap_or(&Value::Null);
        let (level, msg, action) = match txt(&v["state"]) {
            "running" if id == "bridge" && v["consoleVerified"] != true => {
                ("warn", "控制台身份尚未确认。", "services")
            }
            "running" => (
                "ok",
                if v["owned"] == true {
                    "在线，由管理器托管。"
                } else {
                    "服务在线。"
                },
                "",
            ),
            "stopped" if id == "dsh" => (
                "warn",
                "未检测到 DSH，使用相关工具前请检查宿主。",
                "services",
            ),
            "stopped" => ("warn", "尚未启动。", "services"),
            "starting" => ("warn", "启动中，请检查登录或端口状态。", "services"),
            "degraded" => ("error", "未完全就绪，请检查端口归属及依赖。", "services"),
            _ => ("warn", "暂时无法确认状态。", "services"),
        };
        add(id, level, name, msg, action);
    }
    if snap["qq"]["needsLogin"] == true {
        add(
            "login",
            "warn",
            "QQ 连接",
            "账号已离线，请打开网关确认登录。",
            "embed",
        );
    } else if snap["qq"]["state"] == "ready" {
        add("qq", "ok", "QQ 连接", "网关已连接，账号在线。", "");
    } else {
        add(
            "qq",
            "warn",
            "QQ 连接",
            "尚未确认接收链路就绪。",
            "services",
        );
    }
    if fast {
        add(
            "fast",
            "ok",
            "快速通道",
            "本地配置已填写，未调用外部模型。",
            "",
        );
    } else {
        add(
            "fast",
            "warn",
            "快速通道",
            "未开启或模型配置不完整。",
            "config",
        );
    }
    if memory["error"].is_string() || (memory["exists"] == true && memory["integrity"] != "ok") {
        add(
            "memory",
            "error",
            "记忆库",
            "读取或完整性检查失败。保留原库，先校验备份副本。",
            "backups",
        );
    } else if memory["exists"] != true {
        add(
            "memory",
            "warn",
            "记忆库",
            "尚未连接，请核对配置路径和盘符。",
            "config",
        );
    } else {
        add("memory", "ok", "记忆库", "数据库快速完整性检查通过。", "");
    }
    if memory["extraction"]["failed"].as_u64().unwrap_or(0) > 0 {
        add(
            "failed",
            "warn",
            "记忆提取",
            "存在失败记录。请在记忆页查看原因后决定是否重试。",
            "memory",
        );
    }
    let engine = &snap["residentEngine"];
    if engine["retryReadFailed"] == true || engine["retryPending"].as_u64().unwrap_or(0) > 0 {
        add(
            "pending",
            "warn",
            "消息补写",
            "仍有待补写消息或上次补写失败，系统会按原目标库重试。",
            "memory",
        );
    }
    json!({"version":VERSION,"at":now(),"items":rows})
}
pub fn inspect(ctx: &Context, save: bool) -> Result<Value> {
    ensure!(!migration::pending(ctx), "正在迁移，请稍后再诊断");
    let s = ctx.settings();
    let repo = Path::new(txt(&s["repoRoot"]));
    let snap = ctx.run("health:snapshot", json!({"fresh":true}))?;
    let memory = db::memory(&ctx.home, repo, "memory:status", &json!({"mode":"prod"}))
        .unwrap_or_else(|_| json!({"error":"unreadable"}));
    let cfg = config::load(repo.join("config.json"));
    let f = &cfg["socialV2"]["fastPath"];
    let fast = f["enabled"] == true
        && ["apiKey", "model", "baseUrl"]
            .iter()
            .all(|&k| !txt(&f[k]).trim().is_empty());
    let job = ctx.profile_startup.lock().unwrap().clone();
    let attached = config::load(ctx.home.join("config/config.json"))["migrationOrigin"].is_string();
    ensure!(
        ctx.settings()["repoRoot"] == s["repoRoot"] && !migration::pending(ctx),
        "项目已变化，请重新检查"
    );
    let mut result = report(
        &snap,
        &job,
        &memory,
        migration::lock_state(repo),
        fast,
        ctx.safe,
        attached,
    );
    if save {
        ensure!(!ctx.test, "隔离测试不写入外部目录");
        result["exported"] = json!(false);
        if let Some(path) = rfd::FileDialog::new()
            .set_title("导出脱敏诊断报告")
            .set_file_name(format!("Dafiyu-Diagnostics-{}.json", now()))
            .add_filter("JSON", &["json"])
            .save_file()
        {
            ensure!(
                path.extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("json")),
                "请选择 JSON 文件名"
            );
            let mut file = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(path)
                .context("无法创建报告，已有文件请另取文件名")?;
            serde_json::to_writer_pretty(&mut file, &result)?;
            file.sync_all()?;
            result["exported"] = json!(true);
        }
    }
    Ok(result)
}
#[test]
fn never_forward_raw_diagnostic_values() {
    let secret = "private:123456789 SECRET_TOKEN C:\\Users\\xxx";
    let data = report(
        &json!({"services":[{"id":"bridge","state":"stopped","detail":secret}],"qq":{"label":secret},"residentEngine":{"retryPending":1}}),
        &json!({"state":"blocked","reason":secret}),
        &json!({"exists":true,"error":secret}),
        "stale",
        false,
        false,
        false,
    );
    let out = data.to_string();
    for v in ["private", "123456789", "SECRET_TOKEN", "Users"] {
        assert!(!out.contains(v));
    }
    for code in ["memory", "migration", "stale", "pending"] {
        assert!(data["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["code"] == code && i["level"] != "ok"));
    }
}
