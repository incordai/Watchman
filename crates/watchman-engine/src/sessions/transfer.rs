//! Cross-provider session transfer packet builder (`sessions/provider_session_transfer.rs` port).

#![deny(unsafe_code)]

use super::memory::SavedSessionRecord;

/// Formats a compact, bounded transcript handoff packet when moving an active session
/// from one AI provider/account to another.
pub fn build_transfer_packet(session: &SavedSessionRecord, max_chars: usize) -> String {
    let mut out = format!(
        "<session_transfer from=\"{}\" project=\"{}\" title=\"{}\">\n",
        session.agent, session.project_path, session.title
    );
    let recent: Vec<_> = session.turns.iter().rev().take(8).collect();
    for turn in recent.into_iter().rev() {
        out.push_str(&format!(
            "USER: {}\nASSISTANT: {}\n\n",
            turn.user_prompt.trim(),
            turn.assistant_markdown.trim()
        ));
    }
    out.push_str("</session_transfer>");
    if out.len() > max_chars.max(200) {
        let mut cut = out.chars().take(max_chars.max(200)).collect::<String>();
        cut.push_str("\n...</session_transfer>");
        cut
    } else {
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::memory::SavedSessionTurn;

    #[test]
    fn builds_bounded_cross_provider_transfer_packet() {
        let s = SavedSessionRecord {
            id: "s1".into(),
            agent: "claude".into(),
            project_path: "D:/repo".into(),
            title: "Refactor".into(),
            turns: vec![SavedSessionTurn {
                id: 1,
                agent: "claude".into(),
                model: "claude-sonnet".into(),
                user_prompt: "Split files".into(),
                work_summary: String::new(),
                assistant_markdown: "Done".into(),
                duration: "1s".into(),
                timestamp: "now".into(),
            }],
            ..Default::default()
        };
        let pkt = build_transfer_packet(&s, 2_000);
        assert!(pkt.contains("from=\"claude\""));
        assert!(pkt.contains("Split files"));
    }
}
