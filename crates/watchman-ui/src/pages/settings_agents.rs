//! Exact 1:1 port of `D:\Projects\watchman\src\features\settings\ui\AgentsSettings.tsx`
//! and ALL 7 of its sub-components across ALL 8 exact tabs:
//! 1. `Sessions` — Heartbeat (Session check-in, Activity stall timeout, Auto-extend step, Stall retries, Fallback model), Live Memory (Agents running now, Machine free memory), Prompt cache, Roadmap continuation & Question popups
//! 2. `Limits` — Exact 7 stepped Incode token & context ceilings (`AgentTokenLimitsSettings.tsx`)
//! 3. `Helpers` — Sub-agents at once (`GET/POST /memory/settings/subagents`), per-CLI Subagents (`SubagentSettings.tsx`), per-CLI Side questions `/btw` (`BtwSettings.tsx`)
//! 4. `Models` — Live `ModelTableSettings.tsx` (`GET/POST /orch/models`, `POST /orch/models/refresh`, Company filter, GPU Price & Benchmark charts, inline Correct / Use the sources')
//! 5. `Background` — Live `AgentModelsSettings.tsx` (per-CLI tabs: Background jobs, Titles & prompt reader, Auditor & Insi, Proxy via `/memory/settings/agent-models`)
//! 6. `Orchestrator` — `OrchestratorRolesSettings.tsx` (Lead switcher + Planner/Builder/Reader role pickers), `SandboxSetting`, `NewAgentSetting`, live Orchestrator runs
//! 7. `Identity` — `WorkloadIdentitySettings.tsx` (Ed25519 Issuer/JWKS/Auth Server, External IdPs, Mint & Exchange tester, Active Grants + Revoke, WAG Audit Log)
//! 8. `Coverage` — `EveryAgentCoverage` (Tools, Memory per agent, Cache lifetime per provider)

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    CHAT_REPLY_TOKEN_STOPS, CLI_FOLD_PERCENT_STOPS, CONTEXT_WINDOW_STOPS, CacheExpirySetting,
    HEARTBEAT_EXTEND_CHOICES, HEARTBEAT_IDLE_CHOICES, HEARTBEAT_MIN_CHOICES,
    HEARTBEAT_RETRY_CHOICES, KEEP_TOOL_TURNS_STOPS, MAX_STEPS_STOPS, REPLY_TOKEN_STOPS,
    format_bytes, format_cli_fold_stop, format_keep_turns_stop, format_steps_stop,
    format_token_stop,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, dropdown, glass_input,
    segment_button, segmented_tray, settings_group, settings_row, settings_tabs, slider_row,
    toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{AgentsFullTab, WatchmanState};

const AGENT_TABS: [SettingsTabDef; 8] = [
    SettingsTabDef {
        id: "sessions",
        label: "Sessions",
        icon: &ic::BOT,
        description: Some("Heartbeat, live agent memory, prompt cache, and how agents ask questions."),
    },
    SettingsTabDef {
        id: "limits",
        label: "Limits",
        icon: &ic::SLIDERS_HORIZONTAL,
        description: Some("Coding reply limits (Max by default), Chat reply limit (30K), context window, unfolded turns, and tool steps."),
    },
    SettingsTabDef {
        id: "helpers",
        label: "Helpers",
        icon: &ic::USERS,
        description: Some("How many helpers an agent runs at once, and which models sub-agents and /btw side questions use."),
    },
    SettingsTabDef {
        id: "models",
        label: "Models",
        icon: &ic::BRAIN,
        description: Some("Model prices, benchmark index scores, GPU charts, and owner value corrections."),
    },
    SettingsTabDef {
        id: "background",
        label: "Background",
        icon: &ic::ZAP,
        description: Some("Which model each background job uses: titles, prompt reader, auditor & Insi, and proxy."),
    },
    SettingsTabDef {
        id: "orchestrator",
        label: "Orchestrator",
        icon: &ic::GIT_BRANCH,
        description: Some("Lead planner, builder, code reader, Windows sandbox, and new-agent worktrees."),
    },
    SettingsTabDef {
        id: "identity",
        label: "Identity",
        icon: &ic::KEY,
        description: Some("Open-standard Workload Authorization Grants (Ed25519 JWKS, external IdPs, token exchange — free)."),
    },
    SettingsTabDef {
        id: "coverage",
        label: "Coverage",
        icon: &ic::SHIELD,
        description: Some("What each feature works with, and where a provider is not covered."),
    },
];

pub(crate) const MODEL_CLI_TABS: [(&str, &str); 5] = [
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("antigravity", "Antigravity"),
    ("copilot", "GitHub Copilot"),
    ("incode", "Incode"),
];

pub(crate) const MANTHAN_TAB: &str = "manthan";
pub(crate) const LOCAL_TAB: &str = "local";
pub(crate) const MANTHAN_PENDING: &str =
    "Manthan, our own model API router: its models show here once its API is added.";

#[derive(Clone, Debug)]
pub(crate) struct CliTabItem {
    pub id: String,
    pub label: String,
    pub available: bool,
}

/// Exact 1:1 port of `apiSources.ts` `shortHeading`:
/// strips trailing `" API"` or `" CLI"` and verbose parenthetical suffixes so
/// every company tab stays short and crisp on a single line.
pub(crate) fn short_heading(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_paren = trimmed.split(" (").next().unwrap_or(trimmed).trim();
    let lower = without_paren.to_ascii_lowercase();
    let stripped = if lower.ends_with(" api") || lower.ends_with(" cli") {
        without_paren[..without_paren.len() - 4].trim()
    } else {
        without_paren
    };
    if stripped.is_empty() {
        trimmed.to_string()
    } else {
        stripped.to_string()
    }
}

/// Clean short display name for canonical API pool providers (`Google`, `OpenAI`,
/// `OpenRouter`, `Anthropic`, `Z.ai`, `Fal.ai`, `Runware`, `Atlas Cloud`, etc.).
fn canonical_api_short_name(id: &str, raw_name: &str) -> String {
    match id.trim().to_ascii_lowercase().as_str() {
        "gemini" | "google" => "Google".into(),
        "openai" => "OpenAI".into(),
        "openrouter" => "OpenRouter".into(),
        "anthropic" => "Anthropic".into(),
        "zai" => "Z.ai".into(),
        // Short display labels for the newly added free-tier OpenAI-compatible gateways.
        "groq" => "Groq".into(),
        "cerebras" => "Cerebras".into(),
        "kilo" => "Kilo".into(),
        "nvidia" => "NVIDIA".into(),
        "alibaba" | "dashscope" => "Alibaba".into(),
        "fal" => "Fal.ai".into(),
        "runware" => "Runware".into(),
        "atlascloud" => "Atlas Cloud".into(),
        "grok" | "xai" => "Grok".into(),
        "deepseek" => "DeepSeek".into(),
        "manthan" => "Manthan".into(),
        _ => {
            if raw_name.trim().is_empty() {
                id.to_string()
            } else {
                short_heading(raw_name)
            }
        }
    }
}

/// Whether an `api:<id>` source has a saved key in `inmem` (either listed as an active
/// `api: true` agent in `/v1/memory/agents` or has a free/paid key in `/v1/memory/agents/api-pool`).
pub(crate) fn is_api_source_configured(s: &WatchmanState, tab: &str) -> bool {
    let Some(pid) = tab.strip_prefix("api:") else {
        return true;
    };
    if s.engine
        .agents
        .iter()
        .any(|a| (a.is_api || a.name.starts_with("api:")) && a.name.eq_ignore_ascii_case(tab))
    {
        return true;
    }
    if let Some(ref pool) = s.providers.snapshot.api_pool
        && let Some(p) = pool.providers.iter().find(|p| p.id.eq_ignore_ascii_case(pid))
    {
        return p.has_free_key || p.has_paid_key;
    }
    false
}

/// Exact 1:1 port of `CliTabs.tsx` `useInstalledClis(MODEL_CLIS, withApis)` + full API pool:
/// All 5 CLIs (`Claude Code`, `Codex`, `Antigravity`, `GitHub Copilot`, `Incode`),
/// `Local`, every live API source from `/v1/memory/agents` and `/v1/memory/agents/api-pool`
/// (`Google`, `OpenAI`, `OpenRouter`, `Anthropic`, `Z.ai`, `Fal.ai`, `Runware`, `Atlas Cloud`,
/// plus any custom API provider), and `Manthan`.
pub(crate) fn build_cli_tabs(s: &WatchmanState, with_apis: bool) -> Vec<CliTabItem> {
    let mut out: Vec<CliTabItem> = MODEL_CLI_TABS
        .iter()
        .map(|(id, label)| {
            let installed = s
                .engine
                .agents
                .iter()
                .find(|a| WatchmanState::normalize_provider_id(&a.name) == *id)
                .map(|a| a.installed)
                .or_else(|| {
                    s.providers
                        .snapshot
                        .clis
                        .iter()
                        .find(|c| WatchmanState::normalize_provider_id(&c.harness) == *id)
                        .map(|c| c.available)
                })
                .unwrap_or(false);
            let available = installed && s.provider_unavailable_reason(id).is_none();
            CliTabItem {
                id: (*id).into(),
                label: (*label).into(),
                available,
            }
        })
        .collect();

    out.push(CliTabItem {
        id: LOCAL_TAB.into(),
        label: "Local".into(),
        available: s.agent_sec.local_models.online || !s.agent_sec.local_models.slots.is_empty(),
    });

    let mut seen_apis: Vec<String> = Vec::new();
    let mut has_manthan_api = false;

    if with_apis {
        // 1. Live configured API sources returned directly by `GET /v1/memory/agents` (`api: true`).
        for a in &s.engine.agents {
            if !(a.is_api || a.name.starts_with("api:")) {
                continue;
            }
            let pid = a.name.strip_prefix("api:").unwrap_or(&a.name).to_ascii_lowercase();
            if WatchmanState::is_cli_subscription_route(&pid)
                || seen_apis.iter().any(|x| x == &pid)
            {
                continue;
            }
            seen_apis.push(pid.clone());
            if pid == "manthan" || a.label.trim().eq_ignore_ascii_case("manthan") {
                has_manthan_api = true;
            }
            out.push(CliTabItem {
                id: if a.name.starts_with("api:") {
                    a.name.clone()
                } else {
                    format!("api:{pid}")
                },
                label: canonical_api_short_name(&pid, &a.label),
                available: true,
            });
        }

        // 2. All providers from live `GET /v1/memory/agents/api-pool` (configured OR unconfigured,
        //    so Anthropic, Z.ai, OpenRouter, Google, OpenAI, Fal.ai, Runware, Atlas Cloud always
        //    appear with their company SVG brand icons).
        if let Some(ref pool) = s.providers.snapshot.api_pool {
            for p in &pool.providers {
                let pid = p.id.trim().to_ascii_lowercase();
                if pid.is_empty() || seen_apis.iter().any(|x| x == &pid) {
                    continue;
                }
                seen_apis.push(pid.clone());
                if pid == "manthan" || p.name.trim().eq_ignore_ascii_case("manthan") {
                    has_manthan_api = true;
                }
                out.push(CliTabItem {
                    id: format!("api:{}", p.id),
                    label: canonical_api_short_name(&pid, &p.name),
                    available: p.has_free_key || p.has_paid_key,
                });
            }
        }

        // 3. Ensure every canonical API pool provider is visible even before the first HTTP poll
        //    completes or while `inmem` is offline.
        for (pid, raw_label, _) in watchman_engine::API_POOL_PROVIDERS {
            if seen_apis.iter().any(|x| x == pid) {
                continue;
            }
            seen_apis.push((*pid).to_string());
            out.push(CliTabItem {
                id: format!("api:{pid}"),
                label: canonical_api_short_name(pid, raw_label),
                available: false,
            });
        }
    }

    if !has_manthan_api {
        out.push(CliTabItem {
            id: MANTHAN_TAB.into(),
            label: "Manthan".into(),
            available: false,
        });
    }
    out
}

pub(crate) fn cli_tab_title(s: &WatchmanState, tab: &str) -> String {
    if tab == MANTHAN_TAB {
        return "Manthan".into();
    }
    if tab == LOCAL_TAB {
        return "Local".into();
    }
    if let Some(pid) = tab.strip_prefix("api:") {
        if let Some(a) = s
            .engine
            .agents
            .iter()
            .find(|a| a.name.eq_ignore_ascii_case(tab))
        {
            return canonical_api_short_name(pid, &a.label);
        }
        if let Some(ref pool) = s.providers.snapshot.api_pool
            && let Some(p) = pool.providers.iter().find(|p| p.id.eq_ignore_ascii_case(pid))
        {
            return canonical_api_short_name(&p.id, &p.name);
        }
        return canonical_api_short_name(pid, watchman_engine::api_pool_provider_label(pid));
    }
    MODEL_CLI_TABS
        .iter()
        .find(|(k, _)| *k == tab)
        .map(|(_, l)| (*l).to_string())
        .unwrap_or_else(|| tab.to_string())
}

/// Global provider selector row (`settings_row` + company-icon `watchman_kit::dropdown`).
/// Lists every CLI, Local, live `inmem` API provider (`Google`, `OpenAI`, `OpenRouter`,
/// `Anthropic`, `Z.ai`, `Fal.ai`, `Runware`, `Atlas Cloud`, custom `api:*`), and `Manthan`
/// with each company's SVG brand icon — zero horizontal overflow at any window width.
#[allow(clippy::too_many_arguments)]
pub(crate) fn cli_tabs_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    prefix: &'static str,
    label: &'static str,
    description: &'static str,
    tabs: &[CliTabItem],
    shown: &str,
    on_pick: impl Fn(&mut WatchmanState, String) + Clone + 'static,
) -> El {
    let dd_key = format!("{prefix}-dd");
    let open = s.agents_full.open_dd.as_deref() == Some(dd_key.as_str());
    let active_label = cli_tab_title(s, shown);
    let active_icon = ic::resolve_provider(shown);

    let options: Vec<DropdownOption> = tabs
        .iter()
        .map(|item| {
            let badge_txt = if item.id == MANTHAN_TAB {
                "Soon"
            } else if item.id == LOCAL_TAB {
                if item.available { "Local" } else { "Offline" }
            } else if item.id.starts_with("api:") {
                if item.available { "API" } else { "Add key" }
            } else if item.available {
                "CLI"
            } else {
                "Not installed"
            };
            DropdownOption::simple(item.id.clone(), item.label.clone())
                .with_icon(ic::resolve_provider(&item.id))
                .with_badge(badge_txt)
        })
        .collect();

    let dd_key_toggle = dd_key.clone();
    let dd = dropdown(
        dd_key,
        t,
        kit,
        overlays,
        open,
        Placement::BottomEnd,
        268.0,
        Some("Select CLI or API provider"),
        active_label,
        Some(active_icon),
        false,
        Some(description),
        &options,
        shown,
        None,
        move |st: &mut WatchmanState| {
            st.agents_full.open_dd = if st.agents_full.open_dd.as_deref() == Some(dd_key_toggle.as_str()) {
                None
            } else {
                Some(dd_key_toggle.clone())
            };
        },
        |st: &mut WatchmanState| {
            st.agents_full.open_dd = None;
        },
        move |st: &mut WatchmanState, id: String| {
            st.agents_full.open_dd = None;
            on_pick(st, id);
        },
    );

    settings_row(t, label, Some(description), dd)
}

pub(crate) fn not_available_reason(s: &WatchmanState, tab: &str) -> String {
    if tab == LOCAL_TAB {
        return "This machine runs no local model, so none is available here.".into();
    }
    let title = cli_tab_title(s, tab);
    if let Some(reason) = s.provider_unavailable_reason(tab) {
        return format!("{title} is {reason} — configure or sign in under Settings › Providers.");
    }
    format!("{title} is not installed on this machine, so its models are not available.")
}

/// Non-interactive dimmed dropdown pill shown for uninstalled / unsigned-in CLIs (`NOT_AVAILABLE_OPTIONS`).
pub(crate) fn disabled_not_available_dd(t: &WatchmanTheme, key: &str, tooltip: &str) -> El {
    row()
        .key(key.to_string())
        .h(25.0)
        .px(8.0)
        .gap(5.0)
        .center_y()
        .radius(watchman_theme::dim::RADIUS_CHIP)
        .fill(t.content.alpha(0.03))
        .border(t.hair, t.stroke)
        .help(tooltip.to_string())
        .child(
            text("Not available")
                .font(typo::small())
                .color(t.content_faint),
        )
}

/// Exact 1:1 port of `ActiveCliNote.tsx`: tells the owner which active session CLI background jobs follow.
pub(crate) fn active_cli_note_row(s: &WatchmanState, t: &WatchmanTheme, what: &str) -> El {
    let raw_active = if !s.selected_agent.trim().is_empty() {
        Some(s.selected_agent.as_str())
    } else {
        s.engine.active_cli.as_deref()
    };
    let active_norm = raw_active
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(WatchmanState::normalize_provider_id);
    let words = match active_norm.as_deref() {
        Some(id) => {
            let name = cli_tab_title(s, id);
            format!("{what} follows {name}, the last CLI you picked in a session composer, on that CLI's models set here.")
        }
        None => format!("{what} follows the agent you work with until you pick a CLI in a session composer; then it follows that one."),
    };
    let lead_icon = active_norm
        .as_deref()
        .map(ic::resolve_provider)
        .unwrap_or(&ic::BOT);
    watchman_kit::icon_note_row(lead_icon, 13.5, t.accent, words, t.content_muted)
}

pub(crate) const LOCAL_EFFORTS: [(&str, &str); 3] = [
    ("high", "High (more thinking)"),
    ("medium", "Medium (a little thinking)"),
    ("low", "Low (no thinking)"),
];

#[allow(clippy::too_many_arguments)]
pub(crate) fn select_dd(
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    key: &'static str,
    label: String,
    selected_id: &str,
    options: &[DropdownOption],
    open: bool,
    on_select: impl Fn(&mut WatchmanState, String) + Clone + 'static,
) -> El {
    select_dd_with_icon(
        t,
        kit,
        overlays,
        key,
        label,
        None,
        selected_id,
        options,
        open,
        on_select,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn select_dd_with_icon(
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    key: &'static str,
    label: String,
    leading_icon: Option<&'static rune::Icon>,
    selected_id: &str,
    options: &[DropdownOption],
    open: bool,
    on_select: impl Fn(&mut WatchmanState, String) + Clone + 'static,
) -> El {
    dropdown(
        key,
        t,
        kit,
        overlays,
        open,
        Placement::BottomEnd,
        248.0,
        None,
        label,
        leading_icon,
        false,
        None,
        options,
        selected_id,
        None,
        move |st: &mut WatchmanState| {
            st.agents_full.open_dd = if st.agents_full.open_dd.as_deref() == Some(key) {
                None
            } else {
                Some(key.into())
            };
        },
        |st: &mut WatchmanState| {
            st.agents_full.open_dd = None;
        },
        move |st: &mut WatchmanState, v: String| {
            st.agents_full.open_dd = None;
            on_select(st, v);
        },
    )
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tab = s.agents_full.tab;

    let tab_row = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(settings_tabs(
            t,
            "agents-set",
            &AGENT_TABS,
            tab.id(),
            |st: &mut WatchmanState, id| {
                st.agents_full.open_dd = None;
                st.agents_full.tab = AgentsFullTab::from_id(id);
            },
        ))
        .child(button(
            t,
            "orch-refresh",
            "Refresh",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::REFRESH_CW),
            None,
            Some("Refresh heartbeat, subagents, model table, job models, Orchestrator runs, and WAG status"),
            |st: &mut WatchmanState| st.refresh_agents_full(),
        ));

    let body = match tab {
        AgentsFullTab::Sessions => sessions_tab(s, t, kit, overlays),
        AgentsFullTab::Limits => limits_tab(s, t, kit),
        AgentsFullTab::Helpers => helpers_tab(s, t, kit, overlays),
        AgentsFullTab::Models => super::settings_agents_ext::models_tab(s, t, kit),
        AgentsFullTab::Background => super::settings_agents_ext::background_tab(s, t, kit, overlays),
        AgentsFullTab::Orchestrator => super::settings_agents_ext::orchestrator_tab(s, t, kit, overlays),
        AgentsFullTab::Identity => super::settings_agents_ext::identity_tab(s, t, kit, overlays),
        AgentsFullTab::Coverage => coverage_tab(t),
    };

    col()
        .key("settings-agents-page")
        .w_full()
        .gap(14.0)
        .child(tab_row)
        .child(body)
}

fn heartbeat_min_label(mins: u32) -> String {
    if mins == 0 {
        "Off".into()
    } else if mins == 1 {
        "Every 1 minute".into()
    } else {
        format!("Every {mins} minutes")
    }
}

fn seconds_label(secs: u64) -> String {
    if secs < 60 {
        format!("{secs}s")
    } else {
        let m = secs / 60;
        if m == 1 {
            "1 minute".into()
        } else {
            format!("{m} minutes")
        }
    }
}

fn retries_label(r: u32) -> String {
    if r == 0 {
        "0 (no retry)".into()
    } else {
        format!("{r} ({} attempts)", r + 1)
    }
}

/// Renders the Settings › Agents › Sessions panel including heartbeat check-in and wake rate caps.
///
/// Topic: settings agents
fn sessions_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let af = &s.agents_full;
    let hb = &af.hb_timeout;

    // 1. Heartbeat group (all 5 exact rows from `HeartbeatSetting`)
    let checkin_opts: Vec<DropdownOption> = HEARTBEAT_MIN_CHOICES
        .iter()
        .map(|&m| DropdownOption::simple(m.to_string(), heartbeat_min_label(m)))
        .collect();
    let checkin_dd = select_dd(
        t,
        kit,
        overlays,
        "ag-hb-checkin",
        heartbeat_min_label(af.prefs.heartbeat_mins),
        &af.prefs.heartbeat_mins.to_string(),
        &checkin_opts,
        af.open_dd.as_deref() == Some("ag-hb-checkin"),
        |st: &mut WatchmanState, v: String| {
            if let Ok(m) = v.parse::<u32>() {
                st.agents_full.prefs.heartbeat_mins = m;
                st.persist_agents_full_prefs();
            }
        },
    );

    let idle_opts: Vec<DropdownOption> = HEARTBEAT_IDLE_CHOICES
        .iter()
        .map(|&sec| DropdownOption::simple(sec.to_string(), seconds_label(sec)))
        .collect();
    let idle_dd = select_dd(
        t,
        kit,
        overlays,
        "ag-hb-idle",
        seconds_label(hb.idle_timeout_secs),
        &hb.idle_timeout_secs.to_string(),
        &idle_opts,
        af.open_dd.as_deref() == Some("ag-hb-idle"),
        |st: &mut WatchmanState, v: String| {
            if let Ok(sec) = v.parse::<u64>() {
                st.agents_full.hb_timeout.idle_timeout_secs = sec;
                st.save_agents_hb_timeout();
            }
        },
    );

    let ext_opts: Vec<DropdownOption> = HEARTBEAT_EXTEND_CHOICES
        .iter()
        .map(|&sec| DropdownOption::simple(sec.to_string(), seconds_label(sec)))
        .collect();
    let ext_dd = select_dd(
        t,
        kit,
        overlays,
        "ag-hb-extend",
        seconds_label(hb.extend_secs),
        &hb.extend_secs.to_string(),
        &ext_opts,
        af.open_dd.as_deref() == Some("ag-hb-extend"),
        |st: &mut WatchmanState, v: String| {
            if let Ok(sec) = v.parse::<u64>() {
                st.agents_full.hb_timeout.extend_secs = sec;
                st.save_agents_hb_timeout();
            }
        },
    );

    let retry_opts: Vec<DropdownOption> = HEARTBEAT_RETRY_CHOICES
        .iter()
        .map(|&r| DropdownOption::simple(r.to_string(), retries_label(r)))
        .collect();
    let retry_dd = select_dd(
        t,
        kit,
        overlays,
        "ag-hb-retries",
        retries_label(hb.retries),
        &hb.retries.to_string(),
        &retry_opts,
        af.open_dd.as_deref() == Some("ag-hb-retries"),
        |st: &mut WatchmanState, v: String| {
            if let Ok(r) = v.parse::<u32>() {
                st.agents_full.hb_timeout.retries = r;
                st.save_agents_hb_timeout();
            }
        },
    );

    // Configurable sliding-window wake rate cap (default: max 3 wakes per 10 minutes, then Proxy/Owner notice).
    let wake_max_opts: Vec<DropdownOption> = [1u32, 2, 3, 5, 10]
        .iter()
        .map(|&n| DropdownOption::simple(n.to_string(), format!("{n} wakes")))
        .collect();
    let wake_max_dd = select_dd(
        t,
        kit,
        overlays,
        "ag-hb-wake-max",
        format!("{} wakes", af.prefs.wake_max_attempts.max(1)),
        &af.prefs.wake_max_attempts.max(1).to_string(),
        &wake_max_opts,
        af.open_dd.as_deref() == Some("ag-hb-wake-max"),
        |st: &mut WatchmanState, v: String| {
            if let Ok(n) = v.parse::<u32>() {
                st.agents_full.prefs.wake_max_attempts = n.max(1);
                st.persist_agents_full_prefs();
            }
        },
    );
    let wake_win_opts: Vec<DropdownOption> = [5u32, 10, 15, 30, 60]
        .iter()
        .map(|&m| DropdownOption::simple(m.to_string(), format!("{m} minutes")))
        .collect();
    let wake_win_dd = select_dd(
        t,
        kit,
        overlays,
        "ag-hb-wake-win",
        format!("{} minutes", af.prefs.wake_window_mins.max(1)),
        &af.prefs.wake_window_mins.max(1).to_string(),
        &wake_win_opts,
        af.open_dd.as_deref() == Some("ag-hb-wake-win"),
        |st: &mut WatchmanState, v: String| {
            if let Ok(m) = v.parse::<u32>() {
                st.agents_full.prefs.wake_window_mins = m.max(1);
                st.persist_agents_full_prefs();
            }
        },
    );
    // Wire the Proxy-escalation toggle using watchman_kit::toggle's 5-arg signature (with accessible label).
    let wake_proxy_toggle = toggle(
        t,
        "ag-hb-wake-proxy",
        "Escalate stalled wakes to Proxy",
        af.prefs.wake_escalate_to_proxy,
        |st: &mut WatchmanState, _| {
            st.agents_full.prefs.wake_escalate_to_proxy = !st.agents_full.prefs.wake_escalate_to_proxy;
            st.persist_agents_full_prefs();
        },
    );

    let heartbeat_group = settings_group(
        t,
        Some("Heartbeat"),
        vec![
            settings_row(
                t,
                "Session check-in",
                Some("Checks live agents with pending tasks, uncommitted code, or mid-turn crashes and wakes them cleanly."),
                checkin_dd,
            ),
            settings_row(
                t,
                "Max wakes per window",
                Some("Stops automated wake nudges after this many attempts with no progress and notifies you or Proxy."),
                wake_max_dd,
            ),
            settings_row(
                t,
                "Wake rate window",
                Some("Sliding window for counting wake attempts before pausing wakes (resets immediately on progress)."),
                wake_win_dd,
            ),
            settings_row(
                t,
                "Escalate stalled wakes to Proxy",
                Some("When the wake limit is hit without progress, involve Proxy if active; otherwise send an Owner Notification."),
                wake_proxy_toggle,
            ),
            settings_row(
                t,
                "Activity stall timeout",
                Some("While an agent streams output or tool calls, Watchman keeps extending its run. Stops only after this much silence."),
                idle_dd,
            ),
            settings_row(
                t,
                "Auto-extend step",
                Some("Extra budget added each time an active agent reaches its soft timer while still producing output."),
                ext_dd,
            ),
            settings_row(
                t,
                "Stall retries",
                Some("How many times Watchman restarts a stalled or failed run before giving up (inmem timeout --retries)."),
                retry_dd,
            ),
            settings_row(
                t,
                "Fallback model on retry",
                Some("Optional model to re-allocate to if the first attempt stalls or fails (leave blank to retry the same model)."),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(
                        el().w(210.0).child(glass_input(
                            t,
                            kit,
                            "ag-hb-fallback-in",
                            &af.hb_fallback_in,
                            "Same model (or e.g. gemini-4-carbon)",
                            None,
                            |st: &mut WatchmanState| &mut st.agents_full.hb_fallback_in,
                        )),
                    )
                    .child(button(
                        t,
                        "ag-hb-fallback-save",
                        "Save",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.save_agents_hb_timeout(),
                    )),
            ),
        ],
    );

    // 2. Memory group (`AgentMemorySetting`: Agents running now + Machine free memory)
    let running_count = s.host.live_agents.len();
    let agents_mem_status = if running_count == 0 {
        "No agent is running in this window.".to_string()
    } else if running_count == 1 {
        "1 agent running in this window.".to_string()
    } else {
        format!("{running_count} agents running in this window.")
    };
    let free_mem_status = match &s.resources {
        Some(res) => format!(
            "{} of {} free ({}% used)",
            format_bytes(res.free_memory_bytes.unwrap_or(0)),
            format_bytes(res.total_memory_bytes.unwrap_or(0)),
            res.memory_percent.unwrap_or(0)
        ),
        None => "Reading machine memory…".into(),
    };
    let memory_group = settings_group(
        t,
        Some("Memory"),
        vec![
            settings_row(
                t,
                "Agents running now",
                Some("Total agents currently running with helpers and tool servers in this window."),
                badge(t, agents_mem_status, if running_count > 0 { t.sage } else { t.content_faint }),
            ),
            settings_row(
                t,
                "This machine's free memory",
                Some("What this computer can give a new agent without slowing down."),
                badge(t, free_mem_status, t.accent),
            ),
        ],
    );

    // 3. Prompt cache group (`CacheSetting`)
    let cache_group = settings_group(
        t,
        Some("Prompt cache"),
        vec![settings_row(
            t,
            "Before the cache expires",
            Some("5 minutes before an idle session's prompt cache expires: save a handoff & clear context, compact, or do nothing."),
            segmented_tray(
                t,
                [
                    (CacheExpirySetting::Handoff, "Handoff + clear"),
                    (CacheExpirySetting::Compact, "Compact"),
                    (CacheExpirySetting::Off, "Off"),
                ]
                .into_iter()
                .map(|(mode, lbl)| {
                    segment_button(
                        t,
                        format!("ag-cache-{lbl}"),
                        lbl,
                        s.cache_expiry_setting == mode,
                        move |st: &mut WatchmanState, _| st.cache_expiry_setting = mode,
                    )
                })
                .collect(),
            ),
        )],
    );

    // 4. Roadmap and questions group (`AgentFlowSettings`)
    let flow_group = settings_group(
        t,
        Some("Roadmap and questions"),
        vec![
            settings_row(
                t,
                "Roadmap continuation",
                Some("Saved in inmem /memory/settings/roadmap. Sends agents on to the next milestone until the roadmap is done."),
                toggle(
                    t,
                    "ag-roadmap-sw",
                    "Roadmap continuation",
                    af.roadmap_on,
                    |st: &mut WatchmanState, _| {
                        let next = !st.agents_full.roadmap_on;
                        st.save_agents_roadmap_toggle(next);
                    },
                ),
            ),
            settings_row(
                t,
                "Agent questions as popup cards",
                Some("Every question an agent asks pops up as a card with choices wherever you are."),
                toggle(
                    t,
                    "ag-qpop-sw",
                    "Agent questions as popup cards",
                    af.prefs.question_popups,
                    |st: &mut WatchmanState, _| {
                        st.agents_full.prefs.question_popups = !st.agents_full.prefs.question_popups;
                        st.persist_agents_full_prefs();
                    },
                ),
            ),
        ],
    );

    col()
        .key("agents-set-panel-sessions")
        .w_full()
        .gap(16.0)
        .child(heartbeat_group)
        .child(memory_group)
        .child(cache_group)
        .child(flow_group)
}

fn stop_index(stops: &[u32], value: u32) -> usize {
    if value == 0 {
        return stops.iter().position(|&x| x == 0).unwrap_or(stops.len().saturating_sub(1));
    }
    stops
        .iter()
        .position(|&x| x == value)
        .unwrap_or_else(|| {
            stops
                .iter()
                .enumerate()
                .filter(|&(_, &x)| x > 0)
                .min_by_key(|&(_, &x)| x.abs_diff(value))
                .map(|(i, _)| i)
                .unwrap_or(0)
        })
}

fn limits_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let lim = &s.agents_full.limits;

    let idx_code = stop_index(&REPLY_TOKEN_STOPS, lim.max_tokens);
    let idx_sub = stop_index(&REPLY_TOKEN_STOPS, lim.sub_max_tokens);
    let idx_chat = stop_index(&CHAT_REPLY_TOKEN_STOPS, lim.chat_max_tokens);
    let idx_ctx = stop_index(&CONTEXT_WINDOW_STOPS, lim.context_window);
    let idx_steps = stop_index(&MAX_STEPS_STOPS, lim.max_steps);
    let idx_keep = stop_index(&KEEP_TOOL_TURNS_STOPS, lim.keep_tool_turns);
    let idx_fold = stop_index(&CLI_FOLD_PERCENT_STOPS, lim.cli_fold_at_percent);

    let reply_group = settings_group(
        t,
        Some("Reply token limits"),
        vec![
            slider_row(
                t,
                kit,
                "incode-max-tokens",
                "Coding reply token limit",
                Some("30K · 50K · 100K · Max — Maximum output tokens per coding reply (defaults to Max)."),
                idx_code as f32,
                0.0..=(REPLY_TOKEN_STOPS.len() - 1) as f32,
                1.0,
                format_token_stop(REPLY_TOKEN_STOPS[idx_code]),
                |st: &mut WatchmanState, v: f32| {
                    let i = (v.round() as usize).min(REPLY_TOKEN_STOPS.len() - 1);
                    st.agents_full.limits.max_tokens = REPLY_TOKEN_STOPS[i];
                    st.persist_incode_token_limits();
                },
            ),
            slider_row(
                t,
                kit,
                "incode-sub-max-tokens",
                "Sub-agent reply token limit",
                Some("30K · 50K · 100K · Max — Maximum output tokens delegated sub-agents may generate per reply."),
                idx_sub as f32,
                0.0..=(REPLY_TOKEN_STOPS.len() - 1) as f32,
                1.0,
                format_token_stop(REPLY_TOKEN_STOPS[idx_sub]),
                |st: &mut WatchmanState, v: f32| {
                    let i = (v.round() as usize).min(REPLY_TOKEN_STOPS.len() - 1);
                    st.agents_full.limits.sub_max_tokens = REPLY_TOKEN_STOPS[i];
                    st.persist_incode_token_limits();
                },
            ),
            slider_row(
                t,
                kit,
                "chat-max-tokens",
                "Chat reply token limit",
                Some("8K · 16K · 30K · 50K · Max — Separate output token ceiling for plain Chat replies (30K default)."),
                idx_chat as f32,
                0.0..=(CHAT_REPLY_TOKEN_STOPS.len() - 1) as f32,
                1.0,
                format_token_stop(CHAT_REPLY_TOKEN_STOPS[idx_chat]),
                |st: &mut WatchmanState, v: f32| {
                    let i = (v.round() as usize).min(CHAT_REPLY_TOKEN_STOPS.len() - 1);
                    st.agents_full.limits.chat_max_tokens = CHAT_REPLY_TOKEN_STOPS[i];
                    st.persist_incode_token_limits();
                },
            ),
        ],
    );

    let ceilings_group = settings_group(
        t,
        Some("Context & codebase-reading ceilings"),
        vec![
            slider_row(
                t,
                kit,
                "incode-context-window",
                "Auto-compact context window",
                Some("128K · 200K · 500K · 1M · Max — Conversation size before auto-summarizing older turns."),
                idx_ctx as f32,
                0.0..=(CONTEXT_WINDOW_STOPS.len() - 1) as f32,
                1.0,
                format_token_stop(CONTEXT_WINDOW_STOPS[idx_ctx]),
                |st: &mut WatchmanState, v: f32| {
                    let i = (v.round() as usize).min(CONTEXT_WINDOW_STOPS.len() - 1);
                    st.agents_full.limits.context_window = CONTEXT_WINDOW_STOPS[i];
                    st.persist_incode_token_limits();
                },
            ),
            slider_row(
                t,
                kit,
                "incode-max-steps",
                "Tool steps per turn",
                Some("40 · 80 · 150 · 300 · Max — Tool calls allowed per turn before stopping; Max removes ceiling."),
                idx_steps as f32,
                0.0..=(MAX_STEPS_STOPS.len() - 1) as f32,
                1.0,
                format_steps_stop(MAX_STEPS_STOPS[idx_steps]),
                |st: &mut WatchmanState, v: f32| {
                    let i = (v.round() as usize).min(MAX_STEPS_STOPS.len() - 1);
                    st.agents_full.limits.max_steps = MAX_STEPS_STOPS[i];
                    st.persist_incode_token_limits();
                },
            ),
            slider_row(
                t,
                kit,
                "incode-keep-tool-turns",
                "Unfolded code-read turns",
                Some("1 · 3 · 5 · 10 · Max — Recent turns keeping full file-read outputs in context."),
                idx_keep as f32,
                0.0..=(KEEP_TOOL_TURNS_STOPS.len() - 1) as f32,
                1.0,
                format_keep_turns_stop(KEEP_TOOL_TURNS_STOPS[idx_keep]),
                |st: &mut WatchmanState, v: f32| {
                    let i = (v.round() as usize).min(KEEP_TOOL_TURNS_STOPS.len() - 1);
                    st.agents_full.limits.keep_tool_turns = KEEP_TOOL_TURNS_STOPS[i];
                    st.persist_incode_token_limits();
                },
            ),
            slider_row(
                t,
                kit,
                "incode-cli-fold",
                "CLI context fold threshold",
                Some("60% · 75% · 85% · 95% · Max — Context fill threshold before starting a fresh folded continuation."),
                idx_fold as f32,
                0.0..=(CLI_FOLD_PERCENT_STOPS.len() - 1) as f32,
                1.0,
                format_cli_fold_stop(CLI_FOLD_PERCENT_STOPS[idx_fold]),
                |st: &mut WatchmanState, v: f32| {
                    let i = (v.round() as usize).min(CLI_FOLD_PERCENT_STOPS.len() - 1);
                    st.agents_full.limits.cli_fold_at_percent = CLI_FOLD_PERCENT_STOPS[i];
                    st.persist_incode_token_limits();
                },
            ),
        ],
    );

    col()
        .key("agents-set-panel-limits")
        .w_full()
        .gap(16.0)
        .child(reply_group)
        .child(ceilings_group)
}

fn raw_cli_catalog(s: &WatchmanState, cli: &str) -> Vec<(String, String)> {
    let mut items: Vec<(String, String)> = Vec::new();
    if let Some(pid) = cli.strip_prefix("api:") {
        let mut seen: Vec<String> = Vec::new();
        if let Some(agent) = s
            .engine
            .agents
            .iter()
            .find(|a| a.name.eq_ignore_ascii_case(cli))
        {
            for m in &agent.models {
                if seen.iter().any(|x| x == &m.value) {
                    continue;
                }
                seen.push(m.value.clone());
                items.push((m.value.clone(), m.label.clone()));
            }
        }
        if let Some(ref pool) = s.providers.snapshot.api_pool
            && let Some(prov) = pool.providers.iter().find(|p| p.id.eq_ignore_ascii_case(pid))
        {
            for m in &prov.models {
                let val = format!("{pid}::{}", m.id);
                if seen.iter().any(|x| x == &val) {
                    continue;
                }
                seen.push(val.clone());
                let lbl = if m.label.is_empty() {
                    m.id.clone()
                } else {
                    m.label.clone()
                };
                items.push((val, lbl));
            }
        }
        return items;
    }
    if cli == LOCAL_TAB {
        if !s.agent_sec.local_models.llm_model.is_empty() {
            items.push((
                s.agent_sec.local_models.llm_model.clone(),
                format!("{} (Local)", s.agent_sec.local_models.llm_model),
            ));
        }
        for sl in &s.agent_sec.local_models.slots {
            if sl.id == "language" || sl.kind.contains("llm") {
                items.push((sl.id.clone(), sl.name.clone()));
            }
        }
        return items;
    }
    for m in s.models_for_agent(cli) {
        items.push((m.value, m.label));
    }
    items
}

/// Builds `(model_options, resolved_default_model_label, effort_options, resolved_default_effort_label)`
/// for a CLI or API slot, resolving the real default model name & capacity/effort from
/// `memory-engine.json` — NEVER showing the literal word `"Default"`.
pub(crate) fn slot_model_and_effort_options(
    s: &WatchmanState,
    cli: &str,
    slot: watchman_engine::AgentModelSlot,
    selected_model: &str,
) -> (Vec<DropdownOption>, String, Vec<DropdownOption>, String) {
    let catalog = raw_cli_catalog(s, cli);
    let (def_model, raw_def_effort) = watchman_engine::resolve_agent_slot_default(cli, slot, &catalog);
    let prov_icon = ic::resolve_provider(cli);
    let mut m_opts = Vec::with_capacity(catalog.len() + 1);
    m_opts.push(DropdownOption::simple("", def_model.clone()).with_icon(prov_icon));
    for (val, lbl) in catalog {
        if lbl.eq_ignore_ascii_case(&def_model) {
            continue;
        }
        m_opts.push(DropdownOption::simple(val, lbl).with_icon(prov_icon));
    }
    let (e_opts, clamped_def_effort) =
        effort_dropdown_options_for(s, cli, selected_model, &raw_def_effort);
    (m_opts, def_model, e_opts, clamped_def_effort)
}

/// Builds effort dropdown options strictly matching the selected model's actual `supported_efforts`
/// (and `LOCAL_EFFORTS` for `Local`) — never blindly listing unsupported levels like `Max` on Antigravity.
pub(crate) fn effort_dropdown_options_for(
    s: &WatchmanState,
    cli: &str,
    selected_model: &str,
    default_effort: &str,
) -> (Vec<DropdownOption>, String) {
    if cli == LOCAL_TAB {
        let def_key = match default_effort.trim().to_ascii_lowercase().as_str() {
            "high" => "high",
            "medium" | "med" => "medium",
            _ => "low",
        };
        let def_lbl = LOCAL_EFFORTS
            .iter()
            .find(|(k, _)| *k == def_key)
            .map(|(_, l)| *l)
            .unwrap_or("Low (no thinking)");
        let mut opts = Vec::with_capacity(LOCAL_EFFORTS.len());
        opts.push(DropdownOption::simple("", def_lbl.to_string()));
        for (v, l) in LOCAL_EFFORTS {
            if v == def_key {
                continue;
            }
            opts.push(DropdownOption::simple(v, l));
        }
        return (opts, def_lbl.to_string());
    }

    let eff_provider = if cli.starts_with("api:") { "incode" } else { cli };
    let supported = s.supported_efforts_for(
        eff_provider,
        (!selected_model.trim().is_empty()).then_some(selected_model.trim()),
    );
    if supported.is_empty() {
        let lbl = default_effort.to_string();
        return (vec![DropdownOption::simple("", lbl.clone())], lbl);
    }

    let wanted_low = default_effort.trim().to_ascii_lowercase();
    let effective_def = supported
        .iter()
        .copied()
        .find(|e| e.as_key() == wanted_low || e.label().eq_ignore_ascii_case(&wanted_low))
        .unwrap_or(supported[0]);
    let def_lbl = effective_def.label().to_string();

    let mut opts = Vec::with_capacity(supported.len());
    opts.push(DropdownOption::simple("", def_lbl.clone()));
    for e in supported {
        if e == effective_def {
            continue;
        }
        opts.push(DropdownOption::simple(e.as_key(), e.label()));
    }
    (opts, def_lbl)
}

pub(crate) fn find_label(opts: &[DropdownOption], val: &str, fallback: &str) -> String {
    let trimmed = val.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("default")
        || trimmed.to_ascii_lowercase().starts_with("newest:")
        || trimmed.to_ascii_lowercase().starts_with("top:")
    {
        return fallback.to_string();
    }
    opts.iter()
        .find(|o| o.id.eq_ignore_ascii_case(trimmed))
        .map(|o| o.label.clone())
        .unwrap_or_else(|| trimmed.rsplit("::").next().unwrap_or(trimmed).to_string())
}

fn helpers_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let af = &s.agents_full;

    // 1. Sub-agents at once (`SubagentLimitSetting`)
    let lim = &af.sub_limit;
    let lim_opts: Vec<DropdownOption> = (lim.min..=lim.max)
        .map(|n| DropdownOption::simple(n.to_string(), n.to_string()))
        .collect();
    let lim_dd = select_dd(
        t,
        kit,
        overlays,
        "ag-sub-limit-dd",
        lim.value.to_string(),
        &lim.value.to_string(),
        &lim_opts,
        af.open_dd.as_deref() == Some("ag-sub-limit-dd"),
        |st: &mut WatchmanState, v: String| {
            if let Ok(n) = v.parse::<u32>() {
                st.save_agents_subagent_limit(n);
            }
        },
    );
    let sub_limit_group = settings_group(
        t,
        Some("Sub-agents"),
        vec![settings_row(
            t,
            "Sub-agents at once",
            Some(lim.why.as_str()),
            lim_dd,
        )],
    );

    // 2. Subagents per-CLI + API services + Local + Manthan (`SubagentSettings.tsx` 1:1)
    let sub_tabs = build_cli_tabs(s, true);
    let sub_cli_owned = if af.sub_cli_tab.is_empty() {
        s.resolve_default_cli_tab("", true)
    } else {
        af.sub_cli_tab.clone()
    };
    let sub_cli = sub_cli_owned.as_str();
    let sub_pref = af.prefs.subagent_prefs.get(sub_cli).cloned().unwrap_or_default();
    let sub_title = cli_tab_title(s, sub_cli);
    let (sub_m_opts, sub_def_m, sub_e_opts, sub_def_e) = slot_model_and_effort_options(
        s,
        sub_cli,
        watchman_engine::AgentModelSlot::Subagent,
        &sub_pref.model,
    );

    let sub_detail_row = if sub_cli == MANTHAN_TAB {
        settings_row(
            t,
            "Manthan",
            Some(MANTHAN_PENDING),
            badge(t, "Coming soon", t.content_faint),
        )
    } else if sub_cli == LOCAL_TAB {
        settings_row(
            t,
            "Local",
            Some("Local has no separate subagent setting: where used, helpers run on this machine's local model."),
            badge(
                t,
                if s.agent_sec.local_models.online { "Incord Mini" } else { "Not installed" },
                if s.agent_sec.local_models.online { t.sage } else { t.content_faint },
            ),
        )
    } else if !sub_cli.starts_with("api:") && !s.is_agent_tab_available(sub_cli) {
        let why = not_available_reason(s, sub_cli);
        settings_row(
            t,
            sub_title,
            Some(why.as_str()),
            row()
                .center_y()
                .gap(8.0)
                .child(disabled_not_available_dd(t, "ag-sub-unavail-m", &why))
                .child(disabled_not_available_dd(t, "ag-sub-unavail-e", &why)),
        )
    } else {
        let sub_cli_k1 = sub_cli.to_string();
        let sub_cli_k2 = sub_cli.to_string();
        let sub_cli_k3 = sub_cli.to_string();
        let sub_m_lbl = find_label(&sub_m_opts, &sub_pref.model, &sub_def_m);
        let sub_e_lbl = find_label(&sub_e_opts, &sub_pref.effort, &sub_def_e);
        let sub_m_dd = select_dd_with_icon(
            t,
            kit,
            overlays,
            "ag-sub-model-dd",
            sub_m_lbl.clone(),
            Some(ic::resolve_provider(sub_cli)),
            &sub_pref.model,
            &sub_m_opts,
            af.open_dd.as_deref() == Some("ag-sub-model-dd"),
            move |st: &mut WatchmanState, v: String| {
                let e = st.agents_full.prefs.subagent_prefs.entry(sub_cli_k1.clone()).or_default();
                e.model = v;
                st.persist_agents_full_prefs();
            },
        );
        let sub_e_dd = select_dd(
            t,
            kit,
            overlays,
            "ag-sub-effort-dd",
            sub_e_lbl.clone(),
            &sub_pref.effort,
            &sub_e_opts,
            af.open_dd.as_deref() == Some("ag-sub-effort-dd"),
            move |st: &mut WatchmanState, v: String| {
                let e = st.agents_full.prefs.subagent_prefs.entry(sub_cli_k2.clone()).or_default();
                e.effort = v;
                st.persist_agents_full_prefs();
            },
        );

        let mut sub_ctrl = row().center_y().gap(8.0);
        if !sub_cli.starts_with("api:") {
            sub_ctrl = sub_ctrl.child(toggle(
                t,
                "ag-sub-enable-sw",
                format!("{sub_title} subagents"),
                sub_pref.enabled,
                move |st: &mut WatchmanState, _| {
                    let e = st.agents_full.prefs.subagent_prefs.entry(sub_cli_k3.clone()).or_default();
                    e.enabled = !e.enabled;
                    st.persist_agents_full_prefs();
                },
            ));
        }
        if sub_pref.enabled || sub_cli.starts_with("api:") {
            if sub_cli.starts_with("api:") && !is_api_source_configured(s, sub_cli) {
                sub_ctrl = sub_ctrl.child(button(
                    t,
                    "ag-sub-open-prov",
                    "Add API key",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::KEY),
                    None,
                    Some("Configure API key for this provider in Settings › Providers › Keys"),
                    |st: &mut WatchmanState| {
                        st.select_settings_section(crate::state::SettingsSection::Providers);
                        st.providers.tab = crate::state::ProvidersTab::Keys;
                    },
                ));
            }
            sub_ctrl = sub_ctrl.child(sub_m_dd);
            if !sub_cli.starts_with("api:") {
                sub_ctrl = sub_ctrl.child(sub_e_dd);
            }
        }
        let desc = if sub_cli.starts_with("api:") {
            "The model Incode's subagents use on this API service. Applies to sessions started after a change."
        } else {
            "Applies to sessions started after a change."
        };
        settings_row(t, sub_title, Some(desc), sub_ctrl)
    };

    let subagents_group = settings_group(
        t,
        Some("Subagents"),
        vec![
            cli_tabs_row(
                s,
                t,
                kit,
                overlays,
                "ag-sub-cli",
                "Subagent model",
                "Each agent CLI or API service keeps its own subagent model and effort.",
                &sub_tabs,
                sub_cli,
                |st: &mut WatchmanState, id: String| {
                    st.agents_full.open_dd = None;
                    st.agents_full.sub_cli_tab = id;
                },
            ),
            sub_detail_row,
        ],
    );

    // 3. Side questions (/btw) per-CLI + Local + API services + Manthan (`BtwSettings.tsx` 1:1)
    let btw_tabs = build_cli_tabs(s, true);
    let btw_cli_owned = if af.btw_cli_tab.is_empty() {
        s.resolve_default_cli_tab("", true)
    } else {
        af.btw_cli_tab.clone()
    };
    let btw_cli = btw_cli_owned.as_str();
    let btw_pref = af.prefs.btw_prefs.get(btw_cli).cloned().unwrap_or_default();
    let btw_title = cli_tab_title(s, btw_cli);
    let (btw_m_opts, btw_def_m, btw_e_opts, btw_def_e) = slot_model_and_effort_options(
        s,
        btw_cli,
        watchman_engine::AgentModelSlot::Btw,
        &btw_pref.model,
    );

    let btw_detail_row = if btw_cli == MANTHAN_TAB {
        settings_row(
            t,
            "Manthan",
            Some(MANTHAN_PENDING),
            badge(t, "Coming soon", t.content_faint),
        )
    } else if btw_cli == LOCAL_TAB {
        settings_row(
            t,
            "Local",
            Some("A /btw question beside a Local turn runs on the turn's own local model."),
            badge(t, "Follows turn", t.content_faint),
        )
    } else if !btw_cli.starts_with("api:") && !s.is_agent_tab_available(btw_cli) {
        let why = not_available_reason(s, btw_cli);
        settings_row(
            t,
            btw_title,
            Some(why.as_str()),
            row()
                .center_y()
                .gap(8.0)
                .child(disabled_not_available_dd(t, "ag-btw-unavail-m", &why))
                .child(disabled_not_available_dd(t, "ag-btw-unavail-e", &why)),
        )
    } else {
        let btw_k1 = btw_cli.to_string();
        let btw_k2 = btw_cli.to_string();
        let btw_m_lbl = find_label(&btw_m_opts, &btw_pref.model, &btw_def_m);
        let btw_e_lbl = find_label(&btw_e_opts, &btw_pref.effort, &btw_def_e);
        let btw_m_dd = select_dd_with_icon(
            t,
            kit,
            overlays,
            "ag-btw-model-dd",
            btw_m_lbl.clone(),
            Some(ic::resolve_provider(btw_cli)),
            &btw_pref.model,
            &btw_m_opts,
            af.open_dd.as_deref() == Some("ag-btw-model-dd"),
            move |st: &mut WatchmanState, v: String| {
                let e = st.agents_full.prefs.btw_prefs.entry(btw_k1.clone()).or_default();
                e.model = v;
                st.persist_agents_full_prefs();
            },
        );
        let btw_e_dd = select_dd(
            t,
            kit,
            overlays,
            "ag-btw-effort-dd",
            btw_e_lbl.clone(),
            &btw_pref.effort,
            &btw_e_opts,
            af.open_dd.as_deref() == Some("ag-btw-effort-dd"),
            move |st: &mut WatchmanState, v: String| {
                let e = st.agents_full.prefs.btw_prefs.entry(btw_k2.clone()).or_default();
                e.effort = v;
                st.persist_agents_full_prefs();
            },
        );
        let mut btw_ctrl = row().center_y().gap(8.0);
        if btw_cli.starts_with("api:") && !is_api_source_configured(s, btw_cli) {
            btw_ctrl = btw_ctrl.child(button(
                t,
                "ag-btw-open-prov",
                "Add API key",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::KEY),
                None,
                Some("Configure API key for this provider in Settings › Providers › Keys"),
                |st: &mut WatchmanState| {
                    st.select_settings_section(crate::state::SettingsSection::Providers);
                    st.providers.tab = crate::state::ProvidersTab::Keys;
                },
            ));
        }
        btw_ctrl = btw_ctrl.child(btw_m_dd).child(btw_e_dd);
        settings_row(
            t,
            btw_title,
            Some("Model and effort used when starting a /btw side question."),
            btw_ctrl,
        )
    };

    let btw_group = settings_group(
        t,
        Some("Side questions (/btw)"),
        vec![
            cli_tabs_row(
                s,
                t,
                kit,
                overlays,
                "ag-btw-cli",
                "BTW model",
                "Each agent keeps its own model and effort for a /btw side question asked beside its turn.",
                &btw_tabs,
                btw_cli,
                |st: &mut WatchmanState, id: String| {
                    st.agents_full.open_dd = None;
                    st.agents_full.btw_cli_tab = id;
                },
            ),
            btw_detail_row,
        ],
    );

    col()
        .key("agents-set-panel-helpers")
        .w_full()
        .gap(16.0)
        .child(sub_limit_group)
        .child(subagents_group)
        .child(btw_group)
}

fn coverage_tab(t: &WatchmanTheme) -> El {
    col()
        .key("agents-set-panel-coverage")
        .w_full()
        .gap(14.0)
        .child(settings_group(
            t,
            Some("Every agent"),
            vec![
                settings_row(
                    t,
                    "Watchman's terminal, browser and research",
                    Some("Every provider's sessions are told of them and can call them over local HTTP (0 MCP)."),
                    badge(t, "All providers", t.sage),
                ),
                settings_row(
                    t,
                    "Memory per agent",
                    Some("Counted for every provider's sessions via inmem memory priming, handoff, and capture."),
                    badge(t, "All providers", t.sage),
                ),
                settings_row(
                    t,
                    "Cache lifetime",
                    Some("Claude Code: 5m documented; Codex: 5m documented. Antigravity, Grok, and API models: lifetime not published, so no cold notice is fabricated."),
                    badge(t, "Claude · Codex 5m", t.accent),
                ),
            ],
        ))
        .child(
            text("Every provider capability and limitation is stated explicitly here — never silently hidden.")
                .font(typo::small())
                .color(t.content_muted),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies Settings › Agents › Sessions renders the configurable wake rate cap controls
    /// (`ag-hb-wake-max`, `ag-hb-wake-win`, `ag-hb-wake-proxy`) and toggles Proxy escalation.
    ///
    /// Topic: tests
    #[test]
    fn settings_agents_sessions_tab_renders_and_toggles_wake_rate_controls() {
        // Open Settings › Agents › Sessions directly via struct literal so clippy stays clean.
        let mut s = WatchmanState {
            settings_open: true,
            settings_section: crate::state::SettingsSection::Agents,
            ..WatchmanState::default()
        };
        s.agents_full.tab = crate::state::AgentsFullTab::Sessions;
        assert!(s.agents_full.prefs.wake_escalate_to_proxy);
        let mut rt = rune::Runtime::new(
            s,
            crate::shell::view,
            (1280.0, 900.0),
            rune::Env::new(true, 1.0),
        );
        rt.frame(0.0);
        // `dropdown(...)` assigns `{key}-btn` to its trigger button; `toggle(...)` uses the exact key.
        assert!(rt.find("ag-hb-wake-max-btn").is_some());
        assert!(rt.find("ag-hb-wake-win-btn").is_some());
        let (px, py) = rt.find("ag-hb-wake-proxy").expect("wake proxy toggle rendered");
        rt.pointer_down(px, py);
        rt.pointer_up(px, py);
        rt.frame(0.016);
        assert!(!rt.state.agents_full.prefs.wake_escalate_to_proxy);
    }
}
