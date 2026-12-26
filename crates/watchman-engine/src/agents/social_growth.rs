//! 1:1 Pure-Rust HTTP client for `inagent :9186` Social Growth Copilot, Post Scheduler,
//! Connector Context, and Research Template Signals (`inagentClient.ts`).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, delete_json, engine_api, get_json, post_json, put_json, read_owner_token};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SocialGrowthTopic {
    pub title: String,
    pub platform: String,
    pub signal: String,
    pub delta: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ScheduledSocialPost {
    pub id: String,
    pub platform: String,
    pub text: String,
    pub scheduled_at: String,
    pub status: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SocialGrowthSnapshot {
    pub summary: String,
    pub enabled: bool,
    pub platforms: Vec<String>,
    pub topics: Vec<SocialGrowthTopic>,
    pub best_times: Vec<String>,
    pub scheduled: Vec<ScheduledSocialPost>,
}

fn s_of(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(Value::as_str) {
            let t = s.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
    }
    String::new()
}

/// `GET /personal/social/growth` + `GET /personal/x/growth` + `GET /personal/social/schedule`
/// + `GET /personal/social/best-times`.
pub fn fetch_personal_social_growth() -> Result<SocialGrowthSnapshot, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::inagent::social_growth(), tok.as_deref())
        .or_else(|_| get_json(&client, &engine_api::inagent::x_growth(), tok.as_deref()))?;

    let mut topics = Vec::new();
    if let Some(arr) = v
        .get("topics")
        .or_else(|| v.get("trends"))
        .or_else(|| v.get("opportunities"))
        .and_then(Value::as_array)
    {
        for item in arr.iter().take(20) {
            let title = s_of(item, &["title", "topic", "text", "headline"]);
            if title.is_empty() {
                continue;
            }
            topics.push(SocialGrowthTopic {
                title,
                platform: {
                    let p = s_of(item, &["platform", "channel", "source"]);
                    if p.is_empty() { "x".into() } else { p }
                },
                signal: s_of(item, &["signal", "reason", "summary"]),
                delta: s_of(item, &["delta", "score", "trend"]),
            });
        }
    }

    let platforms = v
        .get("platforms")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_else(|| vec!["x".into(), "linkedin".into(), "reddit".into()]);

    let best_times = get_json(
        &client,
        &engine_api::inagent::social_best_times(),
        tok.as_deref(),
    )
    .ok()
    .and_then(|bt| {
        bt.get("windows")
            .or_else(|| bt.get("best_times"))
            .or_else(|| bt.get("slots"))
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|x| {
                        x.as_str()
                            .map(String::from)
                            .or_else(|| {
                                let label = s_of(x, &["label", "window", "time"]);
                                (!label.is_empty()).then_some(label)
                            })
                    })
                    .take(6)
                    .collect()
            })
    })
    .unwrap_or_default();

    let scheduled = fetch_personal_social_schedule().unwrap_or_default();

    Ok(SocialGrowthSnapshot {
        summary: {
            let s = s_of(&v, &["summary", "headline", "status"]);
            if s.is_empty() {
                format!("{} trend(s) · {} scheduled", topics.len(), scheduled.len())
            } else {
                s
            }
        },
        enabled: v.get("enabled").and_then(Value::as_bool).unwrap_or(true),
        platforms,
        topics,
        best_times,
        scheduled,
    })
}

/// `PUT /personal/social/growth/config` (with fallback to `PUT /personal/x/growth/config`).
pub fn save_personal_social_growth_config(enabled: bool, platforms: &[String]) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let payload = json!({ "enabled": enabled, "platforms": platforms });
    put_json(
        &client,
        &engine_api::inagent::social_growth_config(),
        payload.clone(),
        tok.as_deref(),
    )
    .or_else(|_| {
        put_json(
            &client,
            &engine_api::inagent::x_growth_config(),
            payload,
            tok.as_deref(),
        )
    })?;
    Ok(())
}

/// `POST /personal/social/growth/refresh` (with fallback to `POST /personal/x/growth/refresh`).
pub fn refresh_personal_social_growth() -> Result<SocialGrowthSnapshot, String> {
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    let _ = post_json(
        &client,
        &engine_api::inagent::social_growth_refresh(),
        json!({}),
        tok.as_deref(),
    )
    .or_else(|_| {
        post_json(
            &client,
            &engine_api::inagent::x_growth_refresh(),
            json!({}),
            tok.as_deref(),
        )
    })?;
    fetch_personal_social_growth()
}

/// `POST /personal/draft/social`.
pub fn draft_personal_social_post(platform: &str, topic: &str) -> Result<String, String> {
    let client = client_with_timeout(18_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::inagent::draft_social(),
        json!({ "platform": platform, "topic": topic, "prompt": topic }),
        tok.as_deref(),
    )?;
    let txt = s_of(&v, &["draft", "text", "body", "content"]);
    if txt.is_empty() {
        Err("Engine returned an empty social draft.".into())
    } else {
        Ok(txt)
    }
}

/// `GET /personal/social/schedule`.
pub fn fetch_personal_social_schedule() -> Result<Vec<ScheduledSocialPost>, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::inagent::social_schedule(), tok.as_deref())?;
    let arr = v
        .get("items")
        .or_else(|| v.get("scheduled"))
        .or_else(|| v.get("posts"))
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let mut out = Vec::new();
    if let Some(items) = arr {
        for (i, item) in items.iter().enumerate() {
            let text = s_of(item, &["text", "body", "content"]);
            if text.is_empty() {
                continue;
            }
            out.push(ScheduledSocialPost {
                id: {
                    let id = s_of(item, &["id"]);
                    if id.is_empty() { format!("sched-{i}") } else { id }
                },
                platform: {
                    let p = s_of(item, &["platform", "channel"]);
                    if p.is_empty() { "x".into() } else { p }
                },
                text,
                scheduled_at: s_of(item, &["scheduled_at", "run_at", "when"]),
                status: {
                    let st = s_of(item, &["status"]);
                    if st.is_empty() { "scheduled".into() } else { st }
                },
            });
        }
    }
    Ok(out)
}

/// `POST /personal/social/schedule`.
pub fn schedule_personal_social_post(
    platform: &str,
    text: &str,
    scheduled_at: Option<&str>,
) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let mut body = json!({ "platform": platform, "text": text });
    if let Some(when) = scheduled_at.filter(|s| !s.trim().is_empty()) {
        body["scheduled_at"] = json!(when.trim());
    }
    post_json(
        &client,
        &engine_api::inagent::social_schedule(),
        body,
        tok.as_deref(),
    )?;
    Ok(())
}

/// `DELETE /personal/social/schedule/{id}`.
pub fn delete_personal_social_schedule(id: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let _ = delete_json(
        &client,
        &engine_api::inagent::social_schedule_item(id),
        tok.as_deref(),
    )?;
    Ok(())
}

/// `POST /personal/social/schedule/flush`.
pub fn flush_personal_social_schedule() -> Result<u32, String> {
    let client = client_with_timeout(12_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::inagent::social_schedule_flush(),
        json!({}),
        tok.as_deref(),
    )?;
    Ok(v.get("flushed")
        .or_else(|| v.get("sent"))
        .and_then(Value::as_u64)
        .unwrap_or(0) as u32)
}

/// `GET /personal/connectors/context`.
pub fn fetch_personal_connectors_context() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(
        &client,
        &engine_api::inagent::connectors_context(),
        tok.as_deref(),
    )
}

/// `POST /personal/research/template/signals`.
pub fn post_personal_research_signals(signals: &[String]) -> Result<Value, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::research_template_signals(),
        json!({ "signals": signals }),
        tok.as_deref(),
    )
}
