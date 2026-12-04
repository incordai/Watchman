// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The sender of the session log: paging, the engine's 409 and 413, an engine that is down, what
//! moves `captured_seq`, the end of a provider session, and when Watchman's own rows are deleted.
//! The engine is a local HTTP server that keeps the numbering the real one keeps. Lines are made
//! up, never copied from a real conversation.

use super::*;
use crate::session_events::{append, kind, Direction, EventDraft, NewEvent};
use std::collections::VecDeque;
use std::io::Write;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

const DAY: i64 = DAY_MS;

// ---------------------------------------------------------------- a local engine

struct Seen {
    method: String,
    body: Vec<u8>,
}

/// What the engine holds, and how it answers: the real one's numbering (a batch must start at
/// the seq after what it holds, an earlier one is skipped), a queue of answers to give first, and
/// the limits that make it answer 413.
struct Sim {
    accepted: HashMap<String, i64>,
    finals: HashSet<String>,
    embedded: bool,
    complete: bool,
    forced: VecDeque<(u16, String)>,
    max_events: Option<usize>,
    max_bytes: Option<usize>,
}

impl Sim {
    fn new() -> Arc<Mutex<Self>> {
        Arc::new(Mutex::new(Self {
            accepted: HashMap::new(),
            finals: HashSet::new(),
            embedded: true,
            complete: true,
            forced: VecDeque::new(),
            max_events: None,
            max_bytes: None,
        }))
    }

    fn handle(&mut self, seen: &Seen) -> (u16, String) {
        if let Some(forced) = self.forced.pop_front() {
            return forced;
        }
        if seen.method == "GET" {
            let sessions: Vec<Value> = self
                .accepted
                .iter()
                .map(|(provider, through)| {
                    json!({
                        "provider_session_id": provider,
                        "accepted_through_seq": through,
                        "embedded": self.embedded,
                        "complete": self.complete && self.finals.contains(provider),
                    })
                })
                .collect();
            return (200, json!({ "sessions": sessions }).to_string());
        }
        if self.max_bytes.is_some_and(|max| seen.body.len() > max) {
            return (413, json!({ "error": "too large" }).to_string());
        }
        let body: Value = serde_json::from_slice(&seen.body).unwrap();
        let events = body["events"].as_array().unwrap();
        if self.max_events.is_some_and(|max| events.len() > max) {
            return (413, json!({ "error": "too many events" }).to_string());
        }
        let provider = body["provider_session_id"].as_str().unwrap().to_string();
        let have = *self.accepted.get(&provider).unwrap_or(&0);
        if let Some(first) = events.first() {
            let first = first["seq"].as_i64().unwrap();
            if first > have + 1 {
                return (
                    409,
                    json!({ "error": "out of order", "expected_seq": have + 1 }).to_string(),
                );
            }
        }
        let last = events
            .last()
            .map_or(have, |event| event["seq"].as_i64().unwrap());
        let through = have.max(last);
        self.accepted.insert(provider.clone(), through);
        if body["final"] == json!(true) {
            self.finals.insert(provider);
        }
        (
            200,
            json!({ "accepted_through_seq": through, "turns_stored": 0, "skipped": 0, "project": null })
                .to_string(),
        )
    }
}

struct TestEngine {
    origin: String,
    seen: Arc<Mutex<Vec<Seen>>>,
    stop: Arc<AtomicBool>,
    addr: SocketAddr,
    thread: Option<thread::JoinHandle<()>>,
}

fn read_request(stream: &mut TcpStream) -> Option<Seen> {
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .ok()?;
    let mut data: Vec<u8> = Vec::new();
    let mut buffer = vec![0u8; 65536];
    let head_end = loop {
        if let Some(position) = data.windows(4).position(|window| window == b"\r\n\r\n") {
            break position + 4;
        }
        let read = stream.read(&mut buffer).ok()?;
        if read == 0 {
            return None;
        }
        data.extend_from_slice(&buffer[..read]);
    };
    let head = String::from_utf8_lossy(&data[..head_end]).to_string();
    let method = head.split_whitespace().next()?.to_string();
    let length = head
        .lines()
        .find_map(|line| {
            line.to_ascii_lowercase()
                .strip_prefix("content-length:")
                .and_then(|value| value.trim().parse::<usize>().ok())
        })
        .unwrap_or(0);
    while data.len() < head_end + length {
        let read = stream.read(&mut buffer).ok()?;
        if read == 0 {
            return None;
        }
        data.extend_from_slice(&buffer[..read]);
    }
    Some(Seen {
        method,
        body: data[head_end..head_end + length].to_vec(),
    })
}

impl TestEngine {
    fn start(sim: Arc<Mutex<Sim>>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let seen: Arc<Mutex<Vec<Seen>>> = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let (seen_in, stop_in) = (seen.clone(), stop.clone());
        let thread = thread::spawn(move || {
            for stream in listener.incoming() {
                if stop_in.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(mut stream) = stream else {
                    continue;
                };
                let Some(request) = read_request(&mut stream) else {
                    continue;
                };
                let (status, body) = sim.lock().unwrap().handle(&request);
                seen_in.lock().unwrap().push(request);
                let reply = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(reply.as_bytes());
            }
        });
        Self {
            origin: format!("http://{addr}"),
            seen,
            stop,
            addr,
            thread: Some(thread),
        }
    }

    fn engine(&self) -> Engine {
        Engine {
            origin: self.origin.clone(),
            key: None,
        }
    }

    /// Every capture request, in order, as the engine read it.
    fn posts(&self) -> Vec<Value> {
        self.seen
            .lock()
            .unwrap()
            .iter()
            .filter(|seen| seen.method == "POST")
            .map(|seen| serde_json::from_slice(&seen.body).unwrap())
            .collect()
    }

    fn requests(&self) -> usize {
        self.seen.lock().unwrap().len()
    }

    fn body_sizes(&self) -> Vec<usize> {
        self.seen
            .lock()
            .unwrap()
            .iter()
            .filter(|seen| seen.method == "POST")
            .map(|seen| seen.body.len())
            .collect()
    }
}

impl Drop for TestEngine {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.addr);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// An address nothing listens on.
fn dead_engine() -> Engine {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    Engine { origin, key: None }
}

// ---------------------------------------------------------------- the log

static UID: AtomicUsize = AtomicUsize::new(0);

fn store() -> SessionStore {
    SessionStore::open_in_memory().unwrap()
}

fn add_session(store: &SessionStore, id: &str, updated_at: i64) {
    let conn = store.lock_conn().unwrap();
    conn.execute(
        "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, blocks_json, created_at, updated_at)
         VALUES (?1, '/work/app', 'claude', 'm', 'supervised', 'T', '[{\"id\":\"b1\"}]', 1, ?2)",
        params![id, updated_at],
    )
    .unwrap();
}

fn event(session: &str, provider: Option<&str>, payload_len: usize) -> NewEvent {
    let mut draft = EventDraft::new(
        kind::ASSISTANT_TEXT,
        Direction::In,
        1_000,
        &json!({ "type": "assistant", "text": "x".repeat(payload_len) }).to_string(),
    );
    draft.event_uid = Some(format!("uid-{}", UID.fetch_add(1, Ordering::SeqCst)));
    draft.provider_session_id = provider.map(str::to_string);
    NewEvent {
        session_id: session.to_string(),
        agent: "claude".to_string(),
        draft,
    }
}

fn add_events(
    store: &SessionStore,
    session: &str,
    provider: Option<&str>,
    count: usize,
    payload_len: usize,
) {
    let conn = store.lock_conn().unwrap();
    let events: Vec<NewEvent> = (0..count)
        .map(|_| event(session, provider, payload_len))
        .collect();
    append(&conn, &events).unwrap();
}

fn count(store: &SessionStore, table: &str, session: &str) -> i64 {
    let conn = store.lock_conn().unwrap();
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {table} WHERE session_id = ?1"),
        [session],
        |row| row.get(0),
    )
    .unwrap()
}

fn marks(store: &SessionStore, session: &str) -> Vec<(String, i64)> {
    let conn = store.lock_conn().unwrap();
    crate::session_events::captured_marks(&conn, session)
        .unwrap()
        .into_iter()
        .map(|mark| (mark.provider_session_id, mark.captured_seq))
        .collect()
}

fn wire_seqs(post: &Value) -> Vec<i64> {
    post["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| event["seq"].as_i64().unwrap())
        .collect()
}

fn pusher() -> Pusher {
    Pusher::with_conflict_wait(Duration::ZERO)
}

fn is_stuck(outcome: &Outcome) -> bool {
    matches!(outcome, Outcome::Stuck(_))
}

// ---------------------------------------------------------------- tests

/// A page is at most 500 events and about 3 MB of JSON, and the engine gets contiguous seqs.
/// FAILS if a request carries more than 500 events or passes the size, or a seq is skipped.
#[test]
fn a_request_stays_under_500_events_and_3_mb() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", Some("p1"), 1200, 10);
    let sim = Sim::new();
    let engine = TestEngine::start(sim);
    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "s1", false),
        Outcome::Done
    );
    let posts = engine.posts();
    let sizes: Vec<usize> = posts.iter().map(|post| wire_seqs(post).len()).collect();
    assert_eq!(sizes, vec![500, 500, 200]);
    let all: Vec<i64> = posts.iter().flat_map(wire_seqs).collect();
    assert_eq!(all, (1..=1200).collect::<Vec<i64>>());
    assert_eq!(marks(&store, "s1"), vec![("p1".to_string(), 1200)]);
    // The payload is the stored line as a string, not a parsed object.
    let first = &posts[0]["events"][0]["payload"];
    assert!(first.is_string(), "{first}");
    let line: Value = serde_json::from_str(first.as_str().unwrap()).unwrap();
    assert_eq!(line["type"], json!("assistant"));

    add_session(&store, "s2", 1);
    add_events(&store, "s2", Some("p2"), 40, 200_000);
    let big = TestEngine::start(Sim::new());
    assert_eq!(
        pusher().push_session(&store, &big.engine(), "s2", false),
        Outcome::Done
    );
    let sizes = big.body_sizes();
    assert!(sizes.len() >= 3, "{sizes:?}");
    assert!(
        sizes.iter().all(|size| *size <= MAX_BODY_BYTES + 2_000),
        "{sizes:?}"
    );
    let all: Vec<i64> = big.posts().iter().flat_map(wire_seqs).collect();
    assert_eq!(all, (1..=40).collect::<Vec<i64>>());
}

/// An engine that holds less than Watchman believes it sent answers 409 with the seq it expects,
/// and the sender resends from there.
/// FAILS if the resend starts anywhere but the expected seq, or the rows after it are not sent.
#[test]
fn a_409_resends_from_the_expected_seq() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", Some("p1"), 5, 10);
    let sim = Sim::new();
    let engine = TestEngine::start(sim.clone());
    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "s1", true),
        Outcome::Done
    );
    // The engine lost all but two of them.
    sim.lock().unwrap().accepted.insert("p1".into(), 2);
    add_events(&store, "s1", Some("p1"), 3, 10);
    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "s1", true),
        Outcome::Done
    );
    let posts = engine.posts();
    assert_eq!(wire_seqs(&posts[1]), vec![6, 7, 8]);
    assert_eq!(wire_seqs(&posts[2]), vec![3, 4, 5, 6, 7, 8]);
    assert_eq!(marks(&store, "s1"), vec![("p1".to_string(), 8)]);
}

/// A 409 that names the seq just sent means another batch is being stored: the sender waits and
/// asks again with the same events.
/// FAILS if it gives up, or skips or repeats rows.
#[test]
fn a_409_while_another_batch_is_stored_is_retried() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", Some("p1"), 3, 10);
    let sim = Sim::new();
    sim.lock().unwrap().forced.push_back((
        409,
        json!({ "error": "busy", "expected_seq": 1 }).to_string(),
    ));
    let engine = TestEngine::start(sim);
    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "s1", true),
        Outcome::Done
    );
    let posts = engine.posts();
    assert_eq!(posts.len(), 2);
    assert_eq!(wire_seqs(&posts[0]), vec![1, 2, 3]);
    assert_eq!(wire_seqs(&posts[1]), vec![1, 2, 3]);
}

/// A 413 halves the batch until it goes; one event the engine still refuses stays in the log, is
/// reported, and the events before it are delivered.
/// FAILS if a refused batch is dropped, or the lone event is skipped or the sender loops.
#[test]
fn a_413_halves_the_batch_and_a_single_too_big_event_is_reported() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", Some("p1"), 40, 10);
    let sim = Sim::new();
    sim.lock().unwrap().max_events = Some(10);
    let engine = TestEngine::start(sim);
    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "s1", true),
        Outcome::Done
    );
    let sizes: Vec<usize> = engine
        .posts()
        .iter()
        .map(|post| wire_seqs(post).len())
        .collect();
    assert_eq!(sizes, vec![40, 20, 10, 10, 10, 10]);
    assert_eq!(marks(&store, "s1"), vec![("p1".to_string(), 40)]);

    add_session(&store, "s2", 1);
    add_events(&store, "s2", Some("p2"), 1, 10);
    add_events(&store, "s2", Some("p2"), 1, 5_000);
    let sim = Sim::new();
    sim.lock().unwrap().max_bytes = Some(1_500);
    let engine = TestEngine::start(sim);
    let outcome = pusher().push_session(&store, &engine.engine(), "s2", true);
    match &outcome {
        Outcome::Stuck(why) => assert!(why.contains("413"), "{why}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
    // The small one before it was delivered; the big one was not dropped.
    assert_eq!(marks(&store, "s2"), vec![("p2".to_string(), 1)]);
    assert_eq!(count(&store, "session_events", "s2"), 2);
}

/// An engine that is down leaves everything as it was; when it is back the same events go.
/// FAILS if a mark moves while the engine is down, or the events are lost.
#[test]
fn an_engine_that_is_down_is_retried_later() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", Some("p1"), 4, 10);
    let mut pusher = pusher();
    assert!(matches!(
        pusher.push_session(&store, &dead_engine(), "s1", true),
        Outcome::EngineDown(_)
    ));
    assert!(marks(&store, "s1").is_empty());
    assert_eq!(count(&store, "session_event_sent", "s1"), 0);

    let engine = TestEngine::start(Sim::new());
    assert_eq!(
        pusher.push_session(&store, &engine.engine(), "s1", true),
        Outcome::Done
    );
    assert_eq!(wire_seqs(&engine.posts()[0]), vec![1, 2, 3, 4]);
    assert_eq!(marks(&store, "s1"), vec![("p1".to_string(), 4)]);
}

/// After the engine did not answer, a look waits out the pause, then sends.
/// FAILS if the pass asks the engine during the pause, or never asks again after it.
#[test]
fn a_pass_waits_out_the_pause_after_the_engine_was_down() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", Some("p1"), 2, 10);
    let mut state = PassState::new();
    run_pass(
        &store,
        &dead_engine(),
        &mut state,
        Some(vec!["s1".into()]),
        &|_| true,
    );
    assert!(state.down_until.is_some());
    assert!(state.down_secs >= DOWN_FIRST_SECS);

    let engine = TestEngine::start(Sim::new());
    run_pass(
        &store,
        &engine.engine(),
        &mut state,
        Some(vec!["s1".into()]),
        &|_| true,
    );
    assert_eq!(engine.requests(), 0);

    state.down_until = None;
    run_pass(
        &store,
        &engine.engine(),
        &mut state,
        Some(vec!["s1".into()]),
        &|_| true,
    );
    assert_eq!(engine.posts().len(), 1);
    assert!(state.down_until.is_none());
    assert_eq!(state.down_secs, 0);
}

/// `captured_seq` moves only when the engine answers 200.
/// FAILS if a 409, a 413, a 400 or a 500 moves a mark.
#[test]
fn captured_seq_moves_only_on_a_200() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", Some("p1"), 3, 10);
    let sim = Sim::new();
    {
        let mut sim = sim.lock().unwrap();
        sim.forced.push_back((500, "{}".into()));
        sim.forced
            .push_back((400, json!({ "error": "bad" }).to_string()));
        sim.forced.push_back((413, "{}".into()));
    }
    let engine = TestEngine::start(sim);
    let mut pusher = pusher();
    assert!(matches!(
        pusher.push_session(&store, &engine.engine(), "s1", true),
        Outcome::EngineDown(_)
    ));
    assert!(marks(&store, "s1").is_empty());
    assert!(is_stuck(&pusher.push_session(
        &store,
        &engine.engine(),
        "s1",
        true
    )));
    assert!(marks(&store, "s1").is_empty());
    // 413 on a batch of three halves it to one, then the rest go one at a time: the mark moves
    // as each is taken.
    assert_eq!(
        pusher.push_session(&store, &engine.engine(), "s1", true),
        Outcome::Done
    );
    assert_eq!(marks(&store, "s1"), vec![("p1".to_string(), 3)]);
    let posts = engine.posts();
    assert_eq!(wire_seqs(&posts[3]), vec![1]);
}

/// A provider session is closed (`final`) only once its process has ended and everything is sent.
/// FAILS if a running agent's last request says final, or the end is never sent, or is sent twice.
#[test]
fn final_is_sent_after_the_process_ends() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", Some("p1"), 3, 10);
    let engine = TestEngine::start(Sim::new());
    let mut pusher = pusher();
    assert_eq!(
        pusher.push_session(&store, &engine.engine(), "s1", true),
        Outcome::Done
    );
    assert_eq!(engine.posts().len(), 1);
    assert_eq!(engine.posts()[0]["final"], json!(false));

    // The process ends: the end goes with no events.
    assert_eq!(
        pusher.push_session(&store, &engine.engine(), "s1", false),
        Outcome::Done
    );
    let posts = engine.posts();
    assert_eq!(posts.len(), 2);
    assert_eq!(posts[1]["final"], json!(true));
    assert!(wire_seqs(&posts[1]).is_empty());

    // Nothing more to say.
    assert_eq!(
        pusher.push_session(&store, &engine.engine(), "s1", false),
        Outcome::Done
    );
    assert_eq!(engine.posts().len(), 2);

    // A chat whose process had already ended sends its last batch as the final one.
    add_session(&store, "s2", 1);
    add_events(&store, "s2", Some("p2"), 2, 10);
    assert_eq!(
        pusher.push_session(&store, &engine.engine(), "s2", false),
        Outcome::Done
    );
    let posts = engine.posts();
    assert_eq!(posts.len(), 3);
    assert_eq!(posts[2]["final"], json!(true));
    assert_eq!(wire_seqs(&posts[2]), vec![1, 2]);
}

/// A chat with several provider sessions sends each on its own, numbered from 1 for that session,
/// and ends the older ones while the newest still runs.
/// FAILS if the log's session-wide seq goes to the engine, or the interleaved rows are mixed.
#[test]
fn each_provider_session_is_sent_on_its_own_with_its_own_numbers() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", Some("pa"), 2, 10);
    add_events(&store, "s1", Some("pb"), 1, 10);
    add_events(&store, "s1", Some("pa"), 1, 10);
    let engine = TestEngine::start(Sim::new());
    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "s1", true),
        Outcome::Done
    );
    let posts = engine.posts();
    assert_eq!(posts.len(), 2);
    assert_eq!(posts[0]["provider_session_id"], json!("pa"));
    assert_eq!(wire_seqs(&posts[0]), vec![1, 2, 3]);
    assert_eq!(posts[0]["final"], json!(false));
    assert_eq!(posts[1]["provider_session_id"], json!("pb"));
    assert_eq!(wire_seqs(&posts[1]), vec![1]);
    assert_eq!(posts[1]["final"], json!(true));
    assert_eq!(
        marks(&store, "s1"),
        vec![("pa".to_string(), 4), ("pb".to_string(), 3)]
    );
}

/// Rows from before the agent named its session go with the first session it names; rows with no
/// session named at all wait.
/// FAILS if the early rows are sent under an empty id, or are lost, or block the others.
#[test]
fn rows_without_a_provider_session_follow_the_one_named() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", None, 2, 10);
    let engine = TestEngine::start(Sim::new());
    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "s1", true),
        Outcome::Done
    );
    assert_eq!(engine.requests(), 0);
    add_events(&store, "s1", Some("p1"), 1, 10);
    add_events(&store, "s1", None, 1, 10);
    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "s1", true),
        Outcome::Done
    );
    let posts = engine.posts();
    assert_eq!(posts.len(), 1);
    assert_eq!(posts[0]["provider_session_id"], json!("p1"));
    assert_eq!(wire_seqs(&posts[0]), vec![1, 2, 3, 4]);
}

/// Everything the rules for deleting Watchman's own rows say, one at a time.
/// FAILS if rows are deleted before the engine says embedded and complete, while the agent runs,
/// before the keep period, with an unsent row, or if the display blocks change.
#[test]
fn rows_are_deleted_only_when_embedded_complete_idle_and_all_sent() {
    let store = store();
    add_session(&store, "s1", 0);
    add_events(&store, "s1", Some("p1"), 3, 10);
    let sim = Sim::new();
    let engine = TestEngine::start(sim.clone());
    let mut pusher = pusher();
    assert_eq!(
        pusher.push_session(&store, &engine.engine(), "s1", false),
        Outcome::Done
    );
    let keep = 7 * DAY;
    let late = 10 * DAY;
    let try_delete = |live: bool, now: i64| {
        delete_when_captured(&store, &engine.engine(), "s1", live, keep, now).unwrap()
    };

    sim.lock().unwrap().embedded = false;
    assert_eq!(try_delete(false, late), None, "not embedded");
    sim.lock().unwrap().embedded = true;
    sim.lock().unwrap().complete = false;
    assert_eq!(try_delete(false, late), None, "not complete");
    sim.lock().unwrap().complete = true;
    assert_eq!(try_delete(false, DAY), None, "not idle long enough");
    assert_eq!(try_delete(true, late), None, "the agent is running");
    add_events(&store, "s1", Some("p1"), 1, 10);
    assert_eq!(try_delete(false, late), None, "a row is not sent yet");
    assert_eq!(count(&store, "session_events", "s1"), 4);

    assert_eq!(
        pusher.push_session(&store, &engine.engine(), "s1", false),
        Outcome::Done
    );
    assert_eq!(try_delete(false, late), Some(4));
    assert_eq!(count(&store, "session_events", "s1"), 0);
    assert!(marks(&store, "s1").is_empty());

    // The display blocks and the chat itself are untouched.
    let conn = store.lock_conn().unwrap();
    let blocks: String = conn
        .query_row(
            "SELECT blocks_json FROM sessions WHERE id = 's1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(blocks, "[{\"id\":\"b1\"}]");
    // What the engine holds is still counted: the chat's next row is the one after it.
    let (through_seq, through_ordinal): (i64, i64) = conn
        .query_row(
            "SELECT through_seq, through_ordinal FROM session_event_sent WHERE session_id = 's1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((through_seq, through_ordinal), (0, 4));
    drop(conn);

    add_events(&store, "s1", Some("p1"), 2, 10);
    assert_eq!(
        pusher.push_session(&store, &engine.engine(), "s1", false),
        Outcome::Done
    );
    let posts = engine.posts();
    assert_eq!(wire_seqs(posts.last().unwrap()), vec![5, 6]);
    assert_eq!(marks(&store, "s1"), vec![("p1".to_string(), 2)]);
}

/// A chat the owner closed is removed by the existing close flow, and its log rows and the
/// sender's marks go with it.
/// FAILS if a closed chat leaves log rows, marks or sender state behind.
#[test]
fn a_closed_chat_takes_its_rows_and_marks_with_it() {
    let store = store();
    add_session(&store, "s1", 1);
    add_events(&store, "s1", Some("p1"), 2, 10);
    let engine = TestEngine::start(Sim::new());
    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "s1", false),
        Outcome::Done
    );
    assert_eq!(count(&store, "session_event_sent", "s1"), 1);
    {
        let conn = store.lock_conn().unwrap();
        crate::session_store::delete_session(&conn, "s1").unwrap();
    }
    assert_eq!(count(&store, "session_events", "s1"), 0);
    assert_eq!(count(&store, "session_event_capture", "s1"), 0);
    assert_eq!(count(&store, "session_event_sent", "s1"), 0);
}

/// A row that arrives after the engine was asked is not covered by what was checked.
/// FAILS if rows are deleted although a newer one exists.
#[test]
fn nothing_is_deleted_when_a_newer_row_arrived() {
    let store = store();
    add_session(&store, "s1", 0);
    add_events(&store, "s1", Some("p1"), 3, 10);
    let conn = store.lock_conn().unwrap();
    assert_eq!(delete_captured(&conn, "s1", 2).unwrap(), 0);
    let rows: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM session_events WHERE session_id = 's1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(rows, 3);
}

/// With sending off nothing leaves Watchman and nothing is deleted; the settings are kept.
/// FAILS if the pass asks the engine while sending is off, or a setting does not read back.
#[test]
fn sending_can_be_switched_off() {
    let store = store();
    add_session(&store, "s1", 0);
    add_events(&store, "s1", Some("p1"), 2, 10);
    {
        let conn = store.lock_conn().unwrap();
        assert_eq!(
            load_settings(&conn),
            CaptureSettings {
                send: true,
                keep_days: 7
            }
        );
        save_settings(
            &conn,
            CaptureSettings {
                send: false,
                keep_days: 3,
            },
        )
        .unwrap();
        assert_eq!(
            load_settings(&conn),
            CaptureSettings {
                send: false,
                keep_days: 3
            }
        );
    }
    let engine = TestEngine::start(Sim::new());
    let mut state = PassState::new();
    run_pass(&store, &engine.engine(), &mut state, None, &|_| false);
    assert_eq!(engine.requests(), 0);
    assert_eq!(count(&store, "session_events", "s1"), 2);

    let conn = store.lock_conn().unwrap();
    save_settings(
        &conn,
        CaptureSettings {
            send: true,
            keep_days: 0,
        },
    )
    .unwrap();
    assert_eq!(load_settings(&conn).keep_days, 1);
    drop(conn);
    run_pass(&store, &engine.engine(), &mut state, None, &|_| false);
    assert_eq!(engine.posts().len(), 1);
}

// ---------------------------------------------------------------- which agents are sent

fn add_agent_events(
    store: &SessionStore,
    session: &str,
    agent: &str,
    provider: &str,
    count: usize,
) {
    let conn = store.lock_conn().unwrap();
    let events: Vec<NewEvent> = (0..count)
        .map(|_| {
            let mut one = event(session, Some(provider), 10);
            one.agent = agent.to_string();
            one
        })
        .collect();
    append(&conn, &events).unwrap();
}

fn unlisted_is_ready(agent: &str) -> bool {
    agent == "claude" || agent == "unlisted-agent"
}

/// The engine reads only the agents in the sent set. A chat of an agent outside it stays in the
/// log: nothing is sent, so the engine does not claim its provider session, and the clean-up pass
/// deletes nothing, while a Claude chat goes out and is deleted as before; a chat that used both
/// sends the Claude part and keeps everything while the unlisted part is unsent.
/// FAILS if a row of an unlisted agent is posted, or deleted, or a Claude row is not.
#[test]
fn only_agents_in_the_sent_set_are_sent_and_deleted() {
    let store = store();
    add_session(&store, "unlisted-chat", 0);
    add_agent_events(&store, "unlisted-chat", "unlisted-agent", "thr_1", 3);
    add_session(&store, "claude-chat", 0);
    add_agent_events(&store, "claude-chat", "claude", "c1", 2);
    add_session(&store, "both", 0);
    add_agent_events(&store, "both", "claude", "c2", 2);
    add_agent_events(&store, "both", "unlisted-agent", "thr_2", 2);
    let engine = TestEngine::start(Sim::new());
    let mut pusher = pusher();

    for id in ["unlisted-chat", "claude-chat", "both"] {
        assert_eq!(
            pusher.push_session(&store, &engine.engine(), id, false),
            Outcome::Done
        );
    }
    let providers: Vec<String> = engine
        .posts()
        .iter()
        .map(|post| post["provider_session_id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(
        providers,
        vec!["c1".to_string(), "c2".to_string()],
        "no unlisted session is sent"
    );
    assert!(marks(&store, "unlisted-chat").is_empty());

    let late = 10 * DAY;
    let delete = |id: &str| {
        delete_when_captured(&store, &engine.engine(), id, false, 7 * DAY, late).unwrap()
    };
    assert_eq!(
        delete("unlisted-chat"),
        None,
        "nothing is sent, so nothing is deleted"
    );
    assert_eq!(
        delete("both"),
        None,
        "an unsent part keeps the whole chat's rows"
    );
    assert_eq!(count(&store, "session_events", "unlisted-chat"), 3);
    assert_eq!(count(&store, "session_events", "both"), 4);
    assert_eq!(delete("claude-chat"), Some(2));
    assert_eq!(count(&store, "session_events", "claude-chat"), 0);
}

/// Adding an agent to the set sends the rows it already logged, from the first.
/// FAILS if the rows of a newly added agent are not sent.
#[test]
fn adding_an_agent_to_the_set_sends_its_rows() {
    let store = store();
    add_session(&store, "unlisted-chat", 0);
    add_agent_events(&store, "unlisted-chat", "unlisted-agent", "thr_1", 3);
    let engine = TestEngine::start(Sim::new());

    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "unlisted-chat", false),
        Outcome::Done
    );
    assert_eq!(engine.posts().len(), 0);

    let mut widened = pusher().with_ready(unlisted_is_ready);
    assert_eq!(
        widened.push_session(&store, &engine.engine(), "unlisted-chat", false),
        Outcome::Done
    );
    let posts = engine.posts();
    assert_eq!(posts.len(), 1);
    assert_eq!(posts[0]["agent"], json!("unlisted-agent"));
    assert_eq!(wire_seqs(&posts[0]), vec![1, 2, 3]);
}

/// Every agent the window logs a chat for is sent to the engine, Codex among them, and an agent
/// that is not listed (or `agy`, a name Watchman never logs under) is not.
/// FAILS if a listed agent is not sent, an unlisted one is, or a Codex chat is not posted and
/// deleted like a Claude one.
#[test]
fn every_logged_agent_is_sent_and_a_codex_chat_is_posted_and_deleted() {
    for agent in [
        "claude",
        "codex",
        "cursor",
        "grok",
        "opencode",
        "pi",
        "omp",
        "fx",
        "hermes",
        "incode",
        "antigravity",
    ] {
        assert!(
            crate::session_events::sent_to_memory(agent),
            "{agent} is sent"
        );
    }
    for agent in ["unlisted-agent", "agy", "local", ""] {
        assert!(
            !crate::session_events::sent_to_memory(agent),
            "{agent:?} is not sent"
        );
    }

    let store = store();
    add_session(&store, "codex-chat", 0);
    add_agent_events(&store, "codex-chat", "codex", "thr_1", 3);
    let engine = TestEngine::start(Sim::new());
    assert_eq!(
        pusher().push_session(&store, &engine.engine(), "codex-chat", false),
        Outcome::Done
    );
    let posts = engine.posts();
    assert_eq!(posts.len(), 1);
    assert_eq!(posts[0]["agent"], json!("codex"));
    assert_eq!(wire_seqs(&posts[0]), vec![1, 2, 3]);

    let late = 10 * DAY;
    let deleted =
        delete_when_captured(&store, &engine.engine(), "codex-chat", false, 7 * DAY, late).unwrap();
    assert_eq!(deleted, Some(3));
    assert_eq!(count(&store, "session_events", "codex-chat"), 0);
}

/// Each event on the wire carries `text` (the plain text of the row, or null) beside the payload,
/// which is exactly the stored line.
/// FAILS if `text` is missing, null where the row has text, or the payload changes.
#[test]
fn each_event_carries_its_text_beside_the_unchanged_payload() {
    let store = store();
    add_session(&store, "s1", 0);
    {
        let conn = store.lock_conn().unwrap();
        let mut with_text = event("s1", Some("p1"), 10);
        with_text.draft.text = Some("the reply".to_string());
        let without = event("s1", Some("p1"), 10);
        let payloads = (
            with_text.draft.payload.clone(),
            without.draft.payload.clone(),
        );
        append(&conn, &[with_text, without]).unwrap();
        drop(conn);
        let engine = TestEngine::start(Sim::new());
        assert_eq!(
            pusher().push_session(&store, &engine.engine(), "s1", true),
            Outcome::Done
        );
        let events = engine.posts()[0]["events"].as_array().unwrap().clone();
        assert_eq!(events[0]["text"], json!("the reply"));
        assert_eq!(events[1]["text"], Value::Null);
        assert_eq!(events[0]["payload"], json!(payloads.0));
        assert_eq!(events[1]["payload"], json!(payloads.1));
    }
}
