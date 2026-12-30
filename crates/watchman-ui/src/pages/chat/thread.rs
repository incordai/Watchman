//! Unified Chronological UMA Chat Stream (ZERO mode tabs!):
//! Interleaves Daily Briefings (4-slot greetings, Markets, Weather, News, Docs),
//! Actionable Drafts, Undo Receipts, Earned Autonomy banners, Inline Computer Use Execution cards,
//! and regular Markdown Chat Messages in ONE single daily stream, filtered cleanly via the
//! docked quick-filter strip right above the composer.

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Markdown};
use watchman_icons as ic;
use watchman_kit::{
    badge, glass_icon, neu_outset, neu_raised, neu_thinking_dots_inline,
};
use watchman_theme::{WatchmanTheme, typo};

use super::{cards, composer, profile_card};
use crate::state::{
    ChatMessage, UmaChannelFilter, UmaStreamFilter, WatchmanState, classify_card_channel,
    is_briefing_card,
};

enum StreamEntry<'a> {
    Card(&'a watchman_engine::ActivityCardRecord),
    ComputerUse(&'a crate::state::ComputerUseRunCard),
    Message(&'a ChatMessage),
}

/// Renders the chronological UMA Chat message and briefing card stream.
/// Topic: chat thread
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let thread = s.chat_threads.get(s.active_chat).or_else(|| s.chat_threads.first());
    let is_daily = thread.map(|th| th.is_daily).unwrap_or(true);
    let active_day_key = thread
        .map(|th| th.day_key.as_str())
        .filter(|d| !d.trim().is_empty())
        .unwrap_or(s.uma.feed_date.as_str());
    let day_cards = s.uma.visible_cards_for_day(active_day_key);

    // Gather chronological items sorted oldest -> newest
    let mut entries: Vec<(i64, usize, StreamEntry<'_>)> = Vec::new();
    let mut seq = 0usize;

    let filter = s.uma.stream_filter;
    let ch_filter = s.uma.channel_filter;

    if is_daily {
        for card in &day_cards {
            let card = *card;
            if ch_filter != UmaChannelFilter::All && classify_card_channel(card) != ch_filter {
                continue;
            }
            let keep = match filter {
                UmaStreamFilter::All => true,
                UmaStreamFilter::Briefings => is_briefing_card(card),
                UmaStreamFilter::Drafts => card.kind == "draft" || card.kind == "receipt",
                UmaStreamFilter::Alerts => {
                    matches!(card.kind.as_str(), "alert" | "watch" | "warning" | "reminder")
                        || card.connector.starts_with("alert")
                        || card.connector.starts_with("watch")
                        || card.status.eq_ignore_ascii_case("alert")
                }
                UmaStreamFilter::Tasks => false,
                UmaStreamFilter::Chat => false,
            };
            if keep {
                entries.push((card.created_at_unix, seq, StreamEntry::Card(card)));
                seq += 1;
            }
        }
    }

    if let Some(th) = thread {
        for msg in &th.messages {
            let keep = matches!(filter, UmaStreamFilter::All | UmaStreamFilter::Chat);
            if keep {
                entries.push((msg.created_at_unix, seq, StreamEntry::Message(msg)));
                seq += 1;
            }
        }
    }

    for run in &s.uma.cu_runs {
        let keep = matches!(filter, UmaStreamFilter::All | UmaStreamFilter::Tasks);
        if keep {
            entries.push((run.created_at_unix, seq, StreamEntry::ComputerUse(run)));
            seq += 1;
        }
    }

    entries.sort_by_key(|(ts, order, _)| (*ts, *order));
    // Snapshot emptiness before `entries` is consumed by the stream loop so the chat background
    // layer can apply `Show on: Empty only` and `Empty chat visibility` accurately.
    let is_empty_chat = entries.is_empty();

    // Enable cross-message drag selection across the UMA chat stream and honor
    // Settings › Chat › Transcript layout (`full` vs `chat`).
    let full_width = s.agent_sec.chat_prefs.transcript_layout.eq_ignore_ascii_case("full");
    let mut stream = col()
        .key("chat-messages")
        .w_full()
        .gap(12.0)
        .selection_group(true);
    if !full_width {
        stream = stream.max_w(860.0);
    }

    // Top compact Today Channel Strip (`So far today · Email / WhatsApp / X / Calendar`) —
    // shown only when the active daily stream has cards (matching old `AssistantActivityCards.tsx`).
    if is_daily && !day_cards.is_empty() {
        stream = stream.child(cards::today_channel_strip(s, t));
    }

    // First-run UMA Onboarding card
    if is_daily && let Some(onboard) = cards::onboarding_card(s, t) {
        stream = stream.child(onboard);
    }

    // Earned Autonomy promotion banners
    if is_daily && matches!(filter, UmaStreamFilter::All | UmaStreamFilter::Drafts) {
        for ea in &s.uma.earned_autonomy {
            stream = stream.child(cards::earned_autonomy_card(s, t, ea));
        }
    }

    if entries.is_empty() && filter != UmaStreamFilter::All {
        stream = stream.child(neu_outset(
            col()
                .w_full()
                .px(16.0)
                .py(18.0)
                .gap(4.0)
                .center()
                .child(
                    text(format!("No {} items in today's stream yet", filter.label()))
                        .font(typo::label())
                        .color(t.content_secondary),
                )
                .child(
                    text("Switch back to All or ask Uma right below to generate or run one.")
                        .font(typo::small())
                        .color(t.content_faint),
                ),
            t,
            12.0,
        ));
    } else if entries.is_empty() && s.uma.onboarding_dismissed {
        stream = stream.child(neu_outset(
            col()
                .key("chat-empty")
                .w_full()
                .px(20.0)
                .py(26.0)
                .gap(6.0)
                .center()
                .child(glass_icon(t, &ic::SPARKLES, 22.0, t.accent))
                .child(text("UMA Daily Stream").font(typo::title()).color(t.content))
                .child(
                    text("Ask anything, check markets & weather, draft replies, or trigger a Computer Use task — all in one stream.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                ),
            t,
            12.0,
        ));
    } else {
        for (_, _, entry) in entries {
            match entry {
                StreamEntry::Card(card) => {
                    stream = stream.child(cards::activity_card(s, t, kit, card));
                }
                StreamEntry::ComputerUse(run) => {
                    stream = stream.child(cards::computer_use_run_card(t, run));
                }
                StreamEntry::Message(msg) => {
                    stream = stream.child(message_bubble(s, t, kit, msg));
                }
            }
        }
    }

    // Subtle `AssistantFeedbackCard` check-in after >= 4 messages in Personal Chat (`AssistantFeedbackCard.tsx`)
    let msg_count = thread.map(|th| th.messages.len()).unwrap_or(0);
    if !s.uma.busy
        && s.uma.target == crate::state::UmaChatTarget::Personal
        && msg_count >= 4
        && !s.uma.dismissed_card_ids.contains("uma-feedback-checkin")
    {
        stream = stream.child(neu_outset(
            row()
                .key("uma-feedback-checkin")
                .w_full()
                .px(12.0)
                .py(8.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    text("How is Uma's style feeling today?")
                        .font(typo::small())
                        .color(t.content_secondary),
                )
                .child(
                    row()
                        .center_y()
                        .gap(4.0)
                        .child(watchman_kit::button(
                            t,
                            "uma-fb-good",
                            "Just right",
                            watchman_kit::ButtonKind::Ghost,
                            watchman_kit::ButtonSize::Xs,
                            Some(&ic::CHECK),
                            None,
                            None,
                            |st: &mut WatchmanState| {
                                st.uma.dismissed_card_ids.insert("uma-feedback-checkin".into());
                                std::thread::spawn(|| {
                                    let _ = watchman_engine::save_chat_dna_identity_field(
                                        "communication.answer_style",
                                        "communication",
                                        "Current conversational style works well",
                                    );
                                });
                            },
                        ))
                        .child(watchman_kit::button(
                            t,
                            "uma-fb-shorter",
                            "Shorter",
                            watchman_kit::ButtonKind::Ghost,
                            watchman_kit::ButtonSize::Xs,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| {
                                st.uma.dismissed_card_ids.insert("uma-feedback-checkin".into());
                                std::thread::spawn(|| {
                                    let _ = watchman_engine::save_chat_dna_identity_field(
                                        "communication.answer_style",
                                        "communication",
                                        "Prefers concise, shorter replies",
                                    );
                                });
                            },
                        ))
                        .child(watchman_kit::button(
                            t,
                            "uma-fb-deeper",
                            "More detail",
                            watchman_kit::ButtonKind::Ghost,
                            watchman_kit::ButtonSize::Xs,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| {
                                st.uma.dismissed_card_ids.insert("uma-feedback-checkin".into());
                                std::thread::spawn(|| {
                                    let _ = watchman_engine::save_chat_dna_identity_field(
                                        "communication.answer_style",
                                        "communication",
                                        "Prefers detailed, thorough explanations",
                                    );
                                });
                            },
                        )),
                ),
            t,
            10.0,
        ));
    }

    // Live AI Streaming Bubble (renders token-by-token as soon as `TextDelta` arrives!)
    // or Thinking Card while waiting for first token.
    if s.uma.busy {
        let agent_id = s.uma_effective_agent();
        let prov_icon = ic::resolve_provider(&agent_id);
        let model_lbl = s.uma_model_label();
        let status = if s.uma.thinking_status.trim().is_empty() {
            format!("Thinking via {model_lbl}…")
        } else {
            s.uma.thinking_status.clone()
        };
        let elapsed = if s.uma.thinking_started_secs > 0.0
            && s.thinking_anim_secs >= s.uma.thinking_started_secs
        {
            Some(format!(
                "{:.1}s",
                s.thinking_anim_secs - s.uma.thinking_started_secs
            ))
        } else {
            None
        };
        let stream_txt = s.uma.streaming_reply_text.trim();
        if !stream_txt.is_empty() {
            // Render streaming UMA markdown with native GPU Mermaid diagram cards when complete fences appear.
            let live_md = render_chat_markdown_with_mermaid(stream_txt, t, kit, "chat-streaming-md");
            let stream_footer = row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(glass_icon(t, prov_icon, 12.0, t.accent))
                        .child(
                            text(format!("Streaming via {model_lbl}…"))
                                .font(typo::badge())
                                .color(t.content_muted)
                                .truncate(),
                        ),
                )
                .children(elapsed.map(|el_s| {
                    text(el_s)
                        .font(typo::mono())
                        .color(t.content_faint)
                }));
            stream = stream.child(
                row()
                    .key("chat-streaming-bubble")
                    .w_full()
                    .min_w(0.0)
                    .child(neu_outset(
                        col()
                            .w_full()
                            .min_w(0.0)
                            .px(14.0)
                            .py(12.0)
                            .gap(8.0)
                            .child(live_md)
                            .child(stream_footer),
                        t,
                        12.0,
                    )),
            );
        } else {
            let detail: Option<&'static str> = if s.uma.research_on {
                Some("Live research context active")
            } else if s.uma.whiteboard_on {
                Some("Whiteboard visual mode active")
            } else {
                None
            };
            // Exact 1:1 clean borderless inline thinking indicator (matching Coding transcript)
            stream = stream.child(
                col()
                    .key("chat-thinking-inline")
                    .w_full()
                    .py(4.0)
                    .gap(3.0)
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .gap(8.0)
                            .child(glass_icon(t, prov_icon, 13.5, t.content_muted))
                            .child(
                                text(status)
                                    .font(typo::label())
                                    .color(t.content_secondary)
                                    .truncate(),
                            )
                            .child(neu_thinking_dots_inline(
                                t,
                                s.thinking_anim_secs,
                                t.content,
                                8.0,
                            ))
                            .children(elapsed.map(|el_s| {
                                text(el_s)
                                    .font(typo::badge())
                                    .color(t.content_faint)
                            })),
                    )
                    .children(detail.map(|d| {
                        text(d)
                            .font(typo::badge())
                            .color(t.content_faint)
                            .pl(22.0)
                    })),
            );
        }
    }

    let scroll_area = col()
        .key("chat-scroll")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .items_center()
        .scroll(ScrollSpec::stick_bottom())
        .px(24.0)
        .py(16.0)
        .child(stream);

    let live_inline = s
        .live
        .open
        .then(|| crate::pages::live_stage::inline_stage(s, t, kit));

    let runner_ledge = crate::shell::composer_runner::composer_runner_ledge(
        s,
        t,
        s.uma.busy,
        None,
        if s.uma.thinking_status.trim().is_empty() {
            "Uma is working…"
        } else {
            s.uma.thinking_status.as_str()
        },
    );
    let runner_overlay = runner_ledge.map(|ledge| {
        el().key("chat-runner-overlay")
            .pin(Some(0.0), None, Some(0.0), Some(0.0))
            .child(ledge)
    });
    let chat_stage = el()
        .key("chat-scroll-stage")
        .grow(1.0)
        .w_full()
        .min_w(0.0)
        .min_h(0.0)
        .child(scroll_area)
        .children(runner_overlay);

    let chat_main = col()
        .key("chat-main")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .children(live_inline)
        .children((!(s.live.open && s.live.expanded)).then_some(chat_stage))
        .children(profile_card::view(s, t, kit))
        .child(composer::view(s, t, kit, overlays));

    // Render global Settings › Appearance › Background behind the UMA Chat canvas, honoring
    // Empty only vs All sessions, Background effect, and Empty/Session visibility sliders.
    let chat_bg_layer = s.chat_background_image(is_empty_chat).map(|(img, op)| {
        el().key("uma-chat-bg-image")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .opacity(op)
            .pixels_fit(img.pixels(), rune::SurfaceFit::Fill)
    });

    el().key("chat-main-wrap")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .children(chat_bg_layer)
        .child(chat_main)
}

/// Renders a single selectable user or assistant message bubble in the UMA chat stream,
/// always displaying the message's real local date & time (never hardcoded `"now"`).
/// Topic: chat thread
fn message_bubble(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, msg: &ChatMessage) -> El {
    let display_ts = if msg.created_at_unix > 0 {
        watchman_engine::format_local_datetime_from_unix(msg.created_at_unix)
    } else if !msg.timestamp.trim().is_empty() && msg.timestamp != "now" {
        msg.timestamp.clone()
    } else {
        String::new()
    };
    if msg.from_user {
        row()
            .key(format!("msg-{}", msg.id))
            .w_full()
            .justify_end()
            .pl(56.0)
            .child(neu_raised(
                col()
                    .max_w(576.0)
                    .px(14.0)
                    .py(10.0)
                    .gap(5.0)
                    .children((!msg.attachments.is_empty()).then(|| {
                        row().gap(5.0).children(
                            msg.attachments
                                .iter()
                                .map(|a| badge(t, a.label.clone(), t.accent)),
                        )
                    }))
                    // Allow selecting and copying user and assistant UMA chat messages.
                    .child(
                        text(msg.markdown.clone())
                            .font(typo::body())
                            .color(t.content)
                            .selectable(true)
                            .wrap(),
                    )
                    .children((!display_ts.is_empty()).then(|| {
                        row()
                            .w_full()
                            .justify_end()
                            .child(text(display_ts).font(typo::badge()).color(t.content_faint))
                    })),
                t,
                12.0,
            ))
    } else {
        let visible_md = watchman_engine::without_reply_topic(&msg.markdown, false);
        // Render settled UMA messages with native GPU Mermaid cards alongside selectable Markdown.
        let md_body = render_chat_markdown_with_mermaid(
            &visible_md,
            t,
            kit,
            &format!("md-{}", msg.id),
        );
        let author_icon = if msg.author.trim().is_empty() {
            &ic::SPARKLES
        } else {
            ic::resolve_provider(&msg.author)
        };
        neu_outset(
            col()
                .key(format!("msg-{}", msg.id))
                .w_full()
                .px(14.0)
                .py(12.0)
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .child(
                            row()
                                .center_y()
                                .gap(7.0)
                                .child(neu_raised(
                                    el().size(20.0, 20.0)
                                        .center()
                                        .child(glass_icon(t, author_icon, 12.0, t.accent)),
                                    t,
                                    5.0,
                                ))
                                .child(text(msg.author.clone()).font(typo::small()).color(t.content_secondary)),
                        )
                        .child(text(display_ts).font(typo::badge()).color(t.content_faint)),
                )
                .child(md_body)
                .children((!msg.visual_cards.is_empty()).then(|| {
                    col()
                        .w_full()
                        .pt(4.0)
                        .gap(8.0)
                        .children(
                            msg.visual_cards
                                .iter()
                                .map(|card| cards::activity_card(s, t, kit, card)),
                        )
                }))
                .children(s.uma.show_ai_view.then(|| {
                    msg.ai_trace.as_ref().map(|tr| {
                        el().pt(2.0).child(badge(t, tr.clone(), t.content_faint))
                    })
                }).flatten()),
            t,
            12.0,
        )
    }
}

/// Renders Markdown content in UMA Chat while replacing fenced `mermaid` blocks with native
/// GPU-drawn flowchart/diagram cards (`watchman_kit::mermaid_diagram_card`) and keeping all
/// surrounding prose selectable with clickable Watchman Browser links.
/// Topic: chat thread
fn render_chat_markdown_with_mermaid(
    src: &str,
    t: &WatchmanTheme,
    kit: &Kit,
    key_prefix: &str,
) -> El {
    let segments = watchman_kit::split_markdown_and_mermaid(src);
    if !segments
        .iter()
        .any(|seg| matches!(seg, watchman_kit::MdSegment::Mermaid(_)))
    {
        return Markdown::new(src)
            .selectable(true)
            .wrap_anywhere(true)
            .on_link(|st: &mut WatchmanState, url| {
                st.open_link_in_watchman_browser(url.to_string());
            })
            .build(kit)
            .key(key_prefix.to_string());
    }
    let mut stack = col()
        .key(key_prefix.to_string())
        .w_full()
        .min_w(0.0)
        .gap(8.0);
    for (idx, seg) in segments.into_iter().enumerate() {
        match seg {
            watchman_kit::MdSegment::Markdown(md_chunk) => {
                if !md_chunk.trim().is_empty() {
                    stack = stack.child(
                        Markdown::new(&md_chunk)
                            .selectable(true)
                            .wrap_anywhere(true)
                            .on_link(|st: &mut WatchmanState, url| {
                                st.open_link_in_watchman_browser(url.to_string());
                            })
                            .build(kit)
                            .key(format!("{key_prefix}-md-{idx}")),
                    );
                }
            }
            watchman_kit::MdSegment::Mermaid(code) => {
                stack = stack.child(watchman_kit::mermaid_diagram_card(
                    t,
                    format!("{key_prefix}-mermaid-{idx}"),
                    &code,
                ));
            }
        }
    }
    stack
}

#[cfg(test)]
mod tests {
    /// Verifies UMA Chat splits fenced `mermaid` diagrams into native GPU card segments.
    /// Topic: tests
    #[test]
    fn chat_markdown_splits_mermaid_segments() {
        let md = "Architecture:\n```mermaid\nflowchart TD\n  UI --> Engine\n```\nDone.";
        let segs = watchman_kit::split_markdown_and_mermaid(md);
        assert!(segs.iter().any(|s| matches!(s, watchman_kit::MdSegment::Mermaid(c) if c.contains("UI --> Engine"))));
        assert!(segs.iter().any(|s| matches!(s, watchman_kit::MdSegment::Markdown(t) if t.contains("Done."))));
    }
}
