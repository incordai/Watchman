//! Watchman's window waits for its memory (the owner, 2026-10-23).
//!
//! The engine is started on its own thread (`host.rs` ensure, from `init`) and
//! the window used to open at once beside it: after a reboot the engine takes
//! 10-15 s to load its models, so the app was up with no memory behind it. The
//! main window now starts hidden (`tauri.conf.json` windows[main].visible =
//! false) and is shown the moment the engine answers its health check, the
//! signal `host.rs` already counts as started; an engine already running
//! answers at once, so the usual launch is not slowed. Never longer than the
//! engine's own start limit (`timeouts.start_secs`): past it the window opens
//! anyway and the status says memory did not start. A build that ships no
//! engine shows the window at once. Called by `memory_engine::init`.

use std::time::{Duration, Instant};

/// Asks `ready` every `every` until it says yes or `limit` has passed; whether it did.
pub(crate) fn wait_until(mut ready: impl FnMut() -> bool, limit: Duration, every: Duration, sleep: impl Fn(Duration)) -> bool {
    let start = Instant::now();
    loop {
        if ready() {
            return true;
        }
        if start.elapsed() >= limit {
            return false;
        }
        sleep(every.min(limit.saturating_sub(start.elapsed())).max(Duration::from_millis(1)));
    }
}

/// Shows the main window once `ready` answers or `limit` passes, on its own
/// thread; `on_timeout` is told when memory never answered.
pub(crate) fn show_when_ready(
    app: tauri::AppHandle,
    ready: impl FnMut() -> bool + Send + 'static,
    limit: Duration,
    every: Duration,
    on_timeout: impl FnOnce(&tauri::AppHandle) + Send + 'static,
) {
    use tauri::Manager;
    std::thread::spawn(move || {
        if !wait_until(ready, limit, every, std::thread::sleep) {
            on_timeout(&app);
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn an_engine_already_up_opens_the_window_at_once() {
        let asked = Cell::new(0);
        let slept = Cell::new(Duration::ZERO);
        let ok = wait_until(
            || {
                asked.set(asked.get() + 1);
                true
            },
            Duration::from_secs(60),
            Duration::from_millis(500),
            |d| slept.set(slept.get() + d),
        );
        assert!(ok);
        assert_eq!((asked.get(), slept.get()), (1, Duration::ZERO), "no wait when memory already answers");
    }

    #[test]
    fn the_window_waits_for_the_engine_to_answer() {
        let asked = Cell::new(0);
        let ok = wait_until(
            || {
                asked.set(asked.get() + 1);
                asked.get() >= 4
            },
            Duration::from_secs(60),
            Duration::from_millis(1),
            std::thread::sleep,
        );
        assert!(ok);
        assert_eq!(asked.get(), 4, "shown on the first answer, not before");
    }

    #[test]
    fn an_engine_that_never_answers_does_not_keep_the_window_shut() {
        let started = Instant::now();
        let ok = wait_until(|| false, Duration::from_millis(60), Duration::from_millis(10), std::thread::sleep);
        assert!(!ok, "memory never answered");
        assert!(started.elapsed() < Duration::from_secs(2), "bounded by the limit: {:?}", started.elapsed());
    }
}
