//! Reactive state and live HTTP polling for the Team Network page
//! (1:1 `D:\Projects\watchman\src\features\memory\ui\NetworkPage.tsx`).

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    TeamPeersSnapshot, TeamRecord, fetch_p2p_peers_live, fetch_teams_typed, p2p_disabled,
};

use super::WatchmanState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum NetworkMapMode {
    #[default]
    Globe,
    Flat,
    Topology,
}

impl NetworkMapMode {
    pub const ALL: [Self; 3] = [Self::Globe, Self::Flat, Self::Topology];

    pub fn label(self) -> &'static str {
        match self {
            Self::Globe => "Globe",
            Self::Flat => "Map",
            Self::Topology => "Topology",
        }
    }

    pub fn key_slug(self) -> &'static str {
        match self {
            Self::Globe => "globe",
            Self::Flat => "flat",
            Self::Topology => "topology",
        }
    }
}

pub struct NetworkState {
    pub teams: Option<Vec<TeamRecord>>,
    pub teams_loading: bool,
    pub teams_failed: bool,
    pub team_id: String,
    pub team_picker_open: bool,
    pub team_search: TextEdit,

    pub roster: Option<TeamPeersSnapshot>,
    pub roster_loading: bool,
    pub roster_error: Option<String>,
    pub p2p_off: bool,

    pub mode: NetworkMapMode,
    /// Globe rotation in degrees (matches `Globe.tsx` initial `{ lon: -10, lat: -18 }`).
    pub rot_lon: f32,
    pub rot_lat: f32,
    pub auto_spin: bool,
    pub dragging: bool,
    pub drag_start_x: f32,
    pub drag_start_y: f32,
    pub drag_start_lon: f32,
    pub drag_start_lat: f32,

    /// Selected country ISO on Globe/Flat map (shows connected machines & IPs tooltip card).
    pub selected_country_iso: Option<String>,
    /// Selected node_id on Topology map (shows machine IP & reachability card).
    pub selected_topo_node: Option<String>,

    /// Live animation clock (seconds) driving 3°/sec spin, pulses, and travelling packets.
    pub anim_secs: f64,
    pub last_anim_secs: f64,
    pub last_poll_secs: f64,
}

impl Default for NetworkState {
    fn default() -> Self {
        Self {
            teams: None,
            teams_loading: false,
            teams_failed: false,
            team_id: String::new(),
            team_picker_open: false,
            team_search: TextEdit::new(""),
            roster: None,
            roster_loading: false,
            roster_error: None,
            p2p_off: false,
            mode: NetworkMapMode::Globe,
            rot_lon: -10.0,
            rot_lat: -18.0,
            auto_spin: true,
            dragging: false,
            drag_start_x: 0.0,
            drag_start_y: 0.0,
            drag_start_lon: -10.0,
            drag_start_lat: -18.0,
            selected_country_iso: None,
            selected_topo_node: None,
            anim_secs: 0.0,
            last_anim_secs: 0.0,
            last_poll_secs: 0.0,
        }
    }
}

impl WatchmanState {
    pub fn refresh_network_teams_and_roster(&mut self) {
        if self.net.teams_loading {
            return;
        }
        self.net.teams_loading = true;
        let current_team = self.net.team_id.clone();
        let Some(handle) = self.app_handle.clone() else {
            self.net.teams_loading = false;
            return;
        };
        std::thread::spawn(move || {
            let teams_res = fetch_teams_typed();
            match teams_res {
                Ok(rows) => {
                    let active = if !current_team.is_empty()
                        && rows.iter().any(|t| t.id == current_team)
                    {
                        current_team
                    } else {
                        rows.first().map(|t| t.id.clone()).unwrap_or_default()
                    };
                    let roster_res = if active.is_empty() {
                        None
                    } else {
                        Some(fetch_p2p_peers_live(&active))
                    };
                    handle.update(move |s, _| {
                        s.net.teams_loading = false;
                        s.net.teams_failed = false;
                        s.net.teams = Some(rows);
                        s.net.team_id = active;
                        if let Some(res) = roster_res {
                            match res {
                                Ok(snap) => {
                                    s.net.roster = Some(snap);
                                    s.net.roster_error = None;
                                    s.net.p2p_off = false;
                                }
                                Err(e) => {
                                    s.net.p2p_off = p2p_disabled(&e);
                                    s.net.roster_error = Some(e);
                                }
                            }
                        }
                    });
                }
                Err(_) => {
                    handle.update(move |s, _| {
                        s.net.teams_loading = false;
                        s.net.teams_failed = true;
                    });
                }
            }
        });
    }

    pub fn select_network_team(&mut self, team_id: String) {
        self.net.team_id = team_id;
        self.net.team_picker_open = false;
        self.net.selected_country_iso = None;
        self.net.selected_topo_node = None;
        self.net.roster = None;
        self.net.roster_error = None;
        self.net.p2p_off = false;
        self.refresh_network_roster();
    }

    pub fn refresh_network_roster(&mut self) {
        let team_id = self.net.team_id.clone();
        if team_id.is_empty() || self.net.roster_loading {
            return;
        }
        self.net.roster_loading = true;
        let Some(handle) = self.app_handle.clone() else {
            self.net.roster_loading = false;
            return;
        };
        std::thread::spawn(move || {
            let res = fetch_p2p_peers_live(&team_id);
            handle.update(move |s, _| {
                if s.net.team_id != team_id {
                    return;
                }
                s.net.roster_loading = false;
                match res {
                    Ok(snap) => {
                        s.net.roster = Some(snap);
                        s.net.roster_error = None;
                        s.net.p2p_off = false;
                    }
                    Err(e) => {
                        s.net.p2p_off = p2p_disabled(&e);
                        s.net.roster_error = Some(e);
                    }
                }
            });
        });
    }
}
