//! Watchman Company Studio:
//! - Left sidebar (`280px`, Automations / Agents-style neumorphic layout):
//!   - Top **Company Selector Dropdown** (`Incord Labs`, `Northstar Media`, `Personal Ventures` +
//!     `+ Create Company…`) + `+` create button
//!   - **Executive Boardroom** card (all departments + **Human CEO Controller**)
//!   - **Departments** roster (`Finance`, `Marketing`, `HR & People`, `Engineering & Ops`,
//!     `Sales & Growth`) — each in a neumorphic box with its colored 8×8 pixel mascot, lead bot
//!     (`CFO Bot`, `CMO Bot`, `People Bot`, `Ops Bot`, `CRO Bot`), Settings gear icon (opens right
//!     pane Settings), and synced Automation On/Off toggle switch.
//! - Right main pane:
//!   - **Executive Boardroom** (`CompanyStudioPane::Boardroom`): multi-department communication
//!     board where department bots coordinate across departments AND escalate approvals to
//!     **You (CEO · Human Controller)**, with inline CEO Approve/Hold controls and a CEO Directive
//!     composer.
//!   - **Department Chat** (`CompanyStudioPane::DeptChat`): Proxy-style header (`Chat | Settings`
//!     tabs + synced Automation On/Off switch), department KPI & thread preview, and copied Proxy
//!     chat composer (`?` voice help, `+` mode popover, model picker, voice/hands-free, send).
//!   - **Department Settings** (`CompanyStudioPane::DeptSettings`): right-pane settings with synced
//!     Automation On/Off switch, Executive Boardroom reporting toggle, and Human CEO Approval Gate.
//!   - **Coming Soon Overlay**: single centered glass-neumorphic card with 60 FPS interactive
//!     touch-reactive Company Studio Dot Art (`DotFieldSim::company_studio()`).

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, Key, ScrollSpec, TextEdit, canvas, col, el, icon, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, chip_button, glass_box, glass_divider, glass_icon,
    glass_popover, glass_textarea, glass_vdivider, icon_button, menu_divider,
    menu_header, menu_item, neu_inset, neu_outset, neu_raised, settings_group, settings_row,
    toggle_switch, wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::pages::workspace::{composer::voice_controls, pickers::model_picker_popover_compact};
use crate::state::{CompanyStudioPane, WatchmanState};

struct CompanyProfile {
    id: &'static str,
    name: &'static str,
    tagline: &'static str,
    ceo_title: &'static str,
    runway: &'static str,
}

const COMPANIES: [CompanyProfile; 3] = [
    CompanyProfile {
        id: "incord-labs",
        name: "Incord Labs",
        tagline: "Local-first AI OS & Watchman",
        ceo_title: "You · CEO (Human Controller)",
        runway: "+$14,820 today · 5 depts active",
    },
    CompanyProfile {
        id: "northstar-media",
        name: "Northstar Media",
        tagline: "Regional News & Digital Publishing",
        ceo_title: "You · CEO (Human Controller)",
        runway: "94k daily readers · 5 depts active",
    },
    CompanyProfile {
        id: "personal-ventures",
        name: "Personal Ventures",
        tagline: "Holdings, Advisory & Investments",
        ceo_title: "You · Managing Partner (Human Controller)",
        runway: "3 active deals · 5 depts active",
    },
];

struct DepartmentDef {
    id: &'static str,
    name: &'static str,
    lead_bot: &'static str,
    mascot: &'static str,
    mission: &'static str,
    status_badge: &'static str,
    c_mid: [u8; 3],
    kpi_label: &'static str,
    kpi_value: &'static str,
    schedule: &'static str,
    guardrail: &'static str,
    quick_prompts: &'static [&'static str],
    sample_reply: &'static str,
}

const DEPARTMENTS: [DepartmentDef; 5] = [
    DepartmentDef {
        id: "finance",
        name: "Finance",
        lead_bot: "CFO Bot",
        mascot: "robot",
        mission: "Daily P&L, cash runway, invoice triage, burn tracking & cloud spend anomaly alerts.",
        status_badge: "+11.4% WoW",
        c_mid: [0x10, 0xB9, 0x81],
        kpi_label: "Today Net",
        kpi_value: "+$14,820",
        schedule: "Daily 8:00 AM",
        guardrail: "Payments over $500 require Human CEO sign-off",
        quick_prompts: &[
            "Summarize today's P&L and cash runway",
            "Review cloud GPU spend spike with Ops",
            "Approve 20% launch promo budget cap",
        ],
        sample_reply: "Daily P&L closed at +$14,820 net (+11.4% WoW). I flagged the 8% GPU uptick to Ops Bot and queued the promo budget check for your CEO review.",
    },
    DepartmentDef {
        id: "marketing",
        name: "Marketing",
        lead_bot: "CMO Bot",
        mascot: "dino",
        mission: "Ready-to-post X threads, LinkedIn launches, SEO briefs, newsletters & growth campaigns.",
        status_badge: "3 Drafts Ready",
        c_mid: [0xD9, 0x77, 0x57],
        kpi_label: "Queue Score",
        kpi_value: "94 / 100",
        schedule: "Every 4h",
        guardrail: "Public posts & ad spend require Human CEO approval",
        quick_prompts: &[
            "Show the 3 launch drafts queued for today",
            "Adjust launch thread tone for technical founders",
            "Sync promo messaging with CFO Bot",
        ],
        sample_reply: "Three launch pieces (X thread, LinkedIn story, weekly digest) are scored and staged. Waiting on your CEO green light before publishing.",
    },
    DepartmentDef {
        id: "hr",
        name: "HR & People",
        lead_bot: "People Bot",
        mascot: "cat",
        mission: "Candidate screening, interview scheduling, onboarding flows & team pulse check-ins.",
        status_badge: "4 Top Matches",
        c_mid: [0x8B, 0x5C, 0xF6],
        kpi_label: "Shortlisted",
        kpi_value: "4 / 14",
        schedule: "Daily 9:00 AM",
        guardrail: "Offer letters & external outreach require Human CEO approval",
        quick_prompts: &[
            "Compare top 4 Senior Rust applicants",
            "Lock interview slots on my Thursday calendar",
            "Draft onboarding checklist for next hire",
        ],
        sample_reply: "Screened 14 Senior Rust candidates — 4 scored above 90%. Pre-matched 3 founder interview windows for your approval.",
    },
    DepartmentDef {
        id: "ops",
        name: "Engineering & Ops",
        lead_bot: "Ops Bot",
        mascot: "invader",
        mission: "Uptime SLA, cloud spend optimization, CI health, incident triage & release checklists.",
        status_badge: "99.98% SLA",
        c_mid: [0x0E, 0xA5, 0xE9],
        kpi_label: "Savings Found",
        kpi_value: "$410 / mo",
        schedule: "Real-Time",
        guardrail: "Production deploys & infra rules require Human CEO approval",
        quick_prompts: &[
            "Inspect the 2 warm staging GPU instances",
            "Run pre-release uptime & CI checklist",
            "Draft auto-idle cost policy for staging",
        ],
        sample_reply: "All production nodes are healthy at 99.98% SLA. Auto-idle policy for 2 warm staging GPU boxes is ready — saves ~$410/mo upon your CEO sign-off.",
    },
    DepartmentDef {
        id: "sales",
        name: "Sales & Growth",
        lead_bot: "CRO Bot",
        mascot: "rocket",
        mission: "Inbound lead scoring, follow-up drafts, enterprise demo prep & pipeline velocity.",
        status_badge: "6 Warm Leads",
        c_mid: [0xF5, 0x9E, 0x0B],
        kpi_label: "Pipeline",
        kpi_value: "$86,400",
        schedule: "Every 2h",
        guardrail: "Custom pricing & enterprise quotes require Human CEO sign-off",
        quick_prompts: &[
            "Rank the 6 warm enterprise leads by close likelihood",
            "Prepare discovery call brief for top prospect",
            "Draft follow-up emails for stalled quotes",
        ],
        sample_reply: "Six warm inbound leads ($86,400 weighted pipeline) are enriched and scored. Two enterprise proposals are awaiting CEO discount approval.",
    },
];

struct BoardroomEntry {
    dept_id: &'static str,
    to_label: &'static str,
    time: &'static str,
    tag: &'static str,
    body: &'static str,
    needs_ceo_action: Option<&'static str>,
}

struct BoardroomTopic {
    id: &'static str,
    title: &'static str,
    summary: &'static str,
    pending_ceo: &'static str,
    entries: &'static [BoardroomEntry],
}

const BOARDROOM_TOPICS: [BoardroomTopic; 3] = [
    BoardroomTopic {
        id: "morning-brief",
        title: "Morning Executive Brief",
        summary: "Cross-department sync across Finance, Ops, Marketing, HR & Sales with Human CEO approval gates.",
        pending_ceo: "3 CEO approvals",
        entries: &[
            BoardroomEntry {
                dept_id: "finance",
                to_label: "@Ops @CEO",
                time: "09:12",
                tag: "Daily P&L",
                body: "Daily P&L closed at +$14,820 net (+11.4% WoW). Revenue hit $18,450 vs $3,630 spend. Cloud GPU spend ticked up 8% overnight — flagging @Ops for root cause.",
                needs_ceo_action: None,
            },
            BoardroomEntry {
                dept_id: "ops",
                to_label: "@Finance @CEO (Approval)",
                time: "09:13",
                tag: "Cost Fix",
                body: "Confirmed: 2 staging GPU boxes stayed warm overnight. Drafted an auto-idle shutdown policy after 20 min inactivity — saves ~$410/mo. Waiting on CEO approval to apply.",
                needs_ceo_action: Some("Apply staging GPU auto-idle rule (-$410/mo)"),
            },
            BoardroomEntry {
                dept_id: "marketing",
                to_label: "@Finance @CEO (Approval)",
                time: "09:15",
                tag: "Content Queue",
                body: "Launch X thread + LinkedIn breakdown + visual carousel are queued for 10:00 AM. @Finance verified the 20% launch promo cap fits margin targets. Ready for CEO sign-off.",
                needs_ceo_action: Some("Approve 10:00 AM launch posts & 20% promo"),
            },
            BoardroomEntry {
                dept_id: "hr",
                to_label: "@CEO (Approval)",
                time: "09:18",
                tag: "Hiring Pulse",
                body: "Screened 14 Senior Rust applicants — 4 scored above 90%. Pre-matched 3 founder interview slots on Thursday afternoon for your confirmation.",
                needs_ceo_action: Some("Confirm 3 Rust candidate interview slots"),
            },
        ],
    },
    BoardroomTopic {
        id: "launch-budget",
        title: "Launch & Budget Sign-Off",
        summary: "Sales, Marketing, and Finance aligning Q3 enterprise pricing, promo caps, and launch KPIs.",
        pending_ceo: "2 CEO approvals",
        entries: &[
            BoardroomEntry {
                dept_id: "sales",
                to_label: "@Finance @CEO (Approval)",
                time: "10:20",
                tag: "Enterprise Quote",
                body: "Two 50-seat enterprise teams requested annual billing with a 15% multi-year discount ($42,000 ACV combined). Passing margin check to @Finance and escalating final discount to @CEO.",
                needs_ceo_action: Some("Approve 15% annual discount ($42k ACV)"),
            },
            BoardroomEntry {
                dept_id: "finance",
                to_label: "@Sales @CEO",
                time: "10:22",
                tag: "Margin Verified",
                body: "Gross margin stays at 84.2% even with the 15% annual discount and improves upfront cash flow by +$42k. Recommended for CEO sign-off.",
                needs_ceo_action: None,
            },
            BoardroomEntry {
                dept_id: "marketing",
                to_label: "@Sales @CEO (Approval)",
                time: "10:26",
                tag: "Case Study",
                body: "Prepared co-marketing landing page and enterprise one-pager for @Sales's calls this afternoon. Requesting CEO review on headline claims.",
                needs_ceo_action: Some("Approve enterprise one-pager copy"),
            },
        ],
    },
    BoardroomTopic {
        id: "hiring-ops",
        title: "Hiring & Ops Review",
        summary: "Engineering & Ops coordinating infra capacity and onboarding environments with HR & People.",
        pending_ceo: "1 CEO approval",
        entries: &[
            BoardroomEntry {
                dept_id: "hr",
                to_label: "@Ops @Finance",
                time: "11:05",
                tag: "Onboarding",
                body: "Top Rust finalist is available to start in 2 weeks. @Ops please verify dev sandbox provisioning, @Finance confirm contractor-to-full-time budget line.",
                needs_ceo_action: None,
            },
            BoardroomEntry {
                dept_id: "ops",
                to_label: "@HR @CEO (Approval)",
                time: "11:08",
                tag: "Access & SLA",
                body: "Zero-trust repo access template and hardware provisioning checklist are ready. Needs Human CEO sign-off to unlock repository invite policy.",
                needs_ceo_action: Some("Approve new-hire repo access template"),
            },
        ],
    },
];

fn rgb(c: [u8; 3]) -> Color {
    Color::srgb_u8(c[0], c[1], c[2])
}

fn active_company(s: &WatchmanState) -> &'static CompanyProfile {
    let idx = s.ac.selected_company_idx.min(COMPANIES.len() - 1);
    &COMPANIES[idx]
}

fn find_dept(id: &str) -> &'static DepartmentDef {
    DEPARTMENTS
        .iter()
        .find(|d| d.id == id)
        .unwrap_or(&DEPARTMENTS[0])
}

fn dept_mascot_icon(dept: &DepartmentDef) -> &'static Icon {
    ic::mascot_icon_by_name(dept.mascot).unwrap_or(&ic::BOT)
}

fn is_dept_auto_on(s: &WatchmanState, id: &str) -> bool {
    s.ac.dept_automation_on.get(id).copied().unwrap_or(true)
}

fn is_dept_board_on(s: &WatchmanState, id: &str) -> bool {
    s.ac.dept_board_report_on.get(id).copied().unwrap_or(true)
}

fn is_dept_ceo_req(s: &WatchmanState, id: &str) -> bool {
    s.ac.dept_ceo_approval_req.get(id).copied().unwrap_or(true)
}

fn open_coming_soon(st: &mut WatchmanState, title: impl Into<String>, detail: impl Into<String>) {
    st.ac.company_coming_soon = Some((title.into(), detail.into()));
}

/// Renders the Company Studio split page with a horizontally bounded right workspace pane.
/// Topic: layout containment
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    // Wrap the right pane in a zero-basis `clip_x` flex slot so wide cards never clip off right.
    row()
        .key("page-company")
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .clip_x()
        .w_full()
        .child(sidebar_view(s, t, kit, overlays))
        .child(glass_vdivider(t))
        .child(
            el().w(0.0)
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .clip_x()
                .h_full()
                .child(main_view(s, t, kit, overlays)),
        )
}

/* ── Left Sidepane (`280px`): Company Dropdown + Boardroom + Departments ─── */

fn sidebar_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let company = active_company(s);

    // 1. Top Company Name Dropdown + `+` Create Company button
    let company_trigger = neu_outset(
        row()
            .key("company-picker-btn")
            .role("button")
            .label(company.name)
            .grow(1.0)
            .min_w(0.0)
            .h(30.0)
            .px(9.0)
            .center_y()
            .justify_between()
            .gap(6.0)
            .hover(t.selection_subtle)
            .on_press(|st: &mut WatchmanState| {
                st.ac.company_picker_open = !st.ac.company_picker_open;
            })
            .child(
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .center_y()
                    .gap(7.0)
                    .child(glass_icon(t, &ic::BUILDING, 13.5, t.accent))
                    .child(
                        text(company.name)
                            .font(typo::body_medium())
                            .color(t.content)
                            .truncate(),
                    ),
            )
            .child(glass_icon(t, &ic::CHEVRON_DOWN, 12.5, t.content_muted)),
        t,
        8.0,
    );

    let mut company_menu = col()
        .key("company-picker-menu")
        .w_full()
        .padding(4.0)
        .gap(2.0)
        .child(menu_header(t, "COMPANIES"));
    for (ci, co) in COMPANIES.iter().enumerate() {
        let active = ci == s.ac.selected_company_idx;
        company_menu = company_menu.child(menu_item(
            t,
            format!("company-opt-{}", co.id),
            co.name,
            Some(co.tagline),
            Some(&ic::BUILDING),
            active,
            false,
            Some("CEO"),
            move |st: &mut WatchmanState| {
                st.ac.selected_company_idx = ci;
                st.ac.company_picker_open = false;
                st.ac.company_coming_soon = None;
            },
        ));
    }
    company_menu = company_menu.child(menu_divider(t)).child(menu_item(
        t,
        "company-opt-create",
        "Create Company…",
        Some("Spin up a new autonomous AI company"),
        Some(&ic::PLUS),
        false,
        true,
        None,
        |st: &mut WatchmanState| {
            st.ac.company_picker_open = false;
            open_coming_soon(
                st,
                "Create AI Company",
                "Spin up a new company workspace with Finance, Marketing, HR, Ops & Sales bots reporting to you as Human CEO — launching soon.",
            );
        },
    ));

    let company_dd = el().grow(1.0).min_w(0.0).child(glass_popover(
        "company-picker-pop",
        t,
        kit,
        overlays,
        s.ac.company_picker_open,
        Placement::BottomStart,
        264.0,
        company_trigger,
        company_menu,
        |st: &mut WatchmanState| st.ac.company_picker_open = false,
    ));

    let top_bar = row()
        .key("company-sidebar-bar")
        .w_full()
        .h(46.0)
        .px(10.0)
        .center_y()
        .gap(6.0)
        .child(company_dd)
        .child(icon_button(
            t,
            "company-create-btn",
            &ic::PLUS,
            "Create company (Coming Soon)",
            28.0,
            false,
            false,
            |st: &mut WatchmanState| {
                open_coming_soon(
                    st,
                    "Create AI Company",
                    "Spin up a new company workspace with autonomous departments under your Human CEO control — launching soon.",
                );
            },
        ));

    // 2. Executive Boardroom card (All departments + CEO Human Controller)
    let board_active = s.ac.company_pane == CompanyStudioPane::Boardroom;
    let board_card_inner = col()
        .key("company-pane-board")
        .role("button")
        .label("Executive Boardroom")
        .w_full()
        .min_w(0.0)
        .padding(10.0)
        .gap(5.0)
        .hover(t.selection_subtle)
        .on_press(|st: &mut WatchmanState| {
            st.ac.company_pane = CompanyStudioPane::Boardroom;
            st.ac.company_coming_soon = None;
        })
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(glass_icon(
                            t,
                            &ic::USERS,
                            13.0,
                            if board_active { t.accent } else { t.content_faint },
                        ))
                        .child(
                            text("BOARDROOM")
                                .font(typo::badge())
                                .color(t.content_faint),
                        ),
                )
                .child(badge(t, "CEO Control", t.sage)),
        )
        .child(
            text("All Departments Board")
                .font(typo::body_medium())
                .color(t.content),
        )
        .child(
            row()
                .center_y()
                .gap(5.0)
                .child(glass_icon(t, &ic::SHIELD, 11.5, t.sage))
                .child(
                    text(company.ceo_title)
                        .font(typo::small())
                        .color(t.content_muted)
                        .truncate(),
                ),
        );
    let board_card = if board_active {
        neu_raised(board_card_inner, t, 10.0)
    } else {
        neu_outset(board_card_inner, t, 10.0)
    };

    // 3. Departments list (Automations / Agents-style neumorphic boxes with mascot, gear & toggle)
    let mut list = col()
        .key("company-sidebar-list")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .scroll(ScrollSpec::default())
        .padding(10.0)
        .gap(10.0)
        .child(board_card)
        .child(
            row()
                .w_full()
                .px(2.0)
                .pt(2.0)
                .center_y()
                .justify_between()
                .child(
                    text("DEPARTMENTS")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(
                    text(format!("{}", DEPARTMENTS.len()))
                        .font(typo::badge())
                        .color(t.content_faint),
                ),
        );

    for dept in &DEPARTMENTS {
        let selected =
            s.ac.company_pane != CompanyStudioPane::Boardroom && s.ac.selected_dept_id == dept.id;
        let settings_open = s.ac.company_pane == CompanyStudioPane::DeptSettings
            && s.ac.selected_dept_id == dept.id;
        let enabled = is_dept_auto_on(s, dept.id);
        let accent = rgb(dept.c_mid);
        let id_chat = dept.id;
        let id_chat2 = dept.id;
        let id_cfg = dept.id;
        let id_tog = dept.id;

        let mascot_badge = neu_inset(
            el().size(24.0, 24.0)
                .center()
                .child(icon(dept_mascot_icon(dept), 14.0).color(accent)),
            t,
            6.0,
        );

        let card_base = col()
            .key(format!("company-dept-card-{}", dept.id))
            .w_full()
            .min_w(0.0)
            .padding(10.0)
            .gap(6.0)
            .hover(t.selection_subtle)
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
                            .gap(7.0)
                            .on_press(move |st: &mut WatchmanState| {
                                st.ac.selected_dept_id = id_chat.into();
                                st.ac.company_pane = CompanyStudioPane::DeptChat;
                                st.ac.company_coming_soon = None;
                            })
                            .child(mascot_badge)
                            .child(
                                text(dept.lead_bot)
                                    .font(typo::badge())
                                    .color(t.content_faint)
                                    .truncate(),
                            ),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(icon_button(
                                t,
                                format!("company-dept-settings-btn-{}", dept.id),
                                &ic::SETTINGS,
                                format!("{} department settings", dept.name),
                                22.0,
                                settings_open,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.ac.selected_dept_id = id_cfg.into();
                                    st.ac.company_pane = CompanyStudioPane::DeptSettings;
                                    st.ac.company_coming_soon = None;
                                },
                            ))
                            .child(toggle_switch(
                                t,
                                format!("company-dept-sw-{}", dept.id),
                                format!("{} automation", dept.name),
                                enabled,
                                move |st: &mut WatchmanState| {
                                    let next = !is_dept_auto_on(st, id_tog);
                                    st.ac.dept_automation_on.insert(id_tog.into(), next);
                                },
                            )),
                    ),
            )
            .child(
                col()
                    .w_full()
                    .min_w(0.0)
                    .gap(2.0)
                    .on_press(move |st: &mut WatchmanState| {
                        st.ac.selected_dept_id = id_chat2.into();
                        st.ac.company_pane = CompanyStudioPane::DeptChat;
                        st.ac.company_coming_soon = None;
                    })
                    .child(
                        row()
                            .w_full()
                            .min_w(0.0)
                            .center_y()
                            .justify_between()
                            .gap(6.0)
                            .child(
                                text(dept.name)
                                    .font(typo::body_medium())
                                    .color(t.content)
                                    .truncate(),
                            )
                            .child(
                                text(dept.kpi_value)
                                    .font(typo::badge())
                                    .color(t.content),
                            ),
                    )
                    .child(
                        row()
                            .w_full()
                            .min_w(0.0)
                            .center_y()
                            .justify_between()
                            .gap(6.0)
                            .child(
                                text(dept.kpi_label)
                                    .font(typo::small())
                                    .color(t.content_muted)
                                    .truncate(),
                            )
                            .child(
                                text(if enabled { dept.status_badge } else { "Paused" })
                                    .font(typo::badge())
                                    .color(if enabled { accent } else { t.content_faint })
                                    .truncate(),
                            ),
                    ),
            );

        list = list.child(if selected {
            neu_raised(card_base, t, 10.0)
        } else {
            neu_outset(card_base, t, 10.0)
        });
    }

    col()
        .key("company-sidebar")
        .w(280.0)
        .h_full()
        .fill(t.sidebar_bg)
        .child(top_bar)
        .child(glass_divider(t))
        .child(list)
}

/* ── Main Stage Router ───────────────────────────────────────────────────── */

fn main_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    if let Some((title, detail)) = s.ac.company_coming_soon.as_ref() {
        return coming_soon_stage(s, t, title, detail);
    }

    match s.ac.company_pane {
        CompanyStudioPane::Boardroom => boardroom_view(s, t, kit, overlays),
        CompanyStudioPane::DeptChat => selected_dept_shell(s, t, kit, overlays, false),
        CompanyStudioPane::DeptSettings => selected_dept_shell(s, t, kit, overlays, true),
    }
}

/* ── View 1: Executive Boardroom (All Departments + Human CEO Controller) ── */

/// Renders the Executive Boardroom feed with horizontal clip bounds.
/// Topic: layout containment
fn boardroom_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let company = active_company(s);
    let tidx = s.ac.selected_company_topic.min(BOARDROOM_TOPICS.len() - 1);
    let topic = &BOARDROOM_TOPICS[tidx];

    // Topic switcher (wrapped cleanly inside frame)
    let mut topic_tabs = wrap_row(6.0).w_full().min_w(0.0);
    for (ti, bt) in BOARDROOM_TOPICS.iter().enumerate() {
        let active = ti == tidx;
        let btn = row()
            .key(format!("company-board-topic-{ti}"))
            .role("button")
            .label(bt.title)
            .h(28.0)
            .px(10.0)
            .center_y()
            .hover(t.selection_subtle)
            .on_press(move |st: &mut WatchmanState| {
                st.ac.selected_company_topic = ti;
            })
            .child(
                text(bt.title)
                    .font(typo::small())
                    .color(if active { t.content } else { t.content_muted }),
            );
        topic_tabs = topic_tabs.child(if active {
            neu_raised(btn, t, 7.0)
        } else {
            neu_outset(btn, t, 7.0)
        });
    }

    // Participating departments strip + Human CEO badge (wrapped cleanly inside frame)
    let mut dept_strip = wrap_row(6.0).w_full().min_w(0.0).child(neu_raised(
        row()
            .key("company-ceo-badge")
            .h(26.0)
            .px(9.0)
            .center_y()
            .gap(6.0)
            .child(glass_icon(t, &ic::SHIELD, 12.5, t.sage))
            .child(
                text("You · CEO (Controller)")
                    .font(typo::small())
                    .color(t.content),
            ),
        t,
        7.0,
    ));
    for dept in &DEPARTMENTS {
        let accent = rgb(dept.c_mid);
        let did = dept.id;
        dept_strip = dept_strip.child(neu_outset(
            row()
                .key(format!("company-board-dept-{}", dept.id))
                .role("button")
                .label(format!("Open {} chat", dept.name))
                .h(26.0)
                .px(8.0)
                .center_y()
                .gap(5.0)
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    st.ac.selected_dept_id = did.into();
                    st.ac.company_pane = CompanyStudioPane::DeptChat;
                })
                .child(icon(dept_mascot_icon(dept), 12.0).color(accent))
                .child(text(dept.name).font(typo::small()).color(t.content)),
            t,
            7.0,
        ));
    }

    let header = col()
        .w_full()
        .min_w(0.0)
        .px(24.0)
        .pt(16.0)
        .pb(12.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(12.0)
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(10.0)
                        .child(
                            text(format!("{} · Executive Boardroom", company.name))
                                .font(typo::page_title())
                                .color(t.content)
                                .truncate(),
                        )
                        .child(badge(t, "Coming Soon", t.accent)),
                )
                .child(badge(t, topic.pending_ceo, t.sage)),
        )
        .child(
            text(format!("{} — {}", company.runway, topic.summary))
                .font(typo::small())
                .color(t.content_muted)
                .w_full()
                .wrap(),
        )
        .child(topic_tabs)
        .child(dept_strip);

    // Multi-department boardroom conversation stream with Human CEO approval gates
    let mut feed = col()
        .key("company-board-stream")
        .w_full()
        .max_w(900.0)
        .gap(10.0);

    for (ei, entry) in topic.entries.iter().enumerate() {
        let dept = find_dept(entry.dept_id);
        let accent = rgb(dept.c_mid);
        let did = dept.id;

        let mascot_box = neu_inset(
            el().size(30.0, 30.0)
                .center()
                .child(icon(dept_mascot_icon(dept), 16.0).color(accent)),
            t,
            8.0,
        );

        let ceo_action_bar = entry.needs_ceo_action.map(|action_label| {
            let act_approve = action_label;
            let act_hold = action_label;
            neu_inset(
                row()
                    .w_full()
                    .min_w(0.0)
                    .px(10.0)
                    .py(8.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .center_y()
                            .gap(6.0)
                            .child(glass_icon(t, &ic::SHIELD, 13.0, t.sage))
                            .child(
                                text(format!("CEO Decision: {action_label}"))
                                    .font(typo::small())
                                    .color(t.content)
                                    .truncate(),
                            ),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(button(
                                t,
                                format!("company-ceo-approve-{}-{ei}", topic.id),
                                "Approve",
                                ButtonKind::Primary,
                                ButtonSize::Xs,
                                Some(&ic::CHECK),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    open_coming_soon(
                                        st,
                                        "CEO Approval Controls",
                                        format!(
                                            "One-click Human CEO sign-off for \"{act_approve}\" across autonomous departments is launching soon."
                                        ),
                                    );
                                },
                            ))
                            .child(button(
                                t,
                                format!("company-ceo-hold-{}-{ei}", topic.id),
                                "Hold",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    open_coming_soon(
                                        st,
                                        "CEO Hold & Revise",
                                        format!(
                                            "Pausing or redirecting \"{act_hold}\" from the Executive Boardroom is launching soon."
                                        ),
                                    );
                                },
                            )),
                    ),
                t,
                9.0,
            )
        });

        let bubble = col()
            .key(format!("company-board-msg-{}-{ei}", topic.id))
            .w_full()
            .min_w(0.0)
            .padding(14.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .center_y()
                            .gap(8.0)
                            .on_press(move |st: &mut WatchmanState| {
                                st.ac.selected_dept_id = did.into();
                                st.ac.company_pane = CompanyStudioPane::DeptChat;
                            })
                            .child(mascot_box)
                            .child(
                                col()
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .gap(1.0)
                                    .child(
                                        row()
                                            .w_full()
                                            .min_w(0.0)
                                            .center_y()
                                            .gap(6.0)
                                            .child(
                                                text(dept.lead_bot)
                                                    .font(typo::body_medium())
                                                    .color(t.content),
                                            )
                                            .child(
                                                text(dept.name)
                                                    .font(typo::badge())
                                                    .color(t.content_faint)
                                                    .truncate(),
                                            )
                                            .child(badge(t, entry.tag, accent)),
                                    )
                                    .child(
                                        text(format!("-> {}", entry.to_label))
                                            .font(typo::badge())
                                            .color(accent)
                                            .truncate(),
                                    ),
                            ),
                    )
                    .child(
                        text(entry.time)
                            .font(typo::badge())
                            .color(t.content_faint),
                    ),
            )
            .child(
                text(entry.body)
                    .font(typo::body())
                    .color(t.content)
                    .w_full()
                    .wrap(),
            )
            .children(ceo_action_bar);

        feed = feed.child(if ei == 0 {
            neu_raised(bubble, t, 12.0)
        } else {
            neu_outset(bubble, t, 12.0)
        });
    }

    // Constrain boardroom feed horizontally inside the scroll container.
    let feed_scroll = col()
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .w_full()
        .clip_x()
        .scroll(ScrollSpec::default())
        .items_center()
        .px(24.0)
        .py(16.0)
        .child(feed.min_w(0.0));

    // Human CEO Controller Directive Composer (Proxy-style composer)
    let composer_dock = company_composer_dock(
        s,
        t,
        kit,
        overlays,
        true,
        format!("CEO (You) · Send a directive to all {} departments…", company.name),
        format!("{} · CEO Boardroom", company.name),
        "company-board-send-btn",
    );

    col()
        .key("company-board-stage")
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .h_full()
        .child(header)
        .child(glass_divider(t))
        .child(feed_scroll)
        .child(composer_dock)
}

/* ── Views 2 & 3: Selected Department Shell (Chat | Settings + On/Off) ───── */

fn selected_dept_shell(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    show_settings: bool,
) -> El {
    let company = active_company(s);
    let dept = find_dept(&s.ac.selected_dept_id);
    let accent = rgb(dept.c_mid);
    let auto_on = is_dept_auto_on(s, dept.id);
    let id_tog = dept.id;

    let mascot_hdr = neu_raised(
        el().size(34.0, 34.0)
            .center()
            .child(icon(dept_mascot_icon(dept), 19.0).color(accent)),
        t,
        9.0,
    );

    let chat_settings_tabs = neu_inset(
        row()
            .key("company-dept-view-tabs")
            .padding(3.0)
            .gap(3.0)
            .child(view_tab(
                t,
                "company-dept-tab-chat",
                "Chat",
                &ic::MESSAGE_SQUARE,
                !show_settings,
                |st: &mut WatchmanState| {
                    st.ac.company_pane = CompanyStudioPane::DeptChat;
                    st.ac.company_coming_soon = None;
                },
            ))
            .child(view_tab(
                t,
                "company-dept-tab-settings",
                "Settings",
                &ic::SETTINGS,
                show_settings,
                |st: &mut WatchmanState| {
                    st.ac.company_pane = CompanyStudioPane::DeptSettings;
                    st.ac.company_coming_soon = None;
                },
            )),
        t,
        9.0,
    );

    let header = col()
        .w_full()
        .min_w(0.0)
        .px(24.0)
        .pt(16.0)
        .pb(12.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(12.0)
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(10.0)
                        .child(mascot_hdr)
                        .child(
                            col()
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(1.0)
                                .child(
                                    row()
                                        .w_full()
                                        .min_w(0.0)
                                        .center_y()
                                        .gap(8.0)
                                        .child(
                                            text(format!("{} · {}", dept.name, dept.lead_bot))
                                                .font(typo::page_title())
                                                .color(t.content)
                                                .truncate(),
                                        )
                                        .child(badge(t, dept.status_badge, accent)),
                                )
                                .child(
                                    text(format!("{} · {} {}", company.name, dept.kpi_label, dept.kpi_value))
                                        .font(typo::small())
                                        .color(t.content_muted)
                                        .truncate(),
                                ),
                        ),
                )
                .child(chat_settings_tabs),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(8.0)
                        .child(toggle_switch(
                            t,
                            "company-dept-header-auto-sw",
                            format!("{} automation", dept.name),
                            auto_on,
                            move |st: &mut WatchmanState| {
                                let next = !is_dept_auto_on(st, id_tog);
                                st.ac.dept_automation_on.insert(id_tog.into(), next);
                            },
                        ))
                        .child(
                            text(if auto_on {
                                "Automation On"
                            } else {
                                "Automation Off"
                            })
                            .font(typo::small())
                            .color(if auto_on { t.sage } else { t.content_muted }),
                        )
                        .child(el().w(1.0).h(12.0).fill(t.stroke))
                        .child(
                            text(format!("{} · Reports to CEO", dept.schedule))
                                .font(typo::small())
                                .color(t.content_faint)
                                .truncate(),
                        ),
                )
                .child(button(
                    t,
                    "company-open-board-btn",
                    "Executive Boardroom",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::USERS),
                    None,
                    Some("Return to Executive Boardroom"),
                    |st: &mut WatchmanState| {
                        st.ac.company_pane = CompanyStudioPane::Boardroom;
                    },
                )),
        );

    let body = if show_settings {
        dept_settings_body(s, t, dept)
    } else {
        dept_chat_body(s, t, kit, overlays, dept)
    };

    col()
        .key(if show_settings {
            "company-dept-settings-stage"
        } else {
            "company-dept-chat-stage"
        })
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .h_full()
        .child(header)
        .child(glass_divider(t))
        .child(body)
}

/* ── View 2 Body: Department Chat with Copied Proxy Composer ─────────────── */

/// Renders a department's chat thread with horizontal clip bounds.
/// Topic: layout containment
fn dept_chat_body(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    dept: &'static DepartmentDef,
) -> El {
    let accent = rgb(dept.c_mid);

    let mut prompts = wrap_row(8.0);
    for (pi, &prompt) in dept.quick_prompts.iter().enumerate() {
        prompts = prompts.child(neu_outset(
            row()
                .key(format!("company-qprompt-{}-{pi}", dept.id))
                .role("button")
                .label(prompt)
                .px(10.0)
                .py(7.0)
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    st.ac.company_chat_input = TextEdit::new(prompt);
                })
                .child(text(prompt).font(typo::small()).color(t.content)),
            t,
            8.0,
        ));
    }

    let welcome_card = neu_outset(
        col()
            .w_full()
            .padding(16.0)
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(
                        row()
                            .center_y()
                            .gap(8.0)
                            .child(icon(dept_mascot_icon(dept), 16.0).color(accent))
                            .child(
                                text(dept.lead_bot)
                                    .font(typo::body_medium())
                                    .color(t.content),
                            )
                            .child(
                                text(format!("· {} Lead", dept.name))
                                    .font(typo::badge())
                                    .color(t.content_faint),
                            ),
                    )
                    .child(badge(
                        t,
                        format!("{}: {}", dept.kpi_label, dept.kpi_value),
                        accent,
                    )),
            )
            .child(
                text(dept.sample_reply)
                    .font(typo::body())
                    .color(t.content)
                    .w_full()
                    .wrap(),
            )
            .child(
                text(dept.mission)
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .wrap(),
            )
            .child(
                row()
                    .center_y()
                    .gap(6.0)
                    .child(glass_icon(t, &ic::SHIELD, 12.5, t.sage))
                    .child(
                        text(dept.guardrail)
                            .font(typo::badge())
                            .color(t.sage),
                    ),
            ),
        t,
        12.0,
    );

    let stream = col()
        .w_full()
        .max_w(860.0)
        .gap(14.0)
        .child(welcome_card)
        .child(
            col()
                .w_full()
                .gap(6.0)
                .child(
                    text("TRY DIRECTING")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(prompts),
        );

    // Constrain department chat feed horizontally inside the scroll container.
    let feed_scroll = col()
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .w_full()
        .clip_x()
        .scroll(ScrollSpec::default())
        .items_center()
        .px(24.0)
        .py(18.0)
        .child(stream.min_w(0.0));

    let composer_dock = company_composer_dock(
        s,
        t,
        kit,
        overlays,
        false,
        format!("Direct {} ({})…", dept.lead_bot, dept.name),
        format!("{} · {}", dept.name, dept.lead_bot),
        "company-dept-send-btn",
    );

    col()
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .child(feed_scroll)
        .child(composer_dock)
}

/* ── Shared Proxy-Style Composer (Boardroom CEO Directive + Dept Chat) ───── */

#[allow(clippy::too_many_arguments)]
fn company_composer_dock(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    is_boardroom: bool,
    placeholder: String,
    coming_soon_title: String,
    send_key: &'static str,
) -> El {
    let plus_trigger = icon_button(
        t,
        "company-mode-btn",
        &ic::PLUS,
        "Choose company command mode",
        26.0,
        s.ac.company_plus_menu_open,
        false,
        |st: &mut WatchmanState| st.ac.company_plus_menu_open = !st.ac.company_plus_menu_open,
    );

    let (m1_label, m1_desc, m2_label, m2_desc) = if is_boardroom {
        (
            "CEO Directive",
            "Assign a cross-department directive to all bots",
            "Policy & Approval",
            "Update spending limits or CEO sign-off rules",
        )
    } else {
        (
            "Department Task",
            "Run a focused action inside this department",
            "Escalate to Boardroom",
            "Share this thread with other departments & CEO",
        )
    };

    let plus_body = col()
        .key("company-mode-popover")
        .w_full()
        .padding(4.0)
        .gap(2.0)
        .child(menu_header(
            t,
            if is_boardroom {
                "CEO BOARDROOM MODE"
            } else {
                "DEPARTMENT MODE"
            },
        ))
        .child(menu_item(
            t,
            "company-mode-directive",
            m1_label,
            Some(m1_desc),
            Some(&ic::SHIELD),
            s.ac.company_chat_mode == "directive",
            true,
            None,
            |st: &mut WatchmanState| {
                st.ac.company_chat_mode = "directive";
                st.ac.company_plus_menu_open = false;
            },
        ))
        .child(menu_item(
            t,
            "company-mode-policy",
            m2_label,
            Some(m2_desc),
            Some(&ic::USERS),
            s.ac.company_chat_mode == "policy",
            false,
            None,
            |st: &mut WatchmanState| {
                st.ac.company_chat_mode = "policy";
                st.ac.company_plus_menu_open = false;
            },
        ));
    let plus_pop = glass_popover(
        "company-mode-pop",
        t,
        kit,
        overlays,
        s.ac.company_plus_menu_open,
        Placement::TopStart,
        270.0,
        plus_trigger,
        plus_body,
        |st: &mut WatchmanState| st.ac.company_plus_menu_open = false,
    );

    let compact = s.page_main_width(280.0) < 580.0;
    let mode_lbl = if s.ac.company_chat_mode == "directive" {
        m1_label
    } else {
        m2_label
    };
    let mode_chip = chip_button(
        t,
        "company-mode-chip",
        if compact { "" } else { mode_lbl },
        Some(if s.ac.company_chat_mode == "directive" {
            &ic::SHIELD
        } else {
            &ic::USERS
        }),
        true,
        format!("{mode_lbl} — Switch command mode"),
        |st: &mut WatchmanState| st.ac.company_plus_menu_open = !st.ac.company_plus_menu_open,
    );

    let model_picker = model_picker_popover_compact(s, t, kit, overlays, Placement::TopEnd, compact);
    let voice_group = voice_controls(s, t, kit, overlays);
    let has_text = !s.ac.company_chat_input.text.trim().is_empty();
    let cs_title_btn = coming_soon_title.clone();
    let cs_title_key = coming_soon_title;

    let send_btn_base = el()
        .key(send_key)
        .role("button")
        .label("Send")
        .help("Send directive (Coming Soon)")
        .size(27.0, 27.0)
        .center()
        .hover(t.selection)
        .press(t.selection_strong)
        .on_press(move |st: &mut WatchmanState| {
            open_coming_soon(
                st,
                cs_title_btn.clone(),
                "Autonomous company departments coordinated under your Human CEO Boardroom are launching soon.",
            );
        })
        .child(glass_icon(
            t,
            &ic::ARROW_UP,
            13.5,
            if has_text { t.content } else { t.content_muted },
        ));
    let send_btn = if has_text {
        neu_raised(send_btn_base, t, 8.0)
    } else {
        neu_outset(send_btn_base, t, 8.0)
    };

    let composer_top = row()
        .key("company-composer-top")
        .w_full()
        .px(12.0)
        .pt(8.0)
        .pb(0.0)
        .center_y()
        .justify_between()
        .child(if is_boardroom {
            row()
                .center_y()
                .gap(5.0)
                .child(glass_icon(t, &ic::SHIELD, 12.0, t.sage))
                .child(
                    text("CEO · Human Controller")
                        .font(typo::badge())
                        .color(t.sage),
                )
        } else {
            el()
        })
        .child(crate::shell::voice_help::composer_orb(
            s,
            t,
            kit,
            overlays,
            "spaces",
            "company-help-btn",
        ));

    let composer_inner = col()
        .key("company-composer")
        .w_full()
        .child(composer_top)
        .child(el().w_full().px(10.0).py(4.0).child(glass_textarea(
            kit,
            &s.ac.company_chat_input,
            &placeholder,
            1,
            6,
            |st: &mut WatchmanState| &mut st.ac.company_chat_input,
            move |st: &mut WatchmanState, ev, _| {
                if ev.key == Key::Enter && !ev.mods.shift {
                    open_coming_soon(
                        st,
                        cs_title_key.clone(),
                        "Autonomous company departments coordinated under your Human CEO Boardroom are launching soon.",
                    );
                    return true;
                }
                false
            },
        )))
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .px(if compact { 8.0 } else { 10.0 })
                .pb(8.0)
                .pt(2.0)
                .center_y()
                .justify_between()
                .gap(4.0)
                .child(row().min_w(0.0).center_y().gap(4.0).child(plus_pop).child(mode_chip))
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(if compact { 3.0 } else { 4.0 })
                        .child(model_picker)
                        .child(voice_group)
                        .child(send_btn),
                ),
        );

    col()
        .key("company-composer-dock")
        .w_full()
        .min_w(0.0)
        .items_center()
        .px(if compact { 10.0 } else { 24.0 })
        .pb(14.0)
        .pt(6.0)
        .child(
            el().w_full()
                .max_w(860.0)
                .child(glass_box(t, 12.0, composer_inner)),
        )
}

/* ── View 3 Body: Right-Pane Department Settings (Automation + CEO Gate) ─── */

/// Renders per-department settings inside a horizontally bounded scroll container.
/// Topic: layout containment
fn dept_settings_body(
    s: &WatchmanState,
    t: &WatchmanTheme,
    dept: &'static DepartmentDef,
) -> El {
    let accent = rgb(dept.c_mid);
    let auto_on = is_dept_auto_on(s, dept.id);
    let board_on = is_dept_board_on(s, dept.id);
    let ceo_req = is_dept_ceo_req(s, dept.id);
    let id_auto = dept.id;
    let id_board = dept.id;
    let id_ceo = dept.id;
    let dept_name_sched = dept.name;
    let dept_name_save = dept.name;

    let automation_group = settings_group(
        t,
        Some("Department Automation & CEO Control"),
        vec![
            settings_row(
                t,
                format!("Enable {} automation", dept.name),
                Some("Allow this department bot to run scheduled checks, drafts, and KPI updates."),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(
                        text(if auto_on { "On" } else { "Off" })
                            .font(typo::small())
                            .color(if auto_on { t.sage } else { t.content_muted }),
                    )
                    .child(toggle_switch(
                        t,
                        "company-settings-auto-sw",
                        format!("Enable {} automation", dept.name),
                        auto_on,
                        move |st: &mut WatchmanState| {
                            let next = !is_dept_auto_on(st, id_auto);
                            st.ac.dept_automation_on.insert(id_auto.into(), next);
                        },
                    )),
            ),
            settings_row(
                t,
                "Report to Executive Boardroom",
                Some("Post daily briefs and cross-department handoffs into the shared Boardroom."),
                toggle_switch(
                    t,
                    "company-settings-board-sw",
                    "Report to Executive Boardroom",
                    board_on,
                    move |st: &mut WatchmanState| {
                        let next = !is_dept_board_on(st, id_board);
                        st.ac.dept_board_report_on.insert(id_board.into(), next);
                    },
                ),
            ),
            settings_row(
                t,
                "Require Human CEO approval",
                Some(dept.guardrail),
                toggle_switch(
                    t,
                    "company-settings-ceo-sw",
                    "Require Human CEO approval",
                    ceo_req,
                    move |st: &mut WatchmanState| {
                        let next = !is_dept_ceo_req(st, id_ceo);
                        st.ac.dept_ceo_approval_req.insert(id_ceo.into(), next);
                    },
                ),
            ),
            settings_row(
                t,
                "Reporting schedule",
                Some("Cadence for automatic KPI updates and Boardroom reports."),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(badge(t, dept.schedule, accent))
                    .child(button(
                        t,
                        "company-settings-schedule-btn",
                        "Edit cadence",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            open_coming_soon(
                                st,
                                format!("{dept_name_sched} Schedule"),
                                "Custom department reporting schedules and event triggers are launching soon.",
                            );
                        },
                    )),
            ),
        ],
    );

    let charter_group = settings_group(
        t,
        Some("Department Charter & KPI"),
        vec![
            settings_row(
                t,
                "Lead bot & mission",
                Some(dept.mission),
                badge(t, dept.lead_bot, accent),
            ),
            settings_row(
                t,
                "Primary KPI",
                Some("Live metric tracked in the sidebar and Executive Boardroom."),
                badge(t, format!("{} · {}", dept.kpi_label, dept.kpi_value), t.sage),
            ),
        ],
    );

    let actions = row()
        .w_full()
        .center_y()
        .justify_end()
        .gap(8.0)
        .child(button(
            t,
            "company-settings-save-btn",
            "Save Department Settings",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::CHECK),
            None,
            None,
            move |st: &mut WatchmanState| {
                open_coming_soon(
                    st,
                    format!("{dept_name_save} Department Settings"),
                    "Per-department automations, spending caps, and Human CEO approval gates are launching soon.",
                );
            },
        ));

    // Constrain department settings scroll view on X so settings groups never clip right.
    col()
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .w_full()
        .clip_x()
        .scroll(ScrollSpec::default())
        .items_center()
        .px(24.0)
        .py(18.0)
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .max_w(860.0)
                .gap(16.0)
                .child(automation_group)
                .child(charter_group)
                .child(actions),
        )
}

fn view_tab(
    t: &WatchmanTheme,
    key: &'static str,
    label: &'static str,
    glyph: &'static Icon,
    active: bool,
    on_press: impl Fn(&mut WatchmanState) + 'static,
) -> El {
    let tab_btn = row()
        .key(key)
        .role("button")
        .label(label)
        .h(26.0)
        .px(10.0)
        .center_y()
        .gap(5.0)
        .hover(t.selection_subtle)
        .on_press(on_press)
        .child(glass_icon(
            t,
            glyph,
            12.5,
            if active { t.content } else { t.content_faint },
        ))
        .child(
            text(label)
                .font(typo::small())
                .color(if active { t.content } else { t.content_muted }),
        );
    if active {
        neu_raised(tab_btn, t, 6.0)
    } else {
        tab_btn.radius(6.0)
    }
}

/* ── Single Clean Centered Coming Soon Card with Interactive Dot Art ─────── */

fn coming_soon_stage(s: &WatchmanState, t: &WatchmanTheme, title: &str, detail: &str) -> El {
    let art_w = 340.0_f32;
    let art_h = 228.0_f32;
    let shape = if let Some(sim) = &s.ac.company_coming_soon_dots {
        sim.build_shape(t, art_w, art_h)
    } else {
        crate::pages::chat::dot_field::DotFieldSim::company_studio().build_shape(t, art_w, art_h)
    };

    let dot_art = el()
        .key("company-coming-soon-dots")
        .size(art_w, art_h)
        .help("Move pointer or click across the dots")
        .on_pointer_move_local(|st: &mut WatchmanState, ev, _| {
            let mx = (ev.x / ev.w.max(1.0)).clamp(0.0, 1.0) * crate::pages::chat::dot_field::FULL_W;
            let my = (ev.y / ev.h.max(1.0)).clamp(0.0, 1.0) * crate::pages::chat::dot_field::FULL_H;
            let sim = st
                .ac
                .company_coming_soon_dots
                .get_or_insert_with(crate::pages::chat::dot_field::DotFieldSim::company_studio);
            sim.pointer = Some([mx, my]);
        })
        .on_hover_change(|st: &mut WatchmanState, over, _| {
            if !over
                && let Some(sim) = st.ac.company_coming_soon_dots.as_mut()
            {
                sim.pointer = None;
            }
        })
        .on_press(|st: &mut WatchmanState| {
            let sim = st
                .ac
                .company_coming_soon_dots
                .get_or_insert_with(crate::pages::chat::dot_field::DotFieldSim::company_studio);
            let [cx, cy] = sim.pointer.unwrap_or([
                crate::pages::chat::dot_field::FULL_W * 0.5,
                crate::pages::chat::dot_field::FULL_H * 0.5,
            ]);
            sim.impulse(cx, cy);
        })
        .child(canvas(shape).size(art_w, art_h));

    let card = neu_raised(
        col()
            .key("company-coming-soon-card")
            .w(440.0)
            .max_w(480.0)
            .padding(22.0)
            .gap(12.0)
            .items_center()
            .child(neu_inset(el().padding(6.0).center().child(dot_art), t, 14.0))
            .child(badge(t, "Coming Soon", t.accent))
            .child(
                text(title.to_string())
                    .font(typo::page_title())
                    .color(t.content),
            )
            .child(
                text(detail.to_string())
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .wrap(),
            )
            .child(
                row().pt(4.0).gap(8.0).child(button(
                    t,
                    "company-coming-soon-dismiss",
                    "Back to Company",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        st.ac.company_coming_soon = None;
                    },
                )),
            ),
        t,
        16.0,
    );

    col()
        .key("company-coming-soon-stage")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .center()
        .padding(24.0)
        .child(card)
}

#[cfg(test)]
mod tests {
    /// Verifies the Company split page stays bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn company_page_stays_within_narrow_viewport() {
        let s = crate::state::WatchmanState { page: crate::state::Page::Company, ..Default::default() };
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("company-board-stage").expect("company board laid out");
        assert!(x > 0.0 && x < 820.0, "company pane overflowed right: {x}");
    }
}
