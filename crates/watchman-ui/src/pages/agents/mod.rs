//! Watchman Agents Studio:
//! - Left sidebar (`280px`, Automations-style neumorphic cards):
//!   - `All / Personal / Pro` category filter tabs + `+` Create Agent button
//!   - `All Agents Board` card (multi-agent task communication board)
//!   - Per-agent neumorphic cards (`Finance`, `Travel`, `Planner`, `Marketer`, `Researcher`,
//!     `Builder`, `Wellness`) each with its colored Watchman 8×8 pixel mascot, Settings gear icon
//!     (opens right-pane Settings), and Automation On/Off toggle switch.
//! - Right main pane:
//!   - **All Agents Communication Board** (`AgentStudioPane::Board`): view-only multi-agent chat
//!     board showing agents coordinating shared multi-step tasks with `@handoffs` — no send box.
//!   - **Agent Chat** (`AgentStudioPane::AgentChat`): Proxy-style header (`Chat | Settings` tabs +
//!     synced Automation On/Off switch), agent thread preview, and copied Proxy/Session chat
//!     composer (`?` voice help, `+` mode popover, model picker, voice/hands-free controls, send).
//!   - **Agent Settings** (`AgentStudioPane::AgentSettings`): right-pane settings with synced
//!     Automation On/Off switch, All Agents Board collaboration toggle, schedule, and DNA scope.
//!   - **Coming Soon Overlay**: single centered glass-neumorphic card with 60 FPS interactive
//!     touch-reactive Agents Studio Dot Art (`DotFieldSim::agents_studio()`).

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, Key, ScrollSpec, TextEdit, canvas, col, el, icon, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, chip_button, glass_box, glass_divider, glass_icon,
    glass_popover, glass_textarea, glass_vdivider, icon_button, menu_header,
    menu_item, neu_inset, neu_outset, neu_raised, settings_group, settings_row, toggle_switch,
    wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::pages::workspace::{composer::voice_controls, pickers::model_picker_popover_compact};
use crate::state::{AgentStudioCategory, AgentStudioPane, WatchmanState};

struct ShowcaseAgent {
    id: &'static str,
    name: &'static str,
    role: &'static str,
    mascot: &'static str,
    category: AgentStudioCategory,
    tagline: &'static str,
    status_label: &'static str,
    c_mid: [u8; 3],
    capabilities: &'static [&'static str],
    dna_scope: &'static str,
    schedule: &'static str,
    quick_prompts: &'static [&'static str],
    sample_reply: &'static str,
}

const AGENTS_SHOWCASE: [ShowcaseAgent; 7] = [
    ShowcaseAgent {
        id: "finance",
        name: "Finance",
        role: "Markets & Crypto",
        mascot: "robot",
        category: AgentStudioCategory::Pro,
        tagline: "Monitors your DNA holdings (BTC, equities, gold & FX) with live RSI/MACD alerts, P&L snapshots, and budget guardrails.",
        status_label: "24/7 Watch",
        c_mid: [0x10, 0xB9, 0x81],
        capabilities: &["Live Charts", "Budget Checks", "Price Triggers"],
        dna_scope: "Holdings, FX rates, spending limits & tax preferences (local-only)",
        schedule: "Real-Time",
        quick_prompts: &[
            "Check Q3 travel budget vs FX exposure",
            "Summarize BTC & equities risk today",
            "Flag recurring SaaS spend spikes",
        ],
        sample_reply: "Watching your holdings and active task budgets. Ask for a P&L check or let me validate costs on the All Agents Board.",
    },
    ShowcaseAgent {
        id: "travel",
        name: "Travel",
        role: "Trips & Deals",
        mascot: "rocket",
        category: AgentStudioCategory::Personal,
        tagline: "Tracks flight price drops, hotel itineraries, visa checklists, local weather, and allergy-safe dining along your route.",
        status_label: "Deal Radar",
        c_mid: [0x38, 0xBD, 0xF8],
        capabilities: &["Flight Alerts", "Itineraries", "Visa & Dining"],
        dna_scope: "Home airport, seat/hotel preferences, dietary rules & calendar dates",
        schedule: "On Demand",
        quick_prompts: &[
            "Find nonstop Tokyo flights under $1,400",
            "Draft 4-day summit hotel & transit plan",
            "Check visa & weather checklist",
        ],
        sample_reply: "Tracking fares and itineraries for your upcoming trips. I coordinate dates with Planner and budget caps with Finance automatically.",
    },
    ShowcaseAgent {
        id: "planner",
        name: "Planner",
        role: "Schedule & Focus",
        mascot: "cat",
        category: AgentStudioCategory::Personal,
        tagline: "Protects deep work, balances your calendar, and breaks multi-agent goals into sequenced milestones.",
        status_label: "Calendar Sync",
        c_mid: [0x63, 0x66, 0xF1],
        capabilities: &["Calendar Defense", "Task Routing", "Morning Brief"],
        dna_scope: "Calendar availability, energy peaks, priority goals & focus rules",
        schedule: "Daily 7:00 AM",
        quick_prompts: &[
            "Sequence this week's top 3 priorities",
            "Block 2h deep-work slots before noon",
            "Sync summit milestones with Travel & Finance",
        ],
        sample_reply: "Your deep-work windows are protected. Share a multi-step goal and I will split milestones across the team on the Board.",
    },
    ShowcaseAgent {
        id: "marketer",
        name: "Marketer",
        role: "Growth & Social",
        mascot: "dino",
        category: AgentStudioCategory::Pro,
        tagline: "Drafts high-signal X threads, LinkedIn posts, press notes, and SEO briefs in your exact DNA voice.",
        status_label: "Auto-Drafts",
        c_mid: [0xD9, 0x77, 0x57],
        capabilities: &["X & LinkedIn", "SEO Audits", "Launch Hooks"],
        dna_scope: "Brand tone, audience pillars, past top posts & launch calendar",
        schedule: "Every 4h",
        quick_prompts: &[
            "Draft a 5-post launch thread for Tokyo Summit",
            "Audit competitor positioning angles",
            "Turn release notes into a LinkedIn update",
        ],
        sample_reply: "Ready to draft launch threads and partner updates in your voice once Builder and Researcher confirm the specs.",
    },
    ShowcaseAgent {
        id: "researcher",
        name: "Researcher",
        role: "Deep Intelligence",
        mascot: "ghost",
        category: AgentStudioCategory::Pro,
        tagline: "Synthesizes multi-source news, filings, papers, and competitive briefs locally with verifiable citations.",
        status_label: "Multi-Source",
        c_mid: [0x0E, 0xA5, 0xE9],
        capabilities: &["Deep Briefs", "Competitors", "Citations"],
        dna_scope: "Watchlist topics, saved notes, reading list & verified source rules",
        schedule: "On Demand",
        quick_prompts: &[
            "Compare 3 Tokyo summit venues with fiber & AV",
            "Pull latest competitor release benchmarks",
            "Summarize this week's AI infra papers",
        ],
        sample_reply: "Ready to run local multi-source briefs and pass verified facts directly to Planner, Finance, and Marketer.",
    },
    ShowcaseAgent {
        id: "builder",
        name: "Builder",
        role: "Code & Shipping",
        mascot: "invader",
        category: AgentStudioCategory::Pro,
        tagline: "Triages GitHub issues, watches CI pipelines, verifies builds, and prepares clean release checklists.",
        status_label: "CI Guardian",
        c_mid: [0xF5, 0x9E, 0x0B],
        capabilities: &["PR Reviews", "Auto-Tests", "Release Ops"],
        dna_scope: "Active repositories, CI status, coding conventions & release gates",
        schedule: "Continuous",
        quick_prompts: &[
            "Check CI health across release branches",
            "Prepare demo environment for Tokyo keynote",
            "Summarize open P0 issues before launch",
        ],
        sample_reply: "Watching builds and demo readiness. I will signal Marketer and Planner as soon as release checks go green.",
    },
    ShowcaseAgent {
        id: "wellness",
        name: "Wellness",
        role: "Health & Routine",
        mascot: "frog",
        category: AgentStudioCategory::Personal,
        tagline: "Tracks sleep hygiene, jet-lag recovery, allergy-safe meal tips, hydration, and focus breaks tailored to your DNA.",
        status_label: "DNA Aware",
        c_mid: [0xEC, 0x48, 0x99],
        capabilities: &["Sleep Coach", "Allergy Safe", "Jet-Lag Plan"],
        dna_scope: "Sleep target, allergies, workout cadence & travel timezones (local)",
        schedule: "4x Daily",
        quick_prompts: &[
            "Build a Tokyo timezone jet-lag shift plan",
            "Check sleep debt vs this week's calendar",
            "Suggest allergy-safe recovery meals",
        ],
        sample_reply: "Monitoring sleep and travel recovery so heavy sprint or summit weeks stay sustainable.",
    },
];

struct BoardMessage {
    from_id: &'static str,
    to_label: &'static str,
    time: &'static str,
    body: &'static str,
    artifact: &'static str,
}

struct BoardTask {
    id: &'static str,
    title: &'static str,
    status: &'static str,
    summary: &'static str,
    participants: &'static [&'static str],
    messages: &'static [BoardMessage],
}

const BOARD_TASKS: [BoardTask; 3] = [
    BoardTask {
        id: "tokyo-summit",
        title: "Tokyo Product Summit",
        status: "5 agents collaborating",
        summary: "End-to-end trip logistics, budget cap check, venue vetting, keynote demo prep & launch comms for Oct 14–18.",
        participants: &["planner", "travel", "finance", "researcher", "marketer"],
        messages: &[
            BoardMessage {
                from_id: "planner",
                to_label: "@Travel @Finance @Researcher",
                time: "09:12",
                body: "Opening coordinated task for Tokyo Product Summit (Oct 14–18). Calendar cleared for 5 days plus 1 recovery day. @Travel please lock flight/hotel shortlist, @Researcher vet 2 Shibuya briefing venues, @Finance enforce the $6,500 hard cap.",
                artifact: "Milestone plan · 4 subtasks dispatched",
            },
            BoardMessage {
                from_id: "travel",
                to_label: "@Finance @Planner",
                time: "09:14",
                body: "Found nonstop ANA round-trip at $1,280 (18% below 60-day median) and 4 nights at Shibuya Stream Excel ($1,460 refundable). Total travel + lodging = $2,740. Holding both options in draft until @Finance signs off.",
                artifact: "Itinerary draft · $2,740 estimated",
            },
            BoardMessage {
                from_id: "finance",
                to_label: "@Travel @Researcher",
                time: "09:15",
                body: "Approved travel estimate ($2,740). USD/JPY is favorable right now; setting $1,800 ceiling for venue/AV and $1,960 reserve for dining & local transit. Total stays $420 under the $6,500 cap.",
                artifact: "Budget check passed · $6,080 / $6,500",
            },
            BoardMessage {
                from_id: "researcher",
                to_label: "@Planner @Marketer",
                time: "09:18",
                body: "Verified 2 Shibuya venues with 1Gbps dedicated fiber and 4K HDMI capture. Top pick: Hikarie Hall Room B ($1,450/day, 4 min walk from @Travel's hotel). Attached guest list of 18 local founders & press.",
                artifact: "Venue dossier · 18 contacts verified",
            },
            BoardMessage {
                from_id: "marketer",
                to_label: "@Planner @All",
                time: "09:21",
                body: "Drafted invite sequence, keynote teaser thread, and partner recap pack using @Researcher's guest list. Queued for owner approval in UMA Chat once @Travel confirms tickets.",
                artifact: "3 drafts queued · Ready for owner review",
            },
        ],
    },
    BoardTask {
        id: "q3-release",
        title: "Q3 Launch & Release",
        status: "4 agents collaborating",
        summary: "Coordinate CI freeze, benchmark verification, cloud spend forecast, and public announcement thread.",
        participants: &["builder", "researcher", "finance", "marketer"],
        messages: &[
            BoardMessage {
                from_id: "builder",
                to_label: "@Researcher @Marketer",
                time: "11:04",
                body: "Release candidate v2.4.0 passed all 163 workspace tests with 0 warnings. Binary size down 14% and cold start under 280ms. Ready for benchmark comparison.",
                artifact: "RC v2.4.0 · All checks green",
            },
            BoardMessage {
                from_id: "researcher",
                to_label: "@Marketer @Builder",
                time: "11:07",
                body: "Cross-checked cold-start & memory footprint against top 3 Electron competitors: Watchman native uses 4.8x less RAM idle. Citations and charts attached for the release post.",
                artifact: "Benchmark table · Verified locally",
            },
            BoardMessage {
                from_id: "finance",
                to_label: "@Builder",
                time: "11:10",
                body: "Projected inference & CDN costs for launch-week traffic spike (+5x users) stay within monthly runway threshold. No tier limit warnings.",
                artifact: "Infra forecast · Green",
            },
            BoardMessage {
                from_id: "marketer",
                to_label: "@Builder @All",
                time: "11:14",
                body: "Assembled launch changelog, 6-post X thread, and HN Show draft using @Researcher's verified numbers. Waiting on final release tag from @Builder.",
                artifact: "Launch kit · Awaiting release tag",
            },
        ],
    },
    BoardTask {
        id: "weekly-reset",
        title: "Personal Week Reset",
        status: "4 agents collaborating",
        summary: "Balance calendar load, sleep recovery, weekend getaway fares, and monthly subscription cleanup.",
        participants: &["planner", "wellness", "travel", "finance"],
        messages: &[
            BoardMessage {
                from_id: "wellness",
                to_label: "@Planner",
                time: "07:30",
                body: "Sleep averaged 6h 15m over the past 3 nights. Recommending no calls before 9:30 AM Tue–Thu and a 45-min afternoon walk block.",
                artifact: "Recovery window requested",
            },
            BoardMessage {
                from_id: "planner",
                to_label: "@Wellness @Travel",
                time: "07:32",
                body: "Moved two internal syncs to 10:30 AM and protected 4:30 PM recovery blocks. Friday afternoon is clear if @Travel has a short weekend option.",
                artifact: "Calendar rebalanced · 3 slots shifted",
            },
            BoardMessage {
                from_id: "travel",
                to_label: "@Finance @Wellness",
                time: "07:35",
                body: "Found quiet coastal cabin 90 min away for Fri–Sun ($340 total, allergy-safe kitchen noted from DNA). Checking with @Finance before holding.",
                artifact: "Weekend hold · $340",
            },
            BoardMessage {
                from_id: "finance",
                to_label: "@Travel @Planner",
                time: "07:37",
                body: "Weekend trip fits personal leisure bucket; also spotted 2 unused cloud subscriptions ($78/mo) ready for cancellation review.",
                artifact: "Leisure approved · $78/mo savings found",
            },
        ],
    },
];

fn rgb(c: [u8; 3]) -> Color {
    Color::srgb_u8(c[0], c[1], c[2])
}

fn find_agent(id: &str) -> &'static ShowcaseAgent {
    AGENTS_SHOWCASE
        .iter()
        .find(|a| a.id == id)
        .unwrap_or(&AGENTS_SHOWCASE[0])
}

fn agent_mascot_icon(agent: &ShowcaseAgent) -> &'static Icon {
    ic::mascot_icon_by_name(agent.mascot).unwrap_or(&ic::BOT)
}

fn is_agent_auto_on(s: &WatchmanState, id: &str) -> bool {
    s.ac.agent_automation_on.get(id).copied().unwrap_or(true)
}

fn is_agent_board_on(s: &WatchmanState, id: &str) -> bool {
    s.ac.agent_board_collab_on.get(id).copied().unwrap_or(true)
}

fn open_coming_soon(st: &mut WatchmanState, title: impl Into<String>, detail: impl Into<String>) {
    st.ac.agents_coming_soon = Some((title.into(), detail.into()));
}

/// Renders the Agents Studio split page with a horizontally bounded right workspace pane.
/// Topic: layout containment
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    // Wrap the right pane in a zero-basis `clip_x` flex slot so wide cards never clip off right.
    row()
        .key("page-agents")
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .clip_x()
        .w_full()
        .child(sidebar_view(s, t))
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

/* ── Left Sidepane (`280px`, Automations-style neumorphic cards + mascots) ─ */

fn sidebar_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let cat = s.ac.agent_category;
    let visible: Vec<&ShowcaseAgent> = AGENTS_SHOWCASE
        .iter()
        .filter(|a| cat == AgentStudioCategory::All || a.category == cat)
        .collect();

    // Top bar: `All / Personal / Pro` filter + `+` Create Agent button
    let mut tabs = row().grow(1.0).min_w(0.0).gap(4.0);
    for c in AgentStudioCategory::ALL {
        let active = cat == c;
        let btn = row()
            .key(format!("agents-cat-{c:?}").to_ascii_lowercase())
            .role("button")
            .label(c.label())
            .grow(1.0)
            .h(26.0)
            .center()
            .hover(t.selection_subtle)
            .on_press(move |st: &mut WatchmanState| {
                st.ac.agent_category = c;
                st.ac.agents_coming_soon = None;
            })
            .child(
                text(c.label())
                    .font(typo::small())
                    .color(if active { t.content } else { t.content_muted }),
            );
        tabs = tabs.child(if active {
            neu_raised(btn, t, 6.0)
        } else {
            btn.radius(6.0)
        });
    }

    let top_bar = row()
        .key("agents-sidebar-bar")
        .w_full()
        .h(42.0)
        .px(10.0)
        .center_y()
        .gap(6.0)
        .child(tabs)
        .child(icon_button(
            t,
            "agents-create-btn",
            &ic::PLUS,
            "Create custom agent (Coming Soon)",
            26.0,
            false,
            false,
            |st: &mut WatchmanState| {
                open_coming_soon(
                    st,
                    "Create Custom Agent",
                    "Design your own autonomous agent with a pixel mascot, schedule, tools, and All Agents Board permissions — launching soon.",
                );
            },
        ));

    // All Agents Communication Board card (Automations-style neumorphic card)
    let board_active = s.ac.agent_pane == AgentStudioPane::Board;
    let board_card_inner = col()
        .key("agents-pane-board")
        .role("button")
        .label("All Agents Board")
        .w_full()
        .min_w(0.0)
        .padding(10.0)
        .gap(5.0)
        .hover(t.selection_subtle)
        .on_press(|st: &mut WatchmanState| {
            st.ac.agent_pane = AgentStudioPane::Board;
            st.ac.agents_coming_soon = None;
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
                            &ic::MESSAGE_SQUARE,
                            13.0,
                            if board_active { t.accent } else { t.content_faint },
                        ))
                        .child(
                            text("COMMUNICATION BOARD")
                                .font(typo::badge())
                                .color(t.content_faint),
                        ),
                )
                .child(badge(
                    t,
                    format!("{} tasks", BOARD_TASKS.len()),
                    t.accent,
                )),
        )
        .child(
            text("All Agents")
                .font(typo::body_medium())
                .color(t.content),
        )
        .child(
            text("Multi-agent task coordination feed")
                .font(typo::small())
                .color(t.content_muted)
                .truncate(),
        );
    let board_card = if board_active {
        neu_raised(board_card_inner, t, 10.0)
    } else {
        neu_outset(board_card_inner, t, 10.0)
    };

    // Per-agent cards with pixel mascot, Settings gear icon, and Automation On/Off switch
    let mut list = col()
        .key("agents-sidebar-list")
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
                    text("AGENTS")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(
                    text(format!("{}", visible.len()))
                        .font(typo::badge())
                        .color(t.content_faint),
                ),
        );

    for a in visible {
        let selected = s.ac.agent_pane != AgentStudioPane::Board && s.ac.selected_agent_id == a.id;
        let settings_open =
            s.ac.agent_pane == AgentStudioPane::AgentSettings && s.ac.selected_agent_id == a.id;
        let enabled = is_agent_auto_on(s, a.id);
        let accent = rgb(a.c_mid);
        let id_chat = a.id;
        let id_chat2 = a.id;
        let id_cfg = a.id;
        let id_tog = a.id;

        let mascot_badge = neu_inset(
            el().size(24.0, 24.0)
                .center()
                .child(icon(agent_mascot_icon(a), 14.0).color(accent)),
            t,
            6.0,
        );

        let card_base = col()
            .key(format!("agent-card-{}", a.id))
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
                                st.ac.selected_agent_id = id_chat.into();
                                st.ac.agent_pane = AgentStudioPane::AgentChat;
                                st.ac.agents_coming_soon = None;
                            })
                            .child(mascot_badge)
                            .child(
                                text(a.schedule)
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
                                format!("agent-settings-btn-{}", a.id),
                                &ic::SETTINGS,
                                format!("{} automation settings", a.name),
                                22.0,
                                settings_open,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.ac.selected_agent_id = id_cfg.into();
                                    st.ac.agent_pane = AgentStudioPane::AgentSettings;
                                    st.ac.agents_coming_soon = None;
                                },
                            ))
                            .child(toggle_switch(
                                t,
                                format!("agent-sw-{}", a.id),
                                format!("{} automation", a.name),
                                enabled,
                                move |st: &mut WatchmanState| {
                                    let next = !is_agent_auto_on(st, id_tog);
                                    st.ac.agent_automation_on.insert(id_tog.into(), next);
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
                        st.ac.selected_agent_id = id_chat2.into();
                        st.ac.agent_pane = AgentStudioPane::AgentChat;
                        st.ac.agents_coming_soon = None;
                    })
                    .child(
                        row()
                            .w_full()
                            .min_w(0.0)
                            .center_y()
                            .justify_between()
                            .gap(6.0)
                            .child(
                                text(a.name)
                                    .font(typo::body_medium())
                                    .color(t.content)
                                    .truncate(),
                            )
                            .child(
                                text(a.category.label())
                                    .font(typo::badge())
                                    .color(t.content_faint),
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
                                text(a.role)
                                    .font(typo::small())
                                    .color(t.content_muted)
                                    .truncate(),
                            )
                            .child(
                                text(if enabled { a.status_label } else { "Paused" })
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
        .key("agents-sidebar")
        .w(280.0)
        .h_full()
        .fill(t.sidebar_bg)
        .child(top_bar)
        .child(glass_divider(t))
        .child(list)
}

/* ── Main Stage Router ───────────────────────────────────────────────────── */

fn main_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    if let Some((title, detail)) = s.ac.agents_coming_soon.as_ref() {
        return coming_soon_stage(s, t, title, detail);
    }

    match s.ac.agent_pane {
        AgentStudioPane::Board => all_agents_board_view(s, t),
        AgentStudioPane::AgentChat => selected_agent_shell(s, t, kit, overlays, false),
        AgentStudioPane::AgentSettings => selected_agent_shell(s, t, kit, overlays, true),
    }
}

/* ── View 1: All Agents Communication Board (View-Only Chat Box, No Send) ── */

/// Renders the view-only All Agents Communication Board with horizontally clipped scroll stream.
/// Topic: layout containment
fn all_agents_board_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let idx = s.ac.selected_board_task.min(BOARD_TASKS.len() - 1);
    let task = &BOARD_TASKS[idx];

    // Task switcher pills (always wraps cleanly inside frame)
    let mut task_tabs = wrap_row(6.0).w_full().min_w(0.0);
    for (ti, bt) in BOARD_TASKS.iter().enumerate() {
        let active = ti == idx;
        let tab_btn = row()
            .key(format!("board-task-{ti}"))
            .role("button")
            .label(bt.title)
            .h(28.0)
            .px(10.0)
            .center_y()
            .gap(6.0)
            .hover(t.selection_subtle)
            .on_press(move |st: &mut WatchmanState| {
                st.ac.selected_board_task = ti;
            })
            .child(
                text(bt.title)
                    .font(typo::small())
                    .color(if active { t.content } else { t.content_muted }),
            );
        task_tabs = task_tabs.child(if active {
            neu_raised(tab_btn, t, 7.0)
        } else {
            neu_outset(tab_btn, t, 7.0)
        });
    }

    // Participating agent mascots strip (on its own wrapped row so nothing clips right edge)
    let mut crew_strip = wrap_row(6.0).w_full().min_w(0.0);
    for pid in task.participants {
        let a = find_agent(pid);
        let accent = rgb(a.c_mid);
        let aid = a.id;
        crew_strip = crew_strip.child(neu_outset(
            row()
                .key(format!("board-crew-{}-{}", task.id, a.id))
                .role("button")
                .label(format!("Open {} chat", a.name))
                .h(26.0)
                .px(8.0)
                .center_y()
                .gap(6.0)
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    st.ac.selected_agent_id = aid.into();
                    st.ac.agent_pane = AgentStudioPane::AgentChat;
                })
                .child(icon(agent_mascot_icon(a), 12.0).color(accent))
                .child(text(a.name).font(typo::small()).color(t.content)),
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
                            text("All Agents · Communication Board")
                                .font(typo::page_title())
                                .color(t.content)
                                .truncate(),
                        )
                        .child(badge(t, "Coming Soon", t.accent)),
                )
                .child(badge(t, task.status, t.sage)),
        )
        .child(
            text(task.summary)
                .font(typo::small())
                .color(t.content_muted)
                .w_full()
                .wrap(),
        )
        .child(task_tabs)
        .child(crew_strip);

    // View-only agent-to-agent communication stream (NO send input / NO send button)
    let mut feed = col()
        .key("agents-board-stream")
        .w_full()
        .max_w(900.0)
        .gap(10.0);

    for (mi, msg) in task.messages.iter().enumerate() {
        let sender = find_agent(msg.from_id);
        let accent = rgb(sender.c_mid);
        let sid = sender.id;

        let mascot_box = neu_inset(
            el().size(30.0, 30.0)
                .center()
                .child(icon(agent_mascot_icon(sender), 16.0).color(accent)),
            t,
            8.0,
        );

        let bubble = col()
            .key(format!("board-msg-{}-{mi}", task.id))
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
                                st.ac.selected_agent_id = sid.into();
                                st.ac.agent_pane = AgentStudioPane::AgentChat;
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
                                                text(sender.name)
                                                    .font(typo::body_medium())
                                                    .color(t.content),
                                            )
                                            .child(
                                                text(sender.role)
                                                    .font(typo::badge())
                                                    .color(t.content_faint)
                                                    .truncate(),
                                            ),
                                    )
                                    .child(
                                        text(format!("-> {}", msg.to_label))
                                            .font(typo::badge())
                                            .color(accent)
                                            .truncate(),
                                    ),
                            ),
                    )
                    .child(
                        text(msg.time)
                            .font(typo::badge())
                            .color(t.content_faint),
                    ),
            )
            .child(
                text(msg.body)
                    .font(typo::body())
                    .color(t.content)
                    .w_full()
                    .wrap(),
            )
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .pt(2.0)
                    .child(badge(t, msg.artifact, accent))
                    .child(
                        text("Board handoff")
                            .font(typo::badge())
                            .color(t.content_faint),
                    ),
            );

        feed = feed.child(if mi == 0 {
            neu_raised(bubble, t, 12.0)
        } else {
            neu_outset(bubble, t, 12.0)
        });
    }

    // Constrain scroll containers on X so right edges stay inside the pane on narrow windows.
    let chat_view_box = col()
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

    // Subtle read-only footer (explicitly NO composer / NO send button)
    let readonly_footer = row()
        .key("agents-board-readonly-bar")
        .w_full()
        .min_w(0.0)
        .px(24.0)
        .py(10.0)
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(7.0)
                .child(glass_icon(t, &ic::LOCK, 13.0, t.content_faint))
                .child(
                    text("View-only multi-agent communication board — agents coordinate shared tasks here automatically.")
                        .font(typo::small())
                        .color(t.content_faint)
                        .truncate(),
                ),
        )
        .child(
            text("Select an agent on the left")
                .font(typo::badge())
                .color(t.content_faint),
        );

    col()
        .key("agents-board-stage")
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .h_full()
        .child(header)
        .child(glass_divider(t))
        .child(chat_view_box)
        .child(glass_divider(t))
        .child(readonly_footer)
}

/* ── Views 2 & 3: Selected Agent Shell (Proxy-Style Chat | Settings + On/Off) */

fn selected_agent_shell(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    show_settings: bool,
) -> El {
    let agent = find_agent(&s.ac.selected_agent_id);
    let accent = rgb(agent.c_mid);
    let auto_on = is_agent_auto_on(s, agent.id);
    let id_tog = agent.id;

    let mascot_hdr = neu_raised(
        el().size(34.0, 34.0)
            .center()
            .child(icon(agent_mascot_icon(agent), 19.0).color(accent)),
        t,
        9.0,
    );

    // Exact Proxy-style segmented `Chat | Settings` switcher (`neu_inset`)
    let chat_settings_tabs = neu_inset(
        row()
            .key("agent-view-tabs")
            .padding(3.0)
            .gap(3.0)
            .child(view_tab(
                t,
                "agent-tab-chat",
                "Chat",
                &ic::MESSAGE_SQUARE,
                !show_settings,
                |st: &mut WatchmanState| {
                    st.ac.agent_pane = AgentStudioPane::AgentChat;
                    st.ac.agents_coming_soon = None;
                },
            ))
            .child(view_tab(
                t,
                "agent-tab-settings",
                "Settings",
                &ic::SETTINGS,
                show_settings,
                |st: &mut WatchmanState| {
                    st.ac.agent_pane = AgentStudioPane::AgentSettings;
                    st.ac.agents_coming_soon = None;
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
                                            text(agent.name)
                                                .font(typo::page_title())
                                                .color(t.content)
                                                .truncate(),
                                        )
                                        .child(badge(t, "Coming Soon", accent)),
                                )
                                .child(
                                    text(agent.role)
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
                            "agent-header-auto-sw",
                            format!("{} automation", agent.name),
                            auto_on,
                            move |st: &mut WatchmanState| {
                                let next = !is_agent_auto_on(st, id_tog);
                                st.ac.agent_automation_on.insert(id_tog.into(), next);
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
                            text(format!("{} · {}", agent.schedule, agent.category.label()))
                                .font(typo::small())
                                .color(t.content_faint)
                                .truncate(),
                        ),
                )
                .child(button(
                    t,
                    "agent-open-board-btn",
                    "All Agents Board",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::MESSAGE_SQUARE),
                    None,
                    Some("View multi-agent task coordination board"),
                    |st: &mut WatchmanState| {
                        st.ac.agent_pane = AgentStudioPane::Board;
                    },
                )),
        );

    let body = if show_settings {
        agent_settings_body(s, t, agent)
    } else {
        agent_chat_body(s, t, kit, overlays, agent)
    };

    col()
        .key(if show_settings {
            "agents-settings-stage"
        } else {
            "agents-chat-stage"
        })
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .h_full()
        .child(header)
        .child(glass_divider(t))
        .child(body)
}

/* ── View 2 Body: Per-Agent Chat with Exact Copied Proxy Chat Input Box ──── */

/// Renders an individual agent's chat thread with horizontal clip bounds.
/// Topic: layout containment
fn agent_chat_body(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    agent: &'static ShowcaseAgent,
) -> El {
    let accent = rgb(agent.c_mid);

    let mut caps = wrap_row(6.0);
    for &cap in agent.capabilities {
        caps = caps.child(badge(t, cap, accent));
    }

    let mut prompts = wrap_row(8.0);
    for (pi, prompt) in agent.quick_prompts.iter().enumerate() {
        let p_str = *prompt;
        prompts = prompts.child(neu_outset(
            row()
                .key(format!("agent-qprompt-{}-{pi}", agent.id))
                .role("button")
                .label(p_str)
                .px(10.0)
                .py(7.0)
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    st.ac.agent_chat_input = TextEdit::new(p_str);
                })
                .child(text(p_str).font(typo::small()).color(t.content)),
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
                    .center_y()
                    .gap(8.0)
                    .child(icon(agent_mascot_icon(agent), 16.0).color(accent))
                    .child(text(agent.name).font(typo::body_medium()).color(t.content))
                    .child(
                        text("· Private agent thread")
                            .font(typo::badge())
                            .color(t.content_faint),
                    ),
            )
            .child(
                text(agent.sample_reply)
                    .font(typo::body())
                    .color(t.content)
                    .w_full()
                    .wrap(),
            )
            .child(
                text(agent.tagline)
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .wrap(),
            )
            .child(caps),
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
                    text("TRY ASKING")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(prompts),
        );

    // Constrain agent chat stream horizontally inside the scroll viewport.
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

    // Copied 1:1 from Proxy Chat Composer (`pages/automations/proxy.rs`):
    // - Top-right `?` Voice Help Blob (`help_tooltip`)
    // - Multiline `glass_textarea`
    // - Bottom-left: `+` Mode popover (`Direct Task` | `Delegate to Board`) + `chip_button`
    // - Bottom-right: Unified Model Picker + Voice/Hands-Free controls + Send arrow button
    let plus_trigger = icon_button(
        t,
        "agents-mode-btn",
        &ic::PLUS,
        "Choose agent task mode (Direct Task or Delegate to Board)",
        26.0,
        s.ac.agent_plus_menu_open,
        false,
        |st: &mut WatchmanState| st.ac.agent_plus_menu_open = !st.ac.agent_plus_menu_open,
    );
    let plus_body = col()
        .key("agents-mode-popover")
        .w_full()
        .padding(4.0)
        .gap(2.0)
        .child(menu_header(t, "AGENT TASK MODE"))
        .child(menu_item(
            t,
            "agents-mode-direct",
            "Direct Task",
            Some("Run privately with this agent using your DNA"),
            Some(&ic::BOT),
            s.ac.agent_chat_mode == "direct",
            true,
            None,
            |st: &mut WatchmanState| {
                st.ac.agent_chat_mode = "direct";
                st.ac.agent_plus_menu_open = false;
            },
        ))
        .child(menu_item(
            t,
            "agents-mode-board",
            "Delegate to Board",
            Some("Coordinate with other agents on the All Agents Board"),
            Some(&ic::MESSAGE_SQUARE),
            s.ac.agent_chat_mode == "board",
            false,
            None,
            |st: &mut WatchmanState| {
                st.ac.agent_chat_mode = "board";
                st.ac.agent_plus_menu_open = false;
            },
        ));
    let plus_pop = glass_popover(
        "agents-mode-pop",
        t,
        kit,
        overlays,
        s.ac.agent_plus_menu_open,
        Placement::TopStart,
        260.0,
        plus_trigger,
        plus_body,
        |st: &mut WatchmanState| st.ac.agent_plus_menu_open = false,
    );

    let compact = s.page_main_width(280.0) < 580.0;
    let mode_label = if s.ac.agent_chat_mode == "direct" {
        "Direct Task"
    } else {
        "Delegate to Board"
    };
    let mode_chip = chip_button(
        t,
        "agents-mode-chip",
        if compact { "" } else { mode_label },
        Some(if s.ac.agent_chat_mode == "direct" {
            &ic::BOT
        } else {
            &ic::MESSAGE_SQUARE
        }),
        true,
        format!("{mode_label} — Switch between Direct Task and Delegate to Board"),
        |st: &mut WatchmanState| st.ac.agent_plus_menu_open = !st.ac.agent_plus_menu_open,
    );

    let model_picker = model_picker_popover_compact(s, t, kit, overlays, Placement::TopEnd, compact);
    let voice_group = voice_controls(s, t, kit, overlays);

    let placeholder = if s.ac.agent_chat_mode == "board" {
        format!("Give {} a multi-agent task to coordinate on the Board…", agent.name)
    } else {
        format!("Message {} ({})…", agent.name, agent.role)
    };
    let has_text = !s.ac.agent_chat_input.text.trim().is_empty();
    let send_name = agent.name;
    let send_name_key = agent.name;

    let send_btn_base = el()
        .key("agents-chat-send-btn")
        .role("button")
        .label("Send")
        .help(format!("Send message to {} (Coming Soon)", agent.name))
        .size(27.0, 27.0)
        .center()
        .hover(t.selection)
        .press(t.selection_strong)
        .on_press(move |st: &mut WatchmanState| {
            open_coming_soon(
                st,
                format!("{send_name} Agent Chat"),
                "Private specialist chats with multi-agent Board delegation, live voice, and DNA memory are launching soon.",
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

    let composer_top_right = row()
        .key("agents-composer-top")
        .w_full()
        .px(12.0)
        .pt(8.0)
        .pb(0.0)
        .center_y()
        .justify_end()
        .child(crate::shell::voice_help::composer_orb(
            s,
            t,
            kit,
            overlays,
            "spaces",
            "agents-help-btn",
        ));

    let composer_inner = col()
        .key("agents-composer")
        .w_full()
        .child(composer_top_right)
        .child(el().w_full().px(10.0).py(4.0).child(glass_textarea(
            kit,
            &s.ac.agent_chat_input,
            &placeholder,
            1,
            6,
            |st: &mut WatchmanState| &mut st.ac.agent_chat_input,
            move |st: &mut WatchmanState, ev, _| {
                if ev.key == Key::Enter && !ev.mods.shift {
                    open_coming_soon(
                        st,
                        format!("{send_name_key} Agent Chat"),
                        "Private specialist chats with multi-agent Board delegation, live voice, and DNA memory are launching soon.",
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

    let composer_dock = col()
        .key("agents-composer-dock")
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
        );

    col()
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .child(feed_scroll)
        .child(composer_dock)
}

/* ── View 3 Body: Right-Pane Agent Settings (Automation On/Off + Board) ──── */

/// Renders per-agent automation and DNA settings inside a horizontally bounded scroll container.
/// Topic: layout containment
fn agent_settings_body(
    s: &WatchmanState,
    t: &WatchmanTheme,
    agent: &'static ShowcaseAgent,
) -> El {
    let accent = rgb(agent.c_mid);
    let auto_on = is_agent_auto_on(s, agent.id);
    let board_on = is_agent_board_on(s, agent.id);
    let id_auto = agent.id;
    let id_board = agent.id;
    let name_sched = agent.name;
    let name_save = agent.name;

    let mut cap_chips = row().w_full().min_w(0.0).flex_wrap().center_y().gap(6.0);
    for &cap in agent.capabilities {
        cap_chips = cap_chips.child(badge(t, cap, accent));
    }

    let automation_group = settings_group(
        t,
        Some("Automation & Board Coordination"),
        vec![
            settings_row(
                t,
                format!("Enable {} automation", agent.name),
                Some("Run scheduled checks, triggers, and background alerts for this agent."),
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
                        "agent-settings-auto-sw",
                        format!("Enable {} automation", agent.name),
                        auto_on,
                        move |st: &mut WatchmanState| {
                            let next = !is_agent_auto_on(st, id_auto);
                            st.ac.agent_automation_on.insert(id_auto.into(), next);
                        },
                    )),
            ),
            settings_row(
                t,
                "Collaborate on All Agents Board",
                Some("Allow this agent to join shared multi-agent tasks and send handoffs to other agents."),
                toggle_switch(
                    t,
                    "agent-settings-board-sw",
                    "Collaborate on All Agents Board",
                    board_on,
                    move |st: &mut WatchmanState| {
                        let next = !is_agent_board_on(st, id_board);
                        st.ac.agent_board_collab_on.insert(id_board.into(), next);
                    },
                ),
            ),
            settings_row(
                t,
                "Run cadence",
                Some("When this agent wakes up to check triggers or post updates."),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(badge(t, agent.schedule, accent))
                    .child(button(
                        t,
                        "agent-settings-schedule-btn",
                        "Edit schedule",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            open_coming_soon(
                                st,
                                format!("{name_sched} Schedule"),
                                "Custom cron triggers, event hooks, and quiet-hours rules per agent are launching soon.",
                            );
                        },
                    )),
            ),
        ],
    );

    let dna_group = settings_group(
        t,
        Some("Capabilities & Local DNA Scope"),
        vec![
            settings_row(
                t,
                "Enabled skills",
                Some(agent.tagline),
                cap_chips,
            ),
            settings_row(
                t,
                "Private DNA context",
                Some(agent.dna_scope),
                badge(t, "Local-only", t.sage),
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
            "agent-settings-save-btn",
            "Save Settings",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::CHECK),
            None,
            None,
            move |st: &mut WatchmanState| {
                open_coming_soon(
                    st,
                    format!("{name_save} Automation Settings"),
                    "Per-agent automation rules, schedules, and Board handoff permissions are launching soon.",
                );
            },
        ));

    // Constrain agent settings scroll view on X so settings groups never clip past the right edge.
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
                .child(dna_group)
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
    let shape = if let Some(sim) = &s.ac.agents_coming_soon_dots {
        sim.build_shape(t, art_w, art_h)
    } else {
        crate::pages::chat::dot_field::DotFieldSim::agents_studio().build_shape(t, art_w, art_h)
    };

    let dot_art = el()
        .key("agents-coming-soon-dots")
        .size(art_w, art_h)
        .help("Move pointer or click across the dots")
        .on_pointer_move_local(|st: &mut WatchmanState, ev, _| {
            let mx = (ev.x / ev.w.max(1.0)).clamp(0.0, 1.0) * crate::pages::chat::dot_field::FULL_W;
            let my = (ev.y / ev.h.max(1.0)).clamp(0.0, 1.0) * crate::pages::chat::dot_field::FULL_H;
            let sim = st
                .ac
                .agents_coming_soon_dots
                .get_or_insert_with(crate::pages::chat::dot_field::DotFieldSim::agents_studio);
            sim.pointer = Some([mx, my]);
        })
        .on_hover_change(|st: &mut WatchmanState, over, _| {
            if !over
                && let Some(sim) = st.ac.agents_coming_soon_dots.as_mut()
            {
                sim.pointer = None;
            }
        })
        .on_press(|st: &mut WatchmanState| {
            let sim = st
                .ac
                .agents_coming_soon_dots
                .get_or_insert_with(crate::pages::chat::dot_field::DotFieldSim::agents_studio);
            let [cx, cy] = sim.pointer.unwrap_or([
                crate::pages::chat::dot_field::FULL_W * 0.5,
                crate::pages::chat::dot_field::FULL_H * 0.5,
            ]);
            sim.impulse(cx, cy);
        })
        .child(canvas(shape).size(art_w, art_h));

    let card = neu_raised(
        col()
            .key("agents-coming-soon-card")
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
                    "agents-coming-soon-dismiss",
                    "Back to Agents",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        st.ac.agents_coming_soon = None;
                    },
                )),
            ),
        t,
        16.0,
    );

    col()
        .key("agents-coming-soon-stage")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .center()
        .padding(24.0)
        .child(card)
}

#[cfg(test)]
mod tests {
    /// Verifies the Agents split page stays bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn agents_page_stays_within_narrow_viewport() {
        let s = crate::state::WatchmanState { page: crate::state::Page::Agents, ..Default::default() };
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("agents-board-stage").expect("agents board laid out");
        assert!(x > 0.0 && x < 820.0, "agents pane overflowed right: {x}");
    }
}
