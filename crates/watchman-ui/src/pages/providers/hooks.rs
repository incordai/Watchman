//! Settings › Providers › Hooks tab: per-agent memory/guard wiring (`GET/POST /v1/memory/providers`),
//! Claude Code delivery mode (`Incord mod` vs `Settings hooks`), and confirmation modals.

#![forbid(unsafe_code)]

use rune::{Color, El, col, el, row, text};
use watchman_engine::ProviderHooksItem;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, glass_divider, glass_icon, glass_modal,
    icon_button, info_tooltip, offline_badge, segment_button, segmented_tray, settings_group,
    settings_row, toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub fn view(s: &WatchmanState, t: &WatchmanTheme, overlays: &mut Vec<El>) -> El {
    let hooks = s.providers.snapshot.hooks.as_deref();
    let claude_mod = s.providers.snapshot.claude_mod.as_ref();
    let claude_off = hooks
        .and_then(|list| list.iter().find(|p| p.id == "claude"))
        .is_some_and(|p| !p.on);

    let header = row()
        .w_full()
        .center_y()
        .justify_between()
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    text("HOW AGENTS REACH INCORD")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(info_tooltip(
                    t,
                    "Controls whether each coding agent runs Incord's memory, rules, and guard hooks.",
                )),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .children(hooks.is_none().then(|| {
                    offline_badge(t, "hooks-offline-badge", "inmem :9180 offline")
                }))
                .child(icon_button(
                    t,
                    "prov-hooks-refresh",
                    &ic::REFRESH,
                    "Refresh agent hook status from inmem",
                    24.0,
                    s.providers.loading,
                    false,
                    |s: &mut WatchmanState| s.refresh_providers(false),
                )),
        );

    let mod_delivery = claude_mod.map(|m| m.delivery.as_str());

    let mut rows = col().w_full();
    if let Some(list) = hooks {
        let mut has_claude = false;
        for (idx, item) in list.iter().enumerate() {
            if idx > 0 {
                rows = rows.child(glass_divider(t));
            }
            if item.id == "claude" {
                has_claude = true;
            }
            rows = rows.child(hook_provider_row(s, t, item));
            if s.providers.last_switch_row.as_deref() == Some(item.id.as_str())
                && !s.providers.last_switch_steps.is_empty()
            {
                rows = rows
                    .child(glass_divider(t))
                    .child(switch_steps_list(s, t));
            }
            if item.id == "claude" {
                rows = rows
                    .child(glass_divider(t))
                    .child(claude_delivery_row(s, t, mod_delivery, claude_off));
                if s.providers.last_switch_row.as_deref() == Some("claude-delivery")
                    && !s.providers.last_switch_steps.is_empty()
                {
                    rows = rows
                        .child(glass_divider(t))
                        .child(switch_steps_list(s, t));
                }
            }
        }
        if !has_claude {
            if !list.is_empty() {
                rows = rows.child(glass_divider(t));
            }
            rows = rows.child(claude_delivery_row(s, t, mod_delivery, claude_off));
        }
    } else {
        rows = rows
            .child(claude_delivery_row(s, t, mod_delivery, claude_off))
            .child(glass_divider(t))
            .child(
                el().padding(14.0).child(
                    text("Start local inmem :9180 to inspect and toggle per-agent memory & guard hooks.")
                        .font(typo::small())
                        .color(t.content_faint),
                ),
            );
    }

    let connections_card = col()
        .w_full()
        .gap(8.0)
        .child(header)
        .child(glass_card(t, rows));

    let advanced_card = settings_group(
        t,
        Some("Advanced"),
        vec![settings_row(
            t,
            "Claude Code hooks",
            Some("Run PreToolUse/PostToolUse hooks configured in your Claude settings.json files. Turn off if a hook misbehaves."),
            toggle(
                t,
                "prov-claude-hooks-sw",
                "Claude Code hooks",
                s.providers.snapshot.prefs.claude_hooks,
                |s: &mut WatchmanState, _| s.providers_toggle_claude_hooks(),
            ),
        )],
    );

    // Confirmation modals (turning off an agent guard, or switching Claude delivery mode)
    if let Some((id, label)) = s.providers.confirm_turn_off_hook.clone() {
        let id_ok = id.clone();
        let lbl_ok = label.clone();
        overlays.push(glass_modal(
            "confirm-hook-off",
            t,
            format!("Turn off {label}?"),
            Some("This disarms Incord's guard for this agent"),
            420.0,
            text(format!(
                "Incord's memory, rules and guard will stop running in {label}. Only Incord's entries are removed (each file is backed up first)."
            ))
            .font(typo::body())
            .color(t.content_secondary)
            .wrap(),
            Some(
                row()
                    .w_full()
                    .justify_end()
                    .gap(8.0)
                    .child(button(
                        t,
                        "confirm-hook-cancel",
                        "Cancel",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |s: &mut WatchmanState| s.providers.confirm_turn_off_hook = None,
                    ))
                    .child(button(
                        t,
                        "confirm-hook-ok",
                        "Turn off",
                        ButtonKind::Danger,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        move |s: &mut WatchmanState| {
                            s.providers_set_hook(id_ok.clone(), lbl_ok.clone(), false);
                        },
                    )),
            ),
            |s: &mut WatchmanState| s.providers.confirm_turn_off_hook = None,
        ));
    }

    if let Some(target_delivery) = s.providers.confirm_claude_delivery.clone() {
        let is_mod = target_delivery == "mod";
        let title = if is_mod {
            "Switch Claude Code to the Incord mod?"
        } else {
            "Switch Claude Code to Settings hooks?"
        };
        let body = if is_mod {
            "The Incord mod will run Incord in Claude Code whole, and settings.json hooks will be removed."
        } else {
            "Claude Code will run Incord from its settings.json hooks, and the Incord mod will stand down."
        };
        let del_ok = target_delivery.clone();
        overlays.push(glass_modal(
            "confirm-claude-del",
            t,
            title,
            None,
            420.0,
            text(body).font(typo::body()).color(t.content_secondary).wrap(),
            Some(
                row()
                    .w_full()
                    .justify_end()
                    .gap(8.0)
                    .child(button(
                        t,
                        "confirm-del-cancel",
                        "Cancel",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |s: &mut WatchmanState| s.providers.confirm_claude_delivery = None,
                    ))
                    .child(button(
                        t,
                        "confirm-del-ok",
                        if is_mod {
                            "Use Incord mod"
                        } else {
                            "Use Settings hooks"
                        },
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        move |s: &mut WatchmanState| s.providers_set_claude_delivery(del_ok.clone()),
                    )),
            ),
            |s: &mut WatchmanState| s.providers.confirm_claude_delivery = None,
        ));
    }

    col()
        .key("prov-tab-hooks-body")
        .w_full()
        .gap(16.0)
        .child(connections_card)
        .child(advanced_card)
}

fn hook_provider_row(s: &WatchmanState, t: &WatchmanTheme, item: &ProviderHooksItem) -> El {
    let status_line = if !item.on {
        "Off · Incord does not run in this agent".to_string()
    } else if !item.installed {
        "Not installed · setup wires it automatically once found".to_string()
    } else if !item.wired.is_empty() {
        format!("Wired in {}", item.wired.join(", "))
    } else {
        "On · wired on next setup".to_string()
    };

    let id = item.id.clone();
    let label = item.label.clone();
    let is_on = item.on;
    let busy = s.providers.busy.is_some();

    row()
        .key(format!("hook-row-{}", item.id))
        .w_full()
        .px(14.0)
        .py(10.0)
        .center_y()
        .justify_between()
        .gap(12.0)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(
                    row()
                        .center_y()
                        .gap(7.0)
                        .child(glass_icon(t, ic::resolve_provider(&item.id), 14.5, t.content))
                        .child(text(item.label.clone()).font(typo::body_medium()).color(t.content))
                        .child(badge(
                            t,
                            if item.installed { "Installed" } else { "Not found" },
                            if item.installed { t.sage } else { t.content_faint },
                        )),
                )
                .child(
                    text(status_line)
                        .font(typo::small())
                        .color(t.content_faint)
                        .truncate(),
                ),
        )
        .child(toggle(
            t,
            format!("hook-sw-{}", item.id),
            item.label.clone(),
            item.on,
            move |s: &mut WatchmanState, _| {
                if busy {
                    return;
                }
                if is_on {
                    s.providers.confirm_turn_off_hook = Some((id.clone(), label.clone()));
                } else {
                    s.providers_set_hook(id.clone(), label.clone(), true);
                }
            },
        ))
}

fn claude_delivery_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    delivery: Option<&str>,
    claude_off: bool,
) -> El {
    let tip = if claude_off {
        "Turn Claude Code on above to choose between Incord mod and Settings hooks."
    } else {
        "Incord mod delivers full memory directly to Claude Code; Settings hooks run via settings.json (use for org-managed installs)."
    };
    let busy = s.providers.busy.is_some();
    let control = if let Some(cur) = delivery {
        let is_mod = cur == "mod";
        segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "claude-del-mod",
                    "Incord mod",
                    is_mod,
                    move |s: &mut WatchmanState, _| {
                        if !claude_off && !busy && !is_mod {
                            s.providers.confirm_claude_delivery = Some("mod".into());
                        }
                    },
                ),
                segment_button(
                    t,
                    "claude-del-hooks",
                    "Settings hooks",
                    !is_mod,
                    move |s: &mut WatchmanState, _| {
                        if !claude_off && !busy && is_mod {
                            s.providers.confirm_claude_delivery = Some("hooks".into());
                        }
                    },
                ),
            ],
        )
    } else {
        text(if s.providers.snapshot.claude_mod_error.is_some() {
            "Not available"
        } else {
            "Checking…"
        })
        .font(typo::small())
        .color(t.content_faint)
    };

    settings_row(t, "Claude Code runs Incord through", Some(tip), control)
}

fn switch_steps_list(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut list = col().w_full().px(14.0).py(8.0).gap(3.0);
    for step in &s.providers.last_switch_steps {
        let col_fg: Color = if step.status == "failed" {
            t.danger
        } else if step.status == "ok" {
            t.sage
        } else {
            t.content_faint
        };
        let suffix = if step.detail.is_empty() {
            String::new()
        } else {
            format!(": {}", step.detail)
        };
        list = list.child(
            text(format!("{} ({}){suffix}", step.label, step.status))
                .font(typo::small())
                .color(col_fg)
                .wrap(),
        );
    }
    list
}

