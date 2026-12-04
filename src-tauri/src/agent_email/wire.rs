// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! SMTP AND IMAP, THE SMALL PARTS THE OWNER'S MAIL SERVER IS REACHED WITH (`server.rs`; the owner, 2026-11-22). SMTP sends one
//! message (the Settings test, an owner-approved reply, the local server's round trip); IMAP signs in, finds the messages sent to
//! an address, reads them and removes them. Over TLS from the start ("tls", ports 465 and 993) or after STARTTLS ("starttls", 587
//! and 143); a password is never sent before the connection is secret. "plain" is only for the mail server on this machine
//! (Mailpit), which takes no login.
//!
//! TLS is rustls as ureq carries it (`ureq::rustls`, ring) with the Mozilla roots of `webpki-roots`, the trust ureq's own HTTPS
//! uses. A password goes only inside AUTH PLAIN / AUTH LOGIN / AUTHENTICATE PLAIN (base64) or IMAP LOGIN, never into an error:
//! every error is our words or the server's with the secrets cut out ([`scrub`]).
//!
//! Called by `server.rs` and `provider.rs`. Tests drive both clients over a scripted stream (`wire_tests.rs`).

use base64::Engine;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use ureq::rustls;

/// How long a connection may take to open, and one read or write, in seconds.
const CONNECT_SECS: u64 = 15;
const IO_SECS: u64 = 25;
/// The longest line read, and the largest literal (a whole message), in bytes.
const LINE_MAX: u64 = 64 * 1024;
const LITERAL_MAX: usize = 4_000_000;
/// The most of a server's answer put in an error, in characters.
const SAID_MAX: usize = 240;

/// How a connection is made secret.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Security {
    /// TLS from the first byte.
    Tls,
    /// Plain, then STARTTLS before anything else is sent.
    StartTls,
    /// Never secret: only the mail server on this machine, which takes no login.
    Plain,
}

impl Security {
    /// What the owner chose in Settings: "tls" or "starttls" (never plain for a server off this machine).
    pub(crate) fn parse(word: &str) -> Result<Self, String> {
        match word {
            "tls" => Ok(Self::Tls),
            "starttls" => Ok(Self::StartTls),
            _ => Err("The security must be TLS or STARTTLS".into()),
        }
    }
}

/// Where a server is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Door {
    pub(crate) host: String,
    pub(crate) port: u16,
    pub(crate) security: Security,
}

/// A user and password. No `Debug`: the password never prints.
pub(crate) struct Login {
    pub(crate) user: String,
    pub(crate) password: String,
}

/// What a connection reads from and writes to.
#[cfg(test)]
pub(crate) trait Stream: Read + Write + Send {}
#[cfg(test)]
impl<T: Read + Write + Send> Stream for T {}

enum Link {
    Tcp(TcpStream),
    Tls(Box<rustls::StreamOwned<rustls::ClientConnection, TcpStream>>),
    /// Scripted, for tests.
    #[cfg(test)]
    Other(Box<dyn Stream>),
}

impl Read for Link {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Link::Tcp(s) => s.read(buf),
            Link::Tls(s) => s.read(buf),
            #[cfg(test)]
            Link::Other(s) => s.read(buf),
        }
    }
}

impl Write for Link {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            Link::Tcp(s) => s.write(buf),
            Link::Tls(s) => s.write(buf),
            #[cfg(test)]
            Link::Other(s) => s.write(buf),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Link::Tcp(s) => s.flush(),
            Link::Tls(s) => s.flush(),
            #[cfg(test)]
            Link::Other(s) => s.flush(),
        }
    }
}

fn tls_config() -> Result<Arc<rustls::ClientConfig>, String> {
    static CONFIG: OnceLock<Result<Arc<rustls::ClientConfig>, String>> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            let roots = rustls::RootCertStore {
                roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
            };
            rustls::ClientConfig::builder_with_provider(Arc::new(
                rustls::crypto::ring::default_provider(),
            ))
            .with_safe_default_protocol_versions()
            .map(|builder| Arc::new(builder.with_root_certificates(roots).with_no_client_auth()))
            .map_err(|e| format!("secure connections are not available: {e}"))
        })
        .clone()
}

/// `tcp` made secret for `host`, the handshake done (so a bad certificate is said here, not at the first read).
fn secure(tcp: TcpStream, host: &str) -> Result<Link, String> {
    let name = rustls::pki_types::ServerName::try_from(host.to_string())
        .map_err(|_| format!("{host} is not a server name"))?;
    let connection = rustls::ClientConnection::new(tls_config()?, name)
        .map_err(|e| format!("the secure connection to {host} failed: {e}"))?;
    let mut stream = rustls::StreamOwned::new(connection, tcp);
    while stream.conn.is_handshaking() {
        stream
            .conn
            .complete_io(&mut stream.sock)
            .map_err(|e| format!("the secure connection to {host} failed: {e}"))?;
    }
    Ok(Link::Tls(Box::new(stream)))
}

/// One connection, read a line at a time.
pub(crate) struct Conn {
    reader: Option<BufReader<Link>>,
    host: String,
    /// Cut out of every error this connection gives.
    secrets: Vec<String>,
}

impl Conn {
    /// Opens a connection to `door`; a TLS door is made secret at once.
    pub(crate) fn open(door: &Door) -> Result<Self, String> {
        let host = door.host.as_str();
        let address = (host, door.port)
            .to_socket_addrs()
            .map_err(|_| format!("{host} could not be found"))?
            .next()
            .ok_or_else(|| format!("{host} could not be found"))?;
        let tcp = TcpStream::connect_timeout(&address, Duration::from_secs(CONNECT_SECS))
            .map_err(|e| format!("{host}:{} could not be reached: {}", door.port, e.kind()))?;
        tcp.set_read_timeout(Some(Duration::from_secs(IO_SECS)))
            .map_err(|e| e.to_string())?;
        tcp.set_write_timeout(Some(Duration::from_secs(IO_SECS)))
            .map_err(|e| e.to_string())?;
        let link = if door.security == Security::Tls {
            secure(tcp, host)?
        } else {
            Link::Tcp(tcp)
        };
        Ok(Self {
            reader: Some(BufReader::new(link)),
            host: host.to_string(),
            secrets: Vec::new(),
        })
    }

    /// A connection over `stream`, for tests.
    #[cfg(test)]
    pub(crate) fn scripted(stream: Box<dyn Stream>, host: &str) -> Self {
        Self {
            reader: Some(BufReader::new(Link::Other(stream))),
            host: host.to_string(),
            secrets: Vec::new(),
        }
    }

    fn reader(&mut self) -> Result<&mut BufReader<Link>, String> {
        self.reader
            .as_mut()
            .ok_or_else(|| "the connection is closed".to_string())
    }

    /// Words that are never put in an error from here on.
    pub(crate) fn keep_secret(&mut self, secret: &str) {
        if !secret.is_empty() {
            self.secrets.push(secret.to_string());
        }
    }

    /// The server's words, short, with the secrets cut out.
    pub(crate) fn said(&self, text: &str) -> String {
        scrub(text.trim(), &self.secrets)
            .chars()
            .take(SAID_MAX)
            .collect()
    }

    /// Makes the plain connection secret (after STARTTLS was accepted).
    fn upgrade(&mut self) -> Result<(), String> {
        let reader = self
            .reader
            .take()
            .ok_or_else(|| "the connection is closed".to_string())?;
        // A scripted stream has its whole script read ahead; it stays as it is.
        #[cfg(test)]
        if matches!(reader.get_ref(), Link::Other(_)) {
            self.reader = Some(reader);
            return Ok(());
        }
        if !reader.buffer().is_empty() {
            return Err(format!(
                "{} sent data before the secure connection began",
                self.host
            ));
        }
        match reader.into_inner() {
            Link::Tcp(tcp) => {
                self.reader = Some(BufReader::new(secure(tcp, &self.host)?));
                Ok(())
            }
            Link::Tls(_) => Err("the connection is already secure".into()),
            #[cfg(test)]
            Link::Other(_) => Err("the connection is already secure".into()),
        }
    }

    pub(crate) fn write_line(&mut self, line: &str) -> Result<(), String> {
        let host = self.host.clone();
        let writer = self.reader()?.get_mut();
        writer
            .write_all(line.as_bytes())
            .and_then(|_| writer.write_all(b"\r\n"))
            .and_then(|_| writer.flush())
            .map_err(|e| format!("{host} stopped answering: {}", e.kind()))
    }

    fn write_raw(&mut self, bytes: &[u8]) -> Result<(), String> {
        let host = self.host.clone();
        let writer = self.reader()?.get_mut();
        writer
            .write_all(bytes)
            .and_then(|_| writer.flush())
            .map_err(|e| format!("{host} stopped answering: {}", e.kind()))
    }

    /// One line, without its line break. An empty read is the server closing the connection.
    pub(crate) fn read_line(&mut self) -> Result<String, String> {
        let host = self.host.clone();
        let mut bytes = Vec::new();
        let read = self
            .reader()?
            .by_ref()
            .take(LINE_MAX)
            .read_until(b'\n', &mut bytes)
            .map_err(|e| format!("{host} stopped answering: {}", e.kind()))?;
        if read == 0 {
            return Err(format!("{host} closed the connection"));
        }
        Ok(String::from_utf8_lossy(&bytes)
            .trim_end_matches(['\r', '\n'])
            .to_string())
    }

    fn read_exact(&mut self, count: usize) -> Result<Vec<u8>, String> {
        let host = self.host.clone();
        let mut bytes = vec![0; count];
        self.reader()?
            .read_exact(&mut bytes)
            .map_err(|e| format!("{host} stopped answering: {}", e.kind()))?;
        Ok(bytes)
    }
}

/// `text` with every secret, and its base64, replaced.
pub(crate) fn scrub(text: &str, secrets: &[String]) -> String {
    let mut out = text.to_string();
    for secret in secrets.iter().filter(|s| !s.is_empty()) {
        out = out.replace(secret.as_str(), "[hidden]");
        out = out.replace(&b64(secret.as_bytes()), "[hidden]");
    }
    out
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// An address that can go in an SMTP or IMAP command: one line, no quotes or brackets, a dot in its domain.
pub(crate) fn clean_address(address: &str) -> Result<&str, String> {
    let ok = address.len() <= 320
        && address.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty()
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
                && !domain.contains('@')
        })
        && address.chars().all(|c| {
            c.is_ascii_graphic()
                && !matches!(
                    c,
                    '<' | '>' | '"' | '\\' | '(' | ')' | ',' | ';' | '[' | ']'
                )
        });
    ok.then_some(address)
        .ok_or_else(|| format!("{address:?} is not an email address that can be used"))
}

/* ── SMTP ───────────────────────────────────────────────────────────────── */

/// One message to send.
pub(crate) struct Outgoing<'a> {
    pub(crate) from: &'a str,
    /// The sender's name, shown beside the address; may be empty.
    pub(crate) from_name: &'a str,
    pub(crate) to: &'a str,
    pub(crate) subject: &'a str,
    pub(crate) body: &'a str,
}

/// A reply: its code and its lines' text.
fn smtp_reply(conn: &mut Conn) -> Result<(u16, Vec<String>), String> {
    let mut lines = Vec::new();
    loop {
        let line = conn.read_line()?;
        let code = line
            .get(..3)
            .and_then(|c| c.parse::<u16>().ok())
            .ok_or_else(|| {
                format!(
                    "the mail server gave an answer that is not SMTP: {}",
                    conn.said(&line)
                )
            })?;
        lines.push(line.get(4..).unwrap_or("").to_string());
        if line.as_bytes().get(3) != Some(&b'-') {
            return Ok((code, lines));
        }
    }
}

fn smtp_expect(conn: &mut Conn, class: u16, what: &str) -> Result<Vec<String>, String> {
    let (code, lines) = smtp_reply(conn)?;
    if code / 100 == class {
        Ok(lines)
    } else {
        Err(format!(
            "the mail server refused to {what} ({code} {})",
            conn.said(&lines.join(" "))
        ))
    }
}

/// Sends `line` and wants a reply in the `class` hundreds (2 or 3); `what` names the step in an error.
fn smtp_step(conn: &mut Conn, line: &str, class: u16, what: &str) -> Result<Vec<String>, String> {
    conn.write_line(line)?;
    smtp_expect(conn, class, what)
}

/// Sends one message through `door`, signed in with `login` when given.
pub(crate) fn send(door: &Door, login: Option<&Login>, message: &Outgoing) -> Result<(), String> {
    let mut conn = Conn::open(door)?;
    send_over(&mut conn, door.security, login, message)
}

pub(crate) fn send_over(
    conn: &mut Conn,
    security: Security,
    login: Option<&Login>,
    message: &Outgoing,
) -> Result<(), String> {
    if let Some(login) = login {
        conn.keep_secret(&login.password);
        conn.keep_secret(&format!("\0{}\0{}", login.user, login.password));
        if security == Security::Plain {
            return Err("A password is never sent over a connection that is not secure".into());
        }
    }
    let from = clean_address(message.from)?;
    let to = clean_address(message.to)?;
    smtp_expect(conn, 2, "greet")?;
    let mut offered = smtp_step(conn, "EHLO localhost", 2, "greet")?;
    if security == Security::StartTls {
        smtp_step(conn, "STARTTLS", 2, "start a secure connection")?;
        conn.upgrade()?;
        offered = smtp_step(conn, "EHLO localhost", 2, "greet")?;
    }
    if let Some(login) = login {
        let mechanisms: Vec<String> = offered
            .iter()
            .filter_map(|line| {
                line.to_ascii_uppercase()
                    .strip_prefix("AUTH")
                    .map(|rest| rest.trim_start_matches(['=', ' ']).to_string())
            })
            .flat_map(|rest| {
                rest.split_whitespace()
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .collect();
        if mechanisms.iter().any(|m| m == "PLAIN") || mechanisms.is_empty() {
            let token = b64(format!("\0{}\0{}", login.user, login.password).as_bytes());
            smtp_step(
                conn,
                &format!("AUTH PLAIN {token}"),
                2,
                "sign in (check the user and password)",
            )?;
        } else if mechanisms.iter().any(|m| m == "LOGIN") {
            smtp_step(conn, "AUTH LOGIN", 3, "sign in")?;
            smtp_step(
                conn,
                &b64(login.user.as_bytes()),
                3,
                "sign in (check the user)",
            )?;
            smtp_step(
                conn,
                &b64(login.password.as_bytes()),
                2,
                "sign in (check the user and password)",
            )?;
        } else {
            return Err(
                "The mail server offers no sign-in Watchman can use (PLAIN or LOGIN)".into(),
            );
        }
    }
    smtp_step(
        conn,
        &format!("MAIL FROM:<{from}>"),
        2,
        "send from this address (the account may not own it)",
    )?;
    smtp_step(conn, &format!("RCPT TO:<{to}>"), 2, "take the recipient")?;
    smtp_step(conn, "DATA", 3, "take the message")?;
    conn.write_raw(message_bytes(message, from, to).as_bytes())?;
    smtp_expect(conn, 2, "send the message")?;
    let _ = conn.write_line("QUIT");
    Ok(())
}

/// A header word, RFC 2047-encoded when it is not plain ASCII; never with a line break in it.
fn header_word(text: &str) -> String {
    let flat = text.replace(['\r', '\n'], " ");
    if flat.is_ascii() {
        flat
    } else {
        format!("=?utf-8?B?{}?=", b64(flat.as_bytes()))
    }
}

/// The message as sent: headers, a UTF-8 text body with its lines' leading dots doubled, and the closing dot.
fn message_bytes(message: &Outgoing, from: &str, to: &str) -> String {
    let name = message.from_name.trim();
    let sender = if name.is_empty() {
        format!("<{from}>")
    } else {
        format!("\"{}\" <{from}>", header_word(name).replace('"', "'"))
    };
    let mut out = format!(
        "From: {sender}\r\nTo: <{to}>\r\nSubject: {}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n",
        header_word(message.subject)
    );
    for line in message.body.replace("\r\n", "\n").split('\n') {
        if line.starts_with('.') {
            out.push('.');
        }
        out.push_str(line);
        out.push_str("\r\n");
    }
    out.push_str(".\r\n");
    out
}

/* ── IMAP ───────────────────────────────────────────────────────────────── */

/// One untagged answer (`* ...`): its text and the literals that came inside it.
#[derive(Debug, Default)]
pub(crate) struct Untagged {
    pub(crate) text: String,
    pub(crate) literals: Vec<Vec<u8>>,
}

/// A signed-in IMAP connection with one folder open.
pub(crate) struct Imap {
    conn: Conn,
    next_tag: u32,
    capabilities: Vec<String>,
}

/// An IMAP quoted string.
fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// A literal's size at the end of a line (`{123}` or `{123+}`).
fn literal_size(line: &str) -> Option<usize> {
    let inner = line.strip_suffix('}')?;
    let open = inner.rfind('{')?;
    inner[open + 1..].trim_end_matches('+').parse().ok()
}

impl Imap {
    /// Connects, makes the connection secret, signs in and opens `folder`.
    pub(crate) fn open(door: &Door, login: &Login, folder: &str) -> Result<Self, String> {
        Self::over(Conn::open(door)?, door.security, login, folder)
    }

    pub(crate) fn over(
        mut conn: Conn,
        security: Security,
        login: &Login,
        folder: &str,
    ) -> Result<Self, String> {
        conn.keep_secret(&login.password);
        conn.keep_secret(&format!("\0{}\0{}", login.user, login.password));
        if security == Security::Plain {
            return Err("A password is never sent over a connection that is not secure".into());
        }
        let greeting = conn.read_line()?;
        if !greeting.starts_with("* OK") {
            return Err(format!(
                "the mail server would not talk: {}",
                conn.said(&greeting)
            ));
        }
        let mut imap = Self {
            conn,
            next_tag: 0,
            capabilities: Vec::new(),
        };
        if security == Security::StartTls {
            imap.run("STARTTLS", "start a secure connection")?;
            imap.conn.upgrade()?;
        }
        imap.read_capabilities()?;
        if imap.capabilities.iter().any(|c| c == "AUTH=PLAIN") {
            imap.authenticate_plain(login)?;
        } else if imap.capabilities.iter().any(|c| c == "LOGINDISABLED") {
            return Err("The mail server offers no sign-in Watchman can use".into());
        } else {
            if !login.password.is_ascii()
                || !login.user.is_ascii()
                || login.password.contains(['\r', '\n'])
            {
                return Err("This mail server cannot take a user or password with letters outside plain English".into());
            }
            let command = format!("LOGIN {} {}", quoted(&login.user), quoted(&login.password));
            imap.run(&command, "sign in (check the user and password)")?;
        }
        // What the server can do may change once signed in.
        imap.read_capabilities()?;
        imap.run(&format!("SELECT {}", quoted(folder)), "open the folder")?;
        Ok(imap)
    }

    fn read_capabilities(&mut self) -> Result<(), String> {
        let answers = self.run("CAPABILITY", "say what it can do")?;
        self.capabilities = answers
            .iter()
            .filter_map(|a| a.text.strip_prefix("CAPABILITY "))
            .flat_map(|c| {
                c.split_whitespace()
                    .map(|w| w.to_ascii_uppercase())
                    .collect::<Vec<_>>()
            })
            .collect();
        Ok(())
    }

    fn authenticate_plain(&mut self, login: &Login) -> Result<(), String> {
        let tag = self.tag();
        self.conn.write_line(&format!("{tag} AUTHENTICATE PLAIN"))?;
        let go_on = self.conn.read_line()?;
        if !go_on.starts_with('+') {
            return Err(format!(
                "the mail server refused to sign in: {}",
                self.conn.said(&go_on)
            ));
        }
        self.conn.write_line(&b64(
            format!("\0{}\0{}", login.user, login.password).as_bytes()
        ))?;
        self.finish(&tag, "sign in (check the user and password)")
            .map(|_| ())
    }

    fn tag(&mut self) -> String {
        self.next_tag += 1;
        format!("w{}", self.next_tag)
    }

    /// Runs `command` and gives its untagged answers; `Err` naming `what` when the server says NO or BAD.
    pub(crate) fn run(&mut self, command: &str, what: &str) -> Result<Vec<Untagged>, String> {
        let tag = self.tag();
        self.conn.write_line(&format!("{tag} {command}"))?;
        self.finish(&tag, what)
    }

    fn finish(&mut self, tag: &str, what: &str) -> Result<Vec<Untagged>, String> {
        let mut answers = Vec::new();
        let tagged = format!("{tag} ");
        loop {
            let mut line = self.conn.read_line()?;
            if let Some(status) = line.strip_prefix(&tagged) {
                return if status.starts_with("OK") {
                    Ok(answers)
                } else {
                    Err(format!(
                        "the mail server refused to {what}: {}",
                        self.conn.said(status)
                    ))
                };
            }
            let mut answer = Untagged::default();
            // A line ending in {n} has n bytes after it, then the rest of the same answer.
            while let Some(size) = literal_size(&line) {
                if size > LITERAL_MAX {
                    return Err("a message on the mail server is too large to read".into());
                }
                answer.text.push_str(&line);
                answer.literals.push(self.conn.read_exact(size)?);
                line = self.conn.read_line()?;
            }
            answer.text.push_str(&line);
            if let Some(text) = answer.text.strip_prefix("* ") {
                answer.text = text.to_string();
                answers.push(answer);
            }
        }
    }

    /// The ids (UIDs) of the messages sent to `address` (its To or Cc).
    pub(crate) fn search_to(&mut self, address: &str) -> Result<Vec<u32>, String> {
        let address = clean_address(address)?;
        let answers = self.run(
            &format!("UID SEARCH OR TO {0} CC {0}", quoted(address)),
            "search the folder",
        )?;
        Ok(answers
            .iter()
            .filter_map(|a| a.text.strip_prefix("SEARCH"))
            .flat_map(|ids| {
                ids.split_whitespace()
                    .filter_map(|id| id.parse().ok())
                    .collect::<Vec<u32>>()
            })
            .collect())
    }

    /// The headers of messages `uids`, each with its UID.
    pub(crate) fn headers(&mut self, uids: &[u32]) -> Result<Vec<(u32, Vec<u8>)>, String> {
        if uids.is_empty() {
            return Ok(Vec::new());
        }
        let answers = self.run(&format!("UID FETCH {} (UID BODY.PEEK[HEADER.FIELDS (FROM TO CC DELIVERED-TO SUBJECT DATE)])", set(uids)), "read the messages")?;
        Ok(answers
            .into_iter()
            .filter_map(|a| Some((uid_in(&a.text)?, a.literals.into_iter().next()?)))
            .collect())
    }

    /// The whole message `uid` as it came, without marking it read.
    pub(crate) fn message(&mut self, uid: u32) -> Result<Option<Vec<u8>>, String> {
        let answers = self.run(
            &format!("UID FETCH {uid} (UID BODY.PEEK[])"),
            "read the message",
        )?;
        Ok(answers
            .into_iter()
            .find(|a| uid_in(&a.text) == Some(uid))
            .and_then(|a| a.literals.into_iter().next()))
    }

    /// Removes messages `uids`: marked deleted, and removed for good where the server can remove only these (UIDPLUS). Without
    /// it they stay marked: a plain EXPUNGE would also remove other messages the owner marked.
    pub(crate) fn remove(&mut self, uids: &[u32]) -> Result<(), String> {
        if uids.is_empty() {
            return Ok(());
        }
        let set = set(uids);
        self.run(
            &format!("UID STORE {set} +FLAGS.SILENT (\\Deleted)"),
            "remove the messages",
        )?;
        if self.capabilities.iter().any(|c| c == "UIDPLUS") {
            self.run(&format!("UID EXPUNGE {set}"), "remove the messages")?;
        }
        Ok(())
    }

    pub(crate) fn logout(mut self) {
        let _ = self.run("LOGOUT", "sign out");
    }
}

fn set(uids: &[u32]) -> String {
    uids.iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

/// The `UID n` inside a FETCH answer.
fn uid_in(text: &str) -> Option<u32> {
    let upper = text.to_ascii_uppercase();
    let at = upper.find("UID ")?;
    text[at + 4..]
        .split(|c: char| !c.is_ascii_digit())
        .next()?
        .parse()
        .ok()
}

#[cfg(test)]
#[path = "wire_tests.rs"]
mod tests;
