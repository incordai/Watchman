//! Pet & voice character metadata catalogs (`workspace/pets.rs` & `workspace/voice_characters.rs`).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceCharacterSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub role: &'static str,
}

pub const VOICE_CHARACTERS: [VoiceCharacterSpec; 3] = [
    VoiceCharacterSpec {
        id: "uma",
        label: "Uma",
        role: "Personal assistant & voice operator",
    },
    VoiceCharacterSpec {
        id: "atlas",
        label: "Atlas",
        role: "Systems & coding companion",
    },
    VoiceCharacterSpec {
        id: "nova",
        label: "Nova",
        role: "Research & briefing voice",
    },
];
