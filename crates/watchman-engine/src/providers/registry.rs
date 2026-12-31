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


// Topic: api provider models
// Canonical API key pool providers including free-tier OpenAI-compatible gateways
// (Groq, Cerebras, Kilo Gateway, NVIDIA NIM, Alibaba Model Studio) and DeepSeek.
pub const API_POOL_PROVIDERS: [(&str, &str, &str); 14] = [
    ("gemini", "Google Gemini API", "AIzaSy… (Google AI Studio key)"),
    ("openai", "OpenAI / ChatGPT API", "sk-proj-… (OpenAI / ChatGPT API key)"),
    ("openrouter", "OpenRouter", "sk-or-v1-…"),
    ("anthropic", "Anthropic (Claude)", "sk-ant-…"),
    ("zai", "Z.ai", "Z.ai API key"),
    ("groq", "Groq API", "gsk_… (Groq API key)"),
    ("cerebras", "Cerebras API", "csk-… (Cerebras API key)"),
    ("kilo", "Kilo Gateway API", "Kilo Gateway API key"),
    ("nvidia", "NVIDIA NIM API", "nvapi-… (NVIDIA NIM API key)"),
    ("alibaba", "Alibaba Model Studio (Qwen)", "sk-… (Alibaba DashScope key)"),
    ("deepseek", "DeepSeek API", "sk-… (DeepSeek API key)"),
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

/// Reads an environment variable as a non-empty absolute path, rejecting empty or relative values
/// so `USERPROFILE=""`, `HOME=""`, or `APPDATA=""` never resolve sensitive paths relative to CWD.
/// Topic: notes spam isolation
fn non_empty_abs_env_path(key: &str) -> Option<PathBuf> {
    let raw = std::env::var_os(key)?;
    if raw.is_empty() {
        return None;
    }
    let p = PathBuf::from(raw);
    p.is_absolute().then_some(p)
}

/// Returns the current user's absolute home directory from `USERPROFILE` or `HOME`.
/// Topic: notes spam isolation
pub(crate) fn user_home() -> Option<PathBuf> {
    non_empty_abs_env_path("USERPROFILE").or_else(|| non_empty_abs_env_path("HOME"))
}

/// Inspects an executable path's components to detect Cargo test / doctest / build-script binaries
/// regardless of custom `CARGO_TARGET_DIR` names, target triples, or build profiles.
/// Topic: notes spam isolation
pub(crate) fn is_cargo_test_exe_path(exe: &std::path::Path) -> bool {
    let Some(parent) = exe.parent() else {
        return false;
    };
    let parent_name = parent
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase());
    let file_stem = exe
        .file_stem()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    // Cargo unit/integration tests live in `deps/`, doctests live in `doctestbins/` or run as `rust_out`,
    // and Cargo's build-dir layout places compiled test binaries in `<target>/<profile>/build/<pkg>/<hex>/out/<bin>-<hex>`.
    if matches!(parent_name.as_deref(), Some("deps" | "doctestbins"))
        || file_stem == "rust_out"
        || file_stem.starts_with("rust_out-")
    {
        return true;
    }
    let comps: Vec<String> = parent
        .components()
        .filter_map(|c| c.as_os_str().to_str().map(|s| s.to_ascii_lowercase()))
        .collect();
    if let Some(build_pos) = comps.iter().rposition(|c| c == "build")
        && build_pos >= 1
    {
        // Build-script executables: `<target>/<profile>/build/<pkg-hash>/build-script-*`.
        if build_pos + 2 == comps.len() && file_stem.starts_with("build-script-") {
            return true;
        }
        // Cargo artifact-dir test executables: `<target>/<profile>/build/<pkg>/<16-hex>/out/<bin>-<16-hex>`.
        if build_pos + 4 == comps.len()
            && comps[build_pos + 3] == "out"
            && comps[build_pos + 2].len() == 16
            && comps[build_pos + 2].bytes().all(|b| b.is_ascii_hexdigit())
            && file_stem.ends_with(&format!("-{}", comps[build_pos + 2]))
        {
            return true;
        }
    }
    false
}

/// Returns true when the current process is a Cargo test harness binary so unit/integration
/// tests NEVER write fake notes, revisions, or reminders into the owner's real AppData folder.
///
/// Topic: notes spam isolation
fn is_cargo_test_binary() -> bool {
    if cfg!(test)
        || std::env::var_os("CARGO_TEST_TARGET").is_some()
        || std::env::var_os("NEXTEST").is_some()
        || std::env::var_os("NEXTEST_RUN_ID").is_some()
    {
        return true;
    }
    std::env::current_exe()
        .map(|exe| is_cargo_test_exe_path(&exe))
        .unwrap_or(false)
}

/// Allocates one collision-free, process-scoped temporary data directory for Cargo test runs
/// so recycled Windows PIDs never inherit stale state from earlier test binaries.
/// Topic: notes spam isolation
fn isolated_test_data_dir() -> PathBuf {
    static TEST_DATA_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    TEST_DATA_DIR
        .get_or_init(|| {
            let pid = std::process::id();
            let base = std::env::temp_dir();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            for attempt in 0u32..32 {
                let candidate =
                    base.join(format!("watchman-test-data-{pid}-{nanos}-{attempt}"));
                if std::fs::create_dir(&candidate).is_ok() {
                    return candidate;
                }
            }
            // Ensure the fallback directory exists on disk even if all 32 exclusive probes collided.
            let fallback = base.join(format!("watchman-test-data-{pid}-{nanos}"));
            let _ = std::fs::create_dir_all(&fallback);
            fallback
        })
        .clone()
}

/// Resolves Watchman's persistent data directory, isolating Cargo test runs into a unique
/// per-process temporary directory so automated tests never spam live Notes or `watchman.redb`.
///
/// Topic: notes spam isolation
pub(crate) fn watchman_data_dir() -> Option<PathBuf> {
    // Enforce absolute paths on WATCHMAN_TEST_DATA_DIR just like APPDATA/HOME env overrides.
    if let Some(override_dir) = non_empty_abs_env_path("WATCHMAN_TEST_DATA_DIR") {
        return Some(override_dir);
    }
    if is_cargo_test_binary() {
        return Some(isolated_test_data_dir());
    }
    #[cfg(windows)]
    if let Some(appdata) = non_empty_abs_env_path("APPDATA") {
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

    /// Verifies component-based Cargo test binary detection across custom target dirs, triples, and build scripts.
    ///
    /// Topic: tests
    #[test]
    fn detects_cargo_test_exe_paths_across_custom_target_dirs() {
        assert!(is_cargo_test_exe_path(std::path::Path::new(
            r"D:\insi\cargo-target\debug\deps\watchman_engine-abc.exe"
        )));
        assert!(is_cargo_test_exe_path(std::path::Path::new(
            "/tmp/custom-target/x86_64-unknown-linux-gnu/release/deps/integration_test"
        )));
        assert!(is_cargo_test_exe_path(std::path::Path::new(
            "/tmp/target/release/build/watchman-engine-1234/build-script-build"
        )));
        assert!(is_cargo_test_exe_path(std::path::Path::new(
            "/tmp/doctest/rust_out.exe"
        )));
        assert!(is_cargo_test_exe_path(std::path::Path::new(
            r"D:\Projects\Watchman-RUST\target\debug\build\watchman-desktop\63a020f66a22e9e3\out\watchman-63a020f66a22e9e3.exe"
        )));
        assert!(!is_cargo_test_exe_path(std::path::Path::new(
            "/tmp/build/my-app/watchman.exe"
        )));
        assert!(!is_cargo_test_exe_path(std::path::Path::new(
            r"D:\Projects\Watchman-RUST\dist\Watchman-RUST\watchman.exe"
        )));
    }
}

