use super::*;
use regex::Regex;
use std::sync::LazyLock;
static REFERENCE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^[a-z0-9][a-z0-9_-]*\.wav$").unwrap());
static COVER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^sing-dafiyu-[a-f0-9]{20}\.mp3$").unwrap());
fn local_file(file: &Path) -> bool {
    file.symlink_metadata().is_ok_and(|m| m.is_file())
}
fn scan(dir: &Path) -> (Vec<Value>, bool) {
    let mut list = vec![];
    let mut cover = false;
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        let lower = name.to_lowercase();
        if !e.file_type().is_ok_and(|t| t.is_file())
            || !matches!(
                path.extension()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_lowercase()
                    .as_str(),
                "mp3" | "wav" | "ogg" | "opus" | "flac" | "aac" | "m4a"
            )
        {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
        if COVER.is_match(&name) && meta.len() > 1024 {
            cover = true;
        }
        if !["sing-", "say-", "tts-", "qwen-"]
            .iter()
            .any(|s| lower.starts_with(s))
        {
            list.push(json!({"name":name,"bytes":meta.len()}));
        }
    }
    list.sort_by(|a, b| txt(&a["name"]).cmp(txt(&b["name"])));
    (list, cover)
}
fn reference(c: &Value) -> Option<PathBuf> {
    let dir = Path::new(txt(&c["installDir"]));
    let name = c["reference"].as_str().unwrap_or("dafiyu_singing_v1.wav");
    let f = dir.join(name);
    (dir.is_absolute() && REFERENCE.is_match(name) && local_file(&f)).then_some(f)
}
pub fn backup(repo: &Path, dest: &Path) -> Result<()> {
    let v = config::load(repo.join("config.json"));
    let c = &v["socialV2"]["singing"];
    let reference = reference(c);
    if c["enabled"] != true && reference.is_none() {
        return Ok(());
    }
    let dir = dest.join("singing");
    fs::create_dir_all(&dir)?;
    let name = reference
        .as_ref()
        .and_then(|f| f.file_name())
        .map(|s| s.to_string_lossy().into_owned());
    if let (Some(src), Some(file)) = (reference, &name) {
        fs::copy(src, dir.join(file))?;
    }
    config::save(
        &dir.join("profile.json"),
        &json!({"version":1,"enabled":c["enabled"]==true,"reference":name,"delivery":if c["delivery"]=="file"{"file"}else{"voice"},"onlineMusic":c["onlineMusic"]==true,"library":scan(&repo.join("audio")).0}),
    )
}
pub fn status(repo: &Path, qq: &Value, dsh: bool) -> Value {
    let v = config::load(repo.join("config.json"));
    let social = &v["socialV2"];
    let c = &social["singing"];
    if c["enabled"] != true {
        return json!({"state":"off","label":"固定音色未启用"});
    }
    let base = Path::new(txt(&c["installDir"]));
    let reference = reference(c);
    let has = |name: &str| base.is_absolute() && local_file(&base.join(name));
    let mut missing = vec![];
    let mut test = |ok: bool, label: &'static str| {
        if !ok {
            missing.push(label)
        }
    };
    test(
        [
            "src/dafiyu-cover.js",
            "src/music-source.js",
            "src/send-cover-file.js",
        ]
        .iter()
        .all(|f| local_file(&repo.join(f))),
        "固定音色桥接",
    );
    test(reference.is_some(), "音色参考 WAV");
    match txt(&c["engine"]) {
        "rvc-v4" => {
            test(has("cover_rvc_v4.py"), "RVC V4 翻唱程序");
            test(
                has("models/rvc_dafiyu_v4/assets/weights/dafiyu_v4.pth"),
                "大肥鱼 RVC V4 权重",
            );
            test(
                [
                    "bs-roformer-ep368-q8_0.gguf",
                    "kara2_cuda_fp16.ts",
                    "foxjoy_cuda_fp16.ts",
                ]
                .iter()
                .all(|f| has(&format!("models/sep/{f}"))),
                "人声分离模型",
            );
        }
        "soulx-svc" => {
            test(has("cover_soulx.py"), "SoulX 翻唱程序");
            test(
                ["runtime", "model"].iter().all(|k| {
                    let f = Path::new(txt(&c["soulx"][*k]));
                    f.is_absolute() && local_file(f)
                }),
                "SoulX 运行程序和模型",
            );
        }
        "" | "seed-vc" => {
            test(has("cover.py"), "翻唱程序");
            test(has("models/seed-svc.pth"), "翻唱模型");
        }
        _ => test(false, "支持的翻唱引擎"),
    }
    test(
        local_file(&repo.join("tools/rvc-venv/Scripts/python.exe")),
        "Python 环境",
    );
    if let Some(dir) = c["ffmpegDir"].as_str().filter(|s| !s.is_empty()) {
        test(
            ["ffmpeg.exe", "ffprobe.exe"]
                .iter()
                .all(|f| local_file(&Path::new(dir).join(f))),
            "FFmpeg 工具",
        );
    }
    test(
        social["voice"]["enabled"] != false && social["tools"]["sendVoice"] != false,
        "桥接音频能力开关",
    );
    let ready = missing.is_empty() && qq["state"] == "ready" && dsh;
    let (list, cover) = scan(&repo.join("audio"));
    let count = list.len()
        + scan(&repo.join("state/owner-songs")).0.len()
        + scan(&repo.join("state/friend-songs")).0.len();
    let last = config::load(repo.join("state/singing-last.json"));
    let failure = if last["ok"] == false
        && last["at"]
            .as_u64()
            .and_then(|at| now().checked_sub(at))
            .is_some_and(|age| age < 30 * 60_000)
    {
        match txt(&last["stage"]) {
            "source" => "找歌或读取音源失败",
            "render" => "固定音色转换失败",
            "delivery" => "QQ 发送失败",
            _ => "",
        }
    } else {
        ""
    };
    json!({"state":if ready{"ready"}else{"waiting"},"label":if ready{"翻唱已就绪"}else if !missing.is_empty(){"翻唱环境缺项"}else{"等待 QQ 或智能体就绪"},
    "missing":missing,"reference":reference.as_ref().and_then(|p|p.file_name()).unwrap_or_default().to_string_lossy(),"libraryCount":count,"delivery":if c["delivery"]=="file"{"文件"}else{"语音"},"failure":failure,"lastAt":last["at"].as_u64(),"preview":if cover{Some("cover")}else if reference.is_some(){Some("reference")}else{None}})
}
