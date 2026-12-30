//! Native Rune renderer for `EmailDocument` (`watchman_engine::parse_email_document`):
//! renders rich HTML emails (headings, inline bold/italic/code/clickable links, styled CTA
//! buttons, real HTML tables, blockquotes, lists, image cards, code blocks, dividers) and
//! plain-text / multipart emails cleanly inside Watchman's liquid-glass surface.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use watchman_engine::{EmailBlock, EmailDocument, EmailSpan};
use watchman_icons as ic;
// Import `wrap_row` so email link chips wrap cleanly across lines instead of clipping right.
use watchman_kit::{
    ButtonKind, ButtonSize, button, glass_divider, glass_icon, wrap_row,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

/// Renders either rich HTML blocks or wrapped selectable plain text when `plain_only` is toggled.
/// Topic: inbox email rendering
pub fn render_document(doc: &EmailDocument, t: &WatchmanTheme, plain_only: bool) -> El {
    // When Plain mode is selected on an HTML email, display wrapped clean plain text instead of HTML blocks.
    if plain_only && !doc.plain_text.trim().is_empty() {
        let clean = sanitize_paragraph_for_wrap(&doc.plain_text, true);
        return text(clean)
            .font(typo::body())
            .color(t.content)
            .w_full()
            .selectable(true)
            .wrap();
    }
    render_blocks(&doc.blocks, t, plain_only)
}

/// Renders parsed email AST blocks (headings, paragraphs, quotes, lists, tables, links) with selectable text.
/// Topic: inbox email rendering
fn render_blocks(blocks: &[EmailBlock], t: &WatchmanTheme, plain_only: bool) -> El {
    if blocks.is_empty() {
        return text("(empty message)")
            .font(typo::small())
            .color(t.content_faint);
    }

    let mut stack = col()
        .key("email-rendered-body")
        .w_full()
        .min_w(0.0)
        .gap(10.0);

    for (idx, block) in blocks.iter().enumerate() {
        let node = match block {
            EmailBlock::Heading { level, text: heading } => {
                let font = match level {
                    1 => typo::page_title(),
                    2 => typo::title(),
                    _ => typo::body_medium(),
                };
                text(heading.clone())
                    .font(font)
                    .color(t.content)
                    .w_full()
                    .selectable(true)
                    .wrap()
            }
            EmailBlock::Paragraph(spans) => render_paragraph(spans, t, idx, plain_only),
            EmailBlock::Quote(q) => row()
                .w_full()
                .min_w(0.0)
                .gap(10.0)
                .pr(10.0)
                .py(6.0)
                .radius(6.0)
                .fill(t.content.alpha(0.03))
                .child(el().w(2.5).radius(2.0).fill(t.accent.alpha(0.6)))
                .child(
                    text(q.clone())
                        .font(typo::small())
                        .color(t.content_secondary)
                        .grow(1.0)
                        .min_w(0.0)
                        .selectable(true)
                        .wrap(),
                ),
            EmailBlock::List { ordered, items } => {
                let mut lcol = col().w_full().min_w(0.0).gap(4.0).pl(6.0);
                for (i, item) in items.iter().enumerate() {
                    let marker = if *ordered {
                        format!("{}.", i + 1)
                    } else {
                        "•".to_string()
                    };
                    lcol = lcol.child(
                        row()
                            .w_full()
                            .min_w(0.0)
                            .gap(8.0)
                            .child(text(marker).font(typo::small()).color(t.accent))
                            .child(
                                text(item.clone())
                                    .font(typo::body())
                                    .color(t.content)
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .selectable(true)
                                    .wrap(),
                            ),
                    );
                }
                lcol
            }
            EmailBlock::Table { headers, rows } => render_table(headers, rows, t),
            EmailBlock::ActionButton { label, url } => {
                let target_url = url.clone();
                row().w_full().py(2.0).child(button(
                    t,
                    format!("email-cta-{idx}"),
                    label.clone(),
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::EXTERNAL_LINK),
                    None,
                    Some(url.as_str()),
                    move |st: &mut WatchmanState| {
                        st.open_browser_in_top_bar(Some(target_url.clone()));
                    },
                ))
            }
            EmailBlock::ImageCard { alt, src } => {
                let target_url = src.clone();
                row()
                    .w_full()
                    .min_w(0.0)
                    .padding(10.0)
                    .gap(8.0)
                    .center_y()
                    .radius(8.0)
                    .fill(t.content.alpha(0.04))
                    .border(t.hair, t.stroke)
                    .child(glass_icon(t, &ic::IMAGE, 14.0, t.content_muted))
                    .child(
                        text(alt.clone())
                            .font(typo::small())
                            .color(t.content_secondary)
                            .grow(1.0)
                            .min_w(0.0)
                            .truncate(),
                    )
                    .child(button(
                        t,
                        format!("email-img-{idx}"),
                        "Open",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::EXTERNAL_LINK),
                        None,
                        Some(src.as_str()),
                        move |st: &mut WatchmanState| {
                            st.open_browser_in_top_bar(Some(target_url.clone()));
                        },
                    ))
            }
            EmailBlock::CodeBlock(code) => col()
                .w_full()
                .min_w(0.0)
                .padding(10.0)
                .radius(8.0)
                .fill(t.content.alpha(0.05))
                .border(t.hair, t.stroke)
                .child(
                    text(code.clone())
                        .font(typo::mono())
                        .color(t.content_secondary)
                        .w_full()
                        .wrap(),
                ),
            EmailBlock::Divider => el().w_full().py(2.0).child(glass_divider(t)),
        };
        stack = stack.child(node);
    }
    stack
}

/// Shortens raw bracketed tracking URLs and inserts soft break spaces into any unbroken
/// token longer than 56 characters so plain-text emails never overflow or clip on the right.
/// Topic: inbox email rendering
pub(crate) fn sanitize_paragraph_for_wrap(raw: &str, collapse_bracketed_urls: bool) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    let mut rest = raw;
    // Collapse `[https://...]` tracking links when clickable link chips already render below.
    if collapse_bracketed_urls {
        while let Some(open) = rest.find("[http") {
            cleaned.push_str(&rest[..open]);
            let after = &rest[open + 1..];
            if let Some(close) = after.find(']') {
                let url = &after[..close];
                if url.starts_with("http://") || url.starts_with("https://") {
                    let host = url
                        .split("://")
                        .nth(1)
                        .and_then(|s| s.split('/').next())
                        .unwrap_or("link");
                    cleaned.push_str(&format!(" ({host}) "));
                    rest = &after[close + 1..];
                    continue;
                }
            }
            cleaned.push('[');
            rest = after;
        }
    }
    cleaned.push_str(rest);

    // Insert soft wrap spaces inside any remaining unbroken token longer than 56 chars.
    let mut out = String::with_capacity(cleaned.len() + 16);
    for (li, line) in cleaned.lines().enumerate() {
        if li > 0 {
            out.push('\n');
        }
        for (wi, word) in line.split(' ').enumerate() {
            if wi > 0 {
                out.push(' ');
            }
            if word.chars().count() <= 56 {
                out.push_str(word);
            } else {
                for (ci, ch) in word.chars().enumerate() {
                    if ci > 0 && ci % 48 == 0 {
                        out.push(' ');
                    }
                    out.push(ch);
                }
            }
        }
    }
    out
}

/// Renders one email paragraph with selectable wrapped text and multi-line wrapped link chips.
/// Topic: inbox email rendering
fn render_paragraph(
    spans: &[EmailSpan],
    t: &WatchmanTheme,
    block_idx: usize,
    plain_only: bool,
) -> El {
    // Collect plain text string + any links in this paragraph
    let mut joined = String::new();
    let mut links: Vec<(String, String)> = Vec::new();
    let mut has_strong = false;
    for sp in spans {
        match sp {
            EmailSpan::Text(s) => joined.push_str(s),
            EmailSpan::Bold(s) => {
                has_strong = true;
                joined.push_str(s);
            }
            EmailSpan::Italic(s) => joined.push_str(s),
            EmailSpan::Code(s) => {
                joined.push('`');
                joined.push_str(s);
                joined.push('`');
            }
            EmailSpan::Link { label, url } => {
                if !plain_only {
                    links.push((label.clone(), url.clone()));
                }
                // Avoid dumping 200-char raw tracking URLs inline when a clickable chip renders below.
                if !plain_only && (label.starts_with("http://") || label.starts_with("https://")) {
                    let host = label
                        .split("://")
                        .nth(1)
                        .and_then(|s| s.split('/').next())
                        .unwrap_or("link");
                    joined.push_str(&format!(" ({host}) "));
                } else {
                    joined.push_str(label);
                }
            }
        }
    }

    let font = if has_strong && spans.len() == 1 {
        typo::body_medium()
    } else {
        typo::body()
    };

    let display_text = sanitize_paragraph_for_wrap(&joined, !plain_only && !links.is_empty());

    if links.is_empty() {
        return text(display_text)
            .font(font)
            .color(t.content)
            .w_full()
            .selectable(true)
            .wrap();
    }

    // Use `wrap_row` (`flex_wrap`) + bounded chip width so link pills wrap cleanly and never clip right.
    let mut link_row = wrap_row(6.0);
    for (li, (label, url)) in links.into_iter().take(6).enumerate() {
        let open_url = url.clone();
        let chip_label = if label.chars().count() > 36 {
            let short: String = label.chars().take(35).collect();
            format!("{short}…")
        } else {
            label
        };
        link_row = link_row.child(
            row()
                .key(format!("email-link-{block_idx}-{li}"))
                .role("link")
                .label(chip_label.clone())
                .help(url)
                .max_w(260.0)
                .px(8.0)
                .py(3.0)
                .center_y()
                .gap(5.0)
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(t.accent.alpha(0.10))
                .hover(t.accent.alpha(0.18))
                .border(t.hair, t.accent.alpha(0.32))
                .on_press(move |st: &mut WatchmanState| {
                    st.open_browser_in_top_bar(Some(open_url.clone()));
                })
                .child(glass_icon(t, &ic::LINK2, 11.0, t.accent))
                .child(
                    text(chip_label)
                        .font(typo::small())
                        .color(t.accent)
                        .truncate(),
                ),
        );
    }

    col()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .child(
            text(display_text)
                .font(font)
                .color(t.content)
                .w_full()
                .selectable(true)
                .wrap(),
        )
        .child(link_row)
}

fn render_table(headers: &[String], rows: &[Vec<String>], t: &WatchmanTheme) -> El {
    let mut tbl = col()
        .w_full()
        .min_w(0.0)
        .radius(8.0)
        .clip_rounded(8.0)
        .border(t.hair, t.stroke);

    if !headers.is_empty() {
        let mut hrow = row()
            .w_full()
            .min_w(0.0)
            .px(10.0)
            .py(7.0)
            .gap(10.0)
            .fill(t.content.alpha(0.06));
        for h in headers {
            hrow = hrow.child(
                text(h.clone())
                    .font(typo::label())
                    .color(t.content)
                    .grow(1.0)
                    .min_w(0.0)
                    .wrap(),
            );
        }
        tbl = tbl.child(hrow).child(glass_divider(t));
    }

    for (ri, r) in rows.iter().enumerate() {
        let mut drow = row()
            .w_full()
            .min_w(0.0)
            .px(10.0)
            .py(6.0)
            .gap(10.0)
            .fill(if ri % 2 == 1 {
                t.content.alpha(0.025)
            } else {
                rune::Color::TRANSPARENT
            });
        for cell in r {
            drow = drow.child(
                text(cell.clone())
                    .font(typo::small())
                    .color(t.content_secondary)
                    .grow(1.0)
                    .min_w(0.0)
                    .wrap(),
            );
        }
        if ri > 0 {
            tbl = tbl.child(glass_divider(t));
        }
        tbl = tbl.child(drow);
    }
    tbl
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies raw bracketed tracking URLs collapse to clean host labels and long unbroken
    /// tokens receive soft wrap breaks so Inbox email text never clips off the right border.
    /// Topic: tests
    #[test]
    fn sanitizes_long_tracking_urls_and_applies_inbox_email_templates() {
        let raw = "Redeem my offer [https://t1.em.linkedin.com/r/?id=haa66c090-db55-4e13-bb25-12fe9d6b6e4f,cd5fc0,11fcfb3&e=bWNpZD03NDkwMTM5MzA1MTUyMTMxMDczJnRyaz1lbWwtbWt0Zy1wcmVtLWFjcS13aW5iYWNr] now";
        let collapsed = sanitize_paragraph_for_wrap(raw, true);
        assert!(collapsed.contains("(t1.em.linkedin.com)"));
        assert!(!collapsed.contains("12fe9d6b6e4f"));

        let long_token = "a".repeat(120);
        let wrapped = sanitize_paragraph_for_wrap(&long_token, false);
        assert!(wrapped.split(' ').all(|w| w.len() <= 56));

        let mut s = WatchmanState::default();
        s.dna.outreach_investor_sender = rune::TextEdit::new("founders@incord.ai");
        s.dna.email_templates = vec![watchman_engine::OutreachEmailTemplate {
            id: "investor_cold_intro".into(),
            pool: "investors".into(),
            purpose: "cold_intro".into(),
            label: "Investor — Cold Thesis Intro".into(),
            description: String::new(),
            subject_template: "{{project}} intro".into(),
            body_template: "Hi {{name}},\n\nFrom {{sender_name}}".into(),
            builtin: true,
        }];
        s.host.mail_to_input = rune::TextEdit::new("Alex <alex@vc.com>");
        s.profile.name_input = rune::TextEdit::new("Ravi Gupta");

        s.apply_inbox_email_template_action("investor_cold_intro".into(), false);
        assert!(s.host.mail_body_input.text.contains("Hi Alex,"));
        assert!(s.host.mail_body_input.text.contains("From Ravi"));
        assert_eq!(s.inbox_ext.compose_from.text, "founders@incord.ai");

        s.apply_inbox_email_template_action("investor_cold_intro".into(), true);
        assert!(s.inbox_ext.reply_body.text.contains("Hi Alex,"));
    }
}
