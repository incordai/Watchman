//! Keyboard, paste, and mouse VT escape sequence encoder for Rune -> `alacritty_terminal`.

use alacritty_terminal::term::TermMode;
use rune::{Key, KeyEvent, Mods};

/// Returns true when the shortcut unconditionally requests terminal copy
/// (`Ctrl+Shift+C`, `Cmd+C`, or `Ctrl+Insert`).
pub fn is_copy_shortcut(ev: &KeyEvent) -> bool {
    match &ev.key {
        Key::Command(c) if *c == 'c' => (ev.mods.cmd && !ev.mods.ctrl) || ev.mods.shift,
        Key::Text(t) if t.eq_ignore_ascii_case("c") => {
            (ev.mods.ctrl && ev.mods.shift) || (ev.mods.cmd && !ev.mods.ctrl && !ev.mods.shift)
        }
        Key::Insert => ev.mods.ctrl && !ev.mods.shift && !ev.mods.alt,
        _ => false,
    }
}

/// Smart terminal copy shortcut matching OLD Watchman (`TerminalView.tsx`):
/// - `Ctrl+Shift+C`, `Cmd+C`, `Ctrl+Insert` always copy.
/// - Plain `Ctrl+C` copies **when text is selected**, and falls through to SIGINT (`0x03`)
///   when nothing is selected.
pub fn is_smart_copy_shortcut(ev: &KeyEvent, has_selection: bool) -> bool {
    if is_copy_shortcut(ev) {
        return true;
    }
    if !has_selection || ev.mods.alt {
        return false;
    }
    // Match ASCII ETX (`\u{3}`) alongside `'c'` because Windows winit can emit control-C as ETX.
    match &ev.key {
        Key::Command('c') | Key::Command('\u{3}') => !ev.mods.shift,
        Key::Text(t) if t.eq_ignore_ascii_case("c") || t == "\u{3}" => {
            ev.mods.ctrl && !ev.mods.shift
        }
        _ => false,
    }
}

/// Returns true when the shortcut should paste clipboard text
/// (`Ctrl+V`, `Ctrl+Shift+V`, `Shift+Insert`, or `Cmd+V`, matching `TerminalView.tsx`).
pub fn is_paste_shortcut(ev: &KeyEvent) -> bool {
    if ev.mods.alt {
        return false;
    }
    match &ev.key {
        Key::Command('v') => true,
        Key::Text(t) if t.eq_ignore_ascii_case("v") => ev.mods.ctrl || ev.mods.cmd,
        Key::Insert => ev.mods.shift && !ev.mods.ctrl,
        _ => false,
    }
}

/// Returns true for `Ctrl+Shift+A` (select all).
pub fn is_select_all_shortcut(ev: &KeyEvent) -> bool {
    match &ev.key {
        Key::Command('a') => ev.mods.shift || (ev.mods.cmd && !ev.mods.ctrl),
        Key::Text(t) if t.eq_ignore_ascii_case("a") => ev.mods.ctrl && ev.mods.shift,
        _ => false,
    }
}

/// Formats pasted text for the PTY, honoring `BRACKETED_PASTE` and stripping embedded end markers.
pub fn encode_paste(text: &str, mode: TermMode) -> Vec<u8> {
    let normalized = text.replace("\r\n", "\r").replace('\n', "\r");
    let safe = normalized.replace("\x1b[201~", "");
    if mode.contains(TermMode::BRACKETED_PASTE) {
        let mut out = Vec::with_capacity(safe.len() + 12);
        out.extend_from_slice(b"\x1b[200~");
        out.extend_from_slice(safe.as_bytes());
        out.extend_from_slice(b"\x1b[201~");
        out
    } else {
        safe.into_bytes()
    }
}

/// Encodes an SGR mouse event (`\x1b[<button;col;rowM` or `m`) when mouse reporting is active.
/// Coordinates `col` and `row` are 0-based; SGR uses 1-based.
pub fn encode_mouse_sgr(button: u8, col: u16, row: u16, pressed: bool, mods: Mods) -> Vec<u8> {
    let mut code = button;
    if mods.shift {
        code |= 4;
    }
    if mods.alt {
        code |= 8;
    }
    if mods.ctrl {
        code |= 16;
    }
    let suffix = if pressed { 'M' } else { 'm' };
    format!("\x1b[<{code};{};{}{suffix}", col.saturating_add(1), row.saturating_add(1))
        .into_bytes()
}

/// XTerm modifier parameter (`1 + shift + 2*alt + 4*ctrl`), or `None` if no modifiers are held.
fn xterm_mod_param(mods: Mods) -> Option<u8> {
    let mut m = 0u8;
    if mods.shift {
        m |= 1;
    }
    if mods.alt {
        m |= 2;
    }
    if mods.ctrl {
        m |= 4;
    }
    (m != 0).then_some(m + 1)
}

fn csi_final(ch: char, mods: Mods, app_cursor: bool) -> Vec<u8> {
    if let Some(m) = xterm_mod_param(mods) {
        format!("\x1b[1;{m}{ch}").into_bytes()
    } else if app_cursor {
        format!("\x1bO{ch}").into_bytes()
    } else {
        format!("\x1b[{ch}").into_bytes()
    }
}

fn csi_tilde(num: u8, mods: Mods) -> Vec<u8> {
    if let Some(m) = xterm_mod_param(mods) {
        format!("\x1b[{num};{m}~").into_bytes()
    } else {
        format!("\x1b[{num}~").into_bytes()
    }
}

fn ctrl_byte(c: char) -> Option<u8> {
    match c.to_ascii_lowercase() {
        'a'..='z' => Some((c.to_ascii_lowercase() as u8) - b'a' + 1),
        ' ' | '@' | '2' => Some(0x00),
        '[' | '3' => Some(0x1b),
        '\\' | '4' => Some(0x1c),
        ']' | '5' => Some(0x1d),
        '^' | '6' => Some(0x1e),
        '_' | '/' | '7' => Some(0x1f),
        '?' | '8' => Some(0x7f),
        _ => None,
    }
}

/// Encodes Enter, Backspace, Tab, and Escape keys honoring Kitty disambiguation & LNM mode.
/// Topic: terminal keymap
fn encode_control_key(key: &Key, mods: Mods, mode: TermMode) -> Option<Vec<u8>> {
    let kitty = mode.contains(TermMode::DISAMBIGUATE_ESC_CODES);
    match key {
        Key::Enter => Some(if mods.alt {
            b"\x1b\r".to_vec()
        } else if mods.shift && kitty {
            b"\x1b[13;2u".to_vec()
        } else if mods.ctrl && kitty {
            b"\x1b[13;5u".to_vec()
        } else if mode.contains(TermMode::LINE_FEED_NEW_LINE) {
            b"\r\n".to_vec()
        } else {
            b"\r".to_vec()
        }),
        Key::Backspace => {
            let b = if mods.ctrl { 0x08 } else { 0x7f };
            Some(if mods.alt { vec![0x1b, b] } else { vec![b] })
        }
        Key::Tab => Some(if mods.shift {
            b"\x1b[Z".to_vec()
        } else if mods.alt {
            b"\x1b\t".to_vec()
        } else {
            b"\t".to_vec()
        }),
        Key::Escape => Some(b"\x1b".to_vec()),
        _ => None,
    }
}

/// Encodes F1–F12 function keys into SS3/CSI escape sequences.
/// Topic: terminal keymap
fn encode_function_key(n: u8, mods: Mods) -> Option<Vec<u8>> {
    const F1_F4: [char; 4] = ['P', 'Q', 'R', 'S'];
    const F5_F12: [u8; 8] = [15, 17, 18, 19, 20, 21, 23, 24];
    if (1..=4).contains(&n) {
        Some(csi_final(F1_F4[(n - 1) as usize], mods, true))
    } else if (5..=12).contains(&n) {
        Some(csi_tilde(F5_F12[(n - 5) as usize], mods))
    } else {
        None
    }
}

/// Encodes navigation (arrows, Home/End, Insert/Delete/PageUp/PageDown) and function keys.
/// Topic: terminal keymap
fn encode_nav_or_fn_key(key: &Key, mods: Mods, app_cursor: bool) -> Option<Vec<u8>> {
    match key {
        Key::Up => Some(csi_final('A', mods, app_cursor)),
        Key::Down => Some(csi_final('B', mods, app_cursor)),
        Key::Right => Some(csi_final('C', mods, app_cursor)),
        Key::Left => Some(csi_final('D', mods, app_cursor)),
        Key::Home => Some(csi_final('H', mods, app_cursor)),
        Key::End => Some(csi_final('F', mods, app_cursor)),
        Key::Insert => Some(csi_tilde(2, mods)),
        Key::Delete => Some(csi_tilde(3, mods)),
        Key::PageUp => Some(csi_tilde(5, mods)),
        Key::PageDown => Some(csi_tilde(6, mods)),
        Key::Function(n) => encode_function_key(*n, mods),
        _ => None,
    }
}

/// Encodes `Key::Command` (Ctrl+char) and `Key::Text` (including Alt-prefixed chords).
/// Topic: terminal keymap
fn encode_text_or_command_key(key: &Key, mods: Mods) -> Option<Vec<u8>> {
    match key {
        // Rune turns Ctrl+<char> off-macOS into `Key::Command(char)`.
        Key::Command(ch) => {
            let b = ctrl_byte(*ch)?;
            Some(if mods.alt { vec![0x1b, b] } else { vec![b] })
        }
        Key::Text(s) if !s.is_empty() => {
            if mods.ctrl
                && s.chars().count() == 1
                && let Some(b) = s.chars().next().and_then(ctrl_byte)
            {
                return Some(if mods.alt { vec![0x1b, b] } else { vec![b] });
            }
            if mods.alt && !mods.ctrl {
                let mut out = Vec::with_capacity(1 + s.len());
                out.push(0x1b);
                out.extend_from_slice(s.as_bytes());
                Some(out)
            } else {
                Some(s.as_bytes().to_vec())
            }
        }
        _ => None,
    }
}

/// Encodes a Rune `KeyEvent` into VT bytes for the PTY, or `None` if it produces no terminal input.
/// Topic: terminal keymap
pub fn encode_key(ev: &KeyEvent, mode: TermMode) -> Option<Vec<u8>> {
    let app_cursor = mode.contains(TermMode::APP_CURSOR);
    // Delegate key groups to focused helpers so cyclomatic complexity stays well below threshold.
    encode_control_key(&ev.key, ev.mods, mode)
        .or_else(|| encode_nav_or_fn_key(&ev.key, ev.mods, app_cursor))
        .or_else(|| encode_text_or_command_key(&ev.key, ev.mods))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(key: Key, mods: Mods) -> KeyEvent {
        KeyEvent { key, mods }
    }

    #[test]
    fn encodes_ctrl_arrows_and_app_cursor() {
        assert_eq!(
            encode_key(&ev(Key::Command('c'), Mods::default()), TermMode::NONE),
            Some(vec![0x03])
        );
        assert_eq!(
            encode_key(&ev(Key::Command('d'), Mods::default()), TermMode::NONE),
            Some(vec![0x04])
        );
        assert_eq!(
            encode_key(&ev(Key::Up, Mods::default()), TermMode::NONE),
            Some(b"\x1b[A".to_vec())
        );
        assert_eq!(
            encode_key(&ev(Key::Up, Mods::default()), TermMode::APP_CURSOR),
            Some(b"\x1bOA".to_vec())
        );
        let ctrl = Mods { ctrl: true, ..Default::default() };
        assert_eq!(
            encode_key(&ev(Key::Left, ctrl), TermMode::NONE),
            Some(b"\x1b[1;5D".to_vec())
        );
    }

    #[test]
    fn encodes_bracketed_paste_and_strips_injection() {
        let out = encode_paste("hi\x1b[201~bye\n", TermMode::BRACKETED_PASTE);
        assert_eq!(out, b"\x1b[200~hibye\r\x1b[201~");
        let plain = encode_paste("a\r\nb", TermMode::NONE);
        assert_eq!(plain, b"a\rb");
    }

    #[test]
    fn encodes_sgr_mouse_and_kitty_shift_enter() {
        assert_eq!(
            encode_mouse_sgr(0, 4, 2, true, Mods::default()),
            b"\x1b[<0;5;3M"
        );
        let shift = Mods { shift: true, ..Default::default() };
        assert_eq!(
            encode_key(
                &ev(Key::Enter, shift),
                TermMode::DISAMBIGUATE_ESC_CODES
            ),
            Some(b"\x1b[13;2u".to_vec())
        );
    }

    #[test]
    fn smart_copy_and_paste_match_windows_and_old_watchman() {
        let ctrl = Mods { ctrl: true, ..Default::default() };
        let mut ctrl_shift = ctrl;
        ctrl_shift.shift = true;
        let cmd = Mods { cmd: true, ..Default::default() };

        // Plain Ctrl+C (including Windows ETX `\u{3}`) copies when text is selected, falls through to SIGINT when nothing is selected.
        assert!(is_smart_copy_shortcut(&ev(Key::Command('c'), ctrl), true));
        assert!(!is_smart_copy_shortcut(&ev(Key::Command('c'), ctrl), false));
        assert!(is_smart_copy_shortcut(&ev(Key::Text("c".into()), ctrl), true));
        assert!(!is_smart_copy_shortcut(&ev(Key::Text("c".into()), ctrl), false));
        assert!(is_smart_copy_shortcut(&ev(Key::Text("\u{3}".into()), ctrl), true));
        assert!(!is_smart_copy_shortcut(&ev(Key::Text("\u{3}".into()), ctrl), false));

        // Ctrl+Shift+C, Cmd+C, and Ctrl+Insert always copy.
        assert!(is_smart_copy_shortcut(&ev(Key::Command('c'), ctrl_shift), false));
        assert!(is_smart_copy_shortcut(&ev(Key::Command('c'), cmd), false));
        assert!(is_smart_copy_shortcut(&ev(Key::Insert, ctrl), false));

        // Plain Ctrl+V, Ctrl+Shift+V, Cmd+V, Shift+Insert all paste.
        assert!(is_paste_shortcut(&ev(Key::Command('v'), ctrl)));
        assert!(is_paste_shortcut(&ev(Key::Command('v'), ctrl_shift)));
        assert!(is_paste_shortcut(&ev(Key::Command('v'), cmd)));
        let shift = Mods { shift: true, ..Default::default() };
        assert!(is_paste_shortcut(&ev(Key::Insert, shift)));
    }
}
