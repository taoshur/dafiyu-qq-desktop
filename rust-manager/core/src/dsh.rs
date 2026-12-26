//! DSH wire format only. The client retains its existing transport, cancellation and session.
use super::*;

#[napi]
pub fn dsh_request(method: String, body: String, id: V) -> Result<V> {
    let endpoint = method.replace('.', "/");
    if endpoint.is_empty()
        || endpoint.split('/').any(|s| {
            s.is_empty()
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'$' | b'_' | b'-'))
        })
    {
        return Err(err("无效的 DSH 方法"));
    }
    let mut payload: V = serde_json::from_str(&body).map_err(|_| err("无效的 DSH 请求"))?;
    if payload.is_null() {
        payload = json!({});
    }
    if endpoint == "session/prompt" && !payload["requestId"].is_string() {
        if !payload.is_object() {
            return Err(err("提示请求缺少对象"));
        }
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(err)?;
        bytes[6] = (bytes[6] & 15) | 64;
        bytes[8] = (bytes[8] & 63) | 128;
        let raw = format!("{:032x}", u128::from_be_bytes(bytes));
        payload["requestId"] = json!(format!(
            "{}-{}-{}-{}-{}",
            &raw[..8],
            &raw[8..12],
            &raw[12..16],
            &raw[16..20],
            &raw[20..]
        ));
    }
    let args = match endpoint.as_str() {
        "session/list" => json!({"_request":payload}),
        "session/create"
        | "session/prompt"
        | "session/cancel"
        | "session/selectModel"
        | "session/rename"
        | "session/fork"
        | "session/updateQueue"
        | "session/page"
        | "session/search"
        | "session/follow"
        | "session/projections"
        | "workspace/create"
        | "workspace/rename"
        | "workspace/delete"
        | "workspace/archiveSession"
        | "workspace/insertBefore"
        | "workspace/insertSessionBefore" => json!({"request":payload}),
        "agentPresets/list" | "settings/describe" => json!({}),
        _ => payload,
    };
    Ok(json!({"type":"client-request","rpcId":id,"method":endpoint,"payload":{"args":args}}))
}

#[napi]
pub fn dsh_response(id: V, body: String) -> Result<V> {
    let v: V = serde_json::from_str(&body).map_err(|_| err("无效的 DSH 响应"))?;
    if v["type"] != "server-response" || v["rpcId"] != id || !v["result"].is_object() {
        return Err(err("DSH 响应类型或请求编号不匹配"));
    }
    Ok(v)
}
