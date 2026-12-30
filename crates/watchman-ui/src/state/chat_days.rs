//! Persistent UMA Chat Day Tabs (`chatDays.ts` + `chatTabs.ts` 1:1):
//! - Calendar day bucketing (`TODAY`, `YESTERDAY`, `PREVIOUS 7 DAYS`, `PREVIOUS 30 DAYS`, `EARLIER`)
//! - Atomic disk persistence (`chat-threads.json`) so Yesterday & older day chats never vanish on restart
//! - Separate `open_chat_tabs` vs sidebar history so clicking `×` on ANY top-bar day tab closes
//!   the tab WITHOUT deleting the conversation from sidebar history.

#![forbid(unsafe_code)]

use super::{ChatMessage, ChatSidePane, ChatThread, WatchmanState};

/// Computes signed calendar days elapsed from `day_key` (`YYYY-MM-DD`) to `today_key` (`YYYY-MM-DD`).
/// Topic: chat day tabs
fn calendar_days_between(day_key: &str, today_key: &str) -> Option<i64> {
    let parse_ymd = |s: &str| -> Option<i64> {
        let mut it = s.trim().split('-');
        let y: i64 = it.next()?.parse().ok()?;
        let m: i64 = it.next()?.parse().ok()?;
        let d: i64 = it.next()?.parse().ok()?;
        if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
            return None;
        }
        let y_adj = y - if m <= 2 { 1 } else { 0 };
        let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
        let yoe = y_adj - era * 400;
        let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        Some(era * 146_097 + doe - 719_468)
    };
    Some(parse_ymd(today_key)? - parse_ymd(day_key)?)
}

/// Classifies a Chat thread's `day_key` relative to `today_key` (1:1 `chatDays.ts` date buckets)
/// so Today, Yesterday, Previous 7 days, Previous 30 days, and Earlier stay neatly separated.
/// Topic: chat day tabs
pub(crate) fn chat_day_bucket(day_key: &str, today_key: &str) -> &'static str {
    if day_key.trim().is_empty() || day_key == today_key {
        return "TODAY";
    }
    match calendar_days_between(day_key, today_key) {
        Some(d) if d <= 0 => "TODAY",
        Some(1) => "YESTERDAY",
        Some(2..=6) => "PREVIOUS 7 DAYS",
        Some(7..=29) => "PREVIOUS 30 DAYS",
        _ => "EARLIER",
    }
}

/// Computes the canonical title for a daily UMA thread relative to `today_key` so past days never
/// stay mislabeled `"Today · <old-date>"` after midnight rollover.
/// Topic: chat day tabs
pub(crate) fn daily_thread_display_title(day_key: &str, today_key: &str) -> String {
    match calendar_days_between(day_key, today_key) {
        Some(d) if d <= 0 => format!("Today · {day_key}"),
        Some(1) => format!("Yesterday · {day_key}"),
        _ => format!("Day · {day_key}"),
    }
}

/// Persisted message record inside `chat-threads.json`.
/// Topic: chat day tabs
#[derive(serde::Serialize, serde::Deserialize)]
struct SavedChatMsg {
    id: u64,
    from_user: bool,
    author: String,
    timestamp: String,
    created_at_unix: i64,
    markdown: String,
    #[serde(default)]
    ai_trace: Option<String>,
}

/// Persisted conversation thread inside `chat-threads.json`.
/// Topic: chat day tabs
#[derive(serde::Serialize, serde::Deserialize)]
struct SavedChatThread {
    id: String,
    title: String,
    subtitle: String,
    workspace_id: String,
    day_key: String,
    is_daily: bool,
    updated_at_unix: i64,
    messages: Vec<SavedChatMsg>,
}

/// Top-level JSON container persisted for UMA Chat threads and open top-bar tab IDs.
/// Topic: chat day tabs
#[derive(serde::Serialize, serde::Deserialize, Default)]
struct SavedChatStore {
    #[serde(default)]
    threads: Vec<SavedChatThread>,
    #[serde(default)]
    open_tabs: Vec<String>,
}

/// Returns the local JSON path storing persisted UMA Chat threads and open tab IDs.
/// Topic: chat day tabs
fn local_chat_store_path() -> Option<std::path::PathBuf> {
    let base = std::env::var_os("APPDATA")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".config")))?;
    Some(base.join("ai.incord.watchman").join("chat-threads.json"))
}

impl WatchmanState {
    /// Persists all UMA Chat threads (Today, Yesterday, older days, and custom chats) plus open
    /// top-bar tab IDs atomically to disk so old days are never lost across restarts.
    /// Topic: chat day tabs
    pub fn persist_local_chat_threads(&self) {
        if cfg!(test) || self.app_handle.is_none() {
            return;
        }
        let Some(path) = local_chat_store_path() else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let store = SavedChatStore {
            threads: self
                .chat_threads
                .iter()
                .map(|t| SavedChatThread {
                    id: t.id.clone(),
                    title: t.title.clone(),
                    subtitle: t.subtitle.clone(),
                    workspace_id: t.workspace_id.clone(),
                    day_key: t.day_key.clone(),
                    is_daily: t.is_daily,
                    updated_at_unix: t.updated_at_unix,
                    messages: t
                        .messages
                        .iter()
                        .map(|m| SavedChatMsg {
                            id: m.id,
                            from_user: m.from_user,
                            author: m.author.clone(),
                            timestamp: m.timestamp.clone(),
                            created_at_unix: m.created_at_unix,
                            markdown: m.markdown.clone(),
                            ai_trace: m.ai_trace.clone(),
                        })
                        .collect(),
                })
                .collect(),
            open_tabs: self.uma.open_chat_tabs.clone(),
        };
        if let Ok(json) = serde_json::to_string_pretty(&store) {
            let tmp = path.with_extension("json.tmp");
            if std::fs::write(&tmp, json).is_ok() && std::fs::rename(&tmp, &path).is_err() {
                let _ = std::fs::remove_file(&path);
                let _ = std::fs::rename(&tmp, &path);
            }
        }
    }

    /// Hydrates persisted UMA Chat threads (preserving Yesterday and all older days) on startup
    /// and ensures today's daily tab is present and open in `open_chat_tabs`.
    /// Topic: chat day tabs
    pub fn hydrate_saved_chat_threads(&mut self) {
        if !cfg!(test)
            && let Some(path) = local_chat_store_path()
            && let Ok(raw) = std::fs::read_to_string(&path)
            && let Ok(store) = serde_json::from_str::<SavedChatStore>(&raw)
        {
            let (today, _) = watchman_engine::current_date_and_slot();
            for st in store.threads {
                if self.chat_threads.iter().any(|t| t.id == st.id) {
                    continue;
                }
                let title = if st.is_daily {
                    daily_thread_display_title(&st.day_key, &today)
                } else {
                    st.title
                };
                self.chat_threads.push(ChatThread {
                    id: st.id,
                    title,
                    subtitle: st.subtitle,
                    workspace_id: st.workspace_id,
                    day_key: st.day_key,
                    is_daily: st.is_daily,
                    updated_at_unix: st.updated_at_unix,
                    messages: st
                        .messages
                        .into_iter()
                        .map(|m| ChatMessage {
                            id: m.id,
                            from_user: m.from_user,
                            author: m.author,
                            timestamp: m.timestamp,
                            created_at_unix: m.created_at_unix,
                            markdown: m.markdown,
                            attachments: Vec::new(),
                            ai_trace: m.ai_trace,
                            visual_cards: Vec::new(),
                        })
                        .collect(),
                });
            }
            for tid in store.open_tabs {
                if self.chat_threads.iter().any(|t| t.id == tid)
                    && !self.uma.open_chat_tabs.contains(&tid)
                {
                    self.uma.open_chat_tabs.push(tid);
                }
            }
        }
        let today_idx = self.ensure_today_uma_chat();
        if self.uma.open_chat_tabs.is_empty()
            && let Some(th) = self.chat_threads.get(today_idx)
        {
            self.uma.open_chat_tabs.push(th.id.clone());
        }
    }

    /// Selects a chat thread by index, ensures it is open in the top-bar tab strip, and closes
    /// any Browser/Notes/Terminal side pane so the conversation displays immediately.
    /// Topic: chat day tabs
    pub fn open_chat_thread_tab(&mut self, idx: usize) {
        let Some(tid) = self.chat_threads.get(idx).map(|t| t.id.clone()) else {
            return;
        };
        self.uma.side_pane = ChatSidePane::None;
        self.uma.renaming_thread_id = None;
        self.active_chat = idx;
        if !self.uma.open_chat_tabs.contains(&tid) {
            self.uma.open_chat_tabs.push(tid);
        }
        self.persist_local_chat_threads();
    }

    /// Closes a chat tab from the top bar WITHOUT deleting the thread or its messages from the
    /// sidebar history (1:1 `chatTabs.ts::closeTab`), so Today/Yesterday/old days can be opened
    /// and closed freely anytime.
    /// Topic: chat day tabs
    pub fn close_chat_thread_tab(&mut self, thread_id: &str) {
        let Some(pos) = self.uma.open_chat_tabs.iter().position(|id| id == thread_id) else {
            return;
        };
        let was_active = self
            .chat_threads
            .get(self.active_chat)
            .is_some_and(|t| t.id == thread_id)
            && self.uma.side_pane == ChatSidePane::None;
        self.uma.open_chat_tabs.remove(pos);
        if self.uma.open_chat_tabs.is_empty() {
            if let Some(pane) = self.uma.chat_top_tabs.first().cloned() {
                self.uma.side_pane = pane;
            } else {
                let today_idx = self.ensure_today_uma_chat();
                self.active_chat = today_idx;
            }
        } else if was_active {
            let next_pos = pos.min(self.uma.open_chat_tabs.len() - 1);
            let next_id = self.uma.open_chat_tabs[next_pos].clone();
            if let Some(ci) = self.chat_threads.iter().position(|t| t.id == next_id) {
                self.active_chat = ci;
            }
        }
        self.persist_local_chat_threads();
    }
}

#[cfg(test)]
mod tests {
    use super::{chat_day_bucket, daily_thread_display_title};
    use crate::state::{ChatThread, WatchmanState};

    /// Verifies calendar bucketing, rollover titles, and non-destructive chat tab open/close.
    /// Topic: tests
    #[test]
    fn chat_days_bucketing_titles_and_tab_lifecycle_work() {
        assert_eq!(chat_day_bucket("2026-12-30", "2026-12-30"), "TODAY");
        assert_eq!(chat_day_bucket("2026-12-29", "2026-12-30"), "YESTERDAY");
        assert_eq!(chat_day_bucket("2026-12-25", "2026-12-30"), "PREVIOUS 7 DAYS");
        assert_eq!(chat_day_bucket("2026-12-10", "2026-12-30"), "PREVIOUS 30 DAYS");
        assert_eq!(chat_day_bucket("2026-11-01", "2026-12-30"), "EARLIER");

        assert_eq!(daily_thread_display_title("2026-12-30", "2026-12-30"), "Today · 2026-12-30");
        assert_eq!(
            daily_thread_display_title("2026-12-29", "2026-12-30"),
            "Yesterday · 2026-12-29"
        );
        assert_eq!(daily_thread_display_title("2026-12-20", "2026-12-30"), "Day · 2026-12-20");

        // Initialize WatchmanState with struct-update syntax to satisfy clippy field_reassign_with_default.
        let mut st = WatchmanState {
            chat_threads: vec![
                ChatThread {
                    id: "daily-2026-12-30".into(),
                    title: "Today · 2026-12-30".into(),
                    subtitle: "UMA".into(),
                    workspace_id: "personal".into(),
                    day_key: "2026-12-30".into(),
                    is_daily: true,
                    updated_at_unix: 200,
                    messages: Vec::new(),
                },
                ChatThread {
                    id: "daily-2026-12-29".into(),
                    title: "Yesterday · 2026-12-29".into(),
                    subtitle: "UMA".into(),
                    workspace_id: "personal".into(),
                    day_key: "2026-12-29".into(),
                    is_daily: true,
                    updated_at_unix: 100,
                    messages: Vec::new(),
                },
            ],
            ..WatchmanState::default()
        };
        st.open_chat_thread_tab(0);
        st.open_chat_thread_tab(1);
        assert_eq!(st.uma.open_chat_tabs, vec!["daily-2026-12-30", "daily-2026-12-29"]);
        st.close_chat_thread_tab("daily-2026-12-29");
        assert_eq!(st.uma.open_chat_tabs, vec!["daily-2026-12-30"]);
        assert_eq!(st.chat_threads.len(), 2, "closing tab must preserve sidebar history");
    }
}
