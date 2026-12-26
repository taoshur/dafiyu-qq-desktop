//! Export only entries listed in the verified backup. The only external process
//! is Windows' bundled tar for ZIP compression. Never expose a target from IPC.
use super::*;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
fn sanitize(v: &mut Value) {
    match v {
        Value::Array(items) => items.iter_mut().for_each(sanitize),
        Value::Object(map) => map.retain(|key, value| {
            let name = key.to_ascii_lowercase().replace(['-', '_'], "");
            if [
                "token",
                "secret",
                "apikey",
                "password",
                "passwordhash",
                "passwordsalt",
                "cookie",
                "authorization",
                "privatekey",
                "accesskey",
            ]
            .iter()
            .any(|suffix| name.ends_with(suffix))
            {
                return false;
            }
            sanitize(value);
            true
        }),
        _ => {}
    }
}
fn package(dir: &Path, target: &Path, manifest: &Value) -> Result<Value> {
    let parent = target.parent().context("无效保存路径")?;
    ensure!(
        target
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("zip"))
            && !parent.canonicalize()?.starts_with(dir.canonicalize()?),
        "请选择备份目录外的 ZIP 文件"
    );
    let id = format!("{:032x}", windows::core::GUID::new()?.to_u128());
    let work = parent.join(format!(".dafiyu-export-{id}"));
    let archive = parent.join(format!(".dafiyu-export-{id}.zip"));
    fs::create_dir(&work)?;
    let res = (|| -> Result<Value> {
        let mut files = vec![];
        for entry in manifest["files"].as_array().context("缺少清单")? {
            let rel = txt(&entry["path"]).replace('\\', "/");
            let src = child(dir, &rel)?;
            let dest = work.join(&rel);
            ensure!(
                !dest.exists()
                    && !matches!(
                        rel.to_ascii_lowercase().as_str(),
                        "manifest-export.json" | "readme-export.txt"
                    ),
                "备份路径冲突"
            );
            fs::create_dir_all(dest.parent().context("无效路径")?)?;
            if dest
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("json"))
            {
                let bytes = fs::read(&src)?;
                ensure!(
                    format!("{:x}", Sha256::digest(&bytes)) == entry["sha256"],
                    "源文件已变化"
                );
                let mut data: Value =
                    serde_json::from_slice(bytes.strip_prefix(&[239, 187, 191]).unwrap_or(&bytes))?;
                sanitize(&mut data);
                fs::write(&dest, serde_json::to_vec_pretty(&data)?)?;
            } else {
                fs::copy(src, &dest)?;
                ensure!(hash(&dest)? == entry["sha256"], "源文件已变化");
            }
            files.push(json!({"path":rel,"size":dest.metadata()?.len(),"sha256":hash(&dest)?}));
        }
        ensure!(!files.is_empty(), "没有可导出的文件");
        let mut contains = vec!["人格和角色", "记忆数据库", "桥接配置", "状态数据"];
        if work.join("singing/profile.json").exists() {
            contains.push("翻唱配置和曲库索引")
        }
        let note="JSON 已移除常见凭证字段。压缩包仍含私人记忆与角色，请勿公开。模型、歌曲和生成音频需另行迁移。恢复前先备份目标机器。";
        let public = json!({"format":"dafiyu-portable-export","version":1,"createdAt":chrono::Utc::now().to_rfc3339(),"appVersion":VERSION,"source":"desktop backup","contains":contains,"files":files,"note":note});
        fs::write(
            work.join("manifest-export.json"),
            serde_json::to_vec_pretty(&public)?,
        )?;
        fs::write(work.join("README-EXPORT.txt"), note)?;
        let tar = PathBuf::from(env::var_os("SystemRoot").context("找不到系统目录")?)
            .join("System32/tar.exe");
        let mut job = Command::new(tar)
            .args(["-a", "-cf"])
            .arg(&archive)
            .arg("-C")
            .arg(&work)
            .arg(".")
            .creation_flags(0x08000000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let start = Instant::now();
        loop {
            if let Some(status) = job.try_wait()? {
                ensure!(status.success(), "ZIP 打包失败");
                break;
            }
            if start.elapsed() > Duration::from_secs(120) {
                let _ = job.kill();
                let _ = job.wait();
                bail!("ZIP 打包超时")
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        let size = archive.metadata()?.len();
        ensure!(size > 0, "空压缩包");
        fs::rename(&archive, target)?;
        Ok(json!({"ok":true,"path":target,"bytes":size,"files":files.len()}))
    })();
    let _ = fs::remove_file(archive);
    let _ = fs::remove_dir_all(work);
    res
}
pub(super) fn save(dir: &Path, manifest: &Value) -> Result<Value> {
    let name = format!(
        "dafiyu-data-{}.zip",
        chrono::Local::now().format("%Y-%m-%d")
    );
    let Some(file) = rfd::FileDialog::new()
        .set_title("导出完整数据包")
        .add_filter("ZIP 数据包", &["zip"])
        .set_file_name(name)
        .save_file()
    else {
        return Ok(json!({"ok":false,"cancelled":true}));
    };
    package(dir, &file, manifest)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn export_roundtrip() {
        let base = env::temp_dir().join(format!(
            "df-export-{}",
            windows::core::GUID::new().unwrap().to_u128()
        ));
        let d = base.join("模拟 备份");
        fs::create_dir_all(&d).unwrap();
        let src = d.join("config.json");
        fs::write(
            &src,
            r#"{"nested":[{"wsAccessToken":"example","api_key":"demo","model":"keep"}]}"#,
        )
        .unwrap();
        let dest = base.join("包.zip");
        let m = json!({"files":[{"path":"config.json","sha256":hash(&src).unwrap()}]});
        package(&d, &dest, &m).unwrap();
        let tar = PathBuf::from(env::var_os("SystemRoot").unwrap()).join("System32/tar.exe");
        let file = Command::new(tar)
            .arg("-xOf")
            .arg(&dest)
            .arg("./config.json")
            .creation_flags(0x08000000)
            .output()
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&file.stdout).unwrap(),
            json!({"nested":[{"model":"keep"}]})
        );
        let old = hash(&dest).unwrap();
        fs::write(&src, "{}").unwrap();
        assert!(package(&d, &dest, &m).is_err());
        assert_eq!(hash(&dest).unwrap(), old);
        fs::remove_dir_all(base).unwrap();
    }
}
