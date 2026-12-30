use super::*;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{NewWindowResponse, WebviewBuilder},
    window::WindowBuilder,
    LogicalPosition, LogicalSize, RunEvent, WebviewUrl, WindowEvent,
};
pub fn local(url: &tauri::Url) -> bool {
    matches!(
        url.origin().ascii_serialization().as_str(),
        "http://tauri.localhost" | "https://tauri.localhost"
    )
}
const WEB_ARGS:&str="--disable-gpu --disable-software-rasterizer --disable-extensions --disable-background-networking --enable-low-end-device-mode --js-flags=--optimize-for-size";
fn show(app: &AppHandle) -> Result<()> {
    app.state::<Arc<Context>>()
        .warm_generation
        .fetch_add(1, Ordering::SeqCst);
    if let Some(win) = app.get_window("console") {
        win.show()?;
        win.unminimize()?;
        win.set_focus()?;
        return Ok(());
    }
    let ctx = app.state::<Arc<Context>>();
    // Resolve the first snapshot concurrently with WebView2 startup. The normal
    // health cache coalesces the renderer request and invalidates on writes.
    if !ctx.safe && !migration::pending(&ctx) {
        let initial = ctx.inner().clone();
        std::thread::spawn(move || {
            let _ = initial.run("health:snapshot", Value::Null);
        });
    }
    let win = WindowBuilder::new(app, "console")
        .title(if ctx.safe {
            "大肥鱼 · Rust 控制台（只读）"
        } else {
            "大肥鱼 · Rust 控制台"
        })
        .inner_size(1260., 820.)
        .min_inner_size(900., 620.)
        .center()
        .visible(false)
        .build()?;
    let mut builder = WebviewBuilder::new("main", WebviewUrl::App("index.html".into()))
        .auto_resize()
        .disable_drag_drop_handler()
        .devtools(false)
        .on_navigation(local)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .additional_browser_args(WEB_ARGS)
        .data_directory(profile(&ctx));
    if ctx.test {
        builder = builder.initialization_script(include_str!("../scripts/smoke.js"));
    }
    let size = win.inner_size()?;
    let view = win.add_child(builder, LogicalPosition::new(0., 0.), size)?;
    view.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        };
        use windows::core::Interface;
        if let Ok(web) = wv
            .controller()
            .CoreWebView2()
            .and_then(|w| w.cast::<ICoreWebView2_19>())
        {
            let _ = web.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
        }
    })?;
    if !ctx.test {
        win.show()?;
    }
    Ok(())
}
fn profile(ctx: &Context) -> PathBuf {
    if ctx.test {
        ctx.home.join("webview")
    } else {
        PathBuf::from(env::var_os("LOCALAPPDATA").unwrap_or_default()).join("DafiyuRust/Webview")
    }
}
// Watch just the local service listeners. Full WMI and HTTP checks run only
// after a change or the slower fallback refresh in the visible services page.
pub fn watch_services(ctx: Arc<Context>, view: Webview, enabled: bool) {
    let generation = ctx.watch_generation.fetch_add(1, Ordering::SeqCst) + 1;
    if !enabled || ctx.test {
        return;
    }
    std::thread::spawn(move || {
        let settings = ctx.settings();
        let ports = health::ports(Path::new(txt(&settings["repoRoot"])));
        let mut previous = None;
        let mut handles = vec![];
        let interval = config::resources(&settings).watch_ms;
        let mut stable = 0u8;
        while ctx.watch_generation.load(Ordering::SeqCst) == generation
            && !ctx.exit.load(Ordering::Relaxed)
        {
            if let Ok(map) = health::listeners() {
                let owners = ports.map(|port| map.get(&port).copied());
                let prior = previous.replace(owners);
                if prior == Some(owners) {
                    stable = stable.saturating_add(1);
                } else {
                    stable = 0;
                    let mut seen = std::collections::HashSet::new();
                    handles = owners
                        .iter()
                        .flatten()
                        .copied()
                        .filter(|pid| seen.insert(*pid))
                        .filter_map(stop::pin)
                        .collect();
                }
                if prior.is_some_and(|old| old != owners)
                    && view
                        .eval("window.dispatchEvent(new Event('dafiyu-services-changed'))")
                        .is_err()
                {
                    break;
                }
            }
            // Pinned handles wake immediately on exit even while ports are stable.
            let wait = if stable >= 8 { interval * 2 } else { interval };
            if stop::wait_for_change(&handles, wait) {
                stable = 0;
                handles.clear();
                if ctx.watch_generation.load(Ordering::SeqCst) == generation {
                    let _ = view.eval("window.dispatchEvent(new Event('dafiyu-services-changed'))");
                }
            }
        }
    });
}
// Explicit tray release always destroys the webview. Only ordinary high-performance
// closes opt into a short warm interval. Don't retain an authenticated embedded view.
fn close_window(app: &AppHandle) {
    let ctx = app.state::<Arc<Context>>().inner().clone();
    if !ctx.safe
        && !ctx.test
        && !ctx.exit.load(Ordering::Relaxed)
        && ctx.settings()["resourceMode"] == "performance"
        && ctx.embed.lock().is_ok_and(|active| active.is_empty())
        && app.get_webview("service").is_none()
    {
        if let Some(w) = app.get_window("console") {
            if w.hide().is_ok() {
                ctx.watch_generation.fetch_add(1, Ordering::SeqCst);
                let generation = ctx.warm_generation.fetch_add(1, Ordering::SeqCst) + 1;
                let handle = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(30));
                    if ctx.exit.load(Ordering::Relaxed)
                        || ctx.warm_generation.load(Ordering::SeqCst) != generation
                    {
                        return;
                    }
                    let ui = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        if ctx.warm_generation.load(Ordering::SeqCst) == generation
                            && ui
                                .get_window("console")
                                .is_some_and(|win| matches!(win.is_visible(), Ok(false)))
                        {
                            hide(&ui);
                        }
                    });
                });
                return;
            }
        }
    }
    hide(app)
}
fn hide(app: &AppHandle) {
    app.state::<Arc<Context>>()
        .warm_generation
        .fetch_add(1, Ordering::SeqCst);
    app.state::<Arc<Context>>()
        .watch_generation
        .fetch_add(1, Ordering::SeqCst);
    if let Some(w) = app.get_window("console") {
        let _ = w.destroy();
    }
    let ctx = app.state::<Arc<Context>>().inner().clone();
    std::thread::spawn(move || ctx.worker.release_idle());
}
fn quit(app: &AppHandle, stop: bool) {
    let ctx = app.state::<Arc<Context>>().inner().clone();
    if ctx.exit.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let _guard = ctx.writes.lock().unwrap();
        if stop && ctx.writable() {
            let records = health::records(&ctx.home);
            if records["bridge"]["signature"] == "dafiyu-chat.exe" {
                let s = ctx.settings();
                let repo = Path::new(txt(&s["repoRoot"]));
                let ports = health::ports(repo);
                let mut result = stop::bridge(&ctx, repo, &ports, &records["bridge"], false);
                if matches!(&result,Ok(Some(v)) if v["needsConfirm"]==true) {
                    let allow = rfd::MessageDialog::new()
                        .set_title("停止托管服务并退出")
                        .set_description("桥接正在处理任务或暂时无法确认是否空闲。继续可能中断回复或记忆写入。确定仍要停止吗？")
                        .set_buttons(rfd::MessageButtons::YesNo)
                        .show();
                    if allow == rfd::MessageDialogResult::Yes {
                        result = stop::bridge(&ctx, repo, &ports, &records["bridge"], true);
                    }
                }
                if !matches!(result,Ok(Some(v)) if v["ok"]==true) {
                    ctx.exit.store(false, Ordering::SeqCst);
                    let _ = show(&app);
                    return;
                }
            }
            let records = health::records(&ctx.home);
            if ["bridge", "snowluma"]
                .iter()
                .any(|id| records[*id]["pid"].is_u64())
            {
                // The controller rechecks the entire tree and shares its snapshot across both stops.
                if !ctx
                    .worker
                    .call("@stopOwned", Value::Null)
                    .is_ok_and(|items| {
                        items
                            .as_array()
                            .is_some_and(|a| a.iter().all(|item| item["ok"] == true))
                    })
                {
                    ctx.exit.store(false, Ordering::SeqCst);
                    let _ = show(&app);
                    rfd::MessageDialog::new()
                        .set_title("托管服务未全部停止")
                        .set_description("请在服务页核对剩余实例。可重试停止，或选择仅退出管理器。")
                        .show();
                    return;
                }
            }
        }
        ctx.worker.shutdown();
        app.exit(0);
    });
}
pub fn run(ctx: Arc<Context>) -> Result<()> {
    let mut builder = tauri::Builder::default();
    if !ctx.test {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let _ = show(app);
        }));
    }
    let app = builder
        .manage(ctx.clone())
        .invoke_handler(tauri::generate_handler![dispatch])
        .setup(move |app| {
            let h = app.handle();
            let open = MenuItem::with_id(h, "open", "打开大肥鱼控制台", true, None::<&str>)?;
            let close = MenuItem::with_id(h, "close", "收起并释放窗口内存", true, None::<&str>)?;
            let logs = MenuItem::with_id(h, "logs", "打开日志目录", true, None::<&str>)?;
            let stop = MenuItem::with_id(h, "stop", "停止托管服务并退出", !ctx.safe, None::<&str>)?;
            let exit = MenuItem::with_id(h, "exit", "仅退出管理器", true, None::<&str>)?;
            let menu = Menu::with_items(h, &[&open, &close, &logs, &stop, &exit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("大肥鱼 · Rust 控制台")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => {
                        let _ = show(app);
                    }
                    "close" => hide(app),
                    "logs" => {
                        let _ = worker::shell(
                            &app.state::<Arc<Context>>()
                                .home
                                .join("logs")
                                .to_string_lossy(),
                        );
                    }
                    "stop" => quit(app, true),
                    "exit" => quit(app, false),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if matches!(
                        e,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        let _ = show(tray.app_handle());
                    }
                })
                .build(h)?;
            migration::startup(ctx.clone());
            if !flag("--hidden") {
                show(h)?;
            }
            if ctx.test {
                let app = h.clone();
                let data = ctx.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(50));
                    if !data.exit.load(Ordering::Relaxed) {
                        let _ = fs::write(data.home.join("timeout.log"), "WebView timeout");
                        quit(&app, false);
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|win, e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                close_window(win.app_handle());
            }
        })
        .build(tauri::generate_context!())?;
    app.run(|app, e| {
        if let RunEvent::ExitRequested { api, code, .. } = e {
            if code.is_none() && !app.state::<Arc<Context>>().exit.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
    });
    Ok(())
}
fn bridge_filter(view: &Webview, token: String, port: u16) -> Result<()> {
    use webview2_com::{
        take_pwstr, Microsoft::Web::WebView2::Win32::*, WebResourceRequestedEventHandler,
    };
    use windows::core::{w, HSTRING, PWSTR};
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |wv| {
        let result = (|| -> windows::core::Result<()> {
            unsafe {
                let web = wv.controller().CoreWebView2()?;
                let origin = format!("http://127.0.0.1:{port}/");
                web.AddWebResourceRequestedFilter(
                    &HSTRING::from(format!("{origin}*")),
                    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                )?;
                let mut id = 0;
                web.add_WebResourceRequested(
                    &WebResourceRequestedEventHandler::create(Box::new(move |_, event| {
                        if let Some(event) = event {
                            let req = event.Request()?;
                            let mut uri = PWSTR::null();
                            req.Uri(&mut uri)?;
                            if take_pwstr(uri).starts_with(&origin) {
                                req.Headers()?
                                    .SetHeader(w!("x-console-token"), &HSTRING::from(&token))?;
                            }
                        }
                        Ok(())
                    })),
                    &mut id,
                )?;
            }
            Ok(())
        })();
        let _ = tx.send(result);
    })?;
    rx.recv_timeout(Duration::from_secs(4))??;
    Ok(())
}
// Verify native listeners against the same managed record as the service page.
// A port, file name or an unreadable bridge.lock is not proof of ownership.
fn bridge_owner(owner: &health::Proc, record: &Value, res: &Path) -> bool {
    let managed = owner.matches(record).then_some(owner);
    health::native_console(Some(owner), managed, res)
        || (owner.name.eq_ignore_ascii_case("node.exe") && owner.sig("bridge.js"))
}

pub fn embed(app: &AppHandle, ctx: &Context, ch: &str, p: &Value) -> Result<Value> {
    let mut current = ctx.embed.lock().unwrap();
    if ch == "embed:state" {
        return Ok(
            json!({"service":if app.get_webview("service").is_some(){Some(current.clone())}else{None}}),
        );
    }
    if ch == "embed:bounds" {
        if let Some(view) = app.get_webview("service") {
            let r = &p["rect"];
            let n = |k: &str| r[k].as_f64().unwrap_or_default().clamp(0., 20000.);
            view.set_position(LogicalPosition::new(n("x"), n("y")))?;
            view.set_size(LogicalSize::new(n("width").max(1.), n("height").max(1.)))?;
        }
        return Ok(json!({"ok":true}));
    }
    if let Some(view) = app.get_webview("service") {
        view.close()?;
    }
    current.clear();
    if ch == "embed:hide" {
        return Ok(json!({"ok":true}));
    }
    ensure!(
        ctx.writable() && ch == "embed:show",
        "只读模式无法打开服务控制台"
    );
    let name = txt(&p["service"]);
    let s = ctx.settings();
    let repo = Path::new(txt(&s["repoRoot"]));
    let port = if ctx.test {
        smoke_service(ctx)?
    } else {
        match name {
            "snowluma" => 5099,
            "bridge" => health::ports(repo)[3],
            _ => bail!("不支持的服务"),
        }
    };
    if !ctx.test {
        let map = health::listeners()?;
        let pid = map.get(&port).context("服务未监听，请先在服务页启动")?;
        let procs = health::processes(&[*pid], false)?;
        let owner = procs.get(pid).context("无法确认端口归属")?;
        if name == "bridge" {
            ensure!(
                bridge_owner(owner, &health::records(&ctx.home)["bridge"], &resources()),
                "控制台进程不匹配"
            );
        } else {
            ensure!(
                owner.sig("index.mjs")
                    && owner.path().eq_ignore_ascii_case(
                        &Path::new(txt(&s["snowlumaRoot"]))
                            .join("node.exe")
                            .to_string_lossy()
                    ),
                "SnowLuma 路径不匹配"
            );
        }
    }
    let token = if name == "bridge" {
        Some(health::token(repo).context("未找到控制台令牌")?)
    } else {
        None
    };
    let win = app.get_window("console").context("主窗口已关闭")?;
    let mut url = tauri::Url::parse(&format!("http://127.0.0.1:{port}/"))?;
    let panel = txt(&p["panel"]);
    if !panel.is_empty() {
        ensure!(name=="bridge" && matches!(panel,"social-v2"|"sessions"|"access"|"persona"|"slang"|"usage"),"不支持的控制台页面");
        url.set_fragment(Some(&format!("desktop-{panel}")));
    }
    let origin = url.origin();

    let child = WebviewBuilder::new(
        "service",
        WebviewUrl::External(tauri::Url::parse("about:blank")?),
    )
    .devtools(false)
    .disable_drag_drop_handler()
    .additional_browser_args(WEB_ARGS)
    .data_directory(profile(ctx))
    .on_navigation(move |u| u.as_str() == "about:blank" || u.origin() == origin)
    .on_new_window(|_, _| NewWindowResponse::Deny);
    // Only the fixed appearance preference crosses into embedded bridge panels.
    let child = if panel.is_empty() {
        child
    } else {
        child.initialization_script(match txt(&s["theme"]) {
            "auto" => "window.__dafiyuTheme=matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';",
            "light" => "window.__dafiyuTheme='light';",
            _ => "window.__dafiyuTheme='dark';",
        })
    };
    let view = win.add_child(
        child,
        LogicalPosition::new(0., 0.),
        LogicalSize::new(1., 1.),
    )?;
    let connect = || -> Result<()> {
        if let Some(token) = token {
            bridge_filter(&view, token, port)?;
        }
        view.navigate(url)?;
        Ok(())
    };
    if let Err(e) = connect() {
        let _ = view.close();
        return Err(e);
    }
    *current = name.to_string();
    Ok(json!({"ok":true,"running":true,"service":name,"port":port}))
}
pub fn smoke(app: AppHandle, phase: String) {
    std::thread::spawn(move || {
        if phase == "rendered" {
            std::thread::sleep(Duration::from_secs(2));
            hide(&app);
            std::thread::sleep(Duration::from_secs(6));
            let data = app.state::<Arc<Context>>();
            let _ = fs::write(
                data.home.join("tray.log"),
                data.start.elapsed().as_millis().to_string(),
            );
            if let Err(e) = show(&app) {
                let _ = fs::write(data.home.join("reopen-error.log"), e.to_string());
            }
        } else if matches!(phase.as_str(), "failed" | "reopened") {
            std::thread::sleep(Duration::from_millis(500));
            quit(&app, false);
        }
    });
}

fn smoke_service(ctx: &Context) -> Result<u16> {
    use std::io::{Read, Write};
    ensure!(ctx.test, "需要隔离环境");
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    listener.set_nonblocking(true)?;
    let home = ctx.home.clone();
    std::thread::spawn(move || {
        for _ in 0..200 {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                let mut bytes = [0; 8192];
                if let Ok(n) = stream.read(&mut bytes) {
                    let req = String::from_utf8_lossy(&bytes[..n]).to_lowercase();

                    if req.contains("x-console-token: test-only-not-a-secret") {
                        let _ = fs::write(home.join("embed-ok.log"), "ok");
                    }
                    let _=stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK");
                }
                if home.join("embed-ok.log").exists() {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(30));
        }
    });
    Ok(port)
}

#[test]
fn embedded_console_requires_managed_native_listener_or_legacy_bridge() {
    let dir = Path::new(r"C:\Demo\resources");
    let file = dir.join("dafiyu-chat.exe").to_string_lossy().to_string();
    let mut owner = health::Proc {
        process_id: 17,
        parent_process_id: 12,
        name: "dafiyu-chat.exe".into(),
        executable_path: Some(file.clone()),
        command_line: Some(format!("\"{file}\" scripts/start-bridge.mjs")),
        creation_date: Some("20261226151139.000000+480".into()),
    };
    let record = json!({"pid":17,"parentPid":12,"exe":file,"startMs":owner.start(),"signature":"dafiyu-chat.exe","cmdline":owner.cmd()});
    assert!(bridge_owner(&owner, &record, dir));
    assert!(!bridge_owner(&owner, &Value::Null, dir));
    assert!(!bridge_owner(&owner, &record, Path::new(r"C:\different")));
    for (key, val) in [
        ("pid", json!(18)),
        ("parentPid", json!(77)),
        ("startMs", json!(owner.start() + 2000)),
        ("cmdline", json!("unrelated")),
    ] {
        let mut other = record.clone();
        other[key] = val;
        assert!(!bridge_owner(&owner, &other, dir));
    }
    owner.name = "node.exe".into();
    owner.command_line = Some("node.exe src/bridge.js".into());
    assert!(bridge_owner(&owner, &Value::Null, dir));
    owner.command_line = Some("node.exe src/unrelated.js".into());
    assert!(!bridge_owner(&owner, &Value::Null, dir));
}
