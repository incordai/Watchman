//! Watchman AI Desktop entry point (replaces the old circular Air Menu overlay).
//! Delegates `standalone_view`, `on_key`, and `poll` cleanly to `shell::air_desktop`.

#![forbid(unsafe_code)]

use rune::{Cx, El, KeyEvent, Tx};

use crate::state::WatchmanState;

pub fn poll(s: &mut WatchmanState, now: f64, tx: &mut Tx) -> bool {
    super::air_desktop::poll(s, now, tx)
}

pub fn on_key(s: &mut WatchmanState, ev: &KeyEvent, tx: &mut Tx) -> bool {
    super::air_desktop::on_key(s, ev, tx)
}

pub fn standalone_view(s: &WatchmanState, cx: &mut Cx<WatchmanState>) -> El {
    super::air_desktop::standalone_view(s, cx)
}
