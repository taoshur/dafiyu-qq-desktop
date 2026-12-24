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
    if let Some(win) = app.get_window("console") {
        win.show()?;
        win.unminimize()?;
        win.set_focus()?;
        return Ok(());
    }
    let ctx = app.state::<Arc<Context>>();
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
fn hide(app: &AppHandle) {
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
            let _ = ctx.worker.call("@stopOwned", Value::Null);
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
            if !flag("--hidden") {
                show(h)?;
            }
            if !ctx.safe && !ctx.test {
                service::schedule(ctx.clone());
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
                hide(win.app_handle());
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
    let port = if ctx.test {
        smoke_service(ctx)?
    } else {
        match name {
            "snowluma" => 5099,
            "bridge" => 3100,
            _ => bail!("不支持的服务"),
        }
    };
    let s = ctx.settings();
    let repo = Path::new(txt(&s["repoRoot"]));
    if !ctx.test {
        let map = health::listeners()?;
        let pid = map.get(&port).context("服务未监听，请先在服务页启动")?;
        let procs = health::processes(&[*pid], false)?;
        let owner = procs.get(pid).context("无法确认端口归属")?;
        if name == "bridge" {
            ensure!(
                owner.sig("bridge.js") && owner.name.eq_ignore_ascii_case("node.exe"),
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
    let win = app.get_window("console").context("主窗口已关闭")?;
    let url = tauri::Url::parse(&format!("http://127.0.0.1:{port}/"))?;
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
    let view = win.add_child(
        child,
        LogicalPosition::new(0., 0.),
        LogicalSize::new(1., 1.),
    )?;
    if name == "bridge" {
        bridge_filter(
            &view,
            health::token(repo).context("未找到控制台令牌")?,
            port,
        )?;
    }
    view.navigate(url)?;
    *current = name.to_string();
    Ok(json!({"ok":true,"running":true,"service":name}))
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
