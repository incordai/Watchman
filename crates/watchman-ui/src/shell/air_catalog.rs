//! Spatial Air-HUD tile catalog & curved arc geometry (`spatialHudCatalog.ts` port).
//! Pure-Rust catalog driving the Left & Right curved glossy icon arcs and their drill-down
//! sub-menus (including dynamic live Watchman projects!).

#![forbid(unsafe_code)]

use rune::{Color, Icon};
use watchman_icons as ic;

use crate::state::WatchmanState;

/// Exact horizontal curve offsets (px) from `SpatialGestureHud.tsx`:
/// curves tiles gently inward at the top and bottom around the central orbital stage.
pub const ARC_OFFSETS: [f32; 6] = [24.0, 9.0, 0.0, 0.0, 9.0, 24.0];

pub const DEFAULT_LEFT_IDS: [&str; 6] = [
    "projects",
    "chat",
    "workspace",
    "inbox",
    "x",
    "youtube",
];

pub const DEFAULT_RIGHT_IDS: [&str; 6] = [
    "github",
    "gmail",
    "agents",
    "browser",
    "design",
    "voice",
];

#[derive(Clone, Copy, Debug)]
pub struct SpatialSubAction {
    pub id: &'static str,
    pub label: &'static str,
    pub subtitle: &'static str,
    /// `"surface"` | `"site"` | `"prompt"` | `"project"`
    pub kind: &'static str,
    pub target: &'static str,
}

#[derive(Clone, Debug)]
pub struct ResolvedSubAction {
    pub id: String,
    pub label: String,
    pub subtitle: String,
    pub kind: String,
    pub target: String,
}

#[derive(Clone, Copy, Debug)]
pub struct SpatialTileDef {
    pub id: &'static str,
    pub label: &'static str,
    pub icon: &'static Icon,
    pub accent_rgb: (u8, u8, u8),
    pub dynamic_projects: bool,
    pub sub_actions: &'static [SpatialSubAction],
}

impl SpatialTileDef {
    pub fn accent_color(&self) -> Color {
        let (r, g, b) = self.accent_rgb;
        Color::srgb_u8(r, g, b)
    }
}

pub static BUILTIN_TILES: &[SpatialTileDef] = &[
    SpatialTileDef {
        id: "projects",
        label: "Projects",
        icon: &ic::FOLDER,
        accent_rgb: (37, 99, 235),
        dynamic_projects: true,
        sub_actions: &[SpatialSubAction {
            id: "proj-ws",
            label: "Open Workspace",
            subtitle: "Switch to active Watchman workspace",
            kind: "surface",
            target: "workspace",
        }],
    },
    SpatialTileDef {
        id: "chat",
        label: "Chat",
        icon: &ic::MESSAGE_SQUARE,
        accent_rgb: (124, 58, 237),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "chat-open",
                label: "Open Uma Chat",
                subtitle: "Continue your current conversation",
                kind: "surface",
                target: "chat",
            },
            SpatialSubAction {
                id: "chat-doc",
                label: "Draft a Document / Page",
                subtitle: "Start a structured explainer draft in Chat",
                kind: "prompt",
                target: "Draft a structured explainer document for me. Ask me the topic first.",
            },
            SpatialSubAction {
                id: "chat-notes",
                label: "Notes & Pages",
                subtitle: "Browse saved docs & revisions",
                kind: "surface",
                target: "notes",
            },
            SpatialSubAction {
                id: "chat-memory",
                label: "Memory Graph",
                subtitle: "Visual knowledge graph & architecture",
                kind: "surface",
                target: "memory",
            },
        ],
    },
    SpatialTileDef {
        id: "workspace",
        label: "Sessions",
        icon: &ic::TERMINAL,
        accent_rgb: (217, 119, 87),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "ws-open",
                label: "Open Workspace",
                subtitle: "Return to active coding sessions & worktrees",
                kind: "surface",
                target: "workspace",
            },
            SpatialSubAction {
                id: "ws-new",
                label: "New Coding Session",
                subtitle: "Spin up a fresh Watchman agent tab",
                kind: "surface",
                target: "new_session",
            },
            SpatialSubAction {
                id: "ws-quick",
                label: "Quick Ask Composer",
                subtitle: "Launch spotlight prompt + screenshot capture",
                kind: "surface",
                target: "quick_composer",
            },
            SpatialSubAction {
                id: "ws-term",
                label: "Toggle Terminal Dock",
                subtitle: "Open pure-Rust Alacritty terminal dock",
                kind: "surface",
                target: "terminal",
            },
        ],
    },
    SpatialTileDef {
        id: "inbox",
        label: "Inbox",
        icon: &ic::MAIL,
        accent_rgb: (234, 67, 53),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "inbox-all",
                label: "Open Watchman Inbox",
                subtitle: "Review incoming messages & leads",
                kind: "surface",
                target: "inbox",
            },
            SpatialSubAction {
                id: "inbox-compose",
                label: "Compose Email",
                subtitle: "Jump straight to Inbox drafts composer",
                kind: "surface",
                target: "inbox_drafts",
            },
            SpatialSubAction {
                id: "inbox-notifs",
                label: "Notifications Center",
                subtitle: "Review approvals & engine notifications",
                kind: "surface",
                target: "notifications",
            },
        ],
    },
    SpatialTileDef {
        id: "x",
        label: "X (Twitter)",
        icon: &ic::X_LOGO,
        accent_rgb: (28, 28, 34),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "x-post",
                label: "Create Post",
                subtitle: "Open X compose box in browser",
                kind: "site",
                target: "https://x.com/compose/post",
            },
            SpatialSubAction {
                id: "x-search",
                label: "Search X",
                subtitle: "Explore & search trending posts",
                kind: "site",
                target: "https://x.com/explore",
            },
            SpatialSubAction {
                id: "x-home",
                label: "Open X Home",
                subtitle: "Open timeline feed",
                kind: "site",
                target: "https://x.com/home",
            },
            SpatialSubAction {
                id: "x-notifs",
                label: "Notifications",
                subtitle: "Check mentions & replies",
                kind: "site",
                target: "https://x.com/notifications",
            },
        ],
    },
    SpatialTileDef {
        id: "youtube",
        label: "YouTube",
        icon: &ic::YOUTUBE,
        accent_rgb: (220, 38, 38),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "yt-home",
                label: "Open YouTube",
                subtitle: "Open YouTube homepage",
                kind: "site",
                target: "https://www.youtube.com",
            },
            SpatialSubAction {
                id: "yt-subs",
                label: "Subscriptions",
                subtitle: "Latest uploads from your channels",
                kind: "site",
                target: "https://www.youtube.com/feed/subscriptions",
            },
            SpatialSubAction {
                id: "yt-music",
                label: "YouTube Music",
                subtitle: "Listen to playlists & mixes",
                kind: "site",
                target: "https://music.youtube.com",
            },
        ],
    },
    SpatialTileDef {
        id: "github",
        label: "GitHub",
        icon: &ic::GITHUB,
        accent_rgb: (46, 52, 64),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "gh-home",
                label: "Open GitHub",
                subtitle: "Dashboard & activity",
                kind: "site",
                target: "https://github.com",
            },
            SpatialSubAction {
                id: "gh-prs",
                label: "Pull Requests",
                subtitle: "Open & review active PRs",
                kind: "site",
                target: "https://github.com/pulls",
            },
            SpatialSubAction {
                id: "gh-notifs",
                label: "Notifications",
                subtitle: "Issues & mentions",
                kind: "site",
                target: "https://github.com/notifications",
            },
            SpatialSubAction {
                id: "gh-repos",
                label: "Repositories",
                subtitle: "Your code repositories",
                kind: "site",
                target: "https://github.com/?tab=repositories",
            },
        ],
    },
    SpatialTileDef {
        id: "gmail",
        label: "Gmail",
        icon: &ic::MAIL,
        accent_rgb: (219, 68, 55),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "gmail-inbox",
                label: "Open Gmail Inbox",
                subtitle: "Open Gmail in browser",
                kind: "site",
                target: "https://mail.google.com/mail/u/0/#inbox",
            },
            SpatialSubAction {
                id: "gmail-compose",
                label: "Compose Email",
                subtitle: "Start a new Gmail draft",
                kind: "site",
                target: "https://mail.google.com/mail/u/0/#inbox?compose=new",
            },
            SpatialSubAction {
                id: "gmail-unread",
                label: "Unread Emails",
                subtitle: "Filter unread Gmail messages",
                kind: "site",
                target: "https://mail.google.com/mail/u/0/#search/is%3Aunread",
            },
        ],
    },
    SpatialTileDef {
        id: "agents",
        label: "Agents",
        icon: &ic::BOT,
        accent_rgb: (16, 185, 129),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "ag-fleet",
                label: "Live Agent Fleet",
                subtitle: "Inspect running local & cloud agents",
                kind: "surface",
                target: "agents",
            },
            SpatialSubAction {
                id: "ag-company",
                label: "Company & Spaces",
                subtitle: "Team spaces, playbooks & shared memory",
                kind: "surface",
                target: "company",
            },
            SpatialSubAction {
                id: "ag-auto",
                label: "Automations & Schedules",
                subtitle: "Cron jobs, reminders & background runs",
                kind: "surface",
                target: "automations",
            },
        ],
    },
    SpatialTileDef {
        id: "browser",
        label: "Browser",
        icon: &ic::GLOBE,
        accent_rgb: (14, 165, 233),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "br-open",
                label: "Open Inbrowse Studio",
                subtitle: "Integrated HTTP browser & rules",
                kind: "surface",
                target: "network",
            },
            SpatialSubAction {
                id: "br-docs",
                label: "Incord Docs",
                subtitle: "Open Incord website in browser",
                kind: "site",
                target: watchman_engine::INCORD_CLOUD_WEB,
            },
        ],
    },
    SpatialTileDef {
        id: "design",
        label: "Design",
        icon: &ic::LAYERS,
        accent_rgb: (236, 72, 153),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "des-studio",
                label: "Design & Whiteboard Studio",
                subtitle: "Canvas drawing, architecture & media gen",
                kind: "surface",
                target: "design",
            },
            SpatialSubAction {
                id: "des-live",
                label: "Live Stage & Explain Deck",
                subtitle: "Screen recordings & walkthrough slides",
                kind: "surface",
                target: "live_stage",
            },
            SpatialSubAction {
                id: "des-notes",
                label: "Notes & Pages",
                subtitle: "Open markdown docs & saved pages",
                kind: "surface",
                target: "notes",
            },
        ],
    },
    SpatialTileDef {
        id: "voice",
        label: "Voice",
        icon: &ic::MIC,
        accent_rgb: (245, 158, 11),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "vc-stage",
                label: "Expressive Voice Stage",
                subtitle: "GPU Uma avatar + live OS mic dictation",
                kind: "surface",
                target: "voice_stage",
            },
            SpatialSubAction {
                id: "vc-quick",
                label: "Quick Ask Spotlight",
                subtitle: "Type or speak a fast task to Uma",
                kind: "surface",
                target: "quick_composer",
            },
            SpatialSubAction {
                id: "vc-memory",
                label: "Memory & Knowledge Graph",
                subtitle: "Inspect Watchman long-term memory",
                kind: "surface",
                target: "memory",
            },
        ],
    },
    SpatialTileDef {
        id: "memory",
        label: "Memory",
        icon: &ic::BRAIN,
        accent_rgb: (99, 102, 241),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "mem-graph",
                label: "Memory & Knowledge Graph",
                subtitle: "Explore topics, entities & graph links",
                kind: "surface",
                target: "memory",
            },
            SpatialSubAction {
                id: "mem-notes",
                label: "Notes & Pages",
                subtitle: "Saved explainer pages & notes",
                kind: "surface",
                target: "notes",
            },
        ],
    },
    SpatialTileDef {
        id: "notes",
        label: "Notes",
        icon: &ic::STICKY_NOTE,
        accent_rgb: (234, 179, 8),
        dynamic_projects: false,
        sub_actions: &[
            SpatialSubAction {
                id: "nt-open",
                label: "All Notes & Pages",
                subtitle: "Read & edit saved Watchman notes",
                kind: "surface",
                target: "notes",
            },
            SpatialSubAction {
                id: "nt-quick",
                label: "Save Quick Note",
                subtitle: "Capture a quick note via Quick Composer",
                kind: "surface",
                target: "quick_composer",
            },
        ],
    },
];

pub fn find_tile(id: &str) -> Option<&'static SpatialTileDef> {
    BUILTIN_TILES.iter().find(|t| t.id == id)
}

pub fn resolve_sub_actions(s: &WatchmanState, tile: &SpatialTileDef) -> Vec<ResolvedSubAction> {
    if tile.dynamic_projects {
        let mut out: Vec<ResolvedSubAction> = s
            .engine
            .projects
            .iter()
            .take(6)
            .enumerate()
            .map(|(idx, p)| ResolvedSubAction {
                id: format!("proj-{idx}"),
                label: p.name.clone(),
                subtitle: p.path.clone(),
                kind: "project".into(),
                target: idx.to_string(),
            })
            .collect();
        if out.is_empty() {
            out.push(ResolvedSubAction {
                id: "proj-ws".into(),
                label: "Open Workspace".into(),
                subtitle: "No projects loaded yet — open Watchman Workspace".into(),
                kind: "surface".into(),
                target: "workspace".into(),
            });
        }
        return out;
    }

    tile.sub_actions
        .iter()
        .map(|a| ResolvedSubAction {
            id: a.id.to_string(),
            label: a.label.to_string(),
            subtitle: a.subtitle.to_string(),
            kind: a.kind.to_string(),
            target: a.target.to_string(),
        })
        .collect()
}
