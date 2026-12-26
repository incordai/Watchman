//! Global Ctrl+K Unified Search & Command Palette (`SearchView.tsx` + Command Palette port):
//! Searches live Conversations/Sessions, Projects, Project Files, Pages/Settings, and Quick Actions.

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, col, el};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{glass_input, glass_modal, menu_header, menu_item};
use watchman_theme::WatchmanTheme;

use crate::state::{Page, SettingsSection, WatchmanState};

pub fn search_overlay(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let query = s.search_query.text.trim().to_lowercase();
    let targets: [(&'static str, &'static str, Option<Page>, Option<SettingsSection>); 15] = [
        ("Session", "Project sessions, explorer, and live Git changes", Some(Page::Workspace), None),
        ("Chat", "Multi-thread assistant, Research, Computer Use & Link Previews", Some(Page::Chat), None),
        ("Inbox", "Unified email, PR checks, issue trackers, outreach & alerts", Some(Page::Inbox), None),
        ("Memory", "Inmem redb store, Topics, Knowledge Graph, Rules, Guards & Insights", Some(Page::Memory), None),
        ("Notes", "Persistent Markdown workspace notes (notes.json)", Some(Page::Notes), None),
        ("Automations", "Calendar, reminders, background jobs, auditor & Insi", Some(Page::Automations), None),
        ("Network", "Team Network Globe, peer topology & mesh IPs", Some(Page::Network), None),
        ("Design", "Media Studio (image/video/voice) & pure-Rust GPU Whiteboard", Some(Page::Design), None),
        ("Agents", "Live agents, Orchestrator, sandboxes, skills & benchmarks", Some(Page::Agents), None),
        ("Company", "Spaces, teams, P2P folders, connectors & vault", Some(Page::Company), None),
        ("Settings · Services", "All 4 Incord HTTP daemons & host diagnostics", None, Some(SettingsSection::Services)),
        ("Settings · Connectors", "connectors.json & scoped vault secrets", None, Some(SettingsSection::Connectors)),
        ("Settings · Phones & devices", "Paired devices, QR LAN pairing & local RPC", None, Some(SettingsSection::Phones)),
        ("Settings · Appearance", "Theme, HSL tint, glass opacity, and blur", None, Some(SettingsSection::Appearance)),
        ("Settings · General", "Alerts, workspace panels, and startup", None, Some(SettingsSection::General)),
    ];

    let mut results = col().gap(2.0).w_full();

    // 1. Live Conversations / Sessions search when a query is entered
    if !query.is_empty() {
        let mut sess_hits: Vec<(usize, String, String)> = Vec::new();
        for (idx, sess) in s.sessions.iter().enumerate() {
            let in_title = sess.title.to_lowercase().contains(&query);
            let turn_snippet = sess.turns.iter().rev().find_map(|tr| {
                if tr.user_prompt.to_lowercase().contains(&query) {
                    Some(tr.user_prompt.chars().take(72).collect::<String>())
                } else if tr.assistant_markdown.to_lowercase().contains(&query) {
                    Some(tr.assistant_markdown.chars().take(72).collect::<String>())
                } else {
                    None
                }
            });
            if in_title || turn_snippet.is_some() {
                let sub = turn_snippet.unwrap_or_else(|| {
                    format!("{} · {}", sess.agent, sess.project_path)
                });
                sess_hits.push((idx, sess.title.clone(), sub));
                if sess_hits.len() >= 6 {
                    break;
                }
            }
        }
        if !sess_hits.is_empty() {
            results = results.child(menu_header(t, "CONVERSATIONS"));
            for (idx, title, sub) in sess_hits {
                results = results.child(menu_item(
                    t,
                    format!("cmd-sess-{idx}"),
                    title,
                    Some(&sub),
                    Some(&ic::MESSAGE_SQUARE),
                    false,
                    false,
                    None,
                    move |st: &mut WatchmanState| {
                        st.search_open = false;
                        st.active_session = idx;
                        st.navigate(Page::Workspace);
                    },
                ));
            }
        }

        // 2. Live Projects search
        let proj_hits: Vec<(usize, String, String)> = s
            .engine
            .projects
            .iter()
            .enumerate()
            .filter(|(_, p)| {
                !s.is_project_archived(&p.path)
                    && (p.name.to_lowercase().contains(&query)
                        || p.path.to_lowercase().contains(&query))
            })
            .take(5)
            .map(|(i, p)| (i, p.name.clone(), p.path.clone()))
            .collect();
        if !proj_hits.is_empty() {
            results = results.child(menu_header(t, "PROJECTS"));
            for (pidx, name, path) in proj_hits {
                results = results.child(menu_item(
                    t,
                    format!("cmd-proj-{pidx}"),
                    name,
                    Some(&path),
                    Some(&ic::FOLDER),
                    false,
                    false,
                    None,
                    move |st: &mut WatchmanState| {
                        st.search_open = false;
                        st.select_project(pidx);
                        st.navigate(Page::Workspace);
                    },
                ));
            }
        }

        // 3. Live Project Files search across cached workspace directories
        let mut file_hits: Vec<String> = Vec::new();
        for entries in s.ws.dir_cache.values() {
            for e in entries {
                if !e.is_dir && e.rel_path.to_lowercase().contains(&query) {
                    file_hits.push(e.rel_path.clone());
                    if file_hits.len() >= 6 {
                        break;
                    }
                }
            }
            if file_hits.len() >= 6 {
                break;
            }
        }
        if !file_hits.is_empty() {
            results = results.child(menu_header(t, "FILES"));
            for (fi, fpath) in file_hits.into_iter().enumerate() {
                let fp = fpath.clone();
                results = results.child(menu_item(
                    t,
                    format!("cmd-file-{fi}"),
                    fpath,
                    Some("Open in Workspace viewer"),
                    Some(&ic::FILE_TEXT),
                    false,
                    false,
                    None,
                    move |st: &mut WatchmanState| {
                        st.search_open = false;
                        st.navigate(Page::Workspace);
                        st.open_workspace_file(fp.clone());
                    },
                ));
            }
        }
    }

    // 4. Pages, Settings & Quick Actions
    let mut matched_targets = 0usize;
    for (name, desc, page, sec) in targets {
        if !query.is_empty()
            && !name.to_lowercase().contains(&query)
            && !desc.to_lowercase().contains(&query)
        {
            continue;
        }
        if matched_targets == 0 && !query.is_empty() {
            results = results.child(menu_header(t, "PAGES & SETTINGS"));
        }
        matched_targets += 1;
        results = results.child(menu_item(
            t,
            format!("cmd-{name}"),
            name,
            Some(desc),
            Some(&ic::SEARCH),
            false,
            false,
            None,
            move |st: &mut WatchmanState| {
                st.search_open = false;
                if let Some(p) = page {
                    st.navigate(p);
                } else if let Some(section) = sec {
                    st.open_settings(section);
                }
            },
        ));
    }

    if query.is_empty()
        || "open browser tab".contains(&query)
        || "workspace top-bar chromium browser tab & incord search".contains(&query)
    {
        results = results.child(menu_item(
            t,
            "cmd-open-browser-tab",
            "Open Browser Tab",
            Some("Open a Workspace Top-Bar Chromium Browser tab & Incord Search"),
            Some(&ic::GLOBE),
            false,
            false,
            None,
            |st: &mut WatchmanState| {
                st.search_open = false;
                st.open_browser_in_top_bar(None);
            },
        ));
    }

    results = results
        .child(menu_item(
            t,
            "cmd-quick-composer",
            "Quick Composer",
            Some("Floating prompt, Git status, Quick Note & Screen Capture (Ctrl+Shift+K)"),
            Some(&ic::SPARKLES),
            false,
            false,
            None,
            |st: &mut WatchmanState| {
                st.search_open = false;
                st.open_quick_composer();
            },
        ))
        .child(menu_item(
            t,
            "cmd-live-stage",
            "Live Stage & Explain Deck",
            Some("Screen recordings catalog & interactive architecture walkthrough (Ctrl+Shift+L)"),
            Some(&ic::IMAGE),
            false,
            false,
            None,
            |st: &mut WatchmanState| {
                st.search_open = false;
                st.open_live_stage(crate::state::LiveOverlayTab::LiveStage);
            },
        ))
        .child(menu_item(
            t,
            "cmd-minibar",
            "Minimize to Floating MiniBar",
            Some("Hides main window into transparent always-on-top desktop MiniBar (Ctrl+Shift+M)"),
            Some(&ic::SPARKLES),
            false,
            false,
            None,
            |st: &mut WatchmanState| {
                st.search_open = false;
                st.toggle_floating_minibar();
            },
        ))
        .child(menu_item(
            t,
            "cmd-voice-stage",
            "Expressive Voice Stage",
            Some("GPU Voice Blob Avatar, waveform & live OS mic dictation"),
            Some(&ic::MIC),
            false,
            false,
            None,
            |st: &mut WatchmanState| {
                st.search_open = false;
                st.phase7.voice_stage_open = true;
            },
        ))
        .child(menu_item(
            t,
            "cmd-air-menu",
            "Spatial Air Menu",
            Some("Transparent desktop curved-arc Spatial Air-HUD (Ctrl+Shift+A)"),
            Some(&ic::GLOBE),
            false,
            false,
            None,
            |st: &mut WatchmanState| {
                st.search_open = false;
                st.toggle_spatial_air_hud();
            },
        ))
        .child(menu_item(
            t,
            "cmd-notifications",
            "Notifications Center",
            Some("Live SSE approvals, mute & quiet hours, activity log (Ctrl+Shift+N)"),
            Some(&ic::BELL),
            false,
            false,
            None,
            |st: &mut WatchmanState| {
                st.search_open = false;
                st.inbox_ext.notifications_drawer_open = true;
            },
        ));

    glass_modal(
        "search-modal",
        t,
        "Search & Command Palette",
        Some("Search conversations, projects, files, pages, and settings."),
        560.0,
        col()
            .w_full()
            .gap(10.0)
            .child(glass_input(
                t,
                kit,
                "cmd-search-input",
                &s.search_query,
                "Search conversations, projects, files, or settings…",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.search_query,
            ))
            .child(
                el().w_full()
                    .max_h(420.0)
                    .scroll(ScrollSpec::default())
                    .child(results),
            ),
        None,
        |st: &mut WatchmanState| st.search_open = false,
    )
}
