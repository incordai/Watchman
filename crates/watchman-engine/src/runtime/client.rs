//! Loopback HTTP RPC client (`runtime/client.rs` & `bin/watchman-cli.rs` counterpart).
//! Zero MCP — speaks directly to `LocalRpcServer` (`POST http://127.0.0.1:<port>/rpc`).

#![deny(unsafe_code)]

use serde_json::{Value, json};

use crate::{client_with_timeout, post_json, read_owner_token};

pub fn call_local_rpc(port: u16, method: &str, params: Value) -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let url = format!("http://127.0.0.1:{port}/rpc");
    let v = post_json(
        &client,
        &url,
        json!({ "method": method, "params": params }),
        tok.as_deref(),
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(v.get("result").cloned().unwrap_or(Value::Null))
    } else {
        Err(v
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("RPC call failed")
            .to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::server::LocalRpcServer;

    #[test]
    fn client_roundtrips_with_loopback_rpc_server() {
        let srv = LocalRpcServer::start(0).unwrap();
        let res = call_local_rpc(srv.port, "runtime.status", json!({})).unwrap();
        assert_eq!(res.get("os").and_then(Value::as_str), Some(std::env::consts::OS));
        srv.stop();
    }
}
