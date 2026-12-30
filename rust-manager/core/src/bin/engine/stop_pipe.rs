//! Shared per-launch cooperative stop channel for the two managed services.
use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::windows::named_pipe::ServerOptions,
    sync::watch,
    time::timeout,
};
pub(super) async fn stop_pipe(
    key: String,
    stop: watch::Sender<bool>,
) -> std::result::Result<(), String> {
    let name = format!(r"\\.\pipe\dafiyu-bridge-stop-v1-{}", std::process::id());
    let mut server = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .create(&name)
        .map_err(|e| e.to_string())?;
    loop {
        server.connect().await.map_err(|e| e.to_string())?;
        let mut incoming = [0u8; 32];
        if matches!(
            timeout(Duration::from_secs(1), server.read_exact(&mut incoming)).await,
            Ok(Ok(_))
        ) && incoming == key.as_bytes()
        {
            let _ = server.write_all(b"1").await;
            stop.send_replace(true);
            return Ok(());
        }
        server.disconnect().map_err(|e| e.to_string())?;
    }
}
