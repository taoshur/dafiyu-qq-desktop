//! While the adapter sleeps, native replies own the same JSONL journal.
//! Use the JS direct session and sequence scheme so either writer can resume.
use super::*;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::time::SystemTime;

#[derive(Default)]
struct Cursor {
    stamp: Option<(u64, SystemTime)>,
    seqs: HashMap<String, u64>,
    partial: bool,
}

fn count(v: &V) -> Option<u64> {
    v.as_u64().filter(|n| *n <= 9_007_199_254_740_991)
}

fn buckets(u: &V) -> V {
    let input = count(&u["prompt_tokens"]);
    let miss = count(&u["prompt_cache_miss_tokens"]);
    let hit = count(&u["prompt_cache_hit_tokens"])
        .or_else(|| count(&u["prompt_tokens_details"]["cached_tokens"]))
        .unwrap_or_else(|| input.zip(miss).map_or(0, |(a, b)| a.saturating_sub(b)))
        .min(input.unwrap_or(u64::MAX));
    json!({"cacheHit":hit,"cacheMiss":miss.unwrap_or_else(|| input.unwrap_or(0).saturating_sub(hit)),
        "cacheWrite":0,"output":count(&u["completion_tokens"]).unwrap_or(0),
        "reasoning":count(&u["completion_tokens_details"]["reasoning_tokens"]).unwrap_or(0)})
}

impl Cursor {
    fn append(&mut self, path: &Path, job: &V) -> Result<()> {
        let b = buckets(&job["usage"]);
        if ["cacheHit", "cacheMiss", "output"]
            .iter()
            .all(|k| b[*k] == 0)
        {
            return Ok(());
        }
        let key = job["key"].as_str().ok_or("key")?;
        let channel = job["channel"].as_str().ok_or("channel")?;
        let sid = format!("direct:{channel}:{key}");
        if let Ok(meta) = fs::symlink_metadata(path) {
            if !meta.is_file() {
                return Err(err("invalid usage journal"));
            }
        }
        let mut file = fs::OpenOptions::new()
            .create(true)
            .read(true)
            .append(true)
            .open(path)
            .map_err(err)?;
        let stamp = |f: &fs::File| -> std::io::Result<_> {
            let m = f.metadata()?;
            Ok((m.len(), m.modified()?))
        };
        let current = stamp(&file).map_err(err)?;
        if self.stamp != Some(current) {
            // Reset, JS append, compaction or restart. Never carry a cursor across these.
            self.stamp = None;
            self.seqs.clear();
            self.partial = false;
            file.seek(SeekFrom::Start(0)).map_err(err)?;
            let mut reader = BufReader::new(&file);
            let mut line = Vec::new();
            while std::io::Read::take(&mut reader, 1024 * 1024)
                .read_until(b'\n', &mut line)
                .map_err(err)?
                != 0
            {
                if line.len() >= 1024 * 1024 {
                    return Err(err("oversized usage record"));
                }
                self.partial = !line.ends_with(b"\n");
                if let Ok(row) = serde_json::from_slice::<V>(&line) {
                    if let Some(id) = row["sid"].as_str().filter(|id| id.starts_with("direct:")) {
                        let seq = count(&row["seq"])
                            .unwrap_or(0)
                            .max(count(&row["maxSeq"]).unwrap_or(0));
                        let n = self.seqs.entry(id.into()).or_default();
                        *n = (*n).max(seq);
                    }
                }
                line.clear();
            }
        }
        let seq = self.seqs.get(&sid).copied().unwrap_or(0) + 1;
        let record = json!({"k":"turn","t":job["at"],"sid":sid,"key":key,"seq":seq,
            "turn":seq,"step":1,"retry":0,"model":job["model"],"provider":job["provider"],"b":b});
        let mut line = Vec::with_capacity(320);
        if self.partial {
            line.push(b'\n')
        }
        serde_json::to_writer(&mut line, &record).map_err(err)?;
        line.push(b'\n');
        self.stamp = None;
        file.write_all(&line).map_err(err)?;
        self.partial = false;
        self.seqs.insert(sid, seq);
        // A metadata failure after a successful append must never enqueue a duplicate.
        self.stamp = stamp(&file).ok();
        Ok(())
    }
}

pub(super) fn record(job: V) {
    static CURSOR: std::sync::OnceLock<std::sync::Mutex<Cursor>> = std::sync::OnceLock::new();
    let mut cursor = CURSOR
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if cursor
        .append(Path::new("state/token-usage.jsonl"), &job)
        .is_err()
    {
        if posts(job).is_err() {
            log("用量账本和暂存队列均写入失败")
        } else {
            log("用量暂存，等待账本恢复")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn direct_journal_resumes_after_js_and_compaction() {
        let path = std::env::temp_dir().join(format!("df-{}.jsonl", nonce().unwrap()));
        let mut cursor = Cursor::default();
        let job = json!({"key":"private:11","channel":"fast-reply","at":123,
            "usage":{"prompt_tokens":90,"prompt_tokens_details":{"cached_tokens":35},
            "completion_tokens":6,"completion_tokens_details":{"reasoning_tokens":4}}});
        let append = |c: &mut Cursor, n: u64| {
            c.append(&path, &job).unwrap();
            let data = fs::read_to_string(&path).unwrap();
            let v: V = serde_json::from_str(data.lines().last().unwrap()).unwrap();
            assert_eq!(v["seq"], n);
            assert_eq!(
                v["b"],
                json!({"cacheHit":35,"cacheMiss":55,"cacheWrite":0,"output":6,"reasoning":4})
            );
        };
        append(&mut cursor, 1);
        append(&mut cursor, 2);
        fs::write(
            &path,
            b"{\"k\":\"evict\",\"sid\":\"direct:fast-reply:private:11\",\"maxSeq\":8}\n{",
        )
        .unwrap();
        append(&mut cursor, 9);
        append(&mut Cursor::default(), 10);
        fs::remove_file(path).unwrap();
    }
}
