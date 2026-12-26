//! Live Voice STT/TTS HTTP client (`inmem`), pure-Rust native `cpal` WAV/PCM16/Float32 playback,
//! cross-platform OS TTS fallback, and offline wake-word phrase matching.

#![deny(unsafe_code)]

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{
    Arc, Mutex, OnceLock,
    atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
};
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde_json::{Value, json};

use crate::{
    client_with_timeout, engine_api, get_json, http::read_owner_app_key, read_owner_token,
};

const DEFAULT_ENGINE_VOICE: &str = "af_heart";
const SHORT_LINE_WORDS: usize = 4;
const SHORT_LINE_SPEED: f32 = 0.9;

static ACTIVE_SPEECH_PID: AtomicU32 = AtomicU32::new(0);
static SPEECH_CANCEL: AtomicBool = AtomicBool::new(false);
static SPEECH_GEN: AtomicU64 = AtomicU64::new(0);
static IS_SPEAKING: AtomicBool = AtomicBool::new(false);
static TTS_OUTPUT_LEVEL_BITS: AtomicU32 = AtomicU32::new(0);
static SPEECH_LOCK: Mutex<()> = Mutex::new(());
#[allow(clippy::type_complexity)]
static TTS_WAV_CACHE: OnceLock<Mutex<HashMap<(String, String), Vec<u8>>>> = OnceLock::new();
static PREWARM_BUSY: AtomicBool = AtomicBool::new(false);

const MAX_TTS_CACHE_ENTRIES: usize = 32;

/// Exact 1:1 `acknowledgements.ts::AckKind` for immediate hands-free spoken acknowledgements.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VoiceAckKind {
    Answer,
    Research,
    Agent,
    Plan,
    Followup,
}

impl VoiceAckKind {
    pub fn index(self) -> usize {
        match self {
            Self::Answer => 0,
            Self::Research => 1,
            Self::Agent => 2,
            Self::Plan => 3,
            Self::Followup => 4,
        }
    }
}

/// Extracts the owner's first name (first whitespace word, capped at 40 chars) matching `firstName`.
pub fn voice_first_name(full_name: &str) -> String {
    full_name
        .split_whitespace()
        .next()
        .unwrap_or("")
        .chars()
        .take(40)
        .collect()
}

/// Exact 1:1 `voiceGreeting.ts::greetingLine`: spoken when Hands-Free Voice Mode opens.
pub fn voice_greeting_line(first_name: &str, returning: bool, is_session: bool) -> String {
    let n = first_name.trim();
    let who = if n.is_empty() {
        String::new()
    } else {
        format!(", {n}")
    };
    let hello = if returning {
        format!("Welcome back{who}.")
    } else {
        format!("Hi{who}.")
    };
    let next = if is_session {
        "Let us start the session. What is the next task?"
    } else {
        "Let us start our conversation."
    };
    format!("{hello} {next}")
}

/// Exact 1:1 `acknowledgements.ts::LINES`: immediate spoken acknowledgement when a message is sent.
pub fn voice_ack_line(kind: VoiceAckKind, first_name: &str, turn: usize) -> String {
    let n = first_name.trim();
    let sp = if n.is_empty() {
        String::new()
    } else {
        format!(" {n}")
    };
    let cm = if n.is_empty() {
        String::new()
    } else {
        format!(", {n}")
    };
    match kind {
        VoiceAckKind::Answer => match turn % 3 {
            0 => format!("Okay{sp}, let me find that for you."),
            1 => format!("Sure{sp}, give me a moment."),
            _ => format!("On it{cm}. Let me look into that."),
        },
        VoiceAckKind::Research => match turn % 2 {
            0 => format!("Let me do some research for you{cm}. Give it a little time."),
            _ => format!("Okay{sp}, I'll search around and get back to you."),
        },
        VoiceAckKind::Agent => match turn % 2 {
            0 => format!("Let me hand this to my agent{cm}. I'll get back to you with more."),
            _ => format!("Okay{sp}, my agent is on it. I'll tell you how it goes."),
        },
        VoiceAckKind::Plan => match turn % 2 {
            0 => format!("Let me plan that out for you{cm}."),
            _ => format!("Okay{sp}, let me work out a plan."),
        },
        VoiceAckKind::Followup => match turn % 4 {
            0 => format!("Got it{sp}, let me process that."),
            1 => format!("Thanks{sp}, let me take that in."),
            2 => format!("Makes sense{cm}. Give me just a second."),
            _ => format!("Noted{cm}, processing that now."),
        },
    }
}

/// Exact 1:1 `acknowledgements.ts::chatAcknowledgement`.
pub fn voice_chat_ack_kind(
    with_research: bool,
    prior_history: &[(bool, String)],
    user_text: &str,
) -> VoiceAckKind {
    if with_research {
        return VoiceAckKind::Research;
    }
    let last_assistant = prior_history
        .iter()
        .rev()
        .find(|(from_user, text)| !*from_user && !text.trim().is_empty())
        .map(|(_, t)| t.trim())
        .unwrap_or("");
    if last_assistant.is_empty() {
        return VoiceAckKind::Answer;
    }
    let tail: String = last_assistant
        .chars()
        .rev()
        .take(260)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    let assistant_asked = tail
        .trim_end_matches(['"', '\'', ')', ']', '*', '_', '`', ' '])
        .ends_with('?')
        || tail.contains("?\n");
    let user = user_text.trim();
    let low = user.to_ascii_lowercase();
    let user_asked_lookup = user.ends_with('?')
        && [
            "what ", "who ", "when ", "where ", "why ", "how ", "can you ", "could you ",
            "find ", "search ", "check ", "show ", "draw ", "create ", "make ",
        ]
        .iter()
        .any(|p| low.starts_with(p));
    if assistant_asked && !user_asked_lookup {
        return VoiceAckKind::Followup;
    }
    if prior_history.len() >= 2
        && !user_asked_lookup
        && !user.is_empty()
        && user.len() <= 220
        && !user.ends_with('?')
    {
        return VoiceAckKind::Followup;
    }
    VoiceAckKind::Answer
}

/// Returns the eager first-line acknowledgements to pre-warm in the background when hands-free opens.
pub fn voice_eager_ack_lines(first_name: &str) -> Vec<String> {
    vec![
        voice_ack_line(VoiceAckKind::Answer, first_name, 0),
        voice_ack_line(VoiceAckKind::Followup, first_name, 0),
        voice_ack_line(VoiceAckKind::Research, first_name, 0),
        voice_ack_line(VoiceAckKind::Agent, first_name, 0),
        voice_ack_line(VoiceAckKind::Plan, first_name, 0),
    ]
}

fn tts_cache_get(voice: &str, text: &str) -> Option<Vec<u8>> {
    let cache = TTS_WAV_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    cache
        .lock()
        .ok()?
        .get(&(voice.to_string(), text.to_string()))
        .cloned()
}

fn tts_cache_put(voice: &str, text: &str, wav: Vec<u8>) {
    if wav.is_empty() || wav.len() > 4 * 1024 * 1024 {
        return;
    }
    let cache = TTS_WAV_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut map) = cache.lock() {
        if map.len() >= MAX_TTS_CACHE_ENTRIES {
            map.clear();
        }
        map.insert((voice.to_string(), text.to_string()), wav);
    }
}

/// Pre-synthesizes short acknowledgement phrases in the engine's voice on a low-priority
/// background thread so sending a message in Hands-Free mode acknowledges with 0 ms wait.
pub fn prewarm_tts_phrases(voice: Option<&str>, phrases: Vec<String>) {
    if phrases.is_empty()
        || PREWARM_BUSY
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
    {
        return;
    }
    let chosen_voice = voice
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_ENGINE_VOICE)
        .to_string();
    std::thread::spawn(move || {
        for phrase in phrases {
            let clean = phrase.trim();
            if clean.is_empty() || tts_cache_get(&chosen_voice, clean).is_some() {
                continue;
            }
            // Yield while live speech is playing (`acknowledgements.ts` "ahead" lane).
            while is_tts_speaking() {
                std::thread::sleep(Duration::from_millis(250));
            }
            if let Ok(wav) = tts_speak_bytes(clean, Some(&chosen_voice))
                && !wav.is_empty()
            {
                tts_cache_put(&chosen_voice, clean, wav);
            }
            std::thread::sleep(Duration::from_millis(120));
        }
        PREWARM_BUSY.store(false, Ordering::Release);
    });
}

fn set_tts_output_level(level: f32) {
    let clamped = if level.is_finite() {
        level.clamp(0.0, 1.0)
    } else {
        0.0
    };
    TTS_OUTPUT_LEVEL_BITS.store(clamped.to_bits(), Ordering::Release);
}

/// Returns the live normalized (`0.0..=1.0`) RMS output amplitude of Watchman TTS playback,
/// driving smooth real-time voice reactivity on the 3D Expressive Uma Avatar.
pub fn tts_output_level() -> f32 {
    let v = f32::from_bits(TTS_OUTPUT_LEVEL_BITS.load(Ordering::Acquire));
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn update_tts_rms_level(sum_sq: f32, count: usize) {
    let rms = if count > 0 {
        (sum_sq / count as f32).sqrt()
    } else {
        0.0
    };
    let target = (rms * 3.2).clamp(0.0, 1.0);
    let prev = tts_output_level();
    let smooth = prev + (target - prev) * 0.35;
    set_tts_output_level(smooth);
}

struct SpeakingGuard;

impl SpeakingGuard {
    fn enter() -> Self {
        IS_SPEAKING.store(true, Ordering::Release);
        Self
    }
}

impl Drop for SpeakingGuard {
    fn drop(&mut self) {
        IS_SPEAKING.store(false, Ordering::Release);
        TTS_OUTPUT_LEVEL_BITS.store(0, Ordering::Release);
    }
}

/// Returns `true` while Watchman TTS is actively synthesizing or playing audio.
pub fn is_tts_speaking() -> bool {
    IS_SPEAKING.load(Ordering::Acquire)
}

/// Immediately stops any in-flight Watchman TTS voice playback (both native `cpal` and OS child).
pub fn stop_speaking_now() {
    SPEECH_CANCEL.store(true, Ordering::Release);
    SPEECH_GEN.fetch_add(1, Ordering::AcqRel);
    TTS_OUTPUT_LEVEL_BITS.store(0, Ordering::Release);
    let pid = ACTIVE_SPEECH_PID.swap(0, Ordering::AcqRel);
    if pid == 0 {
        return;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/F", "/T"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
    }
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-9", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

/// Lists the OS-installed system TTS voices (`System.Speech` on Windows, `say -v ?` on macOS,
/// `spd-say -L` on Linux) for the Notification Voice dropdown in Settings › General › Alerts.
pub fn list_system_tts_voices() -> Vec<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let script = r#"
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo.Name }
"#;
        let out = Command::new("powershell")
            .args(["-NoProfile", "-Command", script])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .output();
        if let Ok(o) = out
            && o.status.success()
        {
            return String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(ToString::to_string)
                .collect();
        }
        Vec::new()
    }
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("say")
            .args(["-v", "?"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output();
        if let Ok(o) = out
            && o.status.success()
        {
            return String::from_utf8_lossy(&o.stdout)
                .lines()
                .filter_map(|l| l.split_whitespace().next())
                .filter(|n| !n.is_empty())
                .map(ToString::to_string)
                .collect();
        }
        Vec::new()
    }
    #[cfg(target_os = "linux")]
    {
        let out = Command::new("spd-say")
            .arg("-L")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output();
        if let Ok(o) = out
            && o.status.success()
        {
            return String::from_utf8_lossy(&o.stdout)
                .lines()
                .skip(1)
                .filter_map(|l| l.split_whitespace().next())
                .filter(|n| !n.is_empty())
                .map(ToString::to_string)
                .collect();
        }
        Vec::new()
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        Vec::new()
    }
}

/// Fetches the Incord engine's live TTS voices from `inmem` (`GET /voices`), returning
/// `(voices, default_voice)` with `"af_heart"` as the engine default.
pub fn list_engine_tts_voices() -> (Vec<String>, String) {
    let default_fallback = DEFAULT_ENGINE_VOICE.to_string();
    let Ok(val) = tts_list_voices() else {
        return (Vec::new(), default_fallback);
    };
    let voices = val
        .get("voices")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    let default_voice = val
        .get("default")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or(default_fallback);
    (voices, default_voice)
}

/// Speaks a notification test or alert using either the Incord engine (`use_system_voice == false`,
/// falling back to OS TTS if no engine model is loaded) or the chosen OS system voice directly.
pub fn speak_notification_blocking(
    text: &str,
    use_system_voice: bool,
    voice: Option<&str>,
) -> Result<(), String> {
    speak_notification_inner(text, use_system_voice, voice, true, true)
}

/// Queues a spoken notification/approval behind any currently active TTS without calling
/// `stop_speaking_now()`, so active replies are never cut off mid-sentence!
pub fn speak_notification_queued(
    text: &str,
    use_system_voice: bool,
    voice: Option<&str>,
) -> Result<(), String> {
    speak_notification_inner(text, use_system_voice, voice, false, true)
}

/// Speaks `text` using the Incord engine voice without forcing harsh OS TTS fallback when
/// `voice_source == "engine"` (used for pre-warmed engine acknowledgements & engine-only lines).
pub fn speak_engine_only_blocking(
    text: &str,
    voice: Option<&str>,
    interrupt_current: bool,
) -> Result<(), String> {
    speak_text_internal(text, voice, interrupt_current, false)
}

fn speak_notification_inner(
    text: &str,
    use_system_voice: bool,
    voice: Option<&str>,
    interrupt_current: bool,
    allow_os_fallback: bool,
) -> Result<(), String> {
    let clean = text.trim();
    if clean.is_empty() {
        return Ok(());
    }
    let clean_voice = voice.map(str::trim).filter(|v| !v.is_empty());
    if !use_system_voice {
        return speak_text_internal(clean, clean_voice, interrupt_current, allow_os_fallback);
    }
    if interrupt_current {
        stop_speaking_now();
    }
    let _guard = SPEECH_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    SPEECH_CANCEL.store(false, Ordering::Release);
    let _speaking = SpeakingGuard::enter();
    let expanded = expand_contractions_for_speech(clean);
    speak_os_native(&expanded, clean_voice)
}

/// Expands common English contractions for clear TTS pronunciation (`speakable.ts::fullWords`),
/// preserving case and leaving possessives (e.g. `"the agent's"`) untouched.
pub fn expand_contractions_for_speech(text: &str) -> String {
    let plain = text.replace(['’', '‘'], "'");
    if !plain.contains('\'') {
        return plain;
    }
    let mut out = String::with_capacity(plain.len() + 16);
    let mut tok = String::new();
    let flush = |tok: &mut String, out: &mut String| {
        if tok.is_empty() {
            return;
        }
        if tok.contains('\'') {
            let low = tok.to_ascii_lowercase();
            let expanded = match low.as_str() {
                "i'm" => Some("i am"),
                "i'll" => Some("i will"),
                "i've" => Some("i have"),
                "i'd" => Some("i would"),
                "you're" => Some("you are"),
                "you'll" => Some("you will"),
                "you've" => Some("you have"),
                "you'd" => Some("you would"),
                "we're" => Some("we are"),
                "we'll" => Some("we will"),
                "we've" => Some("we have"),
                "we'd" => Some("we would"),
                "they're" => Some("they are"),
                "they'll" => Some("they will"),
                "they've" => Some("they have"),
                "they'd" => Some("they would"),
                "he's" => Some("he is"),
                "she's" => Some("she is"),
                "it's" => Some("it is"),
                "that's" => Some("that is"),
                "there's" => Some("there is"),
                "here's" => Some("here is"),
                "what's" => Some("what is"),
                "who's" => Some("who is"),
                "where's" => Some("where is"),
                "how's" => Some("how is"),
                "let's" => Some("let us"),
                "can't" => Some("cannot"),
                "won't" => Some("will not"),
                "don't" => Some("do not"),
                "doesn't" => Some("does not"),
                "didn't" => Some("did not"),
                "isn't" => Some("is not"),
                "aren't" => Some("are not"),
                "wasn't" => Some("was not"),
                "weren't" => Some("were not"),
                "haven't" => Some("have not"),
                "hasn't" => Some("has not"),
                "hadn't" => Some("had not"),
                "wouldn't" => Some("would not"),
                "couldn't" => Some("could not"),
                "shouldn't" => Some("should not"),
                "mustn't" => Some("must not"),
                "ain't" => Some("is not"),
                _ => None,
            };
            if let Some(exp) = expanded {
                let first_upper = tok.chars().next().is_some_and(char::is_uppercase);
                if first_upper {
                    let mut chars = exp.chars();
                    if let Some(first) = chars.next() {
                        for uc in first.to_uppercase() {
                            out.push(uc);
                        }
                        out.push_str(chars.as_str());
                    }
                } else {
                    out.push_str(exp);
                }
                tok.clear();
                return;
            }
        }
        out.push_str(tok);
        tok.clear();
    };
    for ch in plain.chars() {
        if ch.is_alphabetic() || ch == '\'' {
            tok.push(ch);
        } else {
            flush(&mut tok, &mut out);
            out.push(ch);
        }
    }
    flush(&mut tok, &mut out);
    out
}

/// Plays a subtle native UI audio cue when Settings › General › Alerts › Sounds is enabled.
pub fn play_ui_cue() {
    #[cfg(windows)]
    {
        std::thread::spawn(|| {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-Command",
                    "[System.Media.SystemSounds]::Asterisk.Play()",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(0x0800_0000)
                .status();
        });
    }
    #[cfg(target_os = "macos")]
    {
        std::thread::spawn(|| {
            let _ = Command::new("afplay")
                .arg("/System/Library/Sounds/Pop.aiff")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        });
    }
}

fn wait_os_speech_child(mut child: std::process::Child, interrupted_msg: &str) -> Result<(), String> {
    ACTIVE_SPEECH_PID.store(child.id(), Ordering::Release);
    let started = std::time::Instant::now();
    let res = loop {
        if SPEECH_CANCEL.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            break Err(interrupted_msg.to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    break Ok(());
                } else {
                    break Err(interrupted_msg.to_string());
                }
            }
            Ok(None) => {
                let t = started.elapsed().as_secs_f32();
                let lvl = (0.28
                    + 0.16 * (t * 6.5).sin().abs()
                    + 0.10 * (t * 13.0).cos().abs())
                .clamp(0.14, 0.62);
                set_tts_output_level(lvl);
                std::thread::sleep(Duration::from_millis(35));
            }
            Err(e) => break Err(e.to_string()),
        }
    };
    ACTIVE_SPEECH_PID.store(0, Ordering::Release);
    set_tts_output_level(0.0);
    res
}

fn speak_os_native(clean: &str, voice: Option<&str>) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let script = r#"
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$want = $env:WM_SAY_VOICE
if ($want) {
  $match = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Name -eq $want } | Select-Object -First 1
  if ($match) { $s.SelectVoice($match.VoiceInfo.Name) }
} else {
  $zira = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Name -like '*Zira*' } | Select-Object -First 1
  if ($zira) { $s.SelectVoice($zira.VoiceInfo.Name) }
}
$s.Rate = 1
$s.Speak($env:WM_SAY_TEXT)
"#;
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-Command", script])
            .env("WM_SAY_TEXT", clean)
            .env("WM_SAY_VOICE", voice.unwrap_or(""))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000);
        let child = cmd.spawn().map_err(|e| e.to_string())?;
        wait_os_speech_child(child, "Windows SpeechSynthesizer interrupted")
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("say");
        if let Some(v) = voice {
            cmd.args(["-v", v]);
        }
        let child = cmd
            .arg(clean)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        wait_os_speech_child(child, "macOS say interrupted")
    }
    #[cfg(target_os = "linux")]
    {
        for bin in ["spd-say", "espeak-ng", "espeak"] {
            if let Ok(child) = Command::new(bin)
                .arg(clean)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                let _ = wait_os_speech_child(child, "Linux TTS interrupted");
                return Ok(());
            }
        }
        Err("No TTS synthesizer available on Linux".into())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = (clean, voice);
        Err("TTS unavailable on this platform".into())
    }
}

/// Splits cleaned reply text into natural spoken sentences so Watchman can play replies
/// sentence-by-sentence and cleanly requeue any unsaid remainder when navigating away.
pub fn split_speech_sentences(text: &str) -> Vec<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let mut out: Vec<String> = Vec::new();
    let mut buf = String::new();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '\n' || ch == '\r' {
            let chunk = buf.trim();
            if !chunk.is_empty() {
                out.push(chunk.to_string());
            }
            buf.clear();
            i += 1;
            continue;
        }
        buf.push(ch);
        let is_term = matches!(ch, '.' | '!' | '?');
        if is_term {
            // Avoid splitting decimals like `3.14` or version numbers `v1.2`
            let prev_digit = i > 0 && chars[i - 1].is_ascii_digit();
            let next_digit = i + 1 < chars.len() && chars[i + 1].is_ascii_digit();
            let decimal_dot = ch == '.' && prev_digit && next_digit;
            // Absorb trailing quotes/closers/repeated punctuation (`?!`, `..."`)
            if !decimal_dot {
                let mut j = i + 1;
                while j < chars.len() && matches!(chars[j], '.' | '!' | '?' | '"' | '\'' | ')' | ']') {
                    buf.push(chars[j]);
                    j += 1;
                }
                let at_end = j >= chars.len();
                let next_ws = j < chars.len() && chars[j].is_whitespace();
                if at_end || next_ws {
                    let chunk = buf.trim();
                    if !chunk.is_empty() {
                        out.push(chunk.to_string());
                    }
                    buf.clear();
                    i = j;
                    continue;
                }
                i = j;
                continue;
            }
        }
        i += 1;
    }

    let rem = buf.trim();
    if !rem.is_empty() {
        out.push(rem.to_string());
    }
    out
}

/// Parses a standard RIFF/WAVE buffer (PCM16 format=1 or IEEE float32 format=3, plus
/// WAVE_FORMAT_EXTENSIBLE 0xFFFE) into normalized interleaved `f32` samples `[-1.0, 1.0]`,
/// returning `(samples, sample_rate, channels)`.
pub fn parse_wav_to_f32(bytes: &[u8]) -> Result<(Vec<f32>, u32, u16), String> {
    if bytes.len() < 44 {
        return Err(format!("WAV buffer too small ({} bytes)", bytes.len()));
    }
    if &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("Invalid WAV header (missing RIFF/WAVE)".into());
    }

    let mut pos = 12usize;
    let mut audio_format: u16 = 0;
    let mut channels: u16 = 0;
    let mut sample_rate: u32 = 0;
    let mut bits_per_sample: u16 = 0;
    let mut fmt_found = false;
    let mut data_slice: Option<&[u8]> = None;

    while pos + 8 <= bytes.len() {
        let chunk_id = &bytes[pos..pos + 4];
        let chunk_size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        let body_start = pos + 8;
        let body_end = body_start.saturating_add(chunk_size).min(bytes.len());

        if chunk_id == b"fmt " {
            if body_end - body_start < 16 {
                return Err("Truncated WAV fmt chunk".into());
            }
            let fmt = &bytes[body_start..body_end];
            audio_format = u16::from_le_bytes([fmt[0], fmt[1]]);
            channels = u16::from_le_bytes([fmt[2], fmt[3]]);
            sample_rate = u32::from_le_bytes([fmt[4], fmt[5], fmt[6], fmt[7]]);
            bits_per_sample = u16::from_le_bytes([fmt[14], fmt[15]]);
            if audio_format == 0xFFFE && fmt.len() >= 40 {
                audio_format = u16::from_le_bytes([fmt[24], fmt[25]]);
            }
            fmt_found = true;
        } else if chunk_id == b"data" {
            data_slice = Some(&bytes[body_start..body_end]);
        }

        // RIFF chunks are padded to an even byte boundary
        let advance = 8usize.saturating_add(chunk_size).saturating_add(chunk_size & 1);
        if advance == 0 {
            break;
        }
        pos = pos.saturating_add(advance);
    }

    if !fmt_found {
        return Err("WAV missing fmt chunk".into());
    }
    let data = data_slice.ok_or_else(|| "WAV missing data chunk".to_string())?;
    if channels == 0 || sample_rate < 4_000 {
        return Err(format!(
            "Unsupported WAV geometry (channels={channels}, sample_rate={sample_rate})"
        ));
    }

    let samples = match (audio_format, bits_per_sample) {
        (1, 16) => {
            let count = data.len() / 2;
            let mut out = Vec::with_capacity(count);
            for chunk in data.as_chunks::<2>().0 {
                let s = i16::from_le_bytes([chunk[0], chunk[1]]);
                out.push(f32::from(s) / 32768.0);
            }
            out
        }
        (3, 32) => {
            let count = data.len() / 4;
            let mut out = Vec::with_capacity(count);
            for chunk in data.as_chunks::<4>().0 {
                let f = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                out.push(if f.is_finite() { f.clamp(-1.0, 1.0) } else { 0.0 });
            }
            out
        }
        _ => {
            return Err(format!(
                "Unsupported WAV format={audio_format}, bits={bits_per_sample}"
            ));
        }
    };

    if samples.is_empty() {
        return Err("WAV data chunk is empty".into());
    }
    Ok((samples, sample_rate, channels))
}

fn resample_interleaved_f32(
    samples: &[f32],
    src_rate: u32,
    src_ch: usize,
    dst_rate: u32,
    dst_ch: usize,
) -> Vec<f32> {
    let sc_total = src_ch.max(1);
    let dc_total = dst_ch.max(1);
    let src_frames = samples.len() / sc_total;
    if src_frames == 0 {
        return Vec::new();
    }
    let ratio = src_rate.max(4_000) as f64 / dst_rate.max(4_000) as f64;
    let out_frames = ((src_frames as f64) / ratio).ceil().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_frames * dc_total);
    for f in 0..out_frames {
        let pos = f as f64 * ratio;
        let i0 = (pos.floor() as usize).min(src_frames - 1);
        let i1 = (i0 + 1).min(src_frames - 1);
        let frac = (pos - i0 as f64) as f32;
        for c in 0..dc_total {
            let sc = c.min(sc_total - 1);
            let s0 = samples[i0 * sc_total + sc];
            let s1 = samples[i1 * sc_total + sc];
            out.push((s0 + (s1 - s0) * frac).clamp(-1.0, 1.0));
        }
    }
    out
}

/// Streams a RIFF/WAVE buffer (PCM16 or IEEE float32) directly onto the system's default `cpal`
/// audio output device with linear resampling and instant ~20 ms cancellation via `stop_speaking_now()`.
pub fn play_wav_bytes_via_cpal(bytes: &[u8]) -> Result<(), String> {
    SPEECH_CANCEL.store(false, Ordering::Release);
    let my_gen = SPEECH_GEN.load(Ordering::Acquire);
    play_wav_bytes_via_cpal_with_gen(bytes, my_gen)
}

fn play_wav_bytes_via_cpal_with_gen(bytes: &[u8], expected_gen: u64) -> Result<(), String> {
    crate::app::app_log_line("voice.tts", &format!("cpal.start bytes={}", bytes.len()));
    let (samples, src_rate, src_ch) = parse_wav_to_f32(bytes).map_err(|e| {
        crate::app::app_log_line("voice.tts", &format!("cpal.parse_err err={e}"));
        e
    })?;

    let host = cpal::default_host();
    let device = host.default_output_device().ok_or_else(|| {
        let msg = "No default audio output device available.".to_string();
        crate::app::app_log_line("voice.tts", &format!("cpal.device_err err={msg}"));
        msg
    })?;
    let cfg = device.default_output_config().map_err(|e| {
        let msg = format!("Default output config error: {e}");
        crate::app::app_log_line("voice.tts", &format!("cpal.cfg_err err={msg}"));
        msg
    })?;

    let out_rate = cfg.sample_rate().0.max(8_000);
    let out_ch = cfg.channels().max(1) as usize;
    crate::app::app_log_line(
        "voice.tts",
        &format!(
            "cpal.stream bytes={} src_rate={} src_ch={} out_rate={} out_ch={}",
            bytes.len(),
            src_rate,
            src_ch,
            out_rate,
            out_ch
        ),
    );

    let resampled = resample_interleaved_f32(&samples, src_rate, src_ch as usize, out_rate, out_ch);
    if resampled.is_empty() {
        return Ok(());
    }

    let data = Arc::new(resampled);
    let cursor = Arc::new(Mutex::new(0usize));
    let done = Arc::new(AtomicBool::new(false));
    let d_cl = Arc::clone(&data);
    let c_cl = Arc::clone(&cursor);
    let done_cl = Arc::clone(&done);
    let err_fn = |err| {
        crate::app::app_log_line("voice.tts", &format!("cpal.runtime_err err={err}"));
    };

    let stream = match cfg.sample_format() {
        cpal::SampleFormat::F32 => device.build_output_stream(
            &cfg.into(),
            move |out: &mut [f32], _| {
                if SPEECH_CANCEL.load(Ordering::Acquire)
                    || SPEECH_GEN.load(Ordering::Acquire) != expected_gen
                {
                    out.fill(0.0);
                    set_tts_output_level(0.0);
                    done_cl.store(true, Ordering::Release);
                    return;
                }
                let mut pos = c_cl.lock().unwrap_or_else(|e| e.into_inner());
                let mut sum_sq = 0.0_f32;
                let mut count = 0usize;
                for slot in out.iter_mut() {
                    if *pos < d_cl.len() {
                        let s = d_cl[*pos];
                        *slot = s;
                        sum_sq += s * s;
                        count += 1;
                        *pos += 1;
                    } else {
                        *slot = 0.0;
                    }
                }
                if *pos >= d_cl.len() {
                    set_tts_output_level(0.0);
                    done_cl.store(true, Ordering::Release);
                } else {
                    update_tts_rms_level(sum_sq, count);
                }
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_output_stream(
            &cfg.into(),
            move |out: &mut [i16], _| {
                if SPEECH_CANCEL.load(Ordering::Acquire)
                    || SPEECH_GEN.load(Ordering::Acquire) != expected_gen
                {
                    out.fill(0);
                    set_tts_output_level(0.0);
                    done_cl.store(true, Ordering::Release);
                    return;
                }
                let mut pos = c_cl.lock().unwrap_or_else(|e| e.into_inner());
                let mut sum_sq = 0.0_f32;
                let mut count = 0usize;
                for slot in out.iter_mut() {
                    if *pos < d_cl.len() {
                        let s = d_cl[*pos].clamp(-1.0, 1.0);
                        *slot = (s * i16::MAX as f32) as i16;
                        sum_sq += s * s;
                        count += 1;
                        *pos += 1;
                    } else {
                        *slot = 0;
                    }
                }
                if *pos >= d_cl.len() {
                    set_tts_output_level(0.0);
                    done_cl.store(true, Ordering::Release);
                } else {
                    update_tts_rms_level(sum_sq, count);
                }
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::U16 => device.build_output_stream(
            &cfg.into(),
            move |out: &mut [u16], _| {
                if SPEECH_CANCEL.load(Ordering::Acquire)
                    || SPEECH_GEN.load(Ordering::Acquire) != expected_gen
                {
                    out.fill(u16::MAX / 2);
                    set_tts_output_level(0.0);
                    done_cl.store(true, Ordering::Release);
                    return;
                }
                let mut pos = c_cl.lock().unwrap_or_else(|e| e.into_inner());
                let mut sum_sq = 0.0_f32;
                let mut count = 0usize;
                for slot in out.iter_mut() {
                    if *pos < d_cl.len() {
                        let s = d_cl[*pos].clamp(-1.0, 1.0);
                        *slot = ((s * 0.5 + 0.5) * u16::MAX as f32) as u16;
                        sum_sq += s * s;
                        count += 1;
                        *pos += 1;
                    } else {
                        *slot = u16::MAX / 2;
                    }
                }
                if *pos >= d_cl.len() {
                    set_tts_output_level(0.0);
                    done_cl.store(true, Ordering::Release);
                } else {
                    update_tts_rms_level(sum_sq, count);
                }
            },
            err_fn,
            None,
        ),
        other => {
            let msg = format!("Unsupported audio output sample format: {other:?}");
            crate::app::app_log_line("voice.tts", &format!("cpal.fmt_err err={msg}"));
            return Err(msg);
        }
    }
    .map_err(|e| {
        let msg = format!("Failed to build output stream: {e}");
        crate::app::app_log_line("voice.tts", &format!("cpal.build_err err={msg}"));
        msg
    })?;

    stream.play().map_err(|e| {
        let msg = format!("Failed to start output stream: {e}");
        crate::app::app_log_line("voice.tts", &format!("cpal.play_err err={msg}"));
        msg
    })?;

    while !done.load(Ordering::Acquire)
        && !SPEECH_CANCEL.load(Ordering::Acquire)
        && SPEECH_GEN.load(Ordering::Acquire) == expected_gen
    {
        std::thread::sleep(Duration::from_millis(20));
    }
    // Brief drain so the final audio buffer finishes playing unless cancelled
    if !SPEECH_CANCEL.load(Ordering::Acquire) && SPEECH_GEN.load(Ordering::Acquire) == expected_gen {
        std::thread::sleep(Duration::from_millis(40));
    }
    drop(stream);
    set_tts_output_level(0.0);

    if SPEECH_CANCEL.load(Ordering::Acquire) || SPEECH_GEN.load(Ordering::Acquire) != expected_gen {
        crate::app::app_log_line("voice.tts", "cpal.cancelled");
    } else {
        crate::app::app_log_line("voice.tts", "cpal.ok");
    }
    Ok(())
}

/// Speaks `text` aloud using `inmem` TTS + pure-Rust native `cpal` playback first, falling back
/// seamlessly to the OS native Speech Synthesizer when `inmem` has no local TTS model installed.
pub fn speak_text_blocking(text: &str, voice: Option<&str>) -> Result<(), String> {
    speak_text_internal(text, voice, true, true)
}

/// Speaks `text` queued behind any active speech (does NOT call `stop_speaking_now()`).
pub fn speak_text_queued(text: &str, voice: Option<&str>) -> Result<(), String> {
    speak_text_internal(text, voice, false, true)
}

fn speak_text_internal(
    text: &str,
    voice: Option<&str>,
    interrupt_current: bool,
    allow_os_fallback: bool,
) -> Result<(), String> {
    let clean = text.trim();
    if clean.is_empty() {
        return Ok(());
    }
    if interrupt_current {
        stop_speaking_now();
    }
    let _guard = SPEECH_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    SPEECH_CANCEL.store(false, Ordering::Release);
    let my_gen = SPEECH_GEN.load(Ordering::Acquire);
    let _speaking = SpeakingGuard::enter();

    let expanded = expand_contractions_for_speech(clean);
    crate::app::app_log_line(
        "voice.tts",
        &format!(
            "speak.start chars={} voice={} interrupt={}",
            expanded.chars().count(),
            voice.unwrap_or(DEFAULT_ENGINE_VOICE),
            interrupt_current
        ),
    );

    let chosen_voice = voice
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_ENGINE_VOICE);

    // 1. Try pre-warmed WAV cache first (0 ms latency for acknowledgements & greetings!),
    //    then Watchman `inmem` HTTP TTS + native CPAL playback (zero PowerShell SoundPlayer!)
    let cached_hit = tts_cache_get(chosen_voice, clean)
        .or_else(|| tts_cache_get(chosen_voice, &expanded));
    let from_prewarm_cache = cached_hit.is_some();
    let wav_res = match cached_hit {
        Some(cached) => Ok(cached),
        None => tts_speak_bytes(&expanded, Some(chosen_voice)),
    };
    match wav_res {
        Ok(wav) if !wav.is_empty() => {
            if SPEECH_CANCEL.load(Ordering::Acquire)
                || SPEECH_GEN.load(Ordering::Acquire) != my_gen
            {
                return Ok(());
            }
            match play_wav_bytes_via_cpal_with_gen(&wav, my_gen) {
                Ok(()) => return Ok(()),
                Err(e) => {
                    crate::app::app_log_line("voice.tts", &format!("cpal.fallback err={e}"));
                    // Respect `voice_source == "engine"` without forcing harsh OS fallback on pre-warmed acks.
                    if from_prewarm_cache || !allow_os_fallback {
                        return Err(e);
                    }
                }
            }
        }
        Ok(_) => {
            crate::app::app_log_line("voice.tts", "http.empty_wav");
            if !allow_os_fallback {
                return Err("Engine TTS returned empty audio".into());
            }
        }
        Err(e) => {
            crate::app::app_log_line("voice.tts", &format!("http.err err={e}"));
            if !allow_os_fallback {
                return Err(e);
            }
        }
    }

    if SPEECH_CANCEL.load(Ordering::Acquire) || SPEECH_GEN.load(Ordering::Acquire) != my_gen {
        return Ok(());
    }

    // 2. Cross-platform OS native Speech Synthesizer fallback
    speak_os_native(&expanded, None)
}

/// Transcribes a 16kHz mono PCM16 WAV buffer via `inmem` STT (with `keep_words`).
/// NEVER falls back silently to Windows SAPI `DictationGrammar` when `inmem` STT is
/// offline/busy/503 — returns the `inmem` STT error cleanly so room/fan/TV noise never
/// turns into hallucinated SAPI English sentences.
pub fn transcribe_wav_with_keep_words(
    wav_bytes: &[u8],
    language: &str,
    prompt: &str,
    cwd: &str,
    keep_words: &[&str],
) -> Result<String, String> {
    if wav_bytes.is_empty() {
        return Err("Audio buffer is empty.".into());
    }
    match stt_transcribe_wav_with_keep_words(wav_bytes, language, prompt, cwd, keep_words) {
        Ok(text) => Ok(text),
        Err(e) => {
            crate::app::app_log_line(
                "voice.stt.err",
                &format!("inmem_failed lang={language} bytes={} err={e}", wav_bytes.len()),
            );
            Err(e)
        }
    }
}

/// Backward-compatible wrapper around `transcribe_wav_with_keep_words` with empty `keep_words`.
pub fn transcribe_wav_with_fallback(
    wav_bytes: &[u8],
    language: &str,
    prompt: &str,
    cwd: &str,
) -> Result<String, String> {
    transcribe_wav_with_keep_words(wav_bytes, language, prompt, cwd, &[])
}

pub fn stt_status() -> Result<Value, String> {
    let client = client_with_timeout(3_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::voice::stt_status(), tok.as_deref())
}

pub fn tts_status() -> Result<Value, String> {
    let client = client_with_timeout(3_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::voice::tts_status(), tok.as_deref())
}

pub fn tts_list_voices() -> Result<Value, String> {
    let client = client_with_timeout(3_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::voice::tts_voices(), tok.as_deref())
}

/// Sends WAV audio bytes to `inmem`'s local STT endpoint (`POST /v1/memory/stt/transcribe`)
/// with a 60s timeout (first call may cold-load Whisper), `keep_words`, and owner auth headers.
pub fn stt_transcribe_wav_with_keep_words(
    wav_bytes: &[u8],
    language: &str,
    prompt: &str,
    cwd: &str,
    keep_words: &[&str],
) -> Result<String, String> {
    if wav_bytes.is_empty() {
        return Err("Audio buffer is empty.".into());
    }
    let client = client_with_timeout(crate::DEFAULT_STT_TIMEOUT_MS);
    let url = engine_api::voice::stt_transcribe(language, prompt, cwd, keep_words);
    let tok = read_owner_token();
    let mut req = client.post(&url).header("Content-Type", "audio/wav");
    if let Some(ref t) = tok {
        req = req.header("Authorization", &format!("Bearer {t}"));
    }
    if let Some(okey) = read_owner_app_key() {
        req = req.header(crate::HEADER_OWNER_APP_KEY, &okey);
    }
    let mut resp = req.send(wav_bytes).map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    if status >= 400 {
        let detail = resp.body_mut().read_to_string().unwrap_or_default();
        let snippet: String = detail.trim().chars().take(180).collect();
        return Err(if snippet.is_empty() {
            format!("STT HTTP {status}")
        } else {
            format!("STT HTTP {status}: {snippet}")
        });
    }
    let v = resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())?;
    Ok(v.get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string())
}

/// Backward-compatible wrapper around `stt_transcribe_wav_with_keep_words` with empty `keep_words`.
pub fn stt_transcribe_wav(
    wav_bytes: &[u8],
    language: &str,
    prompt: &str,
    cwd: &str,
) -> Result<String, String> {
    stt_transcribe_wav_with_keep_words(wav_bytes, language, prompt, cwd, &[])
}

/// Speaking pace matching `engineSpeech.ts`: short utterances (<= 4 words) are spoken slightly slower (`0.9`).
pub fn tts_speed_for_text(text: &str) -> f32 {
    let words = text.split_whitespace().count();
    if words > 0 && words <= SHORT_LINE_WORDS {
        SHORT_LINE_SPEED
    } else {
        1.0
    }
}

/// Synthesizes speech audio bytes via `inmem`'s local TTS endpoint (`POST /v1/memory/tts/speak`).
pub fn tts_speak_bytes(text: &str, voice: Option<&str>) -> Result<Vec<u8>, String> {
    let clean = expand_contractions_for_speech(text.trim());
    if clean.is_empty() {
        return Err("Cannot synthesize empty text.".into());
    }
    let client = client_with_timeout(crate::DEFAULT_TTS_TIMEOUT_MS);
    let url = engine_api::voice::tts_speak();
    let tok = read_owner_token();
    let chosen_voice = voice
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_ENGINE_VOICE);
    let speed = tts_speed_for_text(&clean);
    let body = json!({
        "text": clean,
        "voice": chosen_voice,
        "speed": speed,
    });
    let mut req = client.post(&url);
    if let Some(ref t) = tok {
        req = req.header("Authorization", &format!("Bearer {t}"));
    }
    if let Some(okey) = read_owner_app_key() {
        req = req.header(crate::HEADER_OWNER_APP_KEY, &okey);
    }
    let mut resp = req.send_json(body).map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    if status >= 400 {
        let detail = resp.body_mut().read_to_string().unwrap_or_default();
        let snippet: String = detail.trim().chars().take(180).collect();
        return Err(if snippet.is_empty() {
            format!("TTS HTTP {status}")
        } else {
            format!("TTS HTTP {status}: {snippet}")
        });
    }
    let mut bytes = Vec::new();
    resp.body_mut()
        .as_reader()
        .take(16 * 1024 * 1024)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}

/// Plays a local WAV file directly through Watchman's pure-Rust `cpal` audio output stream.
pub fn play_wav_file(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        return Err("Audio file does not exist.".into());
    }
    let bytes = std::fs::read(path).map_err(|e| format!("Failed reading WAV file: {e}"))?;
    play_wav_bytes_via_cpal(&bytes)
}

/// Deterministic wake-word matcher (`rustpotter_wake.rs` text trigger helper).
pub fn matches_wake_phrase(transcript: &str, wake_words: &[&str]) -> bool {
    extract_wake_remainder(transcript, wake_words).is_some()
}

/// Matches any configured wake phrase case/punctuation-insensitively on word boundaries,
/// returning `Some((matched_phrase, remainder_after_wake))`.
pub fn extract_wake_remainder(transcript: &str, wake_words: &[&str]) -> Option<(String, String)> {
    let norm: String = transcript
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c.is_whitespace() {
                c
            } else {
                ' '
            }
        })
        .collect();
    let collapsed = norm.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    let mut sorted: Vec<String> = wake_words
        .iter()
        .map(|w| {
            w.to_ascii_lowercase()
                .chars()
                .map(|c| {
                    if c.is_alphanumeric() || c.is_whitespace() {
                        c
                    } else {
                        ' '
                    }
                })
                .collect::<String>()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|w| !w.is_empty())
        .collect();
    // Prefer longer multi-word aliases first ("hey uma" before "uma")
    sorted.sort_by_key(|a| std::cmp::Reverse(a.len()));
    let padded = format!(" {collapsed} ");
    for wl in sorted {
        let needle = format!(" {wl} ");
        if let Some(pos) = padded.find(&needle) {
            let after_start = pos + needle.len();
            let rem = padded
                .get(after_start..)
                .unwrap_or("")
                .trim()
                .to_string();
            return Some((wl, rem));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_pcm16_wav(samples: &[i16], rate: u32, ch: u16, extra_junk: bool) -> Vec<u8> {
        let data_bytes = (samples.len() * 2) as u32;
        let junk_len: u32 = if extra_junk { 12 } else { 0 };
        let riff_size = 36 + data_bytes + junk_len;
        let mut b = Vec::new();
        b.extend_from_slice(b"RIFF");
        b.extend_from_slice(&riff_size.to_le_bytes());
        b.extend_from_slice(b"WAVE");
        b.extend_from_slice(b"fmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&ch.to_le_bytes());
        b.extend_from_slice(&rate.to_le_bytes());
        b.extend_from_slice(&(rate * u32::from(ch) * 2).to_le_bytes());
        b.extend_from_slice(&(ch * 2).to_le_bytes());
        b.extend_from_slice(&16u16.to_le_bytes());
        if extra_junk {
            b.extend_from_slice(b"JUNK");
            b.extend_from_slice(&4u32.to_le_bytes());
            b.extend_from_slice(&[0u8; 4]);
        }
        b.extend_from_slice(b"data");
        b.extend_from_slice(&data_bytes.to_le_bytes());
        for &s in samples {
            b.extend_from_slice(&s.to_le_bytes());
        }
        b
    }

    fn make_f32_wav(samples: &[f32], rate: u32, ch: u16) -> Vec<u8> {
        let data_bytes = (samples.len() * 4) as u32;
        let riff_size = 36 + data_bytes;
        let mut b = Vec::new();
        b.extend_from_slice(b"RIFF");
        b.extend_from_slice(&riff_size.to_le_bytes());
        b.extend_from_slice(b"WAVE");
        b.extend_from_slice(b"fmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&3u16.to_le_bytes());
        b.extend_from_slice(&ch.to_le_bytes());
        b.extend_from_slice(&rate.to_le_bytes());
        b.extend_from_slice(&(rate * u32::from(ch) * 4).to_le_bytes());
        b.extend_from_slice(&(ch * 4).to_le_bytes());
        b.extend_from_slice(&32u16.to_le_bytes());
        b.extend_from_slice(b"data");
        b.extend_from_slice(&data_bytes.to_le_bytes());
        for &s in samples {
            b.extend_from_slice(&s.to_le_bytes());
        }
        b
    }

    #[test]
    fn matches_wake_words_case_and_punctuation_insensitively() {
        assert!(matches_wake_phrase(
            "Hey, Uma! Open settings.",
            &["hey uma", "watchman"]
        ));
        assert!(!matches_wake_phrase(
            "hello world",
            &["hey uma", "watchman"]
        ));
        assert!(!matches_wake_phrase("human being", &["uma"]));
        let (matched, rem) =
            extract_wake_remainder("Hey, Uma! Check my inbox.", &["uma", "hey uma"]).unwrap();
        assert_eq!(matched, "hey uma");
        assert_eq!(rem, "check my inbox");
    }

    #[test]
    fn parses_pcm16_and_float32_wav_with_extra_chunks_and_resamples() {
        let wav16 = make_pcm16_wav(&[0, 16384, -16384, 32767], 24_000, 1, true);
        let (s16, rate16, ch16) = parse_wav_to_f32(&wav16).expect("parse pcm16");
        assert_eq!(rate16, 24_000);
        assert_eq!(ch16, 1);
        assert_eq!(s16.len(), 4);
        assert!((s16[1] - 0.5).abs() < 0.001);

        let wav32 = make_f32_wav(&[0.25, -0.25, 0.5, -0.5], 48_000, 2);
        let (s32, rate32, ch32) = parse_wav_to_f32(&wav32).expect("parse f32");
        assert_eq!(rate32, 48_000);
        assert_eq!(ch32, 2);
        assert_eq!(s32.len(), 4);

        let resampled = resample_interleaved_f32(&s16, 24_000, 1, 48_000, 2);
        assert_eq!(resampled.len(), 16);
    }

    #[test]
    fn slows_short_utterances_for_clarity() {
        assert!((tts_speed_for_text("Okay, sending now.") - 0.9).abs() < f32::EPSILON);
        assert!((tts_speed_for_text("One two three four") - 0.9).abs() < f32::EPSILON);
        assert!((tts_speed_for_text("One two three four five") - 1.0).abs() < f32::EPSILON);
    }

    #[test]
    fn splits_speech_sentences_preserving_decimals_and_order() {
        let parts = split_speech_sentences(
            "Build passed in 3.14 seconds! Should I deploy now? All tests are green.",
        );
        assert_eq!(
            parts,
            vec![
                "Build passed in 3.14 seconds!",
                "Should I deploy now?",
                "All tests are green.",
            ]
        );
        set_tts_output_level(0.42);
        assert!((tts_output_level() - 0.42).abs() < 0.001);
        set_tts_output_level(0.0);
        assert_eq!(tts_output_level(), 0.0);
    }

    #[test]
    #[ignore]
    fn live_tts_cpal_playback() {
        let wav = tts_speak_bytes("Watchman voice is live.", Some("af_heart"))
            .expect("inmem tts_speak_bytes");
        assert!(wav.len() > 1000, "expected real WAV bytes, got {}", wav.len());
        let (samples, rate, ch) = parse_wav_to_f32(&wav).expect("parse_wav_to_f32");
        eprintln!(
            "[live_tts_cpal_playback] wav={} bytes, samples={}, rate={}, ch={}",
            wav.len(),
            samples.len(),
            rate,
            ch
        );
        play_wav_bytes_via_cpal(&wav).expect("play_wav_bytes_via_cpal");
    }
}
