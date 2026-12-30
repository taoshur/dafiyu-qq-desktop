#![cfg_attr(not(test), windows_subsystem = "windows")]
#[path = "engine/stop_pipe.rs"]
mod control_pipe;
#[path = "engine/supervisor.rs"]
mod supervisor;
use control_pipe::stop_pipe;
#[path = "engine/snow.rs"]
mod snow;
#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    if let Some(mode @ ("--snow" | "--snow-eco")) = std::env::args_os()
        .nth(1)
        .as_deref()
        .and_then(|m| m.to_str())
    {
        std::process::exit(snow::run(mode == "--snow-eco").await.unwrap_or(1));
    }
    std::process::exit(supervisor::run(false).await.unwrap_or_else(|e| {
        eprintln!("bridge host: {e}");
        1
    }))
}
