//! Workspace notes, pet preferences, and voice character catalog (`src-tauri/src/workspace/` port).

#![deny(unsafe_code)]

pub mod appearance;
pub mod keybindings;
pub mod notes;
pub mod pets;
pub mod prefs;

pub use appearance::*;
pub use keybindings::*;
pub use notes::*;
pub use pets::*;
pub use prefs::*;
