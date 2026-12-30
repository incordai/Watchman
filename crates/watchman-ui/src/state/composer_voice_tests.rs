//! Unit tests for `composer_voice` spoken-notification gating.

use crate::state::{Page, WatchmanState};

/// Verifies `speak_queued_notification` stays silent when Spoken notifications is OFF even if Read aloud is ON.
/// Topic: tests
#[test]
fn speak_queued_notification_respects_spoken_notifications_off() {
    let mut st = WatchmanState {
        page: Page::Chat,
        notify_voice: false,
        ..WatchmanState::default()
    };
    st.voice.hands_free = false;
    st.live.open = false;
    st.agent_sec.voice_prefs.read_aloud = true;

    st.speak_queued_notification("Task finished in background.");

    assert!(
        st.composer_voice.tts_queues.is_empty(),
        "notifications must not enqueue TTS when Spoken notifications is OFF"
    );
}
