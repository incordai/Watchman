// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Asking before a shutdown stops running work.
//!
//! Windows: while agents or busy terminals run, a workspace window carries a
//! shutdown block reason and answers `WM_QUERYENDSESSION` with FALSE, so
//! Windows shows its own "Watchman is preventing shutdown" screen with that
//! reason and its "Shut down anyway" / "Cancel" buttons. With nothing running
//! there is no reason and no FALSE: an idle Watchman never holds a shutdown.
//!
//! Wired to: `install` from `lib.rs` setup; `changed` from every `HarnessHost`
//! and `PtyHost` change to what runs. The counts are theirs
//! (`HarnessHost::running_count`, `PtyHost::busy_count`); none are kept here.
//! "Shut down anyway" is not handled here: tao turns `WM_ENDSESSION` into
//! `RunEvent::Exit`, whose `reap_harness_children` stops every tree with the
//! in-process `windows::kill_tree`, spawning nothing.
//!
//! macOS: tao's application delegate does not implement
//! `applicationShouldTerminate:`, so a logout terminates without a question
//! Watchman could answer. Linux: a logind delay inhibitor would need a direct
//! D-Bus dependency. Both are no-ops until that changes.

/// What a shutdown would stop.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) struct Running {
    pub agents: usize,
    pub terminals: usize,
}

/// Whether a shutdown should wait for the owner's answer.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn blocks_shutdown(running: Running) -> bool {
    running.agents + running.terminals > 0
}

/// The reason Windows shows beside Watchman, in plain words; `None` when
/// nothing would be lost.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn block_reason(running: Running) -> Option<String> {
    if !blocks_shutdown(running) {
        return None;
    }
    let count = |n: usize, one: &str, many: &str| match n {
        0 => None,
        1 => Some(format!("1 {one}")),
        n => Some(format!("{n} {many}")),
    };
    let parts: Vec<String> = [
        count(running.agents, "agent", "agents"),
        count(running.terminals, "terminal", "terminals"),
    ]
    .into_iter()
    .flatten()
    .collect();
    let single = running.agents + running.terminals == 1;
    Some(format!(
        "{} {} still running. Shutting down will stop {}.",
        parts.join(" and "),
        if single { "is" } else { "are" },
        if single { "it" } else { "them" },
    ))
}

/// Start answering shutdowns for this app.
pub(crate) fn install(app: &tauri::AppHandle) {
    #[cfg(windows)]
    win::install(app);
    #[cfg(not(windows))]
    let _ = app;
}

/// What runs has changed: bring the block reason up to date. Call it with no
/// host lock held; on the main thread it runs at once.
pub(crate) fn changed() {
    #[cfg(windows)]
    win::changed();
}

#[cfg(windows)]
mod win {
    use super::{block_reason, Running};
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::OnceLock;
    use tauri::{AppHandle, Manager};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::Shutdown::{
        ShutdownBlockReasonCreate, ShutdownBlockReasonDestroy,
    };
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IsWindow, ENDSESSION_CLOSEAPP, WM_NCDESTROY, WM_QUERYENDSESSION,
    };

    static APP: OnceLock<AppHandle> = OnceLock::new();
    /// The window that answers for Watchman, 0 for none. Main thread only.
    static HOLDER: AtomicIsize = AtomicIsize::new(0);
    const SUBCLASS_ID: usize = 0x5753_4447;

    pub(super) fn install(app: &AppHandle) {
        let _ = APP.set(app.clone());
        changed();
    }

    pub(super) fn changed() {
        let Some(app) = APP.get() else {
            return;
        };
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || refresh(&handle));
    }

    fn running(app: &AppHandle) -> Running {
        Running {
            agents: app
                .try_state::<crate::harness::HarnessHost>()
                .map_or(0, |host| host.running_count()),
            terminals: app
                .try_state::<crate::pty::PtyHost>()
                .map_or(0, |host| host.busy_count()),
        }
    }

    /// Main thread only: the block reason belongs to the window's own thread.
    fn refresh(app: &AppHandle) {
        let next = holder_window(app);
        let prev = HOLDER.swap(next, Ordering::SeqCst);
        if prev != 0 && prev != next {
            release(prev as HWND);
        }
        if next == 0 {
            return;
        }
        let hwnd = next as HWND;
        if prev != next {
            unsafe { SetWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID, 0) };
        }
        set_reason(hwnd, block_reason(running(app)).as_deref());
    }

    /// A visible workspace window if there is one, else any workspace window.
    fn holder_window(app: &AppHandle) -> isize {
        let windows: Vec<(bool, isize)> = crate::window::workspace_windows(app)
            .iter()
            .filter_map(|window| {
                let hwnd = window.hwnd().ok()?.0 as isize;
                (unsafe { IsWindow(hwnd as HWND) } != 0)
                    .then(|| (window.is_visible().unwrap_or(false), hwnd))
            })
            .collect();
        windows
            .iter()
            .find(|(visible, _)| *visible)
            .or(windows.first())
            .map_or(0, |(_, hwnd)| *hwnd)
    }

    pub(super) fn set_reason(hwnd: HWND, reason: Option<&str>) {
        unsafe {
            match reason {
                Some(text) => {
                    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
                    ShutdownBlockReasonCreate(hwnd, wide.as_ptr());
                }
                None => {
                    ShutdownBlockReasonDestroy(hwnd);
                }
            }
        }
    }

    fn release(hwnd: HWND) {
        unsafe {
            if IsWindow(hwnd) != 0 {
                ShutdownBlockReasonDestroy(hwnd);
                RemoveWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID);
            }
        }
    }

    unsafe extern "system" fn subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        id: usize,
        _data: usize,
    ) -> LRESULT {
        match msg {
            // An installer closing Watchman through Restart Manager is not the
            // owner shutting down; only a log-off or shutdown waits.
            WM_QUERYENDSESSION if (lparam as u32) & ENDSESSION_CLOSEAPP == 0 => {
                if let Some(app) = APP.get() {
                    // Counted now: a terminal can start a program without
                    // any host change.
                    let reason = block_reason(running(app));
                    set_reason(hwnd, reason.as_deref());
                    if reason.is_some() {
                        // FALSE: Windows lists Watchman with the reason.
                        return 0;
                    }
                }
            }
            WM_NCDESTROY => {
                RemoveWindowSubclass(hwnd, Some(subclass_proc), id);
                if HOLDER
                    .compare_exchange(hwnd as isize, 0, Ordering::SeqCst, Ordering::SeqCst)
                    .is_ok()
                {
                    // Pick the next window once this one has left Tauri's
                    // list; from here `changed` would run at once and could
                    // choose this dying window again.
                    std::thread::spawn(changed);
                }
            }
            _ => {}
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn running(agents: usize, terminals: usize) -> Running {
        Running { agents, terminals }
    }

    #[test]
    fn nothing_running_never_blocks() {
        assert!(!blocks_shutdown(running(0, 0)));
        assert_eq!(block_reason(running(0, 0)), None);
    }

    #[test]
    fn any_running_work_blocks() {
        assert!(blocks_shutdown(running(1, 0)));
        assert!(blocks_shutdown(running(0, 1)));
        assert!(blocks_shutdown(running(3, 2)));
    }

    #[test]
    fn reason_names_the_counts_in_plain_words() {
        assert_eq!(
            block_reason(running(2, 1)).unwrap(),
            "2 agents and 1 terminal are still running. Shutting down will stop them."
        );
        assert_eq!(
            block_reason(running(1, 0)).unwrap(),
            "1 agent is still running. Shutting down will stop it."
        );
        assert_eq!(
            block_reason(running(0, 1)).unwrap(),
            "1 terminal is still running. Shutting down will stop it."
        );
        assert_eq!(
            block_reason(running(0, 3)).unwrap(),
            "3 terminals are still running. Shutting down will stop them."
        );
        assert_eq!(
            block_reason(running(1, 1)).unwrap(),
            "1 agent and 1 terminal are still running. Shutting down will stop them."
        );
    }

    /// The reason Windows will show is the one set: on a real window, read
    /// back through `ShutdownBlockReasonQuery`, and gone once destroyed.
    #[cfg(windows)]
    #[test]
    fn block_reason_is_set_and_cleared_on_a_real_window() {
        use windows_sys::Win32::System::Shutdown::ShutdownBlockReasonQuery;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, WS_OVERLAPPED,
        };
        // The predefined STATIC class: a hidden top-level window, never shown.
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                WS_OVERLAPPED,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        assert!(!hwnd.is_null());
        let query = || {
            let mut len = 0u32;
            if unsafe { ShutdownBlockReasonQuery(hwnd, std::ptr::null_mut(), &mut len) } == 0 {
                return None;
            }
            let mut buf = vec![0u16; len as usize];
            assert_ne!(
                unsafe { ShutdownBlockReasonQuery(hwnd, buf.as_mut_ptr(), &mut len) },
                0
            );
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            Some(String::from_utf16(&buf[..end]).unwrap())
        };
        let reason = block_reason(running(2, 1));
        win::set_reason(hwnd, reason.as_deref());
        assert_eq!(query(), reason);
        win::set_reason(hwnd, block_reason(running(0, 0)).as_deref());
        assert_eq!(query(), None);
        unsafe { DestroyWindow(hwnd) };
    }
}
