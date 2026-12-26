//! Company › Spaces & Team/P2P tabs wired to `inmem` registry/teams/p2p HTTP endpoints.

#![forbid(unsafe_code)]

use rune::{El, col, el, row};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, form_surface, glass_input, settings_group, settings_row,
};
use watchman_theme::WatchmanTheme;

use crate::state::{InboxScope, Page, WatchmanState};

pub fn spaces_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let summary = settings_group(
        t,
        Some("Registered Spaces & Companies (inmem)"),
        vec![
            settings_row(
                t,
                "Active Spaces",
                Some("Logical workspaces and companies registered in inmem"),
                badge(t, s.host.spaces_count.to_string(), t.accent),
            ),
            settings_row(
                t,
                "Project Groups",
                Some("Local project groups configured in the sidebar"),
                badge(t, s.proj.prefs.groups.len().to_string(), t.sage),
            ),
            settings_row(
                t,
                "Issue Trackers",
                Some("Open Jira, Linear, GitLab, and Azure DevOps issues"),
                button(
                    t,
                    "company-open-trackers",
                    "Open Trackers",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        st.inbox_scope = InboxScope::All;
                        st.navigate(Page::Inbox);
                    },
                ),
            ),
        ],
    );

    let create_space = form_surface(
        t,
        Some("Create Company / Space"),
        row()
            .w_full()
            .gap(8.0)
            .child(
                el().grow(1.0).child(glass_input(
                    t,
                    kit,
                    "company-space-name",
                    &s.host.space_name_input,
                    "Space or company name…",
                    Some(&ic::BUILDING),
                    |st: &mut WatchmanState| &mut st.host.space_name_input,
                )),
            )
            .child(button(
                t,
                "company-space-create",
                "Create Space",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                None,
                |st: &mut WatchmanState| st.create_space_form(),
            )),
    );

    col()
        .key("company-spaces")
        .w_full()
        .gap(14.0)
        .child(summary)
        .child(create_space)
}

pub fn team_p2p_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let counts = settings_group(
        t,
        Some("Team & P2P Sync Status"),
        vec![
            settings_row(
                t,
                "Teams",
                Some("Active Incord teams synced with inmem"),
                badge(t, s.host.teams_count.to_string(), t.accent),
            ),
            settings_row(
                t,
                "P2P Folder Bindings",
                Some("Peer-synced project directories"),
                badge(t, s.host.p2p_bindings_count.to_string(), t.sage),
            ),
            settings_row(
                t,
                "Paired Devices",
                Some("Phones & workstations allowed via local RPC/WebSocket"),
                badge(t, s.host.paired_devices.len().to_string(), t.content_secondary),
            ),
        ],
    );

    let team_form = form_surface(
        t,
        Some("Create or Join a Team"),
        row()
            .w_full()
            .gap(8.0)
            .child(
                el().grow(1.0).child(glass_input(
                    t,
                    kit,
                    "team-create-in",
                    &s.ac.team_name_input,
                    "New team name…",
                    Some(&ic::USERS),
                    |st: &mut WatchmanState| &mut st.ac.team_name_input,
                )),
            )
            .child(button(
                t,
                "team-create-btn",
                "Create Team",
                ButtonKind::Primary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.create_team_action(),
            ))
            .child(
                el().grow(1.0).child(glass_input(
                    t,
                    kit,
                    "team-join-in",
                    &s.ac.team_invite_input,
                    "Team invite code…",
                    None,
                    |st: &mut WatchmanState| &mut st.ac.team_invite_input,
                )),
            )
            .child(button(
                t,
                "team-join-btn",
                "Join Team",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.join_team_action(),
            )),
    );

    let p2p_form = form_surface(
        t,
        Some("P2P Folder Binding"),
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(
                el().grow(1.0).child(glass_input(
                    t,
                    kit,
                    "p2p-folder-in",
                    &s.ac.p2p_folder_input,
                    "Folder path to bind for P2P team sync…",
                    None,
                    |st: &mut WatchmanState| &mut st.ac.p2p_folder_input,
                )),
            )
            .child(button(
                t,
                "p2p-bind-btn",
                "Bind Folder",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                None,
                |st: &mut WatchmanState| st.bind_p2p_action(),
            )),
    );

    col()
        .key("company-team-p2p")
        .w_full()
        .gap(14.0)
        .child(counts)
        .child(team_form)
        .child(p2p_form)
}
