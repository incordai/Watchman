# System, SSH, Server & Network Credentials in Watchman Vault — Security & Feasibility Analysis

> **Status:** Design analysis only (not yet implemented).  
> **Date:** 2026-12-12  
> **Scope:** Watchman (`src-tauri/src/integrations/vault.rs`, `src-tauri/src/projects/project_secrets.rs`, `src-tauri/src/integrations/connectors.rs`, `src-tauri/src/agents/sandbox_pool.rs`), Inmem (`src/guard/redact.rs`, `src/api/privacy_api.rs`), and Incode (`crates/sandbox`).

---

## 1. Executive Summary

- **Storing Mac/Windows admin passwords or OS unlock PINs for agents (`sudo`, screen unlock, general shell login): UNSAFE — do not allow.**
- **Storing SSH keys, server deploy passwords, or network host credentials: FEASIBLE & SAFE ONLY WITH A BROKER ARCHITECTURE** (the agent receives a host alias/handle and command output, never the private key/password in environment variables or readable vault files) **plus OS-level sandbox confinement** (`insbx` `fs.deny_read`) across macOS, Linux, and Windows.

---

## 2. Why Current Watchman Secrets & Vault Protections Are Insufficient for System Credentials

1. **Same-UID decryption risk in [`vault.rs`](../src-tauri/src/integrations/vault.rs):**
   - Watchman stores secrets in `<app_data_dir>/vault.enc` unlocked by `<app_data_dir>/vault.key`, where `machine_wrap_key()` derives the AES-256-GCM wrapping key deterministically from hardware/machine ID (`IOPlatformUUID`, `/etc/machine-id`, or `COMPUTERNAME:USERPROFILE`) + username to prevent macOS Keychain prompts on reinstall.
   - Any unsandboxed agent shell (`claude`, `codex`, `incode`, bash, PowerShell) running under the owner's OS account can read `<app_data_dir>` unless the subprocess is confined with `insbx` `fs.deny_read` (`crates/sandbox/src/policy.rs`, `crates/sandbox/src/seatbelt.rs` `deny file-read*`). Currently `sandbox_pool_available()` in [`sandbox_pool.rs`](../src-tauri/src/agents/sandbox_pool.rs) returns `false` off Windows.

2. **Output redaction is bypassable by shell execution and skips short PINs:**
   - [`project_secrets.rs`](../src-tauri/src/projects/project_secrets.rs) keeps secrets out of agent CLI environments (`prepare_child` in `harness/env.rs`), injects them into Watchman's PTY (`pty.rs`), and redacts exact plaintext, base64, hex, and URL-encoded forms (`printed_forms` + `Inmem/src/guard/redact.rs`).
   - Any shell command that receives a password/key in an env var can still transform (`rev`, split chars, gzip, base32, XOR) or exfiltrate it directly.
   - Both `project_secrets.rs` (`MIN_VALUE = 6`) and `Inmem/src/guard/redact.rs` (`MIN_KNOWN = 6`) ignore values shorter than 6 characters, leaving 4–5 digit PINs unredacted.

3. **Privacy Vault resolve returns raw values (`Inmem/src/api/privacy_api.rs`):**
   - `POST /v1/memory/privacy/resolve` gates sensitive tokens behind an Owner Approval Card, then returns `"values": resolved` (plaintext JSON) to the caller. This is designed for trusted local UI/autofill resolution, not direct agent access.

4. **Existing safer pattern in [`connectors.rs`](../src-tauri/src/integrations/connectors.rs):**
   - Connectors (`agent_email`, `social_calls`, `"login-window"` browser profiles) already keep secrets inside trusted Watchman Rust modules and scrub errors (`src-tauri/src/agent_email/wire.rs` `scrub`), never exposing raw tokens/passwords to agents or UI.

---

## 3. Risk Assessment by Credential Type

| Credential type | Verdict | Key risks | Safe operating model |
|---|---|---|---|
| **SSH private keys (VPS, Git, LAN Mac/Linux)** | **Safe via broker** | Copying private key files onto disk lets local shells or prompt-injected commands exfiltrate them | Watchman exposes a per-session `SSH_AUTH_SOCK` agent proxy backed by Rust memory; only signs challenges for allowlisted `(host, user)` targets; agent never sees private key bytes |
| **Server / deploy passwords** | **Safe with narrow scope** | Env injection allows shell exfiltration; root passwords allow complete host compromise | Brokered Watchman `remote.run` / `remote.deploy` tool executing SSH/SFTP from Rust against a **least-privilege `deploy` user** on the server + Owner Approval Card + output/error scrubbing |
| **Network machines (LAN hosts)** | **Safe via SSH key / node API** | Using the owner's primary OS login password exposes the entire machine | Dedicated build user + brokered SSH key (no primary login password stored), or Watchman-to-Watchman authenticated API |
| **Mac / OS admin password & System PIN** | **Unsafe (Hard Block)** | Prompt injection + `sudo`/admin password bypasses `insbx`, reads Keychain & vault, installs persistence; short PINs bypass `MIN_VALUE = 6` | Never store OS login passwords or system PINs for agents. Rely on OS interactive TouchID / UAC / Approval Cards or scoped non-interactive `sudoers` rules for specific safe binaries |
| **Web / Account logins** | **Isolated profile preferred** | DOM JS exfiltration (`input.value`) or typing into spoofed/phished domains | Use Watchman `"login-window"` browser profiles where owner signs in once visually, or strict origin-locked Rust form-fill + Owner Approval + OAuth/API tokens |

---

## 4. Target Architecture When Implemented

1. **System/Host Vault Namespace (`system_hosts` in `vault.enc`):**
   - Public metadata (`hosts.json` or vault index): `{ id, label, host, port, username, protocol, auth_kind, allowed_projects, requires_approval }`.
   - Write-only secret material (`ssh_private_key`, `passphrase`, `password`) kept exclusively in Rust memory when unlocked.
   - Lock `vault.key` / sensitive namespaces with an OS Keychain / DPAPI / session-unlock gate OR enforce `insbx` `fs.deny_read = ["<app_data_dir>"]` on all agent subprocesses across macOS, Linux, and Windows.

2. **Brokered Tools (Zero Secret Material in Agent Env/PTY):**
   - **SSH-Agent Proxy:** Per-session UNIX domain socket / Windows named pipe handled in Rust; validates allowed target host + session policy before signing SSH auth requests.
   - **Remote Runner (`remote.run` / `remote.deploy`):** Accepts `host_id` + command/action, checks Inmem Guard + Owner Approval Card (for new hosts or destructive commands), authenticates directly from Rust (no `sshpass`, no password env vars), scrubs secrets/errors (including <6 char tokens if any exist in trusted host memory), and returns sanitized output.
   - **Policy Guard:** Explicitly refuse labels/types intended for local OS `sudo`, OS user login, or system PIN unlock.
