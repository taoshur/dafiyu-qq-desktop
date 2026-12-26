//! Isolated media tasks. Only exact owner commands can reach the child process.
use super::*;
use std::process::Stdio;
pub fn command(body: &str) -> Option<(&'static str, &str)> {
    // Only explicit owner-directed requests. Self-portraits, reference
    // images, song search and ambiguous language still use the original tools.
    if body.chars().count() > 620 || body.chars().any(char::is_control) {
        return None;
    }
    if let Some(rest) = body
        .strip_prefix("帮我画一张")
        .or_else(|| body.strip_prefix("帮我画一幅"))
        .or_else(|| body.strip_prefix("请画一幅"))
        .or_else(|| body.strip_prefix("给我画一张"))
        .or_else(|| body.strip_prefix("请画一张"))
    {
        let text = rest.trim_start_matches([' ', '，', '：', ':']).trim();
        if text.is_empty()
            || text.chars().count() > 600
            || text.contains(['你', '我', '？', '?', '/', '<'])
            || [
                "上一张",
                "之前",
                "参考",
                "自画像",
                "自己",
                "重绘",
                "大肥鱼",
                "照片",
                "原图",
                "改成",
                "能不能",
            ]
            .iter()
            .any(|p| text.contains(p))
        {
            return None;
        }
        return Some(("draw", text));
    }
    if let Some(rest) = body
        .strip_prefix("请翻唱《")
        .or_else(|| body.strip_prefix("请唱《"))
        .or_else(|| body.strip_prefix("给我唱一首《"))
        .or_else(|| body.strip_prefix("我想听你唱《"))
        .or_else(|| body.strip_prefix("帮我点一首《"))
        .or_else(|| body.strip_prefix("帮我翻唱《"))
    {
        let title = rest.strip_suffix('》')?.trim();
        if title.is_empty()
            || title.chars().count() > 600
            || title.contains(['/', '\\', ':', '《', '》'])
        {
            return None;
        }
        return Some(("cover", title));
    }
    let (op, rest) = body.split_once(char::is_whitespace)?;
    let text = rest.trim();
    if text.is_empty() || text.chars().count() > 600 {
        return None;
    }
    match op {
        "/画图" => Some(("draw", text)),
        "/点歌" | "/翻唱" if !text.contains(['/', '\\', ':']) => Some(("cover", text)),
        _ => None,
    }
}
#[test]
fn explicit_intents_only() {
    assert_eq!(command("帮我画一张海边日出"), Some(("draw", "海边日出")));
    assert_eq!(command("请翻唱《测试歌》"), Some(("cover", "测试歌")));
    for v in [
        "想看你画画",
        "请画一张上次参考图",
        "请翻唱《../私有》",
        "请翻唱《A》还是《B》",
        "帮我画一张自画像",
    ] {
        assert_eq!(command(v), None);
    }
}
pub fn allowed(cfg: &V, kind: &str) -> bool {
    let c = &cfg["socialV2"];
    match kind {
        "draw" => {
            c["imageGen"]["provider"] == "local"
                && c["imageGen"]["enabled"] != false
                && c["tools"]["draw"] != false
                && c["tools"]["sendImage"] != false
        }
        "cover" | "cancelCover" => {
            c["singing"]["enabled"] == true
                && c["voice"]["enabled"] != false
                && c["tools"]["sendVoice"] != false
        }
        _ => false,
    }
}
// Closing the job ends the local helper and its inference children even on recall or disconnect.
#[cfg(windows)]
pub(super) fn contain(child: &tokio::process::Child) -> Result<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::JobObjects::*;
    let process = child.raw_handle().ok_or_else(|| err("missing process"))?;
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(err("job"));
        }
        let guard = OwnedHandle::from_raw_handle(job);
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&info) as u32,
        ) == 0
            || AssignProcessToJobObject(job, process) == 0
        {
            return Err(err("job assignment"));
        }
        Ok(guard)
    }
}
#[path = "cover.rs"]
mod cover;
#[path = "drawing.rs"]
mod drawing;
async fn once(kind: &str, text: &str) -> Result<V> {
    let cfg = read("config.json")?;
    if !allowed(&cfg, kind) || cfg["socialV2"]["enabled"] == false {
        return Err(err("tool disabled"));
    }
    match kind {
        "draw" => drawing::render(&cfg["socialV2"]["imageGen"], text).await,
        "cover" => cover::render(&cfg["socialV2"], text).await,
        _ => Err(err("unsupported tool")),
    }
}
pub async fn render(kind: &str, text: &str) -> (String, V) {
    let (desc, sec) = if kind == "draw" {
        ("图片", 170)
    } else {
        ("翻唱", 1200)
    };
    let output = timeout(Duration::from_secs(sec), once(kind, text)).await;
    let part = match output {
        Ok(Ok(v)) => v,
        _ => {
            log("本地媒体任务未完成");
            json!({"type":"text","data":{"text":format!("{desc}任务没有完成，请检查本机工具和模型配置。")}})
        }
    };
    let body = part["data"]["text"]
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| format!("[已发送{desc}]"));
    (body, part)
}

// Keep choice numbers local to the acknowledged owner prompt, never as a path or a model instruction.
pub(super) struct Followup {
    pub account: String,
    pub key: String,
    pub mid: String,
    pub when: Instant,
    pub kind: &'static str,
    pub param: String,
    pub options: Vec<String>,
}
impl Followup {
    pub fn resolve(&self, me: &str, key: &str, text: &str) -> Option<(&'static str, String)> {
        if self.key != key || self.account != me || self.when.elapsed() > Duration::from_secs(180) {
            return None;
        }
        if !self.options.is_empty() {
            let choice = text.strip_suffix('吧').unwrap_or(text);
            if matches!(choice, "取消" | "取消点歌" | "算了" | "不唱了") {
                return Some(("cancelCover", String::new()));
            }
            // Never use free-form user input as a file name. A bare number
            // can be an unrelated message, so require a choice verb or ordinal.
            let value = choice
                .strip_prefix("就选")
                .or_else(|| choice.strip_prefix("选"))
                .or_else(|| choice.strip_prefix("就要"))
                .unwrap_or(choice);
            if value == choice && !value.starts_with('第') {
                return None;
            }
            let ordinal = value.strip_prefix('第').unwrap_or(value);
            let number = ["个版本", "个", "首", "版", "号"]
                .iter()
                .find_map(|s| ordinal.strip_suffix(s))
                .unwrap_or(ordinal);
            let index = match number {
                "一" | "1" | "１" => 0,
                "二" | "2" | "２" => 1,
                "三" | "3" | "３" => 2,
                "四" | "4" | "４" => 3,
                "五" | "5" | "５" => 4,
                _ => return None,
            };
            return Some(("cover", self.options.get(index)?.clone()));
        }
        match (self.kind, text) {
            ("cover", "再唱一次" | "再唱一遍" | "这首再唱一次")
            | ("draw", "再画一张" | "照刚才的再画一张") => {
                Some((self.kind, self.param.clone()))
            }
            _ => None,
        }
    }
}
pub(super) async fn versions(title: &str) -> Vec<String> {
    let name = title.to_owned();
    tokio::task::spawn_blocking(move || cover::versions(Path::new("audio"), &name))
        .await
        .ok()
        .and_then(|v| v.ok())
        .unwrap_or_default()
}
#[test]
fn anchored_followup() {
    let mut f = Followup {
        account: "99".into(),
        key: "private:42".into(),
        mid: "77".into(),
        when: Instant::now(),
        kind: "cover",
        param: "测试".into(),
        options: vec!["甲".into(), "乙".into()],
    };
    assert_eq!(
        f.resolve("99", "private:42", "选第二个"),
        Some(("cover", "乙".into()))
    );
    for (me, key, txt) in [
        ("98", "private:42", "选第二个"),
        ("99", "group:42", "选第二个"),
        ("99", "private:42", "选第三个"),
        ("99", "private:42", "选第二个然后发群里"),
    ] {
        assert!(f.resolve(me, key, txt).is_none())
    }
    for phrase in ["就选第二个吧", "第２首", "选第2个版本", "就要二号"] {
        assert_eq!(
            f.resolve("99", "private:42", phrase),
            Some(("cover", "乙".into()))
        );
    }
    for phrase in ["2", "你说第二个吗", "选2然后转发", "取消关注"] {
        assert_eq!(f.resolve("99", "private:42", phrase), None);
    }
    assert_eq!(
        f.resolve("99", "private:42", "取消点歌"),
        Some(("cancelCover", String::new()))
    );
    f.options.clear();
    assert_eq!(f.resolve("99", "private:42", "取消点歌"), None);
    assert!(f.resolve("99", "private:42", "再唱一次").is_some());
    f.when -= Duration::from_secs(181);
    assert!(f.resolve("99", "private:42", "再唱一次").is_none())
}
