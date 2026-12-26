//! Pure-Rust GPU terminal crate powered by `alacritty_terminal` (ConPTY/PTY)
//! and Rune's native `rune::grid()` / `GridRow` renderer. Zero WebView, zero Zig/C-FFI.

#![forbid(unsafe_code)]

pub mod agents;
pub mod grid_adapter;
pub mod history;
pub mod keymap;
pub mod links;
pub mod session;

pub use agents::{Program, TerminalAgent, TerminalAgentInfo, list_agents};
pub use alacritty_terminal::term::TermMode;
pub use grid_adapter::{GridAdapter, RenderedGrid, SearchHighlight, TerminalPalette};
pub use history::{SavedTerminalTab, TerminalLayout};
pub use keymap::{
    encode_key, encode_mouse_sgr, encode_paste, is_copy_shortcut, is_paste_shortcut,
    is_select_all_shortcut, is_smart_copy_shortcut,
};
pub use links::{DetectedLink, LinkKind, detect_links_in_row, resolve_link_at};
pub use session::{SearchMatch, TermSession, WakeCallback, sanitize_title};
