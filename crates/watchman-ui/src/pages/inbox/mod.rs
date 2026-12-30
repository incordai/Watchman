//! Watchman Unified Inbox (`InboxView.tsx` + `InboxSourceTabs.tsx` + `InboxConnectMenu.tsx`
//! 1:1 port — zero invented forms, zero extra repair/token screens):
//! - Left side panel (`292px`):
//!   - Row 1 (`inbox-source-bar`): compact icon-only source tabs for connected sources
//!     (`All`, `GitHub`, `Linear`, `Jira`, `GitLab`, `Azure DevOps`, `Email`) + Email account
//!     switcher chevron (when >1 mail account) + `+` Connect Menu for unconnected providers +
//!     Alerts bell icon.
//!   - Row 2 (`inbox-filter-bar`): `Filter inbox` search + icon-only Unread filter, Mark all read,
//!     and Refresh.
//!   - Row 3 (`inbox-folder-bar`, ONLY when Email active): compact icon-only `Incoming`, `Drafts`,
//!     `Sent` tabs with counts + `+` Compose button.
//!   - Scrollable List: real items for the active source (`GitHub` PRs/Issues, connected tracker
//!     issues, or `Email` messages).
//! - Right Main Detail Pane:
//!   - Selected work item (`InboxDetail`), OR selected email (rich HTML + Plain text renderer),
//!     OR `EmailComposePane` (ONLY when `+` Compose / Reply is clicked), OR clean `"Select an inbox item"` empty state.

#![forbid(unsafe_code)]

mod email_html;
mod item_detail;
mod mailbox;
pub mod notifications_drawer;

use rune::{Color, El, Icon, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::InboxWorkItem;
use watchman_icons as ic;
use watchman_kit::{
    badge, glass_divider, glass_icon, glass_input, glass_popover, glass_vdivider, icon_button,
    menu_header, menu_item, status_dot,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::inbox_ext::folder_matches;
use crate::state::workplace_pages::InboxSettingsTab;
use crate::state::{InboxFolder, InboxScope, WatchmanState};

/// Renders the Unified Inbox page (source sidebar + horizontally clipped detail pane).
/// Topic: inbox email rendering
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let unread_notifs = s
        .inbox_ext
        .notification_history
        .iter()
        .filter(|n| n.unread)
        .count()
        + s.mem.dashboard.guard.pending_approvals.len();

    let gh_on = s.wp_pages.github_account.connected;
    let linear_on = s.wp_pages.linear_connected;
    let jira_on = s.wp_pages.jira_status.connected;
    let gitlab_on = s.wp_pages.gitlab_status.connected;
    let ado_on = s.wp_pages.ado_status.connected;

    // ── Row 1: Compact Icon-Only Source Bar inside Left Side Panel ────────
    // Fill all available icon slots in the bar first (connected sources first, then linkable
    // providers when space is open); anything that doesn't fit overflows into the `+` dropdown
    // at the end of the bar (`InboxSourceTabs.tsx` overflow behavior).
    let has_acct_chevron = s.inbox_scope == InboxScope::Email && s.engine.email_accounts.len() > 1;
    let max_bar_icons: usize = if has_acct_chevron { 6 } else { 7 };

    struct BarSlot {
        key: &'static str,
        tooltip: &'static str,
        glyph: &'static Icon,
        connected: bool,
        active: bool,
        scope: Option<InboxScope>,
        settings_tab: Option<InboxSettingsTab>,
    }

    let mut slots: Vec<BarSlot> = Vec::new();
    slots.push(BarSlot {
        key: "scope-all",
        tooltip: "All",
        glyph: &ic::INBOX,
        connected: true,
        active: s.inbox_scope == InboxScope::All,
        scope: Some(InboxScope::All),
        settings_tab: None,
    });
    if gh_on || !s.wp_pages.github_checked {
        slots.push(BarSlot {
            key: "scope-github",
            tooltip: "GitHub",
            glyph: &ic::GITHUB,
            connected: true,
            active: s.inbox_scope == InboxScope::Github,
            scope: Some(InboxScope::Github),
            settings_tab: None,
        });
    }
    // Email is always available (1:1 `visibleInboxSources` in `inboxFilters.ts`)
    slots.push(BarSlot {
        key: "scope-email",
        tooltip: "Email",
        glyph: &ic::MAIL,
        connected: true,
        active: s.inbox_scope == InboxScope::Email,
        scope: Some(InboxScope::Email),
        settings_tab: None,
    });
    if linear_on {
        slots.push(BarSlot {
            key: "scope-linear",
            tooltip: "Linear",
            glyph: &ic::LINEAR_MARK,
            connected: true,
            active: s.inbox_scope == InboxScope::Linear,
            scope: Some(InboxScope::Linear),
            settings_tab: None,
        });
    }
    if jira_on {
        slots.push(BarSlot {
            key: "scope-jira",
            tooltip: "Jira",
            glyph: &ic::JIRA_MARK,
            connected: true,
            active: s.inbox_scope == InboxScope::Jira,
            scope: Some(InboxScope::Jira),
            settings_tab: None,
        });
    }
    if gitlab_on {
        slots.push(BarSlot {
            key: "scope-gitlab",
            tooltip: "GitLab",
            glyph: &ic::GITLAB_MARK,
            connected: true,
            active: s.inbox_scope == InboxScope::Gitlab,
            scope: Some(InboxScope::Gitlab),
            settings_tab: None,
        });
    }
    if ado_on {
        slots.push(BarSlot {
            key: "scope-ado",
            tooltip: "Azure DevOps",
            glyph: &ic::ADO_MARK,
            connected: true,
            active: s.inbox_scope == InboxScope::AzureDevOps,
            scope: Some(InboxScope::AzureDevOps),
            settings_tab: None,
        });
    }

    // Unconnected linkable providers — fill any remaining empty slots directly in the bar,
    // and overflow any remaining into the `+` dropdown at the end!
    if !gh_on && s.wp_pages.github_checked {
        slots.push(BarSlot {
            key: "inbox-connect-github",
            tooltip: "Connect GitHub",
            glyph: &ic::GITHUB,
            connected: false,
            active: false,
            scope: None,
            settings_tab: Some(InboxSettingsTab::Github),
        });
    }
    if !linear_on {
        slots.push(BarSlot {
            key: "inbox-connect-linear",
            tooltip: "Connect Linear",
            glyph: &ic::LINEAR_MARK,
            connected: false,
            active: false,
            scope: None,
            settings_tab: Some(InboxSettingsTab::Linear),
        });
    }
    if !jira_on {
        slots.push(BarSlot {
            key: "inbox-connect-jira",
            tooltip: "Connect Jira",
            glyph: &ic::JIRA_MARK,
            connected: false,
            active: false,
            scope: None,
            settings_tab: Some(InboxSettingsTab::Jira),
        });
    }
    if !gitlab_on {
        slots.push(BarSlot {
            key: "inbox-connect-gitlab",
            tooltip: "Connect GitLab",
            glyph: &ic::GITLAB_MARK,
            connected: false,
            active: false,
            scope: None,
            settings_tab: Some(InboxSettingsTab::Gitlab),
        });
    }
    if !ado_on {
        slots.push(BarSlot {
            key: "inbox-connect-ado",
            tooltip: "Connect ADO",
            glyph: &ic::ADO_MARK,
            connected: false,
            active: false,
            scope: None,
            settings_tab: Some(InboxSettingsTab::Ado),
        });
    }

    let has_overflow = slots.len() > max_bar_icons;
    let visible_cap = if has_overflow {
        max_bar_icons.saturating_sub(1)
    } else {
        slots.len()
    };

    let mut source_icons = row().center_y().gap(3.0);
    for slot in slots.iter().take(visible_cap) {
        let scope = slot.scope;
        let stab = slot.settings_tab;
        let connected = slot.connected;
        source_icons = source_icons.child(
            el().key(slot.key)
                .role("tab")
                .label(slot.tooltip)
                .help(slot.tooltip)
                .checked(slot.active)
                .size(26.0, 26.0)
                .center()
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(if slot.active {
                    t.selection
                } else {
                    Color::TRANSPARENT
                })
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    st.inbox_ext.connect_menu_open = false;
                    if let Some(sc) = scope {
                        st.inbox_scope = sc;
                        if sc != InboxScope::Email {
                            st.inbox_ext.compose_open = false;
                            if sc != InboxScope::All {
                                st.inbox_ext.selected_email_id = None;
                            }
                        } else {
                            st.inbox_ext.selected_item_id = None;
                        }
                    } else if let Some(tab) = stab {
                        st.open_inbox_source_settings(tab);
                    }
                })
                .child(glass_icon(
                    t,
                    slot.glyph,
                    14.0,
                    if slot.active {
                        t.accent
                    } else if connected {
                        t.content_muted
                    } else {
                        t.content_faint.alpha(0.55)
                    },
                )),
        );
    }

    // Email account switcher chevron when `Email` active and >1 connected mail account (`InboxView.tsx:955`)
    if has_acct_chevron {
        let acct_trigger = el()
            .key("inbox-email-acct-btn")
            .role("button")
            .label("Switch email account")
            .help("Switch email account")
            .size(22.0, 26.0)
            .center()
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(
                if s.inbox_ext.email_account_menu_open
                    || s.inbox_ext.email_account_filter.is_some()
                {
                    t.selection
                } else {
                    Color::TRANSPARENT
                },
            )
            .hover(t.selection_subtle)
            .on_press(|st: &mut WatchmanState| {
                st.inbox_ext.email_account_menu_open = !st.inbox_ext.email_account_menu_open;
            })
            .child(glass_icon(t, &ic::CHEVRON_DOWN, 12.0, t.content_muted));

        let mut acct_body = col()
            .w_full()
            .padding(4.0)
            .gap(2.0)
            .child(menu_item(
                t,
                "inbox-email-acct-all",
                "All accounts",
                None,
                Some(&ic::MAIL),
                s.inbox_ext.email_account_filter.is_none(),
                false,
                None,
                |st: &mut WatchmanState| {
                    st.inbox_ext.email_account_filter = None;
                    st.inbox_ext.email_account_menu_open = false;
                },
            ));
        for (ai, acc) in s.engine.email_accounts.iter().enumerate() {
            let key_str = format!("{}:{}", acc.provider, acc.address);
            let active = s.inbox_ext.email_account_filter.as_deref() == Some(key_str.as_str());
            let label = if acc.address.is_empty() {
                acc.provider.clone()
            } else {
                s.maybe_mask(&acc.address)
            };
            acct_body = acct_body.child(menu_item(
                t,
                format!("inbox-email-acct-{ai}"),
                label,
                (!acc.provider.is_empty()).then_some(acc.provider.as_str()),
                Some(&ic::MAIL),
                active,
                false,
                None,
                move |st: &mut WatchmanState| {
                    st.inbox_ext.email_account_filter = Some(key_str.clone());
                    st.inbox_ext.email_account_menu_open = false;
                },
            ));
        }

        source_icons = source_icons.child(glass_popover(
            "inbox-email-acct-pop",
            t,
            kit,
            overlays,
            s.inbox_ext.email_account_menu_open,
            Placement::BottomStart,
            220.0,
            acct_trigger,
            acct_body,
            |st: &mut WatchmanState| st.inbox_ext.email_account_menu_open = false,
        ));
    }

    // Overflow `+` dropdown at the end ONLY when more icons exist than fit in the bar!
    if has_overflow {
        let mut overflow_rows: Vec<El> = Vec::new();
        for slot in slots.iter().skip(visible_cap) {
            let scope = slot.scope;
            let stab = slot.settings_tab;
            overflow_rows.push(popover_item(
                t,
                slot.key,
                slot.glyph,
                slot.tooltip,
                move |st: &mut WatchmanState| {
                    st.inbox_ext.connect_menu_open = false;
                    if let Some(sc) = scope {
                        st.inbox_scope = sc;
                        if sc != InboxScope::Email {
                            st.inbox_ext.compose_open = false;
                        }
                    } else if let Some(tab) = stab {
                        st.open_inbox_source_settings(tab);
                    }
                },
            ));
        }

        let connect_trigger = el()
            .key("inbox-connect-btn")
            .role("button")
            .label("More inbox sources")
            .help("More inbox sources")
            .size(26.0, 26.0)
            .center()
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(if s.inbox_ext.connect_menu_open {
                t.selection
            } else {
                Color::TRANSPARENT
            })
            .hover(t.selection_subtle)
            .on_press(|st: &mut WatchmanState| {
                st.inbox_ext.connect_menu_open = !st.inbox_ext.connect_menu_open;
            })
            .child(glass_icon(
                t,
                &ic::PLUS,
                14.0,
                if s.inbox_ext.connect_menu_open {
                    t.accent
                } else {
                    t.content_muted
                },
            ));

        let menu_body = col()
            .key("inbox-connect-popover")
            .w_full()
            .padding(4.0)
            .gap(2.0)
            .child(menu_header(t, "MORE SOURCES"))
            .children(overflow_rows);

        source_icons = source_icons.child(glass_popover(
            "inbox-connect-pop",
            t,
            kit,
            overlays,
            s.inbox_ext.connect_menu_open,
            Placement::BottomStart,
            196.0,
            connect_trigger,
            menu_body,
            |st: &mut WatchmanState| st.inbox_ext.connect_menu_open = false,
        ));
    }

    let alerts_btn = el()
        .key("inbox-notifs-toggle")
        .role("button")
        .label(if unread_notifs > 0 {
            format!("Alerts ({unread_notifs} unread)")
        } else {
            "Notifications Center".into()
        })
        .help(if unread_notifs > 0 {
            format!("Alerts ({unread_notifs} unread)")
        } else {
            "Notifications Center & SSE Decision Cards".into()
        })
        .size(26.0, 26.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if s.inbox_ext.notifications_drawer_open {
            t.selection
        } else {
            Color::TRANSPARENT
        })
        .hover(t.selection_subtle)
        .on_press(|st: &mut WatchmanState| {
            st.inbox_ext.notifications_drawer_open = !st.inbox_ext.notifications_drawer_open;
        })
        .child(
            row()
                .center_y()
                .gap(2.0)
                .child(glass_icon(
                    t,
                    if !s.inbox_ext.notify_prefs.enabled {
                        &ic::BELL_OFF
                    } else {
                        &ic::BELL
                    },
                    14.0,
                    if s.inbox_ext.notifications_drawer_open || unread_notifs > 0 {
                        t.accent
                    } else {
                        t.content_muted
                    },
                ))
                .children((unread_notifs > 0).then(|| status_dot(t.accent, 5.0, None))),
        );

    let source_bar = row()
        .key("inbox-source-bar")
        .w_full()
        .h(38.0)
        .px(8.0)
        .center_y()
        .justify_between()
        .gap(4.0)
        .child(source_icons)
        .child(
            row()
                .center_y()
                .gap(4.0)
                .children((!s.engine.inagent.online).then(|| {
                    el().key("inbox-offline")
                        .help("inagent :9186 offline — start Assistant engine to load live mail")
                        .child(status_dot(t.danger, 6.0, None))
                }))
                .child(alerts_btn),
        );

    // ── Row 2: Filter Input + Icon Controls (Unread / Mark All Read / Refresh) ──
    let filter_bar = row()
        .key("inbox-filter-bar")
        .w_full()
        .h(38.0)
        .px(8.0)
        .center_y()
        .gap(4.0)
        .child(
            el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "inbox-search-input",
                &s.inbox_ext.search_input,
                "Filter inbox",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.inbox_ext.search_input,
            )),
        )
        .child(icon_button(
            t,
            "inbox-unread-filter",
            &ic::LIST_FILTER,
            if s.inbox_ext.unread_only {
                "Showing unread only (click for all)"
            } else {
                "Filter inbox"
            },
            26.0,
            s.inbox_ext.unread_only,
            false,
            |st: &mut WatchmanState| st.inbox_ext.unread_only = !st.inbox_ext.unread_only,
        ))
        .child(icon_button(
            t,
            "inbox-mark-all-read",
            &ic::CHECK_CHECK,
            "Mark all as read",
            26.0,
            false,
            false,
            |st: &mut WatchmanState| st.mark_all_inbox_read(),
        ))
        .child(icon_button(
            t,
            "inbox-refresh",
            if s.inbox_ext.loading {
                &ic::LOADER_CIRCLE
            } else {
                &ic::REFRESH
            },
            "Refresh inbox",
            26.0,
            false,
            false,
            |st: &mut WatchmanState| {
                st.refresh_inbox_live();
                st.refresh_engines();
            },
        ));

    // ── Row 3: Email Folder Strip — ONLY when Email source is active (1:1 `InboxView.tsx:1044`) ──
    let in_count = s
        .engine
        .emails
        .iter()
        .filter(|e| folder_matches(&e.folder, InboxFolder::Incoming))
        .count();
    let draft_count = s
        .engine
        .emails
        .iter()
        .filter(|e| folder_matches(&e.folder, InboxFolder::Drafts))
        .count();
    let sent_count = s
        .engine
        .emails
        .iter()
        .filter(|e| folder_matches(&e.folder, InboxFolder::Sent))
        .count();

    let folder_bar = (s.inbox_scope == InboxScope::Email).then(|| {
        col()
            .w_full()
            .child(
                row()
                    .key("inbox-folder-bar")
                    .w_full()
                    .h(34.0)
                    .px(8.0)
                    .center_y()
                    .justify_between()
                    .child(
                        row()
                            .center_y()
                            .gap(2.0)
                            .child(folder_icon_tab(
                                t,
                                "folder-in",
                                "Incoming",
                                &ic::INBOX,
                                in_count,
                                s.inbox_folder == InboxFolder::Incoming,
                                InboxFolder::Incoming,
                            ))
                            .child(folder_icon_tab(
                                t,
                                "folder-drafts",
                                "Drafts",
                                &ic::PEN_LINE,
                                draft_count,
                                s.inbox_folder == InboxFolder::Drafts,
                                InboxFolder::Drafts,
                            ))
                            .child(folder_icon_tab(
                                t,
                                "folder-sent",
                                "Sent",
                                &ic::SEND,
                                sent_count,
                                s.inbox_folder == InboxFolder::Sent,
                                InboxFolder::Sent,
                            )),
                    )
                    .child(icon_button(
                        t,
                        "inbox-compose",
                        &ic::PLUS,
                        "Compose or draft email",
                        24.0,
                        s.inbox_ext.compose_open,
                        false,
                        |st: &mut WatchmanState| {
                            st.open_email_compose(String::new(), String::new(), String::new());
                        },
                    )),
            )
            .child(glass_divider(t))
    });

    // ── Left Sidebar Unified List Body ────────────────────────────────────
    let sidebar_list = unified_sidebar_list(s, t);

    let sidebar_w = if watchman_theme::is_compact_viewport() {
        236.0
    } else {
        292.0
    };
    let sidebar = col()
        .key("inbox-sidebar")
        .w(sidebar_w)
        .shrink_by(0.0)
        .h_full()
        .fill(t.sidebar_bg)
        .child(source_bar)
        .child(glass_divider(t))
        .child(filter_bar)
        .child(glass_divider(t))
        .children(folder_bar)
        .child(sidebar_list);

    // ── Right Main Detail Pane (1:1 `InboxView.tsx` — zero unsolicited forms!) ──
    let detail = if s.inbox_ext.compose_open {
        mailbox::email_compose_pane(s, t, kit, overlays)
    } else if let Some(item) = s.selected_inbox_work_item_ref() {
        item_detail::view(s, t, kit, item)
    } else if let Some(email) = s.selected_inbox_email_ref() {
        mailbox::email_detail_view(s, t, kit, email, overlays)
    } else {
        col()
            .key("inbox-empty-detail")
            .grow(1.0)
            .min_w(0.0)
            .h_full()
            .center()
            .gap(10.0)
            .child(glass_icon(t, &ic::INBOX, 24.0, t.content_faint))
            .child(
                text("Select an inbox item")
                    .font(typo::body())
                    .color(t.content_faint),
            )
    };

    row()
        .key("page-inbox")
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .clip_x()
        .w_full()
        .child(sidebar)
        .child(glass_vdivider(t))
        .child(el().w(0.0).grow(1.0).min_w(0.0).clip_x().h_full().child(detail))
}

fn unified_sidebar_list(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let q = s.inbox_ext.search_input.text.trim().to_ascii_lowercase();

    let mut list = col()
        .key("inbox-item-list")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .scroll(ScrollSpec::default())
        .padding(10.0)
        .gap(10.0);

    let mut shown = 0usize;

    // 1. Work items (GitHub, Linear, Jira, GitLab, ADO)
    let want_work_items = s.inbox_scope != InboxScope::Email;
    if want_work_items {
        let provider_filter: Option<&str> = match s.inbox_scope {
            InboxScope::Github => Some("github"),
            InboxScope::Linear => Some("linear"),
            InboxScope::Jira => Some("jira"),
            InboxScope::Gitlab => Some("gitlab"),
            InboxScope::AzureDevOps => Some("azuredevops"),
            _ => None,
        };
        for (idx, item) in s.inbox_ext.items.iter().enumerate() {
            if let Some(pf) = provider_filter
                && item.provider != pf
            {
                continue;
            }
            if !q.is_empty() {
                let hay = format!("{} {} {} {}", item.identifier, item.title, item.repo, item.author)
                    .to_ascii_lowercase();
                if !hay.contains(&q) {
                    continue;
                }
            }
            list = list.child(work_item_sidebar_row(s, t, idx, item));
            shown += 1;
        }
    }

    // 2. Emails (when Email or All is active)
    if matches!(s.inbox_scope, InboxScope::All | InboxScope::Email) {
        for (idx, email) in s.engine.emails.iter().enumerate() {
            if mailbox::email_matches_filters(s, email) {
                list = list.child(mailbox::email_sidebar_row(s, t, idx, email));
                shown += 1;
            }
        }
    }

    if shown == 0 {
        let empty_msg = if s.inbox_ext.loading {
            "Loading inbox…"
        } else {
            match s.inbox_scope {
                InboxScope::Email => match s.inbox_folder {
                    InboxFolder::Incoming => "No incoming emails yet for your connected accounts.",
                    InboxFolder::Drafts => "No pending email drafts. Click + above to compose.",
                    InboxFolder::Sent => "No sent emails recorded yet.",
                },
                InboxScope::Github => {
                    if s.wp_pages.github_account.connected {
                        "No open GitHub issues or pull requests found."
                    } else {
                        "Connect GitHub from the + menu to see issues and pull requests."
                    }
                }
                InboxScope::Linear => "No Linear issues found.",
                InboxScope::Jira => "No Jira issues found.",
                InboxScope::Gitlab => "No GitLab issues or merge requests found.",
                InboxScope::AzureDevOps => "No Azure DevOps work items found.",
                InboxScope::All => "No inbox items yet.",
            }
        };
        list = list.child(
            col().padding(12.0).child(
                text(empty_msg)
                    .font(typo::small())
                    .color(t.content_faint)
                    .wrap(),
            ),
        );
    }

    list
}

fn work_item_sidebar_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    idx: usize,
    item: &InboxWorkItem,
) -> El {
    let selected = s.inbox_ext.selected_item_id.as_deref() == Some(item.id.as_str())
        && !s.inbox_ext.compose_open;
    let id = item.id.clone();
    let p_icon = item_detail::provider_icon(&item.provider);
    let (st_icon, st_color, _) = item_detail::status_visual(item, t);
    let kind_lbl = if item.kind == "pr" {
        if item.provider == "gitlab" {
            "Merge request"
        } else {
            "Pull request"
        }
    } else {
        "Issue"
    };

    let card = col()
        .key(format!("inbox-item-{idx}"))
        .role("button")
        .label(item.title.clone())
        .w_full()
        .min_w(0.0)
        .padding(10.0)
        .gap(4.0)
        .hover(t.selection_subtle)
        .on_press(move |st: &mut WatchmanState| st.select_inbox_work_item(id.clone()))
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(5.0)
                        .child(glass_icon(t, p_icon, 13.0, t.content_muted))
                        .child(glass_icon(t, st_icon, 12.0, st_color))
                        .child(
                            text(format!("{kind_lbl} · {}", item.identifier))
                                .font(typo::small())
                                .color(t.content_faint)
                                .truncate(),
                        ),
                ),
        )
        .child(
            text(item.title.clone())
                .font(typo::body_medium())
                .color(t.content)
                .truncate(),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(
                    text(item.repo.clone())
                        .font(typo::small())
                        .color(t.content_faint)
                        .truncate(),
                )
                .children(
                    item.labels
                        .first()
                        .map(|lbl| badge(t, lbl.clone(), t.content_muted)),
                ),
        );
    if selected {
        watchman_kit::neu_raised(card, t, 10.0)
    } else {
        watchman_kit::neu_outset(card, t, 10.0)
    }
}

fn folder_icon_tab(
    t: &WatchmanTheme,
    key: &'static str,
    label: &'static str,
    glyph: &'static Icon,
    count: usize,
    active: bool,
    folder: InboxFolder,
) -> El {
    el().key(key)
        .role("tab")
        .label(label)
        .help(if count > 0 {
            format!("{label} ({count})")
        } else {
            label.to_string()
        })
        .checked(active)
        .h(24.0)
        .px(7.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if active {
            t.selection
        } else {
            Color::TRANSPARENT
        })
        .hover(t.selection_subtle)
        .on_press(move |s: &mut WatchmanState| {
            s.inbox_folder = folder;
            s.inbox_ext.compose_open = false;
        })
        .child(
            row()
                .center_y()
                .gap(4.0)
                .child(glass_icon(
                    t,
                    glyph,
                    13.0,
                    if active { t.accent } else { t.content_muted },
                ))
                .children((count > 0).then(|| {
                    text(count.to_string())
                        .font(typo::badge())
                        .color(if active { t.content } else { t.content_faint })
                })),
        )
}

fn popover_item<F>(
    t: &WatchmanTheme,
    key: &'static str,
    glyph: &'static Icon,
    label: &'static str,
    on_press: F,
) -> El
where
    F: Fn(&mut WatchmanState) + 'static,
{
    el().key(key)
        .role("menuitem")
        .label(label)
        .w_full()
        .h(28.0)
        .px(8.0)
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(Color::TRANSPARENT)
        .hover(t.selection_subtle)
        .on_press(on_press)
        .child(
            row()
                .w_full()
                .h_full()
                .center_y()
                .gap(8.0)
                .child(glass_icon(t, glyph, 14.0, t.content_secondary))
                .child(
                    text(label)
                        .font(typo::small())
                        .color(t.content)
                        .truncate(),
                ),
        )
}
