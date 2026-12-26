//! Terminal Dock & Top-Bar / Side-by-Side terminal session state.
//! Backed by `watchman-term` (`alacritty_terminal 0.26` ConPTY/PTY + dirty-row `rune::grid()`).

#![forbid(unsafe_code)]

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use rune::{TextEdit, Tx};
use watchman_kit::NoticeKind;
use watchman_term::{
    LinkKind, Program, SavedTerminalTab, SearchMatch, TermSession, TerminalAgentInfo,
    TerminalLayout, WakeCallback, agents, history,
};

use super::{Page, SettingsSection, WatchmanState, WorkspaceTabEntry, WorkspaceViewer};

/// Typed Rune in-app drag payload for reordering tabs inside the terminal dock strip.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DockTermTabDrag {
    pub term_id: String,
}

/// Active right-click context menu for a dock tab or terminal canvas.
#[derive(Clone, Debug)]
pub enum TerminalContextMenu {
    Tab {
        term_id: String,
        x: f32,
        y: f32,
    },
    Surface {
        term_id: String,
        x: f32,
        y: f32,
        has_selection: bool,
    },
}

/// Dock placement matching `D:\Projects\watchman\src\features\projects\model\projectTerminal.ts`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TerminalDockSide {
    Top,
    #[default]
    Bottom,
    Left,
    Right,
}

impl TerminalDockSide {
    pub fn is_vertical(self) -> bool {
        matches!(self, Self::Top | Self::Bottom)
    }

    pub fn default_size(self) -> f32 {
        match self {
            Self::Top | Self::Bottom => 240.0,
            Self::Left | Self::Right => 380.0,
        }
    }

    pub fn clamp_size(self, size: f32, viewport_w: f32, viewport_h: f32) -> f32 {
        let (min, span) = if self.is_vertical() {
            (110.0, viewport_h.max(320.0))
        } else {
            (220.0, viewport_w.max(480.0))
        };
        let max = (span * 0.72).max(min);
        if !size.is_finite() {
            return self.default_size();
        }
        size.clamp(min, max)
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Bottom => "Dock Bottom",
            Self::Top => "Dock Top",
            Self::Left => "Dock Left",
            Self::Right => "Dock Right",
        }
    }
}

/// Tracks where to redirect once an in-app Antigravity `/login` Top-Bar tab finishes authenticating.
#[derive(Clone)]
pub struct AntigravityLoginRedirect {
    pub term_id: String,
    pub account_id: String,
    pub label: String,
    pub return_to_providers: bool,
    pub return_tab_id: Option<String>,
    pub cancel: Arc<AtomicBool>,
}

/// Formats clean, concise terminal tab names (project name + AI name — never raw executable paths).
pub fn clean_agent_label(agent_id: &str) -> String {
    if let Some(a) = agents::find(agent_id) {
        return a.label.to_string();
    }
    let norm = WatchmanState::normalize_provider_id(agent_id);
    watchman_engine::harness_title(&norm).to_string()
}

pub fn clean_dock_title(
    project_name: Option<&str>,
    agent_id: Option<&str>,
    custom_label: Option<&str>,
) -> String {
    if let Some(lbl) = custom_label.filter(|s| !s.trim().is_empty()) {
        return lbl.trim().to_string();
    }
    let proj = project_name
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match (agent_id.map(clean_agent_label), proj) {
        (Some(ai), Some(p)) => format!("{ai} · {p}"),
        (Some(ai), None) => ai,
        (None, Some(p)) => p.to_string(),
        (None, None) => "Terminal".to_string(),
    }
}

/// One live terminal session (lives once here; rendered either inside the dock,
/// inside a standalone Top-Bar tab, or side-by-side beside a session).
pub struct TerminalTabEntry {
    pub id: String,
    pub title: String,
    pub project_name: Option<String>,
    pub custom_meta: Option<String>,
    pub cwd: Option<PathBuf>,
    pub agent_id: Option<String>,
    /// True while listed in the dock tab strip; false when promoted to Top Bar or split pane.
    pub docked: bool,
    pub session: Option<Arc<Mutex<TermSession>>>,
    pub error: Option<String>,
    pub running: bool,
    pub exit_code: Option<i32>,
}

impl TerminalTabEntry {
    /// Clean two-line tab copy matching session tabs (`headline` = AI/project name, `meta` = project/subtitle).
    pub fn tab_copy(&self) -> (String, Option<String>) {
        if let Some(ref meta) = self.custom_meta {
            return (self.title.clone(), Some(meta.clone()));
        }
        let proj = self.project_name.as_deref().filter(|s| !s.trim().is_empty());
        match (self.agent_id.as_deref(), proj) {
            (Some(aid), Some(p)) => (clean_agent_label(aid), Some(p.to_string())),
            (Some(aid), None) => (clean_agent_label(aid), None),
            (None, Some(p)) => (p.to_string(), None),
            (None, None) => (self.title.clone(), None),
        }
    }

    pub fn refresh_meta(&mut self) {
        if let Some(ref s) = self.session
            && let Ok(guard) = s.lock()
        {
            self.running = guard.is_running();
            self.exit_code = guard.exit_code();
            // Keep clean project/AI label (never show raw `C:\Windows\System32\...\powershell.EXE`).
            let fallback = clean_dock_title(
                self.project_name.as_deref(),
                self.agent_id.as_deref(),
                self.custom_meta.as_ref().map(|_| self.title.as_str()),
            );
            if self.custom_meta.is_some() {
                return;
            }
            let raw = guard.title();
            let lower = raw.to_ascii_lowercase();
            let is_shell_noise = raw.trim().is_empty()
                || raw == guard.default_label
                || lower.contains("powershell")
                || lower == "pwsh"
                || lower == "cmd"
                || lower == "cmd.exe"
                || lower == "bash"
                || lower == "zsh"
                || lower == "sh";
            if is_shell_noise {
                self.title = fallback;
            } else {
                self.title = watchman_term::sanitize_title(&raw, &fallback);
            }
        }
    }
}

pub struct TerminalDockState {
    pub side: TerminalDockSide,
    pub size: f32,
    pub focused: bool,
    pub focus_id: Option<String>,
    pub side_menu_open: bool,
    pub agent_menu_open: bool,
    pub tabs: Vec<TerminalTabEntry>,
    pub active_tab_id: Option<String>,
    pub dock_split_id: Option<String>,
    pub dock_split_ratio: f32,
    pub agents_catalog: Vec<TerminalAgentInfo>,
    pub agents_loaded: bool,
    pub next_seq: u64,
    pub persist_history: bool,
    pub spawn_enabled: bool,
    pub cell_w: f32,
    pub cell_h: f32,
    pub font_size: f32,
    pub pending_clipboard_copy: Option<String>,
    pub login_redirect: Option<AntigravityLoginRedirect>,
    pub search_open: bool,
    pub search_term_id: Option<String>,
    pub search_query: TextEdit,
    pub search_last_query: String,
    pub search_matches: Vec<SearchMatch>,
    pub search_index: usize,
    pub context_menu: Option<TerminalContextMenu>,
}

impl Default for TerminalDockState {
    fn default() -> Self {
        Self {
            side: TerminalDockSide::Bottom,
            size: TerminalDockSide::Bottom.default_size(),
            focused: false,
            focus_id: None,
            side_menu_open: false,
            agent_menu_open: false,
            tabs: Vec::new(),
            active_tab_id: None,
            dock_split_id: None,
            dock_split_ratio: 0.5,
            agents_catalog: Vec::new(),
            agents_loaded: false,
            next_seq: 1,
            persist_history: true,
            spawn_enabled: true,
            cell_w: 7.6,
            cell_h: 17.5,
            font_size: 12.5,
            pending_clipboard_copy: None,
            login_redirect: None,
            search_open: false,
            search_term_id: None,
            search_query: TextEdit::default(),
            search_last_query: String::new(),
            search_matches: Vec::new(),
            search_index: 0,
            context_menu: None,
        }
    }
}

impl TerminalDockState {
    pub fn docked_tabs(&self) -> impl Iterator<Item = &TerminalTabEntry> {
        self.tabs.iter().filter(|t| t.docked)
    }

    pub fn docked_count(&self) -> usize {
        self.tabs.iter().filter(|t| t.docked).count()
    }

    pub fn active_dock_tab(&self) -> Option<&TerminalTabEntry> {
        if let Some(ref id) = self.active_tab_id
            && let Some(t) = self.tabs.iter().find(|t| t.docked && &t.id == id)
        {
            return Some(t);
        }
        self.tabs.iter().find(|t| t.docked)
    }

    pub fn find(&self, id: &str) -> Option<&TerminalTabEntry> {
        self.tabs.iter().find(|t| t.id == id)
    }

    pub fn find_mut(&mut self, id: &str) -> Option<&mut TerminalTabEntry> {
        self.tabs.iter_mut().find(|t| t.id == id)
    }

    pub fn sync_from_sessions(&mut self) {
        for tab in &mut self.tabs {
            tab.refresh_meta();
            if let Some(ref s) = tab.session
                && let Ok(guard) = s.lock()
                && let Some(copy) = guard.take_pending_clipboard_copy()
            {
                self.pending_clipboard_copy = Some(copy);
            }
        }
    }

    pub fn close_popovers(&mut self) {
        self.side_menu_open = false;
        self.agent_menu_open = false;
        self.context_menu = None;
    }

    pub fn side_to_str(side: TerminalDockSide) -> &'static str {
        match side {
            TerminalDockSide::Top => "top",
            TerminalDockSide::Bottom => "bottom",
            TerminalDockSide::Left => "left",
            TerminalDockSide::Right => "right",
        }
    }

    pub fn side_from_str(s: &str) -> TerminalDockSide {
        match s {
            "top" => TerminalDockSide::Top,
            "left" => TerminalDockSide::Left,
            "right" => TerminalDockSide::Right,
            _ => TerminalDockSide::Bottom,
        }
    }
}

impl WatchmanState {
    fn terminal_wake_callback(&self) -> WakeCallback {
        if let Some(handle) = self.app_handle.clone() {
            Arc::new(move || {
                handle.update_if(|s, _| {
                    s.term.sync_from_sessions();
                    true
                });
            })
        } else {
            Arc::new(|| {})
        }
    }

    fn terminal_default_cwd_and_name(&self) -> (Option<PathBuf>, Option<String>) {
        if let Some(p) = self.current_project() {
            let path = PathBuf::from(&p.path);
            let name = self.project_display_name(p);
            let cwd = path
                .is_dir()
                .then_some(path)
                .or_else(|| std::env::current_dir().ok());
            return (cwd, Some(name));
        }
        let cwd = std::env::current_dir().ok();
        let name = cwd
            .as_ref()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            .map(String::from);
        (cwd, name)
    }

    pub fn toggle_terminal_dock(&mut self) {
        if self.terminal_dock_open {
            self.terminal_dock_open = false;
            self.term.focused = false;
            self.term.close_popovers();
        } else {
            self.terminal_dock_open = true;
            self.term.focused = true;
            if self.term.docked_count() == 0 {
                self.spawn_terminal_shell();
            } else if self.term.active_dock_tab().is_none() {
                let next = self.term.tabs.iter().find(|t| t.docked).map(|t| t.id.clone());
                self.term.active_tab_id = next;
            }
            self.term.focus_id = self.term.active_tab_id.clone();
        }
        self.save_terminal_layout();
    }

    pub fn hide_terminal_dock(&mut self) {
        self.terminal_dock_open = false;
        self.term.focused = false;
        self.term.close_popovers();
        self.save_terminal_layout();
    }

    pub fn set_terminal_dock_side(&mut self, side: TerminalDockSide) {
        if self.term.side != side {
            self.term.side = side;
            self.term.size = side.default_size();
        }
        self.term.side_menu_open = false;
        self.save_terminal_layout();
    }

    pub fn toggle_terminal_agent_menu(&mut self) {
        self.term.side_menu_open = false;
        self.term.agent_menu_open = !self.term.agent_menu_open;
        if self.term.agent_menu_open && !self.term.agents_loaded {
            self.term.agents_catalog = agents::list_agents();
            self.term.agents_loaded = true;
        }
    }

    pub fn spawn_terminal_shell(&mut self) {
        self.spawn_terminal_program(Program::default_shell(), None, true, None, None);
    }

    /// Spawns a second docked shell right beside the active dock terminal (`GAP-P2-03`).
    pub fn split_terminal_dock_pane(&mut self) {
        let prev_active = self.term.active_dock_tab().map(|t| t.id.clone());
        let new_id =
            self.spawn_terminal_program(Program::default_shell(), None, true, None, None);
        if let Some(prev) = prev_active
            && prev != new_id
            && self.term.tabs.iter().any(|t| t.docked && t.id == prev)
        {
            self.term.active_tab_id = Some(prev);
            self.term.dock_split_id = Some(new_id.clone());
            self.term.focus_id = Some(new_id);
            self.term.focused = true;
        }
    }

    pub fn close_terminal_dock_split(&mut self) {
        self.term.dock_split_id = None;
        if let Some(active) = self.term.active_tab_id.clone() {
            self.term.focus_id = Some(active);
        }
    }

    /// Always opens a fresh shell terminal directly as a standalone Top-Bar tab (top bar icon behavior).
    pub fn open_terminal_in_top_bar(&mut self) -> String {
        let id = self.spawn_terminal_program(Program::default_shell(), None, false, None, None);
        self.push_terminal_top_bar_tab(&id);
        id
    }

    /// Opens a Top-Bar terminal tab in `cwd` (when provided) and executes `command` inside it.
    pub fn run_command_in_top_bar_terminal(
        &mut self,
        cwd: Option<String>,
        title: String,
        command: String,
    ) -> String {
        let id = self.spawn_terminal_program(
            Program::default_shell(),
            None,
            false,
            Some(title),
            cwd.clone(),
        );
        self.push_terminal_top_bar_tab(&id);
        if let Some(tab) = self.term.find(&id)
            && let Some(ref sess) = tab.session
            && let Ok(guard) = sess.lock()
        {
            let full_cmd = if let Some(dir) = cwd.filter(|d| !d.trim().is_empty()) {
                if cfg!(windows) {
                    format!("Set-Location -LiteralPath '{}'; {}\r", dir.replace('\'', "''"), command)
                } else {
                    format!("cd '{}' && {}\n", dir.replace('\'', "'\\''"), command)
                }
            } else if cfg!(windows) {
                format!("{command}\r")
            } else {
                format!("{command}\n")
            };
            guard.write_bytes(full_cmd.into_bytes());
        }
        id
    }

    pub fn spawn_terminal_agent(&mut self, agent_id: &str) {
        self.term.agent_menu_open = false;
        match agents::launch(agent_id) {
            Ok(program) => {
                self.spawn_terminal_program(program, Some(agent_id.to_string()), true, None, None);
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Warning,
                    "Agent CLI unavailable",
                    Some(err),
                    Some("terminal"),
                );
            }
        }
    }

    /// Opens Antigravity (`agy`) `/login` directly inside Watchman's Top Bar tab with isolated
    /// multi-account env vars and registers where to redirect after login completes.
    pub fn open_antigravity_login_tab(
        &mut self,
        account_id: &str,
        label: &str,
        return_to_providers: bool,
    ) -> Result<(String, Arc<AtomicBool>), String> {
        let program = if self.term.spawn_enabled {
            let (bin, env_overrides) = watchman_engine::prepare_antigravity_login(account_id)?;
            Program::from_binary_with_env(&bin, &[], env_overrides, "Antigravity")?
        } else {
            Program::default_shell()
        };

        // If a previous Antigravity login tab is still pending, cancel its watcher cleanly.
        if let Some(prev) = self.term.login_redirect.take() {
            prev.cancel.store(true, Ordering::Release);
            self.close_terminal_tab(&prev.term_id);
        }

        let return_tab_id = (!return_to_providers).then(|| self.ws_tabs.active_tab_id.clone());
        let term_id = self.spawn_terminal_program(
            program,
            Some("antigravity".to_string()),
            false,
            Some("Antigravity".to_string()),
            Some(format!("{label} · Sign in")),
        );
        self.push_terminal_top_bar_tab(&term_id);
        let cancel = Arc::new(AtomicBool::new(false));
        self.term.login_redirect = Some(AntigravityLoginRedirect {
            term_id: term_id.clone(),
            account_id: account_id.to_string(),
            label: label.to_string(),
            return_to_providers,
            return_tab_id,
            cancel: Arc::clone(&cancel),
        });
        Ok((term_id, cancel))
    }

    /// Closes the Antigravity login tab and redirects back to Providers (or the previous tab).
    pub fn complete_antigravity_login_redirect(&mut self, term_id: &str) {
        let redirect = self
            .term
            .login_redirect
            .as_ref()
            .is_some_and(|r| r.term_id == term_id)
            .then(|| self.term.login_redirect.take())
            .flatten();

        let Some(r) = redirect else {
            return;
        };
        r.cancel.store(true, Ordering::Release);

        // Remove the standalone Top-Bar login tab and kill its PTY cleanly.
        if let Some(pos) = self.ws_tabs.tabs.iter().position(|t| t.terminal_id.as_deref() == Some(&r.term_id) && t.session_id.is_none()) {
            self.ws_tabs.tabs.remove(pos);
            self.prune_empty_tab_groups();
        }
        self.close_terminal_tab(&r.term_id);

        if r.return_to_providers {
            self.open_settings(SettingsSection::Providers);
        } else if let Some(prev_tab) = r.return_tab_id
            && self.ws_tabs.tabs.iter().any(|t| t.id == prev_tab)
        {
            self.select_workspace_tab(&prev_tab);
        } else if let Some(first) = self.ws_tabs.tabs.first().map(|t| t.id.clone()) {
            self.select_workspace_tab(&first);
        }
    }

    fn push_terminal_top_bar_tab(&mut self, term_id: &str) {
        let (proj_path, proj_name) = self
            .current_project()
            .map(|p| (p.path.clone(), self.project_display_name(p)))
            .unwrap_or_else(|| (String::new(), "Terminal".into()));

        if let Some(existing) = self
            .ws_tabs
            .tabs
            .iter()
            .find(|t| t.terminal_id.as_deref() == Some(term_id) && t.session_id.is_none())
            .map(|t| t.id.clone())
        {
            self.ws_tabs.active_tab_id = existing;
        } else {
            let tab_id = format!("wtab-{}", self.ws_tabs.next_tab_seq);
            self.ws_tabs.next_tab_seq += 1;
            self.ws_tabs.tabs.push(WorkspaceTabEntry {
                id: tab_id.clone(),
                project_path: proj_path,
                project_name: proj_name,
                session_id: None,
                terminal_id: Some(term_id.to_string()),
                browser_tab_id: None,
                group_id: None,
                editor_files: Vec::new(),
                active_file_id: None,
                split_ratio: 0.5,
            });
            self.ws_tabs.active_tab_id = tab_id;
        }
        self.term.focus_id = Some(term_id.to_string());
        self.term.focused = true;
        self.navigate(Page::Workspace);
    }

    /// Spawns a Watchman PTY terminal tab and injects saved project secrets from the OS vault.
    /// Topic: terminal dock
    pub(crate) fn spawn_terminal_program(
        &mut self,
        mut program: Program,
        agent_id: Option<String>,
        docked: bool,
        custom_label: Option<String>,
        custom_meta: Option<String>,
    ) -> String {
        let id = format!("term-{}", self.term.next_seq);
        self.term.next_seq += 1;
        let (cwd, project_name) = self.terminal_default_cwd_and_name();
        // Inject saved project secrets from Settings › Secrets into Watchman terminal env vars
        // (values live in OS credential vault; agents only ever see key names via `secret.list`).
        if let Some(ref cwd_path) = cwd
            && agent_id.as_deref() != Some("antigravity")
        {
            let secret_env =
                watchman_engine::load_project_secret_env_for_terminal(&cwd_path.to_string_lossy());
            for (k, v) in secret_env {
                if !program.env_overrides.iter().any(|(ek, _)| ek == &k) {
                    program.env_overrides.push((k, v));
                }
            }
        }
        let display_title = clean_dock_title(
            project_name.as_deref(),
            agent_id.as_deref(),
            custom_label.as_deref(),
        );

        let (session, error, running) = if !self.term.spawn_enabled {
            (None, None, false)
        } else {
            let wake = self.terminal_wake_callback();
            let cw = self.term.cell_w.round().max(4.0) as u16;
            let ch = self.term.cell_h.round().max(8.0) as u16;
            match TermSession::spawn(
                id.clone(),
                program,
                cwd.clone(),
                agent_id.clone(),
                96,
                16,
                cw,
                ch,
                wake,
            ) {
                Ok(sess) => {
                    if self.term.persist_history
                        && custom_meta.is_none()
                        && let Ok(Some(saved)) = history::load(&id)
                    {
                        sess.seed_history(&saved);
                    }
                    #[allow(clippy::arc_with_non_send_sync)]
                    let shared_sess = Arc::new(Mutex::new(sess));
                    (Some(shared_sess), None, true)
                }
                Err(e) => {
                    self.push_notice(
                        NoticeKind::Error,
                        "Terminal failed to start",
                        Some(e.clone()),
                        Some("terminal"),
                    );
                    (None, Some(e), false)
                }
            }
        };

        let is_persistent = custom_meta.is_none();
        self.term.tabs.push(TerminalTabEntry {
            id: id.clone(),
            title: display_title,
            project_name,
            custom_meta,
            cwd,
            agent_id,
            docked,
            session,
            error,
            running,
            exit_code: None,
        });
        if docked {
            self.term.active_tab_id = Some(id.clone());
            self.terminal_dock_open = true;
        }
        self.term.focus_id = Some(id.clone());
        self.term.focused = true;
        if is_persistent {
            self.save_terminal_layout();
        }
        id
    }

    pub fn select_terminal_tab(&mut self, id: &str) {
        if self.term.tabs.iter().any(|t| t.docked && t.id == id) {
            if self.term.dock_split_id.as_deref() == Some(id) {
                self.term.dock_split_id = None;
            }
            self.term.active_tab_id = Some(id.to_string());
            self.term.focus_id = Some(id.to_string());
            self.term.focused = true;
        }
    }

    pub fn close_terminal_tab(&mut self, id: &str) {
        if self
            .term
            .login_redirect
            .as_ref()
            .is_some_and(|r| r.term_id == id)
            && let Some(r) = self.term.login_redirect.take()
        {
            r.cancel.store(true, Ordering::Release);
        }

        if let Some(pos) = self.term.tabs.iter().position(|t| t.id == id) {
            let entry = self.term.tabs.remove(pos);
            if let Some(sess) = entry.session
                && let Ok(guard) = sess.lock()
            {
                if self.term.persist_history && entry.custom_meta.is_none() {
                    let text = guard.extract_scrollback(256 * 1024);
                    if !text.is_empty() {
                        let _ = history::save(&entry.id, &text);
                    } else {
                        let _ = history::remove(&entry.id);
                    }
                }
                guard.kill();
            }
        }
        for wt in &mut self.ws_tabs.tabs {
            if wt.terminal_id.as_deref() == Some(id) {
                wt.terminal_id = None;
            }
        }
        if self.term.dock_split_id.as_deref() == Some(id) {
            self.term.dock_split_id = None;
        }
        if self.term.active_tab_id.as_deref() == Some(id) {
            let next = self
                .term
                .tabs
                .iter()
                .find(|t| t.docked && self.term.dock_split_id.as_deref() != Some(t.id.as_str()))
                .or_else(|| self.term.tabs.iter().find(|t| t.docked))
                .map(|t| t.id.clone());
            if next.as_deref() == self.term.dock_split_id.as_deref() {
                self.term.dock_split_id = None;
            }
            self.term.active_tab_id = next;
        }
        if self.term.focus_id.as_deref() == Some(id) {
            self.term.focus_id = self.term.active_tab_id.clone();
        }
        if self.term.docked_count() == 0 {
            self.terminal_dock_open = false;
            self.term.focused = false;
        }
        self.save_terminal_layout();
    }

    pub fn persist_all_terminal_histories(&self) {
        if !self.term.persist_history {
            return;
        }
        let mut keep = Vec::with_capacity(self.term.tabs.len());
        for tab in &self.term.tabs {
            if tab.custom_meta.is_some() {
                continue;
            }
            keep.push(tab.id.clone());
            if let Some(ref s) = tab.session
                && let Ok(guard) = s.lock()
            {
                let txt = guard.extract_scrollback(256 * 1024);
                if !txt.is_empty() {
                    let _ = history::save(&tab.id, &txt);
                }
            }
        }
        let _ = history::retain(&keep);
    }

    /// Promotes a docked terminal into its own standalone Top-Bar Workspace tab (`Open in Top Bar Tab`).
    pub fn promote_terminal_to_top_bar(&mut self, term_id: &str) {
        self.term.side_menu_open = false;
        let Some(entry) = self.term.tabs.iter_mut().find(|t| t.id == term_id) else {
            return;
        };
        entry.docked = false;
        self.push_terminal_top_bar_tab(term_id);

        if self.term.dock_split_id.as_deref() == Some(term_id) {
            self.term.dock_split_id = None;
        }
        if self.term.active_tab_id.as_deref() == Some(term_id) {
            let next = self.term.tabs.iter().find(|t| t.docked).map(|t| t.id.clone());
            if next.as_deref() == self.term.dock_split_id.as_deref() {
                self.term.dock_split_id = None;
            }
            self.term.active_tab_id = next;
        }
        if self.term.docked_count() == 0 {
            self.terminal_dock_open = false;
        }
        self.save_terminal_layout();
    }

    /// Splits a terminal side-by-side beside the active session tab (`Open Beside Session`).
    pub fn open_terminal_beside_session(&mut self, term_id: &str) {
        self.term.side_menu_open = false;
        let Some(entry) = self.term.tabs.iter_mut().find(|t| t.id == term_id) else {
            return;
        };
        entry.docked = false;
        if let Some(tab) = self.active_workspace_tab_mut() {
            tab.terminal_id = Some(term_id.to_string());
        }
        if self.term.dock_split_id.as_deref() == Some(term_id) {
            self.term.dock_split_id = None;
        }
        if self.term.active_tab_id.as_deref() == Some(term_id) {
            let next = self.term.tabs.iter().find(|t| t.docked).map(|t| t.id.clone());
            if next.as_deref() == self.term.dock_split_id.as_deref() {
                self.term.dock_split_id = None;
            }
            self.term.active_tab_id = next;
        }
        if self.term.docked_count() == 0 {
            self.terminal_dock_open = false;
        }
        self.term.focus_id = Some(term_id.to_string());
        self.term.focused = true;
        self.navigate(Page::Workspace);
    }

    /// Re-docks a Top-Bar or split terminal back into the bottom/side dock.
    pub fn redock_terminal(&mut self, term_id: &str) {
        if let Some(entry) = self.term.tabs.iter_mut().find(|t| t.id == term_id) {
            entry.docked = true;
        }
        for wt in &mut self.ws_tabs.tabs {
            if wt.terminal_id.as_deref() == Some(term_id) {
                wt.terminal_id = None;
            }
        }
        self.ws_tabs
            .tabs
            .retain(|t| t.session_id.is_some() || !t.editor_files.is_empty() || t.terminal_id.is_some());
        if self.ws_tabs.tabs.is_empty() {
            self.new_workspace_session_tab();
        } else if !self.ws_tabs.tabs.iter().any(|t| t.id == self.ws_tabs.active_tab_id) {
            self.ws_tabs.active_tab_id = self.ws_tabs.tabs[0].id.clone();
        }
        self.term.active_tab_id = Some(term_id.to_string());
        self.term.focus_id = Some(term_id.to_string());
        self.term.focused = true;
        self.terminal_dock_open = true;
        self.save_terminal_layout();
    }

    pub fn resize_terminal_to_rect(&mut self, term_id: &str, w: f32, h: f32) {
        let pad_x = 16.0;
        let pad_y = 10.0;
        let cw = self.term.cell_w.max(4.0);
        let ch = self.term.cell_h.max(8.0);
        let cols = ((w - pad_x) / cw).floor().clamp(16.0, 400.0) as u16;
        let rows = ((h - pad_y) / ch).floor().clamp(4.0, 200.0) as u16;
        if let Some(tab) = self.term.tabs.iter().find(|t| t.id == term_id)
            && let Some(ref s) = tab.session
            && let Ok(mut guard) = s.lock()
        {
            guard.resize(cols, rows, cw.round() as u16, ch.round() as u16);
        }
    }

    pub fn drain_terminal_clipboard(&mut self, tx: &mut Tx) -> bool {
        let mut changed = false;
        if let Some(text) = self.term.pending_clipboard_copy.take() {
            let _ = watchman_engine::copy_to_clipboard(&text);
            tx.copy(text);
            changed = true;
        }
        if self.term.search_open && self.term.search_query.text != self.term.search_last_query {
            self.refresh_terminal_search();
            changed = true;
        }
        changed
    }

    /// Copies the terminal's active selection (or visible viewport text if nothing is selected)
    /// to both the OS clipboard and Rune's pending clipboard queue.
    pub fn copy_terminal_text(&mut self, term_id: &str) {
        let Some(sess) = self.term.find(term_id).and_then(|e| e.session.clone()) else {
            return;
        };
        let (label, text) = match sess.lock() {
            Ok(g) => {
                if let Some(sel) = g.selection_text().filter(|s| !s.is_empty()) {
                    ("Copied terminal selection", sel)
                } else {
                    ("Copied terminal output", g.visible_text())
                }
            }
            Err(_) => return,
        };
        if text.is_empty() {
            self.push_notice(
                NoticeKind::Info,
                "Nothing to copy",
                Some("Terminal has no text selected or visible yet.".into()),
                Some("terminal"),
            );
            return;
        }
        let _ = watchman_engine::copy_to_clipboard(&text);
        let len = text.chars().count();
        self.term.pending_clipboard_copy = Some(text);
        self.push_notice(
            NoticeKind::Success,
            label,
            Some(format!("{len} chars copied to clipboard.")),
            Some("terminal"),
        );
    }

    pub fn reorder_dock_terminal(&mut self, from_id: &str, to_id: &str) {
        if from_id == to_id {
            return;
        }
        let Some(from_idx) = self.term.tabs.iter().position(|t| t.docked && t.id == from_id) else {
            return;
        };
        let Some(to_idx) = self.term.tabs.iter().position(|t| t.docked && t.id == to_id) else {
            return;
        };
        let tab = self.term.tabs.remove(from_idx);
        let ins = to_idx.min(self.term.tabs.len());
        self.term.tabs.insert(ins, tab);
        self.save_terminal_layout();
    }

    pub fn close_other_dock_terminals(&mut self, keep_id: &str) {
        let to_close: Vec<String> = self
            .term
            .tabs
            .iter()
            .filter(|t| t.docked && t.id != keep_id)
            .map(|t| t.id.clone())
            .collect();
        for id in to_close {
            self.close_terminal_tab(&id);
        }
        self.save_terminal_layout();
    }

    pub fn open_terminal_search(&mut self, term_id: &str) {
        self.term.search_open = true;
        self.term.search_term_id = Some(term_id.to_string());
        self.refresh_terminal_search();
    }

    pub fn close_terminal_search(&mut self) {
        self.term.search_open = false;
        self.term.search_term_id = None;
        self.term.search_matches.clear();
        self.term.search_index = 0;
        self.term.search_last_query.clear();
    }

    pub fn refresh_terminal_search(&mut self) {
        let q = self.term.search_query.text.clone();
        self.term.search_last_query = q.clone();
        let Some(tid) = self.term.search_term_id.clone() else {
            self.term.search_matches.clear();
            self.term.search_index = 0;
            return;
        };
        let matches = self
            .term
            .find(&tid)
            .and_then(|e| e.session.as_ref())
            .and_then(|arc| arc.lock().ok())
            .map(|g| g.search_scrollback(&q))
            .unwrap_or_default();
        let jump_line = matches.last().map(|m| m.abs_line);
        self.term.search_index = matches.len().saturating_sub(1);
        self.term.search_matches = matches;
        if let Some(line) = jump_line
            && let Some(arc) = self.term.find(&tid).and_then(|e| e.session.as_ref())
            && let Ok(g) = arc.lock()
        {
            g.scroll_to_abs_line(line);
        }
    }

    pub fn terminal_search_next(&mut self) {
        if self.term.search_matches.is_empty() {
            return;
        }
        self.term.search_index = (self.term.search_index + 1) % self.term.search_matches.len();
        self.jump_to_current_search_match();
    }

    pub fn terminal_search_prev(&mut self) {
        if self.term.search_matches.is_empty() {
            return;
        }
        let len = self.term.search_matches.len();
        self.term.search_index = (self.term.search_index + len - 1) % len;
        self.jump_to_current_search_match();
    }

    fn jump_to_current_search_match(&self) {
        let Some(m) = self.term.search_matches.get(self.term.search_index) else {
            return;
        };
        if let Some(tid) = self.term.search_term_id.as_deref()
            && let Some(arc) = self.term.find(tid).and_then(|e| e.session.as_ref())
            && let Ok(g) = arc.lock()
        {
            g.scroll_to_abs_line(m.abs_line);
        }
    }

    pub fn clear_terminal(&mut self, term_id: &str) {
        if let Some(arc) = self.term.find(term_id).and_then(|e| e.session.as_ref())
            && let Ok(g) = arc.lock()
        {
            g.clear_screen();
        }
        if self.term.search_term_id.as_deref() == Some(term_id) {
            self.term.search_matches.clear();
            self.term.search_index = 0;
        }
    }

    /// Writes raw bytes directly into a live Watchman PTY terminal tab.
    pub(crate) fn write_terminal_input(&mut self, term_id: &str, bytes: &[u8]) {
        if let Some(arc) = self.term.find(term_id).and_then(|e| e.session.as_ref())
            && let Ok(guard) = arc.lock()
        {
            guard.write_bytes(bytes.to_vec());
        }
    }

    /// Runs a local shell/agent command inside Watchman's built-in Terminal by default
    /// (opens inside Chat's side-pane terminal if on Chat, otherwise in Workspace Terminal).
    pub fn run_local_task_in_watchman_terminal(&mut self, command: &str, cwd: Option<&str>) {
        let cmd = command.trim();
        if cmd.is_empty() {
            return;
        }
        if self.page == Page::Chat {
            self.open_chat_terminal_pane(Some(cmd));
            return;
        }
        let tid = if let Some(existing) = self.term.active_tab_id.clone()
            && self.term.find(&existing).is_some()
        {
            self.terminal_dock_open = true;
            existing
        } else {
            let tid = self.spawn_terminal_program(
                Program::default_shell(),
                None,
                true,
                cwd.map(String::from),
                Some("Agent Task".into()),
            );
            self.terminal_dock_open = true;
            tid
        };
        if let Some(dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
            let escaped = dir.replace('"', "\\\"");
            self.write_terminal_input(&tid, format!("cd \"{escaped}\"\r\n").as_bytes());
        }
        self.write_terminal_input(&tid, format!("{cmd}\r\n").as_bytes());
    }

    /// Opens a `Ctrl+click` terminal hyperlink: HTTP(S) URLs open inside Watchman Browser
    /// (never outside the app), local files open side-by-side.
    pub fn open_terminal_link(&mut self, term_id: &str, link: LinkKind, _tx: &mut Tx) {
        match link {
            LinkKind::Url(url) => {
                self.open_link_in_watchman_browser(url);
            }
            LinkKind::FilePath { path, .. } => {
                let cwd = self
                    .term
                    .find(term_id)
                    .and_then(|e| e.cwd.clone())
                    .or_else(|| self.current_project().map(|p| PathBuf::from(&p.path)));
                let candidate = {
                    let raw = PathBuf::from(&path);
                    if raw.is_absolute() {
                        raw
                    } else if let Some(ref base) = cwd {
                        base.join(raw)
                    } else {
                        raw
                    }
                };
                if !candidate.is_file() {
                    self.push_notice(
                        NoticeKind::Warning,
                        "File not found",
                        Some(path),
                        Some("terminal"),
                    );
                    return;
                }
                let root = candidate
                    .parent()
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let rel = candidate
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or(path);
                match watchman_engine::read_file_text(&root, &rel, 256 * 1024) {
                    Ok(preview) => {
                        self.open_file_in_workspace_split(WorkspaceViewer::File(preview));
                    }
                    Err(err) => {
                        self.push_notice(
                            NoticeKind::Error,
                            "Could not open file",
                            Some(err),
                            Some("terminal"),
                        );
                    }
                }
            }
        }
    }

    /// Persists non-login terminal tab metadata to `~/.incord/watchman/terminal-layout.json`.
    pub fn save_terminal_layout(&self) {
        if !self.term.persist_history {
            return;
        }
        let tabs: Vec<SavedTerminalTab> = self
            .term
            .tabs
            .iter()
            .filter(|t| t.custom_meta.is_none())
            .map(|t| SavedTerminalTab {
                id: t.id.clone(),
                cwd: t.cwd.as_ref().map(|p| p.to_string_lossy().into_owned()),
                agent_id: t.agent_id.clone(),
                docked: t.docked,
            })
            .collect();
        let layout = TerminalLayout {
            open: self.terminal_dock_open,
            side: TerminalDockState::side_to_str(self.term.side).to_string(),
            size: self.term.size,
            active_tab_id: self.term.active_tab_id.clone(),
            next_seq: self.term.next_seq,
            tabs,
        };
        let _ = history::save_layout(&layout);
    }

    /// Restores saved terminal tabs and replays their scrollback histories on app startup.
    pub fn restore_terminal_layout(&mut self) {
        if !self.term.persist_history || !self.term.tabs.is_empty() {
            return;
        }
        let Some(layout) = history::load_layout() else {
            return;
        };
        if layout.tabs.is_empty() {
            return;
        }
        self.term.side = TerminalDockState::side_from_str(&layout.side);
        self.term.size = self.term.side.clamp_size(layout.size, 1360.0, 860.0);
        self.term.next_seq = layout.next_seq.max(self.term.next_seq);

        for saved in layout.tabs.into_iter().take(8) {
            if !history::valid_id(&saved.id) {
                continue;
            }
            let program = match saved.agent_id.as_deref() {
                Some(aid) => match agents::launch(aid) {
                    Ok(p) => p,
                    Err(_) => continue,
                },
                None => Program::default_shell(),
            };
            let cwd = saved.cwd.map(PathBuf::from).filter(|p| p.is_dir());
            let proj_name = cwd
                .as_ref()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
                .map(String::from);
            let title = clean_dock_title(proj_name.as_deref(), saved.agent_id.as_deref(), None);

            let (session, error, running) = if !self.term.spawn_enabled {
                (None, None, false)
            } else {
                let wake = self.terminal_wake_callback();
                let cw = self.term.cell_w.round().max(4.0) as u16;
                let ch = self.term.cell_h.round().max(8.0) as u16;
                match TermSession::spawn(
                    saved.id.clone(),
                    program,
                    cwd.clone(),
                    saved.agent_id.clone(),
                    96,
                    16,
                    cw,
                    ch,
                    wake,
                ) {
                    Ok(sess) => {
                        if let Ok(Some(sb)) = history::load(&saved.id) {
                            sess.seed_history(&sb);
                        }
                        #[allow(clippy::arc_with_non_send_sync)]
                    let shared_sess = Arc::new(Mutex::new(sess));
                    (Some(shared_sess), None, true)
                    }
                    Err(e) => (None, Some(e), false),
                }
            };
            let tid = saved.id.clone();
            self.term.tabs.push(TerminalTabEntry {
                id: tid.clone(),
                title,
                project_name: proj_name,
                custom_meta: None,
                cwd,
                agent_id: saved.agent_id,
                docked: saved.docked,
                session,
                error,
                running,
                exit_code: None,
            });
            if !saved.docked {
                self.push_terminal_top_bar_tab(&tid);
            }
        }

        if let Some(active) = layout.active_tab_id
            && self.term.tabs.iter().any(|t| t.docked && t.id == active)
        {
            self.term.active_tab_id = Some(active);
        } else {
            self.term.active_tab_id = self.term.tabs.iter().find(|t| t.docked).map(|t| t.id.clone());
        }
        self.terminal_dock_open = layout.open && self.term.docked_count() > 0;
    }
}
