//! App host domain: rotating `watchman.log`, `crash-log.json`, install stamp, shutdown guard,
//! host env, cross-platform autostart, audio STT/TTS, clipboard, menu, notifications, os_hooks,
//! single-instance lock, reaper, tray, window screen-fit, and uninstall manifest.

#![deny(unsafe_code)]

pub mod app_log;
pub mod audio;
pub mod autostart;
pub mod crash_log;
pub mod host_env;
pub mod install_stamp;
pub mod menu;
pub mod mic;
pub mod notifications;
pub mod os_hooks;
pub mod pasteboard;
pub mod reaper;
pub mod rustpotter_wake;
pub mod shutdown_guard;
pub mod single_app;
pub mod sonora_audio;
pub mod spoken_reply;
pub mod tray;
pub mod voice_commands;
pub mod voice_help;
pub mod voice_teach;
pub mod window_ops;

pub use app_log::*;
pub use audio::*;
pub use autostart::*;
pub use crash_log::*;
pub use host_env::*;
pub use install_stamp::*;
pub use menu::*;
pub use mic::*;
pub use notifications::*;
pub use os_hooks::*;
pub use pasteboard::*;
pub use reaper::*;
pub use rustpotter_wake::*;
pub use shutdown_guard::*;
pub use single_app::*;
pub use sonora_audio::*;
pub use spoken_reply::*;
pub use tray::*;
pub use voice_commands::*;
pub use voice_help::*;
pub use voice_teach::*;
pub use window_ops::*;
