// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The software Watchman works with (the owner, 2026-11-20: Settings › Services lists Claude CLI, Codex, Copilot, git,
//! Blender and any other software the app needs, each installed or not with its version and status, a missing one with a
//! button that runs its official install command in a Watchman terminal).
//!
//! DETECTION reuses the harness resolvers (`harness.rs` `resolve_claude`, `resolve_codex`, `resolve_copilot`), so a CLI is
//! found where Watchman itself would run it, and `which_via_login_shell` for the rest; the version is what the program
//! prints for `--version`, run with a time limit ([`status_of`]).
//!
//! INSTALLING is a terminal tab, never a command line from the UI (`terminal_agents.rs` header): the tab names `install-<id>`
//! and what runs is a command from [`install_for`], a table of the commands each project's own documentation gives
//! (the source of each is in [`install_for`]'s comments), with the shell Watchman already uses
//! ([`installer_program`]). Where a project documents no command for a system (Blender on Windows and macOS), there is
//! none here, and the button opens its download page instead. A tab that is restored after the software is installed
//! opens a plain shell, so a restart never runs an installer twice.
//!
//! `software_status` is called by `src/features/settings/model/software.ts`.

use std::collections::BTreeMap;
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::terminal_agents::Program;

/// What the id of an installer's terminal tab starts with: `install-claude`.
pub const INSTALL_PREFIX: &str = "install-";

/// The systems the install commands are given for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    Windows,
    Mac,
    Linux,
}

/// This system.
pub fn current_os() -> Os {
    if cfg!(windows) {
        Os::Windows
    } else if cfg!(target_os = "macos") {
        Os::Mac
    } else {
        Os::Linux
    }
}

/// One piece of software.
pub struct Software {
    pub id: &'static str,
    pub name: &'static str,
    /// What Watchman uses it for, in plain words.
    pub purpose: &'static str,
}

/// In the order the page lists them.
pub const SOFTWARE: &[Software] = &[
    Software {
        id: "claude",
        name: "Claude Code",
        purpose: "Runs Claude sessions",
    },
    Software {
        id: "codex",
        name: "Codex",
        purpose: "Runs Codex sessions",
    },
    Software {
        id: "copilot",
        name: "GitHub Copilot",
        purpose: "Runs Copilot sessions",
    },
    Software {
        id: "antigravity",
        name: "Antigravity",
        purpose: "Runs Antigravity sessions",
    },
    Software {
        id: "git",
        name: "Git",
        purpose: "Branches, worktrees and history of every project",
    },
    Software {
        id: "gh",
        name: "GitHub CLI",
        purpose: "Pull requests, issues, releases and GitHub sign-in for agents",
    },
    Software {
        id: "docker",
        name: "Docker",
        purpose: "Containers and sandboxed test environments for agents",
    },
    #[cfg(not(windows))]
    Software {
        id: "colima",
        name: "Colima",
        purpose: "Lightweight open-source Docker container runtime on macOS and Linux",
    },
    Software {
        id: "blender",
        name: "Blender",
        purpose: "3D models and scenes",
    },
];

pub fn find(id: &str) -> Option<&'static Software> {
    SOFTWARE.iter().find(|software| software.id == id)
}

/// How to install a piece of software on one system.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Install {
    /// The command to run in a terminal; none where the project documents none for this system.
    pub command: Option<String>,
    /// The project's own page for installing it.
    pub page: String,
}

/// The package manager a Linux machine has, for Git's install line: what is on PATH, in the order Git's own page lists them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Packages {
    Apt,
    Dnf,
    Pacman,
    Zypper,
    Apk,
    None,
}

/// What a machine has to install with, read once for [`install_for`].
#[derive(Debug, Clone, Copy)]
pub struct Tools {
    /// macOS: Homebrew is installed.
    pub brew: bool,
    pub packages: Packages,
}

/// One piece of software's install lines in `memory-engine.json` `watchman.software.<id>`: each page and command is keyed
/// by the system (`windows`, `mac`, `linux`), with `default` for every other, and, for a command, by the finer key of
/// [`command_keys`] first (`mac_brew`, `apt`, ...).
#[derive(Debug, Deserialize)]
struct Lines {
    page: BTreeMap<String, String>,
    #[serde(default)]
    command: BTreeMap<String, String>,
}

fn lines() -> &'static BTreeMap<String, Lines> {
    static LOADED: OnceLock<BTreeMap<String, Lines>> = OnceLock::new();
    LOADED.get_or_init(|| {
        serde_json::from_value(crate::memory_engine::settings().watchman["software"].clone())
            .expect("memory-engine.json's watchman.software is valid")
    })
}

/// The keys of an install command to try, finest first.
fn command_keys(os: Os, tools: Tools) -> Vec<&'static str> {
    match os {
        Os::Windows => vec!["windows", "default"],
        Os::Mac => vec![
            if tools.brew {
                "mac_brew"
            } else {
                "mac_no_brew"
            },
            "mac",
            "default",
        ],
        Os::Linux => vec![
            match tools.packages {
                Packages::Apt => "apt",
                Packages::Dnf => "dnf",
                Packages::Pacman => "pacman",
                Packages::Zypper => "zypper",
                Packages::Apk => "apk",
                Packages::None => "no_packages",
            },
            "linux",
            "default",
        ],
    }
}

/// The first of `keys` that `table` has.
fn first_of(table: &BTreeMap<String, String>, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| table.get(*key)).cloned()
}

/// The install of `id` on `os`, as each project's own documentation gives it (read 2026-11-20, kept in
/// `memory-engine.json` `watchman.software`, where each line is): Claude Code from code.claude.com/docs/en/setup, Codex from
/// github.com/openai/codex, GitHub Copilot CLI from github.com/github/copilot-cli, Git from git-scm.com/install (Linux:
/// its package manager, which the page runs as root, so `sudo` there), Blender from docs.blender.org/manual (Linux's snap,
/// with `sudo`; its Windows and macOS pages give a download, not a command, so there is no command there).
pub fn install_for(id: &str, os: Os, tools: Tools) -> Option<Install> {
    let entry = lines().get(id)?;
    let os_key = match os {
        Os::Windows => "windows",
        Os::Mac => "mac",
        Os::Linux => "linux",
    };
    Some(Install {
        command: first_of(&entry.command, &command_keys(os, tools)),
        page: first_of(&entry.page, &[os_key, "default"]).unwrap_or_default(),
    })
}

/// The machine's own tools, looked up on PATH.
fn tools_here() -> Tools {
    let has = |name: &str| crate::harness::which_via_login_shell(name).is_some();
    let packages = if has("apt-get") {
        Packages::Apt
    } else if has("dnf") {
        Packages::Dnf
    } else if has("pacman") {
        Packages::Pacman
    } else if has("zypper") {
        Packages::Zypper
    } else if has("apk") {
        Packages::Apk
    } else {
        Packages::None
    };
    Tools {
        brew: has("brew"),
        packages,
    }
}

/// The first version number in what a program printed for `--version`: `2.1.330 (Claude Code)`, `codex-cli 0.167.0`,
/// `GitHub Copilot CLI 1.0.114.`, `git version 2.45.1.windows.1`, `Blender 4.2.3 LTS`. `None` when it printed none.
pub fn version_of(output: &str) -> Option<String> {
    let line = output
        .lines()
        .map(str::trim)
        .find(|line| line.chars().any(|c| c.is_ascii_digit()))?;
    let start = line.find(|c: char| c.is_ascii_digit())?;
    let rest = &line[start..];
    let end = rest
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(rest.len());
    let version = rest[..end].trim_end_matches('.');
    (!version.is_empty()).then(|| version.to_string())
}

/// Where Blender is on this machine: PATH, then where this system's installer puts it.
fn blender_path() -> Option<std::path::PathBuf> {
    crate::harness::which_via_login_shell("blender").or_else(blender_where_installed)
}

/// `C:\Program Files\Blender Foundation\Blender 4.2\blender.exe`: the newest folder.
#[cfg(windows)]
fn blender_where_installed() -> Option<std::path::PathBuf> {
    let root = std::env::var_os("ProgramFiles")
        .map(std::path::PathBuf::from)?
        .join("Blender Foundation");
    let mut folders: Vec<_> = std::fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .collect();
    folders.sort();
    folders
        .into_iter()
        .rev()
        .map(|folder| folder.join("blender.exe"))
        .find(|exe| exe.is_file())
}

#[cfg(target_os = "macos")]
fn blender_where_installed() -> Option<std::path::PathBuf> {
    let app = std::path::PathBuf::from("/Applications/Blender.app/Contents/MacOS/Blender");
    app.is_file().then_some(app)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn blender_where_installed() -> Option<std::path::PathBuf> {
    let snap = std::path::PathBuf::from("/snap/bin/blender");
    snap.is_file().then_some(snap)
}

/// Where `id` is installed, as Watchman would run it.
fn path_of(id: &str) -> Option<std::path::PathBuf> {
    match id {
        "claude" => crate::harness::resolve_claude(),
        "codex" => crate::harness::resolve_codex(),
        "copilot" => crate::harness::resolve_copilot(),
        // Prefer `agy` CLI so `--version` returns immediately on Windows and macOS/Linux; fall back to the ACP server.
        "antigravity" => {
            crate::harness::resolve_agy_cli().or_else(crate::harness::resolve_antigravity)
        }
        "git" => crate::harness::which_via_login_shell("git"),
        "gh" => crate::harness::which_via_login_shell("gh"),
        "docker" => crate::harness::which_via_login_shell("docker"),
        "colima" => crate::harness::which_via_login_shell("colima"),
        "blender" => blender_path(),
        _ => None,
    }
}

/// How long a program gets to print its version.
const VERSION_WAIT: Duration = Duration::from_secs(8);

/// One piece of software, as the page shows it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SoftwareStatus {
    pub id: &'static str,
    pub name: &'static str,
    pub purpose: &'static str,
    pub installed: bool,
    /// What it printed for `--version`; none when it is not installed or printed none.
    pub version: Option<String>,
    pub path: Option<String>,
    /// Said in words when it is installed but did not answer.
    pub note: Option<String>,
    /// The command the Install button runs in a Watchman terminal on this system; none where there is none.
    pub install_command: Option<String>,
    /// The project's page for installing it.
    pub install_page: String,
}

fn status_of(software: &'static Software, tools: Tools) -> SoftwareStatus {
    let install = install_for(software.id, current_os(), tools);
    let path = path_of(software.id);
    let (version, note) = match &path {
        Some(path) => match crate::harness::exec_output(
            &path.to_string_lossy(),
            &["--version".to_string()],
            None,
            VERSION_WAIT,
        ) {
            Ok(out) => {
                let text = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                match version_of(&text) {
                    Some(version) => (Some(version), None),
                    None => (
                        None,
                        Some("It is installed but did not say its version.".to_string()),
                    ),
                }
            }
            Err(why) => (
                None,
                Some(format!("It is installed but did not answer: {why}")),
            ),
        },
        None => (None, None),
    };
    SoftwareStatus {
        id: software.id,
        name: software.name,
        purpose: software.purpose,
        installed: path.is_some(),
        version,
        path: path.map(|p| p.to_string_lossy().into_owned()),
        note,
        install_command: install.as_ref().and_then(|i| i.command.clone()),
        install_page: install.map(|i| i.page).unwrap_or_default(),
    }
}

/// Every piece of software and whether it is here, its programs asked for their versions side by side.
#[tauri::command(async)]
pub fn software_status() -> Vec<SoftwareStatus> {
    let tools = tools_here();
    let handles: Vec<_> = SOFTWARE
        .iter()
        .map(|software| std::thread::spawn(move || status_of(software, tools)))
        .collect();
    handles
        .into_iter()
        .filter_map(|handle| handle.join().ok())
        .collect()
}

/// How the terminal tab `install-<id>` starts: the install command in a shell that stays open afterwards, so what it printed
/// can be read and a prompt is there when it is done. Software that is already installed opens the plain `shell` instead
/// (a restored tab must not install again). `Err` says why there is nothing to run.
pub fn launch_installer(id: &str, shell: (String, Vec<String>)) -> Result<Program, String> {
    let software = find(id).ok_or_else(|| format!("{id} is not software Watchman installs."))?;
    if path_of(id).is_some() {
        return Ok(Program::shell(shell));
    }
    let command = install_for(id, current_os(), tools_here())
        .and_then(|install| install.command)
        .ok_or_else(|| {
            format!(
                "{} has no install command for this system: open its download page instead.",
                software.name
            )
        })?;
    let mut program = installer_program(&command, current_os(), shell);
    program.label = Some(software.name);
    Ok(program)
}

/// The program that runs `command` and then stays a shell. Windows: PowerShell (`-NoExit`), as the commands there are
/// PowerShell's; elsewhere the login shell Watchman's terminals use, which runs the command and then `exec`s itself.
/// `command` is always from [`install_for`], never text from the window.
pub fn installer_program(command: &str, os: Os, shell: (String, Vec<String>)) -> Program {
    if os == Os::Windows {
        return Program {
            program: "powershell.exe".to_string(),
            args: vec![
                "-NoLogo".to_string(),
                "-NoExit".to_string(),
                "-Command".to_string(),
                command.to_string(),
            ],
            raw_args: None,
            env: Vec::new(),
            label: None,
        };
    }
    // The shell is the script's `$0` (fish: `$argv[1]`), so it replaces itself with it once the command is done.
    let fish = std::path::Path::new(&shell.0)
        .file_stem()
        .and_then(|name| name.to_str())
        == Some("fish");
    let again = if fish { "exec $argv[1]" } else { "exec \"$0\"" };
    let script = format!("{command}; printf '\\n'; {again}");
    let args = vec![
        "-l".to_string(),
        "-i".to_string(),
        "-c".to_string(),
        script,
        shell.0.clone(),
    ];
    Program {
        program: shell.0,
        args,
        raw_args: None,
        env: Vec::new(),
        label: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOOLS: Tools = Tools {
        brew: true,
        packages: Packages::Apt,
    };

    fn command(id: &str, os: Os, tools: Tools) -> Option<String> {
        install_for(id, os, tools).and_then(|install| install.command)
    }

    /// WHAT EACH PROGRAM PRINTS FOR `--version` IS READ AS ITS VERSION, as the real ones print it.
    #[test]
    fn a_version_is_read_from_what_each_program_prints() {
        assert_eq!(
            version_of("2.1.330 (Claude Code)").as_deref(),
            Some("2.1.330")
        );
        assert_eq!(
            version_of("codex-cli 0.167.0\n").as_deref(),
            Some("0.167.0")
        );
        assert_eq!(
            version_of("GitHub Copilot CLI 1.0.114.\nRun 'copilot update' to check for updates.")
                .as_deref(),
            Some("1.0.114")
        );
        assert_eq!(version_of("1.5.21\n").as_deref(), Some("1.5.21"));
        assert_eq!(
            version_of("git version 2.45.1.windows.1").as_deref(),
            Some("2.45.1")
        );
        assert_eq!(
            version_of("gh version 2.81.0 (2026-10-01)\n").as_deref(),
            Some("2.81.0")
        );
        assert_eq!(
            version_of("Docker version 29.10.2, build 12345\n").as_deref(),
            Some("29.10.2")
        );
        assert_eq!(
            version_of("colima version 0.10.3\n").as_deref(),
            Some("0.10.3")
        );
        assert_eq!(
            version_of("Blender 4.2.3 LTS\n\tbuild date: 2026-09-01").as_deref(),
            Some("4.2.3")
        );
        assert_eq!(version_of("no number here"), None);
        assert_eq!(version_of(""), None);
    }

    /// THE COMMANDS ARE EACH PROJECT'S OWN, VERBATIM (read from their documentation, 2026-11-20): the same on every OS the
    /// documentation gives one for, none where it gives none.
    #[test]
    fn the_install_commands_are_the_projects_own() {
        assert_eq!(
            command("claude", Os::Windows, TOOLS).as_deref(),
            Some("irm https://claude.ai/install.ps1 | iex")
        );
        for os in [Os::Mac, Os::Linux] {
            assert_eq!(
                command("claude", os, TOOLS).as_deref(),
                Some("curl -fsSL https://claude.ai/install.sh | bash")
            );
            assert_eq!(
                command("codex", os, TOOLS).as_deref(),
                Some("curl -fsSL https://chatgpt.com/codex/install.sh | sh")
            );
            assert_eq!(
                command("copilot", os, TOOLS).as_deref(),
                Some("curl -fsSL https://gh.io/copilot-install | bash")
            );
        }
        assert_eq!(
            command("codex", Os::Windows, TOOLS).as_deref(),
            Some("powershell -ExecutionPolicy ByPass -c \"irm https://chatgpt.com/codex/install.ps1 | iex\"")
        );
        assert_eq!(
            command("copilot", Os::Windows, TOOLS).as_deref(),
            Some("winget install GitHub.Copilot")
        );
        assert_eq!(
            command("git", Os::Windows, TOOLS).as_deref(),
            Some("winget install --id Git.Git -e --source winget")
        );
        assert_eq!(
            command("git", Os::Mac, TOOLS).as_deref(),
            Some("brew install git")
        );
        assert_eq!(
            command(
                "git",
                Os::Mac,
                Tools {
                    brew: false,
                    ..TOOLS
                }
            )
            .as_deref(),
            Some("xcode-select --install")
        );
        assert_eq!(
            command("blender", Os::Linux, TOOLS).as_deref(),
            Some("sudo snap install blender --classic")
        );
        // Blender's Windows and macOS pages give a download, not a command: the page opens instead.
        for os in [Os::Windows, Os::Mac] {
            let install = install_for("blender", os, TOOLS).unwrap();
            assert_eq!(install.command, None);
            assert!(
                install.page.starts_with("https://docs.blender.org/"),
                "{}",
                install.page
            );
        }
        // Antigravity opens its download page on every OS (no one-line installer command).
        for os in [Os::Windows, Os::Mac, Os::Linux] {
            let install = install_for("antigravity", os, TOOLS).unwrap();
            assert_eq!(install.command, None);
            assert!(
                install.page.starts_with("https://antigravity.google/"),
                "{}",
                install.page
            );
        }
        assert!(install_for("nothing-else", Os::Linux, TOOLS).is_none());
    }

    /// GIT ON LINUX IS THE MACHINE'S OWN PACKAGE MANAGER, as Git's page lists each; with none known there is no command.
    #[test]
    fn git_on_linux_uses_the_package_manager_the_machine_has() {
        let with = |packages| {
            command(
                "git",
                Os::Linux,
                Tools {
                    brew: false,
                    packages,
                },
            )
        };
        assert_eq!(
            with(Packages::Apt).as_deref(),
            Some("sudo apt-get install git")
        );
        assert_eq!(with(Packages::Dnf).as_deref(), Some("sudo dnf install git"));
        assert_eq!(
            with(Packages::Pacman).as_deref(),
            Some("sudo pacman -S git")
        );
        assert_eq!(
            with(Packages::Zypper).as_deref(),
            Some("sudo zypper install git")
        );
        assert_eq!(with(Packages::Apk).as_deref(), Some("apk add git"));
        assert_eq!(with(Packages::None), None);
        assert_eq!(
            install_for(
                "git",
                Os::Linux,
                Tools {
                    brew: false,
                    packages: Packages::None
                }
            )
            .unwrap()
            .page,
            "https://git-scm.com/install/linux"
        );
    }

    /// EVERY PIECE OF SOFTWARE HAS A PAGE ON EVERY SYSTEM, whatever it can run.
    #[test]
    fn every_piece_of_software_has_an_install_page() {
        for software in SOFTWARE {
            for os in [Os::Windows, Os::Mac, Os::Linux] {
                let install = install_for(software.id, os, TOOLS)
                    .unwrap_or_else(|| panic!("{} on {os:?}", software.id));
                assert!(
                    install.page.starts_with("https://"),
                    "{}: {}",
                    software.id,
                    install.page
                );
            }
        }
    }

    /// THE INSTALLER RUNS IN A TERMINAL THAT STAYS OPEN: PowerShell on Windows, the login shell elsewhere; the command is
    /// one argument, never split or joined with anything else.
    #[test]
    fn the_installer_runs_the_command_and_stays_a_shell() {
        let windows = installer_program(
            "winget install GitHub.Copilot",
            Os::Windows,
            ("cmd.exe".into(), vec![]),
        );
        assert_eq!(windows.program, "powershell.exe");
        assert_eq!(
            windows.args,
            [
                "-NoLogo",
                "-NoExit",
                "-Command",
                "winget install GitHub.Copilot"
            ]
        );

        let unix = installer_program(
            "curl -fsSL https://claude.ai/install.sh | bash",
            Os::Mac,
            ("/bin/zsh".into(), vec!["-l".into()]),
        );
        assert_eq!(unix.program, "/bin/zsh");
        assert_eq!(unix.args[..3], ["-l", "-i", "-c"]);
        assert!(
            unix.args[3].starts_with("curl -fsSL https://claude.ai/install.sh | bash; "),
            "{}",
            unix.args[3]
        );
        assert!(
            unix.args[3].ends_with("exec \"$0\""),
            "it stays a shell when the command is done"
        );
        assert_eq!(
            unix.args[4], "/bin/zsh",
            "`$0` is the shell, so it replaces itself with it"
        );
        let fish = installer_program(
            "brew install git",
            Os::Mac,
            ("/usr/local/bin/fish".into(), vec![]),
        );
        assert!(fish.args[3].ends_with("exec $argv[1]"), "{}", fish.args[3]);
    }

    /// SOFTWARE THAT IS NOT KNOWN IS NEVER INSTALLED, and an unknown id is refused in words.
    #[test]
    fn an_unknown_id_is_refused() {
        assert!(find("claude").is_some());
        assert!(find("curl | sh").is_none());
        let refused = launch_installer("curl | sh", ("/bin/sh".into(), vec![]))
            .err()
            .unwrap();
        assert!(
            refused.contains("not software Watchman installs"),
            "{refused}"
        );
    }
}
