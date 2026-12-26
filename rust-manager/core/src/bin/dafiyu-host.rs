#![cfg_attr(not(test), windows_subsystem = "windows")]
#[path = "engine/supervisor.rs"]
mod supervisor;
#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    std::process::exit(supervisor::run(false).await.unwrap_or_else(|e| {
        eprintln!("bridge host: {e}");
        1
    }))
}
