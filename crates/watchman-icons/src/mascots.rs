//! All 10 exact Watchman 8×8 pixel project mascots ported 1:1 from
//! `D:\Projects\watchman\src\features\projects\model\projectMascots.ts`.

#![forbid(unsafe_code)]

use rune::Icon;

pub const PROJECT_MASCOT_NAMES: [&str; 10] = [
    "invader", "ghost", "robot", "cat", "skull", "crab", "mushroom", "rocket", "dino", "frog",
];

pub static MASCOT_INVADER: Icon = Icon {
    name: "wm-mascot-invader",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M2 0h1v1h-1zM5 0h1v1h-1zM1 1h6v1h-6zM0 2h2v1h-2zM3 2h2v1h-2zM6 2h2v1h-2zM0 3h8v1h-8zM1 4h6v1h-6zM1 5h1v1h-1zM3 5h2v1h-2zM6 5h1v1h-1zM0 6h1v1h-1zM2 6h1v1h-1zM5 6h1v1h-1zM7 6h1v1h-1z"/>"#,
};

pub static MASCOT_GHOST: Icon = Icon {
    name: "wm-mascot-ghost",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M2 0h4v1h-4zM1 1h6v1h-6zM0 2h2v1h-2zM3 2h2v1h-2zM6 2h2v1h-2zM0 3h8v1h-8zM0 4h8v1h-8zM0 5h8v1h-8zM0 6h8v1h-8zM0 7h1v1h-1zM2 7h2v1h-2zM5 7h2v1h-2z"/>"#,
};

pub static MASCOT_ROBOT: Icon = Icon {
    name: "wm-mascot-robot",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M3 0h1v1h-1zM1 1h6v1h-6zM1 2h1v1h-1zM3 2h2v1h-2zM6 2h1v1h-1zM1 3h6v1h-6zM1 4h1v1h-1zM6 4h1v1h-1zM1 5h6v1h-6zM2 6h1v1h-1zM5 6h1v1h-1z"/>"#,
};

pub static MASCOT_CAT: Icon = Icon {
    name: "wm-mascot-cat",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M1 0h1v1h-1zM6 0h1v1h-1zM1 1h2v1h-2zM5 1h2v1h-2zM0 2h8v1h-8zM0 3h1v1h-1zM2 3h4v1h-4zM7 3h1v1h-1zM0 4h8v1h-8zM0 5h3v1h-3zM5 5h3v1h-3zM1 6h6v1h-6zM2 7h1v1h-1zM5 7h1v1h-1z"/>"#,
};

pub static MASCOT_SKULL: Icon = Icon {
    name: "wm-mascot-skull",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M1 0h6v1h-6zM0 1h8v1h-8zM0 2h2v1h-2zM3 2h2v1h-2zM6 2h2v1h-2zM0 3h8v1h-8zM1 4h2v1h-2zM5 4h2v1h-2zM1 5h6v1h-6zM1 6h1v1h-1zM3 6h2v1h-2zM6 6h1v1h-1z"/>"#,
};

pub static MASCOT_CRAB: Icon = Icon {
    name: "wm-mascot-crab",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M0 0h1v1h-1zM7 0h1v1h-1zM1 1h1v1h-1zM6 1h1v1h-1zM1 2h6v1h-6zM0 3h2v1h-2zM3 3h2v1h-2zM6 3h2v1h-2zM0 4h8v1h-8zM0 5h1v1h-1zM2 5h4v1h-4zM7 5h1v1h-1zM0 6h1v1h-1zM7 6h1v1h-1z"/>"#,
};

pub static MASCOT_MUSHROOM: Icon = Icon {
    name: "wm-mascot-mushroom",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M2 0h4v1h-4zM1 1h6v1h-6zM0 2h8v1h-8zM0 3h2v1h-2zM3 3h2v1h-2zM6 3h2v1h-2zM0 4h8v1h-8zM3 5h2v1h-2zM3 6h2v1h-2zM2 7h4v1h-4z"/>"#,
};

pub static MASCOT_ROCKET: Icon = Icon {
    name: "wm-mascot-rocket",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M3 0h2v1h-2zM2 1h4v1h-4zM2 2h1v1h-1zM5 2h1v1h-1zM2 3h4v1h-4zM1 4h6v1h-6zM1 5h6v1h-6zM0 6h2v1h-2zM6 6h2v1h-2zM2 7h4v1h-4z"/>"#,
};

pub static MASCOT_DINO: Icon = Icon {
    name: "wm-mascot-dino",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M3 0h5v1h-5zM3 1h2v1h-2zM6 1h2v1h-2zM3 2h5v1h-5zM1 3h7v1h-7zM0 4h8v1h-8zM0 5h5v1h-5zM1 6h2v1h-2zM4 6h2v1h-2zM2 7h1v1h-1zM5 7h1v1h-1z"/>"#,
};

pub static MASCOT_FROG: Icon = Icon {
    name: "wm-mascot-frog",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M0 1h2v1h-2zM6 1h2v1h-2zM0 2h1v1h-1zM2 2h4v1h-4zM7 2h1v1h-1zM0 3h8v1h-8zM0 4h8v1h-8zM1 5h6v1h-6zM0 6h2v1h-2zM6 6h2v1h-2z"/>"#,
};

pub static MASCOT_INVADER_TALK: Icon = Icon {
    name: "wm-mascot-invader-talk",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M2 0h1v1h-1zM5 0h1v1h-1zM1 1h6v1h-6zM0 2h2v1h-2zM3 2h2v1h-2zM6 2h2v1h-2zM0 3h8v1h-8zM1 4h6v1h-6zM0 5h1v1h-1zM2 5h4v1h-4zM7 5h1v1h-1zM1 6h1v1h-1zM6 6h1v1h-1zM0 7h1v1h-1zM7 7h1v1h-1z"/>"#,
};

pub static MASCOT_GHOST_TALK: Icon = Icon {
    name: "wm-mascot-ghost-talk",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M2 0h4v1h-4zM1 1h6v1h-6zM0 2h1v1h-1zM2 2h2v1h-2zM5 2h3v1h-3zM0 3h8v1h-8zM0 4h8v1h-8zM0 5h8v1h-8zM0 6h8v1h-8zM1 7h2v1h-2zM4 7h2v1h-2zM7 7h1v1h-1z"/>"#,
};

pub static MASCOT_ROBOT_TALK: Icon = Icon {
    name: "wm-mascot-robot-talk",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M4 0h1v1h-1zM1 1h6v1h-6zM1 2h1v1h-1zM3 2h2v1h-2zM6 2h1v1h-1zM1 3h6v1h-6zM1 4h2v1h-2zM5 4h2v1h-2zM1 5h6v1h-6zM1 6h1v1h-1zM6 6h1v1h-1z"/>"#,
};

pub static MASCOT_CAT_TALK: Icon = Icon {
    name: "wm-mascot-cat-talk",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M1 0h1v1h-1zM6 0h1v1h-1zM1 1h2v1h-2zM5 1h2v1h-2zM0 2h8v1h-8zM0 3h1v1h-1zM2 3h4v1h-4zM7 3h1v1h-1zM0 4h8v1h-8zM0 5h8v1h-8zM1 6h6v1h-6zM1 7h1v1h-1zM6 7h1v1h-1z"/>"#,
};

pub static MASCOT_SKULL_TALK: Icon = Icon {
    name: "wm-mascot-skull-talk",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M1 0h6v1h-6zM0 1h8v1h-8zM0 2h2v1h-2zM3 2h2v1h-2zM6 2h2v1h-2zM0 3h8v1h-8zM1 4h2v1h-2zM5 4h2v1h-2zM1 5h6v1h-6zM1 6h1v1h-1zM6 6h1v1h-1zM2 7h4v1h-4z"/>"#,
};

pub static MASCOT_CRAB_TALK: Icon = Icon {
    name: "wm-mascot-crab-talk",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M0 0h1v1h-1zM7 0h1v1h-1zM0 1h2v1h-2zM6 1h2v1h-2zM1 2h6v1h-6zM0 3h2v1h-2zM3 3h2v1h-2zM6 3h2v1h-2zM0 4h8v1h-8zM1 5h6v1h-6zM0 6h1v1h-1zM2 6h1v1h-1zM5 6h1v1h-1zM7 6h1v1h-1z"/>"#,
};

pub static MASCOT_MUSHROOM_TALK: Icon = Icon {
    name: "wm-mascot-mushroom-talk",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M2 1h4v1h-4zM1 2h6v1h-6zM0 3h8v1h-8zM0 4h2v1h-2zM3 4h2v1h-2zM6 4h2v1h-2zM3 5h2v1h-2zM3 6h2v1h-2zM2 7h4v1h-4z"/>"#,
};

pub static MASCOT_ROCKET_TALK: Icon = Icon {
    name: "wm-mascot-rocket-talk",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M3 0h2v1h-2zM2 1h4v1h-4zM2 2h1v1h-1zM5 2h1v1h-1zM2 3h4v1h-4zM1 4h6v1h-6zM1 5h6v1h-6zM0 6h2v1h-2zM6 6h2v1h-2zM3 7h2v1h-2z"/>"#,
};

pub static MASCOT_DINO_TALK: Icon = Icon {
    name: "wm-mascot-dino-talk",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M3 0h5v1h-5zM3 1h2v1h-2zM6 1h2v1h-2zM3 2h5v1h-5zM1 3h7v1h-7zM0 4h8v1h-8zM0 5h5v1h-5zM2 6h2v1h-2zM5 6h2v1h-2zM2 7h1v1h-1zM6 7h1v1h-1z"/>"#,
};

pub static MASCOT_FROG_TALK: Icon = Icon {
    name: "wm-mascot-frog-talk",
    view: 8.0,
    body: r#"<path fill="currentColor" d="M0 0h2v1h-2zM6 0h2v1h-2zM0 1h1v1h-1zM2 1h4v1h-4zM7 1h1v1h-1zM0 2h8v1h-8zM0 3h8v1h-8zM1 4h6v1h-6zM0 5h2v1h-2zM6 5h2v1h-2zM0 6h1v1h-1zM7 6h1v1h-1z"/>"#,
};

const MASCOT_TABLE: [(&str, &Icon, &Icon); 10] = [
    ("invader", &MASCOT_INVADER, &MASCOT_INVADER_TALK),
    ("ghost", &MASCOT_GHOST, &MASCOT_GHOST_TALK),
    ("robot", &MASCOT_ROBOT, &MASCOT_ROBOT_TALK),
    ("cat", &MASCOT_CAT, &MASCOT_CAT_TALK),
    ("skull", &MASCOT_SKULL, &MASCOT_SKULL_TALK),
    ("crab", &MASCOT_CRAB, &MASCOT_CRAB_TALK),
    ("mushroom", &MASCOT_MUSHROOM, &MASCOT_MUSHROOM_TALK),
    ("rocket", &MASCOT_ROCKET, &MASCOT_ROCKET_TALK),
    ("dino", &MASCOT_DINO, &MASCOT_DINO_TALK),
    ("frog", &MASCOT_FROG, &MASCOT_FROG_TALK),
];

/// Returns the rest-frame icon for a specific mascot name.
pub fn mascot_icon_by_name(name: &str) -> Option<&'static Icon> {
    let low = name.trim().to_ascii_lowercase();
    MASCOT_TABLE
        .iter()
        .find(|(n, _, _)| *n == low)
        .map(|(_, rest, _)| *rest)
}

/// Returns the active/talk-frame icon for a specific mascot name (`ProjectMascot.tsx` `.mascot-talk`).
pub fn mascot_talk_icon_by_name(name: &str) -> Option<&'static Icon> {
    let low = name.trim().to_ascii_lowercase();
    MASCOT_TABLE
        .iter()
        .find(|(n, _, _)| *n == low)
        .map(|(_, _, talk)| *talk)
}

/// Exact deterministic Watchman per-project mascot resolver returning `(name, rest, talk)`.
pub fn resolve_project_mascot_pair(
    project_key: &str,
    explicit_name: Option<&str>,
) -> (&'static str, &'static Icon, &'static Icon) {
    if let Some(name) = explicit_name {
        let low = name.trim().to_ascii_lowercase();
        if let Some(found) = MASCOT_TABLE.iter().find(|(n, _, _)| *n == low) {
            return *found;
        }
    }
    let mut hash: u32 = 0;
    for ch in project_key.encode_utf16() {
        hash = hash.wrapping_mul(131).wrapping_add(ch as u32);
    }
    MASCOT_TABLE[(hash as usize) % MASCOT_TABLE.len()]
}

/// Exact deterministic Watchman per-project mascot resolver (`hash * 131 + codepoint`).
pub fn resolve_project_mascot(
    project_key: &str,
    explicit_name: Option<&str>,
) -> (&'static str, &'static Icon) {
    let (name, rest, _) = resolve_project_mascot_pair(project_key, explicit_name);
    (name, rest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_ten_project_mascots_have_valid_viewboxes() {
        for name in PROJECT_MASCOT_NAMES {
            let ic = mascot_icon_by_name(name).expect("mascot exists");
            assert!(ic.view_box().is_some(), "invalid viewBox for mascot {name}");
        }
        let (picked, ic) = resolve_project_mascot("d:/pabna/hindi-news-portal", None);
        assert!(PROJECT_MASCOT_NAMES.contains(&picked));
        assert!(ic.view_box().is_some());
        assert_eq!(
            resolve_project_mascot("any", Some("rocket")).0,
            "rocket"
        );
    }
}
