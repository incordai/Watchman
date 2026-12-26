//! Exact 1:1 pure-Rust port of:
//! - `D:\Projects\watchman\src\features\voice\model\voiceCommands.ts` (all 12 commands)
//! - `D:\Projects\watchman\src\features\voice\model\personalPhrases.ts` (local persistence)
//! - `D:\Projects\watchman\src\features\voice\model\voiceTeach.ts` (3-take judge & approve/deny confirm)
//! - `D:\Projects\watchman\src\features\voice\model\rustpotterCatalog.ts` (Wake, Activity & Incu presets)

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::providers::watchman_data_dir;

pub const TEACH_TAKES: usize = 3;
pub const MAX_PERSONAL_PHRASES: usize = 6;
const MAX_WORDS: usize = 4;
const MIN_LETTERS: usize = 3;

#[derive(Clone, Copy, Debug)]
pub struct VoiceCommandDef {
    pub id: &'static str,
    pub say: &'static str,
    pub does: &'static str,
    pub phrases: &'static [&'static str],
    pub confirmed_only: bool,
}

/// All 12 exact Watchman voice commands from `voiceCommands.ts`, in exact popup order.
pub const VOICE_COMMAND_DEFS: &[VoiceCommandDef] = &[
    VoiceCommandDef {
        id: "stop",
        say: "stop",
        does: "Keeps listening but writes nothing. A red circle shows on the mic.",
        phrases: &["stop", "stop listening", "mute", "mic off", "pause", "hold on"],
        confirmed_only: false,
    },
    VoiceCommandDef {
        id: "start",
        say: "start",
        does: "Back to normal after stop.",
        phrases: &["start", "turn on", "start listening", "unmute", "mic on", "resume", "listen"],
        confirmed_only: false,
    },
    VoiceCommandDef {
        id: "quiet",
        say: "quiet",
        does: "Stops it talking.",
        phrases: &[
            "quiet",
            "be quiet",
            "stop talking",
            "shut up",
            "silence",
            "hush",
            "enough",
            "stop speaking",
            "stop dancing",
            "stop dance",
            "stop music",
            "end dance",
        ],
        confirmed_only: false,
    },
    VoiceCommandDef {
        id: "sleep",
        say: "sleep",
        does: "The character walks away, and the mic stays on.",
        phrases: &["sleep", "go to sleep", "hide", "hide yourself", "sleep now", "go away"],
        confirmed_only: false,
    },
    VoiceCommandDef {
        id: "wake",
        say: "wake",
        does: "Brings the character back.",
        phrases: &["wake", "wake up", "show", "show yourself", "come back", "come here", "appear"],
        confirmed_only: false,
    },
    VoiceCommandDef {
        id: "chat",
        say: "by the way",
        does: "Switches to /btw side thread (or say \"by the way …\" before any question).",
        phrases: &["by the way", "btw", "chat mode", "personal mode", "talk mode", "side chat"],
        confirmed_only: false,
    },
    VoiceCommandDef {
        id: "work",
        say: "work mode",
        does: "Your words go to the agent again.",
        phrases: &["work mode", "back to work", "code mode", "coding mode"],
        confirmed_only: false,
    },
    VoiceCommandDef {
        id: "dance",
        say: "dance entertainment",
        does: "Starts dancing with music (say \"stop\" to finish).",
        phrases: &[
            "dance entertainment",
            "start dance entertainment",
            "dance mode",
            "start dancing",
            "lets dance",
            "let's dance",
            "dance for me",
            "dance",
        ],
        confirmed_only: false,
    },
    VoiceCommandDef {
        id: "approve",
        say: "approve",
        does: "Allows what the agent is asking approval for.",
        phrases: &["approve", "approve it", "allow", "allow it"],
        confirmed_only: true,
    },
    VoiceCommandDef {
        id: "deny",
        say: "deny",
        does: "Refuses it.",
        phrases: &["deny", "deny it", "reject", "reject it", "dismiss", "dont allow", "do not allow"],
        confirmed_only: true,
    },
    VoiceCommandDef {
        id: "bye",
        say: "bye",
        does: "The character walks off and the mic closes. Tap the mic to come back.",
        phrases: &["bye", "bye bye", "goodbye", "good bye", "bye for now", "see you", "see you later"],
        confirmed_only: false,
    },
    VoiceCommandDef {
        id: "end",
        say: "turn off",
        does: "Closes voice mode.",
        phrases: &["turn off", "end voice mode", "turn off voice mode", "voice off", "exit voice", "close voice"],
        confirmed_only: false,
    },
];

pub fn voice_command_def(id: &str) -> Option<&'static VoiceCommandDef> {
    VOICE_COMMAND_DEFS.iter().find(|c| c.id == id)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersonalPhraseEntry {
    pub phrase: String,
    #[serde(default)]
    pub confirmed: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredCommandPhrases {
    #[serde(default)]
    pub phrases: Vec<PersonalPhraseEntry>,
    #[serde(default)]
    pub checked: bool,
}

pub type PersonalPhrasesStore = BTreeMap<String, StoredCommandPhrases>;

fn personal_phrases_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("voice-personal-phrases.json"))
}

pub fn normalise_voice_phrase(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_space = true;
    for ch in text.chars() {
        if matches!(ch, '\'' | '’') {
            continue;
        }
        if matches!(ch, '.' | ',' | '!' | '?' | ';' | ':' | '"' | '“' | '”' | '(' | ')' | '-')
            || ch.is_whitespace()
        {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        }
    }
    out.trim().to_string()
}

pub fn load_personal_phrases_store() -> PersonalPhrasesStore {
    let Some(path) = personal_phrases_path() else {
        return BTreeMap::new();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return BTreeMap::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_personal_phrases_store(store: &PersonalPhrasesStore) -> Result<(), String> {
    let Some(path) = personal_phrases_path() else {
        return Err("Watchman data directory unavailable".into());
    };
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| e.to_string())
}

pub fn add_personal_voice_phrase(
    store: &mut PersonalPhrasesStore,
    command: &str,
    phrase: &str,
    confirmed: bool,
) -> bool {
    let norm = normalise_voice_phrase(phrase);
    if norm.is_empty() {
        return false;
    }
    let Some(def) = voice_command_def(command) else {
        return false;
    };
    if def.confirmed_only && !confirmed {
        return false;
    }
    let entry = store.entry(command.to_string()).or_default();
    if entry.phrases.len() >= MAX_PERSONAL_PHRASES
        || entry.phrases.iter().any(|p| p.phrase == norm)
    {
        return false;
    }
    entry.phrases.push(PersonalPhraseEntry {
        phrase: norm,
        confirmed: def.confirmed_only && confirmed,
    });
    save_personal_phrases_store(store).is_ok()
}

pub fn mark_voice_command_checked(store: &mut PersonalPhrasesStore, command: &str) {
    let entry = store.entry(command.to_string()).or_default();
    entry.checked = true;
    let _ = save_personal_phrases_store(store);
}

pub fn clear_personal_voice_phrases(store: &mut PersonalPhrasesStore, command: Option<&str>) {
    match command {
        Some(cmd) => {
            store.remove(cmd);
        }
        None => store.clear(),
    }
    let _ = save_personal_phrases_store(store);
}

const SEND_PHRASES: &[&str] = &["send", "send it", "go", "go ahead", "submit"];

const NOISE_PHRASES: &[&str] = &[
    "thanks for watching",
    "thank you for watching",
    "thank you very much",
    "subtitles by",
    "see you next time",
];

const COMMON_WORDS: &[&str] = &[
    "the", "a", "an", "and", "or", "but", "so", "if", "of", "to", "in", "on", "at", "for", "with",
    "by", "from", "as", "is", "are", "was", "were", "be", "been", "am", "it", "its", "this",
    "that", "these", "those", "i", "me", "my", "we", "us", "our", "you", "your", "he", "him",
    "his", "she", "her", "they", "them", "their", "what", "when", "where", "which", "who", "whom",
    "how", "why", "yes", "yeah", "yep", "yup", "no", "nope", "not", "ok", "okay", "alright", "all",
    "right", "sure", "fine", "good", "great", "cool", "nice", "well", "now", "then", "there",
    "here", "just", "like", "um", "uh", "er", "hmm", "mm", "mmm", "oh", "ah", "huh", "hey", "hi",
    "hello", "please", "thanks", "thank", "sorry", "again", "more", "one", "two", "do", "did",
    "does", "done", "can", "could", "would", "should", "will", "shall", "may", "might", "have",
    "has", "had", "get", "got", "let", "lets", "go", "going", "know", "see", "look", "want",
    "need", "think", "say", "said", "tell", "ask", "dont", "cant", "wont",
];

fn is_too_common(phrase: &str) -> bool {
    if NOISE_PHRASES.contains(&phrase) {
        return true;
    }
    phrase
        .split_whitespace()
        .all(|w| COMMON_WORDS.contains(&w))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TeachTakeStatus {
    Waiting,
    Retry,
    Confirm,
    Good,
    Saved,
    Declined,
    Skipped,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TeachTake {
    pub status: TeachTakeStatus,
    pub message: String,
    pub heard: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TeachSessionState {
    pub command: String,
    pub takes: Vec<TeachTake>,
}

impl TeachSessionState {
    pub fn start(command: &str) -> Self {
        Self {
            command: command.to_string(),
            takes: (0..TEACH_TAKES)
                .map(|_| TeachTake {
                    status: TeachTakeStatus::Waiting,
                    message: String::new(),
                    heard: String::new(),
                })
                .collect(),
        }
    }

    pub fn awaiting_confirm(&self) -> Option<usize> {
        self.takes
            .iter()
            .position(|t| t.status == TeachTakeStatus::Confirm)
    }

    pub fn active_take(&self) -> Option<usize> {
        if self.awaiting_confirm().is_some() {
            return None;
        }
        self.takes
            .iter()
            .position(|t| matches!(t.status, TeachTakeStatus::Waiting | TeachTakeStatus::Retry))
    }

    pub fn is_finished(&self) -> bool {
        self.active_take().is_none() && self.awaiting_confirm().is_none()
    }

    pub fn good_takes(&self) -> usize {
        self.takes
            .iter()
            .filter(|t| matches!(t.status, TeachTakeStatus::Good | TeachTakeStatus::Saved))
            .count()
    }

    pub fn skip_active(&mut self) {
        if let Some(i) = self.active_take().or_else(|| self.awaiting_confirm()) {
            self.takes[i] = TeachTake {
                status: TeachTakeStatus::Skipped,
                message: "Skipped.".into(),
                heard: String::new(),
            };
        }
    }

    pub fn redo_take(&mut self, idx: usize) {
        if let Some(t) = self.takes.get_mut(idx) {
            *t = TeachTake {
                status: TeachTakeStatus::Waiting,
                message: String::new(),
                heard: String::new(),
            };
        }
    }

    /// Evaluates one heard transcript against `voiceTeach.ts` rules and optionally returns a phrase to save.
    pub fn hear(&mut self, raw_text: &str, store: &PersonalPhrasesStore) -> Option<String> {
        let idx = self.active_take()?;
        let trimmed = raw_text.trim();
        let heard = if trimmed.starts_with('[') && trimmed.ends_with(']') {
            String::new()
        } else {
            normalise_voice_phrase(trimmed)
        };
        if heard.is_empty() {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Retry,
                message: "Nothing came through. Try again, a little closer to the microphone.".into(),
                heard: String::new(),
            };
            return None;
        }
        let def = voice_command_def(&self.command)?;
        if def.phrases.iter().any(|p| normalise_voice_phrase(p) == heard) {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Good,
                message: format!("Heard \"{heard}\". That already works."),
                heard,
            };
            return None;
        }
        if store
            .get(&self.command)
            .is_some_and(|s| s.phrases.iter().any(|p| p.phrase == heard))
        {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Good,
                message: format!("Heard \"{heard}\". You taught that already."),
                heard,
            };
            return None;
        }
        for other in VOICE_COMMAND_DEFS {
            if other.id != self.command
                && other.phrases.iter().any(|p| normalise_voice_phrase(p) == heard)
            {
                self.takes[idx] = TeachTake {
                    status: TeachTakeStatus::Retry,
                    message: format!(
                        "Heard \"{heard}\", which is already a phrase for {}. Say a different word for {}.",
                        other.id, self.command
                    ),
                    heard,
                };
                return None;
            }
        }
        for (other_cmd, entries) in store {
            if other_cmd != &self.command && entries.phrases.iter().any(|p| p.phrase == heard) {
                self.takes[idx] = TeachTake {
                    status: TeachTakeStatus::Retry,
                    message: format!(
                        "Heard \"{heard}\", which is already your phrase for {other_cmd}. Say a different word for {}.",
                        self.command
                    ),
                    heard,
                };
                return None;
            }
        }
        if SEND_PHRASES.contains(&heard.as_str()) {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Retry,
                message: format!(
                    "Heard \"{heard}\", which sends your message. Say a different word for {}.",
                    self.command
                ),
                heard,
            };
            return None;
        }
        if is_too_common(&heard) {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Retry,
                message: format!(
                    "Heard \"{heard}\", which is too common in ordinary speech to be a command. Say a different word."
                ),
                heard,
            };
            return None;
        }
        let word_count = heard.split_whitespace().count();
        let letter_count = heard.chars().filter(|c| c.is_alphabetic()).count();
        if word_count > MAX_WORDS || letter_count < MIN_LETTERS {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Retry,
                message: format!(
                    "Heard \"{heard}\". A command is a short phrase of one to {MAX_WORDS} words, so say it alone."
                ),
                heard,
            };
            return None;
        }
        if store
            .get(&self.command)
            .is_some_and(|s| s.phrases.len() >= MAX_PERSONAL_PHRASES)
        {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Retry,
                message: format!(
                    "Heard \"{heard}\", but {} already has {MAX_PERSONAL_PHRASES} of your phrases. Clear them to teach new ones.",
                    self.command
                ),
                heard,
            };
            return None;
        }
        if def.confirmed_only {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Confirm,
                message: format!("Heard \"{heard}\". Confirm below to let it mean {}.", self.command),
                heard,
            };
            None
        } else {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Saved,
                message: format!("Heard \"{heard}\". Saved as a way to say {}.", self.command),
                heard: heard.clone(),
            };
            Some(heard)
        }
    }

    pub fn answer_confirm(&mut self, yes: bool) -> Option<String> {
        let idx = self.awaiting_confirm()?;
        let heard = self.takes[idx].heard.clone();
        if !yes {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Declined,
                message: format!("Not kept: \"{heard}\" will not mean {}.", self.command),
                heard,
            };
            None
        } else {
            self.takes[idx] = TeachTake {
                status: TeachTakeStatus::Saved,
                message: format!("Kept \"{heard}\" as a way to say {}.", self.command),
                heard: heard.clone(),
            };
            Some(heard)
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// RUSTPOTTER PRESET CATALOG (`rustpotterCatalog.ts` — 1:1 exact presets!)
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, PartialEq)]
pub struct RustpotterPreset {
    pub id: String,
    pub label: String,
    pub phrase: String,
    pub category: String,
    pub hint: String,
    pub threshold: Option<f32>,
}

pub fn wake_word_preset(assistant_name: &str) -> RustpotterPreset {
    let clean = assistant_name.trim();
    let name = if clean.is_empty() { "Uma" } else { clean };
    let phrase = format!("Hey {name}");
    RustpotterPreset {
        id: "wake-primary".into(),
        label: phrase.clone(),
        phrase,
        category: "wake".into(),
        hint: "Wakes Watchman from standby with 0% idle STT".into(),
        threshold: None,
    }
}

/// All 14 exact Watchman Activity Word presets (`getWatchmanActivityPresets()`).
pub fn watchman_activity_presets() -> Vec<RustpotterPreset> {
    const ITEMS: &[(&str, &str, &str, &str, Option<f32>)] = &[
        ("cmd-stop", "Stop listening", "stop", "Pauses dictation & instant barge-in", None),
        ("cmd-start", "Start listening", "start", "Resumes hands-free after stop", None),
        ("cmd-quiet", "Be quiet", "be quiet", "Stops voice playback immediately", None),
        ("cmd-sleep", "Go to sleep", "go to sleep", "Hides character while mic stays ready", None),
        ("cmd-wake", "Wake up", "wake up", "Brings character back from sleep", None),
        ("cmd-chat", "By the way / Chat mode", "by the way", "Routes voice to the /btw side thread while agent keeps working", None),
        ("cmd-work", "Work mode", "work mode", "Routes voice back to coding agent", None),
        ("cmd-dance", "Dance mode", "dance", "Starts dance entertainment", None),
        ("cmd-approve", "Approve", "approve", "Approves active permission popup (strict threshold)", Some(0.62)),
        ("cmd-deny", "Deny", "deny", "Refuses active permission popup (strict threshold)", Some(0.62)),
        ("cmd-bye", "Bye bye", "bye bye", "Ends hands-free and says goodbye", None),
        ("cmd-end", "Turn off voice", "turn off", "Closes voice mode", None),
        ("cmd-btw-short", "BTW", "btw", "Short trigger to switch voice to the /btw side thread", None),
        ("cmd-send-it", "Send it", "send it", "Sends the dictated chat message immediately", None),
    ];
    ITEMS
        .iter()
        .map(|(id, label, phrase, hint, threshold)| RustpotterPreset {
            id: (*id).into(),
            label: (*label).into(),
            phrase: (*phrase).into(),
            category: "voice_cmd".into(),
            hint: (*hint).into(),
            threshold: *threshold,
        })
        .collect()
}

/// All 28 exact Incu Desktop & Web Shortcut presets (`INCU_SHORTCUT_PRESETS`).
pub fn incu_shortcut_presets() -> Vec<RustpotterPreset> {
    const ITEMS: &[(&str, &str, &str, &str)] = &[
        ("incu-open-chrome", "Open Chrome", "open chrome", "Launches Google Chrome"),
        ("incu-close-chrome", "Close Chrome", "close chrome", "Quits Google Chrome cleanly via incu.quit_app"),
        ("incu-close-chrome-window", "Close Chrome window", "close chrome window", "Closes front Chrome window via incu.close_window"),
        ("incu-open-watchman-browser", "Open Watchman browser", "open watchman browser", "Opens built-in Watchman Browser"),
        ("incu-open-safari", "Open Safari", "open safari", "Launches Safari"),
        ("incu-open-brave", "Open Brave", "open brave", "Launches Brave Browser"),
        ("incu-open-notes", "Open Notes", "open notes", "Launches Notes app"),
        ("incu-open-finder", "Open Finder", "open finder", "Opens Finder / File Explorer"),
        ("incu-open-x", "Open X.com", "open x.com", "Opens X (Twitter) reliably without STT mishears"),
        ("incu-open-youtube", "Open YouTube", "open youtube", "Opens YouTube"),
        ("incu-open-gmail", "Open Gmail", "open gmail", "Opens Gmail"),
        ("incu-open-linkedin", "Open LinkedIn", "open linkedin", "Opens LinkedIn"),
        ("incu-open-instagram", "Open Instagram", "open instagram", "Opens Instagram"),
        ("incu-open-whatsapp", "Open WhatsApp", "open whatsapp", "Opens WhatsApp Web"),
        ("incu-scroll-down", "Scroll down", "scroll down", "Instant scroll down"),
        ("incu-scroll-up", "Scroll up", "scroll up", "Instant scroll up"),
        ("incu-page-down", "Page down", "page down", "Scroll one full page down"),
        ("incu-page-up", "Page up", "page up", "Scroll one full page up"),
        ("incu-next-tab", "Next tab", "next tab", "Switches to next browser tab"),
        ("incu-prev-tab", "Previous tab", "previous tab", "Switches to previous browser tab"),
        ("incu-pause-video", "Pause video", "pause video", "Pauses active video player"),
        ("incu-resume-video", "Resume video", "resume video", "Resumes active video player"),
        ("incu-play-first", "Play first video", "play first video", "Plays 1st video result"),
        ("incu-play-second", "Play second video", "play second video", "Plays 2nd video result"),
        ("incu-check-comments", "Check comments", "check comments", "Reads top comments on current video/post"),
        ("incu-undo", "Undo", "undo", "Reverts last desktop action"),
        ("incu-close-window", "Close window", "close window", "Closes the active window"),
        ("incu-stop-cu", "Stop computer use", "stop computer use", "Instant desktop kill switch"),
        ("incu-organize-downloads", "Organize Downloads", "organize downloads", "Snapshots & sorts Downloads folder"),
    ];
    ITEMS
        .iter()
        .map(|(id, label, phrase, hint)| RustpotterPreset {
            id: (*id).into(),
            label: (*label).into(),
            phrase: (*phrase).into(),
            category: "incu_shortcut".into(),
            hint: (*hint).into(),
            threshold: None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_teach_gates_approve_and_rejects_common_and_clashes() {
        let store = PersonalPhrasesStore::new();
        let mut s = TeachSessionState::start("approve");
        // Common word rejected
        assert_eq!(s.hear("okay", &store), None);
        assert_eq!(s.takes[0].status, TeachTakeStatus::Retry);
        // Clash with another command rejected
        assert_eq!(s.hear("go to sleep", &store), None);
        assert_eq!(s.takes[0].status, TeachTakeStatus::Retry);
        // Valid new phrase for approve requires explicit confirm
        assert_eq!(s.hear("greenlight now", &store), None);
        assert_eq!(s.takes[0].status, TeachTakeStatus::Confirm);
        assert_eq!(s.answer_confirm(true).as_deref(), Some("greenlight now"));
        assert_eq!(s.takes[0].status, TeachTakeStatus::Saved);
    }

    #[test]
    fn catalogs_have_all_activity_and_incu_presets() {
        assert_eq!(VOICE_COMMAND_DEFS.len(), 12);
        assert_eq!(watchman_activity_presets().len(), 14);
        assert_eq!(incu_shortcut_presets().len(), 29);
    }
}
