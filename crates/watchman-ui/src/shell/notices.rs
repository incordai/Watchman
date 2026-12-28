//! 1:1 pure-Rust Watchman Unified Notification Stack (`NoticeStack.tsx` + `ErrorToasts.tsx` +
//! `DecisionCard.tsx` + `IncordCardToasts.tsx` + `NoticeMinimize.tsx`):
//! - **Bottom-right `NoticeStack`** (`w: 408px`, pinned bottom-right above the footer):
//!   - Combines Engine `OwnerCard` approvals/decisions AND Error/Info/Offline notices in ONE pile.
//!   - Collapsed by default (newest front card + 2 glass deck edges + `Show N older notices`),
//!     expandable into a bounded scrollable list.
//!   - Every card has a `−` Minimize button (tucks into the right side of the Footer), collapsible
//!     `Show details`, and a live draining `TimeoutBar` (turns red in the final 10%).
//! - **Footer Right-Side Minimized Chips Slot** (`footer_minimized_chips`):
//!   - Shows up to 3 minimized chips (with urgent dot, live `M:SS` expiry countdown, and bottom
//!     draining `TimeoutBar`) + `+N` overflow restore chip; clicking any chip restores its card.

#![forbid(unsafe_code)]

use rune::{El, Icon, Key, ScrollSpec, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{
    OwnerCard, owner_card_authority_level, owner_card_expires_in, owner_card_kind,
    owner_card_short_clock, owner_card_time_left_share, project_short_label,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, NoticeItem, NoticeKind, TIMEOUT_RUNNING_OUT, badge, button,
    footer_chip_width, footer_minimized_chip, glass_divider, glass_floating, glass_icon,
    glass_input, icon_button, minimize_button, neu_inset, timeout_bar,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

const MAX_FOOTER_CHIPS: usize = 3;

/// Computes the maximum total height (logical px) the bottom-right notification stack may occupy
/// inside the main app window so the popup header NEVER clips above the titlebar/top frame edge.
/// Topic: notifications
pub(crate) fn notice_stack_max_height(s: &WatchmanState) -> f32 {
    let win_h = s
        .composer_voice
        .window_size
        .map(|[_, h]| h)
        .filter(|h| h.is_finite() && *h > 100.0)
        .unwrap_or(720.0);
    let bottom_pad = if s.settings_open { 12.0 } else { 42.0 };
    // Reserve 48px for the titlebar + 16px breathing margin above the stack.
    let available = (win_h - bottom_pad - 64.0).max(160.0);
    available.min(620.0)
}

/// Computes the scrollable inner body max height for a decision/approval card so its top header
/// (level, kind, expiry, minimize button) and bottom action bar always remain visible in-frame.
/// Topic: notifications
pub(crate) fn notice_card_body_max_height(s: &WatchmanState, on_minibar: bool) -> f32 {
    if on_minibar {
        return 220.0;
    }
    let stack_h = notice_stack_max_height(s);
    // Reserve ~130px for card header, divider, action footer, timeout bar, and deck peek/toggle.
    (stack_h - 130.0).clamp(110.0, 420.0)
}

/// Computes the scrollable max height for an expanded `Show details` panel inside a popup card.
/// Topic: notifications
pub(crate) fn notice_detail_max_height(s: &WatchmanState, on_minibar: bool) -> f32 {
    if on_minibar {
        return 130.0;
    }
    let body_h = notice_card_body_max_height(s, false);
    (body_h * 0.62).clamp(90.0, 240.0)
}

/// Breaks long unbroken runs (JSON blobs, Windows paths, URLs, long hashes) into wrappable
/// segments so text inside notification and approval cards NEVER overflows past the card edge.
fn soft_break_long_runs(input: &str, max_run: usize) -> String {
    if max_run < 8 || input.is_empty() {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len() + input.len() / max_run + 4);
    let mut run = 0usize;
    for ch in input.chars() {
        if ch.is_whitespace() {
            out.push(ch);
            run = 0;
            continue;
        }
        out.push(ch);
        run += 1;
        let is_sep = matches!(ch, ',' | ';' | '/' | '\\' | '&' | '?' | '=' | ':' | '|');
        if run >= max_run || (is_sep && run >= (max_run * 2) / 3) {
            out.push(' ');
            run = 0;
        }
    }
    out
}

/* ── 1. Footer Right-Side Minimized Chips Slot (`UsageFooter.tsx`) ───────── */

pub fn footer_minimized_chips(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    let (chips, total_w) = collect_minimized_chips(s, t);
    if chips.is_empty() {
        return None;
    }
    Some(
        row()
            .key("footer-minimized-slot")
            .w(total_w)
            .min_w(total_w)
            .shrink_by(0.0)
            .center_y()
            .gap(4.0)
            .children(chips),
    )
}

fn collect_minimized_chips(s: &WatchmanState, t: &WatchmanTheme) -> (Vec<El>, f32) {
    let now = s.notices_ui.now_unix_secs;
    enum MinEntry {
        Card {
            token: String,
            label: String,
            title: String,
            urgent: bool,
            share: Option<f32>,
        },
        Notice {
            id: u64,
            label: String,
            title: String,
            urgent: bool,
            share: Option<f32>,
        },
    }

    let mut entries: Vec<MinEntry> = Vec::new();
    for card in s.active_owner_cards() {
        if !s.notices_ui.minimized_cards.contains(&card.token) {
            continue;
        }
        let kind = owner_card_kind(&card.source);
        let label = match owner_card_short_clock(card, now) {
            Some(clk) => format!("{kind} · {clk}"),
            None => kind,
        };
        entries.push(MinEntry::Card {
            token: card.token.clone(),
            label,
            title: format!("Restore approval: {}", card.title),
            urgent: true,
            share: owner_card_time_left_share(card, now),
        });
    }
    for n in &s.notices {
        if !n.minimized {
            continue;
        }
        let label = match n.kind {
            NoticeKind::Error => "Error",
            NoticeKind::Offline => "Offline",
            NoticeKind::Warning => "Warning",
            NoticeKind::Approval => "Approval",
            NoticeKind::Success => "Done",
            NoticeKind::Info => "Notice",
        };
        entries.push(MinEntry::Notice {
            id: n.id,
            label: if n.count > 1 {
                format!("{label} x{}", n.count)
            } else {
                label.into()
            },
            title: format!("Restore: {}", n.title),
            urgent: n.is_urgent(),
            share: n.time_left_share(),
        });
    }

    if entries.is_empty() {
        return (Vec::new(), 0.0);
    }

    let overflow_count = entries.len().saturating_sub(MAX_FOOTER_CHIPS);
    let mut overflow_cards: Vec<String> = Vec::new();
    let mut overflow_notices: Vec<u64> = Vec::new();
    for extra in entries.iter().skip(MAX_FOOTER_CHIPS) {
        match extra {
            MinEntry::Card { token, .. } => overflow_cards.push(token.clone()),
            MinEntry::Notice { id, .. } => overflow_notices.push(*id),
        }
    }

    let mut out: Vec<El> = Vec::new();
    let mut total_w: f32 = 0.0;
    for entry in entries.into_iter().take(MAX_FOOTER_CHIPS) {
        if !out.is_empty() {
            total_w += 4.0;
        }
        match entry {
            MinEntry::Card {
                token,
                label,
                title,
                urgent,
                share,
            } => {
                total_w += footer_chip_width(&label);
                let tok = token.clone();
                out.push(footer_minimized_chip(
                    t,
                    format!("footer-chip-card-{token}"),
                    label,
                    title,
                    urgent,
                    share,
                    move |st: &mut WatchmanState| st.restore_card(tok.clone()),
                ));
            }
            MinEntry::Notice {
                id,
                label,
                title,
                urgent,
                share,
            } => {
                total_w += footer_chip_width(&label);
                out.push(footer_minimized_chip(
                    t,
                    format!("footer-chip-notice-{id}"),
                    label,
                    title,
                    urgent,
                    share,
                    move |st: &mut WatchmanState| st.restore_notice(id),
                ));
            }
        }
    }

    if overflow_count > 0 {
        let ov_label = format!("+{overflow_count}");
        if !out.is_empty() {
            total_w += 4.0;
        }
        total_w += footer_chip_width(&ov_label);
        out.push(footer_minimized_chip(
            t,
            "footer-chip-overflow",
            ov_label,
            format!("{overflow_count} more minimized — click to restore"),
            false,
            None,
            move |st: &mut WatchmanState| {
                for tok in &overflow_cards {
                    st.restore_card(tok.clone());
                }
                for nid in &overflow_notices {
                    st.restore_notice(*nid);
                }
            },
        ));
    }

    (out, total_w)
}

/// Solid opaque popup card backing matching in-app `NoticeStack` (`bg-background-base/95`)
/// so MiniBar and expanded popups share the exact same crisp card color and are NEVER transparent
/// over desktop windows or wallpapers.
pub fn opaque_popup_surface(t: &WatchmanTheme, radius: f32, content: El) -> El {
    let solid_bg = if t.dark {
        t.window_bg.alpha(0.96)
    } else {
        t.window_bg.alpha(0.98)
    };
    let backed = el()
        .w_full()
        .radius(radius)
        .clip_rounded(radius)
        .fill(solid_bg)
        .child(content);
    glass_floating(t, radius, backed)
}

/* ── 2. Unified Bottom-Right `NoticeStack` Overlay (`NoticeStack.tsx`) ───── */

/// Renders the unified bottom-right notification and approval stack bounded to the window frame.
/// Topic: notifications
pub fn notice_stack_overlay(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> Option<El> {
    let visible_cards: Vec<&OwnerCard> = s
        .active_owner_cards()
        .into_iter()
        .filter(|c| {
            !s.notices_ui.minimized_cards.contains(&c.token) && !s.is_card_claimed_inline(c)
        })
        .collect();
    let visible_notices: Vec<&NoticeItem> = s.notices.iter().filter(|n| !n.minimized).collect();

    // On pages without a footer (Settings), minimized chips wait right under the stack
    let fallback_chips = if s.settings_open {
        collect_minimized_chips(s, t).0
    } else {
        Vec::new()
    };

    let total_visible = visible_cards.len() + visible_notices.len();
    if total_visible == 0 && fallback_chips.is_empty() {
        return None;
    }

    let expanded = s.notices_ui.stack_expanded && total_visible > 1;
    let older = total_visible.saturating_sub(1);
    let stack_max_h = notice_stack_max_height(s);
    let detail_max_h = notice_detail_max_height(s, false);

    // Build unified newest-first list (index 0 = NEWEST in front, index 1.. = older behind):
    // Pending approval cards take front-most priority (newest first), followed by notices (newest first).
    let mut slots: Vec<El> = Vec::with_capacity(total_visible);
    for c in visible_cards.iter().rev() {
        slots.push(decision_card_view(s, c, t, kit, 408.0, false));
    }
    for n in visible_notices.iter().rev() {
        slots.push(error_toast_card_bounded(n, t, detail_max_h));
    }

    let mut stack = col()
        .key("watchman-notice-stack")
        .w(408.0)
        .max_w(408.0)
        .max_h(stack_max_h)
        .gap(6.0);

    if total_visible > 0 {
        if expanded {
            let header_bar = row()
                .w_full()
                .center_y()
                .justify_end()
                .gap(4.0)
                .child(icon_button(
                    t,
                    "notice-stack-toggle",
                    &ic::CHEVRON_DOWN,
                    "Stack cards behind each other",
                    24.0,
                    false,
                    false,
                    |st: &mut WatchmanState| {
                        st.notices_ui.stack_expanded = false;
                    },
                ));
            let expanded_list_max_h = (stack_max_h - 32.0).max(120.0);
            let mut list = col()
                .key("notice-stack-expanded-list")
                .w_full()
                .max_h(expanded_list_max_h)
                .scroll(ScrollSpec::default())
                .gap(8.0);
            for card_el in slots {
                list = list.child(card_el);
            }
            stack = stack.child(header_bar).child(list);
        } else {
            // TRUE Playing-Card Deck:
            // Older cards sit directly BEHIND the front card in the same spot, with ONLY a tight
            // 7px physical card edge peeking behind the top edge (slightly narrower & darker —
            // ZERO text lines sticking out!). Clicking any peeking card edge opens all cards.
            let mut iter = slots.into_iter();
            let front_opt = iter.next();
            let back_count = iter.len().min(2);
            const PEEK_STEP: f32 = 7.0;
            let peek_total = back_count as f32 * PEEK_STEP;

            let mut deck = el().key("notice-deck").w_full();

            // Paint furthest-back card FIRST, then closer back card, then NEWEST front card LAST
            for rev_idx in (0..back_count).rev() {
                let depth = rev_idx + 1; // 1 = directly behind front, 2 = furthest behind
                let inset = (depth as f32) * 9.0;
                let back_w = (408.0 - inset * 2.0).max(340.0);
                let y_off = ((back_count - depth) as f32) * PEEK_STEP;
                let card_bg = if t.dark {
                    t.window_bg.alpha(0.90 - (depth as f32) * 0.08)
                } else {
                    t.window_bg.alpha(0.94 - (depth as f32) * 0.06)
                };

                // Full card body extending behind the front card; its exposed top 7px edge is clickable
                let back_body = col()
                    .w_full()
                    .h(84.0)
                    .fill(card_bg)
                    .child(
                        el().key(format!("notice-deck-back-{rev_idx}"))
                            .role("button")
                            .label("Open stacked notifications")
                            .help(format!("Click to open all {total_visible} notifications"))
                            .w_full()
                            .h(PEEK_STEP + 2.0)
                            .hover(t.content.alpha(0.08))
                            .on_press(|st: &mut WatchmanState| {
                                st.notices_ui.stack_expanded = true;
                            }),
                    );

                deck = deck.child(
                    el().key(format!("notice-deck-back-wrap-{rev_idx}"))
                        .absolute(inset, y_off)
                        .w(back_w)
                        .h(84.0)
                        .child(glass_floating(t, 10.0, back_body)),
                );
            }

            // Paint NEWEST front card LAST so it physically covers the cards tucked behind it
            if let Some(front_el) = front_opt {
                let front_opaque_wrap = el()
                    .key("notice-deck-front-wrap")
                    .w_full()
                    .radius(10.0)
                    .clip_rounded(10.0)
                    .fill(if t.dark {
                        t.window_bg.alpha(0.95)
                    } else {
                        t.window_bg.alpha(0.97)
                    })
                    .child(front_el);
                deck = deck.child(el().w_full().pt(peek_total).child(front_opaque_wrap));
            }

            stack = stack.child(deck);

            // Compact icon-only toggle (no text line!) when multiple cards are stacked
            if older > 0 {
                stack = stack.child(
                    row().w_full().justify_end().child(icon_button(
                        t,
                        "notice-stack-toggle",
                        &ic::LAYERS,
                        format!("Open all {total_visible} notifications"),
                        24.0,
                        false,
                        false,
                        |st: &mut WatchmanState| {
                            st.notices_ui.stack_expanded = true;
                        },
                    )),
                );
            }
        }
    }

    if !fallback_chips.is_empty() {
        stack = stack.child(
            row()
                .key("notice-stack-fallback-chips")
                .w_full()
                .justify_end()
                .gap(4.0)
                .children(fallback_chips),
        );
    }

    // Sits directly above the footer (`42px`) on main pages, `12px` in Settings (`El::pin(l,t,r,b)`)
    let bottom_pad = if s.settings_open { 12.0 } else { 42.0 };
    Some(
        el().key("watchman-notice-anchor")
            .pin(None, None, Some(12.0), Some(bottom_pad))
            .child(stack),
    )
}

/* ── 3. Error / Info Notification Card (`ErrorToasts.tsx` 1:1) ───────────── */

/// Renders an opaque error, warning, info, or success toast card in the notice stack.
/// Topic: notifications
pub fn error_toast_card(item: &NoticeItem, t: &WatchmanTheme) -> El {
    error_toast_card_bounded(item, t, 220.0)
}

/// Renders a notification toast card with bounded scrollable title and detail containers.
/// Topic: notifications
fn error_toast_card_bounded(item: &NoticeItem, t: &WatchmanTheme, detail_max_h: f32) -> El {
    let id = item.id;
    let (glyph, accent): (&'static Icon, _) = match item.kind {
        NoticeKind::Info => (&ic::INFO, t.content_secondary),
        NoticeKind::Success => (&ic::CHECK_CIRCLE, t.sage),
        NoticeKind::Warning => (&ic::ALERT_TRIANGLE, t.skill),
        NoticeKind::Error => (&ic::ALERT_TRIANGLE, t.danger),
        NoticeKind::Approval => (&ic::SHIELD, t.accent),
        NoticeKind::Offline => (&ic::WIFI_OFF, t.skill),
    };

    let safe_title = soft_break_long_runs(&item.title, 26);

    let mut header_col = col()
        .grow(1.0)
        .min_w(0.0)
        .clip_x()
        .gap(4.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .gap(6.0)
                .child(
                    el().grow(1.0)
                        .min_w(0.0)
                        .max_h(112.0)
                        .scroll(ScrollSpec::default())
                        .clip_x()
                        .child(
                            text(safe_title)
                                .font(typo::label())
                                .color(t.content)
                                .w_full()
                                .wrap(),
                        ),
                )
                .children((item.count > 1).then(|| {
                    text(format!("x{}", item.count))
                        .font(typo::badge())
                        .color(t.content_faint)
                }))
                .children(
                    item.source
                        .as_ref()
                        .map(|src| badge(t, src.clone(), t.content_faint)),
                ),
        );

    if item.detail.is_some() {
        let toggle_lbl = if item.detail_open {
            "Hide details"
        } else {
            "Show details"
        };
        header_col = header_col.child(
            row()
                .key(format!("notice-more-{id}"))
                .role("button")
                .label(toggle_lbl)
                .on_press(move |st: &mut WatchmanState| st.toggle_notice_detail(id))
                .child(text(toggle_lbl).font(typo::badge()).color(t.accent)),
        );
    }

    let detail_panel = item
        .detail
        .as_ref()
        .filter(|_| item.detail_open)
        .map(|detail| {
            let safe_detail = soft_break_long_runs(detail, 40);
            el().key(format!("notice-detail-{id}"))
                .w_full()
                .min_w(0.0)
                .px(11.0)
                .pb(10.0)
                .clip_x()
                .child(neu_inset(
                    el().w_full()
                        .min_w(0.0)
                        .max_h(detail_max_h)
                        .scroll(ScrollSpec::default())
                        .padding(8.0)
                        .clip_x()
                        .child(
                            text(safe_detail)
                                .font(typo::small())
                                .color(t.content_muted)
                                .w_full()
                                .wrap(),
                        ),
                    t,
                    6.0,
                ))
        });

    let card_inner = col()
        .w_full()
        .min_w(0.0)
        .clip_x()
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .padding(11.0)
                .gap(9.0)
                .items_start()
                .child(neu_inset(
                    el().size(26.0, 26.0)
                        .shrink_by(0.0)
                        .center()
                        .child(glass_icon(t, glyph, 14.0, accent)),
                    t,
                    dim::RADIUS_CHIP,
                ))
                .child(header_col)
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(3.0)
                        .child(minimize_button(t, format!("notice-min-{id}"), move |st: &mut WatchmanState| {
                            st.minimize_notice(id);
                        }))
                        .child(icon_button(
                            t,
                            format!("notice-dismiss-{id}"),
                            &ic::CLOSE,
                            "Close",
                            22.0,
                            false,
                            false,
                            move |st: &mut WatchmanState| st.dismiss_notice(id),
                        )),
                ),
        )
        .children(detail_panel)
        .children(item.time_left_share().map(|sh| timeout_bar(t, sh, 2.5, 408.0)));

    el().key(format!("notice-card-{id}"))
        .w_full()
        .clip_x()
        .child(opaque_popup_surface(t, 12.0, card_inner))
}

/// Whose move a decision card is on, matching `decisionCards.ts::cardMove` 1:1.
/// Topic: notifications
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OwnerCardMove {
    Proxy,
    Exchange,
    Owner,
}

/// Sources the engine's proxy (`guard/proxy.rs`) intentionally never reviews because only the
/// owner may decide them (`decisionCards.ts::OWNER_ONLY_SOURCES`).
const OWNER_ONLY_SOURCES: &[&str] = &[
    "proxy",
    "proxy-ask",
    "commit-adopt",
    "commit-integration",
    "commit-hooks",
    "privacy_vault",
    "crypto_payment",
];

/// Returns the configured Proxy authority level (`0..=3`) for a card's project.
/// Topic: notifications
pub(crate) fn proxy_authority_level_for(s: &WatchmanState, project: &str) -> u8 {
    if let Some(brief) = s.auto.proxy_config.briefs.iter().find(|b| {
        b.project == project || watchman_engine::same_project_ref(&b.project, project)
    }) {
        let dec = brief.decision.as_ref();
        let mode = dec.map(|d| d.mode.as_str()).unwrap_or("off");
        let sev = dec.map(|d| d.auto_max_severity).unwrap_or(0);
        return watchman_engine::authority_from_decision(mode, sev, brief.paused);
    }
    if s.current_project()
        .is_some_and(|p| watchman_engine::same_project_ref(&p.path, project))
    {
        return s.proxy_level.as_u8();
    }
    0
}

/// Computes whose move a decision card is on (`decisionCards.ts::cardMove` 1:1):
/// - `Proxy` ("Proxy is on it") while Proxy watches the project and has not reviewed it yet
///   (except owner-only sources, with `commit-integration` handled by Proxy at Level 3).
/// - `Exchange` ("Proxy ↔ agent · N/4") while Proxy and the agent are in a revision exchange.
/// - `Owner` ("Your call") once Proxy escalated it, on owner-only cards, or when no Proxy watches.
///
/// Topic: notifications
pub(crate) fn owner_card_move(
    card: &OwnerCard,
    proxy_watching: bool,
    proxy_level: u8,
) -> OwnerCardMove {
    let owner_only = OWNER_ONLY_SOURCES.contains(&card.source.as_str())
        && !(proxy_level >= 3 && card.source == "commit-integration");
    if !card.proxy_reviewed && !owner_only && proxy_watching {
        return OwnerCardMove::Proxy;
    }
    if card.proxy_reviewed && card.round > 0 {
        return OwnerCardMove::Exchange;
    }
    OwnerCardMove::Owner
}

/// Formats the decision-card move badge matching `decisionCards.ts::moveLabel` 1:1.
/// Topic: notifications
pub(crate) fn owner_card_move_label(
    card: &OwnerCard,
    proxy_watching: bool,
    proxy_level: u8,
) -> (OwnerCardMove, String) {
    let mv = owner_card_move(card, proxy_watching, proxy_level);
    let label = match mv {
        OwnerCardMove::Proxy => "Proxy is on it".to_string(),
        OwnerCardMove::Exchange => format!("Proxy ↔ agent · {}/4", card.round),
        OwnerCardMove::Owner => "Your call".to_string(),
    };
    (mv, label)
}

/* ── 4. Engine Decision / Approval Card (`DecisionCard.tsx` 1:1) ─────────── */

/// Renders an interactive single-row owner approval or proxy decision card.
/// Topic: notifications
pub fn decision_card_view(
    s: &WatchmanState,
    card: &OwnerCard,
    t: &WatchmanTheme,
    kit: &Kit,
    width_px: f32,
    on_minibar: bool,
) -> El {
    let now = s.notices_ui.now_unix_secs;
    let level = owner_card_authority_level(card.severity);
    let level_col = match level {
        3 => t.danger,
        2 => t.accent,
        _ => t.content_muted,
    };
    let kind = owner_card_kind(&card.source);
    let expiry_txt = owner_card_expires_in(card, now);
    let share = owner_card_time_left_share(card, now);
    let running_out = share.is_some_and(|sh| sh < TIMEOUT_RUNNING_OUT);
    let busy = s.notices_ui.card_busy_token.as_deref() == Some(card.token.as_str());
    let detail_open = s.notices_ui.card_detail_open.contains(&card.token);
    let revising = s.notices_ui.card_revising_token.as_deref() == Some(card.token.as_str());
    let err_note = s
        .notices_ui
        .card_error_note
        .as_ref()
        .filter(|(tok, _)| tok == &card.token)
        .map(|(_, msg)| msg.clone());

    let tok_min = card.token.clone();
    let tok_det = card.token.clone();
    let tok_app = card.token.clone();
    let tok_dis = card.token.clone();
    let tok_inf = card.token.clone();
    let tok_rev = card.token.clone();
    let tok_send = card.token.clone();
    let tok_enter = card.token.clone();
    let pin_req = card.pin_required;

    let key_prefix = if on_minibar { "bar-card" } else { "card" };
    let proj_lbl = if card.project.is_empty() {
        String::new()
    } else {
        project_short_label(&card.project)
    };

    let proxy_ask = card.source == "proxy-ask";
    let in_words = proxy_ask && card.questions.is_empty();
    // Compute 1:1 `decisionCards.ts::cardMove` badge ("Proxy is on it" / "Proxy ↔ agent · N/4" /
    // "Your call"). Replacing the old `card.held && !card.proxy_reviewed` check, which was dead
    // code because `active_owner_cards()` filters out `held` cards, causing every popup to show
    // "Your call" even while Proxy was watching and reviewing the card first.
    let proxy_watching = s.is_proxy_on_for(&card.project);
    let proxy_lvl = proxy_authority_level_for(s, &card.project);
    let (card_mv, move_lbl) = owner_card_move_label(card, proxy_watching, proxy_lvl);
    let move_col = match card_mv {
        OwnerCardMove::Owner => t.accent,
        OwnerCardMove::Proxy | OwnerCardMove::Exchange => t.content_muted,
    };
    let origin_session: Option<(String, String)> = (!card.session_id.trim().is_empty())
        .then(|| {
            s.sessions
                .iter()
                .find(|sess| {
                    sess.id == card.session_id.trim()
                        || sess.provider_session_id.as_deref() == Some(card.session_id.trim())
                })
                .map(|sess| (sess.id.clone(), sess.title.clone()))
        })
        .flatten();
    let meta_right = match (&origin_session, proj_lbl.is_empty()) {
        (Some((_, title)), false) => format!("{title} · {proj_lbl}"),
        (Some((_, title)), true) => title.clone(),
        (None, false) => proj_lbl.clone(),
        (None, true) => String::new(),
    };

    // Meta row: Level + Kind + Move badge (Proxy reviewing / Your call) + Expiry countdown + Minimize (−)
    let meta_row = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(6.0)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(6.0)
                .child(
                    text(format!("LEVEL {level}"))
                        .font(typo::badge())
                        .color(level_col),
                )
                .child(text(kind).font(typo::badge()).color(t.content_muted).truncate())
                .child(badge(t, move_lbl, move_col))
                .children(expiry_txt.map(|exp| {
                    text(exp)
                        .font(typo::badge())
                        .color(if running_out { t.danger } else { t.content_faint })
                        .truncate()
                })),
        )
        .child(minimize_button(
            t,
            format!("{key_prefix}-min-{}", card.token),
            move |st: &mut WatchmanState| {
                if on_minibar {
                    st.notices_ui.bar_set_aside_cards.insert(tok_min.clone());
                    st.sync_minibar_window_geometry();
                } else {
                    st.minimize_card(tok_min.clone());
                }
            },
        ));

    // Details collapsible section
    let mut details_parts: Vec<String> = Vec::new();
    if !card.detail.trim().is_empty() {
        details_parts.push(card.detail.trim().to_string());
    }
    if !card.proxy_note.trim().is_empty() {
        details_parts.push(format!("Proxy: {}", card.proxy_note.trim()));
    }
    let combined_details = details_parts.join("\n\n");

    let body_max_h = notice_card_body_max_height(s, on_minibar);
    let detail_max_h = notice_detail_max_height(s, on_minibar);

    let details_el = (!combined_details.is_empty()).then(|| {
        if detail_open {
            let safe_details = soft_break_long_runs(&combined_details, 40);
            col()
                .w_full()
                .min_w(0.0)
                .clip_x()
                .gap(4.0)
                .child(neu_inset(
                    el().w_full()
                        .min_w(0.0)
                        .max_h(detail_max_h)
                        .scroll(ScrollSpec::default())
                        .padding(8.0)
                        .clip_x()
                        .child(
                            text(safe_details)
                                .font(typo::small())
                                .color(t.content_secondary)
                                .w_full()
                                .selectable(true)
                                .wrap(),
                        ),
                    t,
                    6.0,
                ))
                .child(
                    row()
                        .key(format!("{key_prefix}-det-{}", card.token))
                        .role("button")
                        .label("Hide details")
                        .on_press(move |st: &mut WatchmanState| st.toggle_card_detail(tok_det.clone()))
                        .child(text("Hide details").font(typo::badge()).color(t.accent)),
                )
        } else {
            row()
                .key(format!("{key_prefix}-det-{}", card.token))
                .role("button")
                .label("Show details")
                .on_press(move |st: &mut WatchmanState| st.toggle_card_detail(tok_det.clone()))
                .child(text("Show details").font(typo::badge()).color(t.accent))
        }
    });

    let pin_el = pin_req.then(|| {
        glass_input(
            t,
            kit,
            format!("{key_prefix}-pin-{}", card.token),
            &s.notices_ui.card_pin_input,
            "Enter your PIN…",
            Some(&ic::LOCK),
            |st: &mut WatchmanState| &mut st.notices_ui.card_pin_input,
        )
    });

    let title_el = if let Some((orig_sid, orig_title)) = origin_session {
        el().key(format!("{key_prefix}-open-chat-{}", card.token))
            .role("button")
            .help(format!("Open chat: {orig_title}"))
            .w_full()
            .on_press(move |st: &mut WatchmanState| {
                st.page = crate::state::Page::Workspace;
                st.settings_open = false;
                if let Some(tab_id) = st
                    .ws_tabs
                    .tabs
                    .iter()
                    .find(|tab| tab.session_id.as_deref() == Some(orig_sid.as_str()))
                    .map(|tab| tab.id.clone())
                {
                    st.select_workspace_tab(&tab_id);
                } else if let Some(pos) = st.sessions.iter().position(|x| x.id == orig_sid) {
                    st.active_session = pos;
                    if let Some(ss) = st.sessions.get_mut(pos) {
                        ss.status_done = false;
                    }
                    if let Some(tab) = st.active_workspace_tab_mut() {
                        tab.session_id = Some(orig_sid.clone());
                        tab.browser_tab_id = None;
                    }
                    st.ws.active_viewer = None;
                }
            })
            .child(
                text(soft_break_long_runs(&card.title, 36))
                    .font(typo::body_medium())
                    .color(t.content)
                    .w_full()
                    .wrap(),
            )
    } else {
        text(soft_break_long_runs(&card.title, 36))
            .font(typo::body_medium())
            .color(t.content)
            .w_full()
            .selectable(true)
            .wrap()
    };

    let tok_words_enter = card.token.clone();
    let words_el = in_words.then(|| {
        el().w_full()
            .min_w(0.0)
            .on_key(move |st: &mut WatchmanState, ev, _| {
                if ev.key == Key::Enter {
                    let ans = st.notices_ui.card_revise_input.text.trim().to_string();
                    if !ans.is_empty() {
                        let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                        st.decide_floating_card_action(tok_words_enter.clone(), "change", ans, pin);
                    }
                    return true;
                }
                false
            })
            .child(glass_input(
                t,
                kit,
                format!("{key_prefix}-words-{}", card.token),
                &s.notices_ui.card_revise_input,
                "Type your answer…",
                None,
                |st: &mut WatchmanState| &mut st.notices_ui.card_revise_input,
            ))
    });

    // Pinned card header (never pushed out of the window frame even on giant descriptions/questions).
    let card_header = col()
        .w_full()
        .min_w(0.0)
        .px(12.0)
        .pt(12.0)
        .pb(4.0)
        .gap(4.0)
        .child(meta_row)
        .children((!meta_right.is_empty()).then(|| {
            text(meta_right)
                .font(typo::badge())
                .color(t.content_faint)
                .truncate()
        }));

    // Action footer (`DecisionCard.tsx` 1:1 — strictly SINGLE horizontal row, never wraps onto
    // a 2nd line; secondary actions use crisp icons with tooltips and shrink responsively):
    let compact_card = width_px < 300.0;
    let actions = if in_words {
        let tok_wsend = card.token.clone();
        row()
            .w_full()
            .min_w(0.0)
            .clip_x()
            .px(10.0)
            .py(7.0)
            .center_y()
            .justify_between()
            .gap(6.0)
            .child(button(
                t,
                format!("{key_prefix}-wsend-{}", card.token),
                if busy {
                    "…"
                } else if compact_card {
                    ""
                } else {
                    "Send answer"
                },
                ButtonKind::Primary,
                ButtonSize::Xs,
                Some(&ic::CHECK),
                None,
                Some("Send answer"),
                move |st: &mut WatchmanState| {
                    let ans = st.notices_ui.card_revise_input.text.trim().to_string();
                    if !ans.is_empty() {
                        let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                        st.decide_floating_card_action(tok_wsend.clone(), "change", ans, pin);
                    }
                },
            ))
            .child(if compact_card {
                icon_button(
                    t,
                    format!("{key_prefix}-wchat-{}", card.token),
                    &ic::MESSAGE_SQUARE,
                    "Answer in the chat",
                    24.0,
                    false,
                    false,
                    move |st: &mut WatchmanState| {
                        let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                        st.decide_floating_card_action(tok_dis.clone(), "dismiss", String::new(), pin);
                    },
                )
            } else {
                button(
                    t,
                    format!("{key_prefix}-wchat-{}", card.token),
                    "In chat",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::MESSAGE_SQUARE),
                    None,
                    Some("Answer in the chat"),
                    move |st: &mut WatchmanState| {
                        let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                        st.decide_floating_card_action(tok_dis.clone(), "dismiss", String::new(), pin);
                    },
                )
            })
    } else {
        row()
            .w_full()
            .min_w(0.0)
            .clip_x()
            .px(10.0)
            .py(7.0)
            .center_y()
            .justify_between()
            .gap(6.0)
            .child(
                row()
                    .shrink_by(0.0)
                    .center_y()
                    .gap(5.0)
                    .child(button(
                        t,
                        format!("{key_prefix}-approve-{}", card.token),
                        if busy {
                            "…"
                        } else if compact_card {
                            ""
                        } else {
                            "Approve"
                        },
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::CHECK),
                        None,
                        Some("Approve"),
                        move |st: &mut WatchmanState| {
                            let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                            st.decide_floating_card_action(
                                tok_app.clone(),
                                "approve",
                                String::new(),
                                pin,
                            );
                        },
                    ))
                    .child(button(
                        t,
                        format!("{key_prefix}-dismiss-{}", card.token),
                        if compact_card { "" } else { "Dismiss" },
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::CLOSE),
                        None,
                        Some("Dismiss"),
                        move |st: &mut WatchmanState| {
                            let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                            st.decide_floating_card_action(
                                tok_dis.clone(),
                                "dismiss",
                                String::new(),
                                pin,
                            );
                        },
                    )),
            )
            .children((!on_minibar).then(|| {
                row()
                    .shrink_by(0.0)
                    .center_y()
                    .gap(4.0)
                    .child(icon_button(
                        t,
                        format!("{key_prefix}-revise-{}", card.token),
                        &ic::PEN_LINE,
                        "Revise with note…",
                        24.0,
                        revising,
                        false,
                        move |st: &mut WatchmanState| {
                            if st.notices_ui.card_revising_token.as_deref()
                                == Some(tok_rev.as_str())
                            {
                                st.notices_ui.card_revising_token = None;
                            } else {
                                st.notices_ui.card_revising_token = Some(tok_rev.clone());
                            }
                        },
                    ))
                    .child(icon_button(
                        t,
                        format!("{key_prefix}-info-{}", card.token),
                        &ic::HELP_CIRCLE,
                        "What is it? (explain this request)",
                        24.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| {
                            let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                            st.decide_floating_card_action(
                                tok_inf.clone(),
                                "info",
                                String::new(),
                                pin,
                            );
                        },
                    ))
            }))
    };

    let revise_row = (revising && !on_minibar).then(|| {
        col()
            .w_full()
            .child(glass_divider(t))
            .child(
                row()
                    .w_full()
                    .px(12.0)
                    .py(8.0)
                    .center_y()
                    .gap(6.0)
                    .child(
                        el().grow(1.0)
                            .min_w(0.0)
                            .on_key(move |st: &mut WatchmanState, ev, _| {
                                if ev.key == Key::Enter {
                                    let note = st.notices_ui.card_revise_input.text.trim().to_string();
                                    if !note.is_empty() {
                                        let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                                        st.decide_floating_card_action(tok_enter.clone(), "change", note, pin);
                                    }
                                    return true;
                                }
                                false
                            })
                            .child(glass_input(
                                t,
                                kit,
                                format!("{key_prefix}-revise-in-{}", card.token),
                                &s.notices_ui.card_revise_input,
                                "What should change, in your words…",
                                None,
                                |st: &mut WatchmanState| &mut st.notices_ui.card_revise_input,
                            )),
                    )
                    .child(button(
                        t,
                        format!("{key_prefix}-revise-send-{}", card.token),
                        "Send",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::CHECK),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            let note = st.notices_ui.card_revise_input.text.trim().to_string();
                            if !note.is_empty() {
                                let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                                st.decide_floating_card_action(tok_send.clone(), "change", note, pin);
                            }
                        },
                    )),
            )
    });

    let card_inner = if !card.questions.is_empty() {
        let q_scroll = col()
            .key(format!("{key_prefix}-qscroll-{}", card.token))
            .w_full()
            .min_w(0.0)
            .max_h(body_max_h)
            .scroll(ScrollSpec::default())
            .child(
                col()
                    .w_full()
                    .min_w(0.0)
                    .px(12.0)
                    .pt(2.0)
                    .pb(6.0)
                    .gap(6.0)
                    .child(title_el)
                    .children(details_el)
                    .children(err_note.map(|msg| {
                        text(soft_break_long_runs(&msg, 40))
                            .font(typo::small())
                            .color(t.content_muted)
                            .w_full()
                            .wrap()
                    })),
            )
            .child(crate::pages::workspace::question_card::owner_question_form(
                s,
                card,
                t,
                kit,
                key_prefix,
                on_minibar,
            ));
        col()
            .w_full()
            .min_w(0.0)
            .clip_x()
            .child(card_header)
            .child(q_scroll)
            .children(share.map(|sh| timeout_bar(t, sh, 4.0, width_px)))
    } else {
        // Scrollable inner body bounded to the app frame so long titles or details scroll
        // cleanly inside the popup while header & action buttons remain always visible.
        let body = col()
            .key(format!("{key_prefix}-scroll-body-{}", card.token))
            .w_full()
            .min_w(0.0)
            .max_h(body_max_h)
            .scroll(ScrollSpec::default())
            .px(12.0)
            .pt(2.0)
            .pb(10.0)
            .gap(6.0)
            .child(title_el)
            .children(details_el)
            .children(words_el)
            .children(pin_el)
            .children(err_note.map(|msg| {
                text(soft_break_long_runs(&msg, 40))
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .wrap()
            }));
        col()
            .w_full()
            .min_w(0.0)
            .clip_x()
            .child(card_header)
            .child(body)
            .child(glass_divider(t))
            .child(actions)
            .children(revise_row)
            .children(share.map(|sh| timeout_bar(t, sh, 4.0, width_px)))
    };

    // Exact 1:1 `BarPopups.tsx` (`bg-background-base/95`) + in-app `NoticeStack`:
    // ALWAYS use the same solid opaque floating card surface on MiniBar AND in-app (NEVER transparent!).
    let wrapped = opaque_popup_surface(t, 12.0, card_inner);

    el().key(format!("{key_prefix}-{}", card.token))
        .w_full()
        .child(wrapped)
}

/// Compact MiniBar notification card (`BarPopups.tsx` 1:1) for Error/Info toasts above the floating bar.
pub fn minibar_notice_card(item: &NoticeItem, t: &WatchmanTheme, width_px: f32) -> El {
    let id = item.id;
    let (glyph, accent): (&'static Icon, _) = match item.kind {
        NoticeKind::Info => (&ic::INFO, t.content_secondary),
        NoticeKind::Success => (&ic::CHECK_CIRCLE, t.sage),
        NoticeKind::Warning => (&ic::ALERT_TRIANGLE, t.skill),
        NoticeKind::Error => (&ic::ALERT_TRIANGLE, t.danger),
        NoticeKind::Approval => (&ic::SHIELD, t.accent),
        NoticeKind::Offline => (&ic::WIFI_OFF, t.skill),
    };

    let inner = col()
        .w_full()
        .child(
            row()
                .w_full()
                .padding(10.0)
                .gap(8.0)
                .items_start()
                .child(glass_icon(t, glyph, 14.0, accent))
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .clip_x()
                        .gap(2.0)
                        .child(
                            text(soft_break_long_runs(&item.title, 26))
                                .font(typo::small())
                                .color(t.content)
                                .w_full()
                                .wrap(),
                        )
                        .children(item.detail.as_ref().map(|d| {
                            text(soft_break_long_runs(d, 34))
                                .font(typo::badge())
                                .color(t.content_muted)
                                .w_full()
                                .truncate()
                        })),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(3.0)
                        .child(minimize_button(t, format!("bar-notice-min-{id}"), move |st: &mut WatchmanState| {
                            st.notices_ui.bar_set_aside_notices.insert(id);
                            st.sync_minibar_window_geometry();
                        }))
                        .child(icon_button(
                            t,
                            format!("bar-notice-x-{id}"),
                            &ic::CLOSE,
                            "Dismiss",
                            20.0,
                            false,
                            false,
                            move |st: &mut WatchmanState| {
                                st.dismiss_notice(id);
                                st.sync_minibar_window_geometry();
                            },
                        )),
                ),
        )
        .children(item.time_left_share().map(|sh| timeout_bar(t, sh, 2.5, width_px)));

    el().key(format!("bar-notice-{id}"))
        .w_full()
        .child(opaque_popup_surface(t, 10.0, inner))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn popup_heights_always_stay_inside_window_frame() {
        let mut s = WatchmanState::default();
        for &(w, h) in &[(960.0_f32, 480.0_f32), (1280.0, 720.0), (1920.0, 1080.0)] {
            s.composer_voice.window_size = Some([w, h]);
            s.settings_open = false;
            let stack_h = notice_stack_max_height(&s);
            let body_h = notice_card_body_max_height(&s, false);
            let detail_h = notice_detail_max_height(&s, false);
            assert!(
                stack_h + 42.0 < h,
                "stack ({stack_h}) + footer must stay strictly below window height ({h})"
            );
            assert!(
                body_h < stack_h,
                "card body max height ({body_h}) must leave headroom for pinned header + footer inside stack ({stack_h})"
            );
            assert!(
                detail_h <= body_h,
                "expanded detail height ({detail_h}) must fit within body ({body_h})"
            );
        }
    }

    /// Verifies 1:1 `decisionCards.ts::cardMove` / `moveLabel` transitions across Proxy review,
    /// Proxy ↔ agent exchange, owner escalation, owner-only sources, and Level 3 commit-integration.
    /// Topic: tests
    #[test]
    fn owner_card_move_matches_old_proxy_first_lifecycle() {
        let mut guard_card = OwnerCard {
            token: "t1".into(),
            source: "guard".into(),
            project: "D:/Projects/Watchman-RUST".into(),
            proxy_reviewed: false,
            round: 0,
            ..Default::default()
        };
        assert_eq!(
            owner_card_move_label(&guard_card, true, 3),
            (OwnerCardMove::Proxy, "Proxy is on it".into())
        );
        guard_card.proxy_reviewed = true;
        guard_card.round = 2;
        assert_eq!(
            owner_card_move_label(&guard_card, true, 3),
            (OwnerCardMove::Exchange, "Proxy ↔ agent · 2/4".into())
        );
        guard_card.round = 0;
        assert_eq!(
            owner_card_move_label(&guard_card, true, 3),
            (OwnerCardMove::Owner, "Your call".into())
        );

        let proxy_ask = OwnerCard {
            token: "t2".into(),
            source: "proxy-ask".into(),
            proxy_reviewed: false,
            ..Default::default()
        };
        assert_eq!(
            owner_card_move_label(&proxy_ask, true, 3),
            (OwnerCardMove::Owner, "Your call".into())
        );

        let commit_int = OwnerCard {
            token: "t3".into(),
            source: "commit-integration".into(),
            proxy_reviewed: false,
            ..Default::default()
        };
        assert_eq!(
            owner_card_move_label(&commit_int, true, 3),
            (OwnerCardMove::Proxy, "Proxy is on it".into())
        );
        assert_eq!(
            owner_card_move_label(&commit_int, true, 2),
            (OwnerCardMove::Owner, "Your call".into())
        );
    }
}
