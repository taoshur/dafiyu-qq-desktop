//! Read the bridge's append-only JSONL locally. Keep only deduplication keys,
//! latest sequence numbers and today's numeric charges, never message content.
use super::*;
use chrono::{Datelike, Local, Timelike, Utc};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    time::SystemTime,
};
const DEFAULTS: &str = include_str!("../prices.tmp");
const LIMIT: u64 = 32 * 1024 * 1024;

#[derive(PartialEq, Eq)]
struct Stamp {
    id: (u32, u32, u32),
    len: u64,
    modified: SystemTime,
}
fn stamp(f: &File) -> Result<Stamp> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let m = f.metadata()?;
    ensure!(m.is_file() && m.len() <= LIMIT, "用量文件过大或格式异常");
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // The borrowed handle stays open throughout the call.
    if unsafe { GetFileInformationByHandle(f.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(Stamp {
        id: (
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
        ),
        len: m.len(),
        modified: m.modified()?,
    })
}
fn open(path: &Path) -> Result<File> {
    ensure!(fs::symlink_metadata(path)?.is_file(), "用量文件格式异常");
    Ok(File::open(path)?)
}

fn number(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str()?.trim().parse().ok())
        .filter(|x| x.is_finite())
}
struct Price(Value);
impl Price {
    fn new(custom: &Value) -> Result<Self> {
        let mut t: Value = serde_json::from_str(DEFAULTS)?;
        for k in ["holidays", "peakWindows", "peakWeekdays"] {
            if custom[k].is_array() {
                t[k] = custom[k].clone()
            }
        }
        for k in ["unit", "peakMultiplier"] {
            if custom[k].as_f64().is_some_and(|x| x > 0.) {
                t[k] = custom[k].clone()
            }
        }
        if custom["symbol"].is_string() {
            t["symbol"] = custom["symbol"].clone()
        }
        let fallback = t["models"][txt(&t["fallbackModel"])]["off"].clone();
        if let Some(models) = custom["models"].as_object() {
            for (name, model) in models.iter().filter(|(_, m)| m.is_object()) {
                let base = &t["models"][name]["off"];
                let mut rates = if base.is_object() {
                    base.clone()
                } else {
                    fallback.clone()
                };
                let given = &model["off"];
                for k in ["cacheHit", "cacheMiss", "cacheWrite", "output"] {
                    if let Some(n) = number(&given[k]) {
                        rates[k] = json!(n)
                    }
                }
                if given["cacheWrite"].as_f64().is_none() {
                    rates["cacheWrite"] = rates["cacheMiss"].clone()
                }
                t["models"][name] = json!({"off":rates});
            }
        }
        if let Some(k) = custom["fallbackModel"].as_str() {
            if t["models"][k].is_object() {
                t["fallbackModel"] = json!(k)
            }
        }
        Ok(Self(t))
    }
    fn charge(&self, r: &Value, at: i64) -> Charge {
        let t = &self.0;
        let rates = &t["models"][txt(&r["model"]).trim()]["off"];
        let rates = if rates.is_object() {
            rates
        } else {
            &t["models"][txt(&t["fallbackModel"])]["off"]
        };
        let bj = chrono::DateTime::<Utc>::from_timestamp_millis(at).unwrap()
            + chrono::Duration::hours(8);
        let hour = bj.hour() as f64;
        let peak=t["peakWeekdays"].as_array().unwrap().contains(&json!(bj.weekday().number_from_monday()))
   && !t["holidays"].as_array().unwrap().contains(&json!(bj.date_naive().to_string()))
   && t["peakWindows"].as_array().unwrap().iter().any(|p|matches!((p[0].as_f64(),p[1].as_f64()),(Some(start),Some(end)) if start<=hour && hour<end));
        let factor = if peak {
            t["peakMultiplier"].as_f64().unwrap()
        } else {
            1.
        };
        let mut tokens = 0u64;
        let mut cost = 0.;
        let mut hit = 0;
        let mut input = 0u64;
        for keys in [
            &["cacheHit", "cacheReadTokens"][..],
            &["cacheMiss", "uncachedInputTokens", "inputTokens"],
            &["cacheWrite", "cacheWriteTokens"],
            &["output", "outputTokens"],
        ] {
            let n = keys
                .iter()
                .filter_map(|&k| number(&r["b"][k]))
                .find(|x| *x > 0.)
                .unwrap_or(0.)
                .round() as u64;
            if keys[0] == "cacheHit" {
                hit = n;
            }
            if keys[0] != "output" {
                input = input.saturating_add(n);
            }
            tokens = tokens.saturating_add(n);
            cost += (n as f64 / t["unit"].as_f64().unwrap())
                * (rates[keys[0]].as_f64().unwrap() * factor);
        }
        let channel = match txt(&r["provider"]) {
            "deepseek-account" => 0,
            "deepseek-official" | "api.deepseek.com" => 1,
            _ => 2,
        };
        Charge {
            tokens,
            cost,
            hit,
            input,
            channel,
        }
    }
}
struct Charge {
    tokens: u64,
    cost: f64,
    hit: u64,
    input: u64,
    channel: usize,
}
#[derive(Default)]
struct Ledger {
    samples: HashMap<(String, i64, i64, i64), (i64, Option<Charge>, Option<usize>)>,
    // Local calendar days, oldest first. Reuse the same sequence dedup as billing.
    requests_by_day: [usize; 7],
    hit: u128,
    input: u128,
    estimates: [f64; 3],
    tokens: u128,
    cost: f64,
    requests: usize,
    partial: bool,
    future: Option<i64>,
}
impl Ledger {
    fn apply(&mut self, line: &[u8], price: &Price, now: i64, day: chrono::NaiveDate) {
        if line.is_empty() {
            return;
        }
        let Ok(row) = serde_json::from_slice::<Value>(line) else {
            self.partial = true;
            return;
        };
        let Some(sid) = row["sid"].as_str().filter(|s| !s.is_empty()) else {
            return;
        };
        if row["k"] == "evict" {
            self.partial = true
        }
        if row["k"] != "turn" {
            return;
        }
        let (Some(turn), Some(step)) = (number(&row["turn"]), number(&row["step"])) else {
            return;
        };
        let key = (
            sid.to_owned(),
            turn as i64,
            step as i64,
            number(&row["retry"]).unwrap_or(0.) as i64,
        );
        let seq = number(&row["seq"]).unwrap_or(-1.) as i64;
        if let Some((prev, old, previous_day)) = self.samples.get(&key) {
            if seq >= 0 && seq <= *prev {
                return;
            }
            if let Some(i) = previous_day {
                self.requests_by_day[*i] -= 1;
            }
            if let Some(old) = old {
                self.tokens -= old.tokens as u128;
                self.cost -= old.cost;
                self.estimates[old.channel] -= old.cost;
                self.hit -= old.hit as u128;
                self.input -= old.input as u128;
                self.requests -= 1
            }
        }
        let at = number(&row["t"]).unwrap_or(0.) as i64;
        if at > now {
            self.future = Some(self.future.map_or(at, |v| v.min(at)))
        }
        let bucket = chrono::DateTime::<Utc>::from_timestamp_millis(at)
            .filter(|_| at <= now)
            .map(|t| (day - t.with_timezone(&Local).date_naive()).num_days())
            .filter(|age| (0..7).contains(age))
            .map(|age| 6 - age as usize);
        if let Some(i) = bucket {
            self.requests_by_day[i] += 1;
        }
        let entry = if bucket == Some(6) {
            let item = price.charge(&row, at);
            self.tokens += item.tokens as u128;
            self.cost += item.cost;
            self.estimates[item.channel] += item.cost;
            self.hit += item.hit as u128;
            self.input += item.input as u128;
            self.requests += 1;
            Some(item)
        } else {
            None
        };
        self.samples.insert(key, (seq, entry, bucket));
    }
}
pub struct Daily {
    repo: PathBuf,
    day: chrono::NaiveDate,
    cfg: Stamp,
    log: Stamp,
    price: Price,
    ledger: Ledger,
    tail: Option<[u8; 32]>,
    last: i64,
}
pub fn daily(ctx: &Context) -> Result<Value> {
    ensure!(!migration::pending(ctx), "正在迁移");
    let s = ctx.settings();
    let repo = Path::new(txt(&s["repoRoot"]));
    if !repo.is_absolute() || ctx.safe || ctx.test {
        return Ok(Value::Null);
    }
    let mut cached = ctx.daily.lock().unwrap();
    read(&mut cached, repo, Local::now())
}
// Compare the previous append boundary on growth without retaining raw identifiers.
fn tail_stamp(f: &mut File, len: u64) -> Result<Option<[u8; 32]>> {
    use sha2::{Digest, Sha256};
    let n = len.min(512) as usize;
    f.seek(SeekFrom::Start(len - n as u64))?;
    let mut buf = [0u8; 512];
    f.read_exact(&mut buf[..n])?;
    Ok(buf[..n]
        .ends_with(b"\n")
        .then(|| Sha256::digest(&buf[..n]).into()))
}
fn read(cache: &mut Option<Daily>, repo: &Path, now: chrono::DateTime<Local>) -> Result<Value> {
    let path = repo.join("state/token-usage.jsonl");
    let mut f = match open(&path) {
        Ok(f) => f,
        Err(e)
            if e.downcast_ref::<std::io::Error>()
                .is_some_and(|v| v.kind() == std::io::ErrorKind::NotFound) =>
        {
            *cache = None;
            return Ok(Value::Null);
        }
        Err(e) => return Err(e),
    };
    let log = stamp(&f)?;
    let mut config = open(&repo.join("config.json"))?;
    let cfg = stamp(&config)?;
    let day = now.date_naive();
    let ms = now.timestamp_millis();
    let prev = cache.as_ref().filter(|s| {
        s.repo == repo
            && s.day == day
            && s.cfg == cfg
            && s.log.id == log.id
            && s.last <= ms
            && s.ledger.future.is_none_or(|at| ms < at)
    });
    let mut offset = 0;
    if let Some(s) = prev {
        if log == s.log {
            return Ok(s.report());
        }
        if log.len > s.log.len && s.tail.is_some() && tail_stamp(&mut f, s.log.len)? == s.tail {
            offset = s.log.len;
        }
    }
    let tail = tail_stamp(&mut f, log.len)?;
    f.seek(SeekFrom::Start(offset))?;
    let mut raw = Vec::with_capacity((log.len - offset) as usize);
    (&mut f).take(log.len - offset).read_to_end(&mut raw)?;
    ensure!(
        raw.len() as u64 == log.len - offset && stamp(&f)? == log,
        "账本正在变化，请刷新"
    );
    if offset == 0 {
        let mut data = String::new();
        config.read_to_string(&mut data)?;
        ensure!(stamp(&config)? == cfg, "计价设置正在变化");
        let c: Value = serde_json::from_str(data.trim_start_matches('\u{feff}'))
            .context("计价设置读取失败")?;
        *cache = Some(Daily {
            repo: repo.to_owned(),
            day,
            cfg,
            price: Price::new(&c["pricing"])?,
            ledger: Ledger::default(),
            tail,
            log,
            last: ms,
        });
    } else {
        let s = cache.as_mut().unwrap();
        s.log = log;
        s.tail = tail;
        s.last = ms;
    }
    let s = cache.as_mut().unwrap();
    for line in raw.split(|&b| b == b'\n') {
        s.ledger.apply(line, &s.price, ms, day)
    }
    Ok(s.report())
}
impl Daily {
    fn report(&self) -> Value {
        let l = &self.ledger;
        json!({"tokens":l.tokens.min(u64::MAX as u128) as u64,"cost":l.cost.max(0.),"requests":l.requests,
            "symbol":self.price.0["symbol"],"partial":l.partial,
            "weekRequests":l.requests_by_day,"day":self.day.to_string(),
            "cacheHitRate":(l.input>0).then(|| l.hit as f64/l.input as f64),
            "estimates":{"account":l.estimates[0].max(0.),"api":l.estimates[1].max(0.),"other":l.estimates[2].max(0.)}})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn event(at: i64, seq: i32, step: i32) -> String {
        format!(
            "{}\n",
            json!({"sid":"s","t":at,"seq":seq,"turn":1,"step":step,"k":"turn","b":{"cacheReadTokens":100,"inputTokens":50,"output":2,"reasoning":1}})
        )
    }
    #[test]
    fn append_replay_truncate_reprice_rollover_and_partial_line() -> Result<()> {
        let root = env::temp_dir().join(format!(
            "daily-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&root)?;
        fs::create_dir(root.join("state"))?;
        let file = root.join("state/token-usage.jsonl");
        let cfg = root.join("config.json");
        let mut cache = None;
        let t = Local::now();
        let ms = t.timestamp_millis();
        fs::write(&cfg, "{}")?;
        assert!(read(&mut cache, &root, t)?.is_null());
        let append = |line: &str| -> Result<()> {
            fs::OpenOptions::new()
                .append(true)
                .open(&file)?
                .write_all(line.as_bytes())?;
            Ok(())
        };
        fs::write(&file, event(ms, 5, 1))?;
        assert_eq!(read(&mut cache, &root, t)?["tokens"], 152);
        append(&event(ms, 5, 1))?;
        append(&event(ms, 4, 1))?;
        append(&event(ms, 7, 2))?;
        assert_eq!(read(&mut cache, &root, t)?["requests"], 2);
        assert_eq!(read(&mut cache, &root, t)?["weekRequests"], json!([0,0,0,0,0,0,2]));
        append(&event(ms - 86400000, 8, 1))?;
        assert_eq!(read(&mut cache, &root, t)?["weekRequests"], json!([0,0,0,0,0,1,1]));
        assert_eq!(read(&mut cache, &root, t)?["requests"], 1);
        let line = event(ms, 10, 3);
        append(&line[..15])?;
        assert_eq!(read(&mut cache, &root, t)?["partial"], true);
        append(&line[15..])?;
        let v = read(&mut cache, &root, t)?;
        assert_eq!(v["tokens"], 304);
        assert_eq!(v["partial"], false);
        fs::write(
            &cfg,
            r#"{"pricing":{"symbol":"X","peakWindows":[],"unit":1,"models":{"deepseek-flash":{"off":{"cacheMiss":2,"cacheHit":1,"output":5}}}}}"#,
        )?;
        let v = read(&mut cache, &root, t)?;
        assert_eq!(v["symbol"], "X");
        assert_eq!(v["cost"], 420.0);
        fs::write(&file, event(ms, 9, 9))?;
        assert_eq!(read(&mut cache, &root, t)?["requests"], 1);
        assert_eq!(
            read(&mut cache, &root, t + chrono::Duration::hours(26))?["requests"],
            0
        );
        fs::remove_file(&file)?;
        fs::remove_file(cfg)?;
        fs::remove_dir(root.join("state"))?;
        fs::remove_dir(root)?;
        Ok(())
    }
    #[test]
    fn custom_prices_use_beijing_windows_and_ignore_reasoning() -> Result<()> {
        let price = Price::new(
            &json!({"unit":1,"peakMultiplier":3,"peakWeekdays":[1],"peakWindows":[[9,10]],"holidays":["2026-12-21"],"fallbackModel":"custom","models":{"custom":{"off":{"cacheMiss":2,"cacheHit":1,"output":5}}}}),
        )?;
        let row = json!({"b":{"uncachedInputTokens":2,"cacheWrite":3,"cacheHit":1,"output":2,"reasoning":8}});
        for (day, cost) in [
            ("2026-12-28T01:00:00Z", 63.),
            ("2026-12-28T02:00:00Z", 21.),
            ("2026-12-21T01:00:00Z", 21.),
        ] {
            let item = price.charge(
                &row,
                day.parse::<chrono::DateTime<Utc>>()?.timestamp_millis(),
            );
            assert_eq!(
                (item.tokens, item.cost, item.hit, item.input),
                (8, cost, 1, 6)
            );
        }
        Ok(())
    }
    #[test]
    fn latest_sample_replaces_channel_and_weighted_hits() -> Result<()> {
        let mut ledger = Ledger::default();
        let price = Price::new(&json!({"peakWindows":[]}))?;
        let now = Local::now();
        let ms = now.timestamp_millis();
        for (seq, step, provider, hit, miss) in [
            (1, 1, "deepseek-account", 500, 100),
            (2, 1, "deepseek-official", 0, 10),
            (3, 2, "deepseek-account", 90, 0),
            (4, 3, "", 0, 0),
        ] {
            let r = json!({"sid":"a","t":ms,"turn":1,"step":step,"seq":seq,"k":"turn","provider":provider,"model":"deepseek-flash","b":{"cacheHit":hit,"cacheMiss":miss,"output":3}});
            ledger.apply(&serde_json::to_vec(&r)?, &price, ms, now.date_naive());
        }
        assert_eq!(
            (ledger.requests, ledger.input, ledger.hit, ledger.tokens),
            (3, 100, 90, 109)
        );
        assert!(ledger.estimates.iter().all(|v| *v > 0.));
        assert!((ledger.estimates.iter().sum::<f64>() - ledger.cost).abs() < 1e-10);
        Ok(())
    }
    #[test]
    fn incremental_benchmark() -> Result<()> {
        let root = env::temp_dir().join(format!(
            "daily-append-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&root)?;
        fs::create_dir(root.join("state"))?;
        let path = root.join("state/token-usage.jsonl");
        let cfg = root.join("config.json");
        fs::write(&cfg, "{}")?;
        let now = Local::now();
        let ms = now.timestamp_millis();
        let mut cache = None;
        let mut raw = String::new();
        for i in 0..17290 {
            raw.push_str(&event(ms, i, i))
        }
        fs::write(&path, raw)?;
        assert_eq!(read(&mut cache, &root, now)?["requests"], 17290);
        let mut times = vec![];
        for i in 17290..17340 {
            std::io::Write::write_all(
                &mut fs::OpenOptions::new().append(true).open(&path)?,
                event(ms, i, i).as_bytes(),
            )?;
            let start = Instant::now();
            assert_eq!(read(&mut cache, &root, now)?["requests"], i + 1);
            times.push(start.elapsed());
        }
        times.sort();
        println!("append median {:?}, p95 {:?}", times[25], times[47]);
        fs::remove_file(path)?;
        fs::remove_file(cfg)?;
        fs::remove_dir(root.join("state"))?;
        fs::remove_dir(root)?;
        Ok(())
    }
    #[test]
    #[ignore = "read-only local parity benchmark"]
    fn compare_today() -> Result<()> {
        let repo = PathBuf::from(env::var("DF_LEDGER_FIXTURE")?);
        let mut cache = None;
        let t = Instant::now();
        let value = read(&mut cache, &repo, Local::now())?;
        println!("cold {:?} {}", t.elapsed(), value);
        let t = Instant::now();
        for _ in 0..20 {
            assert_eq!(value, read(&mut cache, &repo, Local::now())?)
        }
        println!("hit {:?}", t.elapsed() / 20);
        Ok(())
    }
}
