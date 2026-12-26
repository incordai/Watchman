//! Watchman Live — Meeting Scribe, Silent / Talk-on-Demand Routing, Auto-Saved Watchman Notes,
//! Local Recordings Storage (`Videos/Watchman Live` / `Movies/Watchman Live`), Live Vision temp
//! frames, and Post-Call 16 kHz WAV STT Decoder + Inmem AI DNA KB Ingestion.
//!
//! Direct 1:1 pure-Rust port of:
//! - `src/features/live/model/liveMeetingNotes.ts`
//! - `src/features/live/model/umaMeetingDecoder.ts`
//! - `src/features/live/model/meetingRecorder.ts`
//! - `src-tauri/src/integrations/live_recordings.rs`

#![deny(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::WatchmanLiveMode;
use crate::{
    NoteRecord, current_unix_ms, dna_ai_kb_ingest, encode_pcm16_wav, refine_ai_dna_rule,
    save_note_full, stt_transcribe_wav,
};

const FOLDER_NAME: &str = "Watchman Live";
const VISION_TEMP_FOLDER: &str = "watchman-live-vision";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UmaMeetingVoiceMode {
    #[default]
    Talk,
    OnDemand,
    Silent,
}

impl UmaMeetingVoiceMode {
    pub fn next(self) -> Self {
        match self {
            Self::Talk => Self::OnDemand,
            Self::OnDemand => Self::Silent,
            Self::Silent => Self::Talk,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Talk => "Interactive Live",
            Self::OnDemand => "On Demand (speaks when asked)",
            Self::Silent => "Silent (Notes & STT only)",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::Talk => "Talk",
            Self::OnDemand => "On Demand",
            Self::Silent => "Silent",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LiveMeetingUtterance {
    pub at_ms: i64,
    pub speaker: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LiveMeetingSession {
    pub note_id: String,
    pub room_id: String,
    pub mode: WatchmanLiveMode,
    pub title: String,
    pub started_at_ms: i64,
    pub ended_at_ms: Option<i64>,
    pub voice_mode: UmaMeetingVoiceMode,
    pub is_public: bool,
    pub share_url: Option<String>,
    pub participants: Vec<String>,
    pub utterances: Vec<LiveMeetingUtterance>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TranscriptSegment {
    pub start_sec: u64,
    pub end_sec: u64,
    pub speaker: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DecodedMeetingReport {
    pub id: String,
    pub room_id: String,
    pub mode: WatchmanLiveMode,
    pub recorded_at_ms: i64,
    pub duration_ms: u64,
    pub speakers: Vec<String>,
    pub topics: Vec<String>,
    pub action_items: Vec<String>,
    pub decisions: Vec<String>,
    pub segments: Vec<TranscriptSegment>,
    pub transcript: String,
    pub summary: String,
}

const UMA_ACCENT_ALIASES: [&str; 5] = ["uma", "ooma", "huma", "yuma", "umaa"];

/// Returns `true` when a spoken meeting utterance explicitly addresses Uma (or asks the AI
/// for its opinion, summary, or an answer) so `OnDemand` mode only speaks when invited.
pub fn is_addressed_to_uma(raw_text: &str, assistant_name: &str) -> bool {
    let lower = raw_text.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();

    let custom = assistant_name.trim().to_ascii_lowercase();
    for w in &words {
        if UMA_ACCENT_ALIASES.contains(w) || (custom.len() >= 2 && *w == custom) {
            return true;
        }
    }
    for phrase in [
        "ask the ai",
        "ask ai",
        "ask the assistant",
        "ask assistant",
        "ask watchman",
        "hey ai",
        "hi ai",
        "hey assistant",
        "hey watchman",
        "what does the ai",
        "what does the assistant",
        "ai opinion",
        "assistant opinion",
        "ai summarize",
        "ai what do you think",
    ] {
        if lower.contains(phrase) {
            return true;
        }
    }
    false
}

pub fn format_live_timestamp(sec: u64) -> String {
    let m = sec / 60;
    let rem = sec % 60;
    format!("{m:02}:{rem:02}")
}

pub fn format_recording_duration(ms: u64) -> String {
    let total = ms / 1000;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

fn is_filler_line(s: &str) -> bool {
    let clean = s
        .trim()
        .trim_end_matches(['.', '!', '?', ','])
        .to_ascii_lowercase();
    matches!(
        clean.as_str(),
        "yeah"
            | "yes"
            | "yep"
            | "yup"
            | "no"
            | "nope"
            | "ok"
            | "okay"
            | "sure"
            | "right"
            | "uh"
            | "um"
            | "hmm"
            | "mhm"
            | "aha"
            | "got it"
            | "cool"
            | "nice"
            | "thanks"
            | "thank you"
            | "hello"
            | "hi"
            | "hey"
            | "bye"
            | "goodbye"
    )
}

pub fn extract_main_meeting_points(
    utterances: &[LiveMeetingUtterance],
    max_points: usize,
) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for u in utterances {
        let speaker = if u.speaker.trim().is_empty() {
            "Participant"
        } else {
            u.speaker.trim()
        };
        let txt = u.text.trim();
        if txt.len() < 12 || is_filler_line(txt) {
            continue;
        }
        let key: String = txt
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || c.is_whitespace())
            .collect();
        if seen.insert(key) {
            out.push(format!("**{speaker}:** {txt}"));
            if out.len() >= max_points {
                break;
            }
        }
    }
    out
}

fn has_action_cue(s: &str) -> bool {
    let l = s.to_ascii_lowercase();
    [
        "todo",
        "to do",
        "action item",
        "we need to",
        "i will",
        "i'll",
        "let's",
        "lets ",
        "remember to",
        "follow up",
        "make sure",
        "assign",
        "ship ",
        "fix ",
        "deploy",
        "build ",
        "schedule",
    ]
    .iter()
    .any(|k| l.contains(k))
}

fn has_decision_cue(s: &str) -> bool {
    let l = s.to_ascii_lowercase();
    [
        "decided",
        "decision",
        "agreed",
        "go with",
        "finalized",
        "approved",
        "lesson",
        "always do",
        "never do",
    ]
    .iter()
    .any(|k| l.contains(k))
}

const STOP_WORDS: [&str; 32] = [
    "the", "and", "for", "that", "this", "with", "from", "have", "will", "your", "about", "they",
    "them", "there", "their", "what", "when", "where", "which", "would", "could", "should", "into",
    "just", "like", "then", "than", "also", "been", "being", "going", "need",
];

pub fn build_decoded_meeting_report(
    segments: Vec<TranscriptSegment>,
    room_id: &str,
    mode: WatchmanLiveMode,
    recorded_at_ms: i64,
    duration_ms: u64,
    speakers: Vec<String>,
) -> DecodedMeetingReport {
    let cleaned: Vec<TranscriptSegment> = segments
        .into_iter()
        .map(|mut s| {
            s.text = s.text.trim().to_string();
            s
        })
        .filter(|s| !s.text.is_empty())
        .collect();

    let transcript = cleaned
        .iter()
        .map(|s| format!("[{}] {}: {}", format_live_timestamp(s.start_sec), s.speaker, s.text))
        .collect::<Vec<_>>()
        .join("\n");

    let mut action_items = Vec::new();
    let mut decisions = Vec::new();
    let mut freq: HashMap<String, usize> = HashMap::new();

    for seg in &cleaned {
        let line = format!("{}: {}", seg.speaker, seg.text);
        if has_action_cue(&seg.text) && action_items.len() < 10 {
            action_items.push(line.clone());
        }
        if has_decision_cue(&seg.text) && decisions.len() < 8 {
            decisions.push(line);
        }
        for raw_w in seg
            .text
            .to_ascii_lowercase()
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
        {
            if raw_w.len() >= 4 && !STOP_WORDS.contains(&raw_w) {
                *freq.entry(raw_w.to_string()).or_insert(0) += 1;
            }
        }
    }

    let mut pairs: Vec<(String, usize)> = freq.into_iter().collect();
    pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let topics: Vec<String> = pairs.into_iter().take(6).map(|(w, _)| w).collect();

    let mut uniq_speakers = Vec::new();
    for sp in speakers
        .into_iter()
        .chain(cleaned.iter().map(|s| s.speaker.clone()))
    {
        let t = sp.trim().to_string();
        if !t.is_empty() && !uniq_speakers.contains(&t) {
            uniq_speakers.push(t);
        }
    }
    let mins = (duration_ms / 60_000).max(1);
    let topic_line = if topics.is_empty() {
        "General discussion.".to_string()
    } else {
        format!("Topics: {}.", topics.join(", "))
    };
    let action_line = if action_items.is_empty() {
        String::new()
    } else {
        format!(" {} action item(s) captured.", action_items.len())
    };
    let kind_lbl = if mode == WatchmanLiveMode::Team {
        "Team live meeting"
    } else {
        "Uma live session"
    };
    let summary = format!(
        "{kind_lbl} ({room_id}, ~{mins}m, speakers: {}). {topic_line}{action_line}",
        if uniq_speakers.is_empty() {
            "local".into()
        } else {
            uniq_speakers.join(", ")
        }
    );

    let slug = super::sanitize_live_room_slug(&format!("{}_{room_id}_{recorded_at_ms}", mode.as_str()), "live");

    DecodedMeetingReport {
        id: format!("uma_meeting_{slug}"),
        room_id: room_id.to_string(),
        mode,
        recorded_at_ms,
        duration_ms,
        speakers: uniq_speakers,
        topics,
        action_items,
        decisions,
        segments: cleaned,
        transcript,
        summary,
    }
}

pub fn format_meeting_note_markdown(
    session: &LiveMeetingSession,
) -> (String, String, Vec<String>, DecodedMeetingReport) {
    let segs: Vec<TranscriptSegment> = session
        .utterances
        .iter()
        .filter(|u| !u.text.trim().is_empty())
        .map(|u| {
            let start_sec = ((u.at_ms - session.started_at_ms).max(0) / 1000) as u64;
            TranscriptSegment {
                start_sec,
                end_sec: start_sec + 3,
                speaker: if u.speaker.trim().is_empty() {
                    "Participant".into()
                } else {
                    u.speaker.trim().into()
                },
                text: u.text.trim().into(),
            }
        })
        .collect();
    let last_ms = session
        .ended_at_ms
        .or_else(|| session.utterances.last().map(|u| u.at_ms))
        .unwrap_or_else(current_unix_ms);
    let dur_ms = (last_ms - session.started_at_ms).max(1_000) as u64;

    let report = build_decoded_meeting_report(
        segs,
        &session.room_id,
        session.mode,
        session.started_at_ms,
        dur_ms,
        session.participants.clone(),
    );

    let base_title = if !session.title.trim().is_empty() {
        session.title.trim().to_string()
    } else if !report.topics.is_empty() {
        format!("Meeting: {}", report.topics.iter().take(3).cloned().collect::<Vec<_>>().join(", "))
    } else {
        "Live Meeting Notes".into()
    };
    let main_points = extract_main_meeting_points(&session.utterances, 12);
    let mut lines = vec![
        format!("# {base_title}"),
        String::new(),
        format!("- **Room:** `{}`", session.room_id),
        format!("- **Duration:** {}", format_recording_duration(report.duration_ms)),
        format!(
            "- **Participants:** {}",
            if report.speakers.is_empty() {
                "Host".into()
            } else {
                report.speakers.join(", ")
            }
        ),
        format!("- **Uma Mode:** {}", session.voice_mode.label()),
    ];
    if let Some(ref url) = session.share_url
        && session.is_public
    {
        lines.push(format!("- **Share Link:** {url}"));
    }
    lines.push(String::new());
    lines.push("## Summary".into());
    lines.push(report.summary.clone());

    if !main_points.is_empty() {
        lines.push(String::new());
        lines.push("## Main Points".into());
        for pt in main_points {
            lines.push(format!("- {pt}"));
        }
    }
    if !report.decisions.is_empty() {
        lines.push(String::new());
        lines.push("## Decisions".into());
        for d in &report.decisions {
            lines.push(format!("- {d}"));
        }
    }
    if !report.action_items.is_empty() {
        lines.push(String::new());
        lines.push("## Action Items".into());
        for a in &report.action_items {
            lines.push(format!("- [ ] {a}"));
        }
    }
    if !report.segments.is_empty() {
        lines.push(String::new());
        lines.push("## Transcript".into());
        for s in &report.segments {
            lines.push(format!(
                "- `[{}]` **{}:** {}",
                format_live_timestamp(s.start_sec),
                s.speaker,
                s.text
            ));
        }
    }

    let mut tags = vec![
        "meeting".to_string(),
        if session.is_public {
            "public-meeting".to_string()
        } else {
            "live-meeting".to_string()
        },
    ];
    for t in report.topics.iter().take(3) {
        tags.push(t.clone());
    }
    (base_title, lines.join("\n"), tags, report)
}

pub fn format_recent_meeting_context(session: &LiveMeetingSession, max_utterances: usize) -> String {
    let start = session.utterances.len().saturating_sub(max_utterances);
    let slice = &session.utterances[start..];
    if slice.is_empty() {
        return String::new();
    }
    let mut lines = vec![
        format!(
            "LIVE MEETING CONTEXT (\"{}\", participants: {}):",
            if session.title.is_empty() {
                "Live Meeting"
            } else {
                session.title.as_str()
            },
            if session.participants.is_empty() {
                "Host".into()
            } else {
                session.participants.join(", ")
            }
        ),
        "Someone in the meeting asked for your input/opinion. Answer concisely and grounded in the discussion below:"
            .into(),
    ];
    for u in slice {
        let sec = ((u.at_ms - session.started_at_ms).max(0) / 1000) as u64;
        lines.push(format!(
            "[{}] {}: {}",
            format_live_timestamp(sec),
            u.speaker,
            u.text
        ));
    }
    lines.join("\n")
}

/// Upserts a live meeting session into Watchman's persistent Notes (`notes.json`)
/// and optionally ingests the report into Inmem AI DNA KB & Agent DNA.
pub fn save_live_meeting_note(
    session: &LiveMeetingSession,
    project_scope: &str,
    ingest_memory: bool,
) -> Result<(NoteRecord, DecodedMeetingReport), String> {
    let (title, body, tags, report) = format_meeting_note_markdown(session);
    let saved = save_note_full(
        Some(&session.note_id),
        &title,
        &body,
        false,
        project_scope,
        &tags,
        false,
    )?;
    if ingest_memory && !report.segments.is_empty() {
        ingest_meeting_report_into_inmem(&report);
    }
    Ok((saved, report))
}

/// Persists a `DecodedMeetingReport` into Inmem AI KB (`/memory/dna/ai/kb/ingest`)
/// and Agent DNA (`/memory/dna/ai/refine`).
pub fn ingest_meeting_report_into_inmem(report: &DecodedMeetingReport) {
    let primary_topic = report
        .topics
        .first()
        .cloned()
        .unwrap_or_else(|| format!("{}_{}", report.mode.as_str(), report.room_id));
    let topic_slug = super::sanitize_live_room_slug(&primary_topic, "meeting");
    let title = format!(
        "{}: {}",
        if report.mode == WatchmanLiveMode::Team {
            "Team Meeting"
        } else {
            "Uma Live"
        },
        report.room_id
    );
    let mut content = format!(
        "# {title}\nSpeakers: {}\nTopics: {}\n\n## Summary\n{}\n",
        report.speakers.join(", "),
        report.topics.join(", "),
        report.summary
    );
    if !report.action_items.is_empty() {
        content.push_str("\n## Action Items\n");
        for a in &report.action_items {
            content.push_str(&format!("- {a}\n"));
        }
    }
    if !report.transcript.is_empty() {
        content.push_str("\n## Transcript\n");
        content.push_str(&report.transcript);
    }
    let _ = dna_ai_kb_ingest(&title, &content);
    let _ = refine_ai_dna_rule(
        Some(&report.id),
        &format!("topic:{topic_slug}"),
        &format!("Live meeting {}", report.room_id),
        std::slice::from_ref(&report.summary),
        &[],
    );
}

// ── Local Recordings Folder (`~/Movies/Watchman Live` or `%USERPROFILE%\Videos\Watchman Live`) ─

pub fn recordings_dir_from_home(home: &Path, is_macos: bool) -> PathBuf {
    home.join(if is_macos { "Movies" } else { "Videos" })
        .join(FOLDER_NAME)
}

pub fn ensure_live_recordings_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "Could not locate user home directory.".to_string())?;
    let dir = recordings_dir_from_home(&home, cfg!(target_os = "macos"));
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create Watchman Live folder ({}): {e}", dir.display()))?;
    Ok(dir)
}

pub fn sanitize_recording_filename(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 140 {
        return Err("Recording filename must be 1–140 characters.".into());
    }
    let path = Path::new(trimmed);
    let mut comps = path.components();
    let Some(Component::Normal(name)) = comps.next() else {
        return Err("Recording filename must not contain directory traversal.".into());
    };
    if comps.next().is_some() {
        return Err("Recording filename must not contain slashes.".into());
    }
    let clean = name.to_string_lossy().into_owned();
    let lower = clean.to_ascii_lowercase();
    if !(lower.ends_with(".wav") || lower.ends_with(".webm") || lower.ends_with(".mp4")) {
        return Err("Recording filename must end with .wav, .webm, or .mp4.".into());
    }
    if !clean
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err("Recording filename contains unsupported characters.".into());
    }
    Ok(clean)
}

pub fn build_live_recording_filename(room_id: &str, mode: WatchmanLiveMode, ext: &str) -> String {
    let slug = super::sanitize_live_room_slug(room_id, "room");
    let ts = current_unix_ms() / 1000;
    format!("watchman-{}-{slug}-{ts}.{ext}", mode.as_str())
}

/// Saves a 16 kHz mono PCM meeting audio recording into `%USERPROFILE%\Videos\Watchman Live`
/// (or `~/Movies/Watchman Live` on macOS) and returns the full file path.
pub fn save_live_recording_wav(
    pcm_16k_mono: &[i16],
    room_id: &str,
    mode: WatchmanLiveMode,
) -> Result<PathBuf, String> {
    let dir = ensure_live_recordings_dir()?;
    let fname = sanitize_recording_filename(&build_live_recording_filename(room_id, mode, "wav"))?;
    let full = dir.join(fname);
    let wav = encode_pcm16_wav(pcm_16k_mono, 16_000, 1);
    fs::write(&full, &wav).map_err(|e| format!("Failed to write recording: {e}"))?;
    Ok(full)
}

/// Decodes recorded 16 kHz mono PCM samples in 25-second slices through `inmem` STT
/// (`POST /memory/stt/transcribe`), builds a `DecodedMeetingReport`, and ingests it into Uma memory.
pub fn decode_pcm16k_meeting_for_uma(
    pcm_16k_mono: &[i16],
    room_id: &str,
    mode: WatchmanLiveMode,
    recorded_at_ms: i64,
    speakers: Vec<String>,
) -> DecodedMeetingReport {
    let chunk_samples = 16_000usize * 25;
    let mut segments = Vec::new();
    let speaker_lbl = if speakers.len() == 1 {
        speakers[0].clone()
    } else if mode == WatchmanLiveMode::Team {
        "Team".into()
    } else {
        "Conversation".into()
    };

    for (idx, slice) in pcm_16k_mono.chunks(chunk_samples).enumerate() {
        let peak = slice.iter().map(|&s| s.unsigned_abs()).max().unwrap_or(0);
        if peak < 120 {
            continue;
        }
        let wav = encode_pcm16_wav(slice, 16_000, 1);
        if let Ok(txt) = stt_transcribe_wav(&wav, "en", "", "")
            && !txt.trim().is_empty()
        {
            let start_sec = (idx * 25) as u64;
            segments.push(TranscriptSegment {
                start_sec,
                end_sec: start_sec + 25,
                speaker: speaker_lbl.clone(),
                text: txt.trim().to_string(),
            });
        }
    }

    let dur_ms = ((pcm_16k_mono.len() as u64) * 1000 / 16_000).max(1_000);
    let report = build_decoded_meeting_report(segments, room_id, mode, recorded_at_ms, dur_ms, speakers);
    if !report.segments.is_empty() {
        ingest_meeting_report_into_inmem(&report);
    }
    report
}

/// Saves a temporary camera/screen vision frame inside `<temp>/watchman-live-vision`.
pub fn save_live_vision_temp_frame(filename: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let clean = filename.trim();
    if clean.is_empty()
        || clean.contains('/')
        || clean.contains('\\')
        || clean.contains("..")
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err("Invalid vision frame filename.".into());
    }
    let dir = std::env::temp_dir().join(VISION_TEMP_FOLDER);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let full = dir.join(clean);
    fs::write(&full, bytes).map_err(|e| e.to_string())?;
    Ok(full)
}

/// Removes temporary live vision frames strictly inside `<temp>/watchman-live-vision`.
pub fn cleanup_live_vision_temp_frames() -> u32 {
    let dir = std::env::temp_dir().join(VISION_TEMP_FOLDER);
    let Ok(rd) = fs::read_dir(&dir) else {
        return 0;
    };
    let mut removed = 0u32;
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_file() && fs::remove_file(p).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Persists Uma's real-time Live visual observations (how the user looks, outfit, what they showed
/// on camera or shared window) into Inmem Agent DNA (`topic:live_session`) & AI KB so future
/// non-Live chats naturally remember it (`umaMeetingDecoder.ts` 1:1 port).
pub fn record_uma_live_visual_observation(
    user_text: &str,
    uma_reply: &str,
    has_camera: bool,
    active_window_label: Option<&str>,
) {
    if !has_camera && active_window_label.is_none() {
        return;
    }
    let clean = uma_reply.trim();
    if clean.len() < 12 {
        return;
    }
    let lower = clean.to_ascii_lowercase();
    let has_visual_cue = [
        "wearing", "wear", "shirt", "t-shirt", "hoodie", "jacket", "glasses", "beard", "hair",
        "look", "looking", "smile", "holding", "showing", "room", "desk", "background", "outfit",
        "screen", "window", "color",
    ]
    .iter()
    .any(|k| lower.contains(k));
    if !has_visual_cue {
        return;
    }
    let excerpt: String = clean.chars().take(420).collect();
    let ctx = match (has_camera, active_window_label) {
        (true, Some(w)) => format!("Live camera + window ({w})"),
        (true, None) => "Live camera".to_string(),
        (false, Some(w)) => format!("Live window ({w})"),
        (false, None) => return,
    };
    let content = format!(
        "Uma Live Visual Observation ({ctx})\nUser: {}\nObservation: {}",
        user_text.trim().chars().take(180).collect::<String>(),
        excerpt
    );
    let id = format!("live_obs_{}", current_unix_ms() / 1000);
    let _ = dna_ai_kb_ingest("Uma Live Visual Observation", &content);
    let _ = refine_ai_dna_rule(
        Some(&id),
        "topic:live_session",
        "Live visual observation",
        &[excerpt],
        &[],
    );
}
