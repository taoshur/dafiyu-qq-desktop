//! The renderer can request one explicit state change, never a URL or a token.
use super::*;

fn intended(record: &Value, request: &Value) -> bool {
    request["paused"].is_boolean()
        && request["pid"].as_u64().is_some_and(|id| id > 0)
        && request["startMs"].as_i64().is_some_and(|v| v > 0)
        && record["resident"] == true
        && record["pid"] == request["pid"]
        && record["startMs"] == request["startMs"]
}

pub(super) fn endpoint(ctx: &Context, request: &Value) -> Result<(u16, String)> {
    let settings = ctx.settings();
    ensure!(
        !ctx.test
            && ctx.writable()
            && !migration::pending(ctx)
            && settings["controlEnabled"] == true,
        "当前不能控制自动回复"
    );
    let repo = Path::new(txt(&settings["repoRoot"]));
    let record = health::records(&ctx.home)["bridge"].clone();
    ensure!(intended(&record, request), "桥接已变化，请刷新后再试");
    let port = health::ports(repo)[3];
    let pid = *health::listeners()?.get(&port).context("请先启动大肥鱼")?;
    let procs = health::processes(&[pid], false)?;
    let owned = procs.get(&pid).filter(|p| p.matches(&record));
    ensure!(
        health::native_console(owned, owned, &resources()),
        "仅支持本机托管的桥接"
    );
    let token = health::token(repo).context("控制台尚未就绪")?;
    ensure!(
        health::listeners()?.get(&port) == Some(&pid)
            && health::records(&ctx.home)["bridge"] == record,
        "桥接已切换"
    );
    Ok((port,token))
}

pub fn probe(ctx: &Context, request: &Value) -> Result<Value> {
    let (port,token) = {
        let _write = ctx.writes.lock().unwrap();
        ensure!(ctx.settings()["embeddedHarness"] == true, "请先启用内置 DSH 并重启回复服务");
        endpoint(ctx, &json!({"pid":request["pid"],"startMs":request["startMs"],"paused":false}))?
    };
    let mut res = health::local(70000)
        .post(format!("http://127.0.0.1:{port}/api/harness/probe"))
        .header("x-console-token", token)
        .send_json(json!({})).context("内置 DSH 检查失败，请确认已重启回复服务")?;
    ensure!(res.status().is_success(), "请先重启回复服务再检查");
    let result: Value = res.body_mut().with_config().limit(4096).read_json()?;
    ensure!(result["ok"] == true && result["preset"] == true, "内置 DSH 或 QQ 预设尚未就绪");
    *ctx.snapshot.lock().unwrap() = None;
    Ok(json!({"ok":true}))
}

pub fn pause(ctx: &Context, request: &Value) -> Result<Value> {
    let _write = ctx.writes.lock().unwrap();
    let (port,token) = endpoint(ctx,request)?;
    let desired=&request["paused"];
    *ctx.snapshot.lock().unwrap() = None;
    let mut res = health::local(8500)
        .post(format!("http://127.0.0.1:{port}/api/socialV2/activity"))
        .header("x-console-token", token)
        .send_json(json!({"paused":desired}))
        .context("未收到确认，请刷新状态")?;
    ensure!(res.status().is_success(), "当前桥接未接受请求");
    let result: Value = res.body_mut().with_config().limit(4096).read_json()?;
    ensure!(
        result["ok"] == true && result["paused"] == *desired,
        "自动回复状态未确认"
    );
    *ctx.snapshot.lock().unwrap() = None;
    Ok(json!({"paused":desired}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pause_requires_explicit_state_and_current_instance() {
        let rec = json!({"resident":true,"pid":8,"startMs":456});
        assert!(intended(
            &rec,
            &json!({"paused":false,"pid":8,"startMs":456})
        ));
        for v in [
            json!({}),
            json!({"paused":true,"pid":8,"startMs":123}),
            json!({"paused":"true","pid":8,"startMs":456}),
        ] {
            assert!(!intended(&rec, &v))
        }
    }
}
