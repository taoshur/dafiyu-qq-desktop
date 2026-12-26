use super::*;
use napi_derive::napi;
use tokio::sync::oneshot;
#[napi]
pub struct Relay {
    stop: Mutex<Option<oneshot::Sender<()>>>,
}
#[napi]
impl Relay {
    #[napi]
    pub fn close(&self) {
        if let Ok(mut s) = self.stop.lock() {
            s.take();
        }
    }
}
#[napi]
pub async fn start_relay(port: u32, target: u32, exe: String) -> Result<Relay> {
    let stop = crate::relay_io::start(port, target, exe)
        .await
        .map_err(err)?;
    Ok(Relay {
        stop: Mutex::new(Some(stop)),
    })
}
