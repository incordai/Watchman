//! Settings › Companies: 7 left-aligned icon tabs (`Companies`, `Departments`, `Board`,
//! `Permissions`, `Policies`, `Sources`, `Connections`) — all Coming Soon (no API calls yet).

#![forbid(unsafe_code)]

use rune::{El, Icon, col, el, row, text};
use watchman_icons as ic;
use watchman_kit::{SettingsTabDef, badge, glass_card, glass_icon, settings_tabs};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{CompaniesSettingsTab, WatchmanState};

pub fn view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let tabs = [
        SettingsTabDef {
            id: "companies",
            label: "Companies",
            icon: &ic::BUILDING,
            description: Some("Create and manage company spaces with isolated memory."),
        },
        SettingsTabDef {
            id: "departments",
            label: "Departments",
            icon: &ic::LAYERS,
            description: Some("Organize teams and specialized departments inside a company."),
        },
        SettingsTabDef {
            id: "board",
            label: "Board",
            icon: &ic::USERS,
            description: Some("Leadership council, decision reviews, and executive sign-offs."),
        },
        SettingsTabDef {
            id: "permissions",
            label: "Permissions",
            icon: &ic::SHIELD,
            description: Some("Role-based access controls across departments and agents."),
        },
        SettingsTabDef {
            id: "policies",
            label: "Policies",
            icon: &ic::FILE_TEXT,
            description: Some("Company-wide operating rules, guardrails, and compliance policies."),
        },
        SettingsTabDef {
            id: "sources",
            label: "Sources",
            icon: &ic::DATABASE,
            description: Some("Knowledge repositories and data feeds feeding company memory."),
        },
        SettingsTabDef {
            id: "connections",
            label: "Connections",
            icon: &ic::PLUG,
            description: Some("Connectors linked to each company and department."),
        },
    ];

    let tab_bar = settings_tabs(
        t,
        "comp-set",
        &tabs,
        s.wp_pages.companies_tab.id(),
        |st: &mut WatchmanState, id| {
            st.wp_pages.companies_tab = CompaniesSettingsTab::from_id(id);
        },
    );

    let (icon, title, summary) = match s.wp_pages.companies_tab {
        CompaniesSettingsTab::Companies => (
            &ic::BUILDING,
            "Companies",
            "Create separate company spaces, each with its own memory boundary, projects, and operating identity.",
        ),
        CompaniesSettingsTab::Departments => (
            &ic::LAYERS,
            "Departments",
            "Split each company into focused departments like Engineering, Growth, Support, and Finance with dedicated agent rosters.",
        ),
        CompaniesSettingsTab::Board => (
            &ic::USERS,
            "Board",
            "Coordinate executive reviews, cross-department approvals, and strategic goals in one leadership board.",
        ),
        CompaniesSettingsTab::Permissions => (
            &ic::SHIELD,
            "Permissions",
            "Control which people and agents can read, write, publish, or approve actions inside each company space.",
        ),
        CompaniesSettingsTab::Policies => (
            &ic::FILE_TEXT,
            "Policies",
            "Define reusable company policies, brand rules, and escalation guardrails automatically enforced for every agent.",
        ),
        CompaniesSettingsTab::Sources => (
            &ic::DATABASE,
            "Sources",
            "Attach docs, repos, databases, and research feeds so every department works from verified company context.",
        ),
        CompaniesSettingsTab::Connections => (
            &ic::PLUG,
            "Connections",
            "Map your Watchman Connectors to specific companies and departments so agents reach only the right accounts.",
        ),
    };

    col()
        .key("settings-companies")
        .w_full()
        .min_w(0.0)
        .gap(16.0)
        .child(tab_bar)
        .child(coming_soon_card(t, s.wp_pages.companies_tab.id(), icon, title, summary))
}

fn coming_soon_card(
    t: &WatchmanTheme,
    tab_id: &str,
    icon: &'static Icon,
    title: &str,
    summary: &str,
) -> El {
    glass_card(
        t,
        col()
            .key(format!("comp-coming-soon-{tab_id}"))
            .w_full()
            .min_w(0.0)
            .padding(24.0)
            .gap(12.0)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .gap(12.0)
                    .child(
                        el().size(40.0, 40.0)
                            .shrink_by(0.0)
                            .center()
                            .radius(10.0)
                            .fill(t.accent.alpha(0.12))
                            .border(t.hair, t.accent.alpha(0.32))
                            .child(glass_icon(t, icon, 18.0, t.accent)),
                    )
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(4.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(8.0)
                                    .child(text(title.to_string()).font(typo::title()).color(t.content))
                                    .child(badge(t, "Coming soon", t.accent)),
                            )
                            .child(
                                text(summary.to_string())
                                    .font(typo::small())
                                    .color(t.content_secondary)
                                    .w_full()
                                    .wrap(),
                            ),
                    ),
            )
            .child(
                text("This Company workspace module is scheduled for an upcoming release. No external connections or configuration are required yet.")
                    .font(typo::small())
                    .color(t.content_faint)
                    .w_full()
                    .wrap(),
            ),
    )
}
