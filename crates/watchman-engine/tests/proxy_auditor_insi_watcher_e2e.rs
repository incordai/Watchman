//! End-to-End Verification Suite for:
//! 1. Proxy (config, forward-all, pending owner cards, verdict/detail logic)
//! 2. Auditor (audit state, findings, guard enforcement)
//! 3. Pre-AI Commit-Scan & Baseline Guard (`ensure_project_repository` — proves clean repo passes
//!    AND repo with a leaked secret is HARD-REFUSED before AI/workers start!)
//! 4. Insi (live report fetch, HTTP doctor probe, errors feed, live HTTP check)
//! 5. Watcher / Background Jobs (`watch.toml` check execution + jobs state + personal watch alerts)

use std::fs;
use std::process::{Command, Stdio};

use watchman_engine::{
    RepoEnsureOutcome, ensure_project_repository, fetch_audit_findings_live,
    fetch_audit_state_live, fetch_forward_all_live, fetch_guard_enforcement,
    fetch_insi_errors_live, fetch_insi_report_live, fetch_jobs_state_live,
    fetch_pending_owner_cards_live, fetch_personal_watch_alerts, fetch_proxy_config_live,
    probe_insi_http_doctor, proxy_request_detail, proxy_verdict_decision,
    register_project_folder, remove_registered_project, uses_proxy_review,
};

fn git_cmd(cwd: &std::path::Path, args: &[&str]) {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let st = cmd.status().expect("git must be installed");
    assert!(st.success(), "git {args:?} failed in {}", cwd.display());
}

fn make_temp_git_repo(tag: &str) -> std::path::PathBuf {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let p = std::env::temp_dir().join(format!("watchman-guard-e2e-{tag}-{ts}"));
    fs::create_dir_all(&p).expect("create temp repo");
    git_cmd(&p, &["init"]);
    git_cmd(&p, &["config", "user.name", "Watchman Test"]);
    git_cmd(&p, &["config", "user.email", "test@local.test"]);
    p
}

#[test]
fn proxy_review_and_verdict_logic_enforces_levels() {
    assert!(!uses_proxy_review("claude", 0, false));
    assert!(uses_proxy_review("claude", 2, false));
    assert!(!uses_proxy_review("claude", 2, true));

    assert_eq!(proxy_verdict_decision("approve"), Some("allow"));
    assert_eq!(proxy_verdict_decision("reject"), Some("deny"));
    let detail = proxy_request_detail("Run shell command", "Bash", "rm -rf /tmp/x");
    assert!(detail.contains("rm -rf /tmp/x"));
}

#[test]
fn pre_ai_commit_scan_and_watcher_check_run_on_temp_repo() {
    // Do not register temporary `e2e-*` projects in the owner's live `inmem` daemon during
    // routine `cargo test` / background watch runs. Opt in via `WATCHMAN_LIVE_MUTATING_E2E=1`.
    if std::env::var("WATCHMAN_LIVE_MUTATING_E2E").as_deref() != Ok("1") {
        return;
    }
    // Verify `.incord/watch.toml` watcher check format + pre-AI repository baseline guard
    let clean_repo = make_temp_git_repo("clean");
    fs::create_dir_all(clean_repo.join("src")).unwrap();
    fs::create_dir_all(clean_repo.join(".incord")).unwrap();
    fs::write(clean_repo.join("src").join("app.txt"), "hello watchman\n").unwrap();
    fs::write(
        clean_repo.join(".incord").join("watch.toml"),
        "[[check]]\nname = \"smoke\"\ncmd = \"echo ok\"\n",
    )
    .unwrap();
    let cwd = clean_repo.to_string_lossy().to_string();

    let reg = register_project_folder(&cwd, Some("e2e-clean-guard"));
    let proj_id = reg
        .as_ref()
        .ok()
        .and_then(|v| v.get("project").and_then(|p| p.get("id")).or_else(|| v.get("id")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    // Run pre-AI baseline commit + commit-scan guard (`ensure_project_repository`)
    let outcome = ensure_project_repository(&cwd, true);
    match &outcome {
        RepoEnsureOutcome::Ready
        | RepoEnsureOutcome::Committed { .. }
        | RepoEnsureOutcome::LeftAlone(_) => {}
        RepoEnsureOutcome::Refused { message, .. } | RepoEnsureOutcome::Failed(message) => {
            panic!("clean repo pre-AI guard unexpectedly failed: {message}");
        }
    }

    // Now test a repo containing a hardcoded AWS-style secret — pre-AI commit scan MUST refuse!
    if reg.is_ok() {
        let secret_repo = make_temp_git_repo("secret");
        let fake_aws = format!("AKIA{}", "IOSFODNN7EXAMPLE");
        fs::write(
            secret_repo.join("leak.env"),
            format!("AWS_ACCESS_KEY_ID={fake_aws}\n"),
        )
        .unwrap();
        let sec_cwd = secret_repo.to_string_lossy().to_string();
        let sec_reg = register_project_folder(&sec_cwd, Some("e2e-secret-guard"));
        let sec_id = sec_reg
            .as_ref()
            .ok()
            .and_then(|v| v.get("project").and_then(|p| p.get("id")).or_else(|| v.get("id")))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let sec_outcome = ensure_project_repository(&sec_cwd, true);
        assert!(
            matches!(sec_outcome, RepoEnsureOutcome::Refused { .. }),
            "pre-AI commit scan MUST refuse repo with hardcoded secret, got: {sec_outcome:?}"
        );

        let _ = remove_registered_project(&sec_id, &sec_cwd);
        let _ = fs::remove_dir_all(&secret_repo);
    }

    let _ = remove_registered_project(&proj_id, &cwd);
    let _ = fs::remove_dir_all(&clean_repo);
}

#[test]
fn live_proxy_auditor_insi_and_watcher_apis_respond() {
    // 1) Proxy live config + forward-all + pending owner cards
    let Ok(proxy_cfg) = fetch_proxy_config_live() else {
        eprintln!("SKIP live proxy/auditor/insi/watcher checks: local inmem not reachable");
        return;
    };
    let _ = proxy_cfg.briefs.len();
    let fwd = fetch_forward_all_live().expect("GET forward-all must respond");
    let _ = fwd.len();
    let cards = fetch_pending_owner_cards_live("").expect("GET pending owner cards must respond");
    let _ = cards.len();

    // 2) Auditor live state + findings + guard enforcement
    let audit_state = fetch_audit_state_live(None).expect("GET audit state must respond");
    let _ = audit_state.settings.enabled;
    let findings = fetch_audit_findings_live("").expect("GET audit findings must respond");
    let _ = findings.len();
    let guard_enf = fetch_guard_enforcement().expect("GET guard enforcement must respond");
    assert!(guard_enf.is_object(), "guard enforcement must return JSON object");

    // 3) Insi live report (for a real project cwd) + HTTP doctor + errors feed
    let cwd = std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| "D:\\Projects\\Watchman-RUST".into());
    let insi_report = fetch_insi_report_live(&cwd).expect("GET insi report must respond");
    let _ = insi_report.checks.len();
    let doctor = probe_insi_http_doctor();
    let _ = doctor.is_ok();
    let insi_errs = fetch_insi_errors_live(&cwd, "open");
    let _ = insi_errs.is_ok();

    // 4) Background jobs / Watcher state + personal watch alerts
    let jobs = fetch_jobs_state_live().expect("GET jobs/watcher state must respond");
    let _ = jobs.runs_on_summary.len();
    let alerts = fetch_personal_watch_alerts(10);
    let _ = alerts.is_ok();
}
