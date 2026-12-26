//! Agents › Skills & Tasks tab: live skills & task blackboard + inline Add Skill / Create Task forms.

#![forbid(unsafe_code)]

use rune::{El, col, el, row};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, button, form_surface, glass_input};
use watchman_theme::WatchmanTheme;

use crate::state::WatchmanState;

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let base = crate::pages::settings_http::skills_tasks_view(s, t);

    let add_skill_form = form_surface(
        t,
        Some("Add Skill (POST /memory/skills/add)"),
        row()
            .w_full()
            .gap(8.0)
            .child(
                el().w(180.0).child(glass_input(
                    t,
                    kit,
                    "skill-name-in",
                    &s.ac.skill_name,
                    "Skill name",
                    None,
                    |st: &mut WatchmanState| &mut st.ac.skill_name,
                )),
            )
            .child(
                el().w(220.0).child(glass_input(
                    t,
                    kit,
                    "skill-desc-in",
                    &s.ac.skill_desc,
                    "Short description",
                    None,
                    |st: &mut WatchmanState| &mut st.ac.skill_desc,
                )),
            )
            .child(
                el().grow(1.0).child(glass_input(
                    t,
                    kit,
                    "skill-body-in",
                    &s.ac.skill_body,
                    "Skill instructions…",
                    None,
                    |st: &mut WatchmanState| &mut st.ac.skill_body,
                )),
            )
            .child(button(
                t,
                "skill-add-btn",
                "Add Skill",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                None,
                |st: &mut WatchmanState| st.add_skill_action(),
            )),
    );

    let create_task_form = form_surface(
        t,
        Some("Create Task Blackboard (POST /memory/tasks)"),
        row()
            .w_full()
            .gap(8.0)
            .child(
                el().w(240.0).child(glass_input(
                    t,
                    kit,
                    "task-title-in",
                    &s.ac.task_title,
                    "Task title",
                    None,
                    |st: &mut WatchmanState| &mut st.ac.task_title,
                )),
            )
            .child(
                el().grow(1.0).child(glass_input(
                    t,
                    kit,
                    "task-goal-in",
                    &s.ac.task_goal,
                    "Task goal / acceptance criteria…",
                    None,
                    |st: &mut WatchmanState| &mut st.ac.task_goal,
                )),
            )
            .child(button(
                t,
                "task-create-btn",
                "Create Task",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                None,
                |st: &mut WatchmanState| st.create_task_blackboard_action(),
            )),
    );

    col()
        .key("agents-skills-tasks")
        .w_full()
        .gap(14.0)
        .child(base)
        .child(add_skill_form)
        .child(create_task_form)
}
