//! Shared-library cover preparation. No path or flag comes from a chat message.
//! Match the installed renderer's cache identity, including model revision and pitch.
use super::*;
use sha2::{Digest, Sha256};
use std::{io::Read, os::windows::fs::MetadataExt, path::PathBuf};
use tokio::process::Command;
fn fold(s: &str) -> Result<String> {
    use windows_sys::Win32::Globalization::{NormalizationKC, NormalizeString};
    let raw = s.encode_utf16().collect::<Vec<_>>();
    let mut out = vec![0u16; raw.len() * 20 + 1];
    // Both buffers remain valid throughout the call. Lengths are in UTF-16 units.
    let n = unsafe {
        NormalizeString(
            NormalizationKC,
            raw.as_ptr(),
            raw.len() as i32,
            out.as_mut_ptr(),
            out.len() as i32,
        )
    };
    if n <= 0 {
        return Err(err("track name"));
    }
    Ok(String::from_utf16(&out[..n as usize])
        .map_err(err)?
        .to_lowercase())
}
fn candidates(dir: &Path, title: &str, partial: bool) -> Result<Vec<PathBuf>> {
    let request = fold(title)?;
    let mut matches = Vec::new();
    for f in fs::read_dir(dir).map_err(err)? {
        let f = f.map_err(err)?;
        if !f.file_type().map_err(err)?.is_file() {
            continue;
        }
        let path = f.path();
        let ext = path
            .extension()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(
            ext.as_str(),
            "mp3" | "wav" | "flac" | "ogg" | "m4a" | "opus" | "aac"
        ) {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|n| n.to_str()) else {
            continue;
        };
        let key = fold(stem)?;
        if ["sing-", "say-", "tts-"].iter().any(|p| key.starts_with(p)) {
            continue;
        }
        let component = partial && key.rsplit(" - ").next().is_some_and(|x| x == request);
        if key == request || component {
            matches.push(path)
        }
    }
    Ok(matches)
}
fn track(dir: &Path, title: &str) -> Result<Option<PathBuf>> {
    let mut matches = candidates(dir, title, false)?;
    Ok(if matches.len() == 1 {
        matches.pop()
    } else {
        None
    })
}
fn process(p: &Path) -> Command {
    let mut c = Command::new(p);
    c.stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::null())
        .kill_on_drop(true)
        .creation_flags(0x08000000)
        .env_remove("DAFIYU_BRIDGE_STOP_KEY")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH");
    c
}
async fn inspect(path: &Path, c: &V) -> Result<()> {
    let meta = fs::symlink_metadata(path).map_err(err)?;
    let settings = &c["singing"];
    let bytes = c["voice"]["maxBytes"]
        .as_u64()
        .filter(|n| *n > 0)
        .unwrap_or(20971520);
    if !meta.is_file() || meta.len() == 0 || meta.len() > bytes {
        return Err(err("track size"));
    }
    let max = settings["maxSeconds"]
        .as_f64()
        .filter(|n| *n > 0.)
        .unwrap_or(c["voice"]["maxSeconds"].as_f64().unwrap_or(0.).max(600.));
    let dir = scalar(&settings["ffmpegDir"]);
    let probe = if dir.is_empty() {
        std::env::var_os("FFPROBE_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|| "ffprobe.exe".into())
    } else if Path::new(&dir).is_absolute() {
        Path::new(&dir).join("ffprobe.exe")
    } else {
        return Err(err("ffmpeg directory"));
    };
    let mut child = process(&probe)
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-select_streams",
            "a:0",
            "-show_entries",
            "format=duration:stream=codec_name",
            "-of",
            "json",
        ])
        .arg(path)
        .stdout(Stdio::piped())
        .spawn()
        .map_err(err)?;
    let _guard = contain(&child)?;
    timeout(Duration::from_secs(10), async {
        let mut raw = Vec::new();
        child
            .stdout
            .take()
            .ok_or("probe")?
            .take(65536)
            .read_to_end(&mut raw)
            .await
            .map_err(err)?;
        if raw.len() >= 65536 || !child.wait().await.map_err(err)?.success() {
            return Err(err("probe"));
        }
        let answer: V = serde_json::from_slice(&raw).map_err(err)?;
        let duration = scalar(&answer["format"]["duration"])
            .parse::<f64>()
            .map_err(err)?;
        if scalar(&answer["streams"][0]["codec_name"]).is_empty()
            || !(duration > 0. && duration <= max)
        {
            return Err(err("track duration"));
        }
        Ok(())
    })
    .await
    .map_err(|_| err("probe timeout"))?
}
fn update(hash: &mut Sha256, p: &Path) -> Result<()> {
    let mut f = fs::File::open(p).map_err(err)?;
    let mut buf = [0; 32768];
    loop {
        let n = f.read(&mut buf).map_err(err)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(())
}
fn revision(path: &Path) -> Result<String> {
    let m = fs::metadata(path).map_err(err)?;
    if !m.is_file() {
        return Err(err("missing asset"));
    }
    let win = m
        .last_write_time()
        .checked_sub(116444736000000000)
        .ok_or("mtime")?;
    // Node represents mtimeMs as whole seconds plus fractional milliseconds.
    let stamp = (win / 10_000_000) as f64 * 1000. + (win % 10_000_000) as f64 / 10000.;
    Ok(format!("{}:{stamp}", m.len()))
}
struct Plan {
    dir: PathBuf,
    worker: PathBuf,
    reference: PathBuf,
    output: PathBuf,
    portable: bool,
    args: Vec<String>,
    deadline: u64,
}
fn plan(input: &Path, title: &str, c: &V) -> Result<Plan> {
    let dir = PathBuf::from(scalar(&c["installDir"]));
    if !dir.is_absolute() {
        return Err(err("install directory"));
    }
    let manifest = dir.join("engine.json");
    let portable = if manifest.try_exists().map_err(err)? {
        serde_json::from_slice::<V>(&fs::read(&manifest).map_err(err)?).map_err(err)?["renderer"]
            == "seed-svc-dual"
    } else {
        false
    };
    let name = c["reference"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or(if portable {
            "voice.wav"
        } else {
            "dafiyu_singing_v1.wav"
        });
    if !regex::Regex::new(r"(?i)^[a-z0-9][a-z0-9_-]*\.wav$")
        .unwrap()
        .is_match(name)
    {
        return Err(err("reference"));
    }
    let reference = dir.join(name);
    let engine = c["engine"]
        .as_str()
        .unwrap_or(if portable { "rvc-v4" } else { "seed-vc" });
    let rvc = engine == "rvc-v4";
    let soul = engine == "soulx-svc";
    if (portable && !rvc) || (!rvc && !soul && engine != "seed-vc") {
        return Err(err("engine"));
    }
    let stem = input.file_stem().and_then(|s| s.to_str()).ok_or("track")?;
    let song = if title == stem {
        regex::Regex::new(r"\s+[-–—]\s+")
            .unwrap()
            .split(stem)
            .next()
            .unwrap_or(stem)
    } else {
        title
    };
    let repair = !rvc
        && c["repairTitles"]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| v == song));
    let worker = dir.join(if rvc {
        "cover_rvc_v4.py"
    } else if soul {
        "cover_soulx.py"
    } else if repair {
        "cover_repair.py"
    } else {
        "cover.py"
    });
    let pitch = if soul {
        0
    } else {
        match c["pitchByTitle"].get(song) {
            Some(v) => v.as_i64().ok_or("pitch")?,
            None => 0,
        }
    };
    if !(-12..=12).contains(&pitch) {
        return Err(err("pitch"));
    }
    let mut args = Vec::new();
    let mut h = Sha256::new();
    update(&mut h, input)?;
    let source = format!("{:x}", h.clone().finalize());
    update(&mut h, &reference)?;
    update(&mut h, &worker)?;
    if rvc || soul || repair {
        update(&mut h, &dir.join("cover.py"))?;
        if !rvc {
            update(&mut h, &dir.join("split_vocals.py"))?;
        }
    }
    if rvc {
        let mut assets = if portable {
            update(&mut h, &manifest)?;
            update(&mut h, &dir.join("cover_transitions.py"))?;
            for sub in ["dafiyu_render_1215", "dafiyu_render_1219"] {
                let mut files = fs::read_dir(dir.join(sub))
                    .map_err(err)?
                    .collect::<std::io::Result<Vec<_>>>()
                    .map_err(err)?;
                files.sort_by_key(|f| f.file_name());
                for f in files {
                    let n = f.file_name().to_string_lossy().into_owned();
                    if n.ends_with(".py") {
                        h.update(n);
                        update(&mut h, &f.path())?;
                    }
                }
            }
            for kind in ["speech", "color", "a", "high"] {
                let wav = dir.join(format!("{}-{kind}.wav", &name[..name.len() - 4]));
                if wav.try_exists().map_err(err)? {
                    h.update(kind);
                    update(&mut h, &wav)?;
                }
            }
            vec![
                "models/seed-svc.yaml",
                "Seed-VC/inference.py",
                "tools/audiocpp_cli.exe",
            ]
        } else {
            vec![
                "models/rvc_dafiyu_v4/assets/weights/dafiyu_v4.pth",
                "models/gender_centroids.npz",
            ]
        };
        assets.extend([
            "models/sep/bs-roformer-ep368-q8_0.gguf",
            "models/sep/kara2_cuda_fp16.ts",
            "models/sep/foxjoy_cuda_fp16.ts",
            "models/seed-svc.pth",
        ]);
        for file in assets {
            h.update(revision(&dir.join(file))?);
            h.update(";");
        }
        h.update("rvc-v4");
    } else if soul {
        let opt = &c["soulx"];
        let backend = opt["backend"].as_str().unwrap_or("vulkan");
        if !matches!(backend, "cuda" | "cpu" | "vulkan") {
            return Err(err("backend"));
        }
        for k in ["runtime", "model"] {
            let f = scalar(&opt[k]);
            if !Path::new(&f).is_absolute() {
                return Err(err("runtime"));
            }
            h.update(revision(Path::new(&f))?);
            h.update(";");
            args.extend([format!("--{k}"), f]);
        }
        h.update(format!("soulx-svc:{backend}:cleanBacking={repair}"));
        args.extend(["--backend".into(), backend.into()]);
        if repair {
            update(&mut h, &dir.join("cover_repair.py"))?;
            args.push("--clean-backing".into());
        }
    } else {
        let mut guide = None;
        if let Some(f) = c["pitchGuideByTitle"].get(song).filter(|_| repair) {
            let n = f.as_str().ok_or("guide")?;
            if !regex::Regex::new(r"(?i)^[a-z0-9][a-z0-9_-]*\.json$")
                .unwrap()
                .is_match(n)
            {
                return Err(err("guide"));
            }
            let path = dir.join(n);
            let data = fs::read(&path).map_err(err)?;
            if serde_json::from_slice::<V>(&data).map_err(err)?["sourceSha256"] == source {
                update(&mut h, &dir.join("cover_pitch_guide.py"))?;
                h.update(data);
                guide = Some(path);
            }
        }
        if guide.is_none() && name == "dafiyu_singing_v4.wav" {
            update(&mut h, &dir.join("Seed-VC/inference.py"))?;
            update(&mut h, &dir.join("cover_transitions.py"))?;
        }
        h.update(revision(&dir.join("models/seed-svc.pth"))?);
        if let Some(g) = guide {
            args.extend(["--pitch-guide".into(), g.to_string_lossy().into_owned()]);
        }
    }
    if pitch != 0 {
        h.update(format!(";semitones={pitch}"));
        args.extend(["--semitones".into(), pitch.to_string()]);
    }
    let key = format!("{:x}", h.finalize());
    let output = input.with_file_name(format!("sing-dafiyu-{}.mp3", &key[..20]));
    Ok(Plan {
        dir,
        worker,
        reference,
        output,
        portable,
        args,
        deadline: if rvc || soul || repair { 900 } else { 600 },
    })
}

pub(super) async fn render(c: &V, title: &str) -> Result<V> {
    let root = std::env::current_dir().map_err(err)?;
    let audio = root.join("audio");
    if !fs::symlink_metadata(&audio).map_err(err)?.is_dir() {
        return Err(err("library"));
    }
    let Some(input) = track(&audio, title)? else {
        return Ok(
            json!({"type":"text","data":{"text":"请填写共享曲库中唯一的完整曲名，不含扩展名。"}}),
        );
    };
    inspect(&input, c).await?;
    let cfg = c["singing"].clone();
    let path = input.clone();
    let name = title.to_string();
    let p = tokio::task::spawn_blocking(move || plan(&path, &name, &cfg))
        .await
        .map_err(err)??;
    let cached = match fs::symlink_metadata(&p.output) {
        Ok(m) if m.is_file() => m.len() > 1024,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        _ => return Err(err("cache path")),
    };
    if !cached {
        let mut cmd = process(&root.join("tools/rvc-venv/Scripts/python.exe"));
        cmd.current_dir(&p.dir)
            .env("PYTHONUTF8", "1")
            .arg(&p.worker)
            .arg(&input)
            .arg(&p.output)
            .arg("--reference")
            .arg(p.reference)
            .arg("--cache")
            .args(p.args);
        if p.portable {
            cmd.env("DAFIYU_BRIDGE", &root)
                .env("DAFIYU_SEED_DIR", p.dir.join("Seed-VC"))
                .env("DAFIYU_MODELS", p.dir.join("models"))
                .env("DAFIYU_AUDIOCPP", p.dir.join("tools/audiocpp_cli.exe"));
        }
        let ff = scalar(&c["singing"]["ffmpegDir"]);
        if !ff.is_empty() {
            let path = std::env::var_os("PATH").unwrap_or_default();
            cmd.env(
                "PATH",
                std::env::join_paths(
                    std::iter::once(PathBuf::from(ff)).chain(std::env::split_paths(&path)),
                )
                .map_err(err)?,
            );
        }
        let mut child = cmd.spawn().map_err(err)?;
        let _guard = contain(&child)?;
        if !timeout(Duration::from_secs(p.deadline), child.wait())
            .await
            .map_err(|_| err("cover timeout"))?
            .map_err(err)?
            .success()
        {
            return Err(err("cover failed"));
        }
    }
    if fs::symlink_metadata(&p.output).map_err(err)?.len() <= 1024 {
        return Err(err("empty output"));
    }
    inspect(&p.output, c).await?;
    Ok(json!({"type":"record","data":{"file":p.output}}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_title_normalization_and_ambiguity() {
        assert_eq!(fold("Ｌｅｍｏｎ").unwrap(), "lemon");
        let d = std::env::temp_dir().join(format!("df44-track-{}-{}", std::process::id(), now()));
        fs::create_dir(&d).unwrap();
        for name in ["Lemon.mp3", "say-demo.wav", "tts-demo.wav", "sing-demo.mp3"] {
            fs::write(d.join(name), "test").unwrap();
        }
        assert_eq!(
            track(&d, "Ｌｅｍｏｎ").unwrap().unwrap(),
            d.join("Lemon.mp3")
        );
        assert!(track(&d, "sing-demo").unwrap().is_none());
        assert!(track(&d, "../Lemon").unwrap().is_none());
        fs::write(d.join("Lemon.wav"), "test").unwrap();
        assert!(track(&d, "Lemon").unwrap().is_none());
        for name in [
            "Lemon.mp3",
            "Lemon.wav",
            "say-demo.wav",
            "tts-demo.wav",
            "sing-demo.mp3",
        ] {
            fs::remove_file(d.join(name)).unwrap();
        }
        fs::remove_dir(d).unwrap();
    }
    #[test]
    #[ignore = "requires synthetic metadata fixture from core/tests/cover-cache.cjs"]
    fn compare_reference_plans() {
        let file = std::env::var("DF_COVER_CASES").unwrap();
        let cases = read(&file).unwrap();
        assert!(cases.as_array().unwrap().len() >= 5);
        for case in cases.as_array().unwrap() {
            let p = plan(
                Path::new(case["input"].as_str().unwrap()),
                "测试曲目",
                &case["config"],
            )
            .unwrap();
            assert_eq!(
                p.output.file_name().unwrap().to_str().unwrap(),
                case["output"].as_str().unwrap(),
                "{}",
                case["config"]
            );
        }
    }
}

pub(super) fn versions(dir: &Path, title: &str) -> Result<Vec<String>> {
    if !fs::symlink_metadata(dir).map_err(err)?.is_dir() {
        return Ok(vec![]);
    }
    let files = candidates(dir, title, true)?;
    let mut names = std::collections::BTreeMap::new();
    for path in files {
        let Some(name) = path.file_stem().and_then(|v| v.to_str()) else {
            continue;
        };
        if name.chars().count() > 100
            || name.contains(['[', ']', '<', '>', '/', '\\', ':'])
            || name.chars().any(char::is_control)
        {
            continue;
        }
        let key = fold(name)?;
        if names.insert(key, name.to_owned()).is_some() {
            return Ok(vec![]);
        }
    }
    if names.len() > 5 || names.is_empty() || names.contains_key(&fold(title)?) && names.len() == 1
    {
        return Ok(vec![]);
    }
    Ok(names.into_values().collect())
}
#[test]
fn choices_only_include_shared_versions() {
    let root = std::env::temp_dir().join(format!("df45-choices-{}-{}", std::process::id(), now()));
    fs::create_dir(&root).unwrap();
    for n in [
        "甲 - 示例.wav",
        "乙 - 示例.mp3",
        "sing-x - 示例.mp3",
        "丙 - 示例2.mp3",
        "丁 - 示例.txt",
    ] {
        fs::write(root.join(n), []).unwrap()
    }
    assert_eq!(versions(&root, "示例").unwrap().len(), 2);
    assert!(versions(&root, "其他").unwrap().is_empty());
    fs::remove_dir_all(root).unwrap();
}
