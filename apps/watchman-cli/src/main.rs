//! Standalone Watchman CLI (`bin/watchman-cli.rs` & `agents/control_cli.rs` pure-Rust binary).
//! Talks directly to:
//! - Watchman Lead Control Host (`watchman-cli control <ACTION> [--json JSON | --input FILE|-] [--request-id ID]`)
//! - `LocalRpcServer` (`POST http://127.0.0.1:<port>/rpc`) or `inmem` HTTP (0 MCP).

#![forbid(unsafe_code)]

use std::io::Read;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

fn parse_port(args: &[String]) -> u16 {
    for win in args.windows(2) {
        if win[0] == "--port"
            && let Ok(p) = win[1].parse::<u16>()
        {
            return p;
        }
    }
    if let Some(p) = std::env::var("WATCHMAN_RPC_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
    {
        return p;
    }
    watchman_engine::discover_local_rpc_port().unwrap_or(9199)
}

/// Parses a JSON object from raw stdin/argument text, stripping any leading UTF-8 BOM.
/// Topic: watchman cli
fn parse_json_object_input(raw: &str) -> Result<Value, String> {
    let raw_clean = raw.trim_start_matches('\u{feff}').trim();
    match serde_json::from_str::<Value>(raw_clean) {
        Ok(v) if v.is_object() => Ok(v),
        Ok(_) => Err("Input must be a JSON object".into()),
        Err(e) => Err(format!("Invalid JSON: {e}")),
    }
}

/// Validates that a browser native-messaging or bridge `Origin` header is strictly local
/// (`127.0.0.1`, `localhost`, or a browser extension origin), rejecting arbitrary remote sites.
///
/// Topic: watchman cli
fn validate_browser_host_origin(origin: &str) -> Result<(), String> {
    let o = origin.trim().to_ascii_lowercase();
    if o.starts_with("http://127.0.0.1")
        || o.starts_with("http://localhost")
        || o.starts_with("https://127.0.0.1")
        || o.starts_with("https://localhost")
        || o.starts_with("chrome-extension://")
        || o.starts_with("moz-extension://")
    {
        Ok(())
    } else {
        Err(format!("rejected non-local browser host origin `{origin}`"))
    }
}

/// Returns true when a browser-host action mutates page/session state and requires confirmation.
///
/// Topic: watchman cli
fn is_mutating_browser_action(action: &str) -> bool {
    matches!(
        action.trim().to_ascii_lowercase().as_str(),
        "click" | "type" | "submit" | "eval" | "navigate" | "download" | "cookie" | "delete"
    )
}

/// Encodes a JSON value into the standard 4-byte little-endian Chrome/Firefox native-messaging frame.
///
/// Topic: watchman cli
fn encode_native_message(payload: &Value) -> Result<Vec<u8>, String> {
    let body = serde_json::to_vec(payload).map_err(|e| format!("serialize failed: {e}"))?;
    if body.len() > 1_048_576 {
        return Err("native message exceeds 1 MiB limit".into());
    }
    let mut out = Vec::with_capacity(4 + body.len());
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

/// Decodes a 4-byte little-endian length-prefixed browser native-messaging frame back into JSON.
///
/// Topic: watchman cli
fn decode_native_message(bytes: &[u8]) -> Result<Value, String> {
    if bytes.len() < 4 {
        return Err("truncated native message header".into());
    }
    let len = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    if len > 1_048_576 {
        return Err("native message frame exceeds 1 MiB limit".into());
    }
    if bytes.len() < 4 + len {
        return Err("truncated native message payload".into());
    }
    serde_json::from_slice(&bytes[4..4 + len]).map_err(|e| format!("invalid native message json: {e}"))
}

/// Formats the CLI help action list for the `app` or `control` namespace.
/// Topic: watchman cli
fn help_line_for_namespace(namespace: &str) -> String {
    if namespace == "app" {
        format!(
            "Watchman app tools — actions: {}",
            watchman_engine::TOOL_ACTIONS.join(", ")
        )
    } else {
        format!(
            "Watchman local control — actions: {}",
            watchman_engine::CONTROL_ACTIONS.join(", ")
        )
    }
}

/// Executes `watchman-cli bi <build|refresh|stats|query|sync-graph>` commands against
/// `prospect_graph.redb`, enforcing strict separation between Investors (`--pool investors`)
/// and Users/Customer Companies (`--pool users`).
/// Topic: prospect intelligence graph
fn run_bi_command(args: &[String]) -> i32 {
    let sub = args.first().map(String::as_str).unwrap_or("stats");
    let flag_val = |flag: &str| -> Option<String> {
        args.windows(2)
            .find(|w| w[0] == flag)
            .map(|w| w[1].clone())
    };
    let db_path = flag_val("--db")
        .or_else(|| flag_val("--output"))
        .map(std::path::PathBuf::from);
    let db_ref = db_path.as_deref();

    match sub {
        "build" => match watchman_engine::run_bi_full_build(db_ref) {
            Ok(rep) => {
                println!("{}", serde_json::to_string_pretty(&rep).unwrap_or_default());
                0
            }
            Err(e) => {
                eprintln!("watchman-cli bi build failed: {e}");
                1
            }
        },
        "refresh" => match watchman_engine::run_bi_delta_refresh(db_ref) {
            Ok(rep) => {
                println!("{}", serde_json::to_string_pretty(&rep).unwrap_or_default());
                0
            }
            Err(e) => {
                eprintln!("watchman-cli bi refresh failed: {e}");
                1
            }
        },
        "stats" => match watchman_engine::bi_graph_stats(db_ref) {
            Ok(st) => {
                println!("{}", serde_json::to_string_pretty(&st).unwrap_or_default());
                0
            }
            Err(e) => {
                eprintln!("watchman-cli bi stats failed: {e}");
                1
            }
        },
        "query" => {
            let pool = flag_val("--pool")
                .unwrap_or_else(|| "users".into())
                .to_ascii_lowercase();
            let q = flag_val("--q")
                .or_else(|| flag_val("--query"))
                .unwrap_or_default();
            let limit = flag_val("--limit")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(15);
            let min_score = flag_val("--min-score")
                .and_then(|s| s.parse::<u32>().ok())
                .unwrap_or(0);
            let hiring_only = args.iter().any(|a| a == "--hiring");
            let ai_only = args.iter().any(|a| a == "--ai");
            let segment = match flag_val("--segment")
                .unwrap_or_default()
                .to_ascii_lowercase()
                .as_str()
            {
                "partnerships" => Some(watchman_engine::BiSegment::Partnerships),
                "funding" => Some(watchman_engine::BiSegment::Funding),
                _ => Some(watchman_engine::BiSegment::Sales),
            };
            let filter = watchman_engine::BiQueryFilter {
                query: q,
                segment,
                hiring_only,
                ai_only,
                min_score,
                limit,
            };
            match pool.as_str() {
                "investors" | "investor" | "vc" | "vcs" => {
                    match watchman_engine::search_bi_investors(db_ref, &filter) {
                        Ok(rows) => {
                            let out = json!({
                                "pool": "investors",
                                "count": rows.len(),
                                "investors": rows,
                            });
                            println!("{}", serde_json::to_string_pretty(&out).unwrap_or_default());
                            0
                        }
                        Err(e) => {
                            eprintln!("watchman-cli bi query investors failed: {e}");
                            1
                        }
                    }
                }
                "users" | "user" | "customers" | "orgs" | "companies" => {
                    match watchman_engine::search_bi_organizations(db_ref, &filter) {
                        Ok(rows) => {
                            let out = json!({
                                "pool": "users_customers",
                                "count": rows.len(),
                                "organizations": rows,
                            });
                            println!("{}", serde_json::to_string_pretty(&out).unwrap_or_default());
                            0
                        }
                        Err(e) => {
                            eprintln!("watchman-cli bi query users failed: {e}");
                            1
                        }
                    }
                }
                "opportunities" | "opps" | "signals" => {
                    match watchman_engine::search_bi_opportunities(db_ref, &filter) {
                        Ok(rows) => {
                            let out = json!({
                                "pool": "opportunities",
                                "count": rows.len(),
                                "opportunities": rows,
                            });
                            println!("{}", serde_json::to_string_pretty(&out).unwrap_or_default());
                            0
                        }
                        Err(e) => {
                            eprintln!("watchman-cli bi query opportunities failed: {e}");
                            1
                        }
                    }
                }
                other => {
                    eprintln!(
                        "watchman-cli bi query: --pool must be `investors`, `users`, or `opportunities` (got `{other}`; Investors and Users are strictly separated)"
                    );
                    2
                }
            }
        }
        "sync-graph" => {
            let scope = flag_val("--scope").unwrap_or_else(|| "personal".into());
            let max_inv = flag_val("--investors")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(75);
            let max_users = flag_val("--users")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(75);
            let max_opps = flag_val("--opps")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(50);
            match watchman_engine::sync_bi_to_inmem_graph(db_ref, &scope, max_inv, max_users, max_opps)
            {
                Ok(rep) => {
                    println!("{}", serde_json::to_string_pretty(&rep).unwrap_or_default());
                    0
                }
                Err(e) => {
                    eprintln!("watchman-cli bi sync-graph failed: {e}");
                    1
                }
            }
        }
        "queue-campaign" => {
            // Queue a strictly pool-separated batch (`investors` OR `users`) from `prospect_graph.redb`
            // directly into `inagent`'s outreach pipeline with project memory & playbook binding.
            let pool = flag_val("--pool").unwrap_or_default();
            if pool.trim().is_empty() {
                eprintln!("watchman-cli bi queue-campaign requires `--pool investors` OR `--pool users`");
                return 2;
            }
            let opts = watchman_engine::BiCampaignQueueOptions {
                pool,
                project_name: flag_val("--project").unwrap_or_default(),
                project_cwd: flag_val("--cwd"),
                playbook_id: flag_val("--playbook"),
                query: flag_val("--q").or_else(|| flag_val("--query")).unwrap_or_default(),
                limit: flag_val("--limit")
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(10),
                min_score: flag_val("--min-score")
                    .and_then(|s| s.parse::<u32>().ok())
                    .unwrap_or(0),
                hiring_only: args.iter().any(|a| a == "--hiring"),
                ai_only: args.iter().any(|a| a == "--ai"),
                auto_enrich: args.iter().any(|a| a == "--enrich"),
                auto_draft: args.iter().any(|a| a == "--draft"),
            };
            match watchman_engine::queue_bi_campaign_to_inagent(db_ref, &opts) {
                Ok(res) => {
                    println!("{}", serde_json::to_string_pretty(&res).unwrap_or_default());
                    0
                }
                Err(e) => {
                    eprintln!("watchman-cli bi queue-campaign failed: {e}");
                    1
                }
            }
        }
        _ => {
            println!("watchman-cli bi — Prospect Intelligence Graph (`prospect_graph.redb`)");
            println!("  watchman-cli bi build [--output <file.redb>]");
            println!("  watchman-cli bi refresh [--db <file.redb>]");
            println!("  watchman-cli bi stats [--db <file.redb>]");
            println!("  watchman-cli bi query --pool investors|users|opportunities [--q <text>] [--limit N] [--hiring] [--ai]");
            println!("  watchman-cli bi sync-graph [--scope personal] [--investors 75] [--users 75] [--opps 50]");
            println!("  watchman-cli bi queue-campaign --pool investors|users [--project <name>] [--cwd <path>] [--q <text>] [--limit 10] [--enrich] [--draft]");
            0
        }
    }
}

/// Executes a `watchman-cli app` or `watchman-cli control` JSON RPC command.
/// Topic: watchman cli
fn run_control_command(namespace: &str, args: &[String]) -> i32 {
    let Some(action) = args.first().map(String::as_str) else {
        println!(
            "{}",
            json!({
                "ok": false,
                "error": format!("Usage: watchman-cli {namespace} ACTION [--json JSON | --input FILE|-] [--request-id ID]")
            })
        );
        return 2;
    };
    if matches!(action, "help" | "--help" | "-h") {
        println!("{}", help_line_for_namespace(namespace));
        return 0;
    }
    let mut input_val = json!({});
    let mut request_id = format!(
        "cli-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let mut i = 1usize;
    while i < args.len() {
        match args[i].as_str() {
            "--json" => {
                let Some(raw) = args.get(i + 1) else {
                    println!("{}", json!({ "ok": false, "error": "--json requires a JSON object" }));
                    return 2;
                };
                match serde_json::from_str::<Value>(raw) {
                    Ok(v) if v.is_object() => input_val = v,
                    Ok(_) => {
                        println!("{}", json!({ "ok": false, "error": "Input must be a JSON object" }));
                        return 2;
                    }
                    Err(e) => {
                        println!("{}", json!({ "ok": false, "error": format!("Invalid JSON: {e}") }));
                        return 2;
                    }
                }
                i += 2;
            }
            "--input" => {
                let Some(src) = args.get(i + 1) else {
                    println!("{}", json!({ "ok": false, "error": "--input requires FILE or -" }));
                    return 2;
                };
                let raw = if src == "-" {
                    let mut buf = String::new();
                    if let Err(e) = std::io::stdin().read_to_string(&mut buf) {
                        println!("{}", json!({ "ok": false, "error": format!("Failed reading stdin: {e}") }));
                        return 2;
                    }
                    buf
                } else {
                    match std::fs::read_to_string(src) {
                        Ok(s) => s,
                        Err(e) => {
                            println!("{}", json!({ "ok": false, "error": format!("Failed reading {src}: {e}") }));
                            return 2;
                        }
                    }
                };
                match parse_json_object_input(&raw) {
                    Ok(v) => input_val = v,
                    Err(e) => {
                        println!("{}", json!({ "ok": false, "error": e }));
                        return 2;
                    }
                }
                i += 2;
            }
            "--request-id" => {
                let Some(rid) = args.get(i + 1) else {
                    println!("{}", json!({ "ok": false, "error": "--request-id requires an ID" }));
                    return 2;
                };
                request_id = rid.clone();
                i += 2;
            }
            other => {
                println!("{}", json!({ "ok": false, "error": format!("Unknown flag `{other}`") }));
                return 2;
            }
        }
    }

    let endpoint = std::env::var("WATCHMAN_CONTROL_ENDPOINT").unwrap_or_default();
    let token = if namespace == "app" {
        std::env::var("WATCHMAN_APP_TOKEN")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| std::env::var("WATCHMAN_CONTROL_TOKEN").ok())
            .unwrap_or_default()
    } else {
        std::env::var("WATCHMAN_CONTROL_TOKEN").unwrap_or_default()
    };
    if endpoint.trim().is_empty() || token.trim().is_empty() {
        println!(
            "{}",
            json!({
                "ok": false,
                "error": "Watchman control endpoint/token are not set in this environment."
            })
        );
        return 1;
    }

    match watchman_engine::execute_control_cli_request(
        &endpoint,
        &token,
        namespace,
        action,
        input_val,
        &request_id,
    ) {
        Ok(resp) => {
            println!("{resp}");
            if resp.get("ok").and_then(Value::as_bool) == Some(true) {
                0
            } else {
                1
            }
        }
        Err(err) => {
            println!(
                "{}",
                json!({ "ok": false, "error": err, "requestId": request_id })
            );
            1
        }
    }
}

/// Handles diagnostic and read-only inspection subcommands (`methods`, `services`, `doctor`,
/// `versions`, `projects`, `sessions`, `orch`, `login`).
/// Topic: watchman cli
fn run_inspect_command(cmd: &str, args: &[String]) -> bool {
    match cmd {
        "methods" => {
            for m in watchman_engine::rpc_method_catalog() {
                println!(
                    "{:22} [{}] {}",
                    m.name,
                    if m.owner_only { "owner" } else { "read " },
                    m.description
                );
            }
        }
        "services" => {
            let svcs = watchman_engine::discover_local_services();
            println!("{}", serde_json::to_string_pretty(&svcs).unwrap_or_default());
        }
        "doctor" => {
            let env = watchman_engine::inspect_host_env();
            let svcs = watchman_engine::discover_local_services();
            let perms = watchman_engine::probe_permissions();
            let versions = watchman_engine::check_harness_versions();
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({
                    "host": env,
                    "services": svcs,
                    "permissions": perms,
                    "harnesses": versions,
                }))
                .unwrap_or_default()
            );
        }
        "versions" => {
            let remote = args.iter().any(|a| a == "--remote");
            let versions = watchman_engine::check_harness_versions_with_remote(remote);
            println!("{}", serde_json::to_string_pretty(&versions).unwrap_or_default());
        }
        "projects" => {
            let snap = watchman_engine::poll_snapshot(None);
            let rows: Vec<Value> = snap
                .projects
                .iter()
                .map(|p| json!({ "id": p.id, "name": p.name, "path": p.path, "branch": p.branch, "pinned": p.pinned }))
                .collect();
            println!("{}", serde_json::to_string_pretty(&rows).unwrap_or_default());
        }
        "sessions" => {
            let cwd_filter = args
                .windows(2)
                .find(|w| w[0] == "--cwd")
                .map(|w| w[1].as_str())
                .unwrap_or("");
            let list: Vec<_> = watchman_engine::load_local_sessions()
                .into_iter()
                .filter(|s| cwd_filter.is_empty() || s.project_path == cwd_filter)
                .collect();
            println!("{}", serde_json::to_string_pretty(&list).unwrap_or_default());
        }
        "orch" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("runs");
            let cwd = args
                .windows(2)
                .find(|w| w[0] == "--cwd")
                .map(|w| w[1].as_str())
                .unwrap_or("");
            // Print each subcommand's concrete result type directly instead of unifying mismatched Vec types.
            match sub {
                "proposals" => {
                    let v = watchman_engine::fetch_orch_proposals().unwrap_or_default();
                    println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
                }
                "unfinished" => {
                    let v = watchman_engine::control_unfinished();
                    println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
                }
                _ => {
                    let v = watchman_engine::fetch_orch_runs(cwd).unwrap_or_default();
                    println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
                }
            }
        }
        "login" => {
            let status = watchman_engine::poll_account_snapshot();
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({
                    "signed_in": status.cloud_signed_in,
                    "gateway": status.server.gateway,
                    "email": status.cloud_overview.as_ref().map(|o| o.email.as_str()),
                    "tier": status.cloud_overview.as_ref().map(|o| o.tier.as_str()),
                    "has_memory_plan": status.cloud_overview.as_ref().map(|o| o.has_memory_plan),
                }))
                .unwrap_or_default()
            );
        }
        _ => return false,
    }
    true
}

/// Handles setup, pairing, connector installation, and uninstall lifecycle commands.
/// Topic: watchman cli
fn run_lifecycle_command(cmd: &str, args: &[String]) -> bool {
    match cmd {
        "setup" => {
            let setup_err = watchman_engine::run_inmem_setup_sync().err();
            let report = watchman_engine::ensure_all_backend_services();
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({
                    "ok": setup_err.is_none(),
                    "setup_error": setup_err,
                    "inmem_online": report.inmem_online,
                    "inagent_online": report.inagent_online,
                    "inbrowse_online": report.inbrowse_online,
                    "incu_online": report.incu_online,
                    "mailpit_online": report.mailpit_online,
                }))
                .unwrap_or_default()
            );
            if setup_err.is_some() {
                std::process::exit(1);
            }
        }
        "pair" => run_pair_command(args),
        "install-connectors" => {
            let sync = args.iter().any(|a| a == "--sync");
            let sync_err = if sync {
                watchman_engine::run_inmem_setup_sync().err()
            } else {
                None
            };
            let connectors = watchman_engine::load_connectors();
            let hooks = watchman_engine::fetch_provider_hooks().unwrap_or_default();
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({
                    "synced": sync && sync_err.is_none(),
                    "sync_error": sync_err,
                    "connectors": connectors.connectors.len(),
                    "provider_hooks": hooks.iter().map(|h| json!({ "id": h.id, "installed": h.installed, "on": h.on })).collect::<Vec<_>>(),
                }))
                .unwrap_or_default()
            );
            if sync_err.is_some() {
                std::process::exit(1);
            }
        }
        "uninstall" => {
            let apply = args.iter().any(|a| a == "--apply");
            let remove_data = args.iter().any(|a| a == "--remove-data");
            let restore_originals = !args.iter().any(|a| a == "--no-restore");
            if apply {
                watchman_engine::release_instance_lock();
            }
            let report = watchman_engine::disconnect_and_uninstall_report(
                restore_originals,
                remove_data,
                !apply,
            );
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({
                    "applied": apply,
                    "manifest": report,
                }))
                .unwrap_or_default()
            );
        }
        _ => return false,
    }
    true
}

/// Prints LAN phone-pairing info and optionally registers a new paired device token.
/// Topic: watchman cli
fn run_pair_command(args: &[String]) {
    let add_name = args
        .windows(2)
        .find(|w| w[0] == "--name")
        .map(|w| w[1].as_str());
    let access_str = args
        .windows(2)
        .find(|w| w[0] == "--access")
        .map(|w| w[1].as_str())
        .unwrap_or("read");
    let mut created = Value::Null;
    if let Some(name) = add_name {
        let tok = watchman_engine::generate_device_token();
        let access = if access_str == "full" {
            watchman_engine::DeviceAccess::Full
        } else {
            watchman_engine::DeviceAccess::Read
        };
        match watchman_engine::add_paired_device(name, access, &tok) {
            Ok(rec) => {
                created = json!({
                    "id": rec.id,
                    "name": rec.name,
                    "access": rec.access,
                    "token": tok,
                });
            }
            Err(e) => {
                eprintln!("watchman-cli pair: {e}");
                std::process::exit(1);
            }
        }
    }
    let prefs = watchman_engine::load_phone_access_prefs();
    let lan = watchman_engine::local_lan_ipv4().unwrap_or_else(|| "127.0.0.1".into());
    let pair_url = format!("http://{lan}:{}", prefs.port);
    let devices = watchman_engine::load_devices();
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "lan_enabled": prefs.enabled,
            "port": prefs.port,
            "pair_url": pair_url,
            "paired_devices": devices.devices.len(),
            "created": created,
        }))
        .unwrap_or_default()
    );
}

/// Handles headless daemon startup (`run`) and local RPC commands (`status`, `rpc`, `call`).
/// Topic: watchman cli
fn run_rpc_command(cmd: &str, args: &[String], port: u16) -> bool {
    match cmd {
        "run" => {
            let report = watchman_engine::ensure_all_backend_services();
            let srv = match watchman_engine::LocalRpcServer::start(port) {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("watchman-cli run: failed starting loopback RPC: {e}");
                    std::process::exit(1);
                }
            };
            let phone_prefs = watchman_engine::load_phone_access_prefs();
            let lan_port = if phone_prefs.enabled {
                watchman_engine::sync_lan_phone_server(true, phone_prefs.port).ok().flatten()
            } else {
                None
            };
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({
                    "ok": true,
                    "mode": "headless",
                    "rpc_port": srv.port,
                    "lan_port": lan_port,
                    "inmem_online": report.inmem_online,
                    "inagent_online": report.inagent_online,
                    "inbrowse_online": report.inbrowse_online,
                    "incu_online": report.incu_online,
                }))
                .unwrap_or_default()
            );
            loop {
                std::thread::sleep(std::time::Duration::from_secs(60));
            }
        }
        "status" => match watchman_engine::call_local_rpc(port, "runtime.status", Value::Null) {
            Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default()),
            Err(e) => {
                eprintln!("watchman-cli: {e}");
                std::process::exit(3);
            }
        },
        "rpc" | "call" => {
            let Some(method) = args.get(1) else {
                eprintln!("Usage: watchman-cli rpc <method> [json_params] [--port <port>]");
                std::process::exit(2);
            };
            let params = match args.get(2).filter(|a| *a != "--port") {
                Some(raw) => match serde_json::from_str::<Value>(raw) {
                    Ok(v) => v,
                    Err(e) => {
                        eprintln!("watchman-cli: invalid JSON params: {e}");
                        std::process::exit(2);
                    }
                },
                None => Value::Null,
            };
            match watchman_engine::call_local_rpc(port, method, params) {
                Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default()),
                Err(e) => {
                    eprintln!("watchman-cli: {e}");
                    std::process::exit(1);
                }
            }
        }
        _ => return false,
    }
    true
}

/// Handles `browser-host` stdio native-messaging framing and origin preflight checks.
/// Topic: watchman cli
fn run_browser_host_command(args: &[String]) {
    if args.iter().any(|a| a == "--stdio") {
        use std::io::Write;
        let mut raw = Vec::new();
        if std::io::stdin().read_to_end(&mut raw).is_err() {
            std::process::exit(4);
        }
        let reply = match decode_native_message(&raw) {
            Ok(req) => {
                let origin = req["origin"].as_str().unwrap_or("");
                let action = req["action"].as_str().unwrap_or("read");
                match validate_browser_host_origin(origin) {
                    Ok(()) => json!({
                        "ok": true,
                        "origin": origin,
                        "action": action,
                        "mutating": is_mutating_browser_action(action),
                    }),
                    Err(e) => json!({ "ok": false, "error": e }),
                }
            }
            Err(e) => json!({ "ok": false, "error": e }),
        };
        if let Ok(frame) = encode_native_message(&reply) {
            let _ = std::io::stdout().write_all(&frame);
            let _ = std::io::stdout().flush();
        }
        return;
    }
    let origin = args
        .windows(2)
        .find(|w| w[0] == "--check-origin")
        .map(|w| w[1].as_str())
        .unwrap_or("http://127.0.0.1");
    let action = args
        .windows(2)
        .find(|w| w[0] == "--action")
        .map(|w| w[1].as_str())
        .unwrap_or("read");
    match validate_browser_host_origin(origin) {
        Ok(()) => {
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({
                    "ok": true,
                    "origin": origin,
                    "action": action,
                    "mutating": is_mutating_browser_action(action),
                }))
                .unwrap_or_default()
            );
        }
        Err(e) => {
            eprintln!("watchman-cli browser-host: {e}");
            std::process::exit(4);
        }
    }
}

/// Prints the `watchman-cli` usage summary.
/// Topic: watchman cli
fn print_cli_help() {
    println!("watchman-cli — Pure-Rust Watchman control & RPC client (0 MCP)");
    println!("  watchman-cli control <ACTION> [--json J] Lead Agent orchestration control bridge");
    println!("  watchman-cli app <ACTION> [--json J]     Operator app bridge");
    println!("  watchman-cli bi <build|refresh|stats|query|queue-campaign|sync-graph>");
    println!("  watchman-cli browser-host --check-origin <url> [--action <act>]");
    println!("  watchman-cli doctor                      Diagnose host, services, permissions & CLIs");
    println!("  watchman-cli versions [--remote]         Check installed & latest CLI harness versions");
    println!("  watchman-cli projects                    List registered Watchman projects");
    println!("  watchman-cli sessions [--cwd <dir>]      List local recorded sessions");
    println!("  watchman-cli orch [runs|proposals|unfinished] [--cwd <dir>]");
    println!("  watchman-cli run                         Run headless Watchman RPC + LAN daemon");
    println!("  watchman-cli setup                       Boot companion services & sync hooks");
    println!("  watchman-cli login                       Inspect Watchman Cloud account session");
    println!("  watchman-cli pair                        Show LAN pairing URL & paired devices");
    println!("  watchman-cli install-connectors          Inspect connectors & provider hooks");
    println!("  watchman-cli uninstall                   Show clean uninstall manifest");
    println!("  watchman-cli methods                     List all RPC methods");
    println!("  watchman-cli services                    Probe inmem/inagent/inbrowse/incu");
    println!("  watchman-cli status [--port <p>]         Query running Watchman desktop");
    println!("  watchman-cli rpc <method> [json]         Invoke any local RPC method");
}

/// Entry point for `watchman-cli`, dispatching `control`, `app`, `bi`, `browser-host`, and local RPC commands.
///
/// Topic: watchman cli
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = args.first().map(String::as_str).unwrap_or("help");
    let port = parse_port(&args);

    match cmd {
        "control" | "app" => std::process::exit(run_control_command(cmd, &args[1..])),
        "bi" => {
            let code = run_bi_command(&args[1..]);
            if code != 0 {
                std::process::exit(code);
            }
        }
        "browser-host" => run_browser_host_command(&args),
        "help" | "--help" | "-h" => print_cli_help(),
        _ if run_inspect_command(cmd, &args) => {}
        _ if run_lifecycle_command(cmd, &args) => {}
        _ if run_rpc_command(cmd, &args, port) => {}
        other => {
            eprintln!("watchman-cli: unknown command `{other}`. Run `watchman-cli help`.");
            std::process::exit(2);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_help_lists_tool_actions_and_input_strips_utf8_bom() {
        let app_help = help_line_for_namespace("app");
        assert!(app_help.contains("browser.look"));
        assert!(app_help.contains("terminal.open"));
        assert!(app_help.contains("orchestration.propose"));

        let bom_json = "\u{feff}{\"url\":\"http://localhost:5173\"}";
        let parsed = parse_json_object_input(bom_json).expect("BOM-prefixed JSON object parses");
        assert_eq!(parsed["url"], "http://localhost:5173");
        assert!(parse_json_object_input("[1,2]").is_err());
    }

    /// Verifies strict local-origin validation, mutating-action classification,
    /// and 4-byte LE browser native-messaging framing round-trips.
    ///
    /// Topic: tests
    #[test]
    fn browser_host_origin_guard_and_native_message_framing_work() {
        assert!(validate_browser_host_origin("http://127.0.0.1:9199").is_ok());
        assert!(validate_browser_host_origin("chrome-extension://abcdef123456").is_ok());
        assert!(validate_browser_host_origin("https://evil.example.com").is_err());
        assert!(is_mutating_browser_action("click"));
        assert!(is_mutating_browser_action("type"));
        assert!(!is_mutating_browser_action("read"));
        let msg = json!({"action": "read", "tab": 1});
        let framed = encode_native_message(&msg).expect("encodes frame");
        let decoded = decode_native_message(&framed).expect("decodes frame");
        assert_eq!(decoded, msg);
    }
}
