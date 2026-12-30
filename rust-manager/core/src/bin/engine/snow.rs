//! Supervise the pinned Node 24 SnowLuma worker without a second V8 runtime.
//! Windows libuv IPC uses a 16-byte header before JSON lines. Only the
//! distribution tested by service.rs uses this path; other versions run stock.
use sha2::{Digest, Sha256};
use std::{
    env, fs, io,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::windows::named_pipe::{NamedPipeServer, ServerOptions},
    process::Command,
    sync::watch,
    time::timeout,
};

fn pending(root: &Path) -> bool {
    let id = format!("{:x}", Sha256::digest(root.to_string_lossy().as_bytes()));
    let name = format!("snowluma-update-{}", &id[..16]);
    let mut paths = vec![root.join("tmp/update"), env::temp_dir().join(&name)];
    for k in ["TEMP", "TMP"] {
        if let Some(p) = env::var_os(k) {
            paths.push(PathBuf::from(p).join(&name));
        }
    }
    paths.iter().any(|d| {
        ["pending", "completed"].iter().any(
            |m| !matches!(d.join(m).symlink_metadata(),Err(e) if e.kind()==io::ErrorKind::NotFound),
        )
    })
}

async fn channel() -> io::Result<(NamedPipeServer, fs::File)> {
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| io::Error::other("no IPC nonce"))?;
    let name = format!(r"\\.\pipe\dafiyu-snow-{:032x}", u128::from_ne_bytes(nonce));
    let server = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .max_instances(1)
        .create(&name)?;
    // An inherited duplex handle occupies the unused stdin slot in this headless child.
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(0x40000000)
        .open(&name)?;
    server.connect().await?;
    Ok((server, file))
}

fn launch(root: &Path, eco: bool) -> Command {
    let mut c = Command::new(root.join("node.exe"));
    c.current_dir(root)
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .kill_on_drop(true);
    for k in [
        "DAFIYU_SNOW_STOP_KEY",
        "DAFIYU_BRIDGE_STOP_KEY",
        "NODE_OPTIONS",
        "NODE_PATH",
        "NODE_CHANNEL_FD",
        "NODE_CHANNEL_SERIALIZATION_MODE",
        "SNOWLUMA_UPDATE_ROOT",
    ] {
        c.env_remove(k);
    }
    if eco {
        c.args(["--optimize-for-size", "--max-semi-space-size=4"]);
    }
    c.arg(root.join("index.mjs"));
    c
}

async fn upstream(root: &Path, eco: bool) -> io::Result<i32> {
    Ok(launch(root, eco).status().await?.code().unwrap_or(1))
}

async fn supervise(root: &Path, eco: bool, key: String) -> io::Result<i32> {
    if pending(root) {
        return upstream(root, eco).await;
    }
    let Ok((mut pipe, client)) = channel().await else {
        return upstream(root, eco).await;
    };
    let mut worker = launch(root, eco)
        .env("SNOWLUMA_UPDATE_ROOT", root)
        .env("NODE_CHANNEL_FD", "0")
        .env("NODE_CHANNEL_SERIALIZATION_MODE", "json")
        .stdin(client)
        .spawn()?;
    let (stop, mut rx) = watch::channel(false);
    let signal = tokio::spawn(super::stop_pipe(key, stop));
    let mut connected = true;
    let mut stopping = false;
    let mut listening = true;
    let mut buffer = [0u8; 4096];
    let code = loop {
        tokio::select! {
          rc=worker.wait()=>break rc?.code().unwrap_or(1),
          result=pipe.read(&mut buffer),if connected=>{
            // The worker may report readiness or diagnostics. Ports and process
            // ownership are checked by the manager, never inferred from those bytes.
            connected=matches!(result,Ok(n) if n>0);
          },
          result=rx.changed(),if listening=>{
            listening=false;
            if result.is_err(){continue}
            stopping=true;
            let mut msg=[0u8;27];
            msg[0]=1;
            msg[8]=11;
            msg[16..].copy_from_slice(b"\"shutdown\"\n");
            let _=timeout(Duration::from_secs(1),pipe.write_all(&msg)).await;
          }
        }
    };
    signal.abort();
    drop(pipe);
    if code == 75 {
        if stopping {
            return Ok(0);
        }
        return upstream(root, eco).await;
    }
    Ok(code)
}
pub(super) async fn run(eco: bool) -> io::Result<i32> {
    let root = env::current_dir()?;
    let key = env::var("DAFIYU_SNOW_STOP_KEY").unwrap_or_default();
    if env::args_os().len() != 3
        || env::args_os().nth(2).map(PathBuf::from) != Some(root.join("index.mjs"))
        || key.len() != 32
        || !key.bytes().all(|c| c.is_ascii_hexdigit())
        || !root.join("index.mjs").is_file()
        || !root.join("node.exe").is_file()
    {
        return Err(io::Error::other("invalid snow host scope"));
    }
    supervise(&root, eco, key).await
}
