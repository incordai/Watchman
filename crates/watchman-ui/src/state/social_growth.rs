//! Reactive actions for Social Growth Copilot: live niche config (`niche_topics`,
//! `monitored_accounts`, `semantic_criteria`), multi-platform trend research, auto-generated
//! niche drafts, approval-card queueing, and post scheduling against `inagent :9186`.

#![forbid(unsafe_code)]

use rune::TextEdit;

use super::WatchmanState;

/// Splits a comma/semicolon/newline-separated string into clean non-empty items.
/// Topic: social growth
fn split_csv_items(raw: &str) -> Vec<String> {
    raw.split([',', ';', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect()
}

impl WatchmanState {
    /// Loads or force-refreshes live Social Growth trends, auto-researched niche drafts,
    /// playbook tips, and editable niche config from `inagent :9186`.
    /// Topic: social growth
    pub fn uma_load_social_growth(&mut self, force_refresh: bool) {
        let Some(handle) = self.app_handle.clone() else {
            self.uma.growth_loading = false;
            self.uma.growth_notice = Some(if force_refresh {
                "Social growth refresh queued.".into()
            } else {
                "Loaded Social Growth Copilot.".into()
            });
            return;
        };
        self.uma.growth_loading = true;
        self.uma.growth_notice = None;
        let _ = rune::task::spawn("watchman-uma-social-growth", move || {
            let res = if force_refresh {
                watchman_engine::refresh_personal_social_growth()
            } else {
                watchman_engine::fetch_personal_social_growth()
            };
            let ctx = watchman_engine::fetch_personal_connectors_context().ok();
            let ctx_summary = ctx
                .and_then(|v| {
                    v.get("summary")
                        .and_then(|x| x.as_str())
                        .map(String::from)
                        .or_else(|| {
                            v.get("connected")
                                .and_then(|x| x.as_array())
                                .map(|a| format!("{} connector(s) in context", a.len()))
                        })
                })
                .unwrap_or_default();
            handle.update_if(move |s, _| {
                s.uma.growth_loading = false;
                if !ctx_summary.is_empty() {
                    s.uma.connectors_context_summary = ctx_summary;
                }
                match res {
                    Ok(snap) => {
                        // Hydrate live niche settings from `inagent` when inputs are blank (never hardcoded).
                        if s.uma.growth_niche_input.text.trim().is_empty()
                            && !snap.niche_topics.is_empty()
                        {
                            s.uma.growth_niche_input = TextEdit::new(snap.niche_topics.join(", "));
                        }
                        if s.uma.growth_monitored_input.text.trim().is_empty()
                            && !snap.monitored_accounts.is_empty()
                        {
                            s.uma.growth_monitored_input =
                                TextEdit::new(snap.monitored_accounts.join(", "));
                        }
                        if s.uma.growth_criteria_input.text.trim().is_empty()
                            && !snap.semantic_criteria.is_empty()
                        {
                            s.uma.growth_criteria_input =
                                TextEdit::new(snap.semantic_criteria.join("; "));
                        }
                        let n_drafts = snap.drafts.len();
                        let n_topics = snap.topics.len();
                        s.uma.growth = snap;
                        if force_refresh {
                            s.uma.growth_notice = Some(format!(
                                "Researched live trends: {n_drafts} niche draft(s), {n_topics} trend/signal(s)."
                            ));
                        }
                    }
                    Err(e) => {
                        s.uma.growth_notice = Some(format!("Social growth offline: {e}"));
                    }
                }
                true
            });
        });
    }

    /// Saves editable niche topics, monitored accounts, and semantic watch rules via
    /// `PUT /v1/personal/social/growth/config` and immediately triggers a live trend & draft sweep.
    /// Topic: social growth
    pub fn uma_save_social_growth_niche_config(&mut self) {
        let patch = watchman_engine::SocialGrowthConfigPatch {
            niche_topics: split_csv_items(&self.uma.growth_niche_input.text),
            monitored_accounts: split_csv_items(&self.uma.growth_monitored_input.text),
            semantic_criteria: split_csv_items(&self.uma.growth_criteria_input.text),
            reddit_username: self.uma.growth.reddit_username.clone(),
            youtube_channel: self.uma.growth.youtube_channel.clone(),
            linkedin_handle: self.uma.growth.linkedin_handle.clone(),
        };
        let Some(handle) = self.app_handle.clone() else {
            self.uma.growth.niche_topics = patch.niche_topics;
            self.uma.growth_notice = Some("Saved niche topics.".into());
            return;
        };
        self.uma.growth_busy = true;
        self.uma.growth_notice = Some("Saving niche & researching live trends…".into());
        let _ = rune::task::spawn("watchman-uma-growth-niche-save", move || {
            let save_res = watchman_engine::save_personal_social_growth_niche_config(&patch);
            let snap_res = if save_res.is_ok() {
                watchman_engine::refresh_personal_social_growth()
            } else {
                Err(save_res.err().unwrap_or_default())
            };
            handle.update_if(move |s, _| {
                s.uma.growth_busy = false;
                match snap_res {
                    Ok(snap) => {
                        let d_cnt = snap.drafts.len();
                        let t_cnt = snap.topics.len();
                        s.uma.growth = snap;
                        s.uma.growth_notice = Some(format!(
                            "Saved niche & researched trends: {d_cnt} ready draft(s), {t_cnt} signal(s)."
                        ));
                    }
                    Err(e) => {
                        s.uma.growth_notice = Some(format!("Niche save/refresh failed: {e}"));
                    }
                }
                true
            });
        });
    }

    /// Pre-fills Niche Topics from active workspace projects and saved Outreach project targeting
    /// so social drafts match what the owner is actively building.
    /// Topic: social growth
    pub fn uma_fill_social_niche_from_projects(&mut self) {
        let mut topics: Vec<String> = split_csv_items(&self.uma.growth_niche_input.text);
        let push_unique = |list: &mut Vec<String>, item: String| {
            let clean = item.trim().to_string();
            if !clean.is_empty() && !list.iter().any(|x| x.eq_ignore_ascii_case(&clean)) {
                list.push(clean);
            }
        };
        for p in self.engine.projects.iter().take(4) {
            push_unique(&mut topics, p.name.clone());
        }
        let targeting = watchman_engine::load_outreach_project_targeting();
        for aud in &targeting.target_audiences {
            push_unique(
                &mut topics,
                watchman_engine::outreach_audience_label(aud).to_string(),
            );
        }
        if topics.is_empty() {
            self.uma.growth_notice =
                Some("Add a project or type your niche topics (comma-separated).".into());
            return;
        }
        self.uma.growth_niche_input = TextEdit::new(topics.join(", "));
        self.uma.growth_notice = Some(
            "Filled niche topics from active projects — click Save Niche & Research to generate drafts."
                .into(),
        );
    }

    /// Loads one auto-researched niche draft from `s.uma.growth.drafts[idx]` into the post editor.
    /// Topic: social growth
    pub fn uma_use_social_draft(&mut self, idx: usize) {
        let Some(draft) = self.uma.growth.drafts.get(idx).cloned() else {
            return;
        };
        if !draft.platform.is_empty() {
            self.uma.growth_platform = draft.platform.clone();
        }
        if !draft.hook_topic.is_empty() {
            self.uma.growth_topic_input = TextEdit::new(&draft.hook_topic);
        }
        self.uma.growth_draft_input = TextEdit::new(&draft.draft_text);
        self.uma.growth_notice = Some(format!(
            "Loaded {} ({}) draft into editor — edit or schedule below.",
            draft.platform.to_uppercase(),
            draft.style
        ));
    }

    /// Queues one auto-researched niche draft as an approval card via `POST /v1/personal/draft/social`.
    /// Topic: social growth
    pub fn uma_queue_social_draft_card(&mut self, idx: usize) {
        let Some(draft) = self.uma.growth.drafts.get(idx).cloned() else {
            return;
        };
        let Some(handle) = self.app_handle.clone() else {
            self.uma.growth_notice = Some("Queued social approval card.".into());
            return;
        };
        self.uma.growth_busy = true;
        let _ = rune::task::spawn("watchman-uma-social-queue-card", move || {
            let prompt = format!("Growth draft ({}) for {}", draft.style, draft.hook_topic);
            let res = watchman_engine::queue_personal_social_draft_card(
                &draft.platform,
                &prompt,
                Some(&draft.draft_text),
                draft.target_url.is_some(),
                draft.target_community.as_deref(),
            );
            handle.update_if(move |s, _| {
                s.uma.growth_busy = false;
                match res {
                    Ok(_) => {
                        s.uma.growth_notice = Some(format!(
                            "Queued {} approval card in your Daily Chat feed.",
                            draft.platform.to_uppercase()
                        ));
                    }
                    Err(e) => {
                        s.uma.growth_notice = Some(format!("Queue card failed: {e}"));
                    }
                }
                true
            });
        });
    }

    /// Schedules one auto-researched niche draft 2 hours from now in one click.
    /// Topic: social growth
    pub fn uma_quick_schedule_social_draft(&mut self, idx: usize) {
        let Some(draft) = self.uma.growth.drafts.get(idx).cloned() else {
            return;
        };
        let Some(handle) = self.app_handle.clone() else {
            self.uma.growth_notice = Some("Scheduled draft (+2h).".into());
            return;
        };
        self.uma.growth_busy = true;
        let _ = rune::task::spawn("watchman-uma-social-quick-sched", move || {
            let res = watchman_engine::schedule_personal_social_post(
                &draft.platform,
                &draft.draft_text,
                Some("+2h"),
            );
            let list = watchman_engine::fetch_personal_social_schedule().ok();
            handle.update_if(move |s, _| {
                s.uma.growth_busy = false;
                if let Some(items) = list {
                    s.uma.growth.scheduled = items;
                }
                match res {
                    Ok(()) => {
                        s.uma.growth_notice = Some(format!(
                            "Scheduled {} niche draft for +2h.",
                            draft.platform.to_uppercase()
                        ));
                    }
                    Err(e) => {
                        s.uma.growth_notice = Some(format!("Quick schedule failed: {e}"));
                    }
                }
                true
            });
        });
    }

    /// Toggles Social Growth Copilot enabled state and persists config.
    /// Topic: social growth
    pub fn uma_toggle_social_growth_enabled(&mut self) {
        let next = !self.uma.growth.enabled;
        self.uma.growth.enabled = next;
        let platforms = if self.uma.growth.platforms.is_empty() {
            vec!["x".into(), "linkedin".into(), "reddit".into()]
        } else {
            self.uma.growth.platforms.clone()
        };
        let Some(handle) = self.app_handle.clone() else {
            self.uma.growth_notice = Some(if next {
                "Social Growth Copilot enabled.".into()
            } else {
                "Social Growth Copilot paused.".into()
            });
            return;
        };
        self.uma.growth_busy = true;
        let _ = rune::task::spawn("watchman-uma-growth-config", move || {
            let res = watchman_engine::save_personal_social_growth_config(next, &platforms);
            handle.update_if(move |s, _| {
                s.uma.growth_busy = false;
                match res {
                    Ok(()) => {
                        s.uma.growth_notice = Some(if next {
                            "Social Growth Copilot enabled.".into()
                        } else {
                            "Social Growth Copilot paused.".into()
                        });
                    }
                    Err(e) => {
                        s.uma.growth_notice = Some(format!("Config update failed: {e}"));
                    }
                }
                true
            });
        });
    }

    /// Generates a fresh social draft for `topic_override` or the typed topic via `POST /v1/personal/draft/social`.
    /// Topic: social growth
    pub fn uma_draft_social_post(&mut self, topic_override: Option<String>) {
        let topic = topic_override
            .unwrap_or_else(|| self.uma.growth_topic_input.text.trim().to_string());
        if topic.is_empty() {
            self.uma.growth_notice = Some("Enter a topic or click Draft on a trend first.".into());
            return;
        }
        let platform = self.uma.growth_platform.clone();
        self.uma.growth_topic_input = TextEdit::new(&topic);
        let Some(handle) = self.app_handle.clone() else {
            let preview = format!("[{}] Draft on: {}", platform.to_uppercase(), topic);
            self.uma.growth_draft_input = TextEdit::new(&preview);
            self.uma.growth_notice = Some("Draft prepared.".into());
            return;
        };
        self.uma.growth_busy = true;
        self.uma.growth_notice = None;
        let _ = rune::task::spawn("watchman-uma-social-draft", move || {
            let res = watchman_engine::draft_personal_social_post(&platform, &topic);
            handle.update_if(move |s, _| {
                s.uma.growth_busy = false;
                match res {
                    Ok(draft) => {
                        s.uma.growth_draft_input = TextEdit::new(&draft);
                        s.uma.growth_notice =
                            Some(format!("Draft ready for {}.", platform.to_uppercase()));
                    }
                    Err(e) => {
                        s.uma.growth_notice = Some(format!("Draft failed: {e}"));
                    }
                }
                true
            });
        });
    }

    /// Schedules the edited social post draft via `POST /v1/personal/social/schedule`.
    /// Topic: social growth
    pub fn uma_schedule_social_post(&mut self) {
        let text = self.uma.growth_draft_input.text.trim().to_string();
        if text.is_empty() {
            self.uma.growth_notice =
                Some("Write or generate a post draft before scheduling.".into());
            return;
        }
        let platform = self.uma.growth_platform.clone();
        let when = self.uma.growth_when_input.text.trim().to_string();
        let Some(handle) = self.app_handle.clone() else {
            self.uma.growth.scheduled.push(watchman_engine::ScheduledSocialPost {
                id: format!("sched-{}", self.next_id),
                platform,
                text,
                scheduled_at: if when.is_empty() {
                    "+2h".into()
                } else {
                    when
                },
                status: "scheduled".into(),
            });
            self.next_id += 1;
            self.uma.growth_draft_input = TextEdit::default();
            self.uma.growth_notice = Some("Post scheduled.".into());
            return;
        };
        self.uma.growth_busy = true;
        let _ = rune::task::spawn("watchman-uma-social-schedule", move || {
            let when_opt = (!when.is_empty()).then_some(when.as_str());
            let res = watchman_engine::schedule_personal_social_post(&platform, &text, when_opt);
            let list = watchman_engine::fetch_personal_social_schedule().ok();
            handle.update_if(move |s, _| {
                s.uma.growth_busy = false;
                if let Some(items) = list {
                    s.uma.growth.scheduled = items;
                }
                match res {
                    Ok(()) => {
                        s.uma.growth_draft_input = TextEdit::default();
                        s.uma.growth_when_input = TextEdit::default();
                        s.uma.growth_notice = Some("Post added to schedule queue.".into());
                    }
                    Err(e) => s.uma.growth_notice = Some(format!("Schedule failed: {e}")),
                }
                true
            });
        });
    }

    /// Deletes a scheduled social post by ID.
    /// Topic: social growth
    pub fn uma_delete_scheduled_post(&mut self, id: String) {
        self.uma.growth.scheduled.retain(|p| p.id != id);
        let Some(handle) = self.app_handle.clone() else {
            self.uma.growth_notice = Some("Removed scheduled post.".into());
            return;
        };
        let _ = rune::task::spawn("watchman-uma-social-schedule-del", move || {
            let res = watchman_engine::delete_personal_social_schedule(&id);
            let list = watchman_engine::fetch_personal_social_schedule().ok();
            handle.update_if(move |s, _| {
                if let Some(items) = list {
                    s.uma.growth.scheduled = items;
                }
                if let Err(e) = res {
                    s.uma.growth_notice = Some(format!("Delete failed: {e}"));
                }
                true
            });
        });
    }

    /// Flushes any due scheduled posts in `inagent`'s outbound queue.
    /// Topic: social growth
    pub fn uma_flush_scheduled_posts(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            self.uma.growth_notice = Some("Flush scheduled queue triggered.".into());
            return;
        };
        self.uma.growth_busy = true;
        let _ = rune::task::spawn("watchman-uma-social-schedule-flush", move || {
            let res = watchman_engine::flush_personal_social_schedule();
            let list = watchman_engine::fetch_personal_social_schedule().ok();
            handle.update_if(move |s, _| {
                s.uma.growth_busy = false;
                if let Some(items) = list {
                    s.uma.growth.scheduled = items;
                }
                match res {
                    Ok(n) => s.uma.growth_notice = Some(format!("Flushed {n} due post(s).")),
                    Err(e) => s.uma.growth_notice = Some(format!("Flush failed: {e}")),
                }
                true
            });
        });
    }

    /// Pins a trending signal into the owner's research template radar.
    /// Topic: social growth
    pub fn uma_push_research_signal(&mut self, signal: String) {
        let clean = signal.trim().to_string();
        if clean.is_empty() {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            self.uma.growth_notice = Some(format!("Added research signal: {clean}"));
            return;
        };
        let _ = rune::task::spawn("watchman-uma-research-signal", move || {
            let res =
                watchman_engine::post_personal_research_signals(std::slice::from_ref(&clean));
            handle.update_if(move |s, _| {
                match res {
                    Ok(_) => {
                        s.uma.growth_notice =
                            Some(format!("Pinned \"{clean}\" to research radar."))
                    }
                    Err(e) => s.uma.growth_notice = Some(format!("Signal save failed: {e}")),
                }
                true
            });
        });
    }
}
