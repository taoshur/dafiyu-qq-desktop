//! Thin compatibility exports over the same Rust implementation used by the resident engine.
use super::*;

#[napi]
pub fn dictionary(entries: Vec<(String, Vec<String>)>, stop: Vec<String>) {
    memory::dictionary(entries, stop)
}

#[napi]
pub fn tokenize(text: String) -> Vec<String> {
    memory::tokenize(text)
}

#[napi]
pub fn recall(
    pool: Vec<V>,
    query: Vec<String>,
    qqs: Vec<String>,
    range: Option<V>,
    now: f64,
    cfg: V,
    w: V,
    limit: u32,
) -> V {
    memory::recall(&pool, query, qqs, range, now, cfg, w, limit)
}

#[napi]
pub fn diary(path: String, op: String, v: V) -> Result<V> {
    memory::diary(path, op, v)
}

#[napi]
pub fn growth_context(
    traits: Vec<String>,
    topics: Vec<String>,
    mood: Option<String>,
    rel: Option<V>,
) -> String {
    memory::growth_context(traits, topics, mood, rel)
}

#[napi]
pub fn search(
    path: String,
    conv: String,
    qqs: Vec<String>,
    text: String,
    limit: u32,
    now: f64,
    range: Option<V>,
    own: Option<String>,
) -> Result<String> {
    memory::search(path, conv, qqs, text, limit, now, range, own)
}

#[napi]
pub async fn extract_window(path: String, limit: u32, context: u32) -> Result<V> {
    memory::extract_window(path, limit, context).await
}

#[napi]
pub async fn extraction_failure(
    path: String,
    key: String,
    conv: String,
    ids: Vec<f64>,
    reason: String,
    maximum: u32,
    now: i64,
) -> Result<u32> {
    memory::extraction_failure(path, key, conv, ids, reason, maximum, now).await
}

#[napi]
pub fn review_pending(
    file: String,
    batch: String,
    minimum: f64,
    maximum: u32,
    day_start: i64,
    now: i64,
) -> Result<V> {
    approval::review_pending(file, batch, minimum, maximum, day_start, now)
}

#[napi]
pub fn retain_message(file: String, target: String, data: V) -> Result<bool> {
    outbox::retain_message(file, target, data)
}

#[napi]
pub async fn drain_messages(file: String, target: String) -> Result<V> {
    outbox::drain_messages(file, target).await
}

#[napi]
pub struct MessageWriter(memory::MessageWriter);
#[napi]
impl MessageWriter {
    #[napi(constructor)]
    pub fn new(file: String) -> Result<Self> {
        memory::MessageWriter::new(file).map(Self)
    }
    #[napi]
    pub fn close(&self) -> Result<()> {
        self.0.close()
    }
    #[napi]
    pub fn ingest(&self, msg: V) -> Result<bool> {
        self.0.ingest(msg)
    }
}
