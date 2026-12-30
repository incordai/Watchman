//! Unit tests for orchestrator efficiency: output trimming, context checkpointing, host capability
//! manifests, zero-LLM pre-review filtering, and adaptive model/effort escalation.
//! Topic: tests

use super::orch_efficiency::*;

/// Verifies verbose cargo/test logs compress cleanly while preserving error and summary lines.
/// Topic: tests
#[test]
fn trims_noisy_worker_output_while_keeping_errors_and_summary() {
    let mut raw = String::new();
    for i in 0..120 {
        raw.push_str(&format!("   Compiling crate_{i} v0.1.0\n"));
    }
    raw.push_str("error[E0308]: mismatched types in src/lib.rs:42\n");
    raw.push_str("test result: FAILED. 14 passed; 1 failed; 0 ignored\n");
    let trimmed = trim_worker_shell_output(&raw, 20);
    assert!(
        trimmed.lines().count() <= 24,
        "trimmed too long: {}",
        trimmed.lines().count()
    );
    assert!(trimmed.contains("error[E0308]: mismatched types"));
    assert!(trimmed.contains("test result: FAILED"));
}

/// Verifies worker context checkpoint triggers at 120K or 3x estimate (with 90K floor)
/// and produces a bounded <2K handoff prompt.
/// Topic: tests
#[test]
fn worker_checkpoint_triggers_at_cap_and_bounds_handoff_size() {
    assert!(!should_checkpoint_worker_context(45_000, 50_000));
    assert!(!should_checkpoint_worker_context(85_000, 20_000));
    assert!(should_checkpoint_worker_context(95_000, 20_000));
    assert!(should_checkpoint_worker_context(125_000, 100_000));

    let big_summary = "log line\n".repeat(500);
    let prompt = build_worker_checkpoint_handoff_prompt(
        "Finish M8 native control-flow",
        ".",
        "cargo test --workspace --locked",
        &big_summary,
    );
    assert!(prompt.chars().count() <= WORKER_CHECKPOINT_MAX_CHARS);
    assert!(prompt.contains("Finish M8 native control-flow"));
    assert!(prompt.contains("inmem trim"));
}

/// Verifies host capability manifest formatting and Linux-on-Windows mismatch classification.
/// Topic: tests
#[test]
fn host_capability_manifest_and_mismatch_detection_work() {
    let m = HostCapabilityManifest {
        os: "windows".into(),
        arch: "x86_64".into(),
        wsl_in_sandbox: false,
        docker_in_sandbox: false,
        shared_tools_dir: Some(r"D:\Projects\niyam\.incord\temp\tools".into()),
        detected_toolchains: vec!["lean=C:\\lean.exe".into()],
    };
    let block = format_host_capabilities_block(&m);
    assert!(block.contains("windows-x86_64"));
    assert!(block.contains("SKIP_HOST_CAPABILITY"));

    assert!(is_host_capability_mismatch_issue(
        "11 tests failed with E_TARGET: tiny backend requires Linux x86-64 because Windows sandbox blocks wsl (E_ACCESSDENIED)"
    ));
    assert!(!is_host_capability_mismatch_issue(
        "unit test foo_bar panicked: assertion left == right failed"
    ));
}

/// Verifies the zero-LLM pre-review gate classifies clean completions, host-only skips,
/// deterministic attempt-1 nudges, and genuine escalations accurately.
/// Topic: tests
#[test]
fn pre_review_gate_filters_before_waking_lead() {
    assert_eq!(
        classify_worker_pre_review(
            "Done.\nReal test: cargo test --locked (18 passed)\nRemaining issues: none",
            0,
            0
        ),
        PreReviewVerdict::ReadyForLeadAccept {
            host_capability_only: false
        }
    );
    assert_eq!(
        classify_worker_pre_review(
            "Done.\nReal test: cargo test\nRemaining issues:\n- 11 tests failed with E_TARGET: only Linux x86-64 is supported (wsl E_ACCESSDENIED)",
            0,
            0
        ),
        PreReviewVerdict::ReadyForLeadAccept {
            host_capability_only: true
        }
    );
    assert!(matches!(
        classify_worker_pre_review("Done, everything looks good.", 0, 0),
        PreReviewVerdict::AutoNudgeWorker(_)
    ));
    assert!(matches!(
        classify_worker_pre_review("Done, everything looks good.", 0, 1),
        PreReviewVerdict::EscalateToLead(_)
    ));
    assert!(matches!(
        classify_worker_pre_review(
            "Real test: cargo test\nRemaining issues: borrow checker rejects lifetime in ir.rs",
            0,
            0
        ),
        PreReviewVerdict::EscalateToLead(_)
    ));
}

/// Verifies adaptive model/effort tiering starts routine/docs tasks cheaply and escalates on retry.
/// Topic: tests
#[test]
fn adaptive_worker_tier_starts_fast_for_routine_and_escalates_on_retry() {
    let first = select_adaptive_worker_tier(
        "Verify handover and update docs",
        &["docs/ROADMAP.md".into()],
        1,
        "gemini-4-neon",
        "high",
    );
    assert_eq!(first.model, "gemini-helium");
    assert_eq!(first.effort, "medium");
    assert!(!first.escalated);

    let retry = select_adaptive_worker_tier(
        "Verify handover and update docs",
        &["docs/ROADMAP.md".into()],
        2,
        "gemini-4-neon",
        "high",
    );
    assert_eq!(retry.model, "gemini-4-neon");
    assert_eq!(retry.effort, "high");
    assert!(retry.escalated);

    let core = select_adaptive_worker_tier(
        "Complete M1 canonical typed IR and lowering",
        &["crates/niyam-ir/src/lib.rs".into()],
        1,
        "gemini-4-neon",
        "high",
    );
    assert_eq!(core.model, "gemini-4-neon");
    assert_eq!(core.effort, "high");
}

/// Verifies the compact orchestration resume state block summarizes accepted and failed tasks
/// cleanly so a resumed Lead starts immediately without re-reading the repository.
/// Topic: tests
#[test]
fn orch_resume_context_block_summarizes_accepted_and_failed_tasks() {
    let snap = super::orchestrator::OrchRunSnapshot {
        run_id: "01MB1P0KPCWFWVF30Q60AV4FN2".into(),
        status: "active".into(),
        rev: 1141,
        awaiting_lead_prompt: Some("Retry Task 5 on its retained worktree.".into()),
        tasks: vec![
            super::orchestrator::OrchTaskSnapshot {
                task_id: "t1".into(),
                title: "Align shared contracts".into(),
                status: "completed".into(),
                harness: "antigravity".into(),
                model: "gemini-helium".into(),
                session_id: "s1".into(),
                accepted: true,
                ..Default::default()
            },
            super::orchestrator::OrchTaskSnapshot {
                task_id: "t5".into(),
                title: "Verify combined gates".into(),
                status: "failed".into(),
                harness: "antigravity".into(),
                model: "gemini-helium".into(),
                session_id: "s5".into(),
                accepted: false,
                error: Some("subscriber fell behind updates".into()),
                ..Default::default()
            },
        ],
        ..Default::default()
    };
    let block = build_orch_resume_context_block(&snap);
    assert!(block.contains("accepted=1/2"));
    assert!(block.contains("[accepted] t1"));
    assert!(block.contains("[failed] t5"));
    assert!(block.contains("subscriber fell behind updates"));
    assert!(block.contains("do NOT re-read already-accepted files"));
}
