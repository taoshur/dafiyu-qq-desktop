//! Full bridge launcher. Only valid beside the shipped runtime.
use std::{
    env, fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tokio::{
    process::Command,
    time::{sleep, timeout},
};
#[path = "../../relay_io.rs"]
pub(super) mod relay_io;
fn var(name: &str) -> String {
    env::var(name).unwrap_or_default()
}
fn launch(node: &Path, entry: &Path) -> Command {
    let mut c = Command::new(node);
    c.arg(entry)
        .creation_flags(0x08000000)
        .kill_on_drop(true)
        .env_remove("NODE_PATH")
        .env_remove("NODE_OPTIONS")
        .env_remove("DAFIYU_BRIDGE_STOP_KEY");
    c
}
pub async fn run(full: bool) -> Result<i32, Box<dyn std::error::Error>> {
    let root = env::current_dir()?;
    let exe = env::current_exe()?;
    let resources = exe.parent().ok_or("missing resources")?;
    let node = resources.join("SnowLuma/node.exe");
    let script = "scripts/start-bridge.mjs";
    let key = var("DAFIYU_BRIDGE_STOP_KEY");
    if key.len() != 32
        || !key.bytes().all(|c| c.is_ascii_hexdigit())
        || env::args_os().nth(1).map(PathBuf::from) != Some(root.join(script))
        || fs::read(root.join(script))? != fs::read(resources.join("qq-bridge").join(script))?
        || !matches!(var("DSH_PROXY_HOST").as_str(), "" | "127.0.0.1")
    {
        return Err("not a managed launch".into());
    }
    let adapter = resources.join("full-engine.mjs");
    if full {
        let ok = timeout(
            Duration::from_secs(8),
            launch(&node, &adapter)
                .arg("--check-contract")
                .env("DAFIYU_NATIVE", "1")
                .status(),
        )
        .await??;
        if !ok.success() {
            return Err("full bridge adapter mismatch".into());
        }
    }
    let data = fs::read_to_string(root.join("config.json"))?;
    let cfg: serde_json::Value = serde_json::from_str(data.trim_start_matches('\u{feff}'))?;
    let port = relay_io::local_port(
        cfg["dsh"]["baseUrl"].as_str().unwrap_or(""),
        &var("DSH_PROXY_PORT"),
    )?;
    let target = match var("DSH_PROXY_TARGET").as_str() {
        "" => 0,
        v => v.parse::<u16>()?,
    };
    let _relay = relay_io::start(port, target.into(), var("DAFIYU_DSH_EXE")).await?;
    // Retain the project's ACL setup. Never pass the stop capability to it.
    let acl = root.join("scripts/harden-state-acl.mjs");
    if acl.is_file() {
        let _ = timeout(
            Duration::from_secs(8),
            launch(&node, &acl).arg("--quiet").status(),
        )
        .await;
    }
    let entry = root.join("src/bridge.js");
    let mut failures = 0u32;
    loop {
        let start = Instant::now();
        let mut worker = if full {
            let mut cmd = launch(&node, Path::new("--import"));
            cmd.arg(
                url::Url::from_file_path(&adapter)
                    .map_err(|_| "invalid adapter path")?
                    .as_str(),
            )
            .arg(&entry)
            .env("DAFIYU_NATIVE", "1");
            cmd
        } else {
            launch(&node, &entry)
        };
        let code = worker
            .env("DAFIYU_BRIDGE_STOP_KEY", &key)
            .status()
            .await?
            .code();
        match code {
            Some(23) => return Ok(0),
            Some(78) if full => return Ok(78),
            Some(2) => return Ok(2),
            Some(0) => failures = 0,
            _ if start.elapsed() < Duration::from_secs(30) => failures = (failures + 1).min(5),
            _ => failures = 0,
        }
        sleep(Duration::from_secs(
            (5u64 << failures.saturating_sub(1)).min(60),
        ))
        .await;
    }
}
