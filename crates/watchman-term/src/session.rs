//! Real PTY session backed by `alacritty_terminal::tty::new` (ConPTY on Windows, openpty on Unix)
//! with ~8ms coalesced wakeup notifications, OSC 10/11/12 color replies, scrollback, selection,
//! and clean shutdown.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use alacritty_terminal::event::{Event, EventListener, WindowSize};
use alacritty_terminal::event_loop::{EventLoop, EventLoopSender, Msg};
use alacritty_terminal::grid::{Dimensions, Scroll};
use alacritty_terminal::index::{Column, Line, Point, Side};
use alacritty_terminal::selection::{Selection, SelectionType};
use alacritty_terminal::sync::FairMutex;
use alacritty_terminal::term::test::TermSize;
use alacritty_terminal::term::{Config, Term, TermMode, viewport_to_point};
use alacritty_terminal::tty::{self, Options as PtyOptions, Shell};
use alacritty_terminal::vte::ansi::Rgb;

use crate::agents::Program;
use crate::grid_adapter::{GridAdapter, RenderedGrid, SearchHighlight, TerminalPalette};
use crate::keymap;
use crate::links::{LinkKind, resolve_link_at};

/// One find-in-terminal search hit across scrollback or the live screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SearchMatch {
    pub abs_line: i32,
    pub start_col: u16,
    pub end_col: u16,
}

pub type WakeCallback = Arc<dyn Fn() + Send + Sync + 'static>;

#[derive(Default)]
struct SessionMeta {
    title: Option<String>,
    running: bool,
    exit_code: Option<i32>,
    pending_clipboard_copy: Option<String>,
    bell_count: u64,
    default_fg: Rgb,
    default_bg: Rgb,
    cursor_rgb: Rgb,
    last_window_size: Option<WindowSize>,
}

#[derive(Clone)]
struct Proxy {
    meta: Arc<Mutex<SessionMeta>>,
    sender: Arc<Mutex<Option<EventLoopSender>>>,
    wake_scheduled: Arc<AtomicBool>,
    wake: WakeCallback,
}

impl Proxy {
    fn schedule_wake(&self) {
        if self
            .wake_scheduled
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            let flag = Arc::clone(&self.wake_scheduled);
            let wake = Arc::clone(&self.wake);
            thread::spawn(move || {
                // Coalesce high-throughput PTY output into ~120fps batches (8ms).
                thread::sleep(Duration::from_millis(8));
                flag.store(false, Ordering::Release);
                wake();
            });
        }
    }
}

impl EventListener for Proxy {
    fn send_event(&self, event: Event) {
        match event {
            Event::Wakeup => self.schedule_wake(),
            Event::Title(t) => {
                if let Ok(mut m) = self.meta.lock() {
                    m.title = Some(t);
                }
                self.schedule_wake();
            }
            Event::ResetTitle => {
                if let Ok(mut m) = self.meta.lock() {
                    m.title = None;
                }
                self.schedule_wake();
            }
            Event::PtyWrite(text) => {
                if let Ok(guard) = self.sender.lock()
                    && let Some(tx) = guard.as_ref()
                {
                    let _ = tx.send(Msg::Input(text.into_bytes().into()));
                }
            }
            Event::ColorRequest(index, formatter) => {
                let rgb = self
                    .meta
                    .lock()
                    .ok()
                    .map(|m| match index {
                        256 => m.default_fg,
                        257 => m.default_bg,
                        258 => m.cursor_rgb,
                        _ => m.default_fg,
                    })
                    .unwrap_or(Rgb { r: 220, g: 224, b: 235 });
                let reply = formatter(rgb);
                if let Ok(guard) = self.sender.lock()
                    && let Some(tx) = guard.as_ref()
                {
                    let _ = tx.send(Msg::Input(reply.into_bytes().into()));
                }
            }
            Event::TextAreaSizeRequest(formatter) => {
                let ws = self
                    .meta
                    .lock()
                    .ok()
                    .and_then(|m| m.last_window_size)
                    .unwrap_or(WindowSize {
                        num_lines: 24,
                        num_cols: 80,
                        cell_width: 8,
                        cell_height: 18,
                    });
                let reply = formatter(ws);
                if let Ok(guard) = self.sender.lock()
                    && let Some(tx) = guard.as_ref()
                {
                    let _ = tx.send(Msg::Input(reply.into_bytes().into()));
                }
            }
            Event::ClipboardStore(_, text) => {
                if let Ok(mut m) = self.meta.lock() {
                    m.pending_clipboard_copy = Some(text);
                }
                self.schedule_wake();
            }
            Event::Bell => {
                if let Ok(mut m) = self.meta.lock() {
                    m.bell_count = m.bell_count.saturating_add(1);
                }
                self.schedule_wake();
            }
            Event::ChildExit(status) => {
                if let Ok(mut m) = self.meta.lock() {
                    m.running = false;
                    m.exit_code = status.code();
                }
                self.schedule_wake();
            }
            Event::Exit => {
                if let Ok(mut m) = self.meta.lock() {
                    m.running = false;
                }
                self.schedule_wake();
            }
            _ => {}
        }
    }
}

/// Live terminal session owning a ConPTY/PTY child process and its dirty-row GPU adapter.
pub struct TermSession {
    pub id: String,
    pub cwd: Option<PathBuf>,
    pub agent_id: Option<String>,
    pub default_label: String,
    term: Arc<FairMutex<Term<Proxy>>>,
    sender: Arc<Mutex<Option<EventLoopSender>>>,
    meta: Arc<Mutex<SessionMeta>>,
    adapter: Mutex<GridAdapter>,
    cols: u16,
    rows: u16,
    cell_w: u16,
    cell_h: u16,
    shut_down: AtomicBool,
}

impl TermSession {
    #[allow(clippy::too_many_arguments)]
    pub fn spawn(
        id: impl Into<String>,
        program: Program,
        cwd: Option<PathBuf>,
        agent_id: Option<String>,
        cols: u16,
        rows: u16,
        cell_w: u16,
        cell_h: u16,
        wake: WakeCallback,
    ) -> Result<Self, String> {
        let cols = cols.max(10);
        let rows = rows.max(4);
        let cell_w = cell_w.max(4);
        let cell_h = cell_h.max(8);

        let ws = WindowSize {
            num_lines: rows,
            num_cols: cols,
            cell_width: cell_w,
            cell_height: cell_h,
        };

        let mut env = HashMap::new();
        env.insert("TERM".to_string(), "xterm-256color".to_string());
        env.insert("COLORTERM".to_string(), "truecolor".to_string());
        for (k, v) in &program.env {
            env.insert((*k).to_string(), (*v).to_string());
        }
        for (k, v) in &program.env_overrides {
            env.insert(k.clone(), v.clone());
        }

        let default_label = program
            .label
            .map(String::from)
            .unwrap_or_else(|| program.display_shell_name());

        let pty_opts = PtyOptions {
            shell: Some(Shell::new(program.program, program.args)),
            working_directory: cwd.clone().filter(|p| p.is_dir()),
            drain_on_exit: true,
            env,
            #[cfg(target_os = "windows")]
            escape_args: true,
        };

        let meta = Arc::new(Mutex::new(SessionMeta {
            title: None,
            running: true,
            exit_code: None,
            pending_clipboard_copy: None,
            bell_count: 0,
            default_fg: Rgb { r: 224, g: 228, b: 238 },
            default_bg: Rgb { r: 16, g: 18, b: 24 },
            cursor_rgb: Rgb { r: 140, g: 170, b: 255 },
            last_window_size: Some(ws),
        }));
        let sender_slot = Arc::new(Mutex::new(None));
        let proxy = Proxy {
            meta: Arc::clone(&meta),
            sender: Arc::clone(&sender_slot),
            wake_scheduled: Arc::new(AtomicBool::new(false)),
            wake,
        };

        let term_cfg = Config {
            scrolling_history: 10_000,
            kitty_keyboard: true,
            ..Config::default()
        };
        let term = Arc::new(FairMutex::new(Term::new(
            term_cfg,
            &TermSize::new(cols as usize, rows as usize),
            proxy.clone(),
        )));

        let pty = tty::new(&pty_opts, ws, 0)
            .map_err(|e| format!("Failed to spawn PTY: {e}"))?;

        let event_loop = EventLoop::new(
            Arc::clone(&term),
            proxy,
            pty,
            pty_opts.drain_on_exit,
            false,
        )
        .map_err(|e| format!("Failed to create terminal event loop: {e}"))?;

        let tx = event_loop.channel();
        if let Ok(mut guard) = sender_slot.lock() {
            *guard = Some(tx);
        }
        let _handle = event_loop.spawn();

        Ok(Self {
            id: id.into(),
            cwd,
            agent_id,
            default_label,
            term,
            sender: sender_slot,
            meta,
            adapter: Mutex::new(GridAdapter::default()),
            cols,
            rows,
            cell_w,
            cell_h,
            shut_down: AtomicBool::new(false),
        })
    }

    pub fn write_bytes(&self, bytes: Vec<u8>) {
        if bytes.is_empty() {
            return;
        }
        if let Ok(guard) = self.sender.lock()
            && let Some(tx) = guard.as_ref()
        {
            let _ = tx.send(Msg::Input(bytes.into()));
        }
    }

    pub fn write_paste(&self, text: &str) {
        let mode = self.term_mode();
        let bytes = keymap::encode_paste(text, mode);
        self.write_bytes(bytes);
    }

    pub fn send_key(&self, ev: &rune::KeyEvent) -> bool {
        let mode = self.term_mode();
        if let Some(bytes) = keymap::encode_key(ev, mode) {
            self.scroll_to_bottom();
            self.write_bytes(bytes);
            true
        } else {
            false
        }
    }

    pub fn resize(&mut self, cols: u16, rows: u16, cell_w: u16, cell_h: u16) {
        let cols = cols.max(10);
        let rows = rows.max(4);
        let cell_w = cell_w.max(4);
        let cell_h = cell_h.max(8);
        if cols == self.cols && rows == self.rows && cell_w == self.cell_w && cell_h == self.cell_h {
            return;
        }
        self.cols = cols;
        self.rows = rows;
        self.cell_w = cell_w;
        self.cell_h = cell_h;
        let ws = WindowSize {
            num_lines: rows,
            num_cols: cols,
            cell_width: cell_w,
            cell_height: cell_h,
        };
        if let Ok(mut m) = self.meta.lock() {
            m.last_window_size = Some(ws);
        }
        {
            let mut t = self.term.lock();
            t.resize(TermSize::new(cols as usize, rows as usize));
        }
        if let Ok(guard) = self.sender.lock()
            && let Some(tx) = guard.as_ref()
        {
            let _ = tx.send(Msg::Resize(ws));
        }
        if let Ok(mut ad) = self.adapter.lock() {
            ad.invalidate();
        }
    }

    pub fn cols(&self) -> u16 {
        self.cols
    }

    pub fn rows(&self) -> u16 {
        self.rows
    }

    pub fn scroll_lines(&self, delta: i32) {
        if delta == 0 {
            return;
        }
        let mut t = self.term.lock();
        t.scroll_display(Scroll::Delta(delta));
    }

    pub fn scroll_to_bottom(&self) {
        let mut t = self.term.lock();
        if t.grid().display_offset() > 0 {
            t.scroll_display(Scroll::Bottom);
        }
    }

    pub fn display_offset(&self) -> usize {
        self.term.lock().grid().display_offset()
    }

    pub fn term_mode(&self) -> TermMode {
        *self.term.lock().mode()
    }

    pub fn start_selection(&self, col: u16, row: u16) {
        self.start_selection_at(col, row, 1, false);
    }

    pub fn start_selection_kind(&self, col: u16, row: u16, clicks: u32) {
        self.start_selection_at(col, row, clicks, false);
    }

    pub fn start_selection_at(&self, col: u16, row: u16, clicks: u32, side_right: bool) {
        let mut t = self.term.lock();
        let max_col = t.columns().saturating_sub(1);
        let max_row = t.screen_lines().saturating_sub(1);
        let c = (col as usize).min(max_col);
        let r = (row as usize).min(max_row);
        let display_offset = t.grid().display_offset();
        let vp = Point::new(r, Column(c));
        let pt = viewport_to_point(display_offset, vp);
        let ty = match clicks {
            2 => SelectionType::Semantic,
            3.. => SelectionType::Lines,
            _ => SelectionType::Simple,
        };
        let side = if side_right && clicks <= 1 {
            Side::Right
        } else {
            Side::Left
        };
        t.selection = Some(Selection::new(ty, pt, side));
    }

    /// Replays saved plain-text scrollback directly into the grid before showing a restored tab.
    pub fn seed_history(&self, text: &str) {
        if text.is_empty() {
            return;
        }
        let mut t = self.term.lock();
        let mut parser: alacritty_terminal::vte::ansi::Processor =
            alacritty_terminal::vte::ansi::Processor::new();
        parser.advance(&mut *t, text.as_bytes());
        parser.advance(&mut *t, b"\r\n");
    }

    pub fn update_selection(&self, col: u16, row: u16) {
        self.update_selection_at(col, row, true);
    }

    pub fn update_selection_at(&self, col: u16, row: u16, side_right: bool) {
        let mut t = self.term.lock();
        let max_col = t.columns().saturating_sub(1);
        let max_row = t.screen_lines().saturating_sub(1);
        let c = (col as usize).min(max_col);
        let r = (row as usize).min(max_row);
        let display_offset = t.grid().display_offset();
        let vp = Point::new(r, Column(c));
        let pt = viewport_to_point(display_offset, vp);
        let side = if side_right { Side::Right } else { Side::Left };
        if let Some(sel) = t.selection.as_mut() {
            sel.update(pt, side);
        } else {
            t.selection = Some(Selection::new(SelectionType::Simple, pt, side));
        }
    }

    pub fn clear_selection(&self) {
        self.term.lock().selection = None;
    }

    pub fn select_all(&self) {
        let mut t = self.term.lock();
        let top = t.topmost_line();
        let bottom = t.bottommost_line();
        let last_col = Column(t.columns().saturating_sub(1));
        let mut sel = Selection::new(SelectionType::Lines, Point::new(top, Column(0)), Side::Left);
        sel.update(Point::new(bottom, last_col), Side::Right);
        t.selection = Some(sel);
    }

    pub fn has_selection(&self) -> bool {
        self.selection_text().is_some_and(|s| !s.is_empty())
    }

    pub fn selection_text(&self) -> Option<String> {
        self.term.lock().selection_to_string()
    }

    /// Extracts all visible lines currently shown in the terminal viewport (trimmed trailing spaces).
    pub fn visible_text(&self) -> String {
        let t = self.term.lock();
        let grid = t.grid();
        let display_offset = grid.display_offset() as i32;
        let rows = t.screen_lines() as i32;
        let mut lines: Vec<String> = Vec::with_capacity(rows.max(0) as usize);
        for vp_row in 0..rows {
            let line_idx = Line(vp_row - display_offset);
            if line_idx < grid.topmost_line() || line_idx > grid.bottommost_line() {
                continue;
            }
            let row = &grid[line_idx];
            let mut s = String::with_capacity(row.len());
            for cell in row.into_iter() {
                if cell.flags.contains(alacritty_terminal::term::cell::Flags::WIDE_CHAR_SPACER) {
                    continue;
                }
                s.push(if cell.c == '\0' { ' ' } else { cell.c });
            }
            lines.push(s.trim_end().to_string());
        }
        while lines.last().is_some_and(|l| l.is_empty()) {
            lines.pop();
        }
        lines.join("\n")
    }

    pub fn take_pending_clipboard_copy(&self) -> Option<String> {
        self.meta
            .lock()
            .ok()
            .and_then(|mut m| m.pending_clipboard_copy.take())
    }

    pub fn title(&self) -> String {
        let raw = self.meta.lock().ok().and_then(|m| m.title.clone());
        match raw {
            Some(ref t) => sanitize_title(t, &self.default_label),
            None => self.default_label.clone(),
        }
    }

    pub fn is_running(&self) -> bool {
        self.meta.lock().ok().is_some_and(|m| m.running)
    }

    pub fn exit_code(&self) -> Option<i32> {
        self.meta.lock().ok().and_then(|m| m.exit_code)
    }

    pub fn sync_palette_for_osc(&self, palette: &TerminalPalette) {
        if let Ok(mut m) = self.meta.lock() {
            m.default_fg = crate::grid_adapter::color_to_rgb(palette.fg);
            m.default_bg = palette.bg_rgb;
            m.cursor_rgb = crate::grid_adapter::color_to_rgb(palette.cursor);
        }
    }

    pub fn render_rows(
        &self,
        font_size: f32,
        cell_h: f32,
        palette: &TerminalPalette,
    ) -> RenderedGrid {
        self.render_rows_with_highlights(font_size, cell_h, palette, &[])
    }

    pub fn render_rows_with_highlights(
        &self,
        font_size: f32,
        cell_h: f32,
        palette: &TerminalPalette,
        highlights: &[SearchHighlight],
    ) -> RenderedGrid {
        self.sync_palette_for_osc(palette);
        let t = self.term.lock();
        let content = t.renderable_content();
        let mut ad = self.adapter.lock().unwrap_or_else(|e| e.into_inner());
        ad.render_with_highlights(content, self.cols, self.rows, font_size, cell_h, palette, highlights)
    }

    /// Resolves any OSC 8 hyperlink, HTTP(S) URL, or file path under viewport cell `(col, vp_row)`.
    pub fn link_at(&self, col: u16, vp_row: u16) -> Option<LinkKind> {
        let t = self.term.lock();
        let grid = t.grid();
        let display_offset = grid.display_offset() as i32;
        let line_idx = Line(vp_row as i32 - display_offset);
        if line_idx < grid.topmost_line() || line_idx > grid.bottommost_line() {
            return None;
        }
        let row = &grid[line_idx];
        let mut row_text = String::with_capacity(row.len());
        let mut osc8: Option<String> = None;
        let mut cur_col = 0u16;
        for cell in row.into_iter() {
            if cell.flags.contains(alacritty_terminal::term::cell::Flags::WIDE_CHAR_SPACER) {
                continue;
            }
            if cur_col == col
                && let Some(hl) = cell.hyperlink()
            {
                osc8 = Some(hl.uri().to_string());
            }
            row_text.push(if cell.c == '\0' { ' ' } else { cell.c });
            cur_col = cur_col.saturating_add(1);
        }
        resolve_link_at(&row_text, col, osc8.as_deref())
    }

    /// Smart-case search across scrollback and visible screen (case-sensitive only when query has uppercase).
    pub fn search_scrollback(&self, query: &str) -> Vec<SearchMatch> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        let case_sensitive = q.chars().any(|c| c.is_uppercase());
        let needle = if case_sensitive {
            q.to_string()
        } else {
            q.to_lowercase()
        };
        let t = self.term.lock();
        let grid = t.grid();
        let top = grid.topmost_line().0;
        let bottom = grid.bottommost_line().0;
        let mut out = Vec::new();
        for l in top..=bottom {
            let row = &grid[Line(l)];
            let mut line_txt = String::with_capacity(row.len());
            for c in row.into_iter() {
                if !c.flags.contains(alacritty_terminal::term::cell::Flags::WIDE_CHAR_SPACER) {
                    line_txt.push(if c.c == '\0' { ' ' } else { c.c });
                }
            }
            let trimmed = line_txt.trim_end();
            if trimmed.is_empty() {
                continue;
            }
            let hay = if case_sensitive {
                trimmed.to_string()
            } else {
                trimmed.to_lowercase()
            };
            let mut offset = 0usize;
            while let Some(pos) = hay[offset..].find(&needle) {
                let start_byte = offset + pos;
                let end_byte = start_byte + needle.len();
                let start_col = hay[..start_byte].chars().count() as u16;
                let end_col = start_col.saturating_add(needle.chars().count() as u16);
                out.push(SearchMatch {
                    abs_line: l,
                    start_col,
                    end_col,
                });
                if out.len() >= 1000 {
                    return out;
                }
                offset = end_byte.max(offset + 1);
            }
        }
        out
    }

    /// Scrolls the viewport so `abs_line` is visible (roughly centered when inside scrollback).
    pub fn scroll_to_abs_line(&self, abs_line: i32) {
        let mut t = self.term.lock();
        let half = (self.rows as i32) / 2;
        let desired_offset = (-abs_line + half).max(0) as usize;
        let max_offset = t.grid().history_size();
        let target = desired_offset.min(max_offset);
        let cur = t.grid().display_offset();
        let delta = target as i32 - cur as i32;
        if delta != 0 {
            t.scroll_display(Scroll::Delta(delta));
        }
    }

    /// Maps scrollback matches onto visible viewport rows for highlight rendering.
    pub fn visible_highlights(&self, matches: &[SearchMatch], current_idx: usize) -> Vec<SearchHighlight> {
        if matches.is_empty() {
            return Vec::new();
        }
        let display_offset = self.display_offset() as i32;
        let rows_i = self.rows as i32;
        let mut out = Vec::new();
        for (idx, m) in matches.iter().enumerate() {
            let vp = m.abs_line + display_offset;
            if vp >= 0 && vp < rows_i {
                out.push(SearchHighlight {
                    row: vp as u16,
                    start_col: m.start_col,
                    end_col: m.end_col,
                    active: idx == current_idx,
                });
            }
        }
        out
    }

    /// Clears scrollback + screen and asks the shell to redraw its prompt.
    pub fn clear_screen(&self) {
        use alacritty_terminal::vte::ansi::{ClearMode, Handler};
        {
            let mut t = self.term.lock();
            t.clear_screen(ClearMode::Saved);
            t.clear_screen(ClearMode::All);
            t.scroll_display(Scroll::Bottom);
        }
        self.write_bytes(b"\x0c".to_vec());
    }

    /// Extracts recent plain-text screen + scrollback lines for saving to `terminal-history`.
    pub fn extract_scrollback(&self, max_bytes: usize) -> String {
        let t = self.term.lock();
        let grid = t.grid();
        let top = grid.topmost_line().0;
        let bottom = grid.bottommost_line().0;
        let mut lines: Vec<String> = Vec::new();
        for l in top..=bottom {
            let row = &grid[Line(l)];
            let mut s = String::with_capacity(row.len());
            for c in row.into_iter() {
                if !c.flags.contains(alacritty_terminal::term::cell::Flags::WIDE_CHAR_SPACER) {
                    s.push(c.c);
                }
            }
            lines.push(s.trim_end().to_string());
        }
        while lines.last().is_some_and(|l| l.is_empty()) {
            lines.pop();
        }
        let mut out = lines.join("\r\n");
        if out.len() > max_bytes {
            let start = out.len() - max_bytes;
            let safe = out
                .char_indices()
                .find(|(i, _)| *i >= start)
                .map(|(i, _)| i)
                .unwrap_or(0);
            out = out[safe..].to_string();
        }
        out
    }

    pub fn kill(&self) {
        if self.shut_down.swap(true, Ordering::AcqRel) {
            return;
        }
        if let Ok(mut guard) = self.sender.lock()
            && let Some(tx) = guard.take()
        {
            let _ = tx.send(Msg::Shutdown);
        }
        if let Ok(mut m) = self.meta.lock() {
            m.running = false;
        }
    }
}

/// Strips ugly raw executable paths sent by Windows ConPTY (`C:\Windows\System32\...\powershell.EXE`)
/// and falls back to `fallback` (or the clean stem name when non-path).
pub fn sanitize_title(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return fallback.to_string();
    }
    let looks_like_abs_path = (trimmed.len() >= 3
        && trimmed.as_bytes()[1] == b':'
        && (trimmed.as_bytes()[2] == b'\\' || trimmed.as_bytes()[2] == b'/'))
        || trimmed.starts_with('/')
        || trimmed.starts_with("\\\\");
    if looks_like_abs_path {
        let lower = trimmed.to_ascii_lowercase();
        if lower.ends_with(".exe")
            || lower.ends_with(".cmd")
            || lower.ends_with(".bat")
            || lower.contains("\\windows\\system32\\")
            || lower.contains("/bin/")
            || lower.contains("/usr/")
        {
            return fallback.to_string();
        }
        return trimmed
            .rsplit(['/', '\\'])
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback)
            .to_string();
    }
    trimmed.to_string()
}

impl Drop for TermSession {
    fn drop(&mut self) {
        self.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn spawns_real_pty_runs_echo_and_renders_grid() {
        let wakes = Arc::new(AtomicUsize::new(0));
        let w = Arc::clone(&wakes);
        let prog = if cfg!(windows) {
            Program {
                program: "cmd.exe".into(),
                args: vec!["/Q".into()],
                env: Vec::new(),
                env_overrides: Vec::new(),
                label: Some("cmd"),
            }
        } else {
            Program::default_shell()
        };
        let sess = TermSession::spawn(
            "test-pty-1",
            prog,
            None,
            None,
            80,
            24,
            8,
            18,
            Arc::new(move || {
                w.fetch_add(1, Ordering::Relaxed);
            }),
        )
        .expect("PTY spawn should succeed");

        assert!(sess.is_running());
        sess.write_bytes(b"echo WATCHMAN_ALACRITTY_OK\r\n".to_vec());

        let mut found = false;
        for _ in 0..40 {
            thread::sleep(Duration::from_millis(50));
            let text = sess.extract_scrollback(16 * 1024);
            if text.contains("WATCHMAN_ALACRITTY_OK") {
                found = true;
                break;
            }
        }
        assert!(found, "PTY output should contain echo marker");

        // Search scrollback & highlight mapping
        let matches = sess.search_scrollback("watchman_alacritty_ok");
        assert!(!matches.is_empty(), "smart-case search must locate echoed output");
        let hl = sess.visible_highlights(&matches, 0);
        assert!(!hl.is_empty(), "matched row should highlight on screen");

        let pal = TerminalPalette::dark(
            rune::Color::WHITE,
            rune::Color::WHITE,
            rune::Color::srgba_u8(90, 140, 240, 90),
        );
        let grid = sess.render_rows(12.5, 17.5, &pal);
        assert_eq!(grid.cols, 80);
        assert_eq!(grid.rows.len(), 24);
        assert!(wakes.load(Ordering::Relaxed) >= 1);

        sess.kill();
        assert!(!sess.is_running());
    }

    #[test]
    fn sanitizes_conpty_full_executable_path_titles() {
        assert_eq!(
            sanitize_title(
                r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.EXE",
                "hindi-news-portal"
            ),
            "hindi-news-portal"
        );
        assert_eq!(
            sanitize_title(r"C:\Windows\System32\cmd.exe", "hindi-news-portal"),
            "hindi-news-portal"
        );
        assert_eq!(sanitize_title("/bin/zsh", "watchman"), "watchman");
        assert_eq!(sanitize_title("Antigravity", "watchman"), "Antigravity");
        assert_eq!(sanitize_title("  ", "watchman"), "watchman");
    }
}
