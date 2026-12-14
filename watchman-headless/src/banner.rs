// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Dotted dot-matrix terminal banner & window title for interactive headless
//! Watchman sessions. Strictly writes to `stderr` only when attached to an
//! interactive TTY and never when `--json` or `WATCHMAN_NO_BANNER=1` is set,
//! so machine-readable `stdout` pipelines are never affected.

use std::io::{IsTerminal, Write};

const WORDMARK: [&str; 6] = [
    "██╗    ██╗ █████╗ ████████╗ ██████╗██╗  ██╗███╗   ███╗ █████╗ ███╗   ██╗",
    "██║    ██║██╔══██╗╚══██╔══╝██╔════╝██║  ██║████╗ ████║██╔══██╗████╗  ██║",
    "██║ █╗ ██║███████║   ██║   ██║     ███████║██╔████╔██║███████║██╔██╗ ██║",
    "██║███╗██║██╔══██║   ██║   ██║     ██╔══██║██║╚██╔╝██║██╔══██║██║╚██╗██║",
    "╚███╔███╔╝██║  ██║   ██║   ╚██████╗██║  ██║██║ ╚═╝ ██║██║  ██║██║ ╚████║",
    " ╚══╝╚══╝ ╚═╝  ╚═╝   ╚═╝    ╚═════╝╚═╝  ╚═╝╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═══╝",
];

const GRADIENT_CODES: [&str; 6] = [
    "\x1b[1;38;2;223;139;112m", // Watchman --color-logo clay highlight (#DF8B70)
    "\x1b[1;38;2;217;119;87m",  // Watchman logo clay orange (#D97757)
    "\x1b[1;38;2;217;119;87m",  // Watchman logo clay orange (#D97757)
    "\x1b[1;38;2;204;107;75m",  // warm terracotta (#CC6B4B)
    "\x1b[1;38;2;188;93;63m",   // burnt clay (#BC5D3F)
    "\x1b[1;38;2;166;79;52m",   // deep clay shadow (#A64F34)
];

const RESET: &str = "\x1b[0m";
const DIM: &str = "\x1b[90m";
const BOLD_WHITE: &str = "\x1b[1;97m";
const CLAY: &str = "\x1b[38;2;217;119;87m";
const CLAY_SOFT: &str = "\x1b[38;2;223;139;112m";

/// Map the CLI subcommand to a clean human-readable startup subtitle.
pub fn subtitle_for_command(cmd: Option<&str>) -> &'static str {
    match cmd {
        None | Some("help" | "--help" | "-h") => "Headless Autonomous CLI",
        Some("serve") => "Starting Headless Engine",
        Some("run") => "Starting Task Pipeline",
        Some("status" | "connectors") => "Connector & Link Status",
        Some("setup") => "Setting Up Watchman Environment",
        Some("pair" | "qr") => "Pairing Owner Mobile App",
        Some("login" | "auth") => "Incord Account Sign-In",
        Some("devices") => "Paired Mobile Devices",
        Some("orch") => "Multi-Worker Orchestrator",
        Some("update" | "upgrade") => "Updating Watchman & Connectors",
        Some("install-connectors") => "Installing Connectors",
        Some("doctor") => "System Health Diagnostics",
        Some("uninstall" | "unsetup") => "Disconnecting Watchman",
        Some(_) => "Headless CLI",
    }
}

/// Format the dotted WATCHMAN banner (colorized when `color` is true).
pub fn render(version: &str, subtitle: &str, detail: Option<&str>, color: bool) -> String {
    let mut out = String::new();
    let rule = "┄".repeat(72);
    if color {
        out.push_str(&format!("\n{DIM}  {rule}{RESET}\n"));
        for (line, code) in WORDMARK.iter().zip(GRADIENT_CODES.iter()) {
            out.push_str(&format!("  {code}{line}{RESET}\n"));
        }
        out.push_str(&format!(
            "  {CLAY}●{RESET} {BOLD_WHITE}Watchman v{version}{RESET}  {DIM}·{RESET}  {CLAY_SOFT}{subtitle}{RESET}"
        ));
        if let Some(extra) = detail.filter(|d| !d.trim().is_empty()) {
            out.push_str(&format!("  {DIM}·{RESET}  {DIM}{extra}{RESET}"));
        }
        out.push_str(&format!("  {DIM}·  incord.ai{RESET}\n"));
        out.push_str(&format!("{DIM}  {rule}{RESET}\n\n"));
    } else {
        out.push_str(&format!("\n  {rule}\n"));
        for line in WORDMARK {
            out.push_str(&format!("  {line}\n"));
        }
        out.push_str(&format!("  * Watchman v{version}  ·  {subtitle}"));
        if let Some(extra) = detail.filter(|d| !d.trim().is_empty()) {
            out.push_str(&format!("  ·  {extra}"));
        }
        out.push_str("  ·  incord.ai\n");
        out.push_str(&format!("  {rule}\n\n"));
    }
    out
}

/// Returns true when the current invocation should display the interactive terminal banner.
pub fn should_show(args: &[String]) -> bool {
    if args.iter().any(|a| a == "--json") {
        return false;
    }
    if std::env::var("WATCHMAN_NO_BANNER").ok().as_deref() == Some("1") {
        return false;
    }
    if std::env::var("TERM").ok().as_deref() == Some("dumb") {
        return false;
    }
    std::io::stderr().is_terminal()
}

/// Print the dotted WATCHMAN startup banner & set the terminal window title on `stderr`
/// when running interactively (no-op for `--json` or non-TTY pipes).
pub fn maybe_print(args: &[String]) {
    if !should_show(args) {
        return;
    }
    let version = env!("CARGO_PKG_VERSION");
    let subtitle = subtitle_for_command(args.first().map(String::as_str));
    let use_color = std::env::var_os("NO_COLOR").is_none();
    let mut err = std::io::stderr();
    let _ = write!(err, "\x1b]0;Watchman v{version} · {subtitle}\x07");
    let _ = write!(err, "{}", render(version, subtitle, None, use_color));
    let _ = err.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_dotted_wordmark_with_version_and_subtitle() {
        let widths: Vec<usize> = WORDMARK.iter().map(|line| line.chars().count()).collect();
        assert!(
            widths.iter().all(|&w| w == widths[0]),
            "all rows must align: {widths:?}"
        );
        let plain = render(
            "1.0.9",
            "Starting Headless Engine",
            Some("127.0.0.1:6768"),
            false,
        );
        assert!(plain.contains("Watchman v1.0.9"));
        assert!(plain.contains("Starting Headless Engine"));
        assert!(plain.contains("127.0.0.1:6768"));
        assert!(plain.contains("██╗    ██╗"));
        assert!(!plain.contains("\x1b["));

        let colored = render("1.0.9", "Starting Task Pipeline", None, true);
        assert!(colored.contains("\x1b[1;38;2;217;119;87m"));
        assert!(colored.contains("Starting Task Pipeline"));
    }

    #[test]
    fn suppresses_banner_when_json_flag_is_present() {
        assert!(!should_show(&["status".into(), "--json".into()]));
    }
}
