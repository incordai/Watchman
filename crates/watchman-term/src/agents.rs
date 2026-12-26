//! Allowlisted terminal agent CLI catalog and safe Windows `.cmd`/`.bat` shim launcher.
//!
//! Direct pure-Rust port of `D:\Projects\watchman\src-tauri\src\agents\terminal_agents.rs`
//! (zero shell interpolation for arguments — every argument is a compile-time constant).

use std::path::{Path, PathBuf};

use serde::Serialize;

pub struct TerminalAgent {
    pub id: &'static str,
    pub label: &'static str,
    /// Tried in order; the first found on `PATH` runs.
    pub binaries: &'static [&'static str],
    pub args: &'static [&'static str],
}

/// Interactive terminal agents supported by Watchman (same safe catalog + Grok Build CLI).
pub const CATALOG: &[TerminalAgent] = &[
    TerminalAgent {
        id: "aider",
        label: "Aider",
        binaries: &["aider"],
        args: &[],
    },
    TerminalAgent {
        id: "antigravity",
        label: "Antigravity",
        binaries: &["agy"],
        args: &[],
    },
    TerminalAgent {
        id: "amp",
        label: "Amp",
        binaries: &["amp"],
        args: &[],
    },
    TerminalAgent {
        id: "auggie",
        label: "Auggie",
        binaries: &["auggie"],
        args: &[],
    },
    TerminalAgent {
        id: "claude",
        label: "Claude Code",
        binaries: &["claude"],
        args: &[],
    },
    TerminalAgent {
        id: "cline",
        label: "Cline",
        binaries: &["cline"],
        args: &[],
    },
    TerminalAgent {
        id: "codex",
        label: "Codex",
        binaries: &["codex"],
        args: &[],
    },
    TerminalAgent {
        id: "continue",
        label: "Continue",
        binaries: &["cn"],
        args: &[],
    },
    TerminalAgent {
        id: "copilot",
        label: "GitHub Copilot",
        binaries: &["copilot"],
        args: &[],
    },
    TerminalAgent {
        id: "crush",
        label: "Crush",
        binaries: &["crush"],
        args: &[],
    },
    TerminalAgent {
        id: "droid",
        label: "Droid",
        binaries: &["droid"],
        args: &[],
    },
    TerminalAgent {
        id: "gemini",
        label: "Gemini CLI",
        binaries: &["gemini"],
        args: &[],
    },
    TerminalAgent {
        id: "goose",
        label: "Goose",
        binaries: &["goose"],
        args: &[],
    },
    TerminalAgent {
        id: "grok",
        label: "Grok Build",
        binaries: &["grok"],
        args: &[],
    },
    TerminalAgent {
        id: "kimi",
        label: "Kimi",
        binaries: &["kimi", "kimi-code"],
        args: &[],
    },
    TerminalAgent {
        id: "kiro",
        label: "Kiro",
        binaries: &["kiro-cli"],
        args: &["chat", "--tui"],
    },
    TerminalAgent {
        id: "mistral-vibe",
        label: "Mistral Vibe",
        binaries: &["vibe", "mistral-vibe"],
        args: &[],
    },
    TerminalAgent {
        id: "opencode",
        label: "OpenCode",
        binaries: &["opencode"],
        args: &[],
    },
    TerminalAgent {
        id: "qwen",
        label: "Qwen Code",
        binaries: &["qwen"],
        args: &[],
    },
];

pub fn find(id: &str) -> Option<&'static TerminalAgent> {
    CATALOG.iter().find(|agent| agent.id == id)
}

/// What a PTY runs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Program {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(&'static str, &'static str)>,
    /// Dynamic per-launch environment overrides (e.g. isolated multi-account `HOME` / `USERPROFILE`).
    pub env_overrides: Vec<(String, String)>,
    pub label: Option<&'static str>,
}

impl Program {
    pub fn default_shell() -> Self {
        if cfg!(windows) {
            // Prefer PowerShell 7 if present, then Windows PowerShell, then cmd.exe.
            let program = which_on_path("pwsh")
                .or_else(|| which_on_path("powershell"))
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| {
                    std::env::var("COMSPEC")
                        .ok()
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "cmd.exe".into())
                });
            let lower = program.to_ascii_lowercase();
            let args = if lower.contains("powershell") || lower.contains("pwsh") {
                vec!["-NoLogo".to_string()]
            } else {
                Vec::new()
            };
            Self {
                program,
                args,
                env: Vec::new(),
                env_overrides: Vec::new(),
                label: None,
            }
        } else {
            let shell = std::env::var("SHELL")
                .ok()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "/bin/sh".into());
            let args = vec!["-l".to_string()];
            Self {
                program: shell,
                args,
                env: Vec::new(),
                env_overrides: Vec::new(),
                label: None,
            }
        }
    }

    /// Builds a safe PTY `Program` for an explicit executable path with dynamic env overrides
    /// (used for in-app Antigravity multi-account `/login` tabs).
    pub fn from_binary_with_env(
        binary: &Path,
        args: &[&str],
        env_overrides: Vec<(String, String)>,
        label: &'static str,
    ) -> Result<Self, String> {
        let mut prog = if cfg!(windows) {
            windows_program(binary, args)?
        } else {
            Program {
                program: binary.to_string_lossy().into_owned(),
                args: args.iter().map(|a| (*a).to_string()).collect(),
                env: Vec::new(),
                env_overrides: Vec::new(),
                label: None,
            }
        };
        prog.env_overrides = env_overrides;
        prog.label = Some(label);
        Ok(prog)
    }

    pub fn display_shell_name(&self) -> String {
        Path::new(&self.program)
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("shell")
            .to_string()
    }
}

/// Pure-Rust `PATH` lookup honoring `PATHEXT` on Windows and common npm/cargo bin directories.
pub fn which_on_path(binary: &str) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();

    // Include common user CLI directories even if launched from Explorer before shell init.
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home = PathBuf::from(home);
        dirs.push(home.join(".cargo").join("bin"));
        dirs.push(home.join(".local").join("bin"));
        if cfg!(windows) {
            dirs.push(home.join(".bun").join("bin"));
        }
    }
    if cfg!(windows)
        && let Some(appdata) = std::env::var_os("APPDATA")
    {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }

    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .ok()
            .map(|v| {
                v.split(';')
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.trim().to_string())
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| vec![".EXE".into(), ".CMD".into(), ".BAT".into(), ".COM".into()])
    } else {
        vec![String::new()]
    };

    for dir in dirs {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let direct = dir.join(binary);
        if is_executable_file(&direct) {
            return Some(direct);
        }
        if cfg!(windows) {
            for ext in &exts {
                let candidate = dir.join(format!("{binary}{ext}"));
                if is_executable_file(&candidate) {
                    return Some(candidate);
                }
                let lower = dir.join(format!("{binary}{}", ext.to_ascii_lowercase()));
                if is_executable_file(&lower) {
                    return Some(lower);
                }
            }
        }
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.is_file())
}

fn locate(agent: &TerminalAgent) -> Option<PathBuf> {
    agent.binaries.iter().find_map(|name| which_on_path(name))
}

/// Resolves an allowlisted agent id to a safe PTY `Program`.
pub fn launch(id: &str) -> Result<Program, String> {
    let agent = find(id).ok_or_else(|| format!("{id} is not an agent Watchman can start."))?;
    let binary = locate(agent).ok_or_else(|| {
        format!(
            "{} isn't installed: `{}` was not found on PATH.",
            agent.label, agent.binaries[0]
        )
    })?;
    let mut program = if cfg!(windows) {
        windows_program(&binary, agent.args)?
    } else {
        unix_program(&Program::default_shell().program, &binary, agent.args)
    };
    program.label = Some(agent.label);
    Ok(program)
}

fn unix_program(shell: &str, binary: &Path, args: &[&str]) -> Program {
    let name = Path::new(shell)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let script = match name {
        "sh" | "bash" | "zsh" | "dash" | "ksh" => "exec \"$0\" \"$@\"",
        "fish" => "exec $argv",
        _ => {
            return Program {
                program: binary.to_string_lossy().into_owned(),
                args: args.iter().map(|arg| (*arg).to_string()).collect(),
                env: Vec::new(),
                env_overrides: Vec::new(),
                label: None,
            };
        }
    };
    let mut argv = vec![
        "-l".to_string(),
        "-i".to_string(),
        "-c".to_string(),
        script.to_string(),
        binary.to_string_lossy().into_owned(),
    ];
    argv.extend(args.iter().map(|arg| (*arg).to_string()));
    Program {
        program: shell.to_string(),
        args: argv,
        env: Vec::new(),
        env_overrides: Vec::new(),
        label: None,
    }
}

fn windows_program(binary: &Path, args: &[&str]) -> Result<Program, String> {
    let env = vec![("NoDefaultCurrentDirectoryInExePath", "1")];
    if !is_batch(binary) {
        return Ok(Program {
            program: binary.to_string_lossy().into_owned(),
            args: args.iter().map(|arg| (*arg).to_string()).collect(),
            env,
            env_overrides: Vec::new(),
            label: None,
        });
    }
    let path = binary.to_string_lossy();
    if path.contains('%') || path.contains('"') {
        return Err(format!(
            "{path} can't be run safely by cmd.exe: its path has a % or \" in it."
        ));
    }
    let comspec = std::env::var("COMSPEC")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "cmd.exe".into());
    // Pass args directly as argv items to ConPTY / `cmd.exe /d /v:off /s /c` so `alacritty_terminal`
    // formats them safely without shell injection.
    let mut cmd_args = vec![
        "/d".to_string(),
        "/v:off".to_string(),
        "/s".to_string(),
        "/c".to_string(),
        path.into_owned(),
    ];
    cmd_args.extend(args.iter().map(|a| (*a).to_string()));
    Ok(Program {
        program: comspec,
        args: cmd_args,
        env,
        env_overrides: Vec::new(),
        label: None,
    })
}

fn is_batch(binary: &Path) -> bool {
    binary
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAgentInfo {
    pub id: &'static str,
    pub label: &'static str,
    pub command: String,
    pub installed: bool,
}

/// Lists every allowlisted terminal agent CLI and whether it exists on `PATH`.
pub fn list_agents() -> Vec<TerminalAgentInfo> {
    CATALOG
        .iter()
        .map(|agent| TerminalAgentInfo {
            id: agent.id,
            label: agent.label,
            command: std::iter::once(agent.binaries[0])
                .chain(agent.args.iter().copied())
                .collect::<Vec<_>>()
                .join(" "),
            installed: locate(agent).is_some(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_agent_has_a_unique_simple_id_and_safe_args() {
        let mut ids = std::collections::HashSet::new();
        for agent in CATALOG {
            assert!(ids.insert(agent.id), "{} twice", agent.id);
            assert!(
                agent
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b == b'-'),
                "{}",
                agent.id
            );
            assert!(!agent.binaries.is_empty(), "{}", agent.id);
            for arg in agent.args {
                assert!(
                    arg.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'),
                    "{arg}"
                );
            }
        }
    }

    #[test]
    fn unknown_agent_ids_are_refused() {
        assert!(launch("rm").is_err());
        assert!(launch("aider; calc").is_err());
        assert!(launch("").is_err());
    }

    #[test]
    fn batch_path_with_percent_or_quote_is_refused() {
        assert!(windows_program(Path::new(r"C:\100%\npm\x.cmd"), &[]).is_err());
        assert!(windows_program(Path::new("C:\\a\"b\\x.cmd"), &[]).is_err());
        let ok = windows_program(Path::new(r"C:\npm\gemini.cmd"), &["--version"]).unwrap();
        assert_eq!(ok.env, [("NoDefaultCurrentDirectoryInExePath", "1")]);
        assert!(ok.args.iter().any(|a| a == "/d"));
        assert!(ok.args.iter().any(|a| a == "--version"));
    }
}
