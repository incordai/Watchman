//! Compact Step-by-Step User Profile Onboarding Strip (`ProfileCard` from `ProfileForm.tsx` +
//! `profileSteps.ts` + `profileCardShown.ts`):
//! Shown directly above the Chat composer ONLY when:
//! - User profile has NOT been saved yet (`user_profile.name.trim().is_empty()`)
//! - `!s.uma.profile_card_dismissed`
//! - Active chat thread has `messages.is_empty()` (`messageCount == 0`)
//!
//! Displays ONE step at a time across 6 steps (`name` -> `place` -> `country` -> `job` ->
//! `interests` -> `dob`) styled in Watchman's global transparent neumorphic-glass design.

#![forbid(unsafe_code)]

use rune::{El, Key, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_input, icon_button, neu_outset,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub const PROFILE_STEP_COUNT: usize = 6;

struct StepSpec {
    key: &'static str,
    title: &'static str,
    placeholder: &'static str,
    required: bool,
}

const STEPS: [StepSpec; PROFILE_STEP_COUNT] = [
    StepSpec {
        key: "name",
        title: "Name",
        placeholder: "Type your name",
        required: true,
    },
    StepSpec {
        key: "place",
        title: "City",
        placeholder: "City (e.g. Austin) — or Skip",
        required: false,
    },
    StepSpec {
        key: "country",
        title: "Country",
        placeholder: "Country — or Skip",
        required: false,
    },
    StepSpec {
        key: "job",
        title: "Work",
        placeholder: "Your work or role — or Skip",
        required: false,
    },
    StepSpec {
        key: "interests",
        title: "Interests",
        placeholder: "e.g. AI, chess, music — or Skip",
        required: false,
    },
    StepSpec {
        key: "dob",
        title: "Birthday",
        placeholder: "YYYY-MM-DD — or Skip",
        required: false,
    },
];

fn step_question(step_idx: usize, assistant_name: &str) -> String {
    match step_idx {
        0 => format!("What should {assistant_name} call you?"),
        1 => "Where do you live?".into(),
        2 => "Which country are you in?".into(),
        3 => "What do you do?".into(),
        4 => "What topics or hobbies are you into?".into(),
        _ => "Optional: your date of birth? (YYYY-MM-DD)".into(),
    }
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> Option<El> {
    if !s.uma_profile_card_shown() {
        return None;
    }

    let step_idx = s.uma.profile_step.min(PROFILE_STEP_COUNT - 1);
    let step = &STEPS[step_idx];
    let is_last = step_idx + 1 >= PROFILE_STEP_COUNT;
    let assistant_name = if s.uma.settings.assistant_name.trim().is_empty() {
        "Uma"
    } else {
        s.uma.settings.assistant_name.trim()
    };
    let has_name = !s.uma.profile_name_input.text.trim().is_empty();
    let saving = s.uma.profile_saving;

    let mut dots = row().center_y().gap(4.0);
    for idx in 0..PROFILE_STEP_COUNT {
        let w = if idx == step_idx { 16.0 } else { 6.0 };
        let bg = if idx == step_idx {
            t.accent
        } else if idx < step_idx {
            t.accent.alpha(0.45)
        } else {
            t.content_faint.alpha(0.28)
        };
        dots = dots.child(el().size(w, 5.0).fill(bg).radius(3.0));
    }

    let step_input = match step_idx {
        0 => glass_input(
            t,
            kit,
            "chat-profile-step-name",
            &s.uma.profile_name_input,
            step.placeholder,
            Some(&ic::USER),
            |st: &mut WatchmanState| &mut st.uma.profile_name_input,
        ),
        1 => glass_input(
            t,
            kit,
            "chat-profile-step-place",
            &s.uma.profile_place_input,
            step.placeholder,
            None,
            |st: &mut WatchmanState| &mut st.uma.profile_place_input,
        ),
        2 => glass_input(
            t,
            kit,
            "chat-profile-step-country",
            &s.uma.profile_country_input,
            step.placeholder,
            None,
            |st: &mut WatchmanState| &mut st.uma.profile_country_input,
        ),
        3 => glass_input(
            t,
            kit,
            "chat-profile-step-job",
            &s.uma.profile_job_input,
            step.placeholder,
            None,
            |st: &mut WatchmanState| &mut st.uma.profile_job_input,
        ),
        4 => glass_input(
            t,
            kit,
            "chat-profile-step-interests",
            &s.uma.profile_interests_input,
            step.placeholder,
            None,
            |st: &mut WatchmanState| &mut st.uma.profile_interests_input,
        ),
        _ => glass_input(
            t,
            kit,
            "chat-profile-step-dob",
            &s.uma.profile_dob_input,
            step.placeholder,
            None,
            |st: &mut WatchmanState| &mut st.uma.profile_dob_input,
        ),
    };

    let input_wrap = el()
        .key(format!("chat-profile-input-wrap-{}", step.key))
        .grow(1.0)
        .min_w(180.0)
        .on_key(|st: &mut WatchmanState, ev, _| {
            if ev.key == Key::Enter {
                st.uma_profile_next_or_save();
                return true;
            }
            false
        })
        .child(step_input);

    let mut actions = row().shrink_by(0.0).center_y().gap(5.0);
    if step_idx > 0 {
        actions = actions.child(button(
            t,
            "chat-profile-back",
            "Back",
            ButtonKind::Ghost,
            ButtonSize::Xs,
            Some(&ic::ARROW_LEFT),
            None,
            Some("Previous step"),
            |st: &mut WatchmanState| st.uma_profile_back(),
        ));
    }
    if !step.required && !is_last {
        actions = actions.child(button(
            t,
            "chat-profile-skip",
            "Skip",
            ButtonKind::Ghost,
            ButtonSize::Xs,
            None,
            None,
            Some("Skip this optional step"),
            |st: &mut WatchmanState| st.uma_profile_skip(),
        ));
    }
    actions = actions.child(button(
        t,
        "chat-profile-next",
        if saving {
            "Saving…"
        } else if is_last {
            "Save"
        } else {
            "Next"
        },
        ButtonKind::Primary,
        ButtonSize::Xs,
        Some(if is_last {
            &ic::CHECK
        } else {
            &ic::CHEVRON_RIGHT
        }),
        None,
        None,
        |st: &mut WatchmanState| st.uma_profile_next_or_save(),
    ));
    if has_name && !is_last {
        actions = actions.child(button(
            t,
            "chat-profile-finish",
            if saving { "Saving…" } else { "Finish" },
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::CHECK),
            None,
            Some("Save profile now"),
            |st: &mut WatchmanState| st.uma_profile_finish(),
        ));
    }

    Some(
        el().key("chat-profile-card-slot")
            .w_full()
            .px(24.0)
            .pb(6.0)
            .child(
                col()
                    .w_full()
                    .items_center()
                    .child(
                        el().w_full().max_w(860.0).child(neu_outset(
                            col()
                                .key(format!("chat-profile-card-{}", step.key))
                                .w_full()
                                .px(14.0)
                                .py(10.0)
                                .gap(7.0)
                                .child(
                                    row()
                                        .w_full()
                                        .center_y()
                                        .justify_between()
                                        .gap(8.0)
                                        .child(
                                            row()
                                                .grow(1.0)
                                                .min_w(0.0)
                                                .center_y()
                                                .gap(8.0)
                                                .child(badge(
                                                    t,
                                                    format!(
                                                        "{} / {} · {}",
                                                        step_idx + 1,
                                                        PROFILE_STEP_COUNT,
                                                        step.title
                                                    ),
                                                    t.accent,
                                                ))
                                                .child(
                                                    text(step_question(step_idx, assistant_name))
                                                        .font(typo::label())
                                                        .color(t.content)
                                                        .truncate(),
                                                ),
                                        )
                                        .child(
                                            row()
                                                .shrink_by(0.0)
                                                .center_y()
                                                .gap(8.0)
                                                .child(dots)
                                                .child(icon_button(
                                                    t,
                                                    "chat-profile-dismiss",
                                                    &ic::CLOSE,
                                                    "Not now",
                                                    20.0,
                                                    false,
                                                    false,
                                                    |st: &mut WatchmanState| {
                                                        st.uma_profile_dismiss()
                                                    },
                                                )),
                                        ),
                                )
                                .child(
                                    row()
                                        .w_full()
                                        .center_y()
                                        .gap(6.0)
                                        .child(input_wrap)
                                        .child(actions),
                                )
                                .children(s.uma.profile_error.as_ref().map(|err| {
                                    text(err.clone())
                                        .font(typo::small())
                                        .color(t.danger)
                                        .wrap()
                                })),
                            t,
                            12.0,
                        )),
                    ),
            ),
    )
}
