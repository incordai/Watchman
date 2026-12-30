//! Centralized Per-Project Coding Board state & live actions.
//!
//! Unifies Proxy, Auditor & Checker findings/debates, Insi check/commit handoffs,
//! Orchestrator Lead & Subagent job updates, Heartbeat nudges, and Owner `@tag`
//! messages into one strictly per-project shared room (zero cross-project bleed).

#![forbid(unsafe_code)]

use std::collections::{HashMap, HashSet};

use rune::TextEdit;
use watchman_engine::{
    FeedPost, ProjectRoadmapView, add_roadmap_milestone_live, add_roadmap_part_live, engine_api,
    fetch_audit_findings_live, fetch_insi_report_live, fetch_project_feed_live,
    fetch_project_roadmap_live, fetch_proxy_config_live, mark_roadmap_part_done_live,
    post_to_proxy_live, project_board_id, same_project_ref, save_proxy_config_live,
    send_agent_board_message_live,
};
use watchman_kit::NoticeKind;

use super::{Page, WatchmanState};

pub const BOARD_PARTICIPANTS: &[(&str, &str)] = &[
    ("all", "All"),
    ("proxy", "@proxy"),
    ("auditor", "@auditor"),
    ("insi", "@insi"),
    ("orchestrator", "@orchestrator"),
    ("subagent", "@subagent"),
    ("coder", "@coder"),
    ("heartbeat", "@heartbeat"),
];

/// Reactive UI state for the per-project centralized agent board and its `Pending`/`Completed` tabs.
/// Topic: project board
pub struct ProjectBoardState {
    pub open: bool,
    pub filter: String,
    pub status_filter: String,
    pub input: TextEdit,
    pub sending: bool,
    pub loading: bool,
    pub last_loaded_project: String,
    pub dispatched_ping_ids: HashSet<String>,
    pub wake_poll_in_flight: bool,
    pub roadmap_open: bool,
    pub roadmap_view: ProjectRoadmapView,
    pub roadmap_loaded_project: String,
    pub roadmap_new_title: TextEdit,
    pub roadmap_target_milestone: String,
    pub roadmap_busy: bool,
    pub filter_dd_open: bool,
    pub status_pop_open: bool,
    pub tag_pop_open: bool,
    /// Per-board (`project_board_id`) set of completed entry IDs cleared by the user.
    pub cleared_completed_ids: HashMap<String, HashSet<String>>,
}

impl Default for ProjectBoardState {
    /// Initializes Project Board state defaulting to the `pending` tab with empty per-board cleared sets.
    /// Topic: project board
    fn default() -> Self {
        Self {
            open: false,
            filter: "all".into(),
            // Default to `pending` so completed messages automatically move off the active board into Completed.
            status_filter: "pending".into(),
            input: TextEdit::default(),
            sending: false,
            loading: false,
            last_loaded_project: String::new(),
            dispatched_ping_ids: HashSet::new(),
            wake_poll_in_flight: false,
            roadmap_open: false,
            roadmap_view: ProjectRoadmapView::default(),
            roadmap_loaded_project: String::new(),
            roadmap_new_title: TextEdit::default(),
            roadmap_target_milestone: String::new(),
            roadmap_busy: false,
            filter_dd_open: false,
            status_pop_open: false,
            tag_pop_open: false,
            cleared_completed_ids: HashMap::new(),
        }
    }
}

/// Strictly isolated selector of unanswered `Pending` Project Board pings targeting `@coder` or
/// `@orchestrator` for `proj_path`. Enforces:
/// - Exact cryptographic `project_board_id` match (zero cross-project leaks or basename collisions)
/// - Same-board completion verification (cross-project spoofed `completed` markers ignored)
/// - Deduplication via `already_dispatched` (never double-wakes the same post ID)
/// - No self-loop (`by != "coder"`)
pub fn find_pending_board_coder_pings(
    proj_path: &str,
    posts: &[FeedPost],
    already_dispatched: &HashSet<String>,
) -> Vec<FeedPost> {
    let active_bid = project_board_id(proj_path);
    if active_bid.is_empty() {
        return Vec::new();
    }
    let completed_ids: HashSet<&str> = posts
        .iter()
        .filter(|p| {
            !p.reply_to.is_empty()
                && project_board_id(&p.project) == active_bid
                && (matches!(p.kind.as_str(), "completed" | "done") || p.by == "coder")
        })
        .map(|p| p.reply_to.as_str())
        .collect();

    let mut out: Vec<FeedPost> = posts
        .iter()
        .filter(|p| {
            !p.id.is_empty()
                && !p.id.starts_with("board-local-")
                && !already_dispatched.contains(&p.id)
                && !completed_ids.contains(p.id.as_str())
                && project_board_id(&p.project) == active_bid
                && matches!(p.kind.as_str(), "ask" | "board")
                && p.by != "coder"
                && {
                    let tags = extract_board_tags(&p.text);
                    tags.contains(&"coder") || tags.contains(&"orchestrator")
                }
        })
        .cloned()
        .collect();
    out.sort_by_key(|p| std::cmp::Reverse(p.at));
    out
}

/// Extracts normalized `@agent` tags (`proxy`, `auditor`, `insi`, `orchestrator`,
/// `subagent`, `coder`, `heartbeat`) mentioned anywhere in a board message.
pub fn extract_board_tags(text: &str) -> Vec<&'static str> {
    let low = text.to_ascii_lowercase();
    let mut tags = Vec::new();
    for &(id, mention) in BOARD_PARTICIPANTS {
        if id == "all" {
            continue;
        }
        if low.contains(mention) {
            tags.push(id);
        }
    }
    tags
}

impl WatchmanState {
    /// Opens the centralized Project Board for a specific project path (selecting that project
    /// first if it differs from the currently active project, matched by cryptographic
    /// `project_board_id` so two same-basename repos like `ClientA/app` vs `ClientB/app` never collide).
    pub fn open_project_board_for(&mut self, proj_path: &str) {
        let target_bid = project_board_id(proj_path);
        if !target_bid.is_empty()
            && let Some(idx) = self
                .engine
                .projects
                .iter()
                .position(|p| project_board_id(&p.path) == target_bid)
            && idx != self.active_project
        {
            self.select_project(idx);
        }
        self.open_project_board();
    }

    /// Opens the centralized Project Board for the currently selected project and
    /// triggers a live refresh of Proxy feed, Auditor findings, and Insi report.
    pub fn open_project_board(&mut self) {
        self.page = Page::Workspace;
        self.settings_open = false;
        self.project_board.open = true;
        self.refresh_project_board_live();
    }

    /// Topic: project board completed cleanup
    /// Clears completed board entry IDs strictly for `proj_path`'s isolated `board_id` so the
    /// owner can wipe finished messages from the Completed tab without affecting other projects.
    pub fn clear_completed_board_entries(&mut self, proj_path: &str, ids: Vec<String>) {
        let bid = project_board_id(proj_path);
        if bid.is_empty() || ids.is_empty() {
            return;
        }
        let cleared = self.project_board.cleared_completed_ids.entry(bid).or_default();
        let before = cleared.len();
        for id in ids {
            cleared.insert(id);
        }
        let added = cleared.len().saturating_sub(before);
        if added > 0 {
            self.push_notice(
                NoticeKind::Info,
                format!("Cleared {added} completed board item(s)"),
                None,
                None,
            );
        }
    }

    /// Closes the Project Board and returns to the active Workspace session/tab view.
    pub fn close_project_board(&mut self) {
        self.project_board.open = false;
        self.project_board.filter_dd_open = false;
        self.project_board.status_pop_open = false;
        self.project_board.tag_pop_open = false;
    }

    /// Appends `@tag ` into the Project Board composer (avoiding duplicate mentions).
    pub fn insert_project_board_tag(&mut self, mention: &str) {
        let cur = self.project_board.input.text.clone();
        if cur.to_ascii_lowercase().contains(&mention.to_ascii_lowercase()) {
            return;
        }
        let next = if cur.trim().is_empty() {
            format!("{mention} ")
        } else if cur.ends_with(' ') {
            format!("{cur}{mention} ")
        } else {
            format!("{cur} {mention} ")
        };
        self.project_board.input = TextEdit::new(next);
    }

    /// Pulls live Proxy config, Owner/Proxy feed, Auditor findings, and Insi report
    /// strictly for the active project so the Board always reflects live ground truth.
    pub fn refresh_project_board_live(&mut self) {
        let Some(proj_path) = self
            .current_project()
            .map(|p| p.path.trim().to_string())
            .filter(|p| !p.is_empty())
        else {
            return;
        };
        let target_bid = project_board_id(&proj_path);
        let switching = !self.project_board.last_loaded_project.trim().is_empty()
            && project_board_id(&self.project_board.last_loaded_project) != target_bid;
        // Avoid stacking overlapping background refreshes for the same project.
        if self.project_board.loading && !switching {
            return;
        }
        if switching {
            // Strict per-project board isolation: wipe prior project's cached findings, Insi
            // report, and feed immediately so Project A can NEVER flash on Project B's board!
            self.auto.findings.clear();
            self.auto.insi_report = None;
            self.auto.insi_problem = None;
            self.auto.proxy_chat.feed.clear();
            self.project_board.roadmap_view = ProjectRoadmapView::default();
            self.project_board.roadmap_loaded_project.clear();
            self.project_board.roadmap_target_milestone.clear();
        }
        self.project_board.loading = true;
        self.project_board.last_loaded_project = proj_path.clone();

        let Some(handle) = self.app_handle.clone() else {
            self.project_board.loading = false;
            return;
        };
        std::thread::spawn(move || {
            let proxy_cfg = fetch_proxy_config_live().ok();
            let feed = fetch_project_feed_live(&proj_path).ok();
            let findings = fetch_audit_findings_live(&proj_path).ok();
            let insi = fetch_insi_report_live(&proj_path).ok();
            let roadmap = fetch_project_roadmap_live(&proj_path).ok();
            handle.update(move |st, _| {
                st.project_board.loading = false;
                let still_same = st
                    .current_project()
                    .is_some_and(|p| project_board_id(&p.path) == project_board_id(&proj_path));
                if !still_same {
                    return;
                }
                if let Some(cfg) = proxy_cfg {
                    st.auto.proxy_config = cfg;
                }
                if let Some(posts) = feed {
                    st.auto.proxy_chat.feed = posts.clone();
                    st.auto_wake_idle_coder_for_board(&proj_path, &posts);
                }
                if let Some(f) = findings {
                    st.auto.findings = f;
                }
                if let Some(rep) = insi {
                    st.auto.insi_report = Some(rep);
                    st.auto.insi_problem = None;
                }
                if let Some(rm) = roadmap {
                    st.project_board.roadmap_view = rm;
                    st.project_board.roadmap_loaded_project = proj_path.clone();
                }
            });
        });
    }

    /// Toggles `watch_agent` or `handoff` directly from the Project Board's Channel Health
    /// strip and persists immediately to `inmem` `/v1/owner/proxy`.
    pub fn toggle_project_board_proxy_flag(&mut self, flag: &'static str) {
        let Some(proj_path) = self
            .current_project()
            .map(|p| p.path.trim().to_string())
            .filter(|p| !p.is_empty())
        else {
            return;
        };
        let saved = self.auto.proxy_config.clone();
        let mut next = saved.clone();
        let Some(b) = next
            .briefs
            .iter_mut()
            .find(|b| same_project_ref(&b.project, &proj_path))
        else {
            return;
        };
        let new_val = match flag {
            "watch_agent" => {
                b.watch_agent = !b.watch_agent;
                b.watch_agent
            }
            "handoff" => {
                b.handoff = !b.handoff;
                b.handoff
            }
            _ => return,
        };
        self.auto.proxy_config = next.clone();
        let label = if flag == "watch_agent" {
            "Proxy watch agent"
        } else {
            "Session handoff"
        };
        let state_word = if new_val { "ON" } else { "OFF" };
        self.push_notice(
            NoticeKind::Info,
            format!("{label}: {state_word}"),
            Some(proj_path),
            None,
        );
        std::thread::spawn(move || {
            let _ = save_proxy_config_live(&saved, &next);
        });
    }

    /// Posts a message to the centralized Project Board (`POST /v1/owner/post`),
    /// routing any `@tag` mentions (`@insi`, `@coder`, `@orchestrator`, `@proxy`, etc.).
    pub fn send_project_board_message(&mut self) {
        let body = self.project_board.input.text.trim().to_string();
        if body.is_empty() || self.project_board.sending {
            return;
        }
        let Some(proj_path) = self
            .current_project()
            .map(|p| p.path.trim().to_string())
            .filter(|p| !p.is_empty())
        else {
            return;
        };
        let tags = extract_board_tags(&body);
        self.project_board.input = TextEdit::default();
        self.project_board.sending = true;

        // Optimistically prepend to the live project feed as a Pending `ask` so the owner sees it
        // immediately, Proxy wakes on it, and heartbeat re-pings until replied / marked Completed.
        let now_s = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let post_kind = if tags.is_empty()
            || tags.contains(&"proxy")
            || tags.contains(&"coder")
            || tags.contains(&"auditor")
            || tags.contains(&"insi")
            || tags.contains(&"orchestrator")
            || tags.contains(&"subagent")
        {
            "ask"
        } else {
            "board"
        };
        let ping_coder = tags.contains(&"coder")
            || tags.contains(&"orchestrator")
            || tags.contains(&"subagent")
            || tags.is_empty();
        self.auto.proxy_chat.feed.insert(
            0,
            watchman_engine::FeedPost {
                id: format!("board-local-{now_s}"),
                at: now_s,
                by: "owner".into(),
                kind: post_kind.into(),
                project: proj_path.clone(),
                text: body.clone(),
                reply_to: String::new(),
            },
        );

        let proj_post = proj_path.clone();
        let body_post = body.clone();
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let res = post_to_proxy_live(&body_post, &proj_post, post_kind, "");
                let sent_live = if ping_coder {
                    send_agent_board_message_live(
                        &proj_post,
                        "owner",
                        &format!("[Project Board PENDING] {body_post}"),
                    )
                    .unwrap_or(0)
                } else {
                    0
                };
                handle.update(move |st, _| {
                    st.project_board.sending = false;
                    if let Err(err) = res {
                        st.push_notice(
                            NoticeKind::Error,
                            "Board message failed",
                            Some(err),
                            None,
                        );
                    } else {
                        if ping_coder && sent_live > 0 {
                            st.push_notice(
                                NoticeKind::Success,
                                format!("Pinged {sent_live} live agent(s)"),
                                Some("Marked Pending on Project Board — heartbeat will follow up until Completed.".into()),
                                None,
                            );
                        }
                        st.refresh_project_board_live();
                    }
                });
            });
        } else {
            self.project_board.sending = false;
        }

        // Trigger tagged agents immediately!
        if tags.contains(&"insi") {
            self.auto.auditor_draft.project = proj_path.clone();
            self.run_insi_now_action();
        }
        if tags.contains(&"coder") || tags.contains(&"orchestrator") {
            let notice_targets = tags
                .iter()
                .map(|t| format!("@{t}"))
                .collect::<Vec<_>>()
                .join(" ");
            self.push_notice(
                NoticeKind::Info,
                format!("Pending ping sent to {notice_targets}"),
                Some("Stays Pending with heartbeat follow-ups until replied or marked Completed.".into()),
                None,
            );
            // Pre-fill active project session composer if idle so the coding agent picks it up
            if self.session_input.text.trim().is_empty() {
                self.session_input = TextEdit::new(format!("[Project Board] {body}"));
            }
        } else if !tags.is_empty() {
            let notice_targets = tags
                .iter()
                .map(|t| format!("@{t}"))
                .collect::<Vec<_>>()
                .join(" ");
            self.push_notice(
                NoticeKind::Info,
                format!("Pending task tagged {notice_targets}"),
                Some("Stays Pending until replied or marked Completed.".into()),
                None,
            );
        }
    }

    /// Background SSE-triggered check that fetches the active project's live Project Board feed
    /// even when the Board pane isn't currently focused, waking an idle Watchman-managed coding
    /// session for THAT exact `board_id` when a Pending `@coder` / `@orchestrator` ping arrives.
    pub fn poll_project_board_for_coder_wake(&mut self) {
        if self.project_board.wake_poll_in_flight || !self.engine.inmem.online {
            return;
        }
        let Some(proj_path) = self
            .current_project()
            .map(|p| p.path.trim().to_string())
            .filter(|p| !p.is_empty())
        else {
            return;
        };
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.project_board.wake_poll_in_flight = true;
        std::thread::spawn(move || {
            let feed = fetch_project_feed_live(&proj_path).ok();
            handle.update(move |st, _| {
                st.project_board.wake_poll_in_flight = false;
                if let Some(posts) = feed {
                    st.auto_wake_idle_coder_for_board(&proj_path, &posts);
                }
            });
        });
    }

    /// Wakes at most ONE idle Watchman-managed coding session belonging strictly to `proj_path`'s
    /// cryptographic `board_id` when an unanswered `Pending` `@coder`/`@orchestrator` ping arrives.
    /// Returns `Some((session_id, post_id))` when a wake turn is dispatched.
    pub fn auto_wake_idle_coder_for_board(
        &mut self,
        proj_path: &str,
        posts: &[FeedPost],
    ) -> Option<(String, String)> {
        let active_bid = project_board_id(proj_path);
        if active_bid.is_empty() {
            return None;
        }
        let pending = find_pending_board_coder_pings(
            proj_path,
            posts,
            &self.project_board.dispatched_ping_ids,
        );
        let post = pending.into_iter().next()?;
        let active_sid = self.sessions.get(self.active_session).map(|s| s.id.as_str());
        let sid = self
            .sessions
            .iter()
            .filter(|sess| {
                !sess.busy
                    && sess.orch_run.is_none()
                    && !sess.project_path.is_empty()
                    && project_board_id(&sess.project_path) == active_bid
            })
            .min_by_key(|sess| if Some(sess.id.as_str()) == active_sid { 0 } else { 1 })?
            .id
            .clone();

        self.project_board.dispatched_ping_ids.insert(post.id.clone());
        let post_url = engine_api::owner::post();
        let clean_text: String = post
            .text
            .chars()
            .map(|c| if c == '\0' || (c.is_control() && c != '\n') { ' ' } else { c })
            .take(600)
            .collect();
        let prompt = format!(
            "[Project Board {active_bid} PENDING #{} from {}]\n{}\n\n\
             Respond to this Project Board ping and when finished mark it Completed via \
             `POST {post_url}` with `{{\"project\": \"{}\", \"kind\": \"completed\", \"by\": \"coder\", \"reply_to\": \"{}\", \"text\": \"Completed\"}}`.",
            post.id,
            post.by,
            clean_text,
            proj_path.trim(),
            post.id,
        );
        self.submit_automated_session_prompt(&sid, prompt);
        self.push_notice(
            NoticeKind::Info,
            "Woke @coder session from Project Board",
            Some(format!("{active_bid} #{}", &post.id[..post.id.len().min(8)])),
            None,
        );
        Some((sid, post.id))
    }

    /// Dynamically appends a new milestone (`mN+1`) OR a new sub-part inside
    /// `roadmap_target_milestone` to `docs/ROADMAP.md` and syncs immediately to Proxy.
    pub fn add_project_roadmap_entry(&mut self) {
        let title = self.project_board.roadmap_new_title.text.trim().to_string();
        if title.is_empty() || self.project_board.roadmap_busy {
            return;
        }
        let Some(proj_path) = self
            .current_project()
            .map(|p| p.path.trim().to_string())
            .filter(|p| !p.is_empty())
        else {
            return;
        };
        let target_ms = self.project_board.roadmap_target_milestone.trim().to_string();
        self.project_board.roadmap_new_title = TextEdit::default();
        self.project_board.roadmap_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.project_board.roadmap_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = if target_ms.is_empty() {
                add_roadmap_milestone_live(&proj_path, &title, "", &[])
            } else {
                add_roadmap_part_live(&proj_path, &target_ms, &title, "", "")
            };
            handle.update(move |st, _| {
                st.project_board.roadmap_busy = false;
                let still_same = st
                    .current_project()
                    .is_some_and(|p| project_board_id(&p.path) == project_board_id(&proj_path));
                match res {
                    Ok(view) => {
                        if still_same {
                            st.project_board.roadmap_view = view;
                            st.project_board.roadmap_loaded_project = proj_path.clone();
                        }
                        let label = if target_ms.is_empty() {
                            format!("Added roadmap milestone: {title}")
                        } else {
                            format!("Added part to {target_ms}: {title}")
                        };
                        st.push_notice(
                            NoticeKind::Success,
                            label,
                            Some("Synced live to docs/ROADMAP.md and Proxy brief.".into()),
                            None,
                        );
                        if still_same {
                            st.ws_tabs.roadmap_last_poll_secs = 0.0;
                            st.ws_tabs.roadmap_poll_inflight = false;
                            st.poll_roadmap_progress(31.0);
                        }
                    }
                    Err(err) => {
                        st.push_notice(
                            NoticeKind::Error,
                            "Roadmap update failed",
                            Some(err),
                            None,
                        );
                    }
                }
            });
        });
    }

    /// Marks a specific per-milestone sub-part done, syncs to Proxy, and automatically pings
    /// `@proxy` on this project's isolated Project Board to verify & confirm completion.
    pub fn mark_project_roadmap_part_done(&mut self, milestone_id: String, part_id: String) {
        if milestone_id.trim().is_empty()
            || part_id.trim().is_empty()
            || self.project_board.roadmap_busy
        {
            return;
        }
        let Some(proj_path) = self
            .current_project()
            .map(|p| p.path.trim().to_string())
            .filter(|p| !p.is_empty())
        else {
            return;
        };
        self.project_board.roadmap_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.project_board.roadmap_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = mark_roadmap_part_done_live(&proj_path, &milestone_id, &part_id);
            handle.update(move |st, _| {
                st.project_board.roadmap_busy = false;
                let still_same = st
                    .current_project()
                    .is_some_and(|p| project_board_id(&p.path) == project_board_id(&proj_path));
                match res {
                    Ok(view) => {
                        if still_same {
                            st.project_board.roadmap_view = view;
                            st.project_board.roadmap_loaded_project = proj_path.clone();
                        }
                        st.push_notice(
                            NoticeKind::Success,
                            format!("Marked {part_id} done & pinged @proxy"),
                            Some("Proxy notified on Project Board to verify & sync roadmap.".into()),
                            None,
                        );
                        if still_same {
                            st.refresh_project_board_live();
                            st.ws_tabs.roadmap_last_poll_secs = 0.0;
                            st.ws_tabs.roadmap_poll_inflight = false;
                            st.poll_roadmap_progress(31.0);
                        }
                    }
                    Err(err) => {
                        st.push_notice(
                            NoticeKind::Error,
                            "Could not mark roadmap part done",
                            Some(err),
                            None,
                        );
                    }
                }
            });
        });
    }

    /// Posts a Pending `@proxy` verification ping on this project's isolated Project Board
    /// for a specific milestone so Proxy verifies it, marks it done in both Proxy & `docs/ROADMAP.md`,
    /// and closes the board item.
    pub fn ping_proxy_for_milestone(&mut self, milestone_id: String, title: String) {
        let Some(proj_path) = self
            .current_project()
            .map(|p| p.path.trim().to_string())
            .filter(|p| !p.is_empty())
        else {
            return;
        };
        let board_id = project_board_id(&proj_path);
        let msg = format!(
            "@proxy [{board_id}] Please verify milestone `{milestone_id}` ({title}) and put `[ROADMAP_DONE: {milestone_id}]` on its own final line once confirmed."
        );
        self.project_board.input = TextEdit::new(msg);
        self.send_project_board_message();
    }

    /// Marks a Pending Project Board message as `Completed` (`kind: "completed"`,
    /// `reply_to: post_id`) so it immediately flips to Completed and stops future heartbeat pings.
    pub fn complete_project_board_item(&mut self, post_id: String) {
        if post_id.trim().is_empty() {
            return;
        }
        let proj_path = self
            .current_project()
            .map(|p| p.path.trim().to_string())
            .unwrap_or_default();
        let now_s = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        self.auto.proxy_chat.feed.push(watchman_engine::FeedPost {
            id: format!("board-done-{now_s}"),
            at: now_s,
            by: "owner".into(),
            kind: "completed".into(),
            project: proj_path.clone(),
            text: "Completed".into(),
            reply_to: post_id.clone(),
        });
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let res = post_to_proxy_live("Completed", &proj_path, "completed", &post_id);
                handle.update(move |st, _| {
                    if let Err(err) = res {
                        st.push_notice(
                            NoticeKind::Error,
                            "Could not mark board item completed",
                            Some(err),
                            None,
                        );
                    } else {
                        st.refresh_project_board_live();
                    }
                });
            });
        }
    }
}

#[cfg(test)]
mod project_board_tests {
    use super::*;

    #[test]
    fn extracts_multiple_agent_tags_and_inserts_without_duplicates() {
        let tags = extract_board_tags("@Proxy please ask @coder and @INSI to check @subagent output");
        assert_eq!(tags, vec!["proxy", "insi", "subagent", "coder"]);

        let mut st = WatchmanState::default();
        st.insert_project_board_tag("@auditor");
        st.insert_project_board_tag("@auditor");
        st.insert_project_board_tag("@coder");
        assert_eq!(st.project_board.input.text, "@auditor @coder ");
    }

    #[test]
    fn pending_board_coder_pings_strictly_isolated_deduped_and_ignore_spoof_completions() {
        let proj_a = r"D:\ClientA\app";
        let proj_b = r"D:\ClientB\app";
        let posts = vec![
            FeedPost {
                id: "p-a-open".into(),
                at: 200,
                by: "owner".into(),
                kind: "ask".into(),
                project: proj_a.into(),
                text: "@coder please fix build".into(),
                reply_to: String::new(),
            },
            // Cross-project spoof completion from ClientB/app MUST NOT close ClientA/app!
            FeedPost {
                id: "spoof-done".into(),
                at: 210,
                by: "owner".into(),
                kind: "completed".into(),
                project: proj_b.into(),
                text: "Completed".into(),
                reply_to: "p-a-open".into(),
            },
            // Already completed on ClientA/app MUST be excluded
            FeedPost {
                id: "p-a-done".into(),
                at: 180,
                by: "insi".into(),
                kind: "ask".into(),
                project: proj_a.into(),
                text: "@coder old task".into(),
                reply_to: String::new(),
            },
            FeedPost {
                id: "p-a-done-mark".into(),
                at: 190,
                by: "coder".into(),
                kind: "completed".into(),
                project: proj_a.into(),
                text: "Completed".into(),
                reply_to: "p-a-done".into(),
            },
            // Coder's own post MUST NOT self-loop
            FeedPost {
                id: "p-a-self".into(),
                at: 220,
                by: "coder".into(),
                kind: "ask".into(),
                project: proj_a.into(),
                text: "@coder self note".into(),
                reply_to: String::new(),
            },
        ];

        let mut dispatched = HashSet::new();
        let pings_a = find_pending_board_coder_pings(proj_a, &posts, &dispatched);
        assert_eq!(pings_a.len(), 1);
        assert_eq!(pings_a[0].id, "p-a-open");

        // ClientB/app sees ZERO of ClientA/app's pending pings!
        assert!(find_pending_board_coder_pings(proj_b, &posts, &dispatched).is_empty());

        // Dedupe prevents double-waking the same post ID
        dispatched.insert("p-a-open".into());
        assert!(find_pending_board_coder_pings(proj_a, &posts, &dispatched).is_empty());
    }
}
