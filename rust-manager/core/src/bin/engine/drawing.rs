//! Direct, owner-only text-to-image requests. Parameters match the packaged
//! local renderer. No prompts, paths or model options are interpolated into a shell.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::path::PathBuf;

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        for file in ["prompt.txt", "drawing.png"] {
            let _ = std::fs::remove_file(self.0.join(file));
        }
        let _ = std::fs::remove_dir(&self.0);
    }
}
fn profile(
    model: &str,
) -> (
    &'static [(&'static str, &'static str)],
    &'static str,
    &'static [&'static str],
) {
    if model == "z-image-turbo" {
        (
            &[
                ("--diffusion-model", "z_image_turbo-Q4_K.gguf"),
                ("--llm", "Qwen3-4B-Instruct-2507-Q4_K_M.gguf"),
                ("--vae", "ae.safetensors"),
            ],
            "768",
            &[
                "--steps",
                "8",
                "--backend",
                "te=cpu,vae=cpu,diffusion=vulkan0",
                "--max-vram",
                "vulkan0=5",
            ],
        )
    } else {
        (
            &[("--model", "sdxs-512-tinySDdistilled_Q8_0.gguf")],
            "512",
            &[
                "--steps",
                "1",
                "--backend",
                "vulkan0",
                "--max-vram",
                "vulkan0=3",
            ],
        )
    }
}
fn valid_prompt(text: &str) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= 600
        && !text.chars().any(char::is_control)
        && !text
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect::<String>()
            .to_ascii_lowercase()
            .contains("<lora:")
}
pub(super) async fn render(cfg: &V, text: &str) -> Result<V> {
    let dir = PathBuf::from(scalar(&cfg["installDir"]));
    if !dir.is_absolute() || !valid_prompt(text) {
        return Err(err("invalid drawing request"));
    }
    let exe = dir.join("runtime/sd-cli.exe");
    let (files, size, options) = profile(&scalar(&cfg["model"]));
    if !exe.is_file()
        || files
            .iter()
            .any(|(_, n)| !dir.join("models").join(n).is_file())
    {
        return Err(err("model unavailable"));
    }
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(err)?;
    let tmp = std::env::temp_dir().join(format!("dafiyu-draw-{:032x}", u128::from_le_bytes(bytes)));
    std::fs::create_dir(&tmp).map_err(err)?;
    let scratch = Scratch(tmp);
    let prompt = scratch.0.join("prompt.txt");
    let out = scratch.0.join("drawing.png");
    tokio::fs::write(&prompt, text).await.map_err(err)?;
    let mut cmd = tokio::process::Command::new(exe);
    cmd.current_dir(&dir)
        .env_remove("DAFIYU_BRIDGE_STOP_KEY")
        .kill_on_drop(true)
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for (flag, file) in files {
        cmd.arg(flag).arg(Path::new("models").join(file));
    }
    let mut child = cmd
        .arg("--prompt-file")
        .arg(&prompt)
        .arg("--output")
        .arg(&out)
        .args(["--cfg-scale", "1", "--width", size, "--height", size])
        .args(options)
        .spawn()
        .map_err(err)?;
    let _guard = contain(&child)?;
    let ok = timeout(Duration::from_secs(135), child.wait())
        .await
        .map_err(|_| err("drawing timeout"))?
        .map_err(err)?
        .success();
    let meta = std::fs::symlink_metadata(&out).map_err(err)?;
    if !ok || !meta.is_file() || !(24..=8 * 1024 * 1024).contains(&meta.len()) {
        return Err(err("invalid drawing output"));
    }
    let image = tokio::fs::read(&out).await.map_err(err)?;
    if !image.starts_with(b"\x89PNG\r\n\x1a\n") || image.len() > 8 * 1024 * 1024 {
        return Err(err("bad PNG"));
    }
    Ok(json!({"type":"image","data":{"file":format!("base64://{}",STANDARD.encode(image))}}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_fixed_profiles_and_plain_prompts() {
        assert_eq!(profile("z-image-turbo").0.len(), 3);
        assert_eq!(profile("sdxs").1, "512");
        assert!(valid_prompt("清晨的海边"));
        assert!(!valid_prompt("a < LoRa :x>"));
        assert!(!valid_prompt("a\nb"));
        assert!(command("/点歌 ../x").is_none());
    }
}
