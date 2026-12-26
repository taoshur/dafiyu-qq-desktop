//! A local, single-purpose cooperative exit signal. Never expose a network endpoint.
//! Only the manager-held launch key and the current bridge PID can address this instance.
use super::*;
use napi_derive::napi;
use std::os::windows::io::AsRawHandle;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::windows::named_pipe::{ClientOptions, ServerOptions},
    time::timeout,
};
use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;

fn pipe_name(pid: u32) -> String {
    format!(r"\\.\pipe\dafiyu-bridge-stop-v1-{pid}")
}
fn valid_key(key: &str) -> bool {
    key.len() == 32 && key.bytes().all(|b| b.is_ascii_hexdigit())
}

#[napi]
pub async fn wait_bridge_stop(key: String) -> Result<()> {
    if !valid_key(&key) {
        return Err(err("invalid launch key"));
    }
    let mut server = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .max_instances(1)
        .create(pipe_name(std::process::id()))
        .map_err(err)?;
    loop {
        server.connect().await.map_err(err)?;
        let mut buf = [0u8; 32];
        if matches!(
            timeout(Duration::from_millis(350), server.read_exact(&mut buf)).await,
            Ok(Ok(_))
        ) && buf == key.as_bytes()
        {
            // The controller checks that the processes actually exited before reporting success.
            let _ = server.write_all(b"1").await;
            return Ok(());
        }
        let _ = server.disconnect();
    }
}

#[napi]
pub async fn request_bridge_stop(pid: u32, key: String) -> bool {
    if pid == 0 || !valid_key(&key) {
        return false;
    }
    timeout(Duration::from_millis(500), async {
        let mut client = ClientOptions::new().open(pipe_name(pid)).ok()?;
        let mut server_pid = 0;
        // Do not disclose the launch key to another process that squatted on the name.
        if unsafe { GetNamedPipeServerProcessId(client.as_raw_handle(), &mut server_pid) } == 0
            || server_pid != pid
        {
            return None;
        }
        client.write_all(key.as_bytes()).await.ok()?;
        let mut ack = [0u8; 1];
        client.read_exact(&mut ack).await.ok()?;
        (ack == *b"1").then_some(())
    })
    .await
    .is_ok_and(|v| v.is_some())
}

// The supervisor and the bridge must agree on the local endpoint, even when
// Windows allocated the usual port to an unrelated outgoing connection.
#[napi]
pub fn local_relay_port(base: String, overridden: String) -> Result<u32> {
    crate::relay_io::local_port(&base,&overridden).map_err(err)
}

// Wait on kernel objects without a JS poll per child. The controller still checks every PID.
#[napi]
pub async fn wait_for_exit(pids: Vec<u32>, timeout_ms: u32) -> Result<bool> {
    if pids.is_empty() || pids.len() > 64 || timeout_ms > 120000 || pids.contains(&0) {
        return Ok(false);
    }
    tokio::task::spawn_blocking(move || {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, WAIT_FAILED},
            System::Threading::{OpenProcess, WaitForMultipleObjects, PROCESS_SYNCHRONIZE},
        };
        let mut handles = Vec::with_capacity(pids.len());
        let mut ok = true;
        unsafe {
            for pid in pids {
                let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
                if handle.is_null() {
                    if GetLastError() != ERROR_INVALID_PARAMETER {
                        ok = false;
                        break;
                    }
                } else {
                    handles.push(handle)
                }
            }
            if ok && !handles.is_empty() {
                ok = WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 1, timeout_ms)
                    != WAIT_FAILED;
            }
            for handle in handles {
                CloseHandle(handle);
            }
        }
        ok
    })
    .await
    .map_err(|_| err("process wait failed"))
}

// Managed mode only. The Node launcher owns the console entry point, not the restart loop.
// This type is deliberately tied to the local bridge entry, never a generic command runner.
#[napi]
pub struct ManagedBridge {
    pid: std::sync::atomic::AtomicU32,
    exit: tokio::sync::watch::Sender<bool>,
}
#[napi]
impl ManagedBridge {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            pid: 0.into(),
            exit: tokio::sync::watch::channel(false).0,
        }
    }
    #[napi]
    pub fn stop(&self) -> u32 {
        self.exit.send_replace(true);
        self.pid.load(std::sync::atomic::Ordering::SeqCst)
    }
    #[napi]
    pub async fn supervise(&self, exe: String, root: String, key: String) -> Result<u32> {
        use std::{path::Path, sync::atomic::Ordering};
        let mut exit = self.exit.subscribe();
        let entry = Path::new(&root).join("src/bridge.js");
        if !valid_key(&key)
            || !entry.is_file()
            || !entry.is_absolute()
            || std::env::current_exe()
                .map_err(err)?
                .canonicalize()
                .map_err(err)?
                != Path::new(&exe).canonicalize().map_err(err)?
        {
            return Err(err("invalid managed entry"));
        }
        let mut failures = 0u32;
        loop {
            if *exit.borrow() {
                return Ok(0);
            }
            let start = std::time::Instant::now();
            let mut child = tokio::process::Command::new(&exe)
                .arg(&entry)
                .current_dir(&root)
                .env("DAFIYU_BRIDGE_STOP_KEY", &key)
                .spawn()
                .map_err(|_| err("bridge launch failed"))?;
            self.pid
                .store(child.id().unwrap_or_default(), Ordering::SeqCst);
            let status = tokio::select! {
             _=exit.changed()=>{let _=child.kill().await;return Ok(0)},
             r=child.wait()=>r.map_err(|_|err("bridge wait failed"))?
            };
            self.pid.store(0, Ordering::SeqCst);
            match status.code() {
                Some(23) => return Ok(0),
                Some(2) => return Ok(2),
                Some(0) => failures = 0,
                _ if start.elapsed().as_secs() < 30 => failures = (failures + 1).min(5),
                _ => failures = 0,
            }
            let delay = (5u64 << failures.saturating_sub(1)).min(60);
            eprintln!("[start] bridge exited ({status}), restarting in {delay}s");
            tokio::select! {_=exit.changed()=>return Ok(0),_=tokio::time::sleep(Duration::from_secs(delay))=>{}}
        }
    }
}
