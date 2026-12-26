//! Project management domain: preferences, Git/files/worktrees, checkpoints, OS keychain secrets,
//! remote repo & places, quick composer, local dev sites, `.worktreeinclude` copy, and downloads.

#![deny(unsafe_code)]

pub mod backup;
pub mod checkpoint;
pub mod downloads;
pub mod prefs;
pub mod project_places;
pub mod project_sites;
pub mod quick_composer;
pub mod repo;
pub mod search;
pub mod secrets;
pub mod workspace;
pub mod worktree_setup;

pub use backup::*;
pub use checkpoint::*;
pub use downloads::*;
pub use prefs::*;
pub use project_places::*;
pub use project_sites::*;
pub use quick_composer::*;
pub use repo::*;
pub use search::*;
pub use secrets::*;
pub use workspace::*;
pub use worktree_setup::*;
