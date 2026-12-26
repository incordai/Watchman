//! Shutdown guard matching `src-tauri/src/app/shutdown_guard.rs` plus cloud-sync gate.

#![deny(unsafe_code)]

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RunningWork {
    pub agents: usize,
    pub terminals: usize,
    pub unsynced_cloud: bool,
}

pub fn blocks_shutdown(work: RunningWork) -> bool {
    work.agents + work.terminals > 0 || work.unsynced_cloud
}

/// Plain-language reason explaining why quitting now would stop active work or lose sync.
pub fn shutdown_block_reason(work: RunningWork) -> Option<String> {
    if !blocks_shutdown(work) {
        return None;
    }
    let count = |n: usize, one: &str, many: &str| match n {
        0 => None,
        1 => Some(format!("1 {one}")),
        n => Some(format!("{n} {many}")),
    };
    let mut parts: Vec<String> = [
        count(work.agents, "agent", "agents"),
        count(work.terminals, "terminal", "terminals"),
    ]
    .into_iter()
    .flatten()
    .collect();
    if work.unsynced_cloud {
        parts.push("cloud sync has not reached 100%".into());
    }
    let only_sync = work.agents == 0 && work.terminals == 0 && work.unsynced_cloud;
    if only_sync {
        return Some("Cloud sync has not reached 100%. Closing now may leave devices out of sync.".into());
    }
    let single = work.agents + work.terminals == 1 && !work.unsynced_cloud;
    Some(format!(
        "{} {} still running. Shutting down will stop {}.",
        parts.join(" and "),
        if single { "is" } else { "are" },
        if single { "it" } else { "them" },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_accurate_shutdown_block_reasons() {
        assert!(!blocks_shutdown(RunningWork::default()));
        assert!(shutdown_block_reason(RunningWork::default()).is_none());
        let r = shutdown_block_reason(RunningWork {
            agents: 1,
            terminals: 2,
            unsynced_cloud: false,
        })
        .unwrap();
        assert!(r.contains("1 agent and 2 terminals"));
        let s = shutdown_block_reason(RunningWork {
            agents: 0,
            terminals: 0,
            unsynced_cloud: true,
        })
        .unwrap();
        assert!(s.contains("100%"));
    }
}
