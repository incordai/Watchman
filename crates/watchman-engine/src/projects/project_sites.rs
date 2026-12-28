//! Local project dev-server site registry (`projects/project_sites.rs` pure-Rust port)
//! + live project dev-command auto-detection + OS developer software probing (`software.rs` port).

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

use crate::providers::watchman_data_dir;

const FILE: &str = "project-sites.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSiteConfig {
    pub id: String,
    pub project_path: String,
    pub name: String,
    pub port: u16,
    pub command: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DetectedProjectSite {
    pub name: String,
    pub slug: String,
    pub command: String,
    pub port: u16,
    pub detected_kind: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SoftwareProbeItem {
    pub id: &'static str,
    pub name: &'static str,
    pub purpose: &'static str,
    pub installed: bool,
    pub version: Option<String>,
    pub install_command: Option<&'static str>,
    pub install_page: &'static str,
}

fn sites_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(FILE))
}

pub fn load_project_sites() -> Vec<ProjectSiteConfig> {
    sites_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_project_sites(sites: &[ProjectSiteConfig]) -> Result<(), String> {
    let p = sites_path().ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(sites).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())
}

pub fn project_site_lan_url(port: u16) -> String {
    let ip = crate::integrations::lan::local_lan_ipv4().unwrap_or_else(|| "127.0.0.1".into());
    format!("http://{ip}:{port}")
}

pub fn slugify_site_name(raw: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    let clean = out.trim_matches('-').to_string();
    if clean.is_empty() {
        "site".into()
    } else {
        clean
    }
}

/// Auto-detects the likely dev server command and default port for a project folder.
pub fn detect_project_site_info(project_path: &str) -> DetectedProjectSite {
    let root = Path::new(project_path);
    let base = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("project")
        .to_string();
    let slug = slugify_site_name(&base);

    let pkg_path = root.join("package.json");
    if let Ok(raw) = fs::read_to_string(&pkg_path)
        && let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw)
    {
        let pm = if root.join("pnpm-lock.yaml").is_file() {
            "pnpm"
        } else if root.join("bun.lock").is_file() || root.join("bun.lockb").is_file() {
            "bun"
        } else if root.join("yarn.lock").is_file() {
            "yarn"
        } else {
            "npm"
        };
        let scripts = val.get("scripts").and_then(|s| s.as_object());
        if let Some(scripts) = scripts {
            if let Some(dev_script) = scripts.get("dev").and_then(|v| v.as_str()) {
                let port = if dev_script.contains("vite") || dev_script.contains("5173") {
                    5173
                } else if dev_script.contains("astro") || dev_script.contains("4321") {
                    4321
                } else if dev_script.contains("8080") {
                    8080
                } else {
                    3000
                };
                let cmd = if pm == "npm" {
                    "npm run dev".into()
                } else {
                    format!("{pm} dev")
                };
                return DetectedProjectSite {
                    name: base,
                    slug,
                    command: cmd,
                    port,
                    detected_kind: "Node / Web".into(),
                };
            }
            if scripts.contains_key("start") {
                return DetectedProjectSite {
                    name: base,
                    slug,
                    command: format!("{pm} start"),
                    port: 3000,
                    detected_kind: "Node".into(),
                };
            }
        }
    }

    if root.join("Cargo.toml").is_file() {
        return DetectedProjectSite {
            name: base,
            slug,
            command: "cargo run".into(),
            port: 8080,
            detected_kind: "Rust".into(),
        };
    }

    if root.join("pyproject.toml").is_file() || root.join("requirements.txt").is_file() {
        return DetectedProjectSite {
            name: base,
            slug,
            command: "python -m http.server 8000".into(),
            port: 8000,
            detected_kind: "Python".into(),
        };
    }

    DetectedProjectSite {
        name: base,
        slug,
        command: "npm run dev".into(),
        port: 3000,
        detected_kind: "Project".into(),
    }
}

fn probe_bin_version(bin: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::piped())
        .stdout(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let first = text
        .lines()
        .find(|l| !l.trim().is_empty())
        .or_else(|| {
            let err = String::from_utf8_lossy(&out.stderr);
            err.lines().find(|l| !l.trim().is_empty()).map(|_| "")
        })
        .unwrap_or("")
        .trim()
        .to_string();
    let cleaned = if first.is_empty() {
        String::from_utf8_lossy(&out.stderr)
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("installed")
            .trim()
            .to_string()
    } else {
        first
    };
    Some(cleaned.chars().take(48).collect())
}

/// Probes developer software Watchman works with (`software.rs` port): Git, Node.js, Rust/Cargo,
/// Python, Blender, Docker (headless WSL2/Colima), and Colima. Runs quickly on a background thread.
pub fn probe_installed_software() -> Vec<SoftwareProbeItem> {
    #[allow(clippy::type_complexity)]
    let specs: [(&'static str, &'static str, &'static str, &[&str], &[&str], Option<&'static str>, &'static str); 7] = [
        (
            "git",
            "Git",
            "Version control, worktrees, diffs, and project history",
            &["git"],
            &["--version"],
            Some(if cfg!(windows) { "winget install Git.Git" } else if cfg!(target_os = "macos") { "brew install git" } else { "sudo apt install -y git" }),
            "https://git-scm.com/downloads",
        ),
        (
            "node",
            "Node.js",
            "Web dev servers, npm/pnpm tooling, and JavaScript builds",
            &["node"],
            &["--version"],
            Some(if cfg!(windows) { "winget install OpenJS.NodeJS.LTS" } else if cfg!(target_os = "macos") { "brew install node" } else { "sudo apt install -y nodejs npm" }),
            "https://nodejs.org/",
        ),
        (
            "cargo",
            "Rust / Cargo",
            "Compiling native Rust crates and Watchman extensions",
            &["cargo"],
            &["--version"],
            None,
            "https://rustup.rs/",
        ),
        (
            "python",
            "Python",
            "Scripts, data analysis, and local AI/ML tooling",
            &["python3", "python"],
            &["--version"],
            Some(if cfg!(windows) { "winget install Python.Python.3.12" } else if cfg!(target_os = "macos") { "brew install python" } else { "sudo apt install -y python3" }),
            "https://www.python.org/downloads/",
        ),
        (
            "blender",
            "Blender",
            "3D modeling, rendering, and Watchman Studio asset workflows",
            &["blender"],
            &["--version"],
            Some(if cfg!(windows) { "winget install BlenderFoundation.Blender" } else if cfg!(target_os = "macos") { "brew install --cask blender" } else { "sudo snap install blender --classic" }),
            "https://www.blender.org/download/",
        ),
        (
            "docker",
            "Docker (Headless)",
            "Headless Linux containers (WSL2 Engine on Windows, Colima on macOS/Linux)",
            &["docker", "podman"],
            &[],
            Some(if cfg!(windows) {
                "wsl --install -d Ubuntu"
            } else if cfg!(target_os = "macos") {
                "brew install colima docker && colima start"
            } else {
                "curl -fsSL https://get.docker.com | sh"
            }),
            if cfg!(windows) {
                "https://learn.microsoft.com/en-us/windows/wsl/install"
            } else {
                "https://docs.docker.com/engine/install/"
            },
        ),
        (
            "colima",
            "Colima",
            "Lightweight headless Docker container runtime on macOS and Linux (no Desktop GUI)",
            &["colima"],
            &[],
            Some(if cfg!(target_os = "macos") {
                "brew install colima docker && colima start"
            } else if cfg!(windows) {
                "wsl --install -d Ubuntu"
            } else {
                "brew install colima || curl -fsSL https://github.com/abiosoft/colima/releases/latest/download/colima-Linux-x86_64 -o ~/.local/bin/colima && chmod +x ~/.local/bin/colima"
            }),
            "https://colima.run",
        ),
    ];

    specs
        .into_iter()
        .map(|(id, name, purpose, bins, args, install_command, install_page)| {
            let mut found = None;
            for b in bins {
                if args.is_empty() {
                    // Avoid spawning `docker.exe` on Windows which can wake Docker Desktop / WSL.
                    let in_path = std::env::var_os("PATH").is_some_and(|p| {
                        std::env::split_paths(&p).any(|dir| {
                            dir.join(b).is_file()
                                || (cfg!(windows) && dir.join(format!("{b}.exe")).is_file())
                        })
                    });
                    if in_path {
                        found = Some("installed".into());
                        break;
                    }
                } else if let Some(v) = probe_bin_version(b, args) {
                    found = Some(v);
                    break;
                }
            }
            SoftwareProbeItem {
                id,
                name,
                purpose,
                installed: found.is_some(),
                version: found,
                install_command,
                install_page,
            }
        })
        .collect()
}

/// Active public tunnel preview process (`cloudflared tunnel --url http://127.0.0.1:<port>`, `GAP-P1-11`).
pub struct SiteTunnelHandle {
    pub public_url: String,
    child: std::process::Child,
}

impl SiteTunnelHandle {
    pub fn stop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for SiteTunnelHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Starts a quick Cloudflare Tunnel (`cloudflared`) exposing loopback `port` and waits up to 12s
/// for the generated `https://*.trycloudflare.com` public URL.
pub fn start_site_tunnel(port: u16) -> Result<SiteTunnelHandle, String> {
    if port == 0 {
        return Err("Local site port must be non-zero.".into());
    }
    let mut cmd = Command::new("cloudflared");
    cmd.args(["tunnel", "--url", &format!("http://127.0.0.1:{port}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Install `cloudflared` to publish a site tunnel: {e}"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "cloudflared stderr pipe unavailable".to_string())?;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        use std::io::{BufRead, BufReader};
        let reader = BufReader::new(stderr);
        let mut sent = false;
        for line in reader.lines().map_while(Result::ok) {
            if !sent && let Some(pos) = line.find("https://") {
                let candidate: String = line[pos..]
                    .chars()
                    .take_while(|c| !c.is_whitespace() && *c != '|')
                    .collect();
                if candidate.contains(".trycloudflare.com") {
                    let _ = tx.send(candidate);
                    sent = true;
                }
            }
        }
    });
    match rx.recv_timeout(std::time::Duration::from_secs(12)) {
        Ok(url) => Ok(SiteTunnelHandle {
            public_url: url,
            child,
        }),
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            Err("Timed out waiting for cloudflared tunnel URL.".into())
        }
    }
}

/// Renders an OS daemon supervisor unit (macOS LaunchAgent plist, Linux systemd user unit,
/// or Windows `schtasks` command) for keeping Watchman headless/background services alive (`GAP-P1-11`).
pub fn render_daemon_supervisor_config(bin_path: &str, label: &str) -> String {
    if cfg!(target_os = "macos") {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
<plist version=\"1.0\"><dict>\n\
  <key>Label</key><string>{label}</string>\n\
  <key>ProgramArguments</key><array><string>{bin_path}</string><string>run</string></array>\n\
  <key>RunAtLoad</key><true/>\n\
  <key>KeepAlive</key><true/>\n\
</dict></plist>\n"
        )
    } else if cfg!(target_os = "linux") {
        format!(
            "[Unit]\nDescription=Watchman Headless Service ({label})\nAfter=network.target\n\n\
[Service]\nExecStart={bin_path} run\nRestart=on-failure\nRestartSec=3\n\n\
[Install]\nWantedBy=default.target\n"
        )
    } else {
        format!("schtasks /Create /SC ONLOGON /TN \"{label}\" /TR \"\\\"{bin_path}\\\" run\" /F")
    }
}
