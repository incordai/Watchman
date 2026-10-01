//! `watchman serve`: the app with no visible window, its WebSocket on a
//! fixed address, for a server.
//!
//! The window still runs (it holds the TypeScript engine, which hasn't left
//! it yet), hidden; on a Linux server it needs a display, such as Xvfb. The
//! WebSocket listens on `--listen` (default `127.0.0.1:6768`); put TLS in
//! front with a reverse proxy, and have remote clients use device tokens
//! (the owner token is refused from other machines and through a proxy).

use std::net::SocketAddr;
use std::path::Path;
use std::sync::OnceLock;

use serde_json::{json, Value};

use super::client::{self, Status};
use super::rpc::RuntimeInfo;

pub const DEFAULT_LISTEN: &str = "127.0.0.1:6768";
/// Exit code when another Watchman already runs with this profile.
pub const EXIT_ALREADY_RUNNING: i32 = 3;
pub const EXIT_USAGE: i32 = 2;

pub const USAGE: &str = "Usage: watchman serve [--listen HOST:PORT]

Runs Watchman with no visible window, its WebSocket on HOST:PORT
(default 127.0.0.1:6768). Prints one JSON line on stdout when ready.
Remote clients connect with a device token:
  watchman-cli call devices.add --params '{\"name\":\"phone\"}'";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServeOptions {
    pub listen: SocketAddr,
}

static SERVE: OnceLock<ServeOptions> = OnceLock::new();

/// Set once, before the app starts; `None` means the normal desktop app.
pub fn set(options: ServeOptions) {
    let _ = SERVE.set(options);
}

pub fn options() -> Option<&'static ServeOptions> {
    SERVE.get()
}

pub fn parse(args: &[String]) -> Result<ServeOptions, String> {
    let mut listen: Option<SocketAddr> = None;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--listen" if listen.is_none() => {
                let value = iter.next().ok_or("--listen needs HOST:PORT")?;
                let addr: SocketAddr = value.parse().map_err(|_| {
                    format!("--listen {value:?} is not HOST:PORT (an IP address and port)")
                })?;
                if addr.port() == 0 {
                    return Err("--listen needs a fixed port, not 0".into());
                }
                listen = Some(addr);
            }
            "--listen" => return Err("give --listen once".into()),
            other => return Err(format!("unknown option {other:?}")),
        }
    }
    Ok(ServeOptions {
        listen: listen.unwrap_or_else(|| DEFAULT_LISTEN.parse().expect("valid default")),
    })
}

/// Refuses to serve where another Watchman already runs with this app data:
/// two would share one database and one `runtime.json`.
pub fn check_single_instance(data_dir: &Path) -> Result<(), String> {
    match client::status(data_dir)? {
        Status::Running(found) => Err(format!(
            "another Watchman (process {}) is already running with this profile",
            found.pid
        )),
        Status::NotRunning | Status::Stale(_) => Ok(()),
    }
}

/// The one line printed when serving: what a supervisor or script needs, and
/// never a token.
pub fn ready_line(info: &RuntimeInfo, listen: SocketAddr, ws_endpoint: &str) -> Value {
    json!({
        "event": "watchman_server_ready",
        "schemaVersion": 1,
        "runtimeId": info.runtime_id,
        "pid": info.pid,
        "version": info.version,
        "listen": listen.to_string(),
        "wsEndpoint": ws_endpoint,
        "remote": !listen.ip().is_loopback(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn defaults_to_loopback_on_a_fixed_port() {
        let options = parse(&[]).unwrap();
        assert_eq!(options.listen.to_string(), DEFAULT_LISTEN);
        assert!(options.listen.ip().is_loopback());
        let wide = parse(&args(&["--listen", "0.0.0.0:7000"])).unwrap();
        assert_eq!(wide.listen.port(), 7000);
        let v6 = parse(&args(&["--listen", "[::1]:7000"])).unwrap();
        assert!(v6.listen.ip().is_loopback());
    }

    #[test]
    fn refuses_unclear_options() {
        for bad in [
            &["--listen"][..],
            &["--listen", "example.com:80"],
            &["--listen", "127.0.0.1"],
            &["--listen", "127.0.0.1:0"],
            &["--listen", "127.0.0.1:1", "--listen", "127.0.0.1:2"],
            &["--port", "80"],
        ] {
            assert!(parse(&args(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn serves_only_where_no_other_watchman_runs() {
        let dir = std::env::temp_dir().join(format!("watchman-serve-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(check_single_instance(&dir).is_ok(), "nothing there");
        let mut found = super::super::discovery::Discovery {
            schema: super::super::discovery::SCHEMA,
            runtime_id: "rt-other".into(),
            pid: std::process::id(),
            endpoint: "127.0.0.1:1".into(),
            token: "t".into(),
            started_at: 1,
            version: "1".into(),
            ws_endpoint: None,
        };
        super::super::discovery::write(&dir, &found).unwrap();
        let error = check_single_instance(&dir).unwrap_err();
        assert!(error.contains("already running"), "{error}");
        // A file left by a process that is gone does not block.
        let mut child = std::process::Command::new(if cfg!(windows) { "cmd" } else { "true" })
            .args(if cfg!(windows) {
                &["/C", "exit"][..]
            } else {
                &[][..]
            })
            .spawn()
            .unwrap();
        found.pid = child.id();
        child.wait().unwrap();
        super::super::discovery::write(&dir, &found).unwrap();
        assert!(check_single_instance(&dir).is_ok());
    }

    #[test]
    fn the_ready_line_says_where_and_never_a_token() {
        let info = RuntimeInfo {
            runtime_id: "rt-1".into(),
            pid: 42,
            version: "1.2.3".into(),
            started_at: 1,
        };
        let line = ready_line(&info, "0.0.0.0:6768".parse().unwrap(), "0.0.0.0:6768");
        assert_eq!(line["event"], "watchman_server_ready");
        assert_eq!(line["schemaVersion"], 1);
        assert_eq!(line["remote"], true);
        assert!(line.get("token").is_none());
        let local = ready_line(&info, DEFAULT_LISTEN.parse().unwrap(), DEFAULT_LISTEN);
        assert_eq!(local["remote"], false);
    }
}
