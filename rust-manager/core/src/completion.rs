use super::*;
use tokio::sync::watch;
#[path = "model_http.rs"]
mod model_http;
use model_http::perform;
#[napi]
pub struct Completion {
    cancel: watch::Sender<bool>,
}
#[napi]
impl Completion {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            cancel: watch::channel(false).0,
        }
    }
    #[napi]
    pub fn abort(&self) {
        self.cancel.send_replace(true);
    }
    #[napi]
    pub async fn chat(&self, base: String, token: String, params: V, timeout_ms: u32) -> Result<V> {
        // Build the prompt on the Rust runtime and keep the serialized request off the JS thread.
        let mut trace = self
            .request(base, token, crate::shared::chat_body(params), timeout_ms)
            .await?;
        let content = trace
            .pointer_mut("/data/choices/0/message/content")
            .map(V::take)
            .unwrap_or_default();
        trace["reply"] = V::String(crate::onebot::format_reply(match content {
            V::String(value) => value,
            _ => String::new(),
        }));
        // The ledger only needs metadata. Drop choices and provider-specific extras.
        if let Some(data) = trace["data"].as_object_mut() {
            data.retain(|k, _| matches!(k.as_str(), "model" | "usage" | "created"));
        }
        Ok(trace)
    }
    #[napi]
    pub async fn request(
        &self,
        base: String,
        token: String,
        body: String,
        timeout_ms: u32,
    ) -> Result<V> {
        let mut cancel = self.cancel.subscribe();
        if *cancel.borrow() {
            return Err(err("cancelled"));
        }
        tokio::select! {
         biased;
         _=cancel.changed()=>Err(err("cancelled")),
         result=tokio::time::timeout(Duration::from_millis(timeout_ms.max(1) as u64),perform(base,token,body))=>result.map_err(|_|err("model timeout"))?
        }
    }
}
