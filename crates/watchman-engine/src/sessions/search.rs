//! Pure-Rust tokenized search over locally saved Watchman sessions (`session_store/search.rs` port).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};

use super::memory::SavedSessionRecord;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionSearchHit {
    pub session_id: String,
    pub title: String,
    pub snippet: String,
    pub score: usize,
}

/// Scores and ranks saved sessions matching whitespace-separated terms in `query`.
pub fn search_saved_sessions(
    sessions: &[SavedSessionRecord],
    query: &str,
    limit: usize,
) -> Vec<SessionSearchHit> {
    let terms: Vec<String> = query
        .split_whitespace()
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if terms.is_empty() {
        return Vec::new();
    }
    let mut hits = Vec::new();
    for s in sessions {
        let title_l = s.title.to_ascii_lowercase();
        let mut score = 0usize;
        let mut snippet = String::new();
        for term in &terms {
            if title_l.contains(term) {
                score += 5;
            }
            for turn in &s.turns {
                let u_l = turn.user_prompt.to_ascii_lowercase();
                let a_l = turn.assistant_markdown.to_ascii_lowercase();
                if u_l.contains(term) {
                    score += 2;
                    if snippet.is_empty() {
                        snippet = turn.user_prompt.chars().take(180).collect();
                    }
                }
                if a_l.contains(term) {
                    score += 1;
                    if snippet.is_empty() {
                        snippet = turn.assistant_markdown.chars().take(180).collect();
                    }
                }
            }
        }
        if score > 0 {
            hits.push(SessionSearchHit {
                session_id: s.id.clone(),
                title: s.title.clone(),
                snippet,
                score,
            });
        }
    }
    hits.sort_by(|a, b| b.score.cmp(&a.score).then(a.title.cmp(&b.title)));
    hits.truncate(limit.clamp(1, 100));
    hits
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::memory::SavedSessionTurn;

    #[test]
    fn ranks_title_matches_above_body_matches() {
        let rows = vec![
            SavedSessionRecord {
                id: "s1".into(),
                title: "UI polish".into(),
                turns: vec![SavedSessionTurn {
                    id: 1,
                    agent: "claude".into(),
                    model: "claude-sonnet".into(),
                    user_prompt: "fix login oauth".into(),
                    work_summary: String::new(),
                    assistant_markdown: String::new(),
                    duration: String::new(),
                    timestamp: String::new(),
                }],
                ..Default::default()
            },
            SavedSessionRecord {
                id: "s2".into(),
                title: "OAuth provider fix".into(),
                turns: Vec::new(),
                ..Default::default()
            },
        ];
        let hits = search_saved_sessions(&rows, "oauth", 10);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].session_id, "s2");
    }
}
