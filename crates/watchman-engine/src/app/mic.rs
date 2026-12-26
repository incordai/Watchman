//! Cross-platform live microphone capture (macOS CoreAudio / Windows WASAPI / Linux ALSA)
//! via `cpal`, 500 ms circular pre-roll ring buffer, adaptive noise-floor VAD, offline
//! Rustpotter + STT wake-word standby detection, pure-Rust 16 kHz mono PCM16 WAV encoder,
//! and live STT dictation bridge (`app/audio.rs`).

#![deny(unsafe_code)]

use std::collections::VecDeque;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::{Deserialize, Serialize};

use super::audio::{
    is_tts_speaking, stt_transcribe_wav_with_keep_words, transcribe_wav_with_keep_words,
};
use super::rustpotter_wake::wake_rustpotter_check_pcm;
use super::sonora_audio::denoise_mono16k_i16;
use super::voice_commands::{match_voice_command_fuzzy, phrase_likeness};
use super::voice_teach::normalise_voice_phrase;

const MODEL_RATE_HZ: u32 = 16_000;
const VAD_FRAME_MS: usize = 30;
const VAD_FRAME_LEN: usize = (MODEL_RATE_HZ as usize * VAD_FRAME_MS) / 1_000; // 480 samples
const VAD_MIN_PITCH_HZ: usize = 70;
const VAD_MAX_PITCH_HZ: usize = 400;
const VAD_MIN_LAG: usize = MODEL_RATE_HZ as usize / VAD_MAX_PITCH_HZ; // 40
const VAD_MAX_LAG: usize = (MODEL_RATE_HZ as usize).div_ceil(VAD_MIN_PITCH_HZ); // 229
const VAD_PRE_ROLL_MS: usize = 500;
const VAD_FLOOR_WINDOW_MS: usize = 2_000;
const VAD_MIN_COMMAND_MS: usize = 90;
const VAD_ACTIVE_MIN_VOICED_MS: usize = 200;
const VAD_ACTIVE_SILENCE_MS: usize = 560;
const VAD_ACTIVE_MAX_MS: usize = 28_000;
const VAD_ACTIVE_MIN_LEVEL: f32 = 0.008;
const VAD_ACTIVE_ABOVE_FLOOR: f32 = 2.9;
const VAD_ACTIVE_VOICING: f32 = 0.48;
const VAD_CMD_MIN_VOICED_MS: usize = 120;
const VAD_CMD_SILENCE_MS: usize = 500;
const VAD_STANDBY_MAX_MS: usize = 4_000;
const VAD_CMD_MIN_LEVEL: f32 = 0.0035;
const VAD_CMD_ABOVE_FLOOR: f32 = 2.1;
const VAD_CMD_VOICING: f32 = 0.38;
const RUSTPOTTER_ACTIVE_MAX_SPEECH_MS: u64 = 1_850;
const COMMAND_PHRASE_MAX_MS: u64 = 2_500;
pub const ACTIVE_DICTATION_PROMPT: &str = "Send. Go. Submit.";

/// Exact `wakeWord.ts:87-112`: words local STT frequently confuses with short names like "Uma".
const FALSE_POSITIVE_WORDS: &[&str] = &[
    "um", "uh", "uhm", "hmm", "human", "humans", "woman", "women", "humor", "humour", "rumor",
    "rumour", "summer", "number", "you", "may", "coma", "aroma", "trauma", "drama", "mama",
];

/// Exact `wakeWord.ts:115-125`: trailing wake filler words stripped when waking so they aren't dictated.
const WAKE_FILLER_TAILS: &[&str] = &[
    "wake",
    "wake up",
    "start",
    "start listening",
    "listen",
    "are you there",
    "come back",
    "turn on",
    "hands free",
];

/// Exact `wakeWord.ts:64-83`: accepted prefixes before the wake name in standby mode.
const STANDBY_PREFIXES: &[&str] = &[
    "hey", "he", "hay", "ay", "eh", "ey", "a", "hi", "hai", "high", "ok", "okay", "yo", "hello",
    "halo", "alo", "oye", "oi",
];

const DEFAULT_UMA_PRONUNCIATIONS: &[&str] = &[
    "uma", "ooma", "oooma", "oma", "yuma", "youma", "umar", "oomah", "umah", "huma", "umma",
    "oomma", "ima", "ema", "wuma", "umaah",
];

const PREFIXED_UMA_STT_ALIASES: &[&str] = &[
    "omar", "oman", "emma", "amma", "imma", "umaar", "oomar", "ooman", "uman", "uban", "umaa",
    "ruma", "luma", "numa", "kuma", "oomaa",
];

/// Live events emitted by `LiveVoiceSession` (level meter, dictation transcript, wake word, or error).
#[derive(Clone, Debug, PartialEq)]
pub enum VoiceLiveEvent {
    Level {
        level: f32,
        speaking: bool,
    },
    Transcript {
        text: String,
        short: bool,
        speech_ms: u64,
    },
    WakeDetected {
        matched_phrase: String,
        remainder: String,
    },
    Error(String),
}

/// Configuration for `LiveVoiceSession::start_with_events`.
#[derive(Clone, Debug)]
pub struct LiveVoiceOptions {
    pub language: String,
    pub prompt: String,
    pub command_prompt: String,
    pub cwd: String,
    pub keep_words: Vec<String>,
    pub wake_standby: bool,
    pub commands_only: bool,
    pub noise_suppression: bool,
    pub wake_name: String,
    pub wake_aliases: Vec<String>,
}

impl Default for LiveVoiceOptions {
    fn default() -> Self {
        Self {
            language: "en".into(),
            prompt: ACTIVE_DICTATION_PROMPT.into(),
            command_prompt: String::new(),
            cwd: String::new(),
            keep_words: Vec::new(),
            wake_standby: false,
            commands_only: false,
            noise_suppression: true,
            wake_name: "Uma".into(),
            wake_aliases: Vec::new(),
        }
    }
}

/// Exact `voiceSegmenter.ts::isNonSpeech`: bracketed/parenthesised Whisper captions
/// (`[BLANK_AUDIO]`, `(music)`) or pure punctuation with no letters/digits.
pub fn is_non_speech(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() {
        return true;
    }
    if (t.starts_with('[') && t.ends_with(']')) || (t.starts_with('(') && t.ends_with(')')) {
        return true;
    }
    !t.chars().any(|c| c.is_alphanumeric())
}

/// Exact `voiceEcho.ts::isFillerOnly`: 1–2 word filler-only utterances (`uh`, `um`, `hmm`,
/// `yeah`, `ha`, etc.) produced by STT on room noise/breaths. Never drops `"yes"`/`"no"`.
pub fn is_filler_only(text: &str) -> bool {
    const FILLERS: &[&str] = &[
        "uh", "um", "uhm", "umm", "hmm", "hm", "mm", "mmm", "mhm", "ah", "ahh", "oh", "ha",
        "haha", "yeah", "yah", "ya",
    ];
    let norm = normalise_voice_phrase(text);
    let words: Vec<&str> = norm.split_whitespace().collect();
    !words.is_empty() && words.len() <= 2 && words.iter().all(|w| FILLERS.contains(w))
}

/// Exact `dictation.ts::isPlainAnswer`: one-word owner confirmation/denial never dropped as noise.
pub fn is_plain_answer(text: &str) -> bool {
    let norm = normalise_voice_phrase(text);
    matches!(norm.as_str(), "yes" | "no" | "okay" | "ok" | "sure" | "nope")
}

fn is_exact_send_phrase_token(norm: &str) -> bool {
    matches!(
        norm,
        "send" | "send it" | "send now" | "go" | "go ahead" | "submit" | "enter"
    )
}

/// Exact 1:1 port of `dictation.ts::spokenSend` (`531-580`):
/// - Does NOT match `" over"` (e.g., `"start over"` stays typed).
/// - Lone `"sand"` counts as send (`"Sand."` -> `("", true)`), while `"put it in the sand"` types.
/// - Requires a sentence boundary (`[.!?]`) before `"go"`, `"go ahead"`, `"submit"`, `"enter"`,
///   `"send it"`, `"send now"` when appended after text (so `"let's go"` / `"press enter"` type).
/// - Bare trailing `"send"` counts (`"fix the build send"` -> `("fix the build", true)`),
///   EXCEPT when preceded by `"to"` (`"ready to send"` -> `("ready to send", false)`).
pub fn strip_spoken_send_phrase(raw: &str) -> (String, bool) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (String::new(), false);
    }
    let stripped_end = trimmed.trim_end_matches(['.', '!', '?', ',']).trim();
    let whole_norm = normalise_voice_phrase(stripped_end);
    if whole_norm == "sand" || is_exact_send_phrase_token(&whole_norm) {
        return (String::new(), true);
    }

    // Sentence-boundary send: `(?<=[.!?])\s+(?:send(?: it| now)?|go(?: ahead)?|submit|enter)[.!?,]*\s*$`
    let bytes = stripped_end.as_bytes();
    let mut last_boundary: Option<usize> = None;
    for (idx, &b) in bytes.iter().enumerate() {
        if matches!(b, b'.' | b'!' | b'?')
            && idx + 1 < bytes.len()
            && bytes[idx + 1].is_ascii_whitespace()
        {
            last_boundary = Some(idx);
        }
    }
    if let Some(punct_idx) = last_boundary {
        let tail = stripped_end[punct_idx + 1..].trim();
        let tail_norm = normalise_voice_phrase(tail);
        if is_exact_send_phrase_token(&tail_norm) {
            let head = stripped_end[..=punct_idx].trim();
            return (head.to_string(), true);
        }
    }

    // Trailing bare "send": `(?<!\bto)\s+send[.!?,]*\s*$`
    let low_stripped = stripped_end.to_ascii_lowercase();
    if let Some(prefix_len) = low_stripped.strip_suffix("send").map(str::len) {
        let before = &stripped_end[..prefix_len];
        if before.ends_with(|c: char| c.is_whitespace()) {
            let head = before.trim_end();
            let prev_word = head
                .split_whitespace()
                .last()
                .map(normalise_voice_phrase)
                .unwrap_or_default();
            if !head.is_empty() && prev_word != "to" {
                return (head.to_string(), true);
            }
        }
    }

    (trimmed.to_string(), false)
}

/// True when `text` is wholly a spoken send phrase (`"send"`, `"go"`, `"submit"`, `"sand"`, etc.).
pub fn is_send_word(text: &str) -> bool {
    let (head, send) = strip_spoken_send_phrase(text);
    send && head.is_empty()
}

/// Normalizes a UI language setting (`"system"`, `"en-US"`, `"hi-IN"`) into the primary 2-3 letter
/// code expected by `inmem`'s `/v1/memory/stt/transcribe`.
pub fn normalize_stt_language(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("system") {
        return "en".into();
    }
    let primary = trimmed
        .split(['-', '_'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if (2..=3).contains(&primary.len()) && primary.chars().all(|c| c.is_ascii_alphabetic()) {
        primary
    } else {
        "en".into()
    }
}

/// Builds the full list of wake-word aliases for standby matching (configured name + `"hey uma"`,
/// `"uma"`, `"watchman"`, plus common local-STT phonetic lookalikes after `"hey"`/`"hi"`/`"ok"`).
pub fn build_wake_aliases(wake_name: &str, extra: &[String]) -> Vec<String> {
    let clean = wake_name.trim().to_ascii_lowercase();
    let name = if clean.is_empty() {
        "uma".to_string()
    } else {
        clean
    };
    let mut out = vec![
        format!("hey {name}"),
        format!("hi {name}"),
        format!("ok {name}"),
        format!("okay {name}"),
        name.clone(),
        "hey uma".into(),
        "uma".into(),
        "watchman".into(),
        "hey watchman".into(),
        "hey ooma".into(),
        "hey omar".into(),
        "hey emma".into(),
        "hey amma".into(),
        "hey umar".into(),
    ];
    for alias in extra {
        let a = alias.trim().to_ascii_lowercase();
        if !a.is_empty() {
            out.push(format!("hey {a}"));
            out.push(a);
        }
    }
    out.sort();
    out.dedup();
    out
}

fn token_matches_wake_alias(token: &str, aliases: &[String], allow_fuzzy: bool) -> bool {
    if token.is_empty() || FALSE_POSITIVE_WORDS.contains(&token) {
        return false;
    }
    if aliases.iter().any(|a| a == token) {
        return true;
    }
    if !allow_fuzzy || token.len() < 3 {
        return false;
    }
    for alias in aliases {
        if alias.contains(' ') || alias.len() < 3 {
            continue;
        }
        if token.len().abs_diff(alias.len()) > 1 {
            continue;
        }
        if phrase_likeness(token, alias) >= 0.72 {
            return true;
        }
    }
    false
}

fn strip_wake_filler_tail(raw_remainder: &str) -> String {
    let trimmed = raw_remainder.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let norm = normalise_voice_phrase(trimmed);
    if WAKE_FILLER_TAILS.contains(&norm.as_str()) {
        return String::new();
    }
    trimmed.to_string()
}

/// Exact `wakeWord.ts:323-453` guarded wake matcher: rejects `FALSE_POSITIVE_WORDS`, requires an
/// explicit prefix in standby mode (`standby_only == true`), allows bare name in sleep mode,
/// and strips `WAKE_FILLER_TAILS` from the returned remainder.
pub fn match_wake_word_guarded(
    transcript: &str,
    wake_name: &str,
    extra_aliases: &[String],
    standby_only: bool,
) -> Option<(String, String)> {
    let norm = normalise_voice_phrase(transcript);
    if norm.is_empty() {
        return None;
    }
    let clean_name = {
        let n = normalise_voice_phrase(wake_name);
        if n.is_empty() { "uma".to_string() } else { n }
    };
    let mut base_aliases: Vec<String> = vec![clean_name.clone()];
    for a in extra_aliases {
        let na = normalise_voice_phrase(a);
        if na.len() >= 2 && !base_aliases.contains(&na) {
            base_aliases.push(na);
        }
    }
    if clean_name == "uma" {
        for &d in DEFAULT_UMA_PRONUNCIATIONS {
            if !base_aliases.iter().any(|x| x == d) {
                base_aliases.push(d.to_string());
            }
        }
    }
    if !base_aliases.iter().any(|x| x == "watchman") {
        base_aliases.push("watchman".into());
    }
    let mut prefixed_aliases = base_aliases.clone();
    if clean_name == "uma" {
        for &p in PREFIXED_UMA_STT_ALIASES {
            if !prefixed_aliases.iter().any(|x| x == p) {
                prefixed_aliases.push(p.to_string());
            }
        }
    }

    let tokens: Vec<&str> = norm.split_whitespace().collect();
    if tokens.is_empty() {
        return None;
    }
    let raw_words: Vec<&str> = transcript
        .trim()
        .trim_start_matches([',', '.', '!', '?', '-', ' '])
        .split_whitespace()
        .collect();

    // 1. Prefixed wake match: "<prefix> <alias> [remainder...]" (and merged "heyuma" / "okuma")
    for start in 0..tokens.len().min(3) {
        let tok = tokens[start];
        for &prefix in &["hey", "hay", "hai", "hi", "okay", "ok", "ey"] {
            if let Some(tail) = tok.strip_prefix(prefix)
                && tail.len() >= 3
                && token_matches_wake_alias(tail, &prefixed_aliases, true)
            {
                let rem = strip_wake_filler_tail(&raw_words[start.saturating_add(1).min(raw_words.len())..].join(" "));
                return Some((format!("{prefix} {tail}"), rem));
            }
        }
        if !STANDBY_PREFIXES.contains(&tok) {
            continue;
        }
        let after = &tokens[start + 1..];
        if after.is_empty() {
            continue;
        }
        if after[0] == "um" && matches!(after.get(1).copied(), Some("a" | "uh")) {
            continue;
        }
        // Multi-word aliases first
        for alias in &base_aliases {
            if !alias.contains(' ') {
                continue;
            }
            let a_toks: Vec<&str> = alias.split_whitespace().collect();
            if after.len() >= a_toks.len()
                && a_toks.iter().enumerate().all(|(i, &at)| after[i] == at)
            {
                let consumed = (start + 1 + a_toks.len()).min(raw_words.len());
                let rem = strip_wake_filler_tail(&raw_words[consumed..].join(" "));
                return Some((format!("{tok} {alias}"), rem));
            }
        }
        if token_matches_wake_alias(after[0], &prefixed_aliases, true) {
            let consumed = (start + 2).min(raw_words.len());
            let rem = strip_wake_filler_tail(&raw_words[consumed..].join(" "));
            return Some((format!("{tok} {}", after[0]), rem));
        }
    }

    // 2. Sleep mode only: allow bare wake name ("uma", "ooma", "uma check status")
    if !standby_only
        && token_matches_wake_alias(tokens[0], &base_aliases, false)
    {
        let consumed = 1.min(raw_words.len());
        let rem = strip_wake_filler_tail(&raw_words[consumed..].join(" "));
        return Some((tokens[0].to_string(), rem));
    }

    None
}

/// Finished speech segment emitted by `PhraseSegmenter` (`voiceSegmenter.ts::Phrase`).
#[derive(Clone, Debug)]
struct SegmentedPhrase {
    samples_16k: Vec<i16>,
    short: bool,
    speech_ms: u64,
}

fn frame_rms(frame: &[f32]) -> f32 {
    if frame.is_empty() {
        return 0.0;
    }
    let sum: f64 = frame.iter().map(|&x| f64::from(x) * f64::from(x)).sum();
    (sum / frame.len() as f64).sqrt() as f32
}

/// Exact `voiceSegmenter.ts::periodicity`: peak normalized autocorrelation over lags
/// `[min_lag, max_lag]` (70–400 Hz pitch at 16 kHz = lags `40..=229`).
/// Returns near `0.0` for fans/hiss/clicks/breath and `>= 0.48` for voiced human speech.
pub fn voice_periodicity(frame: &[f32], min_lag: usize, max_lag: usize) -> f32 {
    if frame.len() <= min_lag {
        return 0.0;
    }
    let top = max_lag.min(frame.len() - 1);
    let mut best = 0.0f32;
    for lag in min_lag..=top {
        let mut xy = 0.0f64;
        let mut xx = 0.0f64;
        let mut yy = 0.0f64;
        let limit = frame.len() - lag;
        for i in 0..limit {
            let a = f64::from(frame[i]);
            let b = f64::from(frame[i + lag]);
            xy += a * b;
            xx += a * a;
            yy += b * b;
        }
        if xx > 0.0 && yy > 0.0 {
            let r = (xy / (xx * yy).sqrt()) as f32;
            if r > best {
                best = r;
            }
        }
    }
    best
}

/// Exact 1:1 Rust port of `voiceSegmenter.ts::PhraseSegmenter`:
/// Pitch/voicing autocorrelation VAD + 10th-percentile unvoiced background floor + 500 ms pre-roll
/// + dual-threshold sustain hysteresis + `short` (`90..200 ms`) tagging + `28 s` max phrase length.
struct PhraseSegmenter {
    min_level: f32,
    above_floor: f32,
    voicing: f32,
    silence_frames: usize,
    min_voiced_frames: usize,
    min_command_frames: usize,
    max_frames: usize,
    pre_roll_frames: usize,
    floor_window_frames: usize,
    command_mode: bool,
    wake_standby: bool,
    pending: Vec<i16>,
    pre_roll: VecDeque<[i16; VAD_FRAME_LEN]>,
    phrase: Vec<[i16; VAD_FRAME_LEN]>,
    in_phrase: bool,
    voiced_frames: usize,
    since_voiced: usize,
    lead_frames: usize,
    levels: VecDeque<f32>,
    smooth_level: f32,
    last_emit: Instant,
}

impl PhraseSegmenter {
    fn new(command_mode: bool, wake_standby: bool) -> Self {
        let mut seg = Self {
            min_level: VAD_ACTIVE_MIN_LEVEL,
            above_floor: VAD_ACTIVE_ABOVE_FLOOR,
            voicing: VAD_ACTIVE_VOICING,
            silence_frames: VAD_ACTIVE_SILENCE_MS.div_ceil(VAD_FRAME_MS),
            min_voiced_frames: VAD_ACTIVE_MIN_VOICED_MS.div_ceil(VAD_FRAME_MS),
            min_command_frames: VAD_MIN_COMMAND_MS.div_ceil(VAD_FRAME_MS),
            max_frames: VAD_ACTIVE_MAX_MS.div_ceil(VAD_FRAME_MS),
            pre_roll_frames: VAD_PRE_ROLL_MS.div_ceil(VAD_FRAME_MS),
            floor_window_frames: VAD_FLOOR_WINDOW_MS.div_ceil(VAD_FRAME_MS),
            command_mode,
            wake_standby,
            pending: Vec::with_capacity(VAD_FRAME_LEN * 2),
            pre_roll: VecDeque::with_capacity(20),
            phrase: Vec::new(),
            in_phrase: false,
            voiced_frames: 0,
            since_voiced: 0,
            lead_frames: 0,
            levels: VecDeque::with_capacity(70),
            smooth_level: 0.0,
            last_emit: Instant::now(),
        };
        seg.apply_mode(command_mode, wake_standby);
        seg
    }

    fn apply_mode(&mut self, command_mode: bool, wake_standby: bool) {
        self.command_mode = command_mode;
        self.wake_standby = wake_standby;
        if command_mode || wake_standby {
            self.min_level = VAD_CMD_MIN_LEVEL;
            self.above_floor = VAD_CMD_ABOVE_FLOOR;
            self.voicing = VAD_CMD_VOICING;
            self.silence_frames = VAD_CMD_SILENCE_MS.div_ceil(VAD_FRAME_MS);
            self.min_voiced_frames = VAD_CMD_MIN_VOICED_MS.div_ceil(VAD_FRAME_MS);
            self.max_frames = if wake_standby {
                VAD_STANDBY_MAX_MS.div_ceil(VAD_FRAME_MS)
            } else {
                VAD_ACTIVE_MAX_MS.div_ceil(VAD_FRAME_MS)
            };
        } else {
            self.min_level = VAD_ACTIVE_MIN_LEVEL;
            self.above_floor = VAD_ACTIVE_ABOVE_FLOOR;
            self.voicing = VAD_ACTIVE_VOICING;
            self.silence_frames = VAD_ACTIVE_SILENCE_MS.div_ceil(VAD_FRAME_MS);
            self.min_voiced_frames = VAD_ACTIVE_MIN_VOICED_MS.div_ceil(VAD_FRAME_MS);
            self.max_frames = VAD_ACTIVE_MAX_MS.div_ceil(VAD_FRAME_MS);
        }
    }

    fn sync_mode(&mut self, command_mode: bool, wake_standby: bool) {
        if self.command_mode != command_mode || self.wake_standby != wake_standby {
            self.reset_speech();
            self.apply_mode(command_mode, wake_standby);
        }
    }

    fn reset_speech(&mut self) {
        self.in_phrase = false;
        self.phrase.clear();
        self.pre_roll.clear();
        self.pending.clear();
        self.voiced_frames = 0;
        self.since_voiced = 0;
        self.lead_frames = 0;
    }

    /// 10th-percentile background level over recent unvoiced frames (~2000 ms window).
    fn floor(&self) -> f32 {
        if self.levels.is_empty() {
            return 0.0;
        }
        let mut sorted: Vec<f32> = self.levels.iter().copied().collect();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let idx = ((sorted.len() as f32) * 0.1) as usize;
        sorted.get(idx).copied().unwrap_or(sorted[0])
    }

    fn is_voiced(&self, frame_f32: &[f32], level: f32, sustain: bool) -> bool {
        let min_lvl = if sustain {
            self.min_level * 0.6
        } else {
            self.min_level
        };
        let mult = if sustain {
            (self.above_floor * 0.65).max(1.4)
        } else {
            self.above_floor
        };
        let min_voicing = if sustain {
            self.voicing * 0.72
        } else {
            self.voicing
        };
        let loud = level > min_lvl.max(self.floor() * mult);
        loud && voice_periodicity(frame_f32, VAD_MIN_LAG, VAD_MAX_LAG) >= min_voicing
    }

    fn push_frame(&mut self, frame_i16: [i16; VAD_FRAME_LEN]) -> Option<SegmentedPhrase> {
        let mut frame_f32 = [0.0f32; VAD_FRAME_LEN];
        for (dst, &src) in frame_f32.iter_mut().zip(frame_i16.iter()) {
            *dst = f32::from(src) / 32768.0;
        }
        let level = frame_rms(&frame_f32);
        let voiced = self.is_voiced(&frame_f32, level, self.in_phrase);

        // Learn background floor strictly from unvoiced frames only.
        if !voiced {
            self.levels.push_back(level);
            while self.levels.len() > self.floor_window_frames {
                self.levels.pop_front();
            }
        }

        if !self.in_phrase {
            if !voiced {
                self.pre_roll.push_back(frame_i16);
                while self.pre_roll.len() > self.pre_roll_frames {
                    self.pre_roll.pop_front();
                }
                return None;
            }
            self.in_phrase = true;
            self.lead_frames = self.pre_roll.len();
            self.phrase.clear();
            self.phrase.extend(self.pre_roll.drain(..));
            self.phrase.push(frame_i16);
            self.voiced_frames = 1;
            self.since_voiced = 0;
            return None;
        }

        self.phrase.push(frame_i16);
        if voiced {
            self.voiced_frames += 1;
            self.since_voiced = 0;
        } else {
            self.since_voiced += 1;
        }

        if self.since_voiced >= self.silence_frames || self.phrase.len() >= self.max_frames {
            return self.finish();
        }
        None
    }

    fn finish(&mut self) -> Option<SegmentedPhrase> {
        let voiced = self.voiced_frames;
        let frames = std::mem::take(&mut self.phrase);
        let speech_frames = frames
            .len()
            .saturating_sub(self.lead_frames)
            .saturating_sub(self.since_voiced);
        self.in_phrase = false;
        self.voiced_frames = 0;
        self.since_voiced = 0;
        self.lead_frames = 0;

        if voiced < self.min_command_frames {
            return None;
        }
        let mut samples_16k = Vec::with_capacity(frames.len() * VAD_FRAME_LEN);
        for f in frames {
            samples_16k.extend_from_slice(&f);
        }
        Some(SegmentedPhrase {
            samples_16k,
            short: voiced < self.min_voiced_frames,
            speech_ms: (speech_frames * VAD_FRAME_MS) as u64,
        })
    }

    /// Feeds 16 kHz mono `i16` samples. Returns finished voiced phrases and throttled UI meter level.
    fn push_16k(
        &mut self,
        mono16k: &[i16],
        now: Instant,
        command_mode: bool,
        wake_standby: bool,
    ) -> (Vec<SegmentedPhrase>, Option<(f32, bool)>) {
        self.sync_mode(command_mode, wake_standby);

        if !mono16k.is_empty() {
            let sum_sq: f64 = mono16k
                .iter()
                .map(|&s| {
                    let f = f64::from(s) / 32768.0;
                    f * f
                })
                .sum();
            let rms = (sum_sq / mono16k.len() as f64).sqrt() as f32;
            let scaled = (rms * 6.0).clamp(0.0, 1.0);
            self.smooth_level = self.smooth_level * 0.60 + scaled * 0.40;
        }

        self.pending.extend_from_slice(mono16k);
        let mut done = Vec::new();
        let mut offset = 0usize;
        while offset + VAD_FRAME_LEN <= self.pending.len() {
            let mut frame = [0i16; VAD_FRAME_LEN];
            frame.copy_from_slice(&self.pending[offset..offset + VAD_FRAME_LEN]);
            offset += VAD_FRAME_LEN;
            if let Some(seg) = self.push_frame(frame) {
                done.push(seg);
            }
        }
        if offset > 0 {
            self.pending.drain(..offset);
        }

        let emit_level = if now.duration_since(self.last_emit) >= Duration::from_millis(24) {
            self.last_emit = now;
            Some((self.smooth_level, self.in_phrase))
        } else {
            None
        };
        (done, emit_level)
    }
}

/// Live background OS microphone stream with real-time RMS level metering, 500 ms pre-roll,
/// adaptive noise-floor VAD, 16 kHz mono downmix + resampling, echo suppression while TTS is
/// speaking, and optional low-CPU Rustpotter + STT wake-word standby mode.
pub struct LiveVoiceSession {
    stop: Arc<AtomicBool>,
    tts_mute: Arc<AtomicBool>,
    commands_only: Arc<AtomicBool>,
    recording: Arc<AtomicBool>,
    recorded_16k: Arc<Mutex<Vec<i16>>>,
}

impl LiveVoiceSession {
    /// Starts a live dictation/voice session with default options (`en`, no wake standby).
    pub fn start(
        on_level: Arc<dyn Fn(f32, bool) + Send + Sync>,
        on_transcript: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Result<Self, String> {
        let on_event: Arc<dyn Fn(VoiceLiveEvent) + Send + Sync> = Arc::new(move |ev| match ev {
            VoiceLiveEvent::Level { level, speaking } => on_level(level, speaking),
            VoiceLiveEvent::Transcript { text, .. } => on_transcript(text),
            VoiceLiveEvent::WakeDetected { .. } => {}
            VoiceLiveEvent::Error(err) => {
                crate::app::app_log_line("voice.mic", &format!("live.err err={err}"));
            }
        });
        Self::start_with_events(LiveVoiceOptions::default(), on_event)
    }

    /// Starts a live microphone session with full language / `keep_words` / wake-standby options
    /// and structured error/transcript/wake event callbacks.
    pub fn start_with_events(
        opts: LiveVoiceOptions,
        on_event: Arc<dyn Fn(VoiceLiveEvent) + Send + Sync>,
    ) -> Result<Self, String> {
        let host = cpal::default_host();
        let device = host.default_input_device().ok_or_else(|| {
            let msg = "No audio input microphone detected on this system.".to_string();
            crate::app::app_log_line("voice.mic", &msg);
            msg
        })?;
        if let Err(e) = device.default_input_config() {
            let msg = format!("Microphone input config unavailable: {e}");
            crate::app::app_log_line("voice.mic", &msg);
            return Err(msg);
        }

        let stop = Arc::new(AtomicBool::new(false));
        let tts_mute = Arc::new(AtomicBool::new(false));
        let commands_only = Arc::new(AtomicBool::new(opts.commands_only));
        let recording = Arc::new(AtomicBool::new(false));
        let recorded_16k = Arc::new(Mutex::new(Vec::new()));
        let stop_bg = Arc::clone(&stop);
        let mute_bg = Arc::clone(&tts_mute);
        let cmd_bg = Arc::clone(&commands_only);
        let rec_bg = Arc::clone(&recording);
        let buf_bg = Arc::clone(&recorded_16k);

        let thread_name = if opts.wake_standby {
            "watchman-wake-standby"
        } else {
            "watchman-live-voice"
        };
        std::thread::Builder::new()
            .name(thread_name.into())
            .spawn(move || {
                run_live_voice_thread(opts, stop_bg, mute_bg, cmd_bg, rec_bg, buf_bg, on_event);
            })
            .map_err(|e| format!("Failed to spawn live voice thread: {e}"))?;

        Ok(Self {
            stop,
            tts_mute,
            commands_only,
            recording,
            recorded_16k,
        })
    }

    pub fn set_tts_muted(&self, muted: bool) {
        self.tts_mute.store(muted, Ordering::Release);
    }

    pub fn set_commands_only(&self, on: bool) {
        self.commands_only.store(on, Ordering::Release);
    }

    pub fn is_commands_only(&self) -> bool {
        self.commands_only.load(Ordering::Acquire)
    }

    pub fn set_recording(&self, on: bool) {
        if on && let Ok(mut b) = self.recorded_16k.lock() {
            b.clear();
        }
        self.recording.store(on, Ordering::Release);
    }

    pub fn take_recorded_16k(&self) -> Vec<i16> {
        self.recording.store(false, Ordering::Release);
        self.recorded_16k
            .lock()
            .map(|mut b| std::mem::take(&mut *b))
            .unwrap_or_default()
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Release);
    }
}

impl Drop for LiveVoiceSession {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

/// Downmixes interleaved multi-channel PCM16 to mono and linearly resamples to 16 kHz
/// (the exact format required by `inmem`'s `/v1/memory/stt/transcribe`, Rustpotter, and SAPI).
pub fn downmix_resample_mono_16k(samples: &[i16], src_rate: u32, src_channels: u16) -> Vec<i16> {
    let ch = (src_channels.max(1)) as usize;
    let frames = samples.len() / ch;
    if frames == 0 {
        return Vec::new();
    }
    let mut mono = Vec::with_capacity(frames);
    for f in 0..frames {
        let mut acc = 0i32;
        for c in 0..ch {
            acc += i32::from(samples[f * ch + c]);
        }
        mono.push((acc / ch as i32) as i16);
    }
    let src_sr = src_rate.max(8_000);
    if src_sr == 16_000 {
        return mono;
    }
    let ratio = src_sr as f64 / 16_000.0;
    let out_len = ((mono.len() as f64 / ratio).floor() as usize).max(1);
    let mut resampled = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let idx = (pos as usize).min(mono.len() - 1);
        let next = (idx + 1).min(mono.len() - 1);
        let frac = pos - idx as f64;
        let v = f64::from(mono[idx]) * (1.0 - frac) + f64::from(mono[next]) * frac;
        resampled.push(v.round().clamp(f64::from(i16::MIN), f64::from(i16::MAX)) as i16);
    }
    resampled
}

pub fn encode_mono_16k_wav(samples: &[i16], src_rate: u32, src_channels: u16) -> Vec<u8> {
    let mono16k = downmix_resample_mono_16k(samples, src_rate, src_channels);
    encode_pcm16_wav(&mono16k, 16_000, 1)
}

fn pcm16_samples_to_le_bytes(samples: &[i16]) -> Vec<u8> {
    let mut out = Vec::with_capacity(samples.len() * 2);
    for &s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

struct SegmentJob {
    phrase: SegmentedPhrase,
    commands_only: bool,
}

fn dispatch_captured_segment(
    phrase: SegmentedPhrase,
    commands_only: bool,
    opts: &LiveVoiceOptions,
    on_event: &Arc<dyn Fn(VoiceLiveEvent) + Send + Sync>,
) {
    let mono16k = if opts.noise_suppression {
        denoise_mono16k_i16(&phrase.samples_16k)
    } else {
        phrase.samples_16k
    };
    if mono16k.len() < 1_440 {
        return;
    }
    let clip_ms = (mono16k.len() as u64 * 1_000) / 16_000;
    let speech_ms = phrase.speech_ms;
    let short = phrase.short;
    let lang = normalize_stt_language(&opts.language);

    if opts.wake_standby {
        // 1. Offline Rustpotter acoustic trigger first (<5 ms, 0 STT calls)
        let pcm_le = pcm16_samples_to_le_bytes(&mono16k);
        let wake_cats = vec!["wake".to_string()];
        if let Ok(hit) = wake_rustpotter_check_pcm(&pcm_le, None, Some(&wake_cats)) {
            if hit.detected {
                let matched = hit
                    .phrase
                    .or(hit.name)
                    .unwrap_or_else(|| format!("Hey {}", opts.wake_name));
                crate::app::app_log_line(
                    "voice.wake",
                    &format!("rustpotter matched={matched} score={:.2}", hit.score),
                );
                on_event(VoiceLiveEvent::WakeDetected {
                    matched_phrase: matched,
                    remainder: String::new(),
                });
                return;
            }
            // When trained offline Rustpotter wake model(s) are loaded and did NOT detect,
            // return immediately with 0 STT calls — never fall through to Whisper!
            if hit.loaded_models > 0 {
                return;
            }
        }

        // 2. Fallback ONLY when 0 Rustpotter wake models are loaded: local STT + wake guard
        let aliases = build_wake_aliases(&opts.wake_name, &opts.wake_aliases);
        let alias_refs: Vec<&str> = aliases.iter().map(String::as_str).collect();
        let wav = encode_pcm16_wav(&mono16k, 16_000, 1);
        match stt_transcribe_wav_with_keep_words(&wav, &lang, &opts.prompt, &opts.cwd, &alias_refs)
        {
            Ok(text) => {
                if let Some((matched, remainder)) =
                    match_wake_word_guarded(&text, &opts.wake_name, &opts.wake_aliases, true)
                {
                    crate::app::app_log_line(
                        "voice.wake",
                        &format!("stt matched={matched} rem={remainder}"),
                    );
                    on_event(VoiceLiveEvent::WakeDetected {
                        matched_phrase: matched,
                        remainder,
                    });
                }
            }
            Err(e) => {
                crate::app::app_log_line("voice.mic", &format!("wake.stt_err err={e}"));
            }
        }
        return;
    }

    // Commands-only mode (stopped / sleeping / non-conversation page): drop clips > 2500 ms before STT!
    if commands_only && speech_ms > COMMAND_PHRASE_MAX_MS {
        crate::app::app_log_line(
            "voice.command_miss",
            &format!("ms={clip_ms} speech={speech_ms} dropped=too_long"),
        );
        return;
    }

    // Active-mode & commands-only Rustpotter 0-STT fast path on short utterances (<= 1850 ms)
    if commands_only || speech_ms <= RUSTPOTTER_ACTIVE_MAX_SPEECH_MS {
        let pcm_le = pcm16_samples_to_le_bytes(&mono16k);
        let cats = if commands_only {
            vec!["wake".to_string(), "voice_cmd".to_string()]
        } else {
            vec![
                "wake".to_string(),
                "voice_cmd".to_string(),
                "incu_shortcut".to_string(),
            ]
        };
        if let Ok(hit) = wake_rustpotter_check_pcm(&pcm_le, None, Some(&cats))
            && hit.detected
            && let Some(matched_phrase) = hit.phrase.or(hit.name)
            && !matched_phrase.trim().is_empty()
        {
            crate::app::app_log_line(
                "voice.rustpotter",
                &format!(
                    "active matched=\"{matched_phrase}\" cat={} score={:.2} speech_ms={speech_ms} stt=0",
                    hit.category.as_deref().unwrap_or("voice_cmd"),
                    hit.score
                ),
            );
            on_event(VoiceLiveEvent::Transcript {
                text: matched_phrase,
                short: false,
                speech_ms,
            });
            return;
        }
    }

    let wav = encode_pcm16_wav(&mono16k, 16_000, 1);
    let keep_refs: Vec<&str> = opts.keep_words.iter().map(String::as_str).collect();
    let effective_prompt = if commands_only {
        if opts.command_prompt.trim().is_empty() {
            format!(
                "Stop. Start. Quiet. Sleep. Wake. Chat. Work. Dance. Repeat. Approve. Deny. Bye. Hey {}.",
                opts.wake_name
            )
        } else {
            opts.command_prompt.clone()
        }
    } else if opts.prompt.trim().is_empty() {
        ACTIVE_DICTATION_PROMPT.to_string()
    } else {
        opts.prompt.clone()
    };

    match transcribe_wav_with_keep_words(&wav, &lang, &effective_prompt, &opts.cwd, &keep_refs) {
        Ok(text) => {
            let trimmed = text.trim().to_string();
            if is_non_speech(&trimmed) {
                return;
            }
            if is_filler_only(&trimmed) {
                crate::app::app_log_line(
                    "voice.noise_dropped",
                    &format!(
                        "reason=filler speech={speech_ms} chars={} heard={:?}",
                        trimmed.len(),
                        trimmed.chars().take(60).collect::<String>()
                    ),
                );
                return;
            }
            if commands_only {
                let is_cmd = match_voice_command_fuzzy(&trimmed).is_some();
                let is_wake = match_wake_word_guarded(
                    &trimmed,
                    &opts.wake_name,
                    &opts.wake_aliases,
                    false,
                )
                .is_some();
                if !is_cmd && !is_wake {
                    crate::app::app_log_line(
                        "voice.command_miss",
                        &format!(
                            "ms={clip_ms} speech={speech_ms} chars={} dropped=non_command",
                            trimmed.len()
                        ),
                    );
                    return;
                }
            } else if short {
                // Clips with 90..200 ms of voiced speech only pass if send word, voice command,
                // wake word, computer-use action, or exact taught keep_word.
                let norm = normalise_voice_phrase(&trimmed);
                let is_kept = is_send_word(&trimmed)
                    || match_voice_command_fuzzy(&trimmed).is_some()
                    || match_wake_word_guarded(&trimmed, &opts.wake_name, &opts.wake_aliases, false)
                        .is_some()
                    || crate::agents::is_computer_use_prompt(&trimmed)
                    || opts
                        .keep_words
                        .iter()
                        .any(|kw| normalise_voice_phrase(kw) == norm);
                if !is_kept {
                    crate::app::app_log_line(
                        "voice.noise_dropped",
                        &format!(
                            "reason=short_clip speech={speech_ms} chars={} heard={:?}",
                            trimmed.len(),
                            trimmed.chars().take(60).collect::<String>()
                        ),
                    );
                    return;
                }
            }
            crate::app::app_log_line("spatial.voice.heard", &trimmed);
            on_event(VoiceLiveEvent::Transcript {
                text: trimmed,
                short,
                speech_ms,
            });
        }
        Err(err) => {
            crate::app::app_log_line("voice.mic", &format!("stt.err err={err}"));
            on_event(VoiceLiveEvent::Error(err));
        }
    }
}

fn run_live_voice_thread(
    opts: LiveVoiceOptions,
    stop: Arc<AtomicBool>,
    tts_mute: Arc<AtomicBool>,
    commands_only: Arc<AtomicBool>,
    recording: Arc<AtomicBool>,
    recorded_16k: Arc<Mutex<Vec<i16>>>,
    on_event: Arc<dyn Fn(VoiceLiveEvent) + Send + Sync>,
) {
    let host = cpal::default_host();
    let Some(device) = host.default_input_device() else {
        let msg = "No audio input microphone detected on this system.".to_string();
        crate::app::app_log_line("voice.mic", &msg);
        on_event(VoiceLiveEvent::Error(msg));
        return;
    };
    let supported = match device.default_input_config() {
        Ok(c) => c,
        Err(e) => {
            let msg = format!("Failed to read default microphone config: {e}");
            crate::app::app_log_line("voice.mic", &msg);
            on_event(VoiceLiveEvent::Error(msg));
            return;
        }
    };
    let sample_rate = supported.sample_rate().0.max(8_000);
    let channels = supported.channels().max(1);
    let sample_format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let wake_standby = opts.wake_standby;
    let opts = Arc::new(opts);

    crate::app::app_log_line(
        "voice.mic",
        &format!(
            "open rate={} ch={} fmt={:?} standby={} sonora={}",
            sample_rate, channels, sample_format, wake_standby, opts.noise_suppression
        ),
    );

    // Bounded single-worker STT queue (eliminates unbounded std::thread::spawn floods!):
    // - Active dictation: sync_channel(4) FIFO worker
    // - Wake standby: sync_channel(1) + AtomicBool `in_flight` drop-if-busy guard
    let chan_cap = if wake_standby { 1 } else { 4 };
    let (seg_tx, seg_rx) = std::sync::mpsc::sync_channel::<SegmentJob>(chan_cap);
    let standby_in_flight = Arc::new(AtomicBool::new(false));
    let worker_opts = Arc::clone(&opts);
    let worker_cb = Arc::clone(&on_event);
    let worker_in_flight = Arc::clone(&standby_in_flight);
    let worker_name = if wake_standby {
        "watchman-wake-worker"
    } else {
        "watchman-stt-worker"
    };
    let worker_handle = std::thread::Builder::new()
        .name(worker_name.into())
        .spawn(move || {
            while let Ok(job) = seg_rx.recv() {
                dispatch_captured_segment(job.phrase, job.commands_only, &worker_opts, &worker_cb);
                if worker_opts.wake_standby {
                    worker_in_flight.store(false, Ordering::Release);
                }
            }
        })
        .ok();

    let init_cmd_only = commands_only.load(Ordering::Acquire);
    let segmenter = Arc::new(Mutex::new(PhraseSegmenter::new(
        init_cmd_only,
        wake_standby,
    )));

    let process_chunk = {
        let segmenter = Arc::clone(&segmenter);
        let tts_mute = Arc::clone(&tts_mute);
        let commands_only = Arc::clone(&commands_only);
        let recording = Arc::clone(&recording);
        let recorded_16k = Arc::clone(&recorded_16k);
        let on_event = Arc::clone(&on_event);
        let seg_tx = seg_tx.clone();
        let standby_in_flight = Arc::clone(&standby_in_flight);
        move |pcm: &[i16]| {
            if pcm.is_empty() {
                return;
            }
            let mono16k = downmix_resample_mono_16k(pcm, sample_rate, channels);
            if mono16k.is_empty() {
                return;
            }
            // Capture 16 kHz mono PCM into the active meeting recording buffer (capped at ~60m)
            if recording.load(Ordering::Acquire)
                && let Ok(mut buf) = recorded_16k.lock()
                && buf.len() < 16_000 * 3600
            {
                buf.extend_from_slice(&mono16k);
            }
            // Ignore mic audio unconditionally whenever Watchman TTS is speaking (zero self-echo!)
            if tts_mute.load(Ordering::Acquire) || is_tts_speaking() {
                if let Ok(mut st) = segmenter.lock() {
                    st.reset_speech();
                }
                return;
            }

            let now = Instant::now();
            let cmd_only = commands_only.load(Ordering::Acquire);
            let (ready_phrases, emit_level) = if let Ok(mut st) = segmenter.lock() {
                st.push_16k(&mono16k, now, cmd_only, wake_standby)
            } else {
                (Vec::new(), None)
            };

            if let Some((level, speaking)) = emit_level
                && !wake_standby
            {
                on_event(VoiceLiveEvent::Level { level, speaking });
            }
            for phrase in ready_phrases {
                if wake_standby {
                    if standby_in_flight
                        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                        .is_err()
                    {
                        continue;
                    }
                    if seg_tx
                        .try_send(SegmentJob {
                            phrase,
                            commands_only: cmd_only,
                        })
                        .is_err()
                    {
                        standby_in_flight.store(false, Ordering::Release);
                    }
                } else if seg_tx
                    .try_send(SegmentJob {
                        phrase,
                        commands_only: cmd_only,
                    })
                    .is_err()
                {
                    crate::app::app_log_line(
                        "voice.mic",
                        "stt.queue_full dropped_segment",
                    );
                }
            }
        }
    };

    let err_cb = Arc::clone(&on_event);
    let err_fn = move |err| {
        let msg = format!("Microphone stream error: {err}");
        crate::app::app_log_line("voice.mic", &msg);
        err_cb(VoiceLiveEvent::Error(msg));
    };

    let stream = match sample_format {
        cpal::SampleFormat::F32 => device.build_input_stream(
            &config,
            move |data: &[f32], _| {
                let pcm: Vec<i16> = data
                    .iter()
                    .map(|&s| (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)
                    .collect();
                process_chunk(&pcm);
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &config,
            move |data: &[i16], _| {
                process_chunk(data);
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::U16 => device.build_input_stream(
            &config,
            move |data: &[u16], _| {
                let pcm: Vec<i16> = data
                    .iter()
                    .map(|&s| (s as i32 - 32768) as i16)
                    .collect();
                process_chunk(&pcm);
            },
            err_fn,
            None,
        ),
        other => {
            let msg = format!("Unsupported microphone sample format: {other:?}");
            crate::app::app_log_line("voice.mic", &msg);
            on_event(VoiceLiveEvent::Error(msg));
            return;
        }
    };

    let stream = match stream {
        Ok(s) => s,
        Err(e) => {
            let msg = format!("Failed to open microphone stream: {e}");
            crate::app::app_log_line("voice.mic", &msg);
            on_event(VoiceLiveEvent::Error(msg));
            return;
        }
    };
    if let Err(e) = stream.play() {
        let msg = format!("Failed to start microphone capture: {e}");
        crate::app::app_log_line("voice.mic", &msg);
        on_event(VoiceLiveEvent::Error(msg));
        return;
    }

    while !stop.load(Ordering::Acquire) {
        std::thread::sleep(Duration::from_millis(60));
    }
    drop(stream);
    drop(seg_tx);
    if let Some(h) = worker_handle {
        let _ = h.join();
    }
    if !wake_standby {
        on_event(VoiceLiveEvent::Level {
            level: 0.0,
            speaking: false,
        });
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MicDeviceInfo {
    pub name: String,
    pub is_default: bool,
    pub sample_rate: u32,
    pub channels: u16,
}

/// Lists available OS audio input microphones across macOS, Windows, and Linux.
pub fn list_input_microphones() -> Vec<MicDeviceInfo> {
    let host = cpal::default_host();
    let default_name = host
        .default_input_device()
        .and_then(|d| d.name().ok())
        .unwrap_or_default();
    let Ok(devices) = host.input_devices() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for dev in devices {
        let Ok(name) = dev.name() else { continue };
        let cfg = dev.default_input_config().ok();
        out.push(MicDeviceInfo {
            is_default: !default_name.is_empty() && name == default_name,
            name,
            sample_rate: cfg.as_ref().map(|c| c.sample_rate().0).unwrap_or(16_000),
            channels: cfg.as_ref().map(|c| c.channels()).unwrap_or(1),
        });
    }
    out
}

/// Encodes interleaved signed 16-bit PCM samples into a standards-compliant RIFF/WAVE buffer.
pub fn encode_pcm16_wav(samples: &[i16], sample_rate: u32, channels: u16) -> Vec<u8> {
    let ch = channels.max(1);
    let sr = sample_rate.max(8_000);
    let data_bytes = (samples.len() * 2) as u32;
    let byte_rate = sr.saturating_mul(ch as u32).saturating_mul(2);
    let block_align = ch.saturating_mul(2);
    let riff_size = 36u32.saturating_add(data_bytes);

    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&riff_size.to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16u32.to_le_bytes()); // PCM chunk size
    buf.extend_from_slice(&1u16.to_le_bytes()); // PCM format = 1
    buf.extend_from_slice(&ch.to_le_bytes());
    buf.extend_from_slice(&sr.to_le_bytes());
    buf.extend_from_slice(&byte_rate.to_le_bytes());
    buf.extend_from_slice(&block_align.to_le_bytes());
    buf.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        buf.extend_from_slice(&s.to_le_bytes());
    }
    buf
}

/// Records real audio from the OS default microphone for `duration_ms` (clamped 500ms..=15s)
/// and returns a **16 kHz mono PCM16** WAV byte vector ready for `inmem` STT.
pub fn record_mic_wav(duration_ms: u64) -> Result<Vec<u8>, String> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| "No audio input microphone detected on this system.".to_string())?;
    let supported = device
        .default_input_config()
        .map_err(|e| format!("Default input config error: {e}"))?;
    let sample_rate = supported.sample_rate().0;
    let channels = supported.channels();
    let sample_format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();

    let captured: Arc<Mutex<Vec<i16>>> = Arc::new(Mutex::new(Vec::new()));
    let cap_clone = Arc::clone(&captured);
    let err_fn = |err| {
        crate::app::app_log_line("voice.mic", &format!("record.err err={err}"));
    };

    let stream = match sample_format {
        cpal::SampleFormat::F32 => device
            .build_input_stream(
                &config,
                move |data: &[f32], _| {
                    if let Ok(mut buf) = cap_clone.lock() {
                        for &s in data {
                            buf.push((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16);
                        }
                    }
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("Mic f32 stream error: {e}"))?,
        cpal::SampleFormat::I16 => device
            .build_input_stream(
                &config,
                move |data: &[i16], _| {
                    if let Ok(mut buf) = cap_clone.lock() {
                        buf.extend_from_slice(data);
                    }
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("Mic i16 stream error: {e}"))?,
        cpal::SampleFormat::U16 => device
            .build_input_stream(
                &config,
                move |data: &[u16], _| {
                    if let Ok(mut buf) = cap_clone.lock() {
                        for &s in data {
                            buf.push((s as i32 - 32768) as i16);
                        }
                    }
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("Mic u16 stream error: {e}"))?,
        other => return Err(format!("Unsupported microphone sample format: {other:?}")),
    };

    stream.play().map_err(|e| format!("Mic play error: {e}"))?;
    std::thread::sleep(Duration::from_millis(duration_ms.clamp(500, 15_000)));
    drop(stream);

    let samples = captured
        .lock()
        .map_err(|_| "Mic buffer lock poisoned".to_string())?
        .clone();
    if samples.is_empty() {
        return Err("No audio samples captured (check microphone permission).".into());
    }
    Ok(encode_mono_16k_wav(&samples, sample_rate, channels))
}

/// Records real microphone audio and sends the 16 kHz mono WAV buffer to the local STT HTTP server.
pub fn dictate_once_to_text(duration_ms: u64) -> Result<String, String> {
    let wav = record_mic_wav(duration_ms)?;
    transcribe_wav_with_keep_words(&wav, "en", "", "", &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_valid_pcm16_wav_header_and_samples() {
        let wav = encode_pcm16_wav(&[0, 1000, -1000, 32767], 16_000, 1);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(wav.len(), 44 + 8);
    }

    fn synth_voiced_16k(duration_ms: usize, freq_hz: f32, amp: f32) -> Vec<i16> {
        let n = (MODEL_RATE_HZ as usize * duration_ms) / 1_000;
        (0..n)
            .map(|i| {
                let t = i as f32 / MODEL_RATE_HZ as f32;
                let w = (2.0 * std::f32::consts::PI * freq_hz * t).sin() * amp;
                (w.clamp(-1.0, 1.0) * i16::MAX as f32) as i16
            })
            .collect()
    }

    fn synth_unpitched_noise_16k(duration_ms: usize, amp: f32) -> Vec<i16> {
        let n = (MODEL_RATE_HZ as usize * duration_ms) / 1_000;
        let mut seed: u32 = 0xCAFE_BABE;
        let mut out = Vec::with_capacity(n);
        for _ in 0..n {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let unit = (seed as f32 / u32::MAX as f32) * 2.0 - 1.0;
            out.push(((unit * amp).clamp(-1.0, 1.0) * i16::MAX as f32) as i16);
        }
        out
    }

    #[test]
    fn pitch_vad_rejects_loud_unpitched_fan_noise_and_segments_voiced_speech() {
        let mut seg = PhraseSegmenter::new(false, false);
        let t0 = Instant::now();

        // 900 ms of loud unpitched fan/white noise (~0.06 RMS) MUST NOT trigger speech!
        let fan_noise = synth_unpitched_noise_16k(900, 0.10);
        let (phrases, _) = seg.push_16k(&fan_noise, t0, false, false);
        assert!(phrases.is_empty());
        assert!(!seg.in_phrase);

        // 300 ms of voiced 150 Hz speech above the noise floor -> starts phrase with pre-roll
        let voice = synth_voiced_16k(300, 150.0, 0.35);
        let (phrases, _) = seg.push_16k(&voice, t0 + Duration::from_millis(900), false, false);
        assert!(phrases.is_empty());
        assert!(seg.in_phrase);

        // 700 ms of trailing quiet ends the phrase as non-short (`>= 200 ms` voiced)
        let silence = vec![0i16; (MODEL_RATE_HZ as usize * 700) / 1_000];
        let (phrases, _) = seg.push_16k(&silence, t0 + Duration::from_millis(1_200), false, false);
        assert_eq!(phrases.len(), 1);
        assert!(!phrases[0].short);
        assert!(phrases[0].samples_16k.len() >= 8_000); // includes ~500 ms pre-roll

        // 120 ms voiced burst (`90..200 ms`) -> emitted tagged `short = true`
        let short_burst = synth_voiced_16k(120, 180.0, 0.35);
        let _ = seg.push_16k(&short_burst, t0 + Duration::from_millis(2_000), false, false);
        let (short_phrases, _) =
            seg.push_16k(&silence, t0 + Duration::from_millis(2_200), false, false);
        assert_eq!(short_phrases.len(), 1);
        assert!(short_phrases[0].short);

        // 30 ms click (`< 90 ms` voiced) -> dropped cleanly
        let click = synth_voiced_16k(30, 180.0, 0.35);
        let _ = seg.push_16k(&click, t0 + Duration::from_millis(3_000), false, false);
        let (dropped, _) = seg.push_16k(&silence, t0 + Duration::from_millis(3_100), false, false);
        assert!(dropped.is_empty());
    }

    #[test]
    fn spoken_send_filler_and_noise_helpers_match_dictation_spec() {
        // Reject false-positive send endings
        assert_eq!(strip_spoken_send_phrase("start over"), ("start over".into(), false));
        assert_eq!(strip_spoken_send_phrase("let's go"), ("let's go".into(), false));
        assert_eq!(
            strip_spoken_send_phrase("ready to send"),
            ("ready to send".into(), false)
        );
        assert_eq!(
            strip_spoken_send_phrase("put it in the sand"),
            ("put it in the sand".into(), false)
        );
        // Accept valid send phrases
        assert_eq!(strip_spoken_send_phrase("Sand."), ("".into(), true));
        assert_eq!(strip_spoken_send_phrase("Send it!"), ("".into(), true));
        assert_eq!(
            strip_spoken_send_phrase("Fix the build. Go."),
            ("Fix the build.".into(), true)
        );
        assert_eq!(
            strip_spoken_send_phrase("fix the build send"),
            ("fix the build".into(), true)
        );

        assert!(is_filler_only("uh"));
        assert!(is_filler_only("yeah hmm"));
        assert!(!is_filler_only("yeah go ahead and fix it"));
        assert!(!is_filler_only("yes"));
        assert!(is_plain_answer("yes."));
        assert!(is_plain_answer("nope"));
        assert!(!is_plain_answer("maybe"));
        assert!(is_non_speech("[BLANK_AUDIO]"));
        assert!(is_non_speech("..."));
        assert!(!is_non_speech("hello"));
    }

    #[test]
    fn normalizes_stt_languages_and_wake_aliases() {
        assert_eq!(normalize_stt_language("system"), "en");
        assert_eq!(normalize_stt_language("en-US"), "en");
        assert_eq!(normalize_stt_language("hi_IN"), "hi");
        let aliases = build_wake_aliases("Nova", &["noova".into()]);
        assert!(aliases.iter().any(|a| a == "hey nova"));
        assert!(aliases.iter().any(|a| a == "hey uma"));
        assert!(aliases.iter().any(|a| a == "watchman"));
        assert!(aliases.iter().any(|a| a == "hey noova"));
    }
}
