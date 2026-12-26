//! Incord X Search Results (`IncordSearchResults.tsx` 1:1 native Rune port).
//!
//! - Top compact bar: solid INCORD X mark + category-tinted `GlassSearchBar` + `Human` / `AI` toggle
//! - Main category bar (`General`, `Finance`, `Business`, `Research`, `Commerce`)
//! - Finance `MarketPanel` on top when `Finance` is active
//! - Left column: Expandable Web Result cards (`Summary`, `Comments`, `Conclusion`, `Q&A`, 20/page +
//!   Show more) in Human mode; exact `SearchAnswer` JSON + `Copy JSON` in AI mode
//! - Right column (`On social media`): X, YouTube, Reddit, LinkedIn, Facebook cards + slide-in
//!   Social Slider drawer with top 3 liked comments!

#![forbid(unsafe_code)]

use rune::{Color, El, ScrollSpec, Tx, col, el, row, text};
use rune_kit::Kit;
use watchman_browser::{
    PAGE_SIZE, ResultKind, SEARCH_CATEGORIES, SearchAnswer, SocialResult, SocialSite, TOP_COMMENTS,
    WebResult, display_host_path, top_comments,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, icon_button, page_shell, segment_button,
    segmented_tray,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{BrowserPaneTab, ResultDetailTab, ResultsViewTab, WatchmanState};

use super::market_panel;
use super::search_home::{category_rune_color, glass_search_bar, incord_x_wordmark};

pub fn view(tab: &BrowserPaneTab, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let rim_color = category_rune_color(&tab.category);
    let tid_home = tab.id.clone();
    let tid_human = tab.id.clone();
    let tid_ai = tab.id.clone();

    // 1. Top Search Bar (`isr-top`): small solid INCORD X mark + GlassSearchBar + Human/AI switch
    let top_bar = row()
        .key(format!("isr-top-{}", tab.id))
        .w_full()
        .center_y()
        .gap(12.0)
        .child(
            el().key(format!("isr-mark-{}", tab.id))
                .shrink_by(0.0)
                .help("Back to Incord X home")
                .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                    st.browser_go_home(&tid_home);
                })
                .child(incord_x_wordmark(t, 108.0, 16.0, rim_color, true, false)),
        )
        .child(
            el().grow(1.0)
                .min_w(0.0)
                .child(glass_search_bar(tab, t, kit, rim_color, true, overlays)),
        )
        .child(
            el().key(format!("isr-demo-slot-{}", tab.id))
                .children(
                    tab.answer
                        .as_ref()
                        .filter(|a| a.demo)
                        .map(|_| badge(t, "Demo", t.accent)),
                ),
        )
        .child(segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    format!("isr-tab-human-{}", tab.id),
                    "Human",
                    tab.results_tab == ResultsViewTab::Human,
                    move |st: &mut WatchmanState, _| {
                        if let Some(b) = st.browser.find_mut(&tid_human) {
                            b.results_tab = ResultsViewTab::Human;
                        }
                    },
                ),
                segment_button(
                    t,
                    format!("isr-tab-ai-{}", tab.id),
                    "AI",
                    tab.results_tab == ResultsViewTab::Ai,
                    move |st: &mut WatchmanState, _| {
                        if let Some(b) = st.browser.find_mut(&tid_ai) {
                            b.results_tab = ResultsViewTab::Ai;
                        }
                    },
                ),
            ],
        ));

    // 2. Category bar (`isr-categories`)
    let mut cat_bar = row()
        .key(format!("isr-cats-{}", tab.id))
        .w_full()
        .center_y()
        .gap(18.0)
        .pb(4.0);
    for cat in SEARCH_CATEGORIES {
        let active = tab.category == cat.id;
        let col_c = category_rune_color(cat.id);
        let tid_c = tab.id.clone();
        let cid = cat.id.to_string();
        cat_bar = cat_bar.child(
            el().key(format!("isr-cat-{}-{}", tab.id, cat.id))
                .px(4.0)
                .py(3.0)
                .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                    let q = st
                        .browser
                        .find(&tid_c)
                        .map(|b| b.search_input.text.clone())
                        .unwrap_or_default();
                    st.browser_run_search(&tid_c, q, cid.clone());
                })
                .child(
                    text(cat.label)
                        .font(if active { typo::body_medium() } else { typo::small() })
                        .color(if active { col_c } else { t.content_muted }),
                ),
        );
    }

    let body = if tab.search_busy && tab.answer.is_none() {
        col()
            .w_full()
            .py(40.0)
            .items_center()
            .child(
                text("Searching with Incord X…")
                    .font(typo::body())
                    .color(t.content_muted),
            )
    } else if let Some(ref ans) = tab.answer {
        results_body(tab, ans, t)
    } else {
        el()
    };

    let page_scroll = page_shell(
        format!("isr-scroll-{}", tab.id),
        col()
            .w_full()
            .min_w(0.0)
            .gap(12.0)
            .child(top_bar)
            .child(cat_bar)
            .child(body),
    );

    // Optional right-hand Social Slider (`SocialSlider` in `IncordSearchResults.tsx`)
    let slider = tab.social_slider.and_then(|site| {
        tab.answer
            .as_ref()
            .and_then(|a| a.social.iter().find(|s| s.site == site))
            .map(|social| social_slider(&tab.id, social, t))
    });

    row()
        .key(format!("isr-shell-{}", tab.id))
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .child(page_scroll)
        .children(slider)
}

fn results_body(tab: &BrowserPaneTab, ans: &SearchAnswer, t: &WatchmanTheme) -> El {
    let finance_panel = (tab.results_tab == ResultsViewTab::Human && tab.category == "finance")
        .then_some(tab.market.as_ref())
        .flatten()
        .map(|mkt| market_panel::view(&tab.id, mkt, tab.market_hover_idx, t));

    let (full_json, web_json, social_json) =
        ans.to_json_views(&tab.category, tab.market.as_ref());

    let left_col = if tab.results_tab == ResultsViewTab::Ai {
        let full_copy = full_json.clone();
        let tid_copy = tab.id.clone();

        col()
            .key(format!("isr-left-ai-{}", tab.id))
            .grow(1.0)
            .min_w(0.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .justify_between()
                    .center_y()
                    .child(text("Structured AI Answer (JSON)").font(typo::small()).color(t.content_muted))
                    .child(button(
                        t,
                        format!("isr-copy-json-{}", tab.id),
                        if tab.copied_json { "Copied" } else { "Copy JSON" },
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::COPY),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.browser.pending_clipboard = Some(full_copy.clone());
                            if let Some(b) = st.browser.find_mut(&tid_copy) {
                                b.copied_json = true;
                            }
                        },
                    )),
            )
            .child(glass_card(
                t,
                col().w_full().padding(12.0).child(
                    text(web_json.chars().take(6000).collect::<String>())
                        .font(typo::mono())
                        .color(t.content_secondary)
                        .w_full()
                        .wrap(),
                ),
            ))
    } else {
        let mut cards = col()
            .key(format!("isr-left-human-{}", tab.id))
            .grow(1.0)
            .min_w(0.0)
            .gap(10.0);
        for res in ans.results.iter().take(tab.results_shown) {
            cards = cards.child(result_card(tab, res, t));
        }
        if tab.results_shown < ans.results.len() {
            let rem = (ans.results.len() - tab.results_shown).min(PAGE_SIZE);
            let tid_more = tab.id.clone();
            cards = cards.child(
                row().w_full().center().pt(6.0).child(button(
                    t,
                    format!("isr-more-{}", tab.id),
                    format!("Show {rem} more results"),
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::REFRESH_CW),
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        if let Some(b) = st.browser.find_mut(&tid_more) {
                            b.results_shown += PAGE_SIZE;
                        }
                    },
                )),
            );
        }
        cards
    };

    // Right column: Social sites (`isr-socials`)
    let mut social_col = col()
        .key(format!("isr-right-{}-{:?}", tab.id, tab.results_tab))
        .w(300.0)
        .shrink_by(0.0)
        .gap(10.0)
        .child(text("On social media").font(typo::label()).color(t.content_muted));

    if tab.results_tab == ResultsViewTab::Ai {
        social_col = social_col.child(glass_card(
            t,
            col().w_full().padding(10.0).child(
                text(social_json.chars().take(3600).collect::<String>())
                    .font(typo::mono())
                    .color(t.content_secondary)
                    .w_full()
                    .wrap(),
            ),
        ));
    } else {
        for s in &ans.social {
            social_col = social_col.child(social_card(&tab.id, s, t));
        }
    }

    col()
        .key(format!("isr-body-wrap-{}", tab.id))
        .w_full()
        .gap(14.0)
        .child(el().key(format!("isr-mkt-slot-{}", tab.id)).w_full().children(finance_panel))
        .child(
            row()
                .key(format!("isr-cols-{}", tab.id))
                .w_full()
                .gap(18.0)
                .child(left_col)
                .child(social_col),
        )
}

fn site_letter_badge(name: &str, tint: Color, t: &WatchmanTheme) -> El {
    let ch = name
        .trim()
        .chars()
        .next()
        .map(|c| c.to_ascii_uppercase().to_string())
        .unwrap_or_else(|| "W".into());
    el().size(22.0, 22.0)
        .shrink_by(0.0)
        .center()
        .radius(6.0)
        .fill(tint.alpha(0.18))
        .border(t.hair, tint.alpha(0.45))
        .child(text(ch).font(typo::badge()).color(tint))
}

fn social_tint(site: SocialSite, t: &WatchmanTheme) -> Color {
    match site {
        SocialSite::X => t.content,
        SocialSite::Youtube => Color::srgb_u8(239, 68, 68),
        SocialSite::Reddit => Color::srgb_u8(249, 115, 22),
        SocialSite::Linkedin => Color::srgb_u8(59, 130, 246),
        SocialSite::Facebook => Color::srgb_u8(96, 165, 250),
    }
}

fn result_card(tab: &BrowserPaneTab, res: &WebResult, t: &WatchmanTheme) -> El {
    let open = tab.expanded_result_id.as_deref() == Some(res.id.as_str());
    let tid_open = tab.id.clone();
    let url_open = res.url.clone();
    let tid_exp = tab.id.clone();
    let rid_exp = res.id.clone();

    let header = row()
        .w_full()
        .gap(10.0)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(4.0)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(site_letter_badge(&res.site, t.accent, t))
                        .child(text(res.site.clone()).font(typo::small()).color(t.content))
                        .child(
                            text(display_host_path(&res.url))
                                .font(typo::badge())
                                .color(t.content_faint)
                                .truncate(),
                        )
                        .children((res.kind == ResultKind::News).then(|| badge(t, "News", t.accent))),
                )
                .child(
                    el().key(format!("isr-link-{}-{}", tab.id, res.id))
                        .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                            st.browser_open_url(&tid_open, url_open.clone());
                        })
                        .child(
                            text(res.title.clone())
                                .font(typo::body_medium())
                                .color(t.accent)
                                .w_full()
                                .wrap(),
                        ),
                )
                .child(
                    text(res.snippet.clone())
                        .font(typo::small())
                        .color(t.content_secondary)
                        .w_full()
                        .wrap(),
                ),
        )
        .child(icon_button(
            t,
            format!("isr-exp-{}-{}", tab.id, res.id),
            if open { &ic::CHEVRON_UP } else { &ic::CHEVRON_DOWN },
            if open { "Hide what this page says" } else { "Show what this page says" },
            24.0,
            open,
            false,
            move |st: &mut WatchmanState| {
                if let Some(b) = st.browser.find_mut(&tid_exp) {
                    if b.expanded_result_id.as_deref() == Some(rid_exp.as_str()) {
                        b.expanded_result_id = None;
                    } else {
                        b.expanded_result_id = Some(rid_exp.clone());
                        b.expanded_detail_tab = ResultDetailTab::Summary;
                    }
                }
            },
        ));

    let detail = open.then(|| {
        let tabs_spec = [
            (
                ResultDetailTab::Summary,
                if res.kind == ResultKind::News { "News summary" } else { "Summary" }.to_string(),
                false,
            ),
            (
                ResultDetailTab::Comments,
                if res.comments.is_empty() {
                    "Comments".into()
                } else {
                    format!("Comments {}", res.comments.len())
                },
                res.comments.is_empty(),
            ),
            (ResultDetailTab::Conclusion, "Conclusion".into(), false),
            (ResultDetailTab::Questions, "Q&A".into(), res.questions.is_empty()),
        ];

        let mut tab_row = row().w_full().min_w(0.0).flex_wrap().gap(6.0).center_y();
        for (dt, lbl, empty) in tabs_spec {
            if empty {
                continue;
            }
            let active = tab.expanded_detail_tab == dt;
            let tid_d = tab.id.clone();
            tab_row = tab_row.child(button(
                t,
                format!("isr-dt-{}-{}-{:?}", tab.id, res.id, dt),
                lbl,
                if active { ButtonKind::ActiveAccent } else { ButtonKind::Ghost },
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| {
                    if let Some(b) = st.browser.find_mut(&tid_d) {
                        b.expanded_detail_tab = dt;
                    }
                },
            ));
        }

        let body_el = match tab.expanded_detail_tab {
            ResultDetailTab::Summary => text(res.summary.clone())
                .font(typo::small())
                .color(t.content_secondary)
                .w_full()
                .wrap(),
            ResultDetailTab::Comments => {
                let mut ccol = col().w_full().gap(6.0);
                for c in &res.comments {
                    ccol = ccol.child(
                        row()
                            .w_full()
                            .gap(6.0)
                            .child(text(c.author.clone()).font(typo::small()).color(t.content))
                            .child(text(c.text.clone()).font(typo::small()).color(t.content_secondary).wrap()),
                    );
                }
                ccol
            }
            ResultDetailTab::Conclusion => text(res.conclusion.clone())
                .font(typo::small())
                .color(t.content_secondary)
                .w_full()
                .wrap(),
            ResultDetailTab::Questions => {
                let mut qcol = col().w_full().gap(6.0);
                for qa in &res.questions {
                    qcol = qcol.child(
                        col()
                            .w_full()
                            .gap(2.0)
                            .child(text(qa.question.clone()).font(typo::small()).color(t.content))
                            .child(text(qa.answer.clone()).font(typo::small()).color(t.content_secondary).wrap()),
                    );
                }
                qcol
            }
        };

        col()
            .w_full()
            .pt(8.0)
            .gap(8.0)
            .child(el().w_full().h(t.hair).fill(t.stroke))
            .child(tab_row)
            .child(body_el)
    });

    glass_card(
        t,
        col()
            .key(format!("isr-card-{}-{}", tab.id, res.id))
            .w_full()
            .padding(12.0)
            .gap(4.0)
            .child(header)
            .children(detail),
    )
}

fn social_card(tab_id: &str, social: &SocialResult, t: &WatchmanTheme) -> El {
    let tint = social_tint(social.site, t);
    let tid_open = tab_id.to_string();
    let url_open = social.url.clone();
    let tid_slide = tab_id.to_string();
    let site = social.site;
    let post_lbl = format!(
        "{} {} with comments",
        social.posts.len(),
        if social.posts.len() == 1 { "post" } else { "posts" }
    );

    glass_card(
        t,
        col()
            .key(format!("isr-soc-{tab_id}-{}", social.site.id()))
            .w_full()
            .padding(11.0)
            .gap(5.0)
            .child(
                row()
                    .center_y()
                    .gap(6.0)
                    .child(site_letter_badge(&social.name, tint, t))
                    .child(text(social.name.clone()).font(typo::small()).color(t.content)),
            )
            .child(
                el().on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                    st.browser_open_url(&tid_open, url_open.clone());
                })
                .child(
                    text(social.title.clone())
                        .font(typo::small())
                        .color(t.accent)
                        .w_full()
                        .wrap(),
                ),
            )
            .child(
                text(social.description.clone())
                    .font(typo::badge())
                    .color(t.content_faint)
                    .w_full()
                    .wrap(),
            )
            .child(button(
                t,
                format!("isr-soc-btn-{tab_id}-{}", social.site.id()),
                post_lbl,
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                Some(&ic::CHEVRON_RIGHT),
                None,
                move |st: &mut WatchmanState| {
                    if let Some(b) = st.browser.find_mut(&tid_slide) {
                        b.social_slider = Some(site);
                    }
                },
            )),
    )
}

/// Right-hand slide-in Social Slider (`SocialSlider` in `IncordSearchResults.tsx`) showing posts
/// and Top 3 most-liked comments (`top_comments`).
fn social_slider(tab_id: &str, social: &SocialResult, t: &WatchmanTheme) -> El {
    let tint = social_tint(social.site, t);
    let tid_close = tab_id.to_string();
    let tid_more = tab_id.to_string();
    let url_more = social.url.clone();

    let mut posts_col = col().w_full().gap(10.0);
    for post in &social.posts {
        let mut pcard = col()
            .w_full()
            .padding(10.0)
            .gap(6.0)
            .radius(8.0)
            .border(t.hair, t.stroke)
            .fill(t.content.alpha(0.03))
            .child(
                text(format!("{} · {} · {}", post.author, post.age, post.reach))
                    .font(typo::badge())
                    .color(t.content_faint),
            )
            .child(
                text(post.text.clone())
                    .font(typo::small())
                    .color(t.content)
                    .w_full()
                    .wrap(),
            );

        if post.comments.is_empty() {
            pcard = pcard.child(
                text("No comments yet.")
                    .font(typo::badge())
                    .color(t.content_faint),
            );
        } else {
            let top = top_comments(&post.comments, TOP_COMMENTS);
            let mut ccol = col().w_full().gap(4.0).pl(8.0);
            for c in top {
                let like_suffix = c.likes.map(|n| format!(" · {n} likes")).unwrap_or_default();
                ccol = ccol.child(
                    text(format!("{} {}{}", c.author, c.text, like_suffix))
                        .font(typo::badge())
                        .color(t.content_secondary)
                        .w_full()
                        .wrap(),
                );
            }
            if post.comments.len() > TOP_COMMENTS {
                ccol = ccol.child(
                    text(format!(
                        "{} more comments on {}",
                        post.comments.len() - TOP_COMMENTS,
                        social.name
                    ))
                    .font(typo::badge())
                    .color(t.content_faint),
                );
            }
            pcard = pcard.child(ccol);
        }
        posts_col = posts_col.child(pcard);
    }

    col()
        .key(format!("isr-slider-{tab_id}-{}", social.site.id()))
        .w(340.0)
        .shrink_by(0.0)
        .h_full()
        .fill(t.sidebar_bg)
        .border(t.hair, t.stroke)
        .padding(14.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .grow(1.0)
                        .min_w(0.0)
                        .child(site_letter_badge(&social.name, tint, t))
                        .child(
                            text(social.title.clone())
                                .font(typo::body_medium())
                                .color(t.content)
                                .truncate(),
                        ),
                )
                .child(icon_button(
                    t,
                    format!("isr-slider-close-{tab_id}"),
                    &ic::CLOSE,
                    "Close",
                    24.0,
                    false,
                    false,
                    move |st: &mut WatchmanState| {
                        if let Some(b) = st.browser.find_mut(&tid_close) {
                            b.social_slider = None;
                        }
                    },
                )),
        )
        .child(el().w_full().h(t.hair).fill(t.stroke))
        .child(
            col()
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .scroll(ScrollSpec::default())
                .child(posts_col),
        )
        .child(button(
            t,
            format!("isr-slider-more-{tab_id}"),
            format!("See more on {}", social.name),
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::EXTERNAL_LINK),
            None,
            None,
            move |st: &mut WatchmanState| {
                st.browser_open_url(&tid_more, url_more.clone());
            },
        ))
}


