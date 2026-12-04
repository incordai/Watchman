// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Agent CLIs Watchman has no harness for, run in a terminal tab.
//!
//! Aider, Goose, Gemini CLI and the rest have their own interactive UI: the tab
//! starts the CLI in the project folder and the user works in it directly. The
//! catalog lives here, and a tab names an entry by id: what runs is always one
//! of these binaries, found on PATH, with these fixed arguments. No text from
//! the UI ever reaches a command line, which matters on Windows, where an npm
//! CLI is a `.cmd` shim that `cmd.exe` parses.

use std::path::Path;

use serde::Serialize;

pub struct TerminalAgent {
    pub id: &'static str,
    pub label: &'static str,
    /// Tried in order; the first found on PATH runs.
    pub binaries: &'static [&'static str],
    pub args: &'static [&'static str],
}

/// Launch commands follow each CLI's own documentation for its interactive
/// mode (the same set Orca ships, `shared/tui-agent-config.ts`).
pub const CATALOG: &[TerminalAgent] = &[
    TerminalAgent {
        id: "aider",
        label: "Aider",
        binaries: &["aider"],
        args: &[],
    },
    TerminalAgent {
        // Its interactive screen is also where it signs in (`/login`): it has
        // no sign-in subcommand, so Settings › Accounts opens it here.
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
        id: "cline",
        label: "Cline",
        binaries: &["cline"],
        args: &[],
    },
    // `continue` is a shell keyword; Continue's CLI is `cn`.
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
        id: "kimi",
        label: "Kimi",
        binaries: &["kimi", "kimi-code"],
        args: &[],
    },
    // The installer ships `kiro-cli`; its interactive agent is the `chat` TUI.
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
        id: "qwen",
        label: "Qwen Code",
        binaries: &["qwen"],
        args: &[],
    },
];

pub fn find(id: &str) -> Option<&'static TerminalAgent> {
    CATALOG.iter().find(|agent| agent.id == id)
}

fn locate(agent: &TerminalAgent) -> Option<std::path::PathBuf> {
    agent
        .binaries
        .iter()
        .find_map(|name| crate::harness::which_via_login_shell(name))
}

/// What a PTY runs.
pub struct Program {
    pub program: String,
    pub args: Vec<String>,
    /// Windows: the command line after the program, written as is. `cmd.exe`
    /// parses its own command line, not by the C-runtime rules `args` follow.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub raw_args: Option<String>,
    pub env: Vec<(&'static str, &'static str)>,
    /// The agent's name, reported as the tab's running process: the agent is
    /// the PTY's own process, which a foreground-process lookup skips.
    pub label: Option<&'static str>,
}

impl Program {
    pub fn shell((program, args): (String, Vec<String>)) -> Self {
        Program {
            program,
            args,
            raw_args: None,
            env: Vec::new(),
            label: None,
        }
    }
}

/// How the tab for agent `id` starts. `shell` is the user's terminal shell,
/// which runs the agent on Unix so the agent gets the same environment
/// (API keys exported in `.zshrc`, say) a shell tab would.
pub fn launch(id: &str, shell: (String, Vec<String>)) -> Result<Program, String> {
    // `install-<software>`: Settings › Services' Install button (`software.rs`). What runs is that software's own install
    // command from a fixed table, in a shell that stays open; software that is already installed opens a plain shell.
    if let Some(software) = id.strip_prefix(crate::software::INSTALL_PREFIX) {
        return crate::software::launch_installer(software, shell);
    }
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
        unix_program(&shell.0, &binary, agent.args)
    };
    program.label = Some(agent.label);
    Ok(program)
}

/// Through the user's shell, as an interactive login shell like a shell tab,
/// which then `exec`s the agent. Its path and arguments are positional
/// parameters, never parsed as script. A shell this doesn't know runs nothing
/// extra: the agent starts directly.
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
                raw_args: None,
                env: Vec::new(),
                label: None,
            }
        }
    };
    let mut argv = vec![
        "-l".to_string(),
        "-i".to_string(),
        "-c".to_string(),
        script.to_string(),
    ];
    argv.push(binary.to_string_lossy().into_owned());
    argv.extend(args.iter().map(|arg| (*arg).to_string()));
    Program {
        program: shell.to_string(),
        args: argv,
        raw_args: None,
        env: Vec::new(),
        label: None,
    }
}

fn windows_program(binary: &Path, args: &[&str]) -> Result<Program, String> {
    // An npm shim runs plain `node`, which cmd.exe would look for in the
    // project folder first: a repo's own node.exe must not run instead.
    let env = vec![("NoDefaultCurrentDirectoryInExePath", "1")];
    if !is_batch(binary) {
        return Ok(Program {
            program: binary.to_string_lossy().into_owned(),
            args: args.iter().map(|arg| (*arg).to_string()).collect(),
            raw_args: None,
            env,
            label: None,
        });
    }
    let comspec = std::env::var("COMSPEC")
        .ok()
        .filter(|comspec| !comspec.is_empty())
        .unwrap_or_else(|| "cmd.exe".into());
    Ok(Program {
        program: comspec,
        args: Vec::new(),
        raw_args: Some(batch_command_line(binary, args)?),
        env,
        label: None,
    })
}

/// `cmd.exe` runs a batch file. With `/s`, it drops only the outer quotes and
/// runs the rest as written, so inside the inner quotes a path's `& ( ) ^` are
/// plain characters. `%` would still expand, so such a path is refused; the
/// arguments are this catalog's constants.
fn batch_command_line(binary: &Path, args: &[&str]) -> Result<String, String> {
    let path = binary.to_string_lossy();
    if path.contains('%') || path.contains('"') {
        return Err(format!(
            "{path} can't be run safely by cmd.exe: its path has a % or \" in it."
        ));
    }
    let tail: String = args.iter().map(|arg| format!(" {arg}")).collect();
    Ok(format!("/d /v:off /s /c \"\"{path}\"{tail}\""))
}

fn is_batch(binary: &Path) -> bool {
    binary
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAgentInfo {
    id: &'static str,
    label: &'static str,
    /// What runs, as the user would type it.
    command: String,
    installed: bool,
}

/// Every catalog agent and whether it is on PATH. Off the main thread: each
/// entry is a few filesystem checks.
#[tauri::command(async)]
pub fn terminal_agents_list() -> Vec<TerminalAgentInfo> {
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
    fn every_agent_has_a_unique_simple_id_and_a_binary() {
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
            // Constants cmd.exe would read as syntax can't be arguments.
            for arg in agent.args {
                assert!(
                    arg.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'),
                    "{arg}"
                );
            }
        }
    }

    #[test]
    fn an_unknown_agent_is_refused() {
        let shell = ("/bin/zsh".to_string(), vec!["-l".to_string()]);
        assert!(launch("rm", shell.clone()).is_err());
        assert!(launch("aider; calc", shell.clone()).is_err());
        assert!(launch("", shell).is_err());
    }

    #[test]
    fn on_unix_the_users_shell_execs_the_agent_as_positional_arguments() {
        let bin = Path::new("/opt/my tools/$(evil)/kiro-cli");
        let zsh = unix_program("/bin/zsh", bin, &["chat", "--tui"]);
        assert_eq!(zsh.program, "/bin/zsh");
        assert_eq!(
            zsh.args,
            [
                "-l",
                "-i",
                "-c",
                "exec \"$0\" \"$@\"",
                "/opt/my tools/$(evil)/kiro-cli",
                "chat",
                "--tui"
            ]
        );
        let fish = unix_program("/usr/local/bin/fish", bin, &[]);
        assert_eq!(fish.args[3], "exec $argv");
        // A shell with other syntax: the agent runs directly.
        let nu = unix_program("/usr/bin/nu", bin, &["chat"]);
        assert_eq!(nu.program, "/opt/my tools/$(evil)/kiro-cli");
        assert_eq!(nu.args, ["chat"]);
    }

    #[test]
    fn a_batch_shim_gets_a_command_line_cmd_reads_literally() {
        let line =
            batch_command_line(Path::new(r"C:\Users\John (Dev)\R&D\npm\gemini.cmd"), &[]).unwrap();
        assert_eq!(
            line,
            r#"/d /v:off /s /c ""C:\Users\John (Dev)\R&D\npm\gemini.cmd"""#
        );
        let with_args =
            batch_command_line(Path::new(r"C:\npm\kiro-cli.cmd"), &["chat", "--tui"]).unwrap();
        assert_eq!(
            with_args,
            r#"/d /v:off /s /c ""C:\npm\kiro-cli.cmd" chat --tui""#
        );
        assert!(batch_command_line(Path::new(r"C:\100%\npm\x.cmd"), &[]).is_err());
    }

    /// The command line above, through the real cmd.exe, from a folder whose
    /// name is full of what cmd.exe treats as syntax.
    #[cfg(windows)]
    #[test]
    fn cmd_runs_a_shim_from_a_path_full_of_its_syntax() {
        use std::os::windows::process::CommandExt;
        let dir =
            std::env::temp_dir().join(format!("watchman agent (a&b) ^x {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let shim = dir.join("probe.cmd");
        std::fs::write(&shim, "@echo shim-ran %*\r\n").unwrap();
        let program = windows_program(&shim, &["chat", "--tui"]).unwrap();
        let output = std::process::Command::new(&program.program)
            .raw_arg(program.raw_args.as_deref().unwrap())
            .output()
            .unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "{stdout}");
        assert_eq!(stdout.trim(), "shim-ran chat --tui");
    }

    #[cfg(windows)]
    #[test]
    fn a_native_binary_runs_itself_and_never_searches_the_project_folder() {
        let exe = windows_program(Path::new(r"C:\tools\goose.exe"), &[]).unwrap();
        assert_eq!(exe.program, r"C:\tools\goose.exe");
        assert!(exe.args.is_empty() && exe.raw_args.is_none());
        assert_eq!(exe.env, [("NoDefaultCurrentDirectoryInExePath", "1")]);
    }
}
