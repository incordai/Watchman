# Watchman-RUST — Security Architecture

## Index
- threat model and loopback isolation: local-first trust boundaries and SSRF/origin protection
- zero unsafe and zero webview policy: memory safety and eliminated browser attack surface
- risk guard and approval authority: fail-closed tool gating and isolated profile hook syncing
- secrets and redaction vault: OS DPAPI/keychain storage and in-memory engine redaction
- privacy tokenization and connectors: on-device PII tokens and least-privilege external actions
- supply chain and scanner gates: gitleaks, trivy, clippy, and pinned dependencies

## Threat Model and Loopback Isolation
Watchman-RUST operates on a developer's local workstation with access to source repositories, terminals, credentials, and external messaging connectors. Every companion daemon (`inmem`, `inveda`, `insi`, `inagent`, `inbrowse`, `incu`, and `incord-code` via `.incode/serve.json`) is restricted strictly to loopback (`127.0.0.1` / `localhost`). `read_incode_serve_address` refuses any non-loopback URL, `watchman-term` rejects non-`http(s)` OSC 8 hyperlink schemes and unsafe shell metacharacters, and `watchman-browser` validates URLs before navigation.
- **Per-Project Board Cryptographic Isolation**: Every project's centralized Coding Board derives a deterministic `board:<16-hex SHA-256>` identifier from the canonicalized full project path (`project_board_id` in both `watchman-engine` and `inmem`). Empty-`cwd` broadcasts are refused, cross-project spoofed `completed` replies are rejected, control characters are stripped before agent pings, stale UI board caches wipe immediately on project switch, and basename collisions (`ClientA/app` vs `ClientB/app`) never cross-contaminate.

## Zero Unsafe and Zero WebView Policy
- All UI, kit, terminal, browser-host, and desktop entrypoint crates enforce `#![forbid(unsafe_code)]`, eliminating memory corruption bugs across rendering, input handling, and grid emulation.
- `watchman-engine` enforces `#![deny(unsafe_code)]`.
- Removing Electron/WebView2 eliminates Chromium renderer RCE, DOM XSS, and Node.js `child_process` injection surfaces; removing MCP (`0 MCP`) eliminates unvetted third-party MCP server execution.

## Risk Guard and Approval Authority
- Risky agent actions (destructive shell commands, outbound sends, unauthorized edits, policy-gated operations) are intercepted by `inmem` Risk Guard PreToolUse hooks and Codex `*requestApproval` callbacks, raising an Owner Console approval card (`raise_proxy_card` + `await_proxy_verdict`) that **fails closed** when denied or timed out.
- Isolated provider account profiles (e.g. `provider-accounts/antigravity/*`) preserve the real host `INCORD_HOME` and automatically sync host `hooks.json` on boot (`run_inmem_setup_background`) and launch (`apply_isolated_account_env`), preventing Risk Guard bypasses on secondary accounts.
- Local/Mobile RPC (`crates/watchman-engine/src/runtime/methods.rs`) enforces `owner_only` and `is_full_access` tiers on device pairing, orchestrator control, approval decisions, and service maintenance.

## Secrets and Redaction Vault
- Per-project secrets (`crates/watchman-engine/src/projects/secrets.rs`) are encrypted at rest via Windows DPAPI, macOS Keychain, or Linux `libsecret`; `.incord/secrets.json` stores metadata only (never values).
- On every secret save, delete, or `.env*` import, `share_project_secrets_with_engine` pushes `{ project, values }` over loopback to `inmem` `POST /v1/memory/secrets/values` so `inmem`'s in-memory `guard/redact.rs` scrubs accidental leaks from agent output and logs.
- Incode BYOK provider API keys sync directly from local storage to `inmem` `POST /v1/memory/agents/incode/keys` on change and startup, never passing through UI state or logs.

## Privacy Tokenization and Connectors
- Owner identity attributes (`{{OWNER_NAME}}`, `{{OWNER_LOCATION}}`, `{{OWNER_DOB}}`, `{{OWNER_CITY}}`, `{{OWNER_COUNTRY}}`) are tokenized locally before cloud model prompts and detokenized strictly on-device before display or TTS playback.
- Outbound email, WhatsApp, LinkedIn, X, and calendar writes default to draft/approval-gated execution through `inagent` connector permissions; unauthenticated or out-of-credit provider accounts are never silently substituted.

## Supply Chain and Scanner Gates
`.incord/watch.toml` runs Insi's automated security checks on every repository:
- `gitleaks git --redact --exit-code 1 .` scans committed Git history for leaked credentials.
- `trivy fs --scanners vuln,misconfig --severity HIGH,CRITICAL --exit-code 1` audits `Cargo.lock` and infrastructure manifests.
  - **Approved Upstream Transitive Exception (`GAP-P0-06`, owner decision 2026-12-24, single-CVE `.trivyignore` authorized by Proxy 2026-12-25)**: `rustpotter = "3.0.2"` (kept 1:1 with original Watchman for offline MFCC/DTW wake-word detection) transitively pulls `candle-core 0.2.2 -> zip 0.6.6` (`CVE-2026-115905`). Watchman never calls `candle-core`'s zip/NPZ reader on untrusted input; `rustpotter 3.0.2` is the latest upstream release with no feature flag disabling `zip`. `.trivyignore` suppresses ONLY `CVE-2026-115905` so `trivy fs` remains enforced for all other HIGH/CRITICAL CVEs.
- `cargo clippy --workspace --all-targets --locked -- -D warnings` enforces locked dependencies and warning-free compilation.
