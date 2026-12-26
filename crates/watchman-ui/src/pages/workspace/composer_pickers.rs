//! Live Composer Autocomplete Popups (`FileMentionPicker.tsx` + `SkillPicker.tsx` / `slashCommands.ts` 1:1 port):
//! - Typing `/` shows a live fuzzy-filtered list of built-in Watchman slash commands + all discovered `inmem` skills.
//! - Typing `@` shows a live fuzzy-filtered list of project files (git changed + cached explorer tree + quick-open results).

#![forbid(unsafe_code)]

use std::collections::BTreeSet;

use rune::{Color, El, Key, TextEdit, col, el, row, text};
use watchman_icons as ic;
use watchman_kit::{badge, file_type_icon, glass_icon, menu_header, neu_raised};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{MessageMode, WatchmanState};

struct BuiltinSlashCmd {
    name: &'static str,
    desc: &'static str,
    kind: &'static str,
}

const BUILTIN_SLASH: &[BuiltinSlashCmd] = &[
    BuiltinSlashCmd { name: "orchestrate", desc: "Switch to Orchestrator multi-agent planning mode", kind: "mode" },
    BuiltinSlashCmd { name: "plan", desc: "Draft an implementation plan before editing", kind: "mode" },
    BuiltinSlashCmd { name: "search", desc: "Enable live web & knowledge research", kind: "mode" },
    BuiltinSlashCmd { name: "whiteboard", desc: "Draw diagrams & explanations on Whiteboard", kind: "mode" },
    BuiltinSlashCmd { name: "compact", desc: "Save handoff memory & compact current context", kind: "session" },
    BuiltinSlashCmd { name: "clear", desc: "Clear transcript & start fresh context", kind: "session" },
    BuiltinSlashCmd { name: "btw", desc: "Ask a quick side question without interrupting the active turn", kind: "session" },
    BuiltinSlashCmd { name: "explain", desc: "Open visual spoken ExplainDeck walkthrough", kind: "tool" },
    BuiltinSlashCmd { name: "handoff", desc: "Persist structured session handoff into Inmem", kind: "memory" },
    BuiltinSlashCmd { name: "tasks", desc: "Open project TaskBoard blackboard drawer", kind: "tool" },
    BuiltinSlashCmd { name: "review", desc: "Review current uncommitted changes and diff", kind: "tool" },
];

/// Returns `(token_start_byte, trigger_char, query)` if the trailing token in `input` is `/...` or `@...`.
fn trailing_trigger(input: &str) -> Option<(usize, char, &str)> {
    if input.is_empty() || input.ends_with(char::is_whitespace) {
        return None;
    }
    let start = input
        .rfind(char::is_whitespace)
        .map(|i| i + 1)
        .unwrap_or(0);
    let tok = &input[start..];
    let first = tok.chars().next()?;
    if first != '/' && first != '@' {
        return None;
    }
    if first == '/' && start > 0 && input[..start].trim_end().ends_with(':') {
        return None;
    }
    let query = &tok[1..];
    if first == '/' && (query.contains('/') || query.contains('\\')) {
        return None;
    }
    Some((start, first, query))
}

fn replace_trailing_token(text: &str, start: usize, replacement: &str) -> String {
    let mut out = String::with_capacity(start + replacement.len() + 1);
    out.push_str(&text[..start]);
    out.push_str(replacement);
    out.push(' ');
    out
}

fn fuzzy_contains(haystack: &str, needle_lower: &str) -> bool {
    if needle_lower.is_empty() {
        return true;
    }
    let h = haystack.to_ascii_lowercase();
    if h.contains(needle_lower) {
        return true;
    }
    let mut chars = needle_lower.chars();
    let mut want = chars.next();
    for c in h.chars() {
        if Some(c) == want {
            want = chars.next();
            if want.is_none() {
                return true;
            }
        }
    }
    false
}

fn collect_slash_items(s: &WatchmanState, q_lower: &str) -> Vec<(String, String, String, bool)> {
    let mut items: Vec<(String, String, String, bool)> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();

    for cmd in BUILTIN_SLASH {
        if fuzzy_contains(cmd.name, q_lower) || fuzzy_contains(cmd.desc, q_lower) {
            seen.insert(cmd.name.to_string());
            items.push((
                cmd.name.to_string(),
                cmd.desc.to_string(),
                cmd.kind.to_string(),
                true,
            ));
        }
    }
    for sk in &s.agent_sec.skills_list {
        if !sk.enabled || seen.contains(&sk.name) {
            continue;
        }
        if fuzzy_contains(&sk.name, q_lower) || fuzzy_contains(&sk.description, q_lower) {
            seen.insert(sk.name.clone());
            items.push((
                sk.name.clone(),
                if sk.description.is_empty() {
                    sk.path.clone()
                } else {
                    sk.description.clone()
                },
                if sk.category.is_empty() {
                    "skill".into()
                } else {
                    sk.category.clone()
                },
                false,
            ));
        }
    }
    for sk in &s.host.skills {
        if seen.contains(&sk.name) {
            continue;
        }
        if fuzzy_contains(&sk.name, q_lower) {
            seen.insert(sk.name.clone());
            items.push((sk.name.clone(), sk.path.clone(), "skill".into(), false));
        }
    }
    items.truncate(8);
    items
}

fn collect_mention_matches(s: &WatchmanState, q_lower: &str) -> Vec<String> {
    let cwd = s.active_workspace_cwd();
    let cwd_norm = cwd.replace('\\', "/");
    let mut candidates: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();

    let mut push_path = |p: &str| {
        let clean = p.replace('\\', "/");
        let rel = clean
            .strip_prefix(&cwd_norm)
            .map(|r| r.trim_start_matches('/'))
            .unwrap_or(&clean)
            .to_string();
        if !rel.is_empty() && seen.insert(rel.clone()) {
            candidates.push(rel);
        }
    };

    for f in &s.ws.git.staged {
        push_path(&f.path);
    }
    for f in &s.ws.git.unstaged {
        push_path(&f.path);
    }
    for entry in &s.ws.quick_open_results {
        if !entry.is_dir {
            push_path(&entry.rel_path);
        }
    }
    for entries in s.ws.dir_cache.values() {
        for entry in entries {
            if !entry.is_dir {
                push_path(&entry.rel_path);
            }
        }
    }

    candidates
        .into_iter()
        .filter(|p| fuzzy_contains(p, q_lower))
        .take(8)
        .collect()
}

fn apply_slash_choice(st: &mut WatchmanState, raw: &str, start: usize, name: &str) {
    st.ws.picker_selected_idx = 0;
    st.ws.picker_dismissed_input = None;
    match name {
        "orchestrate" => {
            st.toggle_mode(MessageMode::Orchestrator);
            st.session_input = TextEdit::new(raw[..start].trim_end().to_string());
        }
        "plan" => {
            st.toggle_mode(MessageMode::Plan);
            st.session_input = TextEdit::new(raw[..start].trim_end().to_string());
        }
        "search" => {
            st.toggle_mode(MessageMode::Research);
            st.session_input = TextEdit::new(raw[..start].trim_end().to_string());
        }
        "whiteboard" => {
            st.toggle_mode(MessageMode::Whiteboard);
            st.session_input = TextEdit::new(raw[..start].trim_end().to_string());
        }
        "compact" => {
            st.session_input = TextEdit::new("");
            if !st.sessions.is_empty() {
                let idx = st.active_session.min(st.sessions.len().saturating_sub(1));
                st.compact_or_clear_session(idx, false);
            }
        }
        "clear" => {
            st.session_input = TextEdit::new("");
            if !st.sessions.is_empty() {
                let idx = st.active_session.min(st.sessions.len().saturating_sub(1));
                st.compact_or_clear_session(idx, true);
            }
        }
        "tasks" => {
            st.session_input = TextEdit::new(raw[..start].trim_end().to_string());
            st.tasks_drawer_open = true;
        }
        "explain" => {
            st.session_input = TextEdit::new(raw[..start].trim_end().to_string());
            st.phase7.explain_slide = 0;
            st.open_live_stage(crate::state::LiveOverlayTab::ExplainDeck);
        }
        _ => {
            let next = replace_trailing_token(raw, start, &format!("/{name}"));
            st.session_input = TextEdit::new(next);
        }
    }
}

/// Handles `ArrowUp` / `ArrowDown` / `Tab` / `Enter` / `Escape` when the `/` or `@` picker is open.
pub(super) fn handle_autocomplete_key(s: &mut WatchmanState, key: &Key, shift: bool) -> bool {
    let raw = s.session_input.text.clone();
    if s.ws.picker_dismissed_input.as_deref() == Some(raw.as_str()) {
        return false;
    }
    let Some((start, trigger, query)) = trailing_trigger(&raw) else {
        return false;
    };
    let q_lower = query.to_ascii_lowercase();
    let count = if trigger == '/' {
        collect_slash_items(s, &q_lower).len()
    } else {
        collect_mention_matches(s, &q_lower).len()
    };
    if count == 0 {
        return false;
    }
    match key {
        Key::Up => {
            let cur = s.ws.picker_selected_idx % count;
            s.ws.picker_selected_idx = if cur == 0 { count - 1 } else { cur - 1 };
            true
        }
        Key::Down => {
            s.ws.picker_selected_idx = (s.ws.picker_selected_idx + 1) % count;
            true
        }
        Key::Escape => {
            s.ws.picker_dismissed_input = Some(raw);
            true
        }
        Key::Tab | Key::Enter if !shift => {
            let idx = s.ws.picker_selected_idx % count;
            if trigger == '/' {
                let items = collect_slash_items(s, &q_lower);
                if let Some((name, _, _, _)) = items.get(idx) {
                    apply_slash_choice(s, &raw, start, name);
                    return true;
                }
            } else {
                let matches = collect_mention_matches(s, &q_lower);
                if let Some(rel) = matches.get(idx) {
                    let next = replace_trailing_token(&raw, start, &format!("@{rel}"));
                    s.session_input = TextEdit::new(next);
                    s.ws.picker_selected_idx = 0;
                    s.ws.picker_dismissed_input = None;
                    return true;
                }
            }
            false
        }
        _ => false,
    }
}

/// Renders the anchored `/` Slash Command/Skill Picker OR `@` File Mention Picker directly above the composer box.
pub(super) fn composer_autocomplete_popup(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    let raw = s.session_input.text.as_str();
    if s.ws.picker_dismissed_input.as_deref() == Some(raw) {
        return None;
    }
    let (start, trigger, query) = trailing_trigger(raw)?;
    let q_lower = query.to_ascii_lowercase();

    if trigger == '/' {
        let items = collect_slash_items(s, &q_lower);
        if items.is_empty() {
            return None;
        }
        let selected_idx = s.ws.picker_selected_idx % items.len();

        let mut list = col().w_full().padding(6.0).gap(2.0).child(menu_header(
            t,
            if query.is_empty() {
                "COMMANDS & SKILLS (/) · ↑↓ Tab/Enter"
            } else {
                "MATCHING COMMANDS & SKILLS · ↑↓ Tab/Enter"
            },
        ));
        for (idx, (name, desc, kind, is_builtin)) in items.into_iter().enumerate() {
            let name_click = name.clone();
            let raw_owned = raw.to_string();
            let is_sel = idx == selected_idx;
            list = list.child(
                row()
                    .key(format!("slash-pick-{name}"))
                    .role("button")
                    .w_full()
                    .px(8.0)
                    .py(6.0)
                    .gap(8.0)
                    .center_y()
                    .radius(dim::RADIUS_CHIP)
                    .fill(if is_sel { t.selection_subtle } else { Color::TRANSPARENT })
                    .hover(t.selection_subtle)
                    .on_press(move |st: &mut WatchmanState| {
                        apply_slash_choice(st, &raw_owned, start, &name_click);
                    })
                    .child(glass_icon(
                        t,
                        if is_builtin { &ic::TERMINAL } else { &ic::SPARKLES },
                        13.0,
                        t.accent,
                    ))
                    .child(
                        text(format!("/{name}"))
                            .font(typo::mono())
                            .color(t.content),
                    )
                    .child(
                        text(desc)
                            .font(typo::small())
                            .color(t.content_muted)
                            .grow(1.0)
                            .min_w(0.0)
                            .truncate(),
                    )
                    .child(badge(t, kind, if is_builtin { t.accent } else { t.sage })),
            );
        }

        return Some(
            el().key("composer-slash-popup")
                .w_full()
                .max_w(860.0)
                .pb(6.0)
                .child(neu_raised(list, t, 10.0)),
        );
    }

    // ── `@` File Mention Picker ──
    let matches = collect_mention_matches(s, &q_lower);
    if matches.is_empty() {
        return None;
    }
    let selected_idx = s.ws.picker_selected_idx % matches.len();

    let mut list = col().w_full().padding(6.0).gap(2.0).child(menu_header(
        t,
        if query.is_empty() {
            "MENTION PROJECT FILE (@) · ↑↓ Tab/Enter"
        } else {
            "MATCHING FILES · ↑↓ Tab/Enter"
        },
    ));
    for (idx, rel) in matches.into_iter().enumerate() {
        let fname = rel.rsplit('/').next().unwrap_or(&rel).to_string();
        let rel_click = rel.clone();
        let raw_owned = raw.to_string();
        let is_sel = idx == selected_idx;
        list = list.child(
            row()
                .key(format!("mention-pick-{rel}"))
                .role("button")
                .w_full()
                .px(8.0)
                .py(5.0)
                .gap(8.0)
                .center_y()
                .radius(dim::RADIUS_CHIP)
                .fill(if is_sel { t.selection_subtle } else { Color::TRANSPARENT })
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    let next = replace_trailing_token(
                        &raw_owned,
                        start,
                        &format!("@{rel_click}"),
                    );
                    st.session_input = TextEdit::new(next);
                    st.ws.picker_selected_idx = 0;
                    st.ws.picker_dismissed_input = None;
                })
                .child(file_type_icon(t, &fname, false, false, false, 13.0))
                .child(text(fname).font(typo::label()).color(t.content))
                .child(
                    text(rel)
                        .font(typo::mono())
                        .color(t.content_faint)
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate(),
                ),
        );
    }

    Some(
        el().key("composer-mention-popup")
            .w_full()
            .max_w(860.0)
            .pb(6.0)
            .child(neu_raised(list, t, 10.0)),
    )
}
