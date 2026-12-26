//! Exact 1:1 port of `D:\Projects\watchman\src\features\settings\ui\SettingsChatPage.tsx`.
//! ALL 7 exact compact left-aligned icon tabs:
//! 1. `Transcript` — Transcript layout (`Full width`/`Chat`), Anchor prompts to top, Smooth text reveal, Read attachments locally, Open links in (`Watchman Browser`/`System browser`)
//! 2. `Chat` — Let the agent use its own tools, Use Incord tools
//! 3. `Composer` — Follow-up behavior (`Auto`/`Queue`/`Steer`), Model controls (`Menu`/`Beside`)
//! 4. `Editor` — Format on save, Diff view (`Editor`/`Unified`)
//! 5. `Extras` — Composer mascot, Pet on the minimized bar, Pet show/hide button on the bar, Drag handle on the bar, Empty session games, Workspace notes
//! 6. `Browser` — Auto-snapshot active page + live `inbrowse (:9187)` probe
//! 7. `Logs` — Send the full session log to memory, Keep the log in Watchman for (`1`..`30` days)

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, dropdown, form_surface,
    glass_input, segment_button, segmented_tray, settings_group, settings_row, settings_tabs,
    toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{ChatSettingsTab, WatchmanState};

const CHAT_TABS: [SettingsTabDef; 7] = [
    SettingsTabDef {
        id: "transcript",
        label: "Transcript",
        icon: &ic::MESSAGE_SQUARE,
        description: Some("How a conversation reads as it grows."),
    },
    SettingsTabDef {
        id: "chat",
        label: "Chat",
        icon: &ic::BOT,
        description: Some("What the Chat window's AI can use to answer."),
    },
    SettingsTabDef {
        id: "composer",
        label: "Composer",
        icon: &ic::TERMINAL,
        description: Some("What the composer does with what you type."),
    },
    SettingsTabDef {
        id: "editor",
        label: "Editor",
        icon: &ic::PEN_LINE,
        description: Some("What happens when you save a file in the workspace editor."),
    },
    SettingsTabDef {
        id: "extras",
        label: "Extras",
        icon: &ic::SPARKLES,
        description: Some("Idle animation, minimized bar buttons, and workspace notes."),
    },
    SettingsTabDef {
        id: "browser",
        label: "Browser",
        icon: &ic::GLOBE,
        description: Some("Automatic Watchman Browser DOM snapshots via inbrowse (:9187)."),
    },
    SettingsTabDef {
        id: "logs",
        label: "Logs",
        icon: &ic::ARCHIVE,
        description: Some("Watchman keeps everything an agent says and is told in a chat, and sends it to memory."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tab = s.agent_sec.chat_tab;
    let active_id = match tab {
        ChatSettingsTab::Transcript => "transcript",
        ChatSettingsTab::Chat => "chat",
        ChatSettingsTab::Composer => "composer",
        ChatSettingsTab::Editor => "editor",
        ChatSettingsTab::Extras => "extras",
        ChatSettingsTab::Browser => "browser",
        ChatSettingsTab::Logs => "logs",
    };

    let tab_bar = settings_tabs(t, "chat-set", &CHAT_TABS, active_id, |st: &mut WatchmanState, id| {
        st.agent_sec.browser_proj_dd_open = false;
        st.agent_sec.chat_tab = match id {
            "chat" => ChatSettingsTab::Chat,
            "composer" => ChatSettingsTab::Composer,
            "editor" => ChatSettingsTab::Editor,
            "extras" => ChatSettingsTab::Extras,
            "browser" => ChatSettingsTab::Browser,
            "logs" => ChatSettingsTab::Logs,
            _ => ChatSettingsTab::Transcript,
        };
    });

    let body = match tab {
        ChatSettingsTab::Transcript => transcript_tab(s, t),
        ChatSettingsTab::Chat => chat_tools_tab(s, t),
        ChatSettingsTab::Composer => composer_tab(s, t),
        ChatSettingsTab::Editor => editor_tab(s, t),
        ChatSettingsTab::Extras => extras_tab(s, t, kit),
        ChatSettingsTab::Browser => browser_tab(s, t, kit, overlays),
        ChatSettingsTab::Logs => logs_tab(s, t),
    };

    col()
        .key("settings-chat-page")
        .w_full()
        .gap(14.0)
        .child(tab_bar)
        .child(body)
}

fn transcript_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let p = &s.agent_sec.chat_prefs;
    col()
        .key("chat-set-panel-transcript")
        .w_full()
        .child(settings_group(
            t,
            Some("Transcript"),
            vec![
                settings_row(
                    t,
                    "Transcript layout",
                    Some("Full width keeps user prompts as a spanning card. Chat aligns them to the right like a messaging app."),
                    segmented_tray(
                        t,
                        vec![
                            segment_button(t, "chat-lay-full", "Full width", p.transcript_layout == "full", |st: &mut WatchmanState, _| {
                                st.agent_sec.chat_prefs.transcript_layout = "full".into();
                                st.persist_chat_prefs();
                            }),
                            segment_button(t, "chat-lay-chat", "Chat", p.transcript_layout == "chat", |st: &mut WatchmanState, _| {
                                st.agent_sec.chat_prefs.transcript_layout = "chat".into();
                                st.persist_chat_prefs();
                            }),
                        ],
                    ),
                ),
                settings_row(
                    t,
                    "Anchor prompts to top",
                    Some("When you send, the new prompt sits at the top of the transcript and the reply grows below."),
                    toggle(t, "chat-anchor-sw", "Anchor prompts to top", p.anchor_prompts, |st: &mut WatchmanState, _| {
                        st.agent_sec.chat_prefs.anchor_prompts = !st.agent_sec.chat_prefs.anchor_prompts;
                        st.persist_chat_prefs();
                    }),
                ),
                settings_row(
                    t,
                    "Smooth text reveal",
                    Some("Reveal incoming bursts gradually. Turn off to show received text immediately."),
                    toggle(t, "chat-paced-sw", "Smooth text reveal", p.paced_reveal, |st: &mut WatchmanState, _| {
                        st.agent_sec.chat_prefs.paced_reveal = !st.agent_sec.chat_prefs.paced_reveal;
                        st.persist_chat_prefs();
                    }),
                ),
                settings_row(
                    t,
                    "Read attachments on this computer",
                    Some("Documents, images, video and audio are read locally first so the AI receives compact text instead of raw files."),
                    toggle(t, "chat-attach-sw", "Read attachments on this computer", p.read_attachments_locally, |st: &mut WatchmanState, _| {
                        st.agent_sec.chat_prefs.read_attachments_locally = !st.agent_sec.chat_prefs.read_attachments_locally;
                        st.persist_chat_prefs();
                    }),
                ),
                settings_row(
                    t,
                    "Open links in",
                    Some("Where a web link clicked in a chat, session, or terminal opens (sign-ins always use system browser)."),
                    segmented_tray(
                        t,
                        vec![
                            segment_button(t, "chat-link-wm", "Watchman Browser", p.open_links_in_watchman, |st: &mut WatchmanState, _| {
                                st.agent_sec.chat_prefs.open_links_in_watchman = true;
                                st.persist_chat_prefs();
                            }),
                            segment_button(t, "chat-link-sys", "System browser", !p.open_links_in_watchman, |st: &mut WatchmanState, _| {
                                st.agent_sec.chat_prefs.open_links_in_watchman = false;
                                st.persist_chat_prefs();
                            }),
                        ],
                    ),
                ),
            ],
        ))
}

fn chat_tools_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let p = &s.agent_sec.chat_prefs;
    col()
        .key("chat-set-panel-chat")
        .w_full()
        .child(settings_group(
            t,
            Some("Chat"),
            vec![
                settings_row(
                    t,
                    "Let the agent use its own tools",
                    Some("Claude, Codex and Antigravity search the web and read pages themselves, as they do in sessions."),
                    toggle(t, "chat-tools-sw", "Let the agent use its own tools", p.chat_agent_tools, |st: &mut WatchmanState, _| {
                        st.agent_sec.chat_prefs.chat_agent_tools = !st.agent_sec.chat_prefs.chat_agent_tools;
                        st.persist_chat_prefs();
                    }),
                ),
                settings_row(
                    t,
                    "Use Incord tools",
                    Some("Lets Chat use Incode's built-in Incord tool suite (memory, research, browser, terminal, and file tools) over local HTTP."),
                    toggle(t, "chat-incord-tools-sw", "Use Incord tools", p.chat_incord_tools, |st: &mut WatchmanState, _| {
                        st.agent_sec.chat_prefs.chat_incord_tools = !st.agent_sec.chat_prefs.chat_incord_tools;
                        st.persist_chat_prefs();
                    }),
                ),
            ],
        ))
}

fn composer_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let p = &s.agent_sec.chat_prefs;
    col()
        .key("chat-set-panel-composer")
        .w_full()
        .child(settings_group(
            t,
            Some("Composer"),
            vec![
                settings_row(
                    t,
                    "Follow-up behavior",
                    Some("Smart Auto via Haru steers same-task corrections mid-turn and queues new tasks, or always Queue / Steer."),
                    segmented_tray(
                        t,
                        [("auto", "Auto"), ("queue", "Queue"), ("steer", "Steer")]
                            .into_iter()
                            .map(|(v, lbl)| {
                                segment_button(t, format!("chat-fu-{v}"), lbl, p.follow_up_behavior == v, move |st: &mut WatchmanState, _| {
                                    st.agent_sec.chat_prefs.follow_up_behavior = v.into();
                                    st.persist_chat_prefs();
                                })
                            })
                            .collect(),
                    ),
                ),
                settings_row(
                    t,
                    "Model controls",
                    Some("Show model options beside the picker instead of inside the model menu."),
                    segmented_tray(
                        t,
                        [("menu", "Menu"), ("beside", "Beside")]
                            .into_iter()
                            .map(|(v, lbl)| {
                                segment_button(t, format!("chat-mc-{v}"), lbl, p.model_controls == v, move |st: &mut WatchmanState, _| {
                                    st.agent_sec.chat_prefs.model_controls = v.into();
                                    st.persist_chat_prefs();
                                })
                            })
                            .collect(),
                    ),
                ),
            ],
        ))
}

fn editor_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let p = &s.agent_sec.chat_prefs;
    col()
        .key("chat-set-panel-editor")
        .w_full()
        .child(settings_group(
            t,
            Some("Editor"),
            vec![
                settings_row(
                    t,
                    "Format on save",
                    Some("Run formatter on supported files before writing. Off keeps the exact text you typed."),
                    toggle(t, "chat-fmt-sw", "Format on save", p.format_on_save, |st: &mut WatchmanState, _| {
                        st.agent_sec.chat_prefs.format_on_save = !st.agent_sec.chat_prefs.format_on_save;
                        st.persist_chat_prefs();
                    }),
                ),
                settings_row(
                    t,
                    "Diff view",
                    Some("Editor keeps working-tree changes in the file. Unified stacks every changed file in one review."),
                    segmented_tray(
                        t,
                        [("editor", "Editor"), ("unified", "Unified")]
                            .into_iter()
                            .map(|(v, lbl)| {
                                segment_button(t, format!("chat-diff-{v}"), lbl, p.diff_viewer == v, move |st: &mut WatchmanState, _| {
                                    st.agent_sec.chat_prefs.diff_viewer = v.into();
                                    st.persist_chat_prefs();
                                })
                            })
                            .collect(),
                    ),
                ),
            ],
        ))
}

fn extras_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let p = &s.agent_sec.chat_prefs;
    let toggles = settings_group(
        t,
        Some("Extras"),
        vec![
            settings_row(
                t,
                "Composer mascot",
                Some("When a turn is running, the project mascot runs along the composer; press Space to jump bugs."),
                toggle(t, "chat-pet-sw", "Composer mascot", p.composer_mascot, |st: &mut WatchmanState, _| {
                    st.agent_sec.chat_prefs.composer_mascot = !st.agent_sec.chat_prefs.composer_mascot;
                    st.persist_chat_prefs();
                }),
            ),
            settings_row(
                t,
                "Pet on the minimized bar",
                Some("Your pet on top of the bar Watchman minimizes to, acting out what your agents are doing."),
                toggle(t, "chat-minipet-sw", "Pet on the minimized bar", p.minibar_pet, |st: &mut WatchmanState, _| {
                    st.agent_sec.chat_prefs.minibar_pet = !st.agent_sec.chat_prefs.minibar_pet;
                    st.persist_chat_prefs();
                }),
            ),
            settings_row(
                t,
                "Pet show/hide button on the bar",
                Some("A small button on the minimized bar that shows or hides the pet right there."),
                toggle(t, "chat-minipet-btn-sw", "Pet show/hide button on the bar", p.minibar_pet_toggle, |st: &mut WatchmanState, _| {
                    st.agent_sec.chat_prefs.minibar_pet_toggle = !st.agent_sec.chat_prefs.minibar_pet_toggle;
                    st.persist_chat_prefs();
                }),
            ),
            settings_row(
                t,
                "Drag handle on the bar",
                Some("The handle on the minimized bar's left that moves it. Hidden, the bar stays where it is."),
                toggle(t, "chat-minigrip-sw", "Drag handle on the bar", p.minibar_grip, |st: &mut WatchmanState, _| {
                    st.agent_sec.chat_prefs.minibar_grip = !st.agent_sec.chat_prefs.minibar_grip;
                    st.persist_chat_prefs();
                }),
            ),
            settings_row(
                t,
                "Empty session games",
                Some("Pac-man and snake idle on the empty-session grid. Turn off to keep the pane still."),
                toggle(t, "chat-games-sw", "Empty session games", p.empty_games, |st: &mut WatchmanState, _| {
                    st.agent_sec.chat_prefs.empty_games = !st.agent_sec.chat_prefs.empty_games;
                    st.persist_chat_prefs();
                }),
            ),
        ],
    );

    let note_rows: Vec<El> = s
        .host
        .notes
        .iter()
        .map(|n| {
            let nid = n.id.clone();
            settings_row(
                t,
                n.title.clone(),
                Some(n.body.as_str()),
                button(t, format!("note-del-{}", n.id), "Delete", ButtonKind::Danger, ButtonSize::Xs, Some(&ic::TRASH2), None, None, move |st: &mut WatchmanState| st.delete_note_item(nid.clone())),
            )
        })
        .collect();

    let notes_group = if note_rows.is_empty() {
        form_surface(
            t,
            Some("Workspace notes (notes.json)"),
            text("No saved notes yet.").font(typo::small()).color(t.content_muted),
        )
    } else {
        settings_group(t, Some("Workspace notes (notes.json)"), note_rows)
    };

    let add_note = form_surface(
        t,
        Some("Add quick note"),
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(el().w(180.0).shrink_by(0.0).child(glass_input(t, kit, "note-title", &s.host.note_title_input, "Note title…", None, |st: &mut WatchmanState| &mut st.host.note_title_input)))
            .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "note-body", &s.host.note_body_input, "Note body…", None, |st: &mut WatchmanState| &mut st.host.note_body_input)))
            .child(button(t, "note-save", "Save Note", ButtonKind::Primary, ButtonSize::Sm, Some(&ic::PLUS), None, None, |st: &mut WatchmanState| st.save_note_form())),
    );

    col()
        .key("chat-set-panel-extras")
        .w_full()
        .gap(16.0)
        .child(toggles)
        .child(notes_group)
        .child(add_note)
}

fn browser_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let p = &s.agent_sec.chat_prefs;
    let status = s
        .agent_sec
        .browser_health_text
        .as_deref()
        .unwrap_or("Click Probe to check inbrowse (:9187) over HTTP.");

    // Exact 1:1 port of `BrowserSnapshotSettings.tsx`:
    // Project selector, Auto snapshot after UI changes, UI file kinds, Dev server address + Save,
    // plus live `inbrowse` HTTP daemon probe.
    let proj_opts: Vec<DropdownOption> = s
        .engine
        .projects
        .iter()
        .map(|pr| DropdownOption::simple(pr.path.clone(), pr.name.clone()).with_subtitle(pr.path.clone()))
        .collect();
    let chosen_path = if !s.agent_sec.browser_project_path.is_empty()
        && s.engine.projects.iter().any(|pr| pr.path == s.agent_sec.browser_project_path)
    {
        s.agent_sec.browser_project_path.clone()
    } else {
        s.current_project()
            .map(|pr| pr.path.clone())
            .or_else(|| s.engine.projects.first().map(|pr| pr.path.clone()))
            .unwrap_or_default()
    };
    let chosen_name = s
        .engine
        .projects
        .iter()
        .find(|pr| pr.path == chosen_path)
        .map(|pr| pr.name.clone())
        .unwrap_or_else(|| "Active project".into());

    let mut setup_rows = Vec::new();
    if !proj_opts.is_empty() {
        let proj_dd = dropdown(
            "chat-browser-proj-dd",
            t,
            kit,
            overlays,
            s.agent_sec.browser_proj_dd_open,
            Placement::BottomEnd,
            260.0,
            Some("Project for browser auto-snapshot"),
            chosen_name.clone(),
            Some(&ic::FOLDER),
            false,
            Some("Choose which project's dev server and UI file kinds to configure"),
            &proj_opts,
            &chosen_path,
            None,
            |st: &mut WatchmanState| {
                st.agent_sec.browser_proj_dd_open = !st.agent_sec.browser_proj_dd_open;
            },
            |st: &mut WatchmanState| st.agent_sec.browser_proj_dd_open = false,
            |st: &mut WatchmanState, path: String| {
                st.agent_sec.browser_project_path = path;
                st.agent_sec.browser_proj_dd_open = false;
            },
        );
        setup_rows.push(settings_row(
            t,
            "Project",
            Some("Auto-snapshot and dev server setup applies to the chosen project."),
            proj_dd,
        ));
    }

    setup_rows.push(settings_row(
        t,
        "Auto snapshot after UI changes",
        Some("When an agent finishes a turn after changing UI files and a Watchman Browser tab is showing this project's dev server (localhost or the address below), Watchman refreshes and captures desktop + mobile snapshots plus console errors for the next turn."),
        toggle(
            t,
            "chat-bsnap-sw",
            "Auto snapshot after UI changes",
            p.browser_auto_snapshot,
            |st: &mut WatchmanState, _| {
                st.agent_sec.chat_prefs.browser_auto_snapshot = !st.agent_sec.chat_prefs.browser_auto_snapshot;
                st.persist_chat_prefs();
            },
        ),
    ));

    setup_rows.push(settings_row(
        t,
        "UI file kinds",
        Some("File extensions whose change counts as a UI change. Leave empty for defaults (.tsx, .jsx, .css, .scss, .html, .svg, .vue, .svelte)."),
        row()
            .center_y()
            .gap(6.0)
            .child(el().w(260.0).child(glass_input(
                t,
                kit,
                "chat-browser-kinds-in",
                &s.agent_sec.browser_ui_kinds_in,
                ".tsx, .jsx, .css, .scss, .html, .svg, .vue, .svelte",
                None,
                |st: &mut WatchmanState| &mut st.agent_sec.browser_ui_kinds_in,
            )))
            .child(button(
                t,
                "chat-browser-kinds-save",
                "Save",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::SAVE),
                None,
                Some("Save UI file kinds to chat-settings.json"),
                |st: &mut WatchmanState| {
                    st.agent_sec.chat_prefs.browser_ui_kinds =
                        st.agent_sec.browser_ui_kinds_in.text.trim().to_string();
                    st.persist_chat_prefs();
                },
            )),
    ));

    setup_rows.push(settings_row(
        t,
        "Dev server address",
        Some("Only if this project's dev server is not on localhost (e.g. Docker or LAN). Also the address where agents may run browser.eval besides localhost."),
        row()
            .center_y()
            .gap(6.0)
            .child(el().w(260.0).child(glass_input(
                t,
                kit,
                "chat-browser-devurl-in",
                &s.agent_sec.browser_dev_url_in,
                "http://dev-box.example:5173",
                None,
                |st: &mut WatchmanState| &mut st.agent_sec.browser_dev_url_in,
            )))
            .child(button(
                t,
                "chat-browser-devurl-save",
                "Save",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::SAVE),
                None,
                Some("Save custom dev server URL to chat-settings.json"),
                |st: &mut WatchmanState| {
                    st.agent_sec.chat_prefs.browser_dev_url =
                        st.agent_sec.browser_dev_url_in.text.trim().to_string();
                    st.persist_chat_prefs();
                },
            )),
    ));

    setup_rows.push(settings_row(
        t,
        "inbrowse HTTP daemon",
        Some(status),
        row()
            .center_y()
            .gap(8.0)
            .child(badge(
                t,
                if status.contains("online") { "Online" } else { "Check" },
                if status.contains("online") { t.sage } else { t.content_faint },
            ))
            .child(button(
                t,
                "chat-inbrowse-probe",
                "Probe",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::REFRESH_CW),
                None,
                None,
                |st: &mut WatchmanState| st.refresh_chat_settings(),
            )),
    ));

    col()
        .key("chat-set-panel-browser")
        .w_full()
        .child(settings_group(
            t,
            Some("Watchman Browser setup & auto-snapshots"),
            setup_rows,
        ))
}

fn logs_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let p = &s.agent_sec.chat_prefs;
    col()
        .key("chat-set-panel-logs")
        .w_full()
        .child(settings_group(
            t,
            Some("Session log"),
            vec![
                settings_row(
                    t,
                    "Send the full session log to memory",
                    Some("Each chat's log goes to the memory engine as it grows. Turned off, nothing is sent and nothing is deleted."),
                    toggle(t, "chat-cap-en-sw", "Send the full session log to memory", p.capture_send, |st: &mut WatchmanState, _| {
                        st.agent_sec.chat_prefs.capture_send = !st.agent_sec.chat_prefs.capture_send;
                        st.agent_sec.chat_prefs.capture_enabled = st.agent_sec.chat_prefs.capture_send;
                        st.persist_chat_prefs();
                    }),
                ),
                settings_row(
                    t,
                    "Keep the log in Watchman for",
                    Some("Once memory holds a chat's log embedded and complete, Watchman deletes its local copy after this idle time."),
                    segmented_tray(
                        t,
                        [(1u32, "1 day"), (3, "3 days"), (7, "7 days"), (14, "14 days"), (30, "30 days")]
                            .into_iter()
                            .map(|(days, lbl)| {
                                segment_button(t, format!("chat-keep-{days}"), lbl, p.capture_keep_days == days, move |st: &mut WatchmanState, _| {
                                    st.agent_sec.chat_prefs.capture_keep_days = days;
                                    st.persist_chat_prefs();
                                })
                            })
                            .collect(),
                    ),
                ),
            ],
        ))
}
