//! The WebSocket transport: the same methods and envelope as the loopback
//! line transport (`server.rs`), one request per text message and many per
//! connection, for the web client and remote clients.
//!
//! A browser always sends an `Origin` header and is not held back by CORS
//! here, so any web page could open this socket; a connection that carries an
//! Origin is refused at the handshake. (Every request still needs the token.)
//! The web client, when it comes, will be served from an allowed origin.

use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::http::StatusCode;
use tungstenite::protocol::WebSocketConfig;
use tungstenite::{accept_hdr_with_config, Message};

use super::rpc::{dispatch, response, ErrorCode, RpcError, MAX_REQUEST_BYTES};
use super::server::Shared;

/// Open connections at once; more are refused at the handshake.
pub const MAX_CONNECTIONS: usize = 32;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
/// A connection that sends nothing for this long is closed.
const IDLE_TIMEOUT: Duration = Duration::from_secs(600);

/// Counts a connection while it lives.
struct Slot(Arc<AtomicUsize>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn refuse(status: StatusCode, why: &str) -> ErrorResponse {
    let mut refusal = ErrorResponse::new(Some(why.to_string()));
    *refusal.status_mut() = status;
    refusal
}

/// Serves `listener` on background threads and returns its address.
pub fn serve(listener: TcpListener, shared: Arc<Shared>) -> std::io::Result<SocketAddr> {
    let addr = listener.local_addr()?;
    let open = Arc::new(AtomicUsize::new(0));
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            let count = open.fetch_add(1, Ordering::SeqCst) + 1;
            let slot = Slot(open.clone());
            // A few over the limit get a "busy" answer; a flood is closed
            // without a thread, so it can't pile threads up.
            if count > MAX_CONNECTIONS * 2 {
                continue;
            }
            let shared = shared.clone();
            thread::spawn(move || connection(stream, shared, count > MAX_CONNECTIONS, slot));
        }
    });
    Ok(addr)
}

// The handshake check's `Result<Response, ErrorResponse>` is fixed by
// tungstenite's `Callback` trait; its large error can't be boxed here.
#[allow(clippy::result_large_err)]
fn connection(stream: TcpStream, shared: Arc<Shared>, over_capacity: bool, _slot: Slot) {
    let _ = stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT));
    let _ = stream.set_write_timeout(Some(HANDSHAKE_TIMEOUT));
    let check = |request: &Request, reply: Response| -> Result<Response, ErrorResponse> {
        if request.headers().contains_key("origin") {
            return Err(refuse(
                StatusCode::FORBIDDEN,
                "browser origins are not accepted",
            ));
        }
        if over_capacity {
            return Err(refuse(
                StatusCode::SERVICE_UNAVAILABLE,
                "Watchman is busy; retry shortly",
            ));
        }
        Ok(reply)
    };
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_REQUEST_BYTES))
        .max_frame_size(Some(MAX_REQUEST_BYTES));
    let Ok(mut socket) = accept_hdr_with_config(stream, check, Some(config)) else {
        return;
    };
    let _ = socket.get_ref().set_read_timeout(Some(IDLE_TIMEOUT));
    let runtime_id = shared.host.runtime().runtime_id.clone();
    loop {
        let reply = match socket.read() {
            Ok(Message::Text(text)) => dispatch(
                text.as_str(),
                &shared.token,
                &shared.registry,
                shared.host.as_ref(),
            ),
            Ok(Message::Binary(_)) => response(
                "",
                &runtime_id,
                Err(RpcError::new(
                    ErrorCode::InvalidRequest,
                    "send each request as a JSON text message",
                )),
            ),
            // Pings are answered by the library as they are read.
            Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_)) => continue,
            Ok(Message::Close(_)) | Err(_) => return,
        };
        if socket
            .send(Message::Text(reply.to_string().into()))
            .is_err()
        {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::Registry;
    use super::*;
    use serde_json::{json, Value};
    use tungstenite::client::IntoClientRequest;
    use tungstenite::stream::MaybeTlsStream;
    use tungstenite::WebSocket;

    type Client = WebSocket<MaybeTlsStream<TcpStream>>;

    fn start() -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let shared = Arc::new(Shared {
            registry: Registry::new(super::super::methods::all()).unwrap(),
            host: Box::new(TestHost::new()),
            token: "secret".into(),
        });
        serve(listener, shared).unwrap()
    }

    fn open(addr: SocketAddr) -> Client {
        tungstenite::connect(format!("ws://{addr}/")).unwrap().0
    }

    fn ask(client: &mut Client, request: Value) -> Value {
        client
            .send(Message::Text(request.to_string().into()))
            .unwrap();
        match client.read().unwrap() {
            Message::Text(text) => serde_json::from_str(text.as_str()).unwrap(),
            other => panic!("expected a text reply, got {other:?}"),
        }
    }

    #[test]
    fn answers_many_requests_on_one_connection() {
        let addr = start();
        let mut client = open(addr);
        for n in 0..3 {
            let reply = ask(
                &mut client,
                json!({"id": format!("r{n}"), "token": "secret", "method": "runtime.status"}),
            );
            assert_eq!(reply["id"], format!("r{n}"));
            assert_eq!(reply["ok"], true);
            assert_eq!(reply["meta"]["runtimeId"], "rt-test");
        }
        let reply = ask(
            &mut client,
            json!({"id": "n", "token": "secret", "method": "notes.list"}),
        );
        assert_eq!(reply["result"], json!([]));
    }

    #[test]
    fn a_refused_request_leaves_the_connection_usable() {
        let addr = start();
        let mut client = open(addr);
        let reply = ask(
            &mut client,
            json!({"id": "a", "token": "wrong", "method": "runtime.status"}),
        );
        assert_eq!(reply["error"]["code"], "unauthorized");
        client.send(Message::Text("not json".into())).unwrap();
        let Message::Text(text) = client.read().unwrap() else {
            panic!()
        };
        assert!(text.as_str().contains("invalid_request"));
        client.send(Message::Binary(vec![1, 2, 3].into())).unwrap();
        let Message::Text(text) = client.read().unwrap() else {
            panic!()
        };
        assert!(text.as_str().contains("JSON text message"));
        let reply = ask(
            &mut client,
            json!({"id": "b", "token": "secret", "method": "runtime.status"}),
        );
        assert_eq!(reply["ok"], true);
    }

    #[test]
    fn refuses_a_browser_origin_at_the_handshake() {
        let addr = start();
        let mut request = format!("ws://{addr}/").into_client_request().unwrap();
        request
            .headers_mut()
            .insert("origin", "https://any-site.example".parse().unwrap());
        let error = tungstenite::connect(request).unwrap_err().to_string();
        assert!(error.contains("403"), "{error}");
    }

    #[test]
    fn drops_a_connection_that_sends_an_oversized_message() {
        let addr = start();
        let mut client = open(addr);
        let big = "x".repeat(MAX_REQUEST_BYTES + 1);
        let _ = client.send(Message::Text(big.into()));
        assert!(
            client.read().is_err(),
            "the server closes instead of answering"
        );
    }

    #[test]
    fn closes_a_flood_without_answering_or_holding_a_thread() {
        use std::io::Read;
        let addr = start();
        // Raw connections that never finish the handshake each hold a slot
        // until the handshake timeout.
        let held: Vec<TcpStream> = (0..MAX_CONNECTIONS * 2)
            .map(|_| TcpStream::connect(addr).unwrap())
            .collect();
        thread::sleep(Duration::from_millis(300));
        let mut extra = TcpStream::connect(addr).unwrap();
        extra
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut buf = [0u8; 16];
        // Closed at once: end of stream, not a 503 and not a 3 s wait.
        let started = std::time::Instant::now();
        assert_eq!(extra.read(&mut buf).unwrap_or(0), 0);
        assert!(started.elapsed() < Duration::from_secs(2));
        drop(held);
    }

    #[test]
    fn refuses_connections_beyond_the_limit_and_frees_them_on_close() {
        let addr = start();
        let mut held: Vec<Client> = (0..MAX_CONNECTIONS).map(|_| open(addr)).collect();
        let error = tungstenite::connect(format!("ws://{addr}/"))
            .unwrap_err()
            .to_string();
        assert!(error.contains("503"), "{error}");
        // Closing one makes room again.
        let mut first = held.remove(0);
        first.close(None).unwrap();
        let _ = first.read();
        drop(first);
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            match tungstenite::connect(format!("ws://{addr}/")) {
                Ok(_) => break,
                Err(_) if std::time::Instant::now() < deadline => {
                    thread::sleep(Duration::from_millis(50))
                }
                Err(e) => panic!("no room after a close: {e}"),
            }
        }
    }
}
