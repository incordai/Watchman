//! Exact 1:1 pure-Rust GPU port of Watchman's `NewsBox.tsx`, `DocsBox.tsx`, and `index.css:4882-4932`:
//! - Exact category filter order (`All`, `Crypto`, `Markets`, `AI & Dev`, `Travel`, `Deals`,
//!   `Lifestyle`, `World`, `X`, `Reddit`)
//! - Flat `.wm-news-box.is-embedded` hairline-separated items (zero nested chunky boxes!)
//! - Left `68×50` `.wm-news-thumb` (`SurfaceFit::Fill`) OR `24×24` `.wm-source-badge` with `16×16`
//!   `SiteFavicon` / 2-letter monogram
//! - Meta row with `13×13` `SiteFavicon`, source, optional timeLabel, optional topic tag, and exact
//!   `.wm-dir-pill` sentiment badge (`▲ Positive` / `▼ Caution` / `• Neutral`)
//! - Clickable title opening in Watchman Browser (`open_link_in_watchman_browser`) + right `Ask`
//! - Exact underline tab bar (`Summary`, `What it means`, `Why it happened`, `Q&A (N)`, `Comments (N)`)
//! - Exact `DocsBox` rows with `28×28` file icon box, `docType` mono tag, `SiteFavicon`, source, date

#![forbid(unsafe_code)]

use rune::{Color, Cursor, El, Pixels, SurfaceFit, col, el, row, text};
use watchman_engine::{
    DocItemData, NewsItemData, get_or_fetch_remote_thumbnail, get_or_fetch_site_favicon_with_title,
};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, button, glass_icon, wrap_row};
use watchman_theme::WatchmanTheme;

use super::visuals::{DirTone, dir_pill, mono_text_style, ui_text_style};
use crate::state::WatchmanState;

const CATEGORY_ORDER: [&str; 9] = [
    "Crypto",
    "Markets",
    "AI & Dev",
    "Travel",
    "Deals",
    "Lifestyle",
    "World",
    "X",
    "Reddit",
];

fn source_monogram(source: &str) -> String {
    let parts: Vec<&str> = source
        .trim()
        .split(|c: char| c.is_whitespace() || matches!(c, '/' | '.' | '-'))
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return "N".into();
    }
    if parts.len() == 1 {
        return parts[0].chars().take(2).collect::<String>().to_ascii_uppercase();
    }
    let a = parts[0].chars().next().unwrap_or('N');
    let b = parts[1].chars().next().unwrap_or(' ');
    format!("{a}{b}").trim().to_ascii_uppercase()
}

fn is_x_source(source: &str) -> bool {
    let low = source.trim().to_ascii_lowercase();
    low == "x" || low == "twitter" || low.starts_with("x ")
}

/// Exact `SiteFavicon` (`NewsBox.tsx:136-175`):
/// - `large == false` (`size="xs"`): `13×13` (`radius 3`), returns `None` if unavailable (except X brand icon)
/// - `large == true` (`size="md"`): `16×16` (`radius 4`) inside `24×24` `.wm-source-badge`, falls back to monogram/X icon
fn site_favicon_xs(t: &WatchmanTheme, url: Option<&str>, source: &str, title: Option<&str>) -> Option<El> {
    if let Some(fav) = get_or_fetch_site_favicon_with_title(url, source, title) {
        let px = Pixels::from_rgba(fav.width, fav.height, fav.rgba);
        return Some(
            el().size(13.0, 13.0)
                .radius(3.0)
                .clip_rounded(3.0)
                .shrink_by(0.0)
                .pixels_fit(&px, SurfaceFit::Fit),
        );
    }
    if is_x_source(source) {
        return Some(glass_icon(t, &ic::X_LOGO, 11.5, t.content.alpha(0.80)));
    }
    None
}

fn source_badge_md(t: &WatchmanTheme, url: Option<&str>, source: &str, title: Option<&str>) -> El {
    let inner = if let Some(fav) = get_or_fetch_site_favicon_with_title(url, source, title) {
        let px = Pixels::from_rgba(fav.width, fav.height, fav.rgba);
        el().size(16.0, 16.0)
            .radius(4.0)
            .clip_rounded(4.0)
            .pixels_fit(&px, SurfaceFit::Fit)
    } else if is_x_source(source) {
        glass_icon(t, &ic::X_LOGO, 13.0, t.content.alpha(0.85))
    } else {
        text(source_monogram(source))
            .font(ui_text_style(11.0, 700.0))
            .color(t.content.alpha(0.82))
    };
    el().size(24.0, 24.0)
        .shrink_by(0.0)
        .center()
        .radius(7.0)
        .clip_rounded(7.0)
        .fill(t.content.alpha(0.08))
        .border(1.0, t.content.alpha(0.14))
        .help(source.to_string())
        .child(inner)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum NewsTabKey {
    Summary = 0,
    Means = 1,
    Why = 2,
    Qa = 3,
    Comments = 4,
}

struct NewsTabEntry<'a> {
    key: NewsTabKey,
    label: String,
    body: Option<&'a str>,
    qa: Option<&'a [(String, String)]>,
    comments: Option<&'a [String]>,
}

fn build_news_tabs(item: &NewsItemData) -> Vec<NewsTabEntry<'_>> {
    let summary = item.summary.trim();
    let means = item.what_it_means.trim();
    let why = item.why_it_happened.trim();

    let mut tabs = Vec::new();
    if !summary.is_empty() {
        tabs.push(NewsTabEntry {
            key: NewsTabKey::Summary,
            label: "Summary".into(),
            body: Some(summary),
            qa: None,
            comments: None,
        });
    }
    if !means.is_empty() && means != summary {
        tabs.push(NewsTabEntry {
            key: NewsTabKey::Means,
            label: "What it means".into(),
            body: Some(means),
            qa: None,
            comments: None,
        });
    }
    if !why.is_empty() && why != summary && why != means {
        tabs.push(NewsTabEntry {
            key: NewsTabKey::Why,
            label: "Why it happened".into(),
            body: Some(why),
            qa: None,
            comments: None,
        });
    }
    if !item.qa.is_empty() {
        let lbl = if item.qa.len() > 1 {
            format!("Q&A ({})", item.qa.len())
        } else {
            "Q&A".into()
        };
        tabs.push(NewsTabEntry {
            key: NewsTabKey::Qa,
            label: lbl,
            body: None,
            qa: Some(&item.qa),
            comments: None,
        });
    }
    if !item.comments.is_empty() {
        let lbl = if item.comments.len() > 1 {
            format!("Comments ({})", item.comments.len())
        } else {
            "Comments".into()
        };
        tabs.push(NewsTabEntry {
            key: NewsTabKey::Comments,
            label: lbl,
            body: None,
            qa: None,
            comments: Some(&item.comments),
        });
    }
    tabs
}

/// Exact underline tab bar + panel (`NewsBox.tsx::NewsItemTabbedBody`, lines 224-273).
fn news_item_tabbed_body(s: &WatchmanState, t: &WatchmanTheme, item: &NewsItemData) -> Option<El> {
    let tabs = build_news_tabs(item);
    if tabs.is_empty() {
        return None;
    }
    let stored = s.uma.news_item_tab.get(&item.id).copied();
    let active = stored
        .and_then(|k| tabs.iter().find(|tab| tab.key as usize == k))
        .unwrap_or(&tabs[0]);

    let tab_bar = (tabs.len() > 1).then(|| {
        row()
            .w_full()
            .mb(4.0)
            .gap(2.0)
            .flex_wrap()
            .center_y()
            .border_sides([0.0, 0.0, 1.0, 0.0], t.content.alpha(0.10))
            .children(tabs.iter().map(|tab| {
                let selected = tab.key == active.key;
                let iid = item.id.clone();
                let tid = tab.key as usize;
                el().key(format!("uma-ntab-{}-{tid}", item.id))
                    .role("button")
                    .px(8.0)
                    .py(3.0)
                    .cursor(Cursor::Pointer)
                    .border_sides(
                        [0.0, 0.0, if selected { 2.0 } else { 0.0 }, 0.0],
                        if selected { t.accent } else { Color::TRANSPARENT },
                    )
                    .hover(t.content.alpha(0.05))
                    .on_press(move |st: &mut WatchmanState| {
                        st.uma.news_item_tab.insert(iid.clone(), tid);
                    })
                    .child(
                        text(tab.label.clone())
                            .font(ui_text_style(10.5, if selected { 600.0 } else { 400.0 }))
                            .color(if selected {
                                t.accent
                            } else {
                                t.content.alpha(0.55)
                            }),
                    )
            }))
    });

    let panel: El = if let Some(qa_list) = active.qa {
        col()
            .w_full()
            .gap(4.0)
            .children(qa_list.iter().map(|(q, a)| {
                col()
                    .w_full()
                    .gap(1.0)
                    .child(
                        text(format!("Q: {q}"))
                            .font(ui_text_style(11.0, 600.0))
                            .color(t.content.alpha(0.85))
                            .wrap(),
                    )
                    .child(
                        text(a.clone())
                            .font(ui_text_style(11.0, 400.0))
                            .color(t.content.alpha(0.70))
                            .wrap(),
                    )
            }))
    } else if let Some(comments) = active.comments {
        col()
            .w_full()
            .gap(2.0)
            .children(comments.iter().map(|c| {
                text(format!("• {c}"))
                    .font(ui_text_style(11.0, 400.0))
                    .color(t.content.alpha(0.65))
                    .wrap()
            }))
    } else if let Some(body) = active.body {
        text(body.to_string())
            .font(ui_text_style(11.5, 400.0))
            .color(t.content.alpha(0.65))
            .w_full()
            .min_w(0.0)
            .wrap()
    } else {
        el()
    };

    Some(col().w_full().min_w(0.0).mt(4.0).children(tab_bar).child(panel))
}

/// Exact 1:1 `NewsBox` (`NewsBox.tsx:275-454`, `.is-embedded` flat styling).
pub fn news_box(
    s: &WatchmanState,
    t: &WatchmanTheme,
    card_id: &str,
    items: &[NewsItemData],
) -> El {
    if items.is_empty() {
        return el();
    }

    // Exact category filter order from `NewsBox.tsx:287-298`
    let mut uniq: Vec<String> = Vec::new();
    for it in items {
        let c = it.category.trim();
        if !c.is_empty() && !uniq.iter().any(|u| u == c) {
            uniq.push(c.to_string());
        }
    }
    uniq.sort_by(|a, b| {
        let ia = CATEGORY_ORDER.iter().position(|&k| k == a.as_str());
        let ib = CATEGORY_ORDER.iter().position(|&k| k == b.as_str());
        match (ia, ib) {
            (Some(x), Some(y)) => x.cmp(&y),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => a.cmp(b),
        }
    });
    let categories: Vec<String> = if uniq.len() > 1 {
        std::iter::once("All".to_string()).chain(uniq).collect()
    } else {
        Vec::new()
    };

    let active_cat = s
        .uma
        .news_category
        .get(card_id)
        .map(String::as_str)
        .unwrap_or("All");
    let effective_cat = if categories.is_empty()
        || active_cat == "All"
        || categories.iter().any(|c| c == active_cat)
    {
        active_cat
    } else {
        "All"
    };

    let cat_bar = (!categories.is_empty()).then(|| {
        wrap_row(4.0)
            .w_full()
            .mb(8.0)
            .children(categories.iter().map(|cat| {
                let selected = effective_cat == cat;
                let cid = card_id.to_string();
                let cat_owned = cat.clone();
                el().key(format!("uma-news-cat-{card_id}-{cat}"))
                    .role("button")
                    .px(8.0)
                    .py(3.0)
                    .radius(6.0)
                    .cursor(Cursor::Pointer)
                    .fill(if selected { t.accent.alpha(0.10) } else { Color::TRANSPARENT })
                    .hover(t.content.alpha(0.06))
                    .on_press(move |st: &mut WatchmanState| {
                        st.uma.news_category.insert(cid.clone(), cat_owned.clone());
                    })
                    .child(
                        text(cat.clone())
                            .font(ui_text_style(11.0, if selected { 600.0 } else { 500.0 }))
                            .color(if selected {
                                t.accent
                            } else {
                                t.content.alpha(0.68)
                            }),
                    )
            }))
    });

    let visible: Vec<&NewsItemData> = items
        .iter()
        .filter(|it| effective_cat == "All" || it.category == effective_cat)
        .collect();
    let total_vis = visible.len();

    let mut list = col().w_full().gap(2.0);
    for (idx, item) in visible.into_iter().enumerate() {
        let is_last = idx + 1 == total_vis;
        let (sent_tone, sent_text) = match item.sentiment.as_str() {
            "positive" => (DirTone::Up, "▲ Positive"),
            "caution" => (DirTone::Down, "▼ Caution"),
            _ => (DirTone::Neutral, "• Neutral"),
        };

        // Left: `68×50` `.wm-news-thumb` OR `24×24` `.wm-source-badge`
        let leading = if let Some(img) = item
            .image_url
            .as_deref()
            .and_then(get_or_fetch_remote_thumbnail)
        {
            let px = Pixels::from_rgba(img.width, img.height, img.rgba);
            el().size(68.0, 50.0)
                .shrink_by(0.0)
                .radius(8.0)
                .clip_rounded(8.0)
                .fill(t.content.alpha(0.06))
                .border(1.0, t.content.alpha(0.12))
                .pixels_fit(&px, SurfaceFit::Fill)
        } else {
            source_badge_md(t, item.url.as_deref(), &item.source, Some(&item.title))
        };

        let show_time = !item.time_label.trim().is_empty()
            && item.time_label != "Today"
            && item.time_label != "Live";
        let show_topic = !item.topic.trim().is_empty()
            && !item.topic.eq_ignore_ascii_case(&item.source);

        let url_open = item.url.clone();
        let has_url = url_open.is_some();
        let title_el = el()
            .w_full()
            .min_w(0.0)
            .role(if has_url { "button" } else { "text" })
            .cursor(if has_url { Cursor::Pointer } else { Cursor::Default })
            .on_press(move |st: &mut WatchmanState| {
                if let Some(u) = &url_open {
                    st.open_link_in_watchman_browser(u.clone());
                }
            })
            .child(
                text(item.title.clone())
                    .font(ui_text_style(12.5, 600.0))
                    .color(t.content)
                    .w_full()
                    .min_w(0.0)
                    .wrap(),
            );

        let ask_title = item.title.clone();
        let ask_btn = el().self_center().shrink_by(0.0).child(button(
            t,
            format!("uma-news-ask-{}", item.id),
            "Ask",
            ButtonKind::Ghost,
            ButtonSize::Xs,
            None,
            None,
            Some("Ask Uma to analyze or draft about this story"),
            move |st: &mut WatchmanState| {
                st.uma_prefill_and_send(format!(
                    "Analyze this story and tell me what matters for me: {ask_title}"
                ));
            },
        ));

        let mut article_row = row()
            .key(format!("uma-news-{}", item.id))
            .w_full()
            .min_w(0.0)
            .clip_x()
            .px(4.0)
            .pt(8.0)
            .pb(if is_last { 2.0 } else { 8.0 })
            .gap(10.0)
            .items_start()
            .radius(8.0)
            .hover(t.content.alpha(0.04));
        if !is_last {
            article_row = article_row.border_sides([0.0, 0.0, 1.0, 0.0], t.content.alpha(0.08));
        }

        list = list.child(
            article_row
                .child(leading)
                .child(
                    col()
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .clip_x()
                        .gap(2.0)
                        .child(
                            wrap_row(6.0)
                                .w_full()
                                .min_w(0.0)
                                .center_y()
                                .children(site_favicon_xs(t, item.url.as_deref(), &item.source, Some(&item.title)))
                                .child(
                                    text(item.source.clone())
                                        .font(ui_text_style(10.5, 500.0))
                                        .color(t.content.alpha(0.75)),
                                )
                                .children(show_time.then(|| {
                                    text(format!("· {}", item.time_label))
                                        .font(ui_text_style(10.5, 400.0))
                                        .color(t.content.alpha(0.55))
                                }))
                                .children(show_topic.then(|| {
                                    el().px(6.0)
                                        .py(1.5)
                                        .radius(4.0)
                                        .fill(t.accent.alpha(0.15))
                                        .child(
                                            text(item.topic.clone())
                                                .font(ui_text_style(9.5, 600.0))
                                                .color(t.accent),
                                        )
                                }))
                                .child(dir_pill(t, sent_text, sent_tone)),
                        )
                        .child(title_el)
                        .children(news_item_tabbed_body(s, t, item)),
                )
                .child(ask_btn),
        );
    }

    col()
        .key(format!("uma-news-box-{card_id}"))
        .w_full()
        .pt(10.0)
        .mt(2.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], t.content.alpha(0.10))
        .children(cat_bar)
        .child(list)
}

/// Exact 1:1 `DocsBox` (`DocsBox.tsx:1-96`, `.is-embedded` flat styling).
pub fn docs_box(t: &WatchmanTheme, card_id: &str, items: &[DocItemData]) -> El {
    if items.is_empty() {
        return el();
    }
    let total = items.len();
    let mut rows = col().w_full();
    for (idx, doc) in items.iter().enumerate() {
        let is_last = idx + 1 == total;
        let url_open = doc.url.clone();
        let has_url = url_open.is_some();

        let mut doc_row = row()
            .key(format!("uma-doc-{}", doc.id))
            .role(if has_url { "button" } else { "text" })
            .w_full()
            .py(6.0)
            .gap(10.0)
            .center_y()
            .cursor(if has_url { Cursor::Pointer } else { Cursor::Default })
            .hover(if has_url { t.content.alpha(0.04) } else { Color::TRANSPARENT })
            .on_press(move |st: &mut WatchmanState| {
                if let Some(u) = &url_open {
                    st.open_link_in_watchman_browser(u.clone());
                }
            });
        if !is_last {
            doc_row = doc_row.border_sides([0.0, 0.0, 1.0, 0.0], t.stroke.alpha(0.40));
        }

        rows = rows.child(
            doc_row
                .child(
                    el().size(28.0, 28.0)
                        .shrink_by(0.0)
                        .center()
                        .radius(6.0)
                        .fill(t.content.alpha(0.04))
                        .border(1.0, t.content.alpha(0.12))
                        .child(glass_icon(t, &ic::FILE, 14.0, t.accent)),
                )
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(
                            wrap_row(6.0)
                                .center_y()
                                .child(
                                    el().px(6.0)
                                        .py(1.5)
                                        .radius(4.0)
                                        .fill(t.content.alpha(0.08))
                                        .child(
                                            text(doc.doc_type.clone())
                                                .font(mono_text_style(9.5, 600.0))
                                                .color(t.content.alpha(0.80)),
                                        ),
                                )
                                .children(site_favicon_xs(t, doc.url.as_deref(), &doc.source, Some(&doc.title)))
                                .child(
                                    text(doc.source.clone())
                                        .font(ui_text_style(10.0, 400.0))
                                        .color(t.content.alpha(0.55)),
                                )
                                .children((!doc.date_label.trim().is_empty()).then(|| {
                                    text(format!("· {}", doc.date_label))
                                        .font(mono_text_style(10.0, 400.0))
                                        .color(t.content.alpha(0.55))
                                })),
                        )
                        .child(
                            text(doc.title.clone())
                                .font(ui_text_style(12.0, 500.0))
                                .color(t.content)
                                .truncate(),
                        ),
                ),
        );
    }

    col()
        .key(format!("uma-docs-box-{card_id}"))
        .w_full()
        .pt(10.0)
        .mt(2.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], t.content.alpha(0.10))
        .child(
            row()
                .mb(8.0)
                .gap(6.0)
                .center_y()
                .child(glass_icon(t, &ic::FILE, 13.5, t.accent))
                .child(
                    text("DOCUMENTS & FILINGS")
                        .font(ui_text_style(11.0, 600.0).tracking(0.4))
                        .color(t.content.alpha(0.75)),
                )
                .child(
                    text(items.len().to_string())
                        .font(mono_text_style(10.0, 400.0))
                        .color(t.content.alpha(0.50)),
                ),
        )
        .child(rows)
}
