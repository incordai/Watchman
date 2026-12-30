//! Watchman Team Network surface — 1:1 port of
//! `D:\Projects\watchman\src\features\network\ui\NetworkView.tsx` +
//! `D:\Projects\watchman\src\features\memory\ui\NetworkPage.tsx`.
//!
//! Displays:
//! - Top vitals strip (`Machines`, `Live now`, `Countries`, `Via relay`) + Team picker popover
//! - `Team machines` header with segmented `Globe` | `Map` | `Topology` view switcher
//! - Interactive 3D Rotating Globe / 2D Flat World Map (`globe.rs`) or Radial Reachability Topology (`topology.rs`)
//! - Contextual `NetworkMapNotes` & empty/offline notices with direct link to `Settings › Team`
//! - Connected Machines & IPs table listing every teammate's Node ID, IP/Host, Country, Route, and Status.

#![forbid(unsafe_code)]

mod globe;
mod topology;

use rune::{Color, El, ScrollSpec, col, el, icon, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    TeamPeersSnapshot, addr_host, country_ll, network_vitals, peer_live, reach_label, short_node,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_input, glass_popover, menu_item, neu_inset,
    neu_raised, segment_button, segmented_tray,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{NetworkMapMode, SettingsSection, WatchmanState};

/// Renders the Team Network page inside a horizontally clipped scroll container.
/// Topic: layout containment
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let roster = s.net.roster.as_ref();
    let self_node = roster.and_then(|r| r.self_node.as_ref());
    let peers = roster.map(|r| r.peers.as_slice()).unwrap_or(&[]);
    let vitals = network_vitals(self_node, peers);

    let teams = s.net.teams.as_deref().unwrap_or(&[]);
    let active_team = teams.iter().find(|tm| tm.id == s.net.team_id);

    // Team selector (SearchableSelect popover when >1 team, or label when 1 team)
    let team_picker = if teams.len() > 1 {
        let lbl = active_team
            .map(|tm| {
                let name = if tm.name.is_empty() {
                    tm.id.as_str()
                } else {
                    tm.name.as_str()
                };
                if tm.role.is_empty() {
                    name.to_string()
                } else {
                    let r = if tm.role == "viewer" {
                        "read-only"
                    } else {
                        tm.role.as_str()
                    };
                    format!("{name} · {r}")
                }
            })
            .unwrap_or_else(|| "Select team".into());

        let q = s.net.team_search.text.trim().to_ascii_lowercase();
        let mut items = col().w_full().gap(2.0).max_h(220.0).scroll(ScrollSpec::default());
        for tm in teams {
            let name = if tm.name.is_empty() {
                tm.id.clone()
            } else {
                tm.name.clone()
            };
            if !q.is_empty()
                && !name.to_ascii_lowercase().contains(&q)
                && !tm.id.to_ascii_lowercase().contains(&q)
            {
                continue;
            }
            let tid = tm.id.clone();
            let sub = if tm.role.is_empty() {
                None
            } else if tm.role == "viewer" {
                Some("read-only")
            } else {
                Some(tm.role.as_str())
            };
            items = items.child(menu_item(
                t,
                format!("net-team-opt-{}", tm.id),
                name,
                sub,
                Some(&ic::USERS),
                s.net.team_id == tm.id,
                false,
                None,
                move |st: &mut WatchmanState| st.select_network_team(tid.clone()),
            ));
        }

        let trigger = button(
            t,
            "net-team-picker-btn",
            lbl,
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::USERS),
            Some(&ic::CHEVRON_DOWN),
            Some("Switch active team"),
            |st: &mut WatchmanState| st.net.team_picker_open = !st.net.team_picker_open,
        );

        glass_popover(
            "net-team-picker-popover",
            t,
            kit,
            overlays,
            s.net.team_picker_open,
            Placement::BottomEnd,
            260.0,
            trigger,
            col()
                .w_full()
                .padding(8.0)
                .gap(6.0)
                .child(glass_input(
                    t,
                    kit,
                    "net-team-search",
                    &s.net.team_search,
                    "Search teams…",
                    Some(&ic::SEARCH),
                    |st: &mut WatchmanState| &mut st.net.team_search,
                ))
                .child(items),
            |st: &mut WatchmanState| st.net.team_picker_open = false,
        )
    } else {
        row()
            .center_y()
            .gap(6.0)
            .children(active_team.map(|tm| {
                text(if tm.name.is_empty() {
                    tm.id.clone()
                } else {
                    tm.name.clone()
                })
                .font(typo::small())
                .color(t.content_muted)
            }))
    };

    // 1. Top Vitals Strip (Machines · Live now · Countries · Via relay)
    let vitals_bar = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(12.0)
        .flex_wrap()
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .flex_wrap()
                .gap(10.0)
                .child(vital_stat(
                    t,
                    "Machines",
                    if roster.is_some() {
                        vitals.total.to_string()
                    } else {
                        "—".into()
                    },
                ))
                .child(vital_stat(
                    t,
                    "Live now",
                    if roster.is_some() {
                        vitals.live.to_string()
                    } else {
                        "—".into()
                    },
                ))
                .child(vital_stat(
                    t,
                    "Countries",
                    if roster.is_some() {
                        vitals.countries.to_string()
                    } else {
                        "—".into()
                    },
                ))
                .child(vital_stat(
                    t,
                    "Via relay",
                    if roster.is_some() {
                        vitals.relay.to_string()
                    } else {
                        "—".into()
                    },
                )),
        )
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(team_picker)
                .child(button(
                    t,
                    "net-refresh-btn",
                    if s.net.teams_loading || s.net.roster_loading {
                        "Syncing…"
                    } else {
                        "Refresh"
                    },
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::REFRESH),
                    None,
                    Some("Refresh team roster & peer connections"),
                    |st: &mut WatchmanState| st.refresh_network_teams_and_roster(),
                )),
        );

    // 2. Section header ("Team machines" + Globe / Map / Topology segmented control)
    let mode_tray = segmented_tray(
        t,
        NetworkMapMode::ALL
            .iter()
            .map(|&m| {
                segment_button(
                    t,
                    format!("net-mode-{}", m.key_slug()),
                    m.label(),
                    s.net.mode == m,
                    move |st: &mut WatchmanState, _| {
                        st.net.mode = m;
                    },
                )
            })
            .collect(),
    );

    let stage_header = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(icon(&ic::GLOBE, 15.0).color(t.content_muted))
                .child(text("Team machines").font(typo::title()).color(t.content)),
        )
        .child(mode_tray);

    // 3. Main Map Stage (3D Globe / 2D Flat Map / Radial Topology)
    let stage_body = match s.net.mode {
        NetworkMapMode::Globe | NetworkMapMode::Flat => globe::view(s, t, self_node, peers),
        NetworkMapMode::Topology => {
            if let Some(me) = self_node {
                topology::view(s, t, me, peers)
            } else {
                el().w_full().h(240.0).center().padding(24.0).child(
                    text(
                        "Topology is drawn around this machine, so it appears once this machine is in a team's roster.",
                    )
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
                )
            }
        }
    };

    let stage_card = neu_raised(
        col()
            .w_full()
            .min_w(0.0)
            .padding(14.0)
            .gap(10.0)
            .child(stage_header)
            .child(stage_body),
        t,
        dim::RADIUS_CARD,
    );

    // 4. Status Notice (when no team, offline, device sync off, or self not in roster)
    let notice = render_network_notice(s, t);

    // 5. Contextual NetworkMapNotes (1:1 NetworkPage.tsx)
    let notes = roster.map(|r| network_map_notes(t, r, s.net.mode));

    // 6. Connected Machines & IPs table (so every connected user's IP/address is immediately readable)
    let roster_table = roster.and_then(|r| {
        if r.self_node.is_none() && r.peers.is_empty() {
            return None;
        }
        Some(connected_machines_card(t, r))
    });

    // Clip the Network page scroll container on X and keep the inner column shrinkable.
    col()
        .key("page-network")
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .clip_x()
        .scroll(ScrollSpec::default())
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .max_w(1040.0)
                .px(20.0)
                .py(18.0)
                .gap(14.0)
                .child(vitals_bar)
                .child(stage_card)
                .children(notice)
                .children(notes)
                .children(roster_table),
        )
}

fn vital_stat(t: &WatchmanTheme, label: &str, value: String) -> El {
    el().grow(1.0).min_w(0.0).child(neu_inset(
        col()
            .w_full()
            .px(12.0)
            .py(10.0)
            .gap(3.0)
            .child(text(label.to_string()).font(typo::small()).color(t.content_muted))
            .child(text(value).font(typo::title()).color(t.content)),
        t,
        dim::RADIUS_CHIP,
    ))
}

fn render_network_notice(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    if s.net.teams.is_none() {
        return Some(neu_inset(
            row()
                .w_full()
                .padding(14.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .child(
                    text(if s.net.teams_failed {
                        "Team roster not available — check that Incord (inmem :9180) is running."
                    } else {
                        "Reading the roster…"
                    })
                    .font(typo::small())
                    .color(t.content_muted),
                )
                .children(s.net.teams_failed.then(|| {
                    button(
                        t,
                        "net-retry-teams",
                        "Retry",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(&ic::REFRESH),
                        None,
                        None,
                        |st: &mut WatchmanState| st.refresh_network_teams_and_roster(),
                    )
                })),
            t,
            dim::RADIUS_CHIP,
        ));
    }

    if s.net.teams.as_deref().is_some_and(|rows| rows.is_empty()) {
        return Some(neu_inset(
            row()
                .w_full()
                .padding(14.0)
                .center_y()
                .justify_between()
                .gap(12.0)
                .flex_wrap()
                .child(
                    col()
                        .grow(1.0)
                        .min_w(200.0)
                        .gap(3.0)
                        .child(
                            text("You're not in a team yet")
                                .font(typo::label())
                                .color(t.content),
                        )
                        .child(
                            text(
                                "There are no machines to pin. Create or join one in Settings › Team — this fills in as members bind the team and come online.",
                            )
                            .font(typo::small())
                            .color(t.content_muted)
                            .wrap(),
                        ),
                )
                .child(button(
                    t,
                    "net-open-team-settings",
                    "Settings › Team",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::USERS),
                    None,
                    Some("Open Team settings to create or join a team"),
                    |st: &mut WatchmanState| st.open_settings(SettingsSection::Team),
                )),
            t,
            dim::RADIUS_CHIP,
        ));
    }

    if s.net.roster.is_none() {
        return Some(neu_inset(
            el().w_full().padding(14.0).child(
                text(if s.net.roster_error.is_some() {
                    if s.net.p2p_off {
                        "Device sync is off on this machine (start memory service with MEMORY_P2P_ENABLED=1)."
                    } else {
                        "Team machines are not available right now."
                    }
                } else {
                    "Reading the team's machines…"
                })
                .font(typo::small())
                .color(t.content_muted),
            ),
            t,
            dim::RADIUS_CHIP,
        ));
    }

    if s.net.roster.as_ref().and_then(|r| r.self_node.as_ref()).is_none() {
        return Some(neu_inset(
            col()
                .w_full()
                .padding(14.0)
                .gap(3.0)
                .child(
                    text("This machine isn't in the roster")
                        .font(typo::label())
                        .color(t.content),
                )
                .child(
                    text(
                        "The engine didn't say which machine this is, so there is nothing to centre the map on.",
                    )
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
                ),
            t,
            dim::RADIUS_CHIP,
        ));
    }

    None
}

fn network_map_notes(
    t: &WatchmanTheme,
    roster: &TeamPeersSnapshot,
    mode: NetworkMapMode,
) -> El {
    let self_node = roster.self_node.as_ref();
    let vitals = network_vitals(self_node, &roster.peers);
    let amber = Color::srgb_u8(0xF5, 0x9E, 0x0B);
    let mut lines = col().w_full().gap(6.0);

    if mode != NetworkMapMode::Topology
        && vitals.you_pinned
        && self_node
            .and_then(|s| s.country_from.as_deref())
            == Some("observed")
    {
        let addr_str = self_node
            .map(|s| {
                if s.addr.is_empty() {
                    "no address"
                } else {
                    s.addr.as_str()
                }
            })
            .unwrap_or("no address");
        let scope_word = if self_node.map(|s| s.scope.as_str()) == Some("loopback") {
            "loopback"
        } else {
            "local"
        };
        lines = lines.child(note_line(
            t,
            t.accent,
            format!(
                "This machine is pinned by its own public IP. It still advertises {addr_str} to teammates, which is a {scope_word} address — Topology shows reachability."
            ),
        ));
    }

    if mode != NetworkMapMode::Topology && !vitals.you_pinned {
        let msg = match self_node.map(|s| s.scope.as_str()) {
            Some("loopback") | Some("private") => {
                let addr_str = self_node
                    .map(|s| if s.addr.is_empty() { "no address" } else { s.addr.as_str() })
                    .unwrap_or("no address");
                format!(
                    "This machine isn't on the map. It advertises {addr_str} (a local network address, which has no country). Point MEMORY_P2P_PUBLIC_ADDR at the address teammates reach you on."
                )
            }
            _ if !roster.geo_enabled => {
                "This machine isn't on the map. No IP-to-country database is configured (point MEMORY_GEOIP_DB at a local .mmdb file and restart — lookup runs locally).".into()
            }
            _ => "This machine isn't on the map. Your address is public, but the GeoIP database has no row for it.".into(),
        };
        lines = lines.child(note_line(t, t.accent, msg));
    }

    if !roster.bound {
        lines = lines.child(note_line(
            t,
            amber,
            "This device isn't syncing this team yet, so it hasn't met any teammates. Bind a folder in Settings › Team.".into(),
        ));
    }

    if mode != NetworkMapMode::Topology && vitals.private_net > 1 {
        let msg = if vitals.you_pinned {
            format!(
                "{} machines are on a local network (LAN or VPN). Since they have no public country of their own, they are mapped to your location.",
                vitals.private_net
            )
        } else {
            format!(
                "{} machines are on a local network (LAN, VPN or carrier NAT). They have no public country and can't be pinned — Topology shows them.",
                vitals.private_net
            )
        };
        lines = lines.child(note_line(t, t.content.alpha(0.35), msg));
    }

    if vitals.relay > 0 {
        lines = lines.child(note_line(
            t,
            t.content.alpha(0.35),
            format!(
                "{} reached through the relay — behind NAT with no published address. The relay carries a sealed blob it cannot read.",
                vitals.relay
            ),
        ));
    }

    lines
}

fn note_line(t: &WatchmanTheme, dot: Color, msg: String) -> El {
    row()
        .w_full()
        .gap(8.0)
        .px(4.0)
        .child(el().mt(5.0).size(6.0, 6.0).radius(3.0).fill(dot).shrink_by(0.0))
        .child(text(msg).font(typo::small()).color(t.content_muted).wrap())
}

fn connected_machines_card(t: &WatchmanTheme, roster: &TeamPeersSnapshot) -> El {
    let live_color = Color::srgb_u8(0x10, 0xB9, 0x81);
    let warn_color = Color::srgb_u8(0xF5, 0x9E, 0x0B);

    let mut rows = col().w_full().gap(6.0);

    if let Some(ref me) = roster.self_node {
        let host = if me.addr.is_empty() {
            "behind NAT".to_string()
        } else {
            addr_host(&me.addr)
        };
        let country_lbl = me
            .country
            .as_deref()
            .and_then(|c| country_ll(c).map(|(_, _, name)| format!("{c} · {name}")))
            .unwrap_or_else(|| {
                if me.scope.is_empty() {
                    "local".into()
                } else {
                    me.scope.clone()
                }
            });

        rows = rows.child(neu_inset(
            row()
                .w_full()
                .px(12.0)
                .py(8.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .flex_wrap()
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(el().size(7.0, 7.0).radius(4.0).fill(t.accent))
                        .child(text(short_node(&me.node_id)).font(typo::mono()).color(t.content))
                        .child(badge(t, "YOU", t.accent)),
                )
                .child(
                    row()
                        .center_y()
                        .gap(10.0)
                        .flex_wrap()
                        .child(text(host).font(typo::mono()).color(t.content_secondary))
                        .child(text(country_lbl).font(typo::small()).color(t.content_muted))
                        .child(badge(
                            t,
                            if me.relay_only { "RELAY" } else { "DIRECT" },
                            if me.relay_only { warn_color } else { live_color },
                        )),
                ),
            t,
            dim::RADIUS_CHIP,
        ));
    }

    for p in &roster.peers {
        let is_live = peer_live(p);
        let dot_c = if !p.compatible {
            warn_color
        } else if is_live {
            live_color
        } else {
            t.content_muted
        };
        let host = if p.addr.is_empty() {
            if p.relay_only {
                "via relay".to_string()
            } else {
                "no addr".to_string()
            }
        } else {
            addr_host(&p.addr)
        };
        let country_lbl = p
            .country
            .as_deref()
            .and_then(|c| country_ll(c).map(|(_, _, name)| format!("{c} · {name}")))
            .unwrap_or_else(|| {
                if p.scope.is_empty() {
                    "local".into()
                } else {
                    p.scope.clone()
                }
            });

        rows = rows.child(neu_inset(
            row()
                .w_full()
                .px(12.0)
                .py(8.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .flex_wrap()
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(el().size(7.0, 7.0).radius(4.0).fill(dot_c))
                        .child(text(short_node(&p.node_id)).font(typo::mono()).color(t.content))
                        .children((!p.role.is_empty()).then(|| {
                            badge(
                                t,
                                if p.role == "viewer" {
                                    "READ-ONLY"
                                } else {
                                    p.role.as_str()
                                },
                                t.content_muted,
                            )
                        })),
                )
                .child(
                    row()
                        .center_y()
                        .gap(10.0)
                        .flex_wrap()
                        .child(text(host).font(typo::mono()).color(t.content_secondary))
                        .child(text(country_lbl).font(typo::small()).color(t.content_muted))
                        .child(badge(t, reach_label(p), dot_c)),
                ),
            t,
            dim::RADIUS_CHIP,
        ));
    }

    neu_raised(
        col()
            .w_full()
            .padding(14.0)
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(
                        text("Connected machines & IPs")
                            .font(typo::label())
                            .color(t.content),
                    )
                    .child(
                        text(format!("{} peers", roster.peers.len()))
                            .font(typo::small())
                            .color(t.content_muted),
                    ),
            )
            .child(rows),
        t,
        dim::RADIUS_CARD,
    )
}

#[cfg(test)]
mod tests {
    /// Verifies Network page scroll view stays horizontally bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn network_page_stays_within_narrow_viewport() {
        let s = crate::state::WatchmanState { page: crate::state::Page::Network, ..Default::default() };
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("page-network").expect("network page laid out");
        assert!(x > 0.0 && x < 820.0, "network page overflowed right: {x}");
    }
}
