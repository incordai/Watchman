//! SINGLE canonical runtime configuration for ALL local Incord services, Cloud origins,
//! HTTP headers, timeouts, and Orchestrator ceilings.
//!
//! Mirrors `D:\Projects\watchman\src\config\engineApi.ts` + `noHardcodedAddresses.test.ts`:
//! - ZERO hardcoded ports, origins, headers, or `/v1/` prefixes anywhere else in the workspace.
//! - Every service URL, port, and timeout can be overridden via environment variable:
//!   * `INMEM_URL`                (default `http://127.0.0.1:9180`)
//!   * `INSI_ERRORS_URL`          (default `http://127.0.0.1:9185`)
//!   * `INAGENT_URL`              (default `http://127.0.0.1:9186`)
//!   * `INBROWSE_URL`             (default `http://127.0.0.1:9187`)
//!   * `INCU_URL`                 (default `http://127.0.0.1:9189`)
//!   * `MAILPIT_URL`              (default `http://127.0.0.1:8025`)
//!   * `MAILPIT_SMTP_ADDR`        (default `127.0.0.1:1025`)
//!   * `INCORD_API_VERSION`       (default `v1`)
//!   * `INCORD_CLOUD_GATEWAY`     (default `https://api.incord.ai`)
//!   * `INCORD_CLOUD_WEB`         (default `https://incord.ai`)
//!   * `INCORD_LIVE_ORIGIN`       (default `https://live.incord.ai`)
//!   * `INCORD_PHONE_HOST`        (default `watchman.incord.ai`)
//!   * `INCORD_ENGINE_TIMEOUT_MS` (default `15000`)
//!   * `INCORD_ORCH_MAX_WORKERS`  (default `3`, clamped `1..=3`)
//!   * `INCORD_ORCH_MAX_REPAIRS`  (default `3`, clamped `1..=5`)

#![deny(unsafe_code)]

// ── Default Local Service Origins ────────────────────────────────────────────

pub const DEFAULT_INMEM_URL: &str = "http://127.0.0.1:9180";
pub const DEFAULT_INVEDA_URL: &str = "http://127.0.0.1:9090";
pub const DEFAULT_INSI_HTTP_URL: &str = "http://127.0.0.1:9184";
pub const DEFAULT_INSI_ERRORS_URL: &str = "http://127.0.0.1:9185";
pub const DEFAULT_INAGENT_URL: &str = "http://127.0.0.1:9186";
pub const DEFAULT_INBROWSE_URL: &str = "http://127.0.0.1:9187";
pub const DEFAULT_INCU_URL: &str = "http://127.0.0.1:9189";
pub const DEFAULT_MAILPIT_URL: &str = "http://127.0.0.1:8025";
pub const DEFAULT_MAILPIT_SMTP_ADDR: &str = "127.0.0.1:1025";
pub const DEFAULT_API_VERSION: &str = "v1";

// ── Default Cloud & Live Origins ─────────────────────────────────────────────

pub const DEFAULT_CLOUD_GATEWAY_URL: &str = "https://api.incord.ai";
pub const DEFAULT_CLOUD_WEB_URL: &str = "https://incord.ai";
pub const DEFAULT_LIVE_ORIGIN_URL: &str = "https://live.incord.ai";
pub const DEFAULT_PHONE_APP_HOST: &str = "watchman.incord.ai";

// ── Canonical HTTP Headers ───────────────────────────────────────────────────

/// Owner app key header sent on loopback calls so `inmem` recognizes Watchman (`ownerAppKey.ts`).
pub const HEADER_OWNER_APP_KEY: &str = "x-incord-owner-key";
/// Engine deadline header forwarding Watchman's memory timeout budget (`memoryEngine.ts`).
pub const HEADER_ENGINE_TIMEOUT_MS: &str = "x-incord-timeout-ms";

// ── Canonical Timeouts & Orchestrator Limits ─────────────────────────────────

/// Single source of truth for default engine / recall deadline (`memoryEngine.ts::ENGINE_TIMEOUT_MS`).
pub const DEFAULT_ENGINE_TIMEOUT_MS: u64 = 15_000;
pub const DEFAULT_PROBE_TIMEOUT_MS: u64 = 450;
pub const DEFAULT_STT_TIMEOUT_MS: u64 = 60_000;
pub const DEFAULT_TTS_TIMEOUT_MS: u64 = 30_000;
pub const DEFAULT_ORCH_EDIT_TIMEOUT_MS: u64 = 8_000;
pub const DEFAULT_ORCH_CONTROL_TIMEOUT_MS: u64 = 8_000;
pub const DEFAULT_ORCH_FAIL_TIMEOUT_MS: u64 = 12_000;
pub const DEFAULT_ORCH_LONG_POLL_HOLD_S: u64 = 20;
pub const DEFAULT_ORCH_LONG_POLL_MAX_S: u64 = 25;
pub const DEFAULT_ORCH_LONG_POLL_MARGIN_MS: u64 = 10_000;
pub const DEFAULT_ORCH_MAX_WORKERS: usize = 3;
pub const DEFAULT_ORCH_MAX_REPAIRS: usize = 3;
/// Topic: runtime config
/// Default timeouts for Lead control CLI actions, IPC socket I/O, and on-demand research.
pub const DEFAULT_CONTROL_WAIT_TIMEOUT_S: u64 = 35;
/// Topic: runtime config
pub const DEFAULT_CONTROL_ACTION_TIMEOUT_S: u64 = 40;
/// Topic: runtime config
pub const DEFAULT_CONTROL_RESEARCH_TIMEOUT_S: u64 = 300;
/// Topic: runtime config
pub const DEFAULT_CONTROL_APP_DIALOG_TIMEOUT_S: u64 = 300;
/// Topic: runtime config
pub const DEFAULT_CONTROL_APP_DEFAULT_TIMEOUT_S: u64 = 30;
/// Topic: runtime config
pub const DEFAULT_CONTROL_IO_TIMEOUT_S: u64 = 3;
/// Topic: runtime config
pub const DEFAULT_CONTROL_WRITE_TIMEOUT_S: u64 = 45;
/// Topic: runtime config
pub const DEFAULT_CONTROL_REPLY_MARGIN_S: u64 = 10;
/// Topic: runtime config
pub const DEFAULT_CONTROL_HTTP_FAST_MS: u64 = 6_000;
/// Topic: runtime config
pub const DEFAULT_CONTROL_HTTP_DETAIL_MS: u64 = 5_000;
/// Topic: runtime config
pub const DEFAULT_CONTROL_HTTP_SUBMIT_MS: u64 = 32_000;
/// Topic: runtime config
pub const DEFAULT_CONTROL_HTTP_RESUME_MS: u64 = 12_000;
/// Topic: runtime config
pub const DEFAULT_CONTROL_WAIT_MARGIN_S: u64 = 5;
/// Topic: runtime config
pub const DEFAULT_CONTROL_RUN_WAIT_MAX_S: u64 = 30;
/// Topic: runtime config
pub const DEFAULT_PROVEN_RESEARCH_TIMEOUT_MS: u64 = 16 * 60 * 1_000;

fn env_url(var: &str, default: &str) -> String {
    std::env::var(var)
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default.to_string())
}

fn env_u64(var: &str, default: u64, min: u64, max: u64) -> u64 {
    std::env::var(var)
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|v| v.clamp(min, max))
        .unwrap_or(default)
}

/// Extracts `host:port` (e.g. `127.0.0.1:9186`) from a base URL (`http://127.0.0.1:9186`).
pub fn bind_addr_from_url(url: &str, fallback_port: u16) -> String {
    let rest = url
        .split_once("://")
        .map(|(_, r)| r)
        .unwrap_or(url);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("").trim();
    if authority.is_empty() {
        return format!("127.0.0.1:{fallback_port}");
    }
    if authority.contains(':') {
        authority.to_string()
    } else {
        format!("{authority}:{fallback_port}")
    }
}

/// Splits a base URL into `(host, port)` (e.g. `("127.0.0.1", 9187)`).
pub fn host_and_port_from_url(url: &str, fallback_port: u16) -> (String, u16) {
    let addr = bind_addr_from_url(url, fallback_port);
    if let Some((h, p)) = addr.rsplit_once(':')
        && let Ok(port) = p.parse::<u16>()
    {
        return (h.to_string(), port);
    }
    ("127.0.0.1".into(), fallback_port)
}

// ── Dynamic Service Base URLs & Bind Addresses ───────────────────────────────

pub fn inmem_base_url() -> String {
    env_url("INMEM_URL", DEFAULT_INMEM_URL)
}

pub fn inmem_bind_addr() -> String {
    bind_addr_from_url(&inmem_base_url(), 9180)
}

pub fn inmem_port() -> u16 {
    host_and_port_from_url(&inmem_base_url(), 9180).1
}

pub fn inveda_base_url() -> String {
    env_url("INVEDA_URL", DEFAULT_INVEDA_URL)
}

pub fn inveda_bind_addr() -> String {
    bind_addr_from_url(&inveda_base_url(), 9090)
}

pub fn insi_http_base_url() -> String {
    env_url("INSI_HTTP_URL", DEFAULT_INSI_HTTP_URL)
}

pub fn insi_http_bind_addr() -> String {
    bind_addr_from_url(&insi_http_base_url(), 9184)
}

pub fn insi_errors_base_url() -> String {
    env_url("INSI_ERRORS_URL", DEFAULT_INSI_ERRORS_URL)
}

pub fn insi_errors_bind_addr() -> String {
    bind_addr_from_url(&insi_errors_base_url(), 9185)
}

pub fn inagent_base_url() -> String {
    env_url("INAGENT_URL", DEFAULT_INAGENT_URL)
}

pub fn inagent_bind_addr() -> String {
    bind_addr_from_url(&inagent_base_url(), 9186)
}

pub fn inagent_port() -> u16 {
    host_and_port_from_url(&inagent_base_url(), 9186).1
}

pub fn inbrowse_base_url() -> String {
    env_url("INBROWSE_URL", DEFAULT_INBROWSE_URL)
}

pub fn inbrowse_bind_addr() -> String {
    bind_addr_from_url(&inbrowse_base_url(), 9187)
}

pub fn inbrowse_host_port() -> (String, u16) {
    host_and_port_from_url(&inbrowse_base_url(), 9187)
}

pub fn incu_base_url() -> String {
    env_url("INCU_URL", DEFAULT_INCU_URL)
}

pub fn incu_bind_addr() -> String {
    bind_addr_from_url(&incu_base_url(), 9189)
}

pub fn incu_port() -> u16 {
    host_and_port_from_url(&incu_base_url(), 9189).1
}

pub fn mailpit_base_url_cfg() -> String {
    env_url("MAILPIT_URL", DEFAULT_MAILPIT_URL)
}

pub fn mailpit_bind_addr() -> String {
    bind_addr_from_url(&mailpit_base_url_cfg(), 8025)
}

pub fn mailpit_smtp_addr() -> String {
    std::env::var("MAILPIT_SMTP_ADDR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_MAILPIT_SMTP_ADDR.to_string())
}

pub fn cloud_gateway_base_url() -> String {
    env_url("INCORD_CLOUD_GATEWAY", DEFAULT_CLOUD_GATEWAY_URL)
}

pub fn cloud_web_base_url() -> String {
    env_url("INCORD_CLOUD_WEB", DEFAULT_CLOUD_WEB_URL)
}

pub fn live_origin_base_url() -> String {
    env_url("INCORD_LIVE_ORIGIN", DEFAULT_LIVE_ORIGIN_URL)
}

pub fn phone_app_host() -> String {
    env_url("INCORD_PHONE_HOST", DEFAULT_PHONE_APP_HOST)
}

// ── Dynamic Engine & Orchestrator Timeout Config ─────────────────────────────

pub fn engine_timeout_ms() -> u64 {
    env_u64("INCORD_ENGINE_TIMEOUT_MS", DEFAULT_ENGINE_TIMEOUT_MS, 2_000, 120_000)
}

pub fn orch_plan_context_timeout_ms() -> u64 {
    engine_timeout_ms().saturating_add(10_000)
}

pub fn orch_propose_timeout_ms() -> u64 {
    engine_timeout_ms().saturating_add(15_000)
}

pub fn orch_respond_timeout_ms() -> u64 {
    engine_timeout_ms().saturating_add(20_000)
}

pub fn orch_approve_timeout_ms() -> u64 {
    engine_timeout_ms().saturating_add(15_000)
}

pub fn orch_edit_timeout_ms() -> u64 {
    DEFAULT_ORCH_EDIT_TIMEOUT_MS
}

pub fn orch_control_timeout_ms() -> u64 {
    DEFAULT_ORCH_CONTROL_TIMEOUT_MS
}

pub fn orch_fail_timeout_ms() -> u64 {
    DEFAULT_ORCH_FAIL_TIMEOUT_MS
}

pub fn orch_max_workers_cap() -> usize {
    env_u64("INCORD_ORCH_MAX_WORKERS", DEFAULT_ORCH_MAX_WORKERS as u64, 1, 3) as usize
}

pub fn orch_max_proposal_repairs() -> usize {
    env_u64("INCORD_ORCH_MAX_REPAIRS", DEFAULT_ORCH_MAX_REPAIRS as u64, 1, 5) as usize
}

/// Topic: runtime config
/// Timeout in seconds for `watchman-cli control wait` / `owner_wait` (env `INCORD_CONTROL_WAIT_TIMEOUT_S`).
pub fn control_wait_timeout_s() -> u64 {
    env_u64("INCORD_CONTROL_WAIT_TIMEOUT_S", DEFAULT_CONTROL_WAIT_TIMEOUT_S, 5, 300)
}

/// Topic: runtime config
/// Timeout in seconds for standard `watchman-cli control` actions (env `INCORD_CONTROL_ACTION_TIMEOUT_S`).
pub fn control_action_timeout_s() -> u64 {
    env_u64("INCORD_CONTROL_ACTION_TIMEOUT_S", DEFAULT_CONTROL_ACTION_TIMEOUT_S, 5, 600)
}

/// Topic: runtime config
/// Timeout in seconds for `watchman-cli control research` (env `INCORD_CONTROL_RESEARCH_TIMEOUT_S`).
pub fn control_research_timeout_s() -> u64 {
    env_u64("INCORD_CONTROL_RESEARCH_TIMEOUT_S", DEFAULT_CONTROL_RESEARCH_TIMEOUT_S, 30, 1_800)
}

/// Topic: runtime config
/// Timeout in seconds for interactive `watchman-cli app` dialogs/admin commands (env `INCORD_CONTROL_APP_DIALOG_TIMEOUT_S`).
pub fn control_app_dialog_timeout_s() -> u64 {
    env_u64("INCORD_CONTROL_APP_DIALOG_TIMEOUT_S", DEFAULT_CONTROL_APP_DIALOG_TIMEOUT_S, 30, 1_800)
}

/// Topic: runtime config
/// Timeout in seconds for default `watchman-cli app` commands (env `INCORD_CONTROL_APP_TIMEOUT_S`).
pub fn control_app_default_timeout_s() -> u64 {
    env_u64("INCORD_CONTROL_APP_TIMEOUT_S", DEFAULT_CONTROL_APP_DEFAULT_TIMEOUT_S, 5, 300)
}

/// Topic: runtime config
/// Local loopback socket connect/read/write I/O timeout in seconds (`INCORD_CONTROL_IO_TIMEOUT_S`).
pub fn control_io_timeout_s() -> u64 {
    env_u64("INCORD_CONTROL_IO_TIMEOUT_S", DEFAULT_CONTROL_IO_TIMEOUT_S, 1, 30)
}

/// Topic: runtime config
/// Local loopback control-host response write timeout in seconds (`INCORD_CONTROL_WRITE_TIMEOUT_S`).
pub fn control_write_timeout_s() -> u64 {
    env_u64("INCORD_CONTROL_WRITE_TIMEOUT_S", DEFAULT_CONTROL_WRITE_TIMEOUT_S, 5, 300)
}

/// Topic: runtime config
/// Extra read-deadline margin in seconds for CLI clients waiting on the control host (`INCORD_CONTROL_REPLY_MARGIN_S`).
pub fn control_reply_margin_s() -> u64 {
    env_u64("INCORD_CONTROL_REPLY_MARGIN_S", DEFAULT_CONTROL_REPLY_MARGIN_S, 1, 60)
}

/// Topic: runtime config
/// HTTP timeout in milliseconds for fast control requests (`INCORD_CONTROL_HTTP_FAST_MS`).
pub fn control_http_fast_timeout_ms() -> u64 {
    env_u64("INCORD_CONTROL_HTTP_FAST_MS", DEFAULT_CONTROL_HTTP_FAST_MS, 1_000, 60_000)
}

/// Topic: runtime config
/// HTTP timeout in milliseconds for run-detail lookups (`INCORD_CONTROL_HTTP_DETAIL_MS`).
pub fn control_http_detail_timeout_ms() -> u64 {
    env_u64("INCORD_CONTROL_HTTP_DETAIL_MS", DEFAULT_CONTROL_HTTP_DETAIL_MS, 1_000, 60_000)
}

/// Topic: runtime config
/// HTTP timeout in milliseconds for submitting lead actions (`INCORD_CONTROL_HTTP_SUBMIT_MS`).
pub fn control_http_submit_timeout_ms() -> u64 {
    env_u64("INCORD_CONTROL_HTTP_SUBMIT_MS", DEFAULT_CONTROL_HTTP_SUBMIT_MS, 5_000, 180_000)
}

/// Topic: runtime config
/// HTTP timeout in milliseconds for resuming an orchestration run (`INCORD_CONTROL_HTTP_RESUME_MS`).
pub fn control_http_resume_timeout_ms() -> u64 {
    env_u64("INCORD_CONTROL_HTTP_RESUME_MS", DEFAULT_CONTROL_HTTP_RESUME_MS, 2_000, 120_000)
}

/// Topic: runtime config
/// HTTP timeout in milliseconds for cited proven research via Inmem (`INCORD_PROVEN_RESEARCH_TIMEOUT_MS`).
pub fn proven_research_timeout_ms() -> u64 {
    env_u64("INCORD_PROVEN_RESEARCH_TIMEOUT_MS", DEFAULT_PROVEN_RESEARCH_TIMEOUT_MS, 30_000, 3_600_000)
}

// ── API Version & Versioned Endpoint Builders ────────────────────────────────

pub fn api_version() -> String {
    for var in ["INCORD_API_VERSION", "INMEM_API_VERSION"] {
        if let Ok(raw) = std::env::var(var) {
            let clean = raw.trim().trim_matches('/');
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    DEFAULT_API_VERSION.to_string()
}

pub fn inmem_api_url(path: &str) -> String {
    let clean = path.trim_start_matches('/');
    format!("{}/{}/{clean}", inmem_base_url(), api_version())
}

pub fn inagent_api_url(path: &str) -> String {
    let clean = path.trim_start_matches('/');
    format!("{}/{}/{clean}", inagent_base_url(), api_version())
}

pub fn inbrowse_api_url(path: &str) -> String {
    let clean = path.trim_start_matches('/');
    format!("{}/{}/{clean}", inbrowse_base_url(), api_version())
}

pub fn incu_api_url(path: &str) -> String {
    let clean = path.trim_start_matches('/');
    format!("{}/{}/{clean}", incu_base_url(), api_version())
}

pub fn inveda_api_url(path: &str) -> String {
    let clean = path.trim_start_matches('/');
    format!("{}/{}/{clean}", inveda_base_url(), api_version())
}

pub fn insi_http_api_url(path: &str) -> String {
    let clean = path.trim_start_matches('/');
    format!("{}/{}/{clean}", insi_http_base_url(), api_version())
}

pub fn insi_errors_api_url(path: &str) -> String {
    let clean = path.trim_start_matches('/');
    format!("{}/{}/{clean}", insi_errors_base_url(), api_version())
}

pub fn custom_service_api_url(base_url: &str, path: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    let clean = path.trim_start_matches('/');
    format!("{base}/{}/{clean}", api_version())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_bind_addr_and_port_from_urls() {
        assert_eq!(bind_addr_from_url("http://127.0.0.1:9186", 9186), "127.0.0.1:9186");
        assert_eq!(bind_addr_from_url("http://127.0.0.1:9999/sub", 9186), "127.0.0.1:9999");
        assert_eq!(host_and_port_from_url("http://127.0.0.1:9187", 9187), ("127.0.0.1".into(), 9187));
        assert!(orch_respond_timeout_ms() > engine_timeout_ms());
        assert!(orch_propose_timeout_ms() > engine_timeout_ms());
        // Verify centralized control & research timeout config getters expose non-zero defaults.
        assert_eq!(control_research_timeout_s(), DEFAULT_CONTROL_RESEARCH_TIMEOUT_S);
        assert_eq!(control_app_dialog_timeout_s(), DEFAULT_CONTROL_APP_DIALOG_TIMEOUT_S);
        assert_eq!(control_wait_timeout_s(), DEFAULT_CONTROL_WAIT_TIMEOUT_S);
        assert_eq!(control_action_timeout_s(), DEFAULT_CONTROL_ACTION_TIMEOUT_S);
        assert_eq!(proven_research_timeout_ms(), DEFAULT_PROVEN_RESEARCH_TIMEOUT_MS);
    }
}
