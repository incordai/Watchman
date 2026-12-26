//! Live `live.incord.ai` room join grant, security policy (public vs password-protected),
//! and guest microphone moderation (`Open` / `Mute on Join` / `Hard Mute` / Speak Requests).
//! Direct 1:1 HTTP control-plane counterpart to `liveMoqRoomClient.ts`.

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, current_unix_ms, url_encode};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveRoomAudioMode {
    #[default]
    Open,
    MuteOnJoin,
    HardMute,
}

impl LiveRoomAudioMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::MuteOnJoin => "mute_on_join",
            Self::HardMute => "hard_mute",
        }
    }

    #[allow(clippy::should_implement_trait)]
    pub fn from_str(raw: &str) -> Self {
        match raw.trim() {
            "mute_on_join" => Self::MuteOnJoin,
            "hard_mute" => Self::HardMute,
            _ => Self::Open,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Open => "Open",
            Self::MuteOnJoin => "Mute on Join",
            Self::HardMute => "Hard Mute",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSpeakRequest {
    #[serde(default)]
    pub identity: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub requested_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveRoomPolicySnapshot {
    #[serde(default)]
    pub password_protected: bool,
    #[serde(default)]
    pub audio_mode: LiveRoomAudioMode,
    #[serde(default = "default_true")]
    pub can_unmute: bool,
    #[serde(default)]
    pub speak_requested: bool,
    #[serde(default = "default_true")]
    pub host_present: bool,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub speak_requests: Vec<LiveSpeakRequest>,
    #[serde(default)]
    pub allowed_speakers: Vec<String>,
}

fn default_true() -> bool {
    true
}

impl Default for LiveRoomPolicySnapshot {
    fn default() -> Self {
        Self {
            password_protected: false,
            audio_mode: LiveRoomAudioMode::Open,
            can_unmute: true,
            speak_requested: false,
            host_present: true,
            updated_at: 0,
            speak_requests: Vec::new(),
            allowed_speakers: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LiveMoqJoinGrant {
    pub path: String,
    pub relay: String,
    pub token: String,
    pub lifetime: Option<u64>,
}

/// Generates a URL-safe random secret token for host/session identification.
pub fn generate_live_secret() -> String {
    let mut seed = (current_unix_ms() as u64)
        ^ (std::process::id() as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    let mut out = String::with_capacity(43);
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    for _ in 0..43 {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        out.push(ALPHABET[(seed as usize) % ALPHABET.len()] as char);
    }
    out
}

fn parse_policy_value(v: &Value) -> LiveRoomPolicySnapshot {
    let audio_mode = v
        .get("audioMode")
        .and_then(Value::as_str)
        .map(LiveRoomAudioMode::from_str)
        .unwrap_or(LiveRoomAudioMode::Open);
    let speak_requests = v
        .get("speakRequests")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get("identity").and_then(Value::as_str)?.trim();
                    if id.is_empty() {
                        return None;
                    }
                    Some(LiveSpeakRequest {
                        identity: id.to_string(),
                        name: item
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("Guest")
                            .to_string(),
                        requested_at: item.get("requestedAt").and_then(Value::as_i64).unwrap_or(0),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let allowed_speakers = v
        .get("allowedSpeakers")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();

    LiveRoomPolicySnapshot {
        password_protected: v
            .get("passwordProtected")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        audio_mode,
        can_unmute: v.get("canUnmute").and_then(Value::as_bool).unwrap_or(true),
        speak_requested: v
            .get("speakRequested")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        host_present: v
            .get("hostPresent")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        updated_at: v
            .get("updatedAt")
            .and_then(Value::as_i64)
            .unwrap_or_else(current_unix_ms),
        speak_requests,
        allowed_speakers,
    }
}

/// `POST {origin}/api/room/{roomName}/join` — requests a signed MoQ relay join grant.
pub fn request_live_room_join(
    origin: &str,
    room_name: &str,
    secret: &str,
    host_token: Option<&str>,
) -> Result<LiveMoqJoinGrant, String> {
    let url = format!(
        "{}/api/room/{}/join",
        origin.trim_end_matches('/'),
        url_encode(room_name)
    );
    let mut body = json!({ "secret": secret });
    if let Some(ht) = host_token.filter(|s| !s.is_empty()) {
        body["hostToken"] = json!(ht);
    }
    let agent = client_with_timeout(6_000);
    let mut resp = agent
        .post(&url)
        .send_json(body)
        .map_err(|e| format!("Live room join failed: {e}"))?;
    let status = resp.status().as_u16();
    let v = resp.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    if status >= 400 {
        return Err(format!("Live room join failed (HTTP {status})"));
    }
    let relay = v
        .get("relay")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let token = v
        .get("token")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let path = v
        .get("path")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if relay.is_empty() || token.is_empty() || path.is_empty() {
        return Err("Live room join returned an incomplete relay grant.".into());
    }
    Ok(LiveMoqJoinGrant {
        path,
        relay,
        token,
        lifetime: v.get("lifetime").and_then(Value::as_u64),
    })
}

/// `GET {origin}/api/room/{roomName}/policy` — polls room password status & guest speak requests.
pub fn fetch_live_room_policy(
    origin: &str,
    room_name: &str,
    host_token: &str,
) -> Result<LiveRoomPolicySnapshot, String> {
    let url = format!(
        "{}/api/room/{}/policy",
        origin.trim_end_matches('/'),
        url_encode(room_name)
    );
    let agent = client_with_timeout(4_500);
    let mut resp = agent
        .get(&url)
        .header("X-Host-Token", host_token)
        .call()
        .map_err(|e| format!("Room policy fetch failed: {e}"))?;
    let status = resp.status().as_u16();
    let v = resp.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    if status >= 400 {
        return Err(format!("Room policy HTTP {status}"));
    }
    Ok(parse_policy_value(&v))
}

/// `POST {origin}/api/room/{roomName}/policy` — updates room password & guest mic moderation mode.
pub fn update_live_room_security(
    origin: &str,
    room_name: &str,
    host_token: &str,
    password: Option<&str>,
    clear_password: bool,
    audio_mode: Option<LiveRoomAudioMode>,
) -> Result<LiveRoomPolicySnapshot, String> {
    let url = format!(
        "{}/api/room/{}/policy",
        origin.trim_end_matches('/'),
        url_encode(room_name)
    );
    let mut body = json!({ "hostToken": host_token });
    if clear_password {
        body["clearPassword"] = json!(true);
    } else if let Some(pw) = password.filter(|s| !s.trim().is_empty()) {
        body["password"] = json!(pw.trim());
    }
    if let Some(m) = audio_mode {
        body["audioMode"] = json!(m.as_str());
    }
    let agent = client_with_timeout(6_000);
    let mut resp = agent
        .post(&url)
        .send_json(body)
        .map_err(|e| format!("Room security update failed: {e}"))?;
    let status = resp.status().as_u16();
    let v = resp.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    if status >= 400 {
        return Err(format!("Room security update failed (HTTP {status})"));
    }
    Ok(parse_policy_value(&v))
}

/// `POST {origin}/api/room/{roomName}/speak-decision` — approves, revokes, dismisses, or mutes all guests.
pub fn send_live_speak_decision(
    origin: &str,
    room_name: &str,
    host_token: &str,
    identity: Option<&str>,
    allow: Option<bool>,
    dismiss: bool,
    mute_all: bool,
) -> Result<LiveRoomPolicySnapshot, String> {
    let url = format!(
        "{}/api/room/{}/speak-decision",
        origin.trim_end_matches('/'),
        url_encode(room_name)
    );
    let mut body = json!({ "hostToken": host_token });
    if let Some(id) = identity {
        body["identity"] = json!(id);
    }
    if let Some(a) = allow {
        body["allow"] = json!(a);
    }
    if dismiss {
        body["dismiss"] = json!(true);
    }
    if mute_all {
        body["muteAll"] = json!(true);
    }
    let agent = client_with_timeout(6_000);
    let mut resp = agent
        .post(&url)
        .send_json(body)
        .map_err(|e| format!("Speak decision failed: {e}"))?;
    let status = resp.status().as_u16();
    let v = resp.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    if status >= 400 {
        return Err(format!("Speak decision failed (HTTP {status})"));
    }
    Ok(parse_policy_value(&v))
}

#[cfg(test)]
mod tests {
    use crate::live::*;
    use std::path::{Path, PathBuf};

    #[test]
    fn live_links_parse_and_sanitize_identically_to_reference() {
        assert_eq!(
            team_live_share_url("Alpha Team!", Some("https://live.incord.ai")),
            "https://live.incord.ai/team/alpha-team"
        );
        assert_eq!(
            uma_live_share_url("uma-daily-sync", Some("https://live.incord.ai")),
            "https://live.incord.ai/uma/daily-sync"
        );
        assert_eq!(
            parse_live_share_url("https://live.incord.ai/team/eng-core"),
            Some((WatchmanLiveMode::Team, "eng-core".into()))
        );
        assert_eq!(
            parse_live_share_url("https://live.incord.ai/uma/standup"),
            Some((WatchmanLiveMode::Uma, "standup".into()))
        );
        assert_eq!(
            resolve_moq_room_name(WatchmanLiveMode::Uma, "uma-demo"),
            "uma-demo"
        );
    }

    #[test]
    fn live_meeting_scribe_address_detection_and_markdown_note_work() {
        assert!(is_addressed_to_uma("Hey Uma, what do you think?", "Uma"));
        assert!(is_addressed_to_uma("Can we ask the AI for its opinion?", "Uma"));
        assert!(!is_addressed_to_uma("Let's review the sprint backlog tomorrow.", "Uma"));

        let session = LiveMeetingSession {
            note_id: "uma-meeting-test".into(),
            room_id: "uma-sprint".into(),
            mode: WatchmanLiveMode::Uma,
            title: "Sprint Sync".into(),
            started_at_ms: 1_760_000_000_000,
            ended_at_ms: Some(1_760_000_180_000),
            voice_mode: UmaMeetingVoiceMode::OnDemand,
            is_public: true,
            share_url: Some("https://live.incord.ai/uma/sprint".into()),
            participants: vec!["You".into(), "Alex".into()],
            utterances: vec![
                LiveMeetingUtterance {
                    at_ms: 1_760_000_010_000,
                    speaker: "You".into(),
                    text: "We decided to ship Watchman Live in pure Rust.".into(),
                },
                LiveMeetingUtterance {
                    at_ms: 1_760_000_060_000,
                    speaker: "Alex".into(),
                    text: "Action item: I will wire xcap screen capture today.".into(),
                },
            ],
        };
        let (title, md, tags, report) = format_meeting_note_markdown(&session);
        assert_eq!(title, "Sprint Sync");
        assert!(md.contains("## Decisions"));
        assert!(md.contains("## Action Items"));
        assert!(md.contains("## Transcript"));
        assert!(tags.contains(&"public-meeting".to_string()));
        assert_eq!(report.decisions.len(), 1);
        assert!(!report.action_items.is_empty());
    }

    #[test]
    fn live_screen_source_ids_and_recording_paths_validate() {
        assert_eq!(parse_screen_source_id("display:1").unwrap(), ScreenTarget::Display(1));
        assert_eq!(parse_screen_source_id("window:42").unwrap(), ScreenTarget::Window(42));
        assert!(parse_screen_source_id("window:0").is_err());
        assert!(parse_screen_source_id("evil:1").is_err());
        assert!(is_excluded_live_app("watchman-desktop", 1, 99));
        assert!(!is_excluded_live_app("Google Chrome", 1, 99));

        assert_eq!(
            recordings_dir_from_home(Path::new("/Users/me"), true),
            PathBuf::from("/Users/me/Movies/Watchman Live")
        );
        assert_eq!(
            recordings_dir_from_home(Path::new("C:/Users/me"), false),
            PathBuf::from("C:/Users/me/Videos/Watchman Live")
        );
        assert!(sanitize_recording_filename("../bad.wav").is_err());
        assert!(sanitize_recording_filename("watchman-uma-room-1.wav").is_ok());
    }
}
