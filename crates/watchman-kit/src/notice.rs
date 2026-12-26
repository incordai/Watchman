//! Single canonical Watchman notification primitives (`NoticeItem`, `TimeoutBar`,
//! `MinimizeButton`, `FooterMinimizedChip`, `notice_stack`, and `offline_badge`).
//! Matches `NoticeStack.tsx` + `ErrorToasts.tsx` + `DecisionCard.tsx` + `NoticeMinimize.tsx` 1:1:
//! - Bottom-right anchored (`right: 12`, `bottom: 12` / above footer, `width: 408`, growing upward).
//! - Deduplication counter (`×N`), 5-second auto-dismiss timer (`remaining_ms` / `total_ms`),
//!   live draining `TimeoutBar` (turns danger red in the last 10%), `−` Minimize button sending
//!   cards to restorable Footer right-side chips, and zero inline error walls inside pages!

#![forbid(unsafe_code)]

use rune::{El, Icon, col, el, row, text};
use watchman_icons as ic;
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::badge::status_dot;
use crate::button::{glass_icon, icon_button};
use crate::glass::{glass_floating, neu_inset, neu_outset};

/// Below this remaining share (10%), `TimeoutBar` turns danger red (`DecisionCard.tsx::RUNNING_OUT`).
pub const TIMEOUT_RUNNING_OUT: f32 = 0.10;
/// Default auto-dismiss duration for visible uncovered Error / Info toasts (`ErrorToasts.tsx`).
pub const TOAST_AUTO_DISMISS_MS: i64 = 5_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoticeKind {
    Info,
    Success,
    Warning,
    Error,
    Approval,
    Offline,
}

#[derive(Clone, Debug)]
pub struct NoticeItem {
    pub id: u64,
    pub key: String,
    pub kind: NoticeKind,
    pub title: String,
    pub detail: Option<String>,
    pub detail_open: bool,
    pub source: Option<String>,
    pub count: u32,
    pub minimized: bool,
    pub remaining_ms: i64,
    pub total_ms: i64,
}

impl NoticeItem {
    pub fn new(id: u64, kind: NoticeKind, title: impl Into<String>) -> Self {
        let title_str = title.into();
        let auto_ms = match kind {
            NoticeKind::Approval => 0,
            _ => TOAST_AUTO_DISMISS_MS,
        };
        Self {
            id,
            key: format!("{kind:?}:{title_str}"),
            kind,
            title: title_str,
            detail: None,
            detail_open: false,
            source: None,
            count: 1,
            minimized: false,
            remaining_ms: auto_ms,
            total_ms: auto_ms,
        }
    }

    pub fn with_key(mut self, key: impl Into<String>) -> Self {
        self.key = key.into();
        self
    }

    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    pub fn with_source(mut self, source: impl Into<String>) -> Self {
        self.source = Some(source.into());
        self
    }

    pub fn with_expiry_ms(mut self, ms: i64) -> Self {
        self.remaining_ms = ms.max(0);
        self.total_ms = ms.max(0);
        self
    }

    /// Remaining fraction `0.0..=1.0` when this notice has an active expiry / auto-dismiss timer.
    pub fn time_left_share(&self) -> Option<f32> {
        if self.total_ms <= 0 {
            return None;
        }
        Some((self.remaining_ms.max(0) as f32 / self.total_ms as f32).clamp(0.0, 1.0))
    }

    pub fn is_urgent(&self) -> bool {
        matches!(
            self.kind,
            NoticeKind::Error | NoticeKind::Approval | NoticeKind::Warning | NoticeKind::Offline
        )
    }
}

/// Exact 1:1 `TimeoutBar` (`DecisionCard.tsx`): drains along the bottom edge of every
/// DecisionCard, ErrorToast, and minimized FooterChip, turning danger red in its final 10%.
pub fn timeout_bar(t: &WatchmanTheme, share: f32, height: f32, width_px: f32) -> El {
    let clamped = share.clamp(0.0, 1.0);
    let fill_col = if clamped < TIMEOUT_RUNNING_OUT {
        t.danger
    } else {
        t.accent.alpha(0.85)
    };
    let fill_w = (width_px * clamped).max(if clamped > 0.0 { 2.0 } else { 0.0 });
    row()
        .w(width_px)
        .h(height)
        .fill(t.content.alpha(0.10))
        .child(el().w(fill_w).h(height).fill(fill_col))
}

/// Exact 1:1 `MinimizeButton` (`NoticeMinimize.tsx`): `−` button in the corner of every popup
/// or notification card, sending that card to the right side of the Footer as a restorable chip.
pub fn minimize_button<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    on_minimize: impl Fn(&mut S) + 'static,
) -> El {
    icon_button(
        t,
        key,
        &ic::MINUS,
        "Minimize to the footer",
        22.0,
        false,
        false,
        on_minimize,
    )
}

/// Deterministic compact width for a footer minimized chip so `footer-minimized-slot`
/// reserves exact horizontal space inside `UsageFooter`'s right-aligned row without overlapping.
pub fn footer_chip_width(label: &str) -> f32 {
    let char_count = label.chars().count().min(22);
    ((char_count as f32) * 6.4 + 26.0).clamp(58.0, 152.0)
}

/// Exact 1:1 `FooterChip` (`NoticeMinimize.tsx` + `IncordCardToasts.tsx`): compact restorable
/// chip in the right side of the Footer with status dot, truncated label (plus countdown if any),
/// and a live draining 2px `TimeoutBar` along its bottom edge!
pub fn footer_minimized_chip<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: impl Into<String>,
    tooltip: impl Into<String>,
    urgent: bool,
    share: Option<f32>,
    on_restore: impl Fn(&mut S) + 'static,
) -> El {
    let raw_label = label.into();
    let label_str: String = if raw_label.chars().count() > 22 {
        format!("{}…", raw_label.chars().take(21).collect::<String>())
    } else {
        raw_label
    };
    let tip_str = tooltip.into();
    let dot_col = if urgent { t.accent } else { t.content_faint };
    let text_col = if urgent { t.accent } else { t.content_muted };
    let chip_w = footer_chip_width(&label_str);

    row()
        .key(key.into())
        .role("button")
        .label(label_str.clone())
        .help(tip_str)
        .w(chip_w)
        .min_w(chip_w)
        .h(20.0)
        .px(6.0)
        .center_y()
        .gap(5.0)
        .shrink_by(0.0)
        .radius(4.0)
        .clip_rounded(4.0)
        .fill(t.content.alpha(0.10))
        .hover(t.content.alpha(0.18))
        .on_press(on_restore)
        .child(status_dot(dot_col, 6.0, None))
        .child(text(label_str).font(typo::badge()).color(text_col))
        .children(share.map(|sh| {
            timeout_bar(t, sh, 2.0, chip_w).pin(Some(0.0), None, Some(0.0), Some(0.0))
        }))
}

/// Standalone kit-level `notice_stack` (used by unit tests & simple consumers).
/// Full Watchman desktop uses `shell::notices::notice_stack_overlay` which combines live
/// `OwnerCard` approvals, `NoticeItem` errors/info, minimize-to-footer, and collapse/expand.
pub fn notice_stack<S: 'static>(
    t: &WatchmanTheme,
    notices: &[NoticeItem],
    on_dismiss: impl Fn(&mut S, u64) + Clone + 'static,
    on_toggle_detail: impl Fn(&mut S, u64) + Clone + 'static,
) -> Option<El> {
    let visible: Vec<&NoticeItem> = notices.iter().filter(|n| !n.minimized).collect();
    if visible.is_empty() {
        return None;
    }

    let mut stack = col()
        .key("watchman-notice-stack")
        .w(408.0)
        .max_w(408.0)
        .gap(8.0);

    for item in visible.iter().rev().take(5) {
        let id = item.id;
        let dismiss_cb = on_dismiss.clone();
        let detail_cb = on_toggle_detail.clone();
        let (glyph, accent): (&'static Icon, _) = match item.kind {
            NoticeKind::Info => (&ic::INFO, t.content_secondary),
            NoticeKind::Success => (&ic::CHECK_CIRCLE, t.sage),
            NoticeKind::Warning => (&ic::ALERT_TRIANGLE, t.skill),
            NoticeKind::Error => (&ic::ALERT_TRIANGLE, t.danger),
            NoticeKind::Approval => (&ic::SHIELD, t.accent),
            NoticeKind::Offline => (&ic::WIFI_OFF, t.skill),
        };

        let mut body_col = col().grow(1.0).min_w(0.0).gap(3.0).child(
            row()
                .w_full()
                .center_y()
                .gap(6.0)
                .child(
                    text(item.title.clone())
                        .font(typo::label())
                        .color(t.content)
                        .wrap(),
                )
                .children((item.count > 1).then(|| {
                    text(format!("x{}", item.count))
                        .font(typo::badge())
                        .color(t.content_faint)
                }))
                .children(
                    item.source
                        .as_ref()
                        .map(|src| crate::badge::badge(t, src.clone(), t.content_faint)),
                ),
        );

        if let Some(detail) = &item.detail {
            if item.detail_open {
                body_col = body_col.child(
                    text(detail.clone())
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                );
            } else {
                body_col = body_col.child(
                    row()
                        .key(format!("notice-more-{id}"))
                        .role("button")
                        .label("Show details")
                        .center_y()
                        .gap(4.0)
                        .on_press(move |s: &mut S| detail_cb(s, id))
                        .child(text("Show details").font(typo::small()).color(t.accent)),
                );
            }
        }

        let card_inner = col()
            .w_full()
            .child(
                row()
                    .w_full()
                    .padding(11.0)
                    .gap(10.0)
                    .items_start()
                    .child(neu_inset(
                        el().size(26.0, 26.0)
                            .shrink_by(0.0)
                            .center()
                            .child(glass_icon(t, glyph, 14.0, accent)),
                        t,
                        dim::RADIUS_CHIP,
                    ))
                    .child(body_col)
                    .child(icon_button(
                        t,
                        format!("notice-dismiss-{id}"),
                        &ic::CLOSE,
                        "Dismiss notice",
                        22.0,
                        false,
                        false,
                        move |s: &mut S| dismiss_cb(s, id),
                    )),
            )
            .children(item.time_left_share().map(|sh| timeout_bar(t, sh, 2.5, 408.0)));

        stack = stack.child(
            el().key(format!("notice-card-{id}"))
                .w_full()
                .child(glass_floating(t, 10.0, card_inner)),
        );
    }

    Some(
        el().key("watchman-notice-anchor")
            .pin(None, None, Some(12.0), Some(12.0))
            .child(stack),
    )
}

/// Compact icon-only offline indicator (`OfflineBadge.tsx`).
/// Shows a subtle wifi-off badge with full details on hover tooltip — never inline error walls!
pub fn offline_badge(t: &WatchmanTheme, key: impl Into<String>, tooltip: impl Into<String>) -> El {
    let tip = tooltip.into();
    neu_outset(
        el().key(key.into())
            .size(22.0, 22.0)
            .center()
            .help(tip)
            .child(glass_icon(t, &ic::WIFI_OFF, 12.5, t.skill)),
        t,
        dim::RADIUS_CHIP,
    )
}
