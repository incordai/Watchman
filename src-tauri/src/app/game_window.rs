// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The arcade in a window of its own. A session tab's game bar
//! (`src/features/terminal/ui/TerminalGridBackground.tsx`) saves the game being
//! played and calls `open_game_window`; the window loads `game.html`
//! (`src/features/game-window/main.tsx`), which resumes that game from its save.
//!
//! Workspace windows hear `game-window:open` when it opens and
//! `game-window:closed` when it is destroyed, however it closes, and their
//! strips step aside in between (`src/features/game-window/model/gameWindow.ts`)
//! so the same game never runs twice against one save.

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub(crate) const LABEL: &str = "game";
const TITLE: &str = "Watchman · Games";
const OPENED: &str = "game-window:open";
const CLOSED: &str = "game-window:closed";
/// Tells an open game window to switch to the game named in the payload.
const SHOW: &str = "game-window:show";
/// The games the window can open on: the ids of `GRID_GAMES`
/// (`src/features/terminal/arcade/gridGames.ts`) and the code puzzle.
const GAMES: [&str; 5] = ["pacman", "snake", "chess", "blocks", "code"];

/// The page for `game`. Only a known id goes into the URL, and every known id
/// is plain lowercase ASCII, so it needs no escaping.
fn game_page(game: &str) -> Result<String, String> {
    if GAMES.contains(&game) {
        Ok(format!("game.html?game={game}"))
    } else {
        Err("There is no such game.".into())
    }
}

/// Opens the game window on `game`, or brings the open one forward and switches
/// it to `game`. Called by `src/features/game-window/model/gameWindow.ts`.
/// Async: building a window from a sync command can deadlock on Windows.
#[tauri::command]
pub async fn open_game_window(app: AppHandle, game: String) -> Result<(), String> {
    let page = game_page(&game)?;
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = app.emit_to(LABEL, SHOW, &game);
        let _ = app.emit(OPENED, ());
        let _ = window.unminimize();
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }

    let builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App(page.into()))
        .title(TITLE)
        .inner_size(520.0, 420.0)
        .min_inner_size(360.0, 300.0)
        .resizable(true)
        .always_on_top(false);
    // The page draws its own slim title bar: under the traffic lights on macOS,
    // in place of the native frame elsewhere, as the workspace windows do.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false).shadow(true);
    let window = builder
        .build()
        .map_err(|e| format!("could not open the game window: {e}"))?;
    // window-state has put it back where it was last; that screen may be gone.
    crate::screen_fit::keep_on_screen(&window.as_ref().window(), (360.0, 300.0));

    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = handle.emit(CLOSED, ());
        }
    });
    let _ = app.emit(OPENED, ());
    let _ = window.set_focus();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_known_game_gets_its_own_page() {
        for game in GAMES {
            assert_eq!(game_page(game).unwrap(), format!("game.html?game={game}"));
        }
        assert_eq!(game_page("snake").unwrap(), "game.html?game=snake");
    }

    #[test]
    fn anything_else_never_reaches_the_url() {
        for game in [
            "",
            "Snake",
            "snake ",
            "snake&x=1",
            "snake#top",
            "../index.html",
            "pacman?game=chess",
            "tetris",
        ] {
            assert!(game_page(game).is_err(), "{game}");
        }
    }

    #[test]
    fn the_list_covers_every_board_game() {
        let source = include_str!("../../../src/features/terminal/arcade/gridGames.ts");
        let ids: Vec<&str> = source
            .split("id: \"")
            .skip(1)
            .filter_map(|rest| rest.split('"').next())
            .collect();
        assert!(!ids.is_empty());
        for id in ids {
            assert!(GAMES.contains(&id), "{id} is missing from GAMES");
        }
    }

    #[test]
    fn the_window_is_not_a_workspace_window() {
        assert!(!crate::window::is_workspace_window(LABEL));
    }
}
