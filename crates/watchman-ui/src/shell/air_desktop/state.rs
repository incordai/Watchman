//! Interactive state for the full-screen **Watchman AI Desktop** (Air Menu replacement).
//! Supports resizing columns & rows, enlarging the center (which slides/shrinks the sides),
//! swapping any of the 6 modules between the sides and center, and voice-operator control.

#![forbid(unsafe_code)]

use rune::TextEdit;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AirDesktopPanel {
    Markets,
    NewsSocial,
    Workspace,
    GameLounge,
    InboxSchedule,
    AiCompanion,
}

impl AirDesktopPanel {
    pub const DEFAULT_SLOTS: [Self; 6] = [
        Self::Markets,       // 0: Left Top
        Self::NewsSocial,    // 1: Left Bottom
        Self::Workspace,     // 2: Center Top
        Self::GameLounge,    // 3: Center Bottom
        Self::InboxSchedule, // 4: Right Top
        Self::AiCompanion,   // 5: Right Bottom
    ];

    pub fn title(self) -> &'static str {
        match self {
            Self::Markets => "Markets",
            Self::NewsSocial => "News & trends",
            Self::Workspace => "Workspace",
            Self::GameLounge => "Game lounge",
            Self::InboxSchedule => "Inbox",
            Self::AiCompanion => "AI companion",
        }
    }

    pub fn key_slug(self) -> &'static str {
        match self {
            Self::Markets => "markets",
            Self::NewsSocial => "news",
            Self::Workspace => "workspace",
            Self::GameLounge => "games",
            Self::InboxSchedule => "inbox",
            Self::AiCompanion => "companion",
        }
    }
}

/// Typed Rune in-app drag payload for moving/swapping ANY of the 6 desktop glass boxes
/// directly onto any other box slot.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AirPanelDrag {
    pub from_slot: usize,
}

/// Interactive state for the 6-panel horizontally-resizable & freely-swappable Watchman AI Desktop UI.
pub struct AirDesktopState {
    /// Current module assigned to each of the 6 grid slots:
    /// `[0: LeftTop, 1: LeftBottom, 2: CenterTop, 3: CenterBottom, 4: RightTop, 5: RightBottom]`.
    pub slots: [AirDesktopPanel; 6],
    /// When `true`, the center column enlarges smoothly while sliding the left & right sides slim.
    pub center_expanded: bool,
    /// Optional single slot maximized to fill the whole desktop stage.
    pub maximized_slot: Option<usize>,
    /// Balanced horizontal column shares for left & right (center takes `1.0 - left - right`).
    pub col_left_share: f32,
    pub col_right_share: f32,
    /// Slot index currently hovered as a drag-and-drop swap target.
    pub drop_hover_slot: Option<usize>,
    /// Slot index whose `⋯` panel action popover (Swap with any box / Resize / Reset) is open.
    pub panel_menu_slot: Option<usize>,
    /// Center Workspace `"Ask Watchman..."` prompt input.
    pub ask_input: TextEdit,
    /// Markets sub-tab (`0: ETFs`, `1: Stocks`, `2: Crypto`, `3: Forex`).
    pub markets_tab: usize,
    /// News & Social sub-tab (`0: News & trends`, `1: Social / X`).
    pub news_tab: usize,
    /// Center Main Page controlled by the Apple Liquid Glass footer dock:
    /// `0: Home`, `1: Chat / Code`, `2: Browser`, `3: Terminal`, `4: Notes`, `5: Projects`.
    pub workspace_tab: usize,
    /// Game Lounge active carousel index (`0: Chess`, `1: Sudoku`, `2: Solitaire`, `3: Arcade`).
    pub game_idx: usize,
    /// Game Lounge opponent mode (`true = vs AI`, `false = vs CPU`).
    pub game_vs_ai: bool,
    /// Inbox & Schedule tab (`0: Mail`, `1: X`, `2: WhatsApp`, `3: Calendar`, `4: Appts`, `5: Drafts`).
    pub inbox_tab: usize,
    /// Last spoken/typed operator status caption inside the AI Companion card.
    pub last_companion_note: String,
    /// Whether the voice operator badge is actively listening in the AI Desktop.
    pub voice_operator_listening: bool,
}

impl Default for AirDesktopState {
    fn default() -> Self {
        Self {
            slots: AirDesktopPanel::DEFAULT_SLOTS,
            center_expanded: false,
            maximized_slot: None,
            col_left_share: 0.24,
            col_right_share: 0.24,
            drop_hover_slot: None,
            panel_menu_slot: None,
            ask_input: TextEdit::new(""),
            markets_tab: 0,
            news_tab: 0,
            workspace_tab: 0,
            game_idx: 0,
            game_vs_ai: true,
            inbox_tab: 0,
            last_companion_note: "Summarize the earnings call and key takeaways.".into(),
            voice_operator_listening: true,
        }
    }
}

impl AirDesktopState {
    /// Effective `[left, center, right]` column weights — enlarging the center slides both
    /// side columns compact while keeping all 6 modules live and clickable.
    pub fn effective_col_shares(&self) -> (f32, f32, f32) {
        if self.center_expanded {
            (0.165, 0.670, 0.165)
        } else {
            let l = self.col_left_share.clamp(0.16, 0.34);
            let r = self.col_right_share.clamp(0.16, 0.34);
            let c = (1.0 - l - r).max(0.32);
            (l, c, r)
        }
    }

    /// Swaps ANY two box slots freely (drag-and-drop or 1-click swap menu).
    pub fn swap_slots(&mut self, a: usize, b: usize) {
        if a < 6 && b < 6 && a != b {
            self.slots.swap(a, b);
        }
        self.drop_hover_slot = None;
        self.panel_menu_slot = None;
    }

    /// Swaps any slot with the Center Top stage.
    pub fn move_slot_to_center(&mut self, slot_idx: usize) {
        self.swap_slots(slot_idx, 2);
    }

    /// Shifts a column's horizontal width smoothly (widening center shrinks sides, and vice versa).
    /// Vertical heights stay locked & aligned across all 4 side boxes + center.
    pub fn nudge_column_width(&mut self, col_idx: usize, delta: f32) {
        self.center_expanded = false;
        match col_idx {
            0 => {
                self.col_left_share = (self.col_left_share + delta).clamp(0.16, 0.34);
            }
            2 => {
                self.col_right_share = (self.col_right_share + delta).clamp(0.16, 0.34);
            }
            _ => {
                let half = delta * 0.5;
                self.col_left_share = (self.col_left_share - half).clamp(0.16, 0.34);
                self.col_right_share = (self.col_right_share - half).clamp(0.16, 0.34);
            }
        }
    }

    /// Toggles center-enlarge mode (slides left & right side columns compact).
    pub fn toggle_center_expand(&mut self) {
        self.maximized_slot = None;
        self.center_expanded = !self.center_expanded;
        self.panel_menu_slot = None;
    }

    /// Resets all 6 slots and horizontal column proportions to the default balanced dashboard.
    pub fn reset_layout(&mut self) {
        self.slots = AirDesktopPanel::DEFAULT_SLOTS;
        self.center_expanded = false;
        self.maximized_slot = None;
        self.col_left_share = 0.24;
        self.col_right_share = 0.24;
        self.drop_hover_slot = None;
        self.panel_menu_slot = None;
    }

    /// Switches ONLY the active Center Main Page (`0: Home .. 5: Projects`) from the footer dock
    /// without moving or replacing any other boxes.
    pub fn select_center_page(&mut self, page_idx: usize) {
        self.workspace_tab = page_idx.min(5);
    }

    /// Finds which slot currently holds `panel` and moves it to Center Top (used by voice commands).
    pub fn focus_panel(&mut self, panel: AirDesktopPanel) {
        if let Some(idx) = self.slots.iter().position(|p| *p == panel) {
            self.move_slot_to_center(idx);
        }
    }
}
