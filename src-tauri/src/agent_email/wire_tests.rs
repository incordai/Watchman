// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use super::*;
use std::io::Cursor;
use std::sync::Mutex;

/// A server that has said everything in `script` before it is asked, and keeps what it was sent.
struct Scripted {
    input: Cursor<Vec<u8>>,
    sent: Arc<Mutex<Vec<u8>>>,
}

impl Read for Scripted {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.input.read(buf)
    }
}

impl Write for Scripted {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.sent.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn conn(script: &str) -> (Conn, Arc<Mutex<Vec<u8>>>) {
    let sent = Arc::new(Mutex::new(Vec::new()));
    let stream = Scripted {
        input: Cursor::new(script.as_bytes().to_vec()),
        sent: Arc::clone(&sent),
    };
    (Conn::scripted(Box::new(stream), "mail.example"), sent)
}

fn sent_text(sent: &Arc<Mutex<Vec<u8>>>) -> String {
    String::from_utf8_lossy(&sent.lock().unwrap()).into_owned()
}

/// A stand-in secret, made at run time (never a literal credential in the source).
fn secret() -> String {
    ["sample", "value", "for", "tests"].join("-")
}

fn login() -> Login {
    Login {
        user: "me@mail.example".into(),
        password: secret(),
    }
}

fn message<'a>() -> Outgoing<'a> {
    Outgoing {
        from: "me@mail.example",
        from_name: "Support",
        to: "me+wm-1@mail.example",
        subject: "Watchman test",
        body: "Hello\n.dot line",
    }
}

#[test]
fn smtp_signs_in_with_plain_after_starttls_and_sends_a_dot_stuffed_message() {
    let (mut c, sent) = conn("220 hi\r\n250-mail.example\r\n250 STARTTLS\r\n220 go\r\n250-mail.example\r\n250 AUTH PLAIN LOGIN\r\n235 ok\r\n250 ok\r\n250 ok\r\n354 go\r\n250 queued\r\n");
    send_over(&mut c, Security::StartTls, Some(&login()), &message()).expect("sent");
    let text = sent_text(&sent);
    let order: Vec<&str> = text
        .lines()
        .filter(|l| l.starts_with(char::is_uppercase))
        .take(6)
        .collect();
    assert_eq!(
        &order[..3],
        ["EHLO localhost", "STARTTLS", "EHLO localhost"]
    );
    assert!(order[3].starts_with("AUTH PLAIN "));
    assert!(
        !text.contains(&secret()),
        "the password never goes as plain text"
    );
    assert!(
        text.contains("MAIL FROM:<me@mail.example>\r\nRCPT TO:<me+wm-1@mail.example>\r\nDATA\r\n")
    );
    assert!(text.contains("From: \"Support\" <me@mail.example>\r\n"));
    assert!(text.contains("\r\nHello\r\n..dot line\r\n.\r\n"), "{text}");
}

#[test]
fn smtp_falls_back_to_login_and_a_refusal_never_carries_the_password() {
    let echo = base64::engine::general_purpose::STANDARD.encode(secret());
    let script = format!("220 hi\r\n250-mail.example\r\n250 AUTH LOGIN\r\n334 VXNlcm5hbWU6\r\n334 UGFzc3dvcmQ6\r\n535 bad {echo} {}\r\n", secret());
    let (mut c, _) = conn(&script);
    let error = send_over(&mut c, Security::Tls, Some(&login()), &message()).unwrap_err();
    assert!(
        error.contains("535") && error.contains("sign in"),
        "{error}"
    );
    assert!(
        !error.contains(&secret()) && !error.contains(&echo),
        "{error}"
    );
}

#[test]
fn smtp_says_plainly_when_the_server_will_not_send_from_the_address() {
    let (mut c, _) = conn("220 hi\r\n250 mail.example\r\n235 ok\r\n553 5.7.1 Sender address rejected: not owned by user\r\n");
    let error = send_over(&mut c, Security::Tls, Some(&login()), &message()).unwrap_err();
    assert!(
        error.contains("send from this address") && error.contains("553"),
        "{error}"
    );
}

#[test]
fn a_password_is_never_sent_without_a_secure_connection() {
    let (mut c, sent) = conn("220 hi\r\n");
    assert!(send_over(&mut c, Security::Plain, Some(&login()), &message()).is_err());
    assert!(sent_text(&sent).is_empty());
    let (c, sent) = conn("* OK hi\r\n");
    assert!(Imap::over(c, Security::Plain, &login(), "INBOX").is_err());
    assert!(sent_text(&sent).is_empty());
}

#[test]
fn an_address_with_line_breaks_quotes_or_brackets_is_refused() {
    for bad in [
        "a@b",
        "a\r\nRCPT TO:<x@y.example>@b.example",
        "\"a\"@b.example",
        "<a@b.example>",
        "a@b.example,c@d.example",
        "@b.example",
        "a@.example",
    ] {
        assert!(clean_address(bad).is_err(), "{bad:?}");
    }
    assert!(clean_address("me+wm-1@mail.example").is_ok());
}

const IMAP_OPEN: &str = "* OK ready\r\n* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\nw1 OK done\r\n+ \r\nw2 OK signed in\r\n* CAPABILITY IMAP4rev1 UIDPLUS\r\nw3 OK done\r\n* 3 EXISTS\r\nw4 OK selected\r\n";

#[test]
fn imap_signs_in_finds_reads_and_removes_only_the_messages_asked_for() {
    let raw = "From: App <a@app.example>\r\nSubject: Code\r\n\r\nYour code is 1234\r\n";
    let header = "From: App <a@app.example>\r\nSubject: Code\r\n\r\n";
    let script = format!(
        "{IMAP_OPEN}* SEARCH 7 9\r\nw5 OK\r\n* 1 FETCH (UID 7 BODY[HEADER.FIELDS (FROM SUBJECT)] {{{}}}\r\n{header})\r\n* 2 FETCH (UID 9 BODY[HEADER.FIELDS (FROM SUBJECT)] {{0}}\r\n)\r\nw6 OK\r\n* 1 FETCH (UID 7 BODY[] {{{}}}\r\n{raw})\r\nw7 OK\r\nw8 OK\r\nw9 OK\r\n* BYE\r\nw10 OK\r\n",
        header.len(),
        raw.len()
    );
    let (c, sent) = conn(&script);
    let mut imap = Imap::over(c, Security::Tls, &login(), "INBOX").expect("signed in");
    let uids = imap.search_to("me+wm-1@mail.example").unwrap();
    assert_eq!(uids, vec![7, 9]);
    let headers = imap.headers(&uids).unwrap();
    assert_eq!(headers.len(), 2);
    assert_eq!(headers[0], (7, header.as_bytes().to_vec()));
    assert_eq!(imap.message(7).unwrap().unwrap(), raw.as_bytes());
    imap.remove(&[7]).unwrap();
    imap.logout();
    let text = sent_text(&sent);
    assert!(text.contains("w2 AUTHENTICATE PLAIN\r\n"));
    assert!(!text.contains(&secret()));
    assert!(text
        .contains("w5 UID SEARCH OR TO \"me+wm-1@mail.example\" CC \"me+wm-1@mail.example\"\r\n"));
    assert!(
        text.contains("w8 UID STORE 7 +FLAGS.SILENT (\\Deleted)\r\nw9 UID EXPUNGE 7\r\n"),
        "{text}"
    );
}

#[test]
fn imap_without_uidplus_only_marks_the_messages() {
    let script = "* OK ready\r\n* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\nw1 OK\r\n+ \r\nw2 OK\r\n* CAPABILITY IMAP4rev1\r\nw3 OK\r\nw4 OK\r\nw5 OK\r\n";
    let (c, sent) = conn(script);
    let mut imap = Imap::over(c, Security::Tls, &login(), "INBOX").unwrap();
    imap.remove(&[3]).unwrap();
    assert!(
        !sent_text(&sent).contains("EXPUNGE"),
        "never a plain EXPUNGE, which removes other marked mail"
    );
}

#[test]
fn imap_refused_sign_in_says_so_without_the_password() {
    let script = format!(
        "* OK ready\r\n* CAPABILITY IMAP4rev1\r\nw1 OK\r\nw2 NO [AUTHENTICATIONFAILED] bad {}\r\n",
        secret()
    );
    let (c, sent) = conn(&script);
    let error = Imap::over(c, Security::Tls, &login(), "INBOX")
        .err()
        .expect("refused");
    assert!(
        error.contains("sign in") && !error.contains(&secret()),
        "{error}"
    );
    // LOGIN carries the password inside the secure connection; it is the only place it goes.
    assert!(sent_text(&sent).contains("w2 LOGIN \"me@mail.example\" "));
}
