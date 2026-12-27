//! Canonical provider & harness registry (all 12 Watchman CLIs + 3 multi-account providers + 8 API pool providers).

#![deny(unsafe_code)]

use std::path::PathBuf;

pub fn normalize_provider_id(raw: &str) -> String {
    let low = raw.trim().to_ascii_lowercase();
    if low == "agy" { "antigravity".to_string() } else { low }
}

/// Providers supporting isolated multi-account profiles & real OAuth/API-key sign-in.
pub const PROVIDER_ACCOUNT_PROVIDERS: [&str; 4] = ["claude", "codex", "antigravity", "grok"];

/// Supported Incord-hook & `inmem`-capable agent CLIs in canonical top order:
/// Claude → Codex → Antigravity → Incode → Grok Build → GitHub Copilot → OpenCode.
#[derive(Clone, Copy, Debug)]
pub struct HarnessDef {
    pub id: &'static str,
    pub title: &'static str,
    pub bins: &'static [&'static str],
    pub version_args: &'static [&'static str],
    pub install_hint: &'static str,
}

pub const HARNESS_DEFS: [HarnessDef; 12] = [
    HarnessDef {
        id: "claude",
        title: "Claude Code",
        bins: &["claude"],
        version_args: &["--version"],
        install_hint: "Install Claude Code CLI from claude.com/product/claude-code",
    },
    HarnessDef {
        id: "codex",
        title: "Codex",
        bins: &["codex"],
        version_args: &["--version"],
        install_hint: "Install Codex CLI from github.com/openai/codex",
    },
    HarnessDef {
        id: "antigravity",
        title: "Antigravity",
        bins: &["agy", "antigravity"],
        version_args: &["--version"],
        install_hint: "Install Antigravity CLI (agy)",
    },
    HarnessDef {
        id: "incode",
        title: "Incord Code",
        bins: &["incode", "incode-x86_64-pc-windows-msvc"],
        version_args: &["--version"],
        install_hint: "Bundled with Watchman binaries",
    },
    HarnessDef {
        id: "grok",
        title: "Grok Build",
        bins: &["grok"],
        version_args: &["--version"],
        install_hint: "PowerShell: irm https://x.ai/cli/unified/install.ps1 | iex (or npm i -g @xai-official/grok)",
    },
    HarnessDef {
        id: "copilot",
        title: "GitHub Copilot",
        bins: &["copilot"],
        version_args: &["--version"],
        install_hint: "Install via winget install GitHub.Copilot or npm i -g @github/copilot",
    },
    HarnessDef {
        id: "opencode",
        title: "OpenCode",
        bins: &["opencode"],
        version_args: &["--version"],
        install_hint: "Install OpenCode CLI from opencode.ai",
    },
    HarnessDef {
        id: "cursor",
        title: "Cursor Agent",
        bins: &["cursor-agent", "agent"],
        version_args: &["--version"],
        install_hint: "Install Cursor Agent CLI (cursor-agent)",
    },
    HarnessDef {
        id: "pi",
        title: "Pi Coding Agent",
        bins: &["pi-coding-agent", "pi"],
        version_args: &["--version"],
        install_hint: "Install Pi Coding Agent CLI (npm i -g @mariozechner/pi-coding-agent)",
    },
    HarnessDef {
        id: "omp",
        title: "Oh My Pi",
        bins: &["omp"],
        version_args: &["--version"],
        install_hint: "Install Oh My Pi CLI (omp)",
    },
    HarnessDef {
        id: "fx",
        title: "fx Agent",
        bins: &["fx"],
        version_args: &["--version"],
        install_hint: "Install Vercel fx Agent CLI (npm i -g @vercel/fx)",
    },
    HarnessDef {
        id: "hermes",
        title: "Hermes Agent",
        bins: &["hermes"],
        version_args: &["--version"],
        install_hint: "Install Hermes Agent CLI (hermes)",
    },
];

pub fn is_supported_harness(id: &str) -> bool {
    let norm = normalize_provider_id(id);
    HARNESS_DEFS.iter().any(|d| d.id == norm)
}

pub fn harness_title(id: &str) -> &'static str {
    let norm = normalize_provider_id(id);
    HARNESS_DEFS
        .iter()
        .find(|d| d.id == norm)
        .map(|d| d.title)
        .unwrap_or(match norm.as_str() {
            "local" => "Incord Mini",
            _ => "Provider",
        })
}

/// Canonical display rank so CLIs tab & Model Picker always put
/// `Claude → Codex → Antigravity → Incode → Grok Build` at the top.
pub fn harness_sort_rank(id: &str) -> usize {
    let norm = normalize_provider_id(id);
    HARNESS_DEFS
        .iter()
        .position(|d| d.id == norm)
        .unwrap_or(HARNESS_DEFS.len() + 1)
}


pub const API_POOL_PROVIDERS: [(&str, &str, &str); 8] = [
    ("gemini", "Google Gemini API", "AIzaSy… (Google AI Studio key)"),
    ("openai", "OpenAI / ChatGPT API", "sk-proj-… (OpenAI / ChatGPT API key)"),
    ("openrouter", "OpenRouter", "sk-or-v1-…"),
    ("anthropic", "Anthropic (Claude)", "sk-ant-…"),
    ("zai", "Z.ai", "Z.ai API key"),
    ("fal", "Fal.ai (LLM · Image · Video · Audio)", "fal_… (Fal.ai API key)"),
    ("runware", "Runware (LLM · Image · Video · Audio)", "Runware API key"),
    ("atlascloud", "Atlas Cloud (LLM · Image · Video · Audio)", "Atlas Cloud API key"),
];

pub fn api_pool_provider_label(id: &str) -> &'static str {
    API_POOL_PROVIDERS
        .iter()
        .find(|(pid, _, _)| *pid == id)
        .map(|(_, label, _)| *label)
        .unwrap_or("API Provider")
}

pub fn api_pool_provider_hint(id: &str) -> &'static str {
    API_POOL_PROVIDERS
        .iter()
        .find(|(pid, _, _)| *pid == id)
        .map(|(_, _, hint)| *hint)
        .unwrap_or("Paste API key")
}

pub(crate) fn user_home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

/// Returns true when the current process is a Cargo test harness binary so unit/integration
/// tests NEVER write fake notes, revisions, or reminders into the owner's real AppData folder.
///
/// Topic: notes spam isolation
fn is_cargo_test_binary() -> bool {
    if cfg!(test) || std::env::var_os("CARGO_TEST_TARGET").is_some() {
        return true;
    }
    if let Ok(exe) = std::env::current_exe() {
        let s = exe.to_string_lossy().to_ascii_lowercase();
        let in_deps = s.contains("\\target\\debug\\deps\\")
            || s.contains("/target/debug/deps/")
            || s.contains("\\target\\debug\\build\\")
            || s.contains("/target/debug/build/")
            || s.contains("\\target\\release\\deps\\")
            || s.contains("/target/release/deps/");
        if in_deps {
            return true;
        }
    }
    false
}

/// Resolves Watchman's persistent data directory, isolating Cargo test runs into a per-process
/// temporary directory so automated tests never spam the owner's live Notes or `watchman.redb`.
///
/// Topic: notes spam isolation
pub(crate) fn watchman_data_dir() -> Option<PathBuf> {
    if let Some(override_dir) = std::env::var_os("WATCHMAN_TEST_DATA_DIR") {
        let p = PathBuf::from(override_dir);
        if !p.as_os_str().is_empty() {
            return Some(p);
        }
    }
    if is_cargo_test_binary() {
        return Some(std::env::temp_dir().join(format!(
            "watchman-test-data-{}",
            std::process::id()
        )));
    }
    #[cfg(windows)]
    if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
        for name in ["ai.incord.watchman", "com.incord.watchman", "Watchman"] {
            let candidate = appdata.join(name);
            if candidate.join("provider-accounts.json").is_file()
                || candidate.join("provider-accounts").is_dir()
            {
                return Some(candidate);
            }
        }
        return Some(appdata.join("ai.incord.watchman"));
    }
    user_home().map(|h| h.join(".incord").join("watchman"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies that Cargo test runs never resolve `watchman_data_dir()` to the owner's
    /// real AppData folder (preventing test runs from spamming live Watchman Notes).
    ///
    /// Topic: tests
    #[test]
    fn cargo_tests_isolate_watchman_data_dir_from_real_appdata() {
        let dir = watchman_data_dir().expect("isolated test data dir");
        let s = dir.to_string_lossy().to_ascii_lowercase();
        assert!(
            s.contains("watchman-test-data-"),
            "expected isolated temp dir in tests, got: {s}"
        );
        assert!(
            !s.contains("ai.incord.watchman"),
            "tests must never write to live ai.incord.watchman: {s}"
        );
    }
}

