//! Coalesce hot conversation deltas; keep the existing single JSON checkpoint on disk.
use super::*;
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{BufWriter, Write},
    path::PathBuf,
    sync::{Arc, Condvar},
};
type Entries = BTreeMap<String, Arc<str>>;
struct Batch {
    paused: bool,
    entries: Entries,
}
#[derive(Default)]
struct State {
    next: Option<Batch>,
    writing: bool,
    closed: bool,
    error: bool,
}
#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    ready: Condvar,
}
fn persist(file: &PathBuf, b: Batch) -> std::io::Result<()> {
    let tmp = file.with_extension(format!(
        "{}.{}.tmp",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let out = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let result = (|| {
        let mut out = BufWriter::new(out);
        write!(out, "{{\"paused\":{},\"conversations\":{{", b.paused)?;
        for (i, (k, v)) in b.entries.iter().enumerate() {
            if i != 0 {
                out.write_all(b",")?
            }
            serde_json::to_writer(&mut out, k)?;
            out.write_all(b":")?;
            out.write_all(v.as_bytes())?;
        }
        out.write_all(b"}}\n")?;
        out.flush()?;
        out.get_ref().sync_all()?;
        drop(out);
        for _ in 0..3 {
            if fs::rename(&tmp, file).is_ok() {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        fs::rename(&tmp, file)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
#[napi]
pub struct SessionStore {
    shared: Arc<Shared>,
    cache: Mutex<Option<Entries>>,
    thread: Option<std::thread::JoinHandle<()>>,
}
#[napi]
impl SessionStore {
    #[napi(constructor)]
    pub fn new(file: String) -> Result<Self> {
        let file = PathBuf::from(file);
        let shared = Arc::new(Shared::default());
        let runner = shared.clone();
        let thread = std::thread::Builder::new()
            .name("session-checkpoint".into())
            .spawn(move || loop {
                let mut lock = runner.state.lock().unwrap();
                while lock.next.is_none() && !lock.closed {
                    lock = runner.ready.wait(lock).unwrap();
                }
                let Some(batch) = lock.next.take() else { break };
                lock.writing = true;
                drop(lock);
                let failed = persist(&file, batch).is_err();
                let mut lock = runner.state.lock().unwrap();
                lock.writing = false;
                lock.error = failed;
                runner.ready.notify_all();
            })
            .map_err(err)?;
        Ok(Self {
            shared,
            cache: Mutex::new(None),
            thread: Some(thread),
        })
    }
    #[napi]
    pub fn save(&self, paused: bool, full: bool, parts: Vec<(String, String)>) -> Result<bool> {
        let mut cache = self.cache.lock().map_err(|_| err("cache lock"))?;
        if !full && cache.is_none() {
            return Ok(false);
        }
        if full {
            *cache = Some(Entries::new())
        }
        let current = cache.as_mut().unwrap();
        for (key, raw) in parts {
            current.insert(key, Arc::from(raw));
        }
        let large = current.len() > 512
            || current.values().map(|v| v.len()).sum::<usize>() > 8 * 1024 * 1024;
        let entries = if large {
            cache.take().unwrap()
        } else {
            current.clone()
        };
        let mut lock = self.shared.state.lock().map_err(|_| err("session lock"))?;
        let failed = lock.error;
        lock.next = Some(Batch { paused, entries });
        self.shared.ready.notify_all();
        drop(lock);
        if failed {
            self.flush()?
        }
        Ok(true)
    }
    #[napi]
    pub fn flush(&self) -> Result<()> {
        let mut lock = self.shared.state.lock().map_err(|_| err("session lock"))?;
        while lock.next.is_some() || lock.writing {
            lock = self
                .shared
                .ready
                .wait(lock)
                .map_err(|_| err("session wait"))?;
        }
        if lock.error {
            return Err(err("session checkpoint failed"));
        }
        Ok(())
    }
    #[napi]
    pub fn trim(&self) {
        if let Ok(mut cache) = self.cache.lock() {
            *cache = None
        }
    }
}
impl Drop for SessionStore {
    fn drop(&mut self) {
        if let Ok(mut state) = self.shared.state.lock() {
            state.closed = true;
            self.shared.ready.notify_all()
        }
        if let Some(worker) = self.thread.take() {
            let _ = worker.join();
        }
    }
}
