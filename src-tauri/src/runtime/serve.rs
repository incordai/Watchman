// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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

pub const USAGE: &str = "Usage: watchman serve [--listen HOST:PORT] [--allow-host NAME]...

Runs Watchman with no visible window, its WebSocket on HOST:PORT
(default 127.0.0.1:6768), and the web client at http://HOST:PORT/.
Prints one JSON line on stdout when ready. A browser may use an IP
address or localhost; --allow-host adds a name, such as the domain a
reverse proxy serves it under. Remote clients connect with a device token:
  watchman-cli call devices.add --params '{\"name\":\"phone\",\"access\":\"read\"}'";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServeOptions {
    pub listen: SocketAddr,
    /// Host names a browser may reach the web client by (`--allow-host`).
    pub allow_hosts: Vec<String>,
}

/// A host name as `--allow-host` takes it: labels of letters, digits and
/// hyphens, no port, no scheme.
fn valid_host_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 253
        && name.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

static SERVE: OnceLock<ServeOptions> = OnceLock::new();

/// Set once, before the app starts; `None` means the normal desktop app.
pub fn set(options: ServeOptions) {
    let _ = SERVE.set(options);
}

pub fn options() -> Option<&'static ServeOptions> {
    SERVE.get()
}

/// Whether this launch is `watchman serve`, asked by its hidden window
/// (`src/platform/tauri/serving.ts`): there it starts none of the desktop-only
/// watchers nobody sees, whose engine reads a box's engine would refuse
/// without its key (only the runtime holds it, `engine.rs` `engine_key`).
#[tauri::command]
pub fn runtime_serving() -> bool {
    options().is_some()
}

pub fn parse(args: &[String]) -> Result<ServeOptions, String> {
    let mut listen: Option<SocketAddr> = None;
    let mut allow_hosts: Vec<String> = Vec::new();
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
            "--allow-host" => {
                let name = iter.next().ok_or("--allow-host needs a host name")?;
                if !valid_host_name(name) {
                    return Err(format!(
                        "--allow-host {name:?} is not a host name (no scheme or port)"
                    ));
                }
                allow_hosts.push(name.to_ascii_lowercase());
            }
            other => return Err(format!("unknown option {other:?}")),
        }
    }
    Ok(ServeOptions {
        listen: listen.unwrap_or_else(|| DEFAULT_LISTEN.parse().expect("valid default")),
        allow_hosts,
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

const DOT_WORDMARK: [&str; 6] = [
    "██╗    ██╗ █████╗ ████████╗ ██████╗██╗  ██╗███╗   ███╗ █████╗ ███╗   ██╗",
    "██║    ██║██╔══██╗╚══██╔══╝██╔════╝██║  ██║████╗ ████║██╔══██╗████╗  ██║",
    "██║ █╗ ██║███████║   ██║   ██║     ███████║██╔████╔██║███████║██╔██╗ ██║",
    "██║███╗██║██╔══██║   ██║   ██║     ██╔══██║██║╚██╔╝██║██╔══██║██║╚██╗██║",
    "╚███╔███╔╝██║  ██║   ██║   ╚██████╗██║  ██║██║ ╚═╝ ██║██║  ██║██║ ╚████║",
    " ╚══╝╚══╝ ╚═╝  ╚═╝   ╚═╝    ╚═════╝╚═╝  ╚═╝╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═══╝",
];

const DOT_GRADIENT: [&str; 6] = [
    "\x1b[1;38;2;223;139;112m", // Watchman --color-logo clay highlight (#DF8B70)
    "\x1b[1;38;2;217;119;87m",  // Watchman logo clay orange (#D97757)
    "\x1b[1;38;2;217;119;87m",  // Watchman logo clay orange (#D97757)
    "\x1b[1;38;2;204;107;75m",  // warm terracotta (#CC6B4B)
    "\x1b[1;38;2;188;93;63m",   // burnt clay (#BC5D3F)
    "\x1b[1;38;2;166;79;52m",   // deep clay shadow (#A64F34)
];

/// Formats the dotted Watchman terminal startup banner shown on `stderr` when
/// `watchman serve` is launched in an interactive terminal (leaving `stdout` as
/// one pure JSON line for scripts and supervisors).
pub fn startup_banner(
    info: &RuntimeInfo,
    listen: SocketAddr,
    ws_endpoint: &str,
    color: bool,
) -> String {
    let rule = "┄".repeat(72);
    let mut out = String::new();
    if color {
        out.push_str(&format!("\n\x1b[90m  {rule}\x1b[0m\n"));
        for (line, code) in DOT_WORDMARK.iter().zip(DOT_GRADIENT.iter()) {
            out.push_str(&format!("  {code}{line}\x1b[0m\n"));
        }
        out.push_str(&format!(
            "  \x1b[38;2;217;119;87m●\x1b[0m \x1b[1;97mWatchman v{}\x1b[0m  \x1b[90m·\x1b[0m  \x1b[38;2;223;139;112mHeadless Server Ready\x1b[0m  \x1b[90m·  http://{listen}  ·  ws://{ws_endpoint}  ·  pid {}\x1b[0m\n",
            info.version, info.pid
        ));
        out.push_str(&format!("\x1b[90m  {rule}\x1b[0m\n\n"));
    } else {
        out.push_str(&format!("\n  {rule}\n"));
        for line in DOT_WORDMARK {
            out.push_str(&format!("  {line}\n"));
        }
        out.push_str(&format!(
            "  * Watchman v{}  ·  Headless Server Ready  ·  http://{listen}  ·  ws://{ws_endpoint}  ·  pid {}\n",
            info.version, info.pid
        ));
        out.push_str(&format!("  {rule}\n\n"));
    }
    out
}

/// Emits the dotted Watchman banner and ANSI terminal title to `stderr` only
/// when `stderr` is an interactive TTY (never breaking non-TTY supervisors).
pub fn print_tty_banner(info: &RuntimeInfo, listen: SocketAddr, ws_endpoint: &str) {
    use std::io::{IsTerminal, Write};
    if std::env::var("WATCHMAN_NO_BANNER").ok().as_deref() == Some("1")
        || !std::io::stderr().is_terminal()
    {
        return;
    }
    let color = std::env::var_os("NO_COLOR").is_none();
    let mut err = std::io::stderr();
    let _ = write!(
        err,
        "\x1b]0;Watchman v{} · Headless ({listen})\x07",
        info.version
    );
    let _ = write!(err, "{}", startup_banner(info, listen, ws_endpoint, color));
    let _ = err.flush();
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
        assert!(options.allow_hosts.is_empty());
        let named = parse(&args(&[
            "--allow-host",
            "Watchman.Example.com",
            "--allow-host",
            "box-2",
        ]))
        .unwrap();
        assert_eq!(named.allow_hosts, ["watchman.example.com", "box-2"]);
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
            &["--allow-host"],
            &["--allow-host", "https://x.example.com"],
            &["--allow-host", "x.example.com:443"],
            &["--allow-host", "-bad.example"],
            &["--allow-host", "a..b"],
            &["--allow-host", "*.example.com"],
        ] {
            assert!(parse(&args(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn serves_only_where_no_other_watchman_runs() {
        let dir = crate::test_dir::TestDir::new("serve");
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
        let banner = startup_banner(
            &info,
            DEFAULT_LISTEN.parse().unwrap(),
            DEFAULT_LISTEN,
            false,
        );
        assert!(banner.contains("Watchman v1.2.3"));
        assert!(banner.contains("Headless Server Ready"));
        assert!(banner.contains("██╗    ██╗"));
        let widths: Vec<usize> = DOT_WORDMARK
            .iter()
            .map(|line| line.chars().count())
            .collect();
        assert!(
            widths.iter().all(|&w| w == widths[0]),
            "aligned rows: {widths:?}"
        );
    }
}
