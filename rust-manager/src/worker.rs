use super::*;
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
};

type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>>;
struct Session {
    child: Child,
    input: ChildStdin,
    pending: Pending,
    last_use: Instant,
}
pub struct Worker {
    home: PathBuf,
    resources: PathBuf,
    safe: bool,
    seq: AtomicU64,
    session: Mutex<Option<Session>>,
}
impl Worker {
    pub fn new(home: &Path, resources: &Path, safe: bool) -> Self {
        Self {
            home: home.to_owned(),
            resources: resources.to_owned(),
            safe,
            seq: AtomicU64::new(1),
            session: Mutex::new(None),
        }
    }
    fn spawn(&self) -> Result<Session> {
        let bin = self.resources.join("SnowLuma");
        let mut paths = vec![bin.clone()];
        paths.extend(env::split_paths(&env::var_os("PATH").unwrap_or_default()));
        let mut child = Command::new(bin.join("node.exe"))
            .arg("--no-warnings")
            .arg(self.resources.join("compat/worker.cjs"))
            .current_dir(self.resources.join("compat"))
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env("PATH", env::join_paths(paths)?)
            .env("DF_HOME", &self.home)
            .env("DF_MANAGER", env::current_exe()?)
            .env("DF_READONLY", if self.safe { "1" } else { "0" })
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .context("无法启动兼容组件")?;
        let input = child.stdin.take().context("组件输入不可用")?;
        let output = child.stdout.take().context("组件输出不可用")?;
        let pending: Pending = Default::default();
        let replies = pending.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(output)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if let Ok(msg) = serde_json::from_str::<Value>(&line) {
                    if let Some(id) = msg["id"].as_u64() {
                        if let Some(tx) = replies.lock().unwrap().remove(&id) {
                            let _ = tx.send(msg);
                        }
                    }
                }
            }
            replies.lock().unwrap().clear();
        });
        Ok(Session {
            child,
            input,
            pending,
            last_use: Instant::now(),
        })
    }
    pub fn call(&self, ch: &str, p: Value) -> Result<Value> {
        let id = self.seq.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        let pending = {
            let mut lock = self.session.lock().unwrap();
            if lock
                .as_mut()
                .is_some_and(|s| s.child.try_wait().ok().flatten().is_some())
            {
                *lock = None;
            }
            if lock.is_none() {
                *lock = Some(self.spawn()?);
            }
            let s = lock.as_mut().unwrap();
            s.last_use = Instant::now();
            s.pending.lock().unwrap().insert(id, tx);
            if let Err(e) = writeln!(s.input, "{}", json!({"id":id,"channel":ch,"payload":p})) {
                s.pending.lock().unwrap().remove(&id);
                return Err(e.into());
            }
            s.pending.clone()
        };
        let timeout = match ch {
            "@singing" => 2,
            "@ping" => 8,
            "migration:apply" => 1200,
            _ => 600,
        };
        let reply = rx.recv_timeout(Duration::from_secs(timeout));
        if reply.is_err() {
            pending.lock().unwrap().remove(&id);
        }
        let mut value = reply.context("组件超时或已退出，操作没有自动重试")?;
        if let Some(message) = value["error"].as_str() {
            bail!("{message}");
        }
        Ok(value["result"].take())
    }
    pub fn absent(&self) -> bool {
        self.session.lock().unwrap().is_none()
    }
    pub fn release_idle(&self) {
        self.reap(Duration::ZERO);
    }
    pub fn reap(&self, minimum: Duration) {
        // Reserve the session until the worker confirms that its background
        // jobs, active review and installation leases have ended.
        let Ok(mut lock) = self.session.try_lock() else {
            return;
        };
        let Some(s) = lock.as_mut() else { return };
        if s.last_use.elapsed() < minimum || !s.pending.lock().unwrap().is_empty() {
            return;
        }
        let id = self.seq.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        s.pending.lock().unwrap().insert(id, tx);
        let sent = writeln!(
            s.input,
            "{}",
            json!({"id":id,"channel":"@idle","payload":{"hidden":minimum.is_zero()}})
        )
        .is_ok();
        let idle = sent
            && rx
                .recv_timeout(Duration::from_millis(200))
                .is_ok_and(|reply| reply["result"] == true);
        s.pending.lock().unwrap().remove(&id);
        if idle {
            if let Some(mut session) = lock.take() {
                drop(session.input);
                drop(lock);
                let _ = session.child.wait();
            }
        }
    }
    pub fn shutdown(&self) {
        if let Some(s) = self.session.lock().unwrap().take() {
            drop(s.input);
            let mut child = s.child;
            for _ in 0..20 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
pub fn platform(op: &str) -> Result<()> {
    use std::io::Read;
    let mut bytes = vec![];
    std::io::stdin().take(1048576).read_to_end(&mut bytes)?;
    match op {
        "service-tree" => {
            let home = PathBuf::from(env::var_os("DF_HOME").context("缺少控制中心目录")?);
            let rows = health::service_tree(&home)?;
            serde_json::to_writer(std::io::stdout().lock(), &rows)?;
        }
        "protect" | "unprotect" => {
            use std::ptr::{null, null_mut};
            use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
            let src = CRYPT_INTEGER_BLOB {
                cbData: bytes.len() as u32,
                pbData: bytes.as_mut_ptr(),
            };
            let mut out = CRYPT_INTEGER_BLOB::default();
            unsafe {
                let ok = if op == "protect" {
                    CryptProtectData(
                        &src,
                        null(),
                        null(),
                        null_mut(),
                        null(),
                        CRYPTPROTECT_UI_FORBIDDEN,
                        &mut out,
                    )
                } else {
                    CryptUnprotectData(
                        &src,
                        null_mut(),
                        null(),
                        null_mut(),
                        null(),
                        CRYPTPROTECT_UI_FORBIDDEN,
                        &mut out,
                    )
                };
                ensure!(ok != 0 && !out.pbData.is_null(), "Windows 数据保护不可用");
                let result = std::io::stdout()
                    .write_all(std::slice::from_raw_parts(out.pbData, out.cbData as usize));
                LocalFree(out.pbData.cast());
                result?;
            }
        }
        "save" | "pick" => {
            let opts: Value = serde_json::from_slice(&bytes)?;
            let mut dlg = rfd::FileDialog::new().set_title(txt(&opts["title"]));
            if let Some(ext) = opts["filters"][0]["extensions"].as_array() {
                dlg = dlg.add_filter(
                    txt(&opts["filters"][0]["name"]),
                    &ext.iter().map(txt).collect::<Vec<_>>(),
                );
            }
            let path = if op == "save" {
                dlg.set_file_name(txt(&opts["defaultPath"])).save_file()
            } else if opts["properties"][0] == "openDirectory" {
                dlg.pick_folder()
            } else {
                dlg.pick_file()
            };
            let result = json!({"canceled":path.is_none(),"filePath":path,"filePaths":path.iter().collect::<Vec<_>>()});
            std::io::stdout().write_all(result.to_string().as_bytes())?;
        }
        "audio" => {
            let path = PathBuf::from(String::from_utf8(bytes)?).canonicalize()?;
            ensure!(
                path.is_file()
                    && matches!(
                        path.extension()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_lowercase()
                            .as_str(),
                        "wav" | "mp3" | "aac" | "flac" | "m4a" | "ogg" | "opus"
                    ),
                "不支持的音频"
            );
            shell(&path.to_string_lossy())?;
        }
        _ => bail!("未知平台命令"),
    }
    Ok(())
}
pub fn shell(target: &str) -> Result<()> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let wide: Vec<u16> = target.encode_utf16().chain([0]).collect();
    unsafe {
        ensure!(
            ShellExecuteW(
                std::ptr::null_mut(),
                std::ptr::null(),
                wide.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1
            ) as isize
                > 32,
            "无法打开目标"
        );
    }
    Ok(())
}
