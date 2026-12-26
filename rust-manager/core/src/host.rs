use super::*;
use crate::transport::{local, HTTP};

// This read-only MCP is deliberately limited to one local OneBot operation.
async fn probe(config: &V) -> V {
    let base = config["httpUrl"]
        .as_str()
        .unwrap_or("http://127.0.0.1:3000");
    let Ok(url) = local(
        &format!("{}/get_login_info", base.trim_end_matches('/')),
        "http",
    ) else {
        return json!({"reachable":false,"hint":"请检查本机 OneBot HTTP 地址"});
    };
    let mut req = HTTP.get(url).timeout(Duration::from_secs(5));
    if let Some(token) = config["accessToken"].as_str().filter(|s| !s.is_empty()) {
        req = req.bearer_auth(token);
    }
    let offline =
        || json!({"reachable":false,"hint":"SnowLuma 网关不可达，请检查服务及 OneBot HTTP 端口"});
    let Ok(mut response) = req.send().await else {
        return offline();
    };
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let mut out = offline();
        out["httpStatus"] = json!(status);
        if status == 426 {
            out["hint"] = json!("请使用 OneBot HTTP 端口，不要使用 WebSocket 端口");
        }
        return out;
    }
    let mut bytes = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if bytes.len() + chunk.len() <= 65536 => {
                bytes.extend_from_slice(&chunk)
            }
            Ok(None) => break,
            _ => return offline(),
        }
    }
    let Ok(body) = serde_json::from_slice::<V>(&bytes) else {
        return offline();
    };
    if body["status"] == "ok" && body["retcode"] == 0 {
        json!({"reachable":true,"online":true,"user_id":body["data"]["user_id"],"nickname":body["data"]["nickname"]})
    } else {
        json!({"reachable":true,"online":false,"retcode":body["retcode"],"wording":body["wording"]})
    }
}

#[napi]
pub async fn host_rpc(request: V, config: V) -> V {
    let id = &request["id"];
    let fail = |code: i32, message: &str| json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}});
    if request["jsonrpc"] != "2.0"
        || !request["method"].is_string()
        || request
            .get("id")
            .is_some_and(|v| !v.is_string() && !v.is_number())
    {
        return json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid request"}});
    }
    if request.get("id").is_none() {
        return V::Null;
    }
    let params = &request["params"];
    let result = match request["method"].as_str().unwrap_or_default() {
        "initialize" => {
            let version = match params["protocolVersion"].as_str() {
                Some(v @ ("2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25")) => v,
                _ => "2025-11-25",
            };
            json!({"protocolVersion":version,"capabilities":{"tools":{"listChanged":false}},
                "serverInfo":{"name":"snowluma-host","version":"0.2.0-r4"}})
        }
        "ping" => json!({}),
        "tools/list" => {
            json!({"tools":[{"name":"snowluma_status","description":"只读检查 SnowLuma OneBot 网关与 QQ 在线状态，返回账号信息。不会启动服务。",
            "inputSchema":{"type":"object","properties":{},"additionalProperties":false}}]})
        }
        "tools/call" => {
            if params["name"] != "snowluma_status"
                || params
                    .get("arguments")
                    .is_some_and(|v| !v.as_object().is_some_and(|o| o.is_empty()))
            {
                return fail(-32602, "Invalid tool or arguments");
            }
            let info = probe(&config).await;
            json!({"content":[{"type":"text","text":info.to_string()}]})
        }
        _ => return fail(-32601, "Method not found"),
    };
    json!({"jsonrpc":"2.0","id":id,"result":result})
}

// One dispatcher implementation, one allowlist per launched MCP. Never expose tools
// from another entry point or route arbitrary method names to JavaScript.
#[napi]
pub struct ToolRouter {
    info: V,
    tools: V,
    names: std::collections::HashSet<String>,
}
#[napi]
impl ToolRouter {
    #[napi(constructor)]
    pub fn new(name: String, version: String, tools: Vec<V>) -> Result<Self> {
        let mut names = std::collections::HashSet::new();
        for t in &tools {
            let n = t["name"]
                .as_str()
                .filter(|v| !v.is_empty())
                .ok_or_else(|| err("missing tool name"))?;
            if !names.insert(n.to_owned()) || !t["inputSchema"].is_object() {
                return Err(err("duplicate or invalid MCP tool"));
            }
        }
        Ok(Self {
            info: json!({"name":name,"version":version}),
            tools: json!({"tools":tools}),
            names,
        })
    }
    #[napi]
    pub fn route(&self, line: String) -> V {
        let bad = |id: &V, code: i32, message: &str| json!({"reply":{"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}});
        if line.len() > 8 * 1024 * 1024 {
            return bad(&V::Null, -32600, "Request too large");
        }
        let Ok(request) = serde_json::from_str::<V>(&line) else {
            return bad(&V::Null, -32700, "Parse error");
        };
        let id = &request["id"];
        if request["jsonrpc"] != "2.0"
            || !request["method"].is_string()
            || request
                .get("id")
                .is_some_and(|i| !i.is_string() && !i.is_number())
        {
            return bad(&V::Null, -32600, "Invalid request");
        }
        let p = &request["params"];
        let method = request["method"].as_str().unwrap();
        if request.get("id").is_none() {
            return if method == "notifications/cancelled" {
                json!({"cancel":p["requestId"]})
            } else {
                V::Null
            };
        }
        let result = match method {
            "initialize" => {
                let version = match p["protocolVersion"].as_str() {
                    Some(v @ ("2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25")) => v,
                    _ => "2025-11-25",
                };
                json!({"protocolVersion":version,"capabilities":{"tools":{"listChanged":false}},"serverInfo":self.info})
            }
            "ping" => json!({}),
            "tools/list" => self.tools.clone(),
            "tools/call" => {
                let name = p["name"].as_str().unwrap_or("");
                if !self.names.contains(name) || p.get("arguments").is_some_and(|v| !v.is_object())
                {
                    return bad(id, -32602, "Invalid tool or arguments");
                }
                return json!({"invoke":name,"id":id,"args":p.get("arguments").cloned().unwrap_or_else(||json!({}))});
            }
            _ => return bad(id, -32601, "Method not found"),
        };
        json!({"reply":{"jsonrpc":"2.0","id":id,"result":result}})
    }
}
