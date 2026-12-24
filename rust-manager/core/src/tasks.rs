use super::*;
use napi_derive::napi;
use std::process::Stdio;
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};

// Heavy inference jobs share a lane inside each host. No shell, no stdin.
// Child pipes must drain concurrently or ffmpeg/python may block on stderr.
static HEAVY: Semaphore = Semaphore::const_new(1);
static LIGHT: Semaphore = Semaphore::const_new(2);
static ADMIT: Semaphore = Semaphore::const_new(20);
async fn drain(mut stream: impl AsyncRead + Unpin, cap: usize) -> Result<String> {
    let mut out = Vec::new();
    let mut chunk = [0; 8192];
    loop {
        let n = stream.read(&mut chunk).await.map_err(err)?;
        if n == 0 {
            break;
        }
        if out.len() + n > cap {
            return Err(err("工具输出超过上限"));
        }
        out.extend_from_slice(&chunk[..n]);
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}
#[napi]
pub async fn run_task(kind: String, exe: String, args: Vec<String>, opts: V) -> Result<V> {
    let lane = match kind.as_str() {
        "draw" | "cover" | "voice" => &HEAVY,
        "douyin" | "probe" => &LIGHT,
        _ => return Err(err("无效任务")),
    };
    let _admission = ADMIT.try_acquire().map_err(|_| err("任务队列已满"))?;
    let ms = opts["timeout"].as_u64().unwrap_or(120000).clamp(1, 3600000);
    let cap = opts["maxBuffer"]
        .as_u64()
        .unwrap_or(1 << 20)
        .clamp(1, 16 << 20) as usize;
    let run = async {
        let _permit = lane.acquire().await.map_err(err)?;
        let mut cmd = Command::new(exe);
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        if let Some(cwd) = opts["cwd"].as_str() {
            cmd.current_dir(cwd);
        }
        if let Some(env) = opts["env"].as_object() {
            cmd.env_clear();
            for (k, v) in env {
                if let Some(t) = v.as_str() {
                    cmd.env(k, t);
                }
            }
        }
        let mut child = cmd.spawn().map_err(err)?;
        let out = child.stdout.take().ok_or_else(|| err("stdout"))?;
        let stderr = child.stderr.take().ok_or_else(|| err("stderr"))?;
        let (status, stdout, stderr) = tokio::try_join!(
            async { child.wait().await.map_err(err) },
            drain(out, cap),
            drain(stderr, cap)
        )?;
        Ok(json!({"code":status.code().unwrap_or(-1),"stdout":stdout,"stderr":stderr}))
    };
    timeout(Duration::from_millis(ms), run)
        .await
        .map_err(|_| err("TASK_TIMEOUT"))?
}
