//! End-to-End Hard-Block & API Verification Suite for BOTH New Projects and Existing (Old) Projects.
//!
//! Verifies every mandatory Watchman + Inmem invariant:
//! 1. Hard stop when `cwd` is empty or missing on disk (ZERO fallback to Watchman-RUST or default place).
//! 2. `orch_folder_kind` classifies empty & docs-only folders as `"new"` and source folders as `"existing"`.
//! 3. New-project gate & Watchman tools prompts enforce visual design kit, latest library research &
//!    licence check, all required docs + `.incord/layout.toml` + `.incord/watch.toml`, benchmark Go-card
//!    delegation (never solo coding), multi-viewport Watchman Browser testing, `email.new`/`email.wait`
//!    auth verification, Insi audit, and commit gate.
//! 4. Design visual directive parser (`swatches:`, `dark:`, `palette:`, `css:`, `preview:`,
//!    `gallery: backgrounds`, CSS named colors).
//! 5. Orchestrator wire schemas (`OrchProposedTask` camelCase `dependsOn`/`modelSettings`/`acceptance`/`rules`,
//!    `OrchChoice` `nearLimit`, `build_orch_roles_settings_v2` `reasoningEffort` for Codex, `guided_repo_fix`
//!    never solo-coding, engine stop-hook detection).
//! 6. Live local `inmem` API verification against BOTH a real temporary NEW project folder and a real
//!    temporary OLD (existing code) project folder (register, setup observe, roadmap status/turn_end,
//!    design palette, design backgrounds, orch model benchmarks, plan context, and full cleanup).

use std::collections::BTreeMap;
use std::fs;

use serde_json::json;
use watchman_engine::{
    HarnessTurnRequest, OrchChoice, OrchRoleChoice, build_guided_repo_fix_prompt,
    build_orch_roles_settings_v2, fetch_design_backgrounds, fetch_design_palette,
    fetch_orch_model_ratings, fetch_project_roadmap, fetch_project_roadmap_turn_end,
    new_project_docs_gate_instructions, observe_project_setup, orch_folder_kind,
    orch_harness_has_engine_stop_hook, orch_plan_context, parse_option_visual_with_label,
    register_project_folder, remove_registered_project, run_harness_turn,
    watchman_tools_instructions,
};
use watchman_engine::agents::orchestrator::parse_orch_proposed_task;

fn make_temp_dir(tag: &str) -> std::path::PathBuf {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let p = std::env::temp_dir().join(format!("watchman-gate-e2e-{tag}-{ts}"));
    fs::create_dir_all(&p).expect("create temp test folder");
    p
}

#[test]
fn hard_block_refuses_running_harness_without_valid_project_folder() {
    let req_empty = HarnessTurnRequest {
        session_id: "gate-test-empty".into(),
        agent: "antigravity".into(),
        model: "gemini-4-neon".into(),
        effort: None,
        account_id: String::new(),
        cwd: String::new(),
        prompt: "Build a game".into(),
        memory_block: None,
        proxy_level: 0,
        planning: false,
        provider_session_id: None,
        skip_memory_record: true,
    };
    let err = run_harness_turn(&req_empty, |_| {}).expect_err("must hard-block empty cwd");
    assert!(
        err.to_ascii_lowercase().contains("project folder")
            || err.to_ascii_lowercase().contains("cli"),
        "unexpected error for empty cwd: {err}"
    );

    let missing_path = std::env::temp_dir()
        .join("watchman-definitely-nonexistent-project-dir-999999")
        .to_string_lossy()
        .to_string();
    let req_missing = HarnessTurnRequest {
        cwd: missing_path,
        ..req_empty
    };
    let err2 = run_harness_turn(&req_missing, |_| {}).expect_err("must hard-block missing cwd");
    assert!(
        err2.to_ascii_lowercase().contains("project folder")
            || err2.to_ascii_lowercase().contains("cli"),
        "unexpected error for missing cwd: {err2}"
    );
}

#[test]
fn folder_kind_distinguishes_new_project_with_docs_from_old_existing_project() {
    // 1) Brand-new empty folder -> "new"
    let new_dir = make_temp_dir("new-proj");
    assert_eq!(orch_folder_kind(&new_dir.to_string_lossy()), "new");

    // 2) New project after Turn 1 writes docs/PRD.md & .incord/ -> STILL "new"!
    fs::create_dir_all(new_dir.join("docs")).unwrap();
    fs::create_dir_all(new_dir.join(".incord")).unwrap();
    fs::write(new_dir.join("docs").join("PRD.md"), "# PRD\n## Index\n").unwrap();
    fs::write(new_dir.join("README.md"), "# New Project\n").unwrap();
    assert_eq!(
        orch_folder_kind(&new_dir.to_string_lossy()),
        "new",
        "writing docs/PRD.md MUST NOT prematurely exit new-project setup gate"
    );

    // 3) Old/existing project with real source code -> "existing"
    let old_dir = make_temp_dir("old-proj");
    fs::create_dir_all(old_dir.join("src")).unwrap();
    fs::write(old_dir.join("src").join("main.rs"), "fn main() {}\n").unwrap();
    assert_eq!(orch_folder_kind(&old_dir.to_string_lossy()), "existing");

    let _ = fs::remove_dir_all(&new_dir);
    let _ = fs::remove_dir_all(&old_dir);
}

#[test]
fn gate_and_tools_prompts_enforce_design_research_browser_email_insi_and_go_card() {
    let gate = new_project_docs_gate_instructions();
    for needle in [
        "NEVER WRITE APPLICATION OR GAME CODE YOURSELF",
        "inmem design brief --write",
        "inmem design palettes",
        "inmem design palette",
        "inmem design styles",
        "inmem design backgrounds",
        "gallery: backgrounds",
        "inmem design lint",
        "inmem design checklist",
        "research",
        "CURRENT LATEST stable version",
        "docs/ASSUMPTIONS.md",
        "docs/PRD.md",
        "docs/DESIGN.md",
        "docs/ROADMAP.md",
        "inmem layout ask",
        ".incord/watch.toml",
        "orchestration.propose",
        "Watchman Browser",
        "phone/tablet/desktop",
        "click EVERY button",
        "email.new",
        "email.wait",
        "Insi auditor",
        "commit gate",
    ] {
        assert!(
            gate.contains(needle),
            "new_project_docs_gate_instructions missing mandatory clause: {needle}"
        );
    }

    let tools = watchman_tools_instructions("watchman-cli", "antigravity");
    for needle in [
        "terminal.open",
        "browser.look",
        "browser.click",
        "phone, tablet, desktop",
        "email.new",
        "email.wait",
        "Insi auditor",
        "commit gate",
        "orchestration.propose",
    ] {
        assert!(
            tools.contains(needle),
            "watchman_tools_instructions missing mandatory verification clause: {needle}"
        );
    }

    let fix_prompt = build_guided_repo_fix_prompt("Build pool game", "untracked temp file");
    assert!(
        fix_prompt.contains("orchestration.propose"),
        "guided repo fix must stop and propose Go card instead of coding solo"
    );
    assert!(!fix_prompt.contains("Immediately continue with the owner's request below"));
}

#[test]
fn design_visuals_and_orchestrator_wire_schemas_match_inmem_1_to_1() {
    // Design visuals: swatches, dark, palette, css gradient stops, preview, gallery, named color
    let styled = parse_option_visual_with_label(
        "Liquid Glass",
        "Modern glass\ncss: radial-gradient(#0f172a, #38bdf8)\npreview: D:/tmp/hero.png\ntag: Style",
    );
    assert_eq!(styled.swatches, vec!["#0f172a", "#38bdf8"]);
    assert_eq!(styled.preview_path.as_deref(), Some("D:/tmp/hero.png"));
    assert_eq!(styled.tag.as_deref(), Some("Style"));

    let bg = parse_option_visual_with_label("Pick the backgrounds", "Shaded themes\ngallery: backgrounds");
    assert!(bg.gallery_backgrounds);

    let named = parse_option_visual_with_label("Crimson", "Bold accent");
    assert_eq!(named.swatches, vec!["#dc143c"]);

    // Orchestrator task PATCH schema preserves camelCase dependsOn, modelSettings, acceptance, rules
    let raw_task = json!({
        "id": "m1-t1",
        "title": "Build game physics",
        "prompt": "Implement 8-ball physics",
        "harness": "codex",
        "model": "gpt-5.6",
        "files": ["src/physics.ts"],
        "dependsOn": ["m1-t0"],
        "modelSettings": { "reasoningEffort": "high" },
        "acceptance": ["collisions conserve momentum"],
        "rules": ["zero magic numbers"]
    });
    let parsed = parse_orch_proposed_task(&raw_task);
    let serialized = serde_json::to_value(&parsed).unwrap();
    assert_eq!(serialized["dependsOn"], json!(["m1-t0"]));
    assert!(serialized.get("depends_on").is_none());
    assert_eq!(serialized["modelSettings"]["reasoningEffort"], "high");
    assert_eq!(serialized["acceptance"], json!(["collisions conserve momentum"]));
    assert_eq!(serialized["rules"], json!(["zero magic numbers"]));

    // Benchmark choice nearLimit routing
    let near = OrchChoice {
        harness: "claude".into(),
        model: "claude-opus-4-6".into(),
        name: Some("Claude Opus 4.6".into()),
        near_limit: true,
    };
    assert_eq!(near.to_wire_json()["nearLimit"], json!(true));

    // Role effort key: Codex -> reasoningEffort, Claude -> effort
    let mut roles = BTreeMap::new();
    roles.insert(
        "claude:builder".into(),
        OrchRoleChoice {
            harness: "codex".into(),
            model: "gpt-5.6".into(),
            effort: "high".into(),
            account_id: String::new(),
        },
    );
    roles.insert(
        "claude:reader".into(),
        OrchRoleChoice {
            harness: "claude".into(),
            model: "claude-sonnet-4-6".into(),
            effort: "medium".into(),
            account_id: String::new(),
        },
    );
    let built = build_orch_roles_settings_v2(&roles, "claude").unwrap();
    assert_eq!(built["builder"]["modelSettings"]["reasoningEffort"], "high");
    assert_eq!(built["reader"]["modelSettings"]["effort"], "medium");

    // Engine stop-hook harness detection
    assert!(orch_harness_has_engine_stop_hook("claude"));
    assert!(orch_harness_has_engine_stop_hook("codex"));
    assert!(orch_harness_has_engine_stop_hook("agy"));
    assert!(!orch_harness_has_engine_stop_hook("grok"));
    assert!(!orch_harness_has_engine_stop_hook("copilot"));
}

#[test]
fn live_inmem_api_smoke_for_new_and_old_project_flows() {
    // Only execute live HTTP checks when local inmem is up (keeps offline CI deterministic).
    let Ok(pal) = fetch_design_palette("calm") else {
        eprintln!("SKIP live inmem API checks: local inmem not reachable");
        return;
    };
    assert!(
        pal.get("swatches").is_some() || pal.get("card").is_some(),
        "GET /v1/design/palette?seed=calm returned unexpected payload: {pal}"
    );

    let bgs = fetch_design_backgrounds().expect("GET /v1/design/backgrounds must succeed");
    assert!(
        bgs.get("backgrounds")
            .and_then(|v| v.as_array())
            .is_some_and(|a| !a.is_empty()),
        "GET /v1/design/backgrounds returned empty list"
    );

    let ratings = fetch_orch_model_ratings();
    assert!(
        !ratings.rows.is_empty(),
        "GET /v1/orch/models benchmark catalog must return rated models"
    );

    // Mutating `POST /v1/memory/registry/projects` tests must NOT run against the owner's live
    // `inmem` daemon during automated `cargo test` / watch runs (otherwise temporary `e2e-*`
    // projects appear in the user's live Watchman Project Rail). Opt in explicitly via
    // `WATCHMAN_LIVE_MUTATING_E2E=1`.
    if std::env::var("WATCHMAN_LIVE_MUTATING_E2E").as_deref() != Ok("1") {
        return;
    }

    struct CleanupGuard {
        id: String,
        cwd: String,
        dir: std::path::PathBuf,
    }
    impl Drop for CleanupGuard {
        fn drop(&mut self) {
            if !self.id.is_empty() {
                let _ = remove_registered_project(&self.id, &self.cwd);
            }
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);

    // 1) Live NEW project lifecycle against inmem
    let new_dir = make_temp_dir("live-new");
    let new_cwd = new_dir.to_string_lossy().to_string();
    let new_name = format!("e2e-new-proj-{nonce}");
    let reg_new = register_project_folder(&new_cwd, Some(&new_name))
        .expect("POST /v1/memory/registry/projects (new)");
    let new_id = reg_new
        .get("project")
        .and_then(|p| p.get("id"))
        .or_else(|| reg_new.get("id"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let _new_guard = CleanupGuard {
        id: new_id,
        cwd: new_cwd.clone(),
        dir: new_dir,
    };

    let setup_obs = observe_project_setup(&new_cwd, false)
        .expect("POST /v1/memory/project/setup (new project observe)");
    assert!(
        setup_obs.is_object(),
        "setup observe must return JSON object: {setup_obs}"
    );

    let rm_status = fetch_project_roadmap(&new_cwd, "status", None)
        .expect("POST /v1/memory/project/roadmap (new status)");
    assert!(
        !rm_status
            .get("setupDone")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        "brand-new project must NOT report setupDone=true before docs & layout exist"
    );

    let rm_end = fetch_project_roadmap_turn_end(&new_cwd, Some("e2e-new-s1"), "Asked questions", false)
        .expect("POST /v1/memory/project/roadmap (new turn_end)");
    assert!(rm_end.is_object(), "roadmap turn_end must return JSON object");

    // 2) Live OLD (existing source code) project lifecycle against inmem
    let old_dir = make_temp_dir("live-old");
    fs::create_dir_all(old_dir.join("src")).unwrap();
    fs::write(old_dir.join("src").join("index.ts"), "export const ok = true;\n").unwrap();
    let old_cwd = old_dir.to_string_lossy().to_string();
    let old_name = format!("e2e-old-proj-{nonce}");
    let reg_old = register_project_folder(&old_cwd, Some(&old_name))
        .expect("POST /v1/memory/registry/projects (old)");
    let old_id = reg_old
        .get("project")
        .and_then(|p| p.get("id"))
        .or_else(|| reg_old.get("id"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let _old_guard = CleanupGuard {
        id: old_id,
        cwd: old_cwd.clone(),
        dir: old_dir,
    };

    let ctx = orch_plan_context(&old_cwd, "Add user dashboard")
        .expect("POST /v1/orch/plan/context (old project)");
    assert!(ctx.len() < 200_000);
}

#[test]
fn mailpit_email_new_and_wait_wired_to_agent_tools() {
    assert!(watchman_engine::is_agent_tool_action("email.new"));
    assert!(watchman_engine::is_agent_tool_action("email.wait"));
    // If Mailpit is already running locally, verify `email.new` returns a live SMTP inbox
    // and `email.wait` honors `timeout_s: 1` cleanly without panicking.
    if watchman_engine::mailpit_health() {
        let ctx = watchman_engine::AppToolContext {
            session_id: "e2e-mail".into(),
            cwd: std::env::temp_dir().to_string_lossy().to_string(),
        };
        let created = watchman_engine::dispatch_app_tool_action(
            &ctx,
            "email.new",
            json!({ "via": "local" }),
        )
        .expect("email.new local Mailpit must succeed when Mailpit is healthy");
        let addr = created["address"].as_str().unwrap_or("");
        assert!(addr.ends_with("@local.test"), "unexpected Mailpit address: {created}");
        assert!(
            created["smtp"].as_str().is_some_and(|s| s.contains(':')),
            "email.new must return smtp address: {created}"
        );
        let waited = watchman_engine::dispatch_app_tool_action(
            &ctx,
            "email.wait",
            json!({ "to": addr, "timeout_s": 1 }),
        )
        .expect("email.wait must poll cleanly");
        assert_eq!(waited["found"], json!(false));
    }
}
