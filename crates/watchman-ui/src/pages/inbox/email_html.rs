//! Native Rune renderer for `EmailDocument` (`watchman_engine::parse_email_document`):
//! renders rich HTML emails (headings, inline bold/italic/code/clickable links, styled CTA
//! buttons, real HTML tables, blockquotes, lists, image cards, code blocks, dividers) and
//! plain-text / multipart emails cleanly inside Watchman's liquid-glass surface.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use watchman_engine::{EmailBlock, EmailDocument, EmailSpan};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, button, glass_divider, glass_icon};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

pub fn render_document(doc: &EmailDocument, t: &WatchmanTheme, plain_only: bool) -> El {
    if plain_only || !doc.is_html {
        return render_blocks(&doc.blocks, t, plain_only);
    }
    render_blocks(&doc.blocks, t, false)
}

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
                joined.push_str(label);
                if !plain_only {
                    links.push((label.clone(), url.clone()));
                }
            }
        }
    }

    let font = if has_strong && spans.len() == 1 {
        typo::body_medium()
    } else {
        typo::body()
    };

    if links.is_empty() {
        return text(joined).font(font).color(t.content).w_full().wrap();
    }

    let mut link_row = row().w_full().min_w(0.0).wrap().gap(6.0);
    for (li, (label, url)) in links.into_iter().take(6).enumerate() {
        let open_url = url.clone();
        let chip_label = if label.len() > 36 {
            format!("{}…", &label[..35])
        } else {
            label
        };
        link_row = link_row.child(
            row()
                .key(format!("email-link-{block_idx}-{li}"))
                .role("link")
                .label(chip_label.clone())
                .help(url)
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
                .child(text(chip_label).font(typo::small()).color(t.accent)),
        );
    }

    col()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .child(text(joined).font(font).color(t.content).w_full().wrap())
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
