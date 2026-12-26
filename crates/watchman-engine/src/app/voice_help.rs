//! 1:1 pure-Rust Watchman Voice Help engine (`voiceHelp.ts` + `voiceHelpCatalog.ts` + `voiceHelpAudio.ts`):
//! - Embeds all 6 hand-written Watchman voice-help catalogs (`_shared.json`, `composer.json`,
//!   `pages.json`, `settings-app.json`, `settings-agents.json`, `settings-workspace.json`).
//! - Exact offline TF-IDF word-weight + synonym + 1-edit typo matcher (zero LLM calls).
//! - Real pure-Rust native MP3 playback via `symphonia` + `cpal` using all 146 pre-recorded
//!   saved sounds (`assets/voice-help/<id>.mp3`), exposing live audio amplitude (`0.0..1.0`),
//!   playback progress (`0.0..1.0`) for sentence-synced captions, and instant Pause/Resume/Stop.

#![forbid(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::Deserialize;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

pub const VOICE_HELP_MATCH_FLOOR: f64 = 0.34;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VoiceHelpTopicKind {
    Answer,
    Page,
    Part,
}

#[derive(Clone, Debug, Deserialize)]
pub struct VoiceHelpSharedLines {
    pub offer: String,
    pub hello: String,
    #[serde(rename = "noMatch")]
    pub no_match: String,
}

#[derive(Clone, Debug, Deserialize)]
struct RawTopic {
    id: String,
    title: String,
    say: String,
    #[serde(default)]
    asks: Vec<String>,
    #[serde(default)]
    anchor: Option<String>,
    #[serde(default)]
    page: bool,
    #[serde(default)]
    choices: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
struct RawPage {
    path: String,
    topics: Vec<RawTopic>,
}

#[derive(Clone, Debug)]
pub struct VoiceHelpEntry {
    pub id: String,
    pub path: String,
    pub title: String,
    pub say: String,
    pub asks: Vec<String>,
    pub anchor: Option<String>,
    pub page: bool,
    pub choices: Vec<String>,
    pub kind: VoiceHelpTopicKind,
}

#[derive(Clone, Debug)]
pub struct VoiceHelpPageGroup {
    pub path: String,
    pub label: String,
    pub entries: Vec<VoiceHelpEntry>,
}

#[derive(Clone, Debug)]
pub struct VoiceHelpMatch {
    pub entry: VoiceHelpEntry,
    pub score: f64,
}

pub struct VoiceHelpCatalog {
    pub shared: VoiceHelpSharedLines,
    pub pages: Vec<VoiceHelpPageGroup>,
    pub entries: Vec<VoiceHelpEntry>,
    by_id: HashMap<String, usize>,
    by_path: HashMap<String, Vec<usize>>,
}

static CATALOG: OnceLock<VoiceHelpCatalog> = OnceLock::new();

pub fn voice_help_catalog() -> &'static VoiceHelpCatalog {
    CATALOG.get_or_init(load_embedded_catalog)
}

fn load_embedded_catalog() -> VoiceHelpCatalog {
    let shared: VoiceHelpSharedLines = serde_json::from_str(include_str!(
        "../../assets/voice-help/content/_shared.json"
    ))
    .unwrap_or(VoiceHelpSharedLines {
        offer: "Want me to explain how this part works?".into(),
        hello: "Hi, I'm your Watchman voice guide.".into(),
        no_match: "I don't have a recording for that exact question yet.".into(),
    });

    let mut raw_pages: Vec<RawPage> = Vec::new();
    if let Ok(composer) = serde_json::from_str::<RawPage>(include_str!(
        "../../assets/voice-help/content/composer.json"
    )) {
        raw_pages.push(composer);
    }
    for src in [
        include_str!("../../assets/voice-help/content/pages.json"),
        include_str!("../../assets/voice-help/content/settings-app.json"),
        include_str!("../../assets/voice-help/content/settings-agents.json"),
        include_str!("../../assets/voice-help/content/settings-workspace.json"),
    ] {
        if let Ok(mut list) = serde_json::from_str::<Vec<RawPage>>(src) {
            raw_pages.append(&mut list);
        }
    }

    let mut entries = Vec::new();
    let mut by_id = HashMap::new();
    let mut by_path: HashMap<String, Vec<usize>> = HashMap::new();
    let mut pages = Vec::new();

    for rp in raw_pages {
        let path = normalize_page_id(&rp.path);
        let label = format_voice_help_page_label(&path);
        let mut page_entries = Vec::new();
        for rt in rp.topics {
            let kind = if rt.page {
                VoiceHelpTopicKind::Page
            } else if rt.anchor.is_some() {
                VoiceHelpTopicKind::Part
            } else {
                VoiceHelpTopicKind::Answer
            };
            let entry = VoiceHelpEntry {
                id: rt.id,
                path: path.clone(),
                title: rt.title,
                say: rt.say,
                asks: rt.asks,
                anchor: rt.anchor,
                page: rt.page,
                choices: rt.choices,
                kind,
            };
            let idx = entries.len();
            by_id.insert(entry.id.clone(), idx);
            by_path.entry(path.clone()).or_default().push(idx);
            page_entries.push(entry.clone());
            entries.push(entry);
        }
        pages.push(VoiceHelpPageGroup {
            path,
            label,
            entries: page_entries,
        });
    }

    VoiceHelpCatalog {
        shared,
        pages,
        entries,
        by_id,
        by_path,
    }
}

impl VoiceHelpCatalog {
    pub fn entry_by_id(&self, id: &str) -> Option<&VoiceHelpEntry> {
        self.by_id.get(id).and_then(|&i| self.entries.get(i))
    }

    pub fn entries_for_page(&self, page_id: &str) -> Vec<&VoiceHelpEntry> {
        let key = normalize_page_id(page_id);
        self.by_path
            .get(&key)
            .map(|ids| {
                ids.iter()
                    .filter_map(|&i| self.entries.get(i))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    }
}

pub fn normalize_page_id(path: &str) -> String {
    let trimmed = path.trim().trim_matches('/');
    if trimmed.is_empty() {
        "composer".into()
    } else {
        trimmed.to_string()
    }
}

pub fn settings_section_from_page_id(page_id: &str) -> Option<&str> {
    let norm = page_id.trim().trim_matches('/');
    norm.strip_prefix("settings/")
}

pub fn format_voice_help_page_label(page_id: &str) -> String {
    match normalize_page_id(page_id).as_str() {
        "composer" => "Session Input Box",
        "shell" => "App Navigation",
        "sessions" => "Project Sessions",
        "chat" => "Chat Page",
        "spaces" => "Agents & Companies",
        "inbox" => "Inbox",
        "automations" => "Automations",
        "memory" => "Memory",
        "network" => "Network",
        "notes" => "Notes",
        "search" => "Global Search",
        "workspace-tools" => "Workspace Tools",
        "settings/general" => "Settings: General",
        "settings/profile" => "Settings: Profile",
        "settings/dna" => "Settings: DNA",
        "settings/appearance" => "Settings: Appearance",
        "settings/keybindings" => "Settings: Keybindings",
        "settings/gestures" => "Settings: Gestures",
        "settings/phones" => "Settings: Phones & Devices",
        "settings/permissions" => "Settings: Permissions",
        "settings/agents" => "Settings: Agents",
        "settings/chat" => "Settings: Chat",
        "settings/design" => "Settings: Design",
        "settings/research" => "Settings: Research",
        "settings/voice" => "Settings: Voice",
        "settings/local-models" => "Settings: Local Models",
        "settings/providers" => "Settings: Providers",
        "settings/skills" => "Settings: Skills",
        "settings/plugins" => "Settings: Plugins",
        "settings/guards" => "Settings: Guards",
        "settings/rules" => "Settings: Rules",
        "settings/account" => "Settings: Account",
        "settings/services" => "Settings: Services",
        "settings/project-sites" => "Settings: Project Sites",
        "settings/project-secrets" => "Settings: Secrets",
        "settings/connectors" => "Settings: Connectors",
        "settings/companies" => "Settings: Companies",
        "settings/team" => "Settings: Team",
        "settings/inbox" => "Settings: Inbox",
        "settings/archive" => "Settings: Archive",
        "settings/worktrees" => "Settings: Worktrees",
        other => return other.to_string(),
    }
    .to_string()
}

/// Estimates which sentence is currently spoken from playback progress `0.0..=1.0`.
pub fn voice_help_sentence_at(say: &str, fraction: f32) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut cur = String::new();
    for ch in say.chars() {
        cur.push(ch);
        if matches!(ch, '.' | '!' | '?') {
            let t = cur.trim();
            if !t.is_empty() {
                parts.push(t.to_string());
            }
            cur.clear();
        }
    }
    let tail = cur.trim();
    if !tail.is_empty() {
        parts.push(tail.to_string());
    }
    if parts.is_empty() {
        return say.to_string();
    }
    if parts.len() == 1 {
        return parts[0].clone();
    }
    let clamped = if fraction.is_finite() {
        fraction.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let total: usize = parts.iter().map(|s| s.len()).sum::<usize>().max(1);
    let mut at = 0usize;
    for s in &parts {
        at += s.len();
        if (at as f32 / total as f32) >= clamped {
            return s.clone();
        }
    }
    parts.last().cloned().unwrap_or_else(|| say.to_string())
}

// ── 1:1 Offline Matcher (`voiceHelp.ts`) ────────────────────────────────────

const STOP_WORDS: &[&str] = &[
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "am", "do", "does", "did", "doing",
    "done", "can", "could", "will", "would", "should", "shall", "may", "might", "must", "i", "me",
    "my", "you", "your", "yours", "we", "us", "our", "it", "its", "this", "that", "these", "those",
    "there", "here", "what", "whats", "which", "who", "whom", "how", "why", "when", "where", "of",
    "to", "in", "on", "for", "with", "at", "by", "from", "about", "into", "over", "as", "and", "or",
    "but", "if", "then", "than", "so", "not", "no", "yes", "please", "tell", "explain", "show",
    "give", "get", "got", "let", "lets", "know", "want", "like", "just", "also", "some", "any",
    "much", "many", "more", "most", "very", "really", "one", "thing", "things", "work", "works",
    "working", "use", "using", "used", "make", "makes",
];

fn synonym(w: &str) -> Option<&'static str> {
    Some(match w {
        "cost" | "costs" | "pricing" | "prices" | "cheap" | "cheaper" | "money" => "price",
        "token" | "tokens" => "token",
        "remember" | "remembers" | "memories" | "recall" | "forget" | "forgets" => "memory",
        "phone" | "mobile" | "iphone" | "android" | "tablet" => "phone",
        "safe" | "safety" | "block" | "blocks" | "guards" | "guardrail" | "guardrails" => "guard",
        "rules" | "policy" | "policies" => "rule",
        "team" | "teammate" | "teammates" | "crew" => "team",
        "sync" => "sync",
        "model" | "models" | "llm" | "llms" => "model",
        "agents" => "agent",
        "subagents" => "subagent",
        "shortcut" | "shortcuts" | "hotkey" | "hotkeys" | "keybindings" => "keybinding",
        "mic" | "microphone" | "dictate" | "dictation" | "speak" | "speech" | "tts" | "stt" => {
            "voice"
        }
        "dark" | "light" | "color" | "colors" | "colour" => "theme",
        "wallpaper" => "background",
        "glass" | "blur" | "transparent" => "translucency",
        "branch" | "branches" | "commit" | "commits" => "git",
        "diff" | "diffs" => "diff",
        "pr" | "prs" | "mr" => "pull",
        "issue" | "issues" => "issue",
        "secret" | "secrets" | "password" | "passwords" | "apikey" | "keychain" => "secret",
        "compress" | "compression" | "shrink" => "compact",
        "warm" | "cold" | "dot" => "cache",
        "mascot" | "runner" | "kai" => "pet",
        "pacman" | "snake" | "chess" | "games" | "game" => "arcade",
        "sandbox" | "worktrees" => "worktree",
        "input" | "prompt" | "chatbox" => "composer",
        "settings" | "setting" | "options" | "option" => "setting",
        "mute" | "alerts" | "alert" | "notify" | "notifications" => "notification",
        "chime" | "sounds" => "sound",
        "browser" => "browser",
        "screenshot" | "screenshots" | "snapshots" => "snapshot",
        _ => return None,
    })
}

fn is_stop(w: &str) -> bool {
    STOP_WORDS.contains(&w)
}

fn stem(w: &str) -> String {
    if w.len() <= 4 || w.ends_with("ss") {
        return w.to_string();
    }
    if let Some(base) = w.strip_suffix("ies") {
        return format!("{base}y");
    }
    if w.ends_with("ches") || w.ends_with("shes") || w.ends_with("sses") || w.ends_with("xes") {
        return w[..w.len() - 2].to_string();
    }
    if w.len() > 5
        && let Some(base) = w.strip_suffix("ing")
    {
        let chars: Vec<char> = base.chars().collect();
        if chars.len() >= 2 && chars[chars.len() - 1] == chars[chars.len() - 2] {
            return chars[..chars.len() - 1].iter().collect();
        }
        return base.to_string();
    }
    if w.len() > 5
        && let Some(base) = w.strip_suffix("ed")
    {
        return base.to_string();
    }
    if let Some(base) = w.strip_suffix('s') {
        return base.to_string();
    }
    w.to_string()
}

fn extract_words(text: &str) -> Vec<String> {
    let plain = text
        .to_ascii_lowercase()
        .replace(['\u{2019}', '\''], "")
        .replace("how much", " price ");
    let mut out = Vec::new();
    for raw in plain.split(|c: char| !(c.is_ascii_alphanumeric() || c == '%')) {
        if raw.is_empty() || is_stop(raw) {
            continue;
        }
        let st = stem(raw);
        let mapped = synonym(raw)
            .or_else(|| synonym(&st))
            .map(str::to_string)
            .unwrap_or(st);
        if !is_stop(&mapped) {
            out.push(mapped);
        }
    }
    out
}

fn unique_words(text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for w in extract_words(text) {
        if seen.insert(w.clone()) {
            out.push(w);
        }
    }
    out
}

fn nearly(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() < 5 || bb.len() < 5 || ab.len().abs_diff(bb.len()) > 1 {
        return false;
    }
    let (mut i, mut j, mut edits) = (0usize, 0usize, 0usize);
    while i < ab.len() && j < bb.len() {
        if ab[i] == bb[j] {
            i += 1;
            j += 1;
            continue;
        }
        edits += 1;
        if edits > 1 {
            return false;
        }
        if ab.len() > bb.len() {
            i += 1;
        } else if bb.len() > ab.len() {
            j += 1;
        } else {
            i += 1;
            j += 1;
        }
    }
    edits + (ab.len() - i) + (bb.len() - j) <= 1
}

pub fn voice_help_asks_about_this_page(question: &str) -> bool {
    let lower = question.to_ascii_lowercase();
    let tokens: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();
    for pair in tokens.windows(2) {
        if matches!(pair[0], "this" | "the" | "current")
            && matches!(pair[1], "page" | "screen" | "section" | "tab" | "box")
        {
            return true;
        }
    }
    false
}

pub fn rank_voice_help(question: &str, on_path: Option<&str>) -> Vec<VoiceHelpMatch> {
    let cat = voice_help_catalog();
    let q = unique_words(question);
    if q.is_empty() {
        return Vec::new();
    }
    let active = on_path.map(normalize_page_id);
    let phrasings: Vec<Vec<Vec<String>>> = cat
        .entries
        .iter()
        .map(|e| {
            let mut list = Vec::with_capacity(1 + e.asks.len());
            let title_w = unique_words(&e.title);
            if !title_w.is_empty() {
                list.push(title_w);
            }
            for a in &e.asks {
                let aw = unique_words(a);
                if !aw.is_empty() {
                    list.push(aw);
                }
            }
            list
        })
        .collect();

    let mut df: HashMap<String, f64> = HashMap::new();
    for list in &phrasings {
        let mut set = HashSet::new();
        for p in list {
            for w in p {
                set.insert(w.clone());
            }
        }
        for w in set {
            *df.entry(w).or_insert(0.0) += 1.0;
        }
    }

    let n_topics = cat.entries.len() as f64;
    let weight = |w: &str| (1.0 + n_topics / df.get(w).copied().unwrap_or(0.5)).ln();
    let q_weight: f64 = q.iter().map(|w| weight(w)).sum();
    if q_weight <= 0.0 {
        return Vec::new();
    }

    let mut scored: Vec<VoiceHelpMatch> = cat
        .entries
        .iter()
        .enumerate()
        .filter_map(|(i, topic)| {
            let mut best = 0.0_f64;
            for (n, p) in phrasings[i].iter().enumerate() {
                let p_weight: f64 = p.iter().map(|w| weight(w)).sum();
                if p_weight <= 0.0 {
                    continue;
                }
                let mut hit = 0.0_f64;
                let mut q_hit = 0.0_f64;
                for w in p {
                    if q.iter().any(|x| nearly(x, w)) {
                        hit += weight(w);
                    }
                }
                for x in &q {
                    if p.iter().any(|w| nearly(x, w)) {
                        q_hit += weight(x);
                    }
                }
                let score = (hit / p_weight)
                    * (q_hit / q_weight).sqrt()
                    * if n == 0 { 0.85 } else { 1.0 };
                if score > best {
                    best = score;
                }
            }
            if best <= 0.0 {
                return None;
            }
            let boost = if active.as_deref() == Some(topic.path.as_str()) {
                1.08
            } else {
                1.0
            };
            Some(VoiceHelpMatch {
                entry: topic.clone(),
                score: best.min(1.0) * boost,
            })
        })
        .collect();

    let kind_ord = |k: VoiceHelpTopicKind| match k {
        VoiceHelpTopicKind::Answer => 0u8,
        VoiceHelpTopicKind::Page => 1,
        VoiceHelpTopicKind::Part => 2,
    };
    scored.sort_by(|a, b| {
        if (b.score - a.score).abs() > 1e-9 {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        } else {
            let ta = (if active.as_deref() == Some(a.entry.path.as_str()) {
                0
            } else {
                3
            }) + kind_ord(a.entry.kind);
            let tb = (if active.as_deref() == Some(b.entry.path.as_str()) {
                0
            } else {
                3
            }) + kind_ord(b.entry.kind);
            ta.cmp(&tb)
        }
    });
    scored
}

pub fn best_voice_help_match(question: &str, on_path: Option<&str>) -> Option<VoiceHelpMatch> {
    rank_voice_help(question, on_path)
        .into_iter()
        .next()
        .filter(|m| m.score >= VOICE_HELP_MATCH_FLOOR)
}

// ── Saved MP3 Resolution & Pure-Rust Native Playback (`symphonia` + `cpal`) ─

pub fn resolve_deck_mp3(deck_name: &str, slide_id: &str) -> Option<PathBuf> {
    let filename = if slide_id.ends_with(".mp3") {
        slide_id.to_string()
    } else {
        format!("{slide_id}.mp3")
    };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        candidates.push(dir.join("assets").join("decks").join(deck_name).join(&filename));
        if let Some(p1) = dir.parent() {
            candidates.push(p1.join("assets").join("decks").join(deck_name).join(&filename));
            if let Some(p2) = p1.parent() {
                candidates.push(p2.join("assets").join("decks").join(deck_name).join(&filename));
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("assets").join("decks").join(deck_name).join(&filename));
    }
    candidates.push(
        PathBuf::from(r"D:\Projects\Watchman-RUST\assets\decks")
            .join(deck_name)
            .join(&filename),
    );
    candidates.push(
        PathBuf::from(r"D:\Projects\watchman\public\decks")
            .join(deck_name)
            .join(&filename),
    );
    candidates.into_iter().find(|p| p.is_file())
}

pub fn resolve_voice_help_mp3(clip_id: &str) -> Option<PathBuf> {
    let filename = if clip_id.ends_with(".mp3") {
        clip_id.to_string()
    } else {
        format!("{clip_id}.mp3")
    };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        candidates.push(dir.join("assets").join("voice-help").join(&filename));
        if let Some(p1) = dir.parent() {
            candidates.push(p1.join("assets").join("voice-help").join(&filename));
            if let Some(p2) = p1.parent() {
                candidates.push(p2.join("assets").join("voice-help").join(&filename));
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("assets").join("voice-help").join(&filename));
    }
    candidates.push(
        PathBuf::from(r"D:\Projects\Watchman-RUST\assets\voice-help").join(&filename),
    );
    candidates.push(
        PathBuf::from(r"D:\Projects\watchman\public\voice-help").join(&filename),
    );
    candidates.into_iter().find(|p| p.is_file())
}

fn decode_mp3_file(path: &PathBuf) -> Result<(Vec<f32>, u32, usize), String> {
    let file = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    hint.with_extension("mp3");
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("probe mp3: {e}"))?;
    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or_else(|| "mp3 has no audio track".to_string())?;
    let track_id = track.id;
    let sample_rate = track.codec_params.sample_rate.unwrap_or(24_000);
    let channels = track
        .codec_params
        .channels
        .map(|c| c.count())
        .unwrap_or(1)
        .max(1);
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("mp3 decoder: {e}"))?;

    let mut samples: Vec<f32> = Vec::new();
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphError::IoError(_)) => break,
            Err(SymphError::ResetRequired) => break,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                let mut buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
                buf.copy_interleaved_ref(decoded);
                samples.extend_from_slice(buf.samples());
            }
            Err(SymphError::DecodeError(_)) => continue,
            Err(_) => break,
        }
    }
    if samples.is_empty() {
        return Err("decoded zero mp3 samples".into());
    }
    Ok((samples, sample_rate, channels))
}

#[derive(Clone, Debug, Default)]
pub struct VoiceHelpPlaybackSnapshot {
    pub active_id: Option<String>,
    pub playing: bool,
    pub paused: bool,
    pub level: f32,
    pub progress: f32,
}

#[derive(Default)]
struct SharedPlayState {
    active_id: Option<String>,
    playing: bool,
    paused: bool,
    level: f32,
    progress: f32,
}

/// Real pure-Rust audio player for Watchman Voice Help pre-recorded MP3 clips.
/// Drives live audio amplitude (`0.0..1.0`) and playback progress (`0.0..1.0`) for captions.
#[derive(Clone)]
pub struct VoiceHelpAudioPlayer {
    run_seq: Arc<AtomicU64>,
    paused_flag: Arc<AtomicBool>,
    state: Arc<Mutex<SharedPlayState>>,
}

impl Default for VoiceHelpAudioPlayer {
    fn default() -> Self {
        Self::new()
    }
}

impl VoiceHelpAudioPlayer {
    pub fn new() -> Self {
        Self {
            run_seq: Arc::new(AtomicU64::new(0)),
            paused_flag: Arc::new(AtomicBool::new(false)),
            state: Arc::new(Mutex::new(SharedPlayState::default())),
        }
    }

    pub fn snapshot(&self) -> VoiceHelpPlaybackSnapshot {
        let g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        VoiceHelpPlaybackSnapshot {
            active_id: g.active_id.clone(),
            playing: g.playing,
            paused: g.paused,
            level: g.level,
            progress: g.progress,
        }
    }

    pub fn play_deck_slide(&self, deck_name: &str, slide_id: String, fallback_secs: f32) {
        let run_id = self.run_seq.fetch_add(1, Ordering::SeqCst) + 1;
        self.paused_flag.store(false, Ordering::SeqCst);
        {
            let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
            g.active_id = Some(slide_id.clone());
            g.playing = true;
            g.paused = false;
            g.level = 0.22;
            g.progress = 0.0;
        }
        let deck = deck_name.to_string();
        let seq = self.run_seq.clone();
        let paused = self.paused_flag.clone();
        let state = self.state.clone();
        std::thread::spawn(move || {
            let decoded = resolve_deck_mp3(&deck, &slide_id).and_then(|p| decode_mp3_file(&p).ok());
            let played_audio = match decoded {
                Some((samples, src_rate, src_ch)) => {
                    play_pcm_via_cpal(samples, src_rate, src_ch, run_id, &seq, &paused, &state)
                }
                None => false,
            };
            if !played_audio {
                let est_secs = fallback_secs.clamp(3.0, 45.0);
                let mut elapsed = 0.0_f32;
                let mut last = Instant::now();
                while seq.load(Ordering::SeqCst) == run_id && elapsed < est_secs {
                    std::thread::sleep(Duration::from_millis(33));
                    let dt = last.elapsed().as_secs_f32();
                    last = Instant::now();
                    if paused.load(Ordering::SeqCst) {
                        continue;
                    }
                    elapsed += dt;
                    let mut g = state.lock().unwrap_or_else(|e| e.into_inner());
                    g.progress = (elapsed / est_secs).clamp(0.0, 1.0);
                    g.level = 0.25 + 0.35 * ((elapsed * 6.0).sin().abs());
                }
            }
            if seq.load(Ordering::SeqCst) == run_id {
                let mut g = state.lock().unwrap_or_else(|e| e.into_inner());
                g.playing = false;
                g.paused = false;
                g.level = 0.0;
                g.progress = 1.0;
            }
        });
    }

    pub fn play(&self, clip_id: String, say: String) {
        let run_id = self.run_seq.fetch_add(1, Ordering::SeqCst) + 1;
        self.paused_flag.store(false, Ordering::SeqCst);
        {
            let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
            g.active_id = Some(clip_id.clone());
            g.playing = true;
            g.paused = false;
            g.level = 0.25;
            g.progress = 0.0;
        }

        let seq = self.run_seq.clone();
        let paused = self.paused_flag.clone();
        let state = self.state.clone();
        std::thread::spawn(move || {
            let decoded = resolve_voice_help_mp3(&clip_id).and_then(|p| decode_mp3_file(&p).ok());
            let played_audio = match decoded {
                Some((samples, src_rate, src_ch)) => {
                    play_pcm_via_cpal(
                        samples,
                        src_rate,
                        src_ch,
                        run_id,
                        &seq,
                        &paused,
                        &state,
                    )
                }
                None => false,
            };

            // Fallback caption cadence if audio device is unavailable (headless / muted host)
            if !played_audio {
                let est_secs = ((say.len() as f32) / 14.5).clamp(2.5, 42.0);
                let mut elapsed = 0.0_f32;
                let mut last = Instant::now();
                while seq.load(Ordering::SeqCst) == run_id && elapsed < est_secs {
                    std::thread::sleep(Duration::from_millis(33));
                    let dt = last.elapsed().as_secs_f32();
                    last = Instant::now();
                    if paused.load(Ordering::SeqCst) {
                        let mut g = state.lock().unwrap_or_else(|e| e.into_inner());
                        g.level = 0.0;
                        g.paused = true;
                        continue;
                    }
                    elapsed += dt;
                    let prog = (elapsed / est_secs).clamp(0.0, 1.0);
                    let lvl = ((elapsed * 9.0).sin().abs() * 0.55 + 0.18).clamp(0.0, 0.9);
                    let mut g = state.lock().unwrap_or_else(|e| e.into_inner());
                    g.paused = false;
                    g.level = lvl;
                    g.progress = prog;
                }
            }

            if seq.load(Ordering::SeqCst) == run_id {
                let mut g = state.lock().unwrap_or_else(|e| e.into_inner());
                g.playing = false;
                g.paused = false;
                g.level = 0.0;
                g.progress = 1.0;
            }
        });
    }

    pub fn pause(&self) {
        self.paused_flag.store(true, Ordering::SeqCst);
        let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if g.playing {
            g.paused = true;
            g.level = 0.0;
        }
    }

    pub fn resume(&self) {
        self.paused_flag.store(false, Ordering::SeqCst);
        let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if g.playing {
            g.paused = false;
        }
    }

    pub fn stop(&self) {
        self.run_seq.fetch_add(1, Ordering::SeqCst);
        self.paused_flag.store(false, Ordering::SeqCst);
        let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        g.active_id = None;
        g.playing = false;
        g.paused = false;
        g.level = 0.0;
        g.progress = 0.0;
    }
}

fn play_pcm_via_cpal(
    samples: Vec<f32>,
    src_rate: u32,
    src_ch: usize,
    run_id: u64,
    seq: &Arc<AtomicU64>,
    paused: &Arc<AtomicBool>,
    state: &Arc<Mutex<SharedPlayState>>,
) -> bool {
    let host = cpal::default_host();
    let Some(device) = host.default_output_device() else {
        return false;
    };
    let Ok(cfg) = device.default_output_config() else {
        return false;
    };
    let out_rate = cfg.sample_rate().0;
    let out_ch = cfg.channels() as usize;

    // Linear-resample mono/stereo PCM to the device's native sample rate & channel count.
    let src_frames = samples.len() / src_ch.max(1);
    if src_frames == 0 {
        return false;
    }
    let ratio = src_rate as f64 / out_rate as f64;
    let out_frames = ((src_frames as f64) / ratio).ceil() as usize;
    let mut resampled = Vec::with_capacity(out_frames * out_ch);
    for f in 0..out_frames {
        let pos = f as f64 * ratio;
        let i0 = (pos.floor() as usize).min(src_frames - 1);
        let i1 = (i0 + 1).min(src_frames - 1);
        let frac = (pos - i0 as f64) as f32;
        for c in 0..out_ch {
            let sc = c.min(src_ch - 1);
            let s0 = samples[i0 * src_ch + sc];
            let s1 = samples[i1 * src_ch + sc];
            resampled.push(s0 + (s1 - s0) * frac);
        }
    }

    let total_samples = resampled.len().max(1);
    let data = Arc::new(resampled);
    let cursor = Arc::new(Mutex::new(0usize));
    let done = Arc::new(AtomicBool::new(false));

    let d_cl = data.clone();
    let c_cl = cursor.clone();
    let done_cl = done.clone();
    let seq_cl = seq.clone();
    let paused_cl = paused.clone();
    let state_cl = state.clone();

    let stream = match cfg.sample_format() {
        cpal::SampleFormat::F32 => device.build_output_stream(
            &cfg.into(),
            move |out: &mut [f32], _| {
                if seq_cl.load(Ordering::SeqCst) != run_id {
                    out.fill(0.0);
                    done_cl.store(true, Ordering::SeqCst);
                    return;
                }
                if paused_cl.load(Ordering::SeqCst) {
                    out.fill(0.0);
                    return;
                }
                let mut pos = c_cl.lock().unwrap_or_else(|e| e.into_inner());
                let mut peak = 0.0_f32;
                for slot in out.iter_mut() {
                    if *pos < d_cl.len() {
                        let s = d_cl[*pos];
                        *pos += 1;
                        peak = peak.max(s.abs());
                        *slot = s;
                    } else {
                        *slot = 0.0;
                    }
                }
                let prog = (*pos as f32 / total_samples as f32).clamp(0.0, 1.0);
                if let Ok(mut g) = state_cl.try_lock() {
                    g.level = (peak * 1.45).clamp(0.0, 1.0);
                    g.progress = prog;
                }
                if *pos >= d_cl.len() {
                    done_cl.store(true, Ordering::SeqCst);
                }
            },
            |_| {},
            None,
        ),
        cpal::SampleFormat::I16 => device.build_output_stream(
            &cfg.into(),
            move |out: &mut [i16], _| {
                if seq_cl.load(Ordering::SeqCst) != run_id {
                    out.fill(0);
                    done_cl.store(true, Ordering::SeqCst);
                    return;
                }
                if paused_cl.load(Ordering::SeqCst) {
                    out.fill(0);
                    return;
                }
                let mut pos = c_cl.lock().unwrap_or_else(|e| e.into_inner());
                let mut peak = 0.0_f32;
                for slot in out.iter_mut() {
                    if *pos < d_cl.len() {
                        let s = d_cl[*pos];
                        *pos += 1;
                        peak = peak.max(s.abs());
                        *slot = (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
                    } else {
                        *slot = 0;
                    }
                }
                let prog = (*pos as f32 / total_samples as f32).clamp(0.0, 1.0);
                if let Ok(mut g) = state_cl.try_lock() {
                    g.level = (peak * 1.45).clamp(0.0, 1.0);
                    g.progress = prog;
                }
                if *pos >= d_cl.len() {
                    done_cl.store(true, Ordering::SeqCst);
                }
            },
            |_| {},
            None,
        ),
        cpal::SampleFormat::U16 => device.build_output_stream(
            &cfg.into(),
            move |out: &mut [u16], _| {
                if seq_cl.load(Ordering::SeqCst) != run_id {
                    out.fill(u16::MAX / 2);
                    done_cl.store(true, Ordering::SeqCst);
                    return;
                }
                if paused_cl.load(Ordering::SeqCst) {
                    out.fill(u16::MAX / 2);
                    return;
                }
                let mut pos = c_cl.lock().unwrap_or_else(|e| e.into_inner());
                let mut peak = 0.0_f32;
                for slot in out.iter_mut() {
                    if *pos < d_cl.len() {
                        let s = d_cl[*pos];
                        *pos += 1;
                        peak = peak.max(s.abs());
                        *slot = ((s.clamp(-1.0, 1.0) * 0.5 + 0.5) * u16::MAX as f32) as u16;
                    } else {
                        *slot = u16::MAX / 2;
                    }
                }
                let prog = (*pos as f32 / total_samples as f32).clamp(0.0, 1.0);
                if let Ok(mut g) = state_cl.try_lock() {
                    g.level = (peak * 1.45).clamp(0.0, 1.0);
                    g.progress = prog;
                }
                if *pos >= d_cl.len() {
                    done_cl.store(true, Ordering::SeqCst);
                }
            },
            |_| {},
            None,
        ),
        _ => return false,
    };

    let Ok(stream) = stream else {
        return false;
    };
    if stream.play().is_err() {
        return false;
    }
    while !done.load(Ordering::SeqCst) && seq.load(Ordering::SeqCst) == run_id {
        std::thread::sleep(Duration::from_millis(25));
    }
    drop(stream);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_catalog_loads_all_pages_matches_offline_and_finds_saved_mp3s() {
        let cat = voice_help_catalog();
        assert!(cat.entries.len() >= 110, "expected full Watchman catalog, got {}", cat.entries.len());
        assert!(cat.pages.len() >= 35, "expected all pages and settings, got {}", cat.pages.len());

        assert!(voice_help_asks_about_this_page("explain this page"));
        assert!(voice_help_asks_about_this_page("what is the current screen"));

        let red_dot = best_voice_help_match("what is the red dot", Some("composer"))
            .expect("red dot matches cache meter");
        assert_eq!(red_dot.entry.id, "composer-cache-dot");

        let pacman = best_voice_help_match("turn off pacman games", Some("settings/chat"))
            .expect("pacman matches chat extras");
        assert_eq!(pacman.entry.id, "setting-chat-extras");

        let black = best_voice_help_match("make dark mode true black", Some("settings/appearance"))
            .expect("true black matches color tint");
        assert_eq!(black.entry.id, "setting-color-tint");

        assert!(
            resolve_voice_help_mp3("composer-summary").is_some(),
            "expected saved MP3 clip composer-summary.mp3 to exist in assets/voice-help/"
        );
        assert!(
            resolve_voice_help_mp3("shared-noMatch").is_some(),
            "expected saved MP3 clip shared-noMatch.mp3 to exist in assets/voice-help/"
        );
    }
}
