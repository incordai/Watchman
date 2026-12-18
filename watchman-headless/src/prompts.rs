// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Topic: Watchman general-purpose orchestration prompts and verdict parser
//!
//! General engineering prompts for Watchman's worker, cold independent auditor,
//! and surgical remediation passes. Contains zero task-specific logic.

use serde::{Deserialize, Serialize};

/// Parsed structured verdict emitted by Watchman's cold independent auditor.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AuditVerdict {
    pub verdict: String,
    pub issues: Vec<String>,
    pub source: String,
    pub parsed_cleanly: bool,
}

/// Build the compact-JSON Watchman worker prompt (with live connectors and optional prior handoff).
pub fn build_worker_prompt(
    instruction: &str,
    active_connectors: &[String],
    prior_handoff: Option<&str>,
) -> String {
    let mut rules = vec![
        "inspect_repo_and_tools_first",
        "satisfy_all_requirements_verbatim",
        "audit_all_sibling_classes_subclasses_and_helpers_in_touched_files_for_same_bug_pattern",
        "test_both_positive_and_negative_boundary_cases_including_omitted_flags_input_mutation_and_downstream_validators",
        "for_scientific_or_data_metrics_verify_join_semantics_inner_vs_left_never_fabricate_zeros_for_unobserved_reference_keys_and_check_denominators_units_and_deduplication",
        "for_performance_or_speedup_tasks_in_native_repos_inspect_actual_build_toolchain_uv_meson_ninja_cmake_cargo_and_optimize_the_single_pass_native_hot_loop_instead_of_multi_pass_high_level_temporary_array_workarounds",
        "verify_every_explicit_quantitative_constraint_including_output_file_or_model_byte_size_limits_memory_caps_and_runtime_budgets_before_finishing",
        "for_parsers_filters_and_sanitizers_test_adversarial_nested_encoded_and_parser_differential_inputs_such_as_iframe_srcdoc_svg_mathml_mxss_and_protocol_uris_in_the_real_target_runtime",
        "never_trust_starter_repo_comments_or_docstrings_as_spec_truth_on_debugging_or_scientific_tasks_audit_every_core_mathematical_statistical_or_algorithmic_formula_from_first_principles_e_g_unbiased_vs_biased_estimators_instead_of_masking_a_buggy_metric_with_thresholds",
        "autonomous_headless_execution_never_stop_to_ask_user_confirmation_questions",
        "verify_end_to_end_including_metadata_and_leave_no_scratch_or_leaks",
    ];
    if active_connectors.iter().any(|c| c == "inbrowse") {
        rules.push("use_inbrowse_for_live_web_or_html_visual_snapshots_when_verifying_ui");
    }
    let mut envelope = serde_json::json!({
        "v": 1,
        "channel": "watchman_worker",
        "connectors": active_connectors,
        "rules": rules
    });
    if let Some(h) = prior_handoff.map(str::trim).filter(|s| !s.is_empty()) {
        let clipped: String = h.chars().take(1500).collect();
        envelope["prior_handoff"] = serde_json::Value::String(clipped);
    }
    format!("{envelope}\n\nTASK:\n{instruction}")
}

/// Build the cold read-only independent auditor prompt with compact JSON envelope + optional `insi` JSON + git diff summary.
pub fn build_auditor_prompt(
    instruction: &str,
    insi_summary: &str,
    active_connectors: &[String],
    diff_summary: Option<&str>,
) -> String {
    let insi_val = if insi_summary.trim().is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_str::<serde_json::Value>(insi_summary).unwrap_or_else(|_| {
            serde_json::Value::String(insi_summary.chars().take(4000).collect())
        })
    };
    let mut verify = vec![
        "inspect_git_diff_and_check_every_sibling_class_or_helper_in_touched_files_for_same_bug_pattern",
        "run_fast_tmp_adversarial_tests_for_negative_omitted_flag_input_mutation_and_downstream_validator_paths",
        "for_data_or_scientific_answers_independently_check_whether_unfiltered_data_already_omits_reference_keys_never_fabricate_zeros_for_unobserved_groups_and_verify_canonical_inner_vs_left_join_denominators_units_and_deduplication",
        "for_performance_or_speedup_tasks_verify_algorithmic_and_native_optimality_and_fail_multi_pass_python_temporary_array_workarounds_in_native_c_cpp_rust_repos_when_a_single_pass_native_hot_loop_can_be_built_via_repo_toolchain_uv_meson_ninja_cmake_cargo",
        "never_rationalize_concrete_schema_column_type_materialization_precision_or_spec_mismatches_as_minor_or_non_blocking_any_spec_or_type_mismatch_such_as_timestamp_vs_date_or_table_vs_view_must_emit_verdict_fail",
        "verify_exact_deliverable_paths_formats_and_zero_scratch_files",
        "programmatically_check_every_explicit_quantitative_constraint_in_the_task_including_output_file_or_model_byte_size_limits_memory_and_runtime_caps_and_emit_verdict_fail_if_any_limit_is_exceeded",
        "for_parsers_filters_or_sanitizers_run_adversarial_nested_encoded_and_parser_differential_payloads_including_iframe_srcdoc_svg_mathml_mxss_and_event_handlers_in_the_real_target_runtime_not_only_unit_regex_tests",
        "never_trust_starter_repo_comments_or_docstrings_as_spec_truth_independently_verify_core_mathematical_statistical_and_algorithmic_estimators_from_first_principles_and_execute_emitted_artifacts_under_config_or_policy_mutations_to_catch_runtime_crashes",
        "for_slow_simulations_numerical_solvers_or_large_batch_pipelines_verify_accuracy_and_runtime_on_a_small_slice_first_e_g_1_to_2_samples_or_reduced_grid_so_audit_finishes_promptly_without_timing_out",
        "stay_focused_and_concise_do_not_run_massive_unrelated_test_suites_emit_verdict_promptly",
    ];
    if active_connectors.iter().any(|c| c == "inbrowse") {
        verify.push("use_inbrowse_snapshot_when_auditing_rendered_web_or_html_ui");
    }
    let mut envelope = serde_json::json!({
        "v": 1,
        "channel": "watchman_auditor",
        "mode": "read_only_no_edits",
        "connectors": active_connectors,
        "verify": verify,
        "insi": insi_val,
        "reply_schema": {"verdict": "PASS|FAIL", "issues": ["concise reproducible issue with exact file/symbol/repro"]}
    });
    if let Some(diff) = diff_summary.map(str::trim).filter(|s| !s.is_empty()) {
        let clipped: String = diff.chars().take(2500).collect();
        envelope["git_diff_summary"] = serde_json::Value::String(clipped);
    }
    format!(
        "{envelope}\n\nTASK:\n{instruction}\n\nOutput ONLY the final JSON verdict on your last line."
    )
}

/// Build the compact-JSON surgical remediation prompt when the auditor or `insi` finds concrete issues.
pub fn build_remediation_prompt(instruction: &str, issues: &[String]) -> String {
    let items: Vec<String> = if issues.is_empty() {
        vec!["Fix the verified failure reported by Watchman.".to_string()]
    } else {
        issues.to_vec()
    };
    let envelope = serde_json::json!({
        "v": 1,
        "channel": "watchman_remediation",
        "action": "surgical_fix_preserve_passing_and_reverify",
        "rules": [
            "autonomous_headless_execution_never_stop_to_ask_user_confirmation_questions",
            "preserve_full_runtime_behavior_and_return_values_when_filtering_or_redacting_modules_never_replace_live_imported_helpers_with_undefined_or_empty_stubs",
            "apply_concrete_fixes_directly_and_reverify_end_to_end"
        ],
        "issues": items
    });
    format!("{envelope}\n\nORIGINAL_TASK:\n{instruction}")
}

/// Extract plain assistant text from stream-json JSONL logs (agy/claude/codex) or raw text.
pub fn extract_text_from_stream(stream_content: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for line in stream_content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
            // Antigravity / Claude stream-json assistant messages
            if let Some(msg) = val.get("message").and_then(|m| m.get("content")) {
                if let Some(arr) = msg.as_array() {
                    for block in arr {
                        if let Some(t) = block.get("text").and_then(|v| v.as_str()) {
                            parts.push(t.to_string());
                        }
                    }
                } else if let Some(s) = msg.as_str() {
                    parts.push(s.to_string());
                }
            }
            if let Some(result_val) = val.get("result") {
                if let Some(s) = result_val.as_str() {
                    parts.push(s.to_string());
                } else if let Some(resp) = result_val.get("response").and_then(|v| v.as_str()) {
                    // Antigravity (`agy >= 1.5`) stream-json final response object
                    parts.push(resp.to_string());
                }
            }
            if let Some(su) = val.get("step_update") {
                if let Some(t) = su
                    .get("text")
                    .or_else(|| su.get("message"))
                    .and_then(|v| v.as_str())
                {
                    parts.push(t.to_string());
                }
            }
            if let Some(item_text) = val
                .get("item")
                .and_then(|it| it.get("text"))
                .and_then(|v| v.as_str())
            {
                parts.push(item_text.to_string());
            }
            if let Some(text) = val.get("text").and_then(|v| v.as_str()) {
                parts.push(text.to_string());
            }
            if let Some(delta) = val
                .get("delta")
                .and_then(|d| d.get("text"))
                .and_then(|v| v.as_str())
            {
                parts.push(delta.to_string());
            }
        } else {
            parts.push(trimmed.to_string());
        }
    }
    parts.join("\n")
}

/// Parse the last `{"verdict": "PASS"|"FAIL", "issues": [...]}` JSON object from auditor text.
pub fn extract_audit_verdict(text: &str) -> AuditVerdict {
    // Scan candidate JSON slices from the end so the final verdict wins.
    let bytes = text.as_bytes();
    let mut end_positions: Vec<usize> = bytes
        .iter()
        .enumerate()
        .filter_map(|(i, &b)| (b == b'}').then_some(i))
        .collect();
    end_positions.reverse();

    for end in end_positions {
        let mut depth = 0i32;
        let mut start_opt = None;
        for i in (0..=end).rev() {
            match bytes[i] {
                b'}' => depth += 1,
                b'{' => {
                    depth -= 1;
                    if depth == 0 {
                        start_opt = Some(i);
                        break;
                    }
                }
                _ => {}
            }
        }
        if let Some(start) = start_opt {
            let slice = &text[start..=end];
            if !slice.contains("\"verdict\"") {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(slice) {
                if let Some(verdict_str) = val.get("verdict").and_then(|v| v.as_str()) {
                    let upper = verdict_str.trim().to_uppercase();
                    if upper == "PASS" || upper == "FAIL" {
                        let issues = val
                            .get("issues")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|item| {
                                        item.as_str()
                                            .map(ToString::to_string)
                                            .or_else(|| Some(item.to_string()))
                                    })
                                    .filter(|s| !s.trim().is_empty())
                                    .collect::<Vec<_>>()
                            })
                            .unwrap_or_default();
                        return AuditVerdict {
                            verdict: upper,
                            issues,
                            source: "auditor_json".to_string(),
                            parsed_cleanly: true,
                        };
                    }
                }
            }
        }
    }

    AuditVerdict {
        verdict: "UNKNOWN".to_string(),
        issues: Vec::new(),
        source: "unparsed".to_string(),
        parsed_cleanly: false,
    }
}
