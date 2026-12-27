//! Watchman's translucent glass ProjectRail (`240px`), CompactProjectRail (`48px`),
//! and exact `SettingsNav` (`SettingsRail.tsx`: App / Agents / Workspace groups + Back).

#![forbid(unsafe_code)]

use rune::{El, Icon, LoopSpec, ScrollSpec, col, el, icon, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{badge, glass_icon, icon_button, incord_wordmark, neu_outset};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::project_menu;

use crate::state::{
    CollapsedRailMode, Page, SETTINGS_SECTIONS, SettingsGroup, SettingsSection, WatchmanState,
};

struct NavEntry {
    key: &'static str,
    label: &'static str,
    glyph: &'static Icon,
    page: Option<Page>,
    shortcut: Option<&'static str>,
}

const NAV_ENTRIES: [NavEntry; 9] = [
    NavEntry { key: "nav-search", label: "Search", glyph: &ic::SEARCH, page: None, shortcut: Some("Ctrl+K") },
    NavEntry { key: "nav-inbox", label: "Inbox", glyph: &ic::INBOX, page: Some(Page::Inbox), shortcut: None },
    NavEntry { key: "nav-automations", label: "Automations", glyph: &ic::ZAP, page: Some(Page::Automations), shortcut: None },
    NavEntry { key: "nav-memory", label: "Memory", glyph: &ic::BRAIN, page: Some(Page::Memory), shortcut: None },
    NavEntry { key: "nav-network", label: "Network", glyph: &ic::GLOBE, page: Some(Page::Network), shortcut: None },
    NavEntry { key: "nav-chat", label: "Chat", glyph: &ic::MESSAGE_SQUARE, page: Some(Page::Chat), shortcut: None },
    NavEntry { key: "nav-design", label: "Design", glyph: &ic::PALETTE, page: Some(Page::Design), shortcut: None },
    NavEntry { key: "nav-agents", label: "Agents", glyph: &ic::BOT, page: Some(Page::Agents), shortcut: None },
    NavEntry { key: "nav-company", label: "Company", glyph: &ic::BUILDING, page: Some(Page::Company), shortcut: None },
];

pub fn section_icon(sec: SettingsSection) -> &'static Icon {
    match sec {
        SettingsSection::General => &ic::SLIDERS,
        SettingsSection::Profile => &ic::USER,
        SettingsSection::Dna => &ic::DNA,
        SettingsSection::Appearance => &ic::PALETTE,
        SettingsSection::Keybindings => &ic::KEYBOARD,
        SettingsSection::Phones => &ic::SMARTPHONE,
        SettingsSection::Permissions => &ic::LOCK,
        SettingsSection::Agents => &ic::GAUGE,
        SettingsSection::Chat => &ic::MESSAGE_SQUARE,
        SettingsSection::Design => &ic::PALETTE,
        SettingsSection::Research => &ic::SEARCH,
        SettingsSection::Voice => &ic::MIC,
        SettingsSection::Gestures => &ic::SPARKLES,
        SettingsSection::LocalModels => &ic::DATABASE,
        SettingsSection::Providers => &ic::BOT,
        SettingsSection::Skills => &ic::SPARKLES,
        SettingsSection::Plugins => &ic::ZAP,
        SettingsSection::Guards => &ic::SHIELD,
        SettingsSection::Rules => &ic::LIST_BULLET,
        SettingsSection::Account => &ic::USER,
        SettingsSection::Services => &ic::DASHBOARD_SQUARE,
        SettingsSection::ProjectSites => &ic::GLOBE,
        SettingsSection::ProjectSecrets => &ic::KEY,
        SettingsSection::Connectors => &ic::PLUG,
        SettingsSection::Companies => &ic::BUILDING,
        SettingsSection::Team => &ic::USERS,
        SettingsSection::Inbox => &ic::INBOX,
        SettingsSection::Archive => &ic::ARCHIVE,
        SettingsSection::Worktrees => &ic::GIT_BRANCH,
    }
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    // Just like Watchman's `Sidebar.tsx`: Settings lives in the rail slot even if rail was folded.
    if s.settings_open {
        return settings_rail(s, t);
    }
    if s.rail_open {
        full_rail(s, t, kit, overlays)
    } else if s.collapsed_rail_mode == CollapsedRailMode::Compact {
        compact_rail(s, t)
    } else {
        el().key("rail-hidden").w(0.0).h_full()
    }
}

fn apply_sidebar_glass(panel: El, t: &WatchmanTheme) -> El {
    // Inherits the single global `watchman-window` glass background cleanly with zero double-compositing.
    panel.fill(t.rail_bg)
}

/// Exact `SettingsNav` (`SettingsRail.tsx`): App, Agents, Workspace groups + Back button.
fn settings_rail(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let header = row()
        .key("settings-rail-top")
        .w_full()
        .h(dim::TITLEBAR_H)
        .px(12.0)
        .center_y()
        .justify_between()
        .window_drag()
        .child(
            row()
                .center_y()
                .gap(7.0)
                .child(glass_icon(t, &ic::INCORD_MARK, 16.0, t.logo))
                .child(text("Settings").font(typo::title()).color(t.content)),
        )
        .child(rail_icon_btn(
            t,
            "settings-theme-btn",
            "Toggle light/dark theme",
            if t.dark { &ic::SUN } else { &ic::MOON },
            |s, tx| s.toggle_theme(tx),
        ));

    let query = s.settings_search.text.trim().to_lowercase();
    let mut groups_col = col()
        .key("settings-nav-scroll")
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .px(8.0)
        .py(10.0)
        .gap(16.0);

    for group in SettingsGroup::ALL {
        let mut items = col().gap(1.0);
        let mut count = 0usize;
        for meta in SETTINGS_SECTIONS.iter().filter(|m| m.group == group) {
            if !query.is_empty()
                && !meta.label.to_lowercase().contains(&query)
                && !meta.description.to_lowercase().contains(&query)
            {
                continue;
            }
            count += 1;
            let sec = meta.id;
            let active = s.settings_section == sec;
            items = items.child(
                row()
                    .key(format!("set-sec-{:?}", sec))
                    .role("button")
                    .label(meta.label)
                    .w_full()
                    .h(30.0)
                    .px(8.0)
                    .gap(8.0)
                    .center_y()
                    .radius(dim::RADIUS_CHIP)
                    .fill(if active { t.selection } else { rune::Color::TRANSPARENT })
                    .hover(t.selection_subtle)
                    .press(t.selection_strong)
                    .on_press(move |s: &mut WatchmanState| s.select_settings_section(sec))
                    .child(glass_icon(t, section_icon(sec), 15.0, if active { t.content } else { t.content_muted }))
                    .child(
                        text(meta.label)
                            .font(typo::label())
                            .color(if active { t.content } else { t.content_secondary })
                            .truncate(),
                    ),
            );
        }
        if count > 0 {
            groups_col = groups_col.child(
                col()
                    .gap(4.0)
                    .child(
                        el().px(8.0)
                            .pb(2.0)
                            .child(text(group.label()).font(typo::section_title()).color(t.content_faint)),
                    )
                    .child(items),
            );
        }
    }

    let back_footer = col()
        .key("settings-rail-footer")
        .child(el().w_full().h(t.hair).fill(t.stroke))
        .child(
            col().padding(8.0).child(
                row()
                    .key("settings-back")
                    .role("button")
                    .label("Back")
                    .w_full()
                    .h(32.0)
                    .px(8.0)
                    .gap(8.0)
                    .center_y()
                    .radius(dim::RADIUS_CHIP)
                    .hover(t.selection_subtle)
                    .press(t.selection_strong)
                    .on_press(|s: &mut WatchmanState| s.close_settings())
                    .child(glass_icon(t, &ic::ARROW_LEFT, 15.0, t.content_muted))
                    .child(text("Back").font(typo::label()).color(t.content_secondary)),
            ),
        );

    let panel = apply_sidebar_glass(
        col()
            .key("settings-rail")
            .w(dim::PROJECT_RAIL_W)
            .h_full()
            .child(header)
            .child(el().w_full().h(t.hair).fill(t.stroke))
            .child(groups_col)
            .child(back_footer),
        t,
    );

    row()
        .key("settings-rail-wrap")
        .h_full()
        .child(panel)
        .child(el().w(t.hair).h_full().fill(t.stroke))
}

fn full_rail(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let theme_glyph = if t.dark { &ic::SUN } else { &ic::MOON };
    let fold_glyph = if s.menu_folded { &ic::UNFOLD } else { &ic::FOLD };

    // Top 40px drag header with rail fold / history arrows matching `RailTopBar`
    let top_bar = row()
        .key("rail-topbar")
        .w_full()
        .h(dim::TITLEBAR_H)
        .px(10.0)
        .center_y()
        .justify_between()
        .window_drag()
        .child(
            row()
                .center_y()
                .gap(2.0)
                .child(rail_icon_btn_enabled(t, "rail-back", "Back", &ic::CHEVRON_LEFT, s.can_go_back(), |s, _| {
                    s.go_back();
                }))
                .child(rail_icon_btn_enabled(t, "rail-fwd", "Forward", &ic::CHEVRON_RIGHT, s.can_go_forward(), |s, _| {
                    s.go_forward();
                })),
        )
        .child(rail_icon_btn(t, "rail-collapse", "Collapse project rail", &ic::PANEL_LEFT, |s, _| {
            s.rail_open = false;
        }));

    // Brand row (`RailBrandMenu` in `RailPageMenu.tsx` 1:1):
    // Row 1: exact `IncordWordmark` (cut-gap INCORD + animated orange cut light) + ThemeSwitch + Fold button
    //        (NO swirl mark beside it on the expanded rail — swirl shows on collapsed rail only!)
    // Row 2: full-width `WATCHMAN` · `BETA` · `v0.1.0`
    let brand = col()
        .key("rail-brand")
        .px(12.0)
        .pt(2.0)
        .pb(8.0)
        .gap(5.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(4.0)
                .child(incord_wordmark(t, 18.0))
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(2.0)
                        .child(rail_icon_btn(t, "rail-theme", "Toggle light/dark theme", theme_glyph, |s, tx| {
                            s.toggle_theme(tx);
                        }))
                        .child(rail_icon_btn(t, "rail-fold", "Fold menu", fold_glyph, |s, _| {
                            s.menu_folded = !s.menu_folded;
                        })),
                ),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(text("WATCHMAN").font(typo::brand_sub()).color(t.accent))
                .child(badge(t, "BETA", t.accent))
                .child(text("v0.1.0").font(typo::mono()).color(t.content_faint)),
        );

    let unread = s.unread_inbox_count();
    let nav_menu = if s.menu_folded {
        let mut strip = row().key("rail-menu-folded").px(8.0).pb(8.0).gap(2.0).center_y();
        for entry in &NAV_ENTRIES {
            let active = entry.page == Some(s.page) || (entry.page.is_none() && s.search_open);
            let show_dot = entry.page == Some(Page::Inbox) && unread > 0;
            strip = strip.child(folded_nav_icon(t, entry, active, show_dot));
        }
        strip
    } else {
        let mut list = col().key("rail-menu-full").px(8.0).pb(8.0).gap(1.0);
        for entry in &NAV_ENTRIES {
            let active = entry.page == Some(s.page) || (entry.page.is_none() && s.search_open);
            let show_dot = entry.page == Some(Page::Inbox) && unread > 0;
            list = list.child(nav_row(t, entry, active, show_dot));
        }
        list
    };

    let (pinned_indices, grouped_sections, other_indices) = s.grouped_rail_projects();
    let has_groups = !grouped_sections.is_empty();
    let total_visible = pinned_indices.len()
        + grouped_sections.iter().map(|(_, m)| m.len()).sum::<usize>()
        + other_indices.len();

    let mut sections = col()
        .key("rail-sections")
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .px(8.0)
        .py(8.0)
        .gap(12.0);

    let in_blank_new_proj = s.is_in_blank_new_project();
    let has_blank_new_proj = s
        .sessions
        .iter()
        .any(|sess| sess.is_new_project && sess.project_path.trim().is_empty());

    if !pinned_indices.is_empty() {
        let mut pinned_col = col().key("rail-pinned-projects").gap(2.0);
        for idx in &pinned_indices {
            let project = &s.engine.projects[*idx];
            let selected = s.page == Page::Workspace && !in_blank_new_proj && s.active_project == *idx;
            pinned_col = pinned_col.child(project_row(s, t, kit, overlays, *idx, project, selected));
        }
        sections = sections.child(
            col()
                .key("rail-sec-pinned")
                .gap(4.0)
                .child(section_header(t, "PINNED", pinned_indices.len(), false))
                .child(pinned_col),
        );
    }

    if has_groups {
        let mut groups_col = col().key("rail-groups-list").gap(4.0);
        for (gidx, (group, member_indices)) in grouped_sections.iter().enumerate() {
            let grp_color = s.group_color(group);
            let (_, grp_mascot) = s.group_mascot(group);
            let gid_toggle = group.id.clone();
            let gid_add_proj = group.id.clone();
            let gid_empty_add = group.id.clone();
            let grp_menu = project_menu::group_trigger_and_popover(s, t, kit, overlays, gidx, group);

            let mark = if group.collapsed {
                icon(grp_mascot, 13.0).color(grp_color)
            } else {
                glass_icon(t, &ic::CHEVRON_DOWN, 12.5, t.content_faint)
            };

            let hdr = row()
                .key(format!("rail-grp-hdr-{gidx}"))
                .role("button")
                .label(format!("{} ({})", group.name, member_indices.len()))
                .w_full()
                .h(28.0)
                .pl(6.0)
                .pr(4.0)
                .gap(6.0)
                .center_y()
                .justify_between()
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| s.toggle_group_collapsed(gid_toggle.clone()))
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(6.0)
                        .clip_x()
                        .child(mark)
                        .child(
                            el().grow(1.0).min_w(0.0).clip_x().child(
                                text(group.name.clone())
                                    .font(typo::label())
                                    .color(t.content_secondary)
                                    .truncate(),
                            ),
                        )
                        .child(
                            text(member_indices.len().to_string())
                                .font(typo::small())
                                .color(t.content_faint),
                        ),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(2.0)
                        .child(icon_button(
                            t,
                            format!("rail-grp-add-proj-{gidx}"),
                            &ic::PLUS,
                            "Add project folder to group",
                            20.0,
                            false,
                            false,
                            move |s: &mut WatchmanState| {
                                s.add_project_folder_dialog(Some(gid_add_proj.clone()));
                            },
                        ))
                        .child(grp_menu),
                );

            let mut grp_block = col().key(format!("rail-grp-{gidx}")).gap(2.0).child(hdr);
            if !group.collapsed {
                if member_indices.is_empty() {
                    grp_block = grp_block.child(
                        row()
                            .key(format!("rail-grp-empty-add-{gidx}"))
                            .role("button")
                            .pl(20.0)
                            .py(3.0)
                            .gap(5.0)
                            .center_y()
                            .radius(dim::RADIUS_CHIP)
                            .hover(t.selection_subtle)
                            .on_press(move |s: &mut WatchmanState| {
                                s.add_project_folder_dialog(Some(gid_empty_add.clone()));
                            })
                            .child(glass_icon(t, &ic::PLUS, 11.0, t.content_faint))
                            .child(
                                text("Add project to group…")
                                    .font(typo::small())
                                    .color(t.content_faint),
                            ),
                    );
                } else {
                    let mut members_col = col().pl(10.0).gap(2.0);
                    for idx in member_indices {
                        let project = &s.engine.projects[*idx];
                        let selected =
                            s.page == Page::Workspace && !in_blank_new_proj && s.active_project == *idx;
                        members_col = members_col
                            .child(project_row(s, t, kit, overlays, *idx, project, selected));
                    }
                    grp_block = grp_block.child(members_col);
                }
            }
            groups_col = groups_col.child(grp_block);
        }

        sections = sections.child(
            col()
                .key("rail-sec-groups")
                .gap(4.0)
                .child(section_header(t, "GROUPS", grouped_sections.len(), true))
                .child(groups_col),
        );
    }

    let mut projects_col = col().key("rail-projects").gap(2.0);
    if has_blank_new_proj {
        let selected = s.page == Page::Workspace && in_blank_new_proj;
        let blank_row = row()
            .key("proj-blank-new")
            .role("button")
            .label("New project")
            .w_full()
            .h(32.0)
            .pl(8.0)
            .pr(6.0)
            .gap(7.0)
            .center_y()
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(rune::Color::TRANSPARENT)
            .hover(t.selection_subtle)
            .on_press(|s: &mut WatchmanState| s.start_new_blank_project_session())
            .child(glass_icon(t, &ic::SPARKLES, 14.0, t.accent))
            .child(
                el().grow(1.0).min_w(0.0).clip_x().child(
                    text("New project")
                        .font(typo::label())
                        .color(if selected { t.content } else { t.content_secondary })
                        .truncate(),
                ),
            );
        projects_col = projects_col.child(if selected {
            neu_outset(blank_row, t, dim::RADIUS_CHIP)
        } else {
            blank_row
        });
    }
    for idx in &other_indices {
        let project = &s.engine.projects[*idx];
        let selected = s.page == Page::Workspace && !in_blank_new_proj && s.active_project == *idx;
        projects_col = projects_col.child(project_row(s, t, kit, overlays, *idx, project, selected));
    }

    let others_title = if pinned_indices.is_empty() && !has_groups {
        "PROJECTS"
    } else {
        "OTHERS"
    };
    sections = sections.child(
        col()
            .key("rail-sec-others")
            .gap(4.0)
            .child(section_header(
                t,
                others_title,
                if pinned_indices.is_empty() && !has_groups {
                    total_visible
                } else {
                    other_indices.len()
                },
                !has_groups,
            ))
            .child(projects_col),
    );

    let footer = col()
        .key("rail-footer")
        .child(el().w_full().h(t.hair).fill(t.stroke))
        .child(
            col().padding(8.0).child(
                row()
                    .key("nav-settings")
                    .role("button")
                    .label("Settings (Ctrl+,)")
                    .w_full()
                    .h(32.0)
                    .px(8.0)
                    .gap(8.0)
                    .center_y()
                    .justify_between()
                    .radius(dim::RADIUS_CHIP)
                    .hover(t.selection_subtle)
                    .press(t.selection_strong)
                    .on_press(|s: &mut WatchmanState| s.open_settings(s.settings_section))
                    .child(
                        row()
                            .center_y()
                            .gap(8.0)
                            .child(glass_icon(t, &ic::SETTINGS, 15.0, t.content_muted))
                            .child(text("Settings").font(typo::label()).color(t.content_secondary)),
                    )
                    .child(text("Ctrl+,").font(typo::small()).color(t.content_faint)),
            ),
        );

    let panel = apply_sidebar_glass(
        col()
            .key("project-rail")
            .w(dim::PROJECT_RAIL_W)
            .h_full()
            .child(top_bar)
            .child(brand)
            .child(nav_menu)
            .child(el().w_full().h(t.hair).fill(t.stroke))
            .child(sections)
            .child(footer),
        t,
    );

    row()
        .key("project-rail-wrap")
        .h_full()
        .child(panel)
        .child(el().w(t.hair).h_full().fill(t.stroke))
}

fn compact_rail(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let unread = s.unread_inbox_count();
    let theme_glyph = if t.dark { &ic::SUN } else { &ic::MOON };

    let mut stack = col().key("compact-nav").grow(1.0).items_center().gap(4.0).pt(6.0);
    for entry in &NAV_ENTRIES {
        let active = entry.page == Some(s.page) || (entry.page.is_none() && s.search_open);
        let show_dot = entry.page == Some(Page::Inbox) && unread > 0;
        stack = stack.child(compact_icon_btn(t, entry, active, show_dot));
    }

    let panel = apply_sidebar_glass(
        col()
            .key("compact-rail")
            .w(dim::COMPACT_RAIL_W)
            .h_full()
            .items_center()
            .py(8.0)
            .gap(6.0)
            .child(
                el().key("compact-logo")
                    .role("button")
                    .label("Expand sidebar")
                    .size(32.0, 32.0)
                    .center()
                    .radius(dim::RADIUS_CHIP)
                    .hover(t.selection_subtle)
                    .on_press(|s: &mut WatchmanState| s.rail_open = true)
                    .child(
                        el().key("compact-logo-spin")
                            .size(24.0, 24.0)
                            .center()
                            .looping(
                                LoopSpec::rotation(
                                    if s.sessions.iter().any(|sess| sess.busy) { 1.4 } else { 6.0 },
                                )
                                .essential(true),
                            )
                            .child(glass_icon(t, &ic::INCORD_MARK, 24.0, t.logo)),
                    ),
            )
            .child(el().w(24.0).h(t.hair).fill(t.stroke))
            .child(stack)
            .child(
                col()
                    .items_center()
                    .gap(4.0)
                    .child(rail_icon_btn(t, "compact-theme", "Toggle theme", theme_glyph, |s, tx| {
                        s.toggle_theme(tx);
                    }))
                    .child(
                        el().key("compact-settings")
                            .role("button")
                            .label("Settings")
                            .size(32.0, 32.0)
                            .center()
                            .radius(dim::RADIUS_CHIP)
                            .hover(t.selection_subtle)
                            .on_press(|s: &mut WatchmanState| s.open_settings(s.settings_section))
                            .child(glass_icon(t, &ic::SETTINGS, 16.0, t.content_muted)),
                    ),
            ),
        t,
    );

    row()
        .key("compact-rail-wrap")
        .h_full()
        .child(panel)
        .child(el().w(t.hair).h_full().fill(t.stroke))
}

fn nav_row(t: &WatchmanTheme, entry: &NavEntry, active: bool, dot: bool) -> El {
    let page = entry.page;
    let mut trailing = row().center_y().gap(6.0);
    if dot {
        trailing = trailing.child(el().size(6.0, 6.0).radius(3.0).fill(t.accent));
    }
    if let Some(sc) = entry.shortcut {
        trailing = trailing.child(text(sc).font(typo::small()).color(t.content_faint));
    }
    let item = row()
        .key(entry.key)
        .role("button")
        .label(entry.label)
        .w_full()
        .h(30.0)
        .px(8.0)
        .center_y()
        .justify_between()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(rune::Color::TRANSPARENT)
        .hover(t.selection_subtle)
        .press(t.selection_strong)
        .on_press(move |s: &mut WatchmanState| match page {
            Some(p) => s.navigate(p),
            None => s.search_open = true,
        })
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(glass_icon(t, entry.glyph, 15.0, if active { t.content } else { t.content_muted }))
                .child(text(entry.label).font(typo::label()).color(if active { t.content } else { t.content_secondary })),
        )
        .child(trailing);
    if active {
        neu_outset(item, t, dim::RADIUS_CHIP)
    } else {
        item
    }
}

fn folded_nav_icon(t: &WatchmanTheme, entry: &NavEntry, active: bool, dot: bool) -> El {
    let page = entry.page;
    let mut cell = el()
        .key(entry.key)
        .role("button")
        .label(entry.label)
        .size(24.0, 28.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .fill(if active { t.selection } else { rune::Color::TRANSPARENT })
        .hover(t.selection_subtle)
        .on_press(move |s: &mut WatchmanState| match page {
            Some(p) => s.navigate(p),
            None => s.search_open = true,
        })
        .child(glass_icon(t, entry.glyph, 14.0, if active { t.content } else { t.content_muted }));
    if dot {
        cell = cell.child(el().absolute(17.0, 5.0).size(5.0, 5.0).radius(2.5).fill(t.accent));
    }
    cell
}

fn compact_icon_btn(t: &WatchmanTheme, entry: &NavEntry, active: bool, dot: bool) -> El {
    let page = entry.page;
    let mut cell = el()
        .key(entry.key)
        .role("button")
        .label(entry.label)
        .size(32.0, 32.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .fill(if active { t.selection } else { rune::Color::TRANSPARENT })
        .hover(t.selection_subtle)
        .on_press(move |s: &mut WatchmanState| match page {
            Some(p) => s.navigate(p),
            None => s.search_open = true,
        })
        .child(glass_icon(t, entry.glyph, 16.0, if active { t.content } else { t.content_muted }));
    if dot {
        cell = cell.child(el().absolute(22.0, 6.0).size(6.0, 6.0).radius(3.0).fill(t.accent));
    }
    cell
}

/// Renders a sidebar section header with item count and optional New Project / Add Project actions.
/// Topic: project rail ui
fn section_header(t: &WatchmanTheme, title: &'static str, count: usize, show_add_group: bool) -> El {
    let mut right = row()
        .center_y()
        .gap(4.0)
        .child(text(count.to_string()).font(typo::small()).color(t.content_faint));
    if show_add_group {
        right = right
            .child(icon_button(
                t,
                "rail-new-project-btn",
                &ic::SPARKLES,
                "New project (blank session)",
                20.0,
                false,
                false,
                |s: &mut WatchmanState| s.start_new_blank_project_session(),
            ))
            .child(icon_button(
                t,
                "rail-add-project-btn",
                &ic::PLUS,
                "Add project (local or GitHub)",
                20.0,
                false,
                false,
                |s: &mut WatchmanState| s.add_project_folder_dialog(None),
            ))
            .child(icon_button(
                t,
                "rail-new-group-btn",
                &ic::FOLDER_PLUS,
                "New project group",
                20.0,
                false,
                false,
                |s: &mut WatchmanState| s.create_project_group(None),
            ));
    }
    row()
        .w_full()
        .px(6.0)
        .center_y()
        .justify_between()
        .child(text(title).font(typo::section_title()).color(t.content_faint))
        .child(right)
}

fn project_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    idx: usize,
    p: &watchman_engine::ProjectItem,
    selected: bool,
) -> El {
    let display_name = s.project_display_name(p);
    let muted = s.is_project_muted(&p.path);
    let menu_btn = project_menu::trigger_and_popover(s, t, kit, overlays, idx, p);

    let mut trailing = row().center_y().gap(4.0);
    if muted {
        trailing = trailing.child(glass_icon(t, &ic::BELL_OFF, 11.5, t.content_faint));
    }
    if p.additions > 0 {
        trailing = trailing.child(text(format!("+{}", p.additions)).font(typo::mono()).color(t.sage));
    }
    if p.deletions > 0 {
        trailing = trailing.child(text(format!("-{}", p.deletions)).font(typo::mono()).color(t.danger));
    }
    trailing = trailing.child(menu_btn);

    let row_el = row()
        .key(format!("proj-{idx}"))
        .role("button")
        .label(display_name.clone())
        .w_full()
        .h(32.0)
        .pl(8.0)
        .pr(4.0)
        .gap(4.0)
        .center_y()
        .justify_between()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(rune::Color::TRANSPARENT)
        .hover(t.selection_subtle)
        .on_press(move |s: &mut WatchmanState| {
            s.select_project(idx);
            s.navigate(Page::Workspace);
        })
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(7.0)
                .clip_x()
                .child(project_menu::project_mark(s, t, &p.path, 14.0))
                .child(
                    el().grow(1.0).min_w(0.0).clip_x().child(
                        text(display_name)
                            .font(typo::label())
                            .color(if selected { t.content } else { t.content_secondary })
                            .truncate(),
                    ),
                ),
        )
        .child(trailing);
    if selected {
        neu_outset(row_el, t, dim::RADIUS_CHIP)
    } else {
        row_el
    }
}

fn rail_icon_btn(
    t: &WatchmanTheme,
    key: &'static str,
    label: &'static str,
    glyph: &'static Icon,
    on_press: fn(&mut WatchmanState, &mut rune::Tx),
) -> El {
    el().key(key)
        .role("button")
        .label(label)
        .help(label)
        .size(26.0, 26.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .hover(t.selection_subtle)
        .press(t.selection_strong)
        .on_press(on_press)
        .child(glass_icon(t, glyph, 14.0, t.content_muted))
}

fn rail_icon_btn_enabled(
    t: &WatchmanTheme,
    key: &'static str,
    label: &'static str,
    glyph: &'static Icon,
    enabled: bool,
    on_press: fn(&mut WatchmanState, &mut rune::Tx),
) -> El {
    let mut b = el()
        .key(key)
        .role("button")
        .label(label)
        .help(label)
        .size(26.0, 26.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP);
    if enabled {
        b = b.hover(t.selection_subtle).press(t.selection_strong).on_press(on_press);
    }
    b.child(glass_icon(
        t,
        glyph,
        14.0,
        if enabled { t.content_secondary } else { t.content_faint },
    ))
}
