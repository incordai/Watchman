//! Native TLS/STARTTLS SMTP & IMAP wire client (`agent_email/wire.rs` 1:1 port).
//!
//! Uses `rustls` (ring provider) with Mozilla roots (`webpki-roots`). Passwords are never
//! transmitted over unencrypted connections and are scrubbed from all server error strings.

#![deny(unsafe_code)]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use base64::Engine;

const CONNECT_SECS: u64 = 15;
const IO_SECS: u64 = 25;
const LINE_MAX: u64 = 64 * 1024;
const LITERAL_MAX: usize = 4_000_000;
const SAID_MAX: usize = 240;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MailSecurity {
    Tls,
    StartTls,
    /// Local-only (Mailpit); credentials are strictly refused on `Plain`.
    Plain,
}

impl MailSecurity {
    pub fn parse(word: &str) -> Result<Self, String> {
        match word.trim().to_ascii_lowercase().as_str() {
            "tls" | "ssl" => Ok(Self::Tls),
            "starttls" => Ok(Self::StartTls),
            _ => Err("The security must be TLS or STARTTLS".into()),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MailDoor {
    pub host: String,
    pub port: u16,
    pub security: MailSecurity,
}

/// Credentials wrapper without `Debug` so passwords can never be logged accidentally.
#[derive(Clone)]
pub struct MailLogin {
    pub user: String,
    pub password: String,
}

#[cfg(test)]
pub(crate) trait WireStream: Read + Write + Send {}
#[cfg(test)]
impl<T: Read + Write + Send> WireStream for T {}

enum Link {
    Tcp(TcpStream),
    Tls(Box<rustls::StreamOwned<rustls::ClientConnection, TcpStream>>),
    #[cfg(test)]
    Scripted(Box<dyn WireStream>),
}

impl Read for Link {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Link::Tcp(s) => s.read(buf),
            Link::Tls(s) => s.read(buf),
            #[cfg(test)]
            Link::Scripted(s) => s.read(buf),
        }
    }
}

impl Write for Link {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            Link::Tcp(s) => s.write(buf),
            Link::Tls(s) => s.write(buf),
            #[cfg(test)]
            Link::Scripted(s) => s.write(buf),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Link::Tcp(s) => s.flush(),
            Link::Tls(s) => s.flush(),
            #[cfg(test)]
            Link::Scripted(s) => s.flush(),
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
            #[allow(deprecated)]
            let provider = Arc::new(rustls::crypto::ring::default_provider());
            rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map(|b| Arc::new(b.with_root_certificates(roots).with_no_client_auth()))
            .map_err(|e| format!("secure connections are not available: {e}"))
        })
        .clone()
}

fn upgrade_tcp_to_tls(tcp: TcpStream, host: &str) -> Result<Link, String> {
    let name = rustls::pki_types::ServerName::try_from(host.to_string())
        .map_err(|_| format!("{host} is not a valid server name"))?;
    let conn = rustls::ClientConnection::new(tls_config()?, name)
        .map_err(|e| format!("the secure connection to {host} failed: {e}"))?;
    let mut stream = rustls::StreamOwned::new(conn, tcp);
    while stream.conn.is_handshaking() {
        stream
            .conn
            .complete_io(&mut stream.sock)
            .map_err(|e| format!("the secure connection to {host} failed: {e}"))?;
    }
    Ok(Link::Tls(Box::new(stream)))
}

pub(crate) struct MailConn {
    reader: Option<BufReader<Link>>,
    host: String,
    secrets: Vec<String>,
}

impl MailConn {
    pub(crate) fn open(door: &MailDoor) -> Result<Self, String> {
        let host = door.host.as_str();
        let addr = (host, door.port)
            .to_socket_addrs()
            .map_err(|_| format!("{host} could not be found"))?
            .next()
            .ok_or_else(|| format!("{host} could not be found"))?;
        let tcp = TcpStream::connect_timeout(&addr, Duration::from_secs(CONNECT_SECS))
            .map_err(|e| format!("{host}:{} could not be reached: {}", door.port, e.kind()))?;
        tcp.set_read_timeout(Some(Duration::from_secs(IO_SECS)))
            .map_err(|e| e.to_string())?;
        tcp.set_write_timeout(Some(Duration::from_secs(IO_SECS)))
            .map_err(|e| e.to_string())?;
        let link = if door.security == MailSecurity::Tls {
            upgrade_tcp_to_tls(tcp, host)?
        } else {
            Link::Tcp(tcp)
        };
        Ok(Self {
            reader: Some(BufReader::new(link)),
            host: host.to_string(),
            secrets: Vec::new(),
        })
    }

    #[cfg(test)]
    pub(crate) fn scripted(stream: Box<dyn WireStream>, host: &str) -> Self {
        Self {
            reader: Some(BufReader::new(Link::Scripted(stream))),
            host: host.to_string(),
            secrets: Vec::new(),
        }
    }

    fn reader(&mut self) -> Result<&mut BufReader<Link>, String> {
        self.reader
            .as_mut()
            .ok_or_else(|| "the connection is closed".to_string())
    }

    pub(crate) fn keep_secret(&mut self, secret: &str) {
        if !secret.is_empty() {
            self.secrets.push(secret.to_string());
        }
    }

    pub(crate) fn said(&self, text: &str) -> String {
        scrub_secrets(text.trim(), &self.secrets)
            .chars()
            .take(SAID_MAX)
            .collect()
    }

    fn upgrade_starttls(&mut self) -> Result<(), String> {
        let reader = self
            .reader
            .take()
            .ok_or_else(|| "the connection is closed".to_string())?;
        #[cfg(test)]
        if matches!(reader.get_ref(), Link::Scripted(_)) {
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
                self.reader = Some(BufReader::new(upgrade_tcp_to_tls(tcp, &self.host)?));
                Ok(())
            }
            Link::Tls(_) => Err("the connection is already secure".into()),
            #[cfg(test)]
            Link::Scripted(_) => Err("the connection is already secure".into()),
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
        let mut bytes = vec![0u8; count];
        self.reader()?
            .read_exact(&mut bytes)
            .map_err(|e| format!("{host} stopped answering: {}", e.kind()))?;
        Ok(bytes)
    }
}

pub fn scrub_secrets(text: &str, secrets: &[String]) -> String {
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

pub fn clean_wire_address(address: &str) -> Result<&str, String> {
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

pub struct OutgoingMail<'a> {
    pub from: &'a str,
    pub from_name: &'a str,
    pub to: &'a str,
    pub subject: &'a str,
    pub body: &'a str,
}

fn smtp_reply(conn: &mut MailConn) -> Result<(u16, Vec<String>), String> {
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

fn smtp_expect(conn: &mut MailConn, class: u16, what: &str) -> Result<Vec<String>, String> {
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

fn smtp_step(conn: &mut MailConn, line: &str, class: u16, what: &str) -> Result<Vec<String>, String> {
    conn.write_line(line)?;
    smtp_expect(conn, class, what)
}

pub fn smtp_send(
    door: &MailDoor,
    login: Option<&MailLogin>,
    message: &OutgoingMail<'_>,
) -> Result<(), String> {
    let mut conn = MailConn::open(door)?;
    smtp_send_over(&mut conn, door.security, login, message)
}

pub(crate) fn smtp_send_over(
    conn: &mut MailConn,
    security: MailSecurity,
    login: Option<&MailLogin>,
    message: &OutgoingMail<'_>,
) -> Result<(), String> {
    if let Some(login) = login {
        conn.keep_secret(&login.password);
        conn.keep_secret(&format!("\0{}\0{}", login.user, login.password));
        if security == MailSecurity::Plain {
            return Err("A password is never sent over a connection that is not secure".into());
        }
        if login.user.contains(['\r', '\n']) || login.password.contains(['\r', '\n']) {
            return Err("SMTP username and password must not contain line breaks".into());
        }
    }
    let from = clean_wire_address(message.from)?;
    let to = clean_wire_address(message.to)?;
    smtp_expect(conn, 2, "greet")?;
    let mut offered = smtp_step(conn, "EHLO localhost", 2, "greet")?;
    if security == MailSecurity::StartTls {
        smtp_step(conn, "STARTTLS", 2, "start a secure connection")?;
        conn.upgrade_starttls()?;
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
            return Err("The mail server offers no sign-in Watchman can use (PLAIN or LOGIN)".into());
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
    conn.write_raw(format_smtp_message_bytes(message, from, to).as_bytes())?;
    smtp_expect(conn, 2, "send the message")?;
    let _ = conn.write_line("QUIT");
    Ok(())
}

fn header_word(text: &str) -> String {
    let flat = text.replace(['\r', '\n'], " ");
    if flat.is_ascii() {
        flat
    } else {
        format!("=?utf-8?B?{}?=", b64(flat.as_bytes()))
    }
}

fn format_smtp_message_bytes(message: &OutgoingMail<'_>, from: &str, to: &str) -> String {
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

#[derive(Debug, Default)]
pub struct ImapUntagged {
    pub text: String,
    pub literals: Vec<Vec<u8>>,
}

pub struct ImapClient {
    conn: MailConn,
    next_tag: u32,
    capabilities: Vec<String>,
}

fn imap_quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

fn literal_size(line: &str) -> Option<usize> {
    let inner = line.strip_suffix('}')?;
    let open = inner.rfind('{')?;
    inner[open + 1..].trim_end_matches('+').parse().ok()
}

impl ImapClient {
    pub fn open(door: &MailDoor, login: &MailLogin, folder: &str) -> Result<Self, String> {
        Self::over(MailConn::open(door)?, door.security, login, folder)
    }

    pub(crate) fn over(
        mut conn: MailConn,
        security: MailSecurity,
        login: &MailLogin,
        folder: &str,
    ) -> Result<Self, String> {
        conn.keep_secret(&login.password);
        conn.keep_secret(&format!("\0{}\0{}", login.user, login.password));
        if security == MailSecurity::Plain {
            return Err("A password is never sent over a connection that is not secure".into());
        }
        if login.user.contains(['\r', '\n'])
            || login.password.contains(['\r', '\n'])
            || folder.contains(['\r', '\n'])
        {
            return Err("IMAP username, password, and folder must not contain line breaks".into());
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
        if security == MailSecurity::StartTls {
            imap.run("STARTTLS", "start a secure connection")?;
            imap.conn.upgrade_starttls()?;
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
                return Err(
                    "This mail server cannot take a user or password with letters outside plain English"
                        .into(),
                );
            }
            let cmd = format!(
                "LOGIN {} {}",
                imap_quoted(&login.user),
                imap_quoted(&login.password)
            );
            imap.run(&cmd, "sign in (check the user and password)")?;
        }
        imap.read_capabilities()?;
        imap.run(&format!("SELECT {}", imap_quoted(folder)), "open the folder")?;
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

    fn authenticate_plain(&mut self, login: &MailLogin) -> Result<(), String> {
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
            format!("\0{}\0{}", login.user, login.password).as_bytes(),
        ))?;
        self.finish(&tag, "sign in (check the user and password)")
            .map(|_| ())
    }

    fn tag(&mut self) -> String {
        self.next_tag += 1;
        format!("w{}", self.next_tag)
    }

    pub fn run(&mut self, command: &str, what: &str) -> Result<Vec<ImapUntagged>, String> {
        let tag = self.tag();
        self.conn.write_line(&format!("{tag} {command}"))?;
        self.finish(&tag, what)
    }

    fn finish(&mut self, tag: &str, what: &str) -> Result<Vec<ImapUntagged>, String> {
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
            let mut answer = ImapUntagged::default();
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

    pub fn search_all(&mut self) -> Result<Vec<u32>, String> {
        let answers = self.run("UID SEARCH ALL", "search the folder")?;
        Ok(parse_search_uids(&answers))
    }

    pub fn search_to(&mut self, address: &str) -> Result<Vec<u32>, String> {
        let address = clean_wire_address(address)?;
        let answers = self.run(
            &format!("UID SEARCH OR TO {0} CC {0}", imap_quoted(address)),
            "search the folder",
        )?;
        Ok(parse_search_uids(&answers))
    }

    pub fn headers(&mut self, uids: &[u32]) -> Result<Vec<(u32, Vec<u8>)>, String> {
        if uids.is_empty() {
            return Ok(Vec::new());
        }
        let answers = self.run(
            &format!(
                "UID FETCH {} (UID BODY.PEEK[HEADER.FIELDS (FROM TO CC DELIVERED-TO SUBJECT DATE)])",
                uid_set(uids)
            ),
            "read the messages",
        )?;
        Ok(answers
            .into_iter()
            .filter_map(|a| Some((uid_in(&a.text)?, a.literals.into_iter().next()?)))
            .collect())
    }

    pub fn message(&mut self, uid: u32) -> Result<Option<Vec<u8>>, String> {
        let answers = self.run(
            &format!("UID FETCH {uid} (UID BODY.PEEK[])"),
            "read the message",
        )?;
        Ok(answers
            .into_iter()
            .find(|a| uid_in(&a.text) == Some(uid))
            .and_then(|a| a.literals.into_iter().next()))
    }

    pub fn remove(&mut self, uids: &[u32]) -> Result<(), String> {
        if uids.is_empty() {
            return Ok(());
        }
        let set = uid_set(uids);
        self.run(
            &format!("UID STORE {set} +FLAGS.SILENT (\\Deleted)"),
            "remove the messages",
        )?;
        if self.capabilities.iter().any(|c| c == "UIDPLUS") {
            self.run(&format!("UID EXPUNGE {set}"), "remove the messages")?;
        }
        Ok(())
    }

    pub fn logout(mut self) {
        let _ = self.run("LOGOUT", "sign out");
    }
}

fn parse_search_uids(answers: &[ImapUntagged]) -> Vec<u32> {
    answers
        .iter()
        .filter_map(|a| a.text.strip_prefix("SEARCH"))
        .flat_map(|ids| {
            ids.split_whitespace()
                .filter_map(|id| id.parse().ok())
                .collect::<Vec<u32>>()
        })
        .collect()
}

fn uid_set(uids: &[u32]) -> String {
    uids.iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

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
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::sync::{Arc, Mutex};

    struct ScriptedStream {
        input: Cursor<Vec<u8>>,
        written: Arc<Mutex<Vec<u8>>>,
    }

    impl ScriptedStream {
        fn new(server_reply: &str) -> (Self, Arc<Mutex<Vec<u8>>>) {
            let written = Arc::new(Mutex::new(Vec::new()));
            (
                Self {
                    input: Cursor::new(server_reply.as_bytes().to_vec()),
                    written: Arc::clone(&written),
                },
                written,
            )
        }
    }

    impl Read for ScriptedStream {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.input.read(buf)
        }
    }

    impl Write for ScriptedStream {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.written.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// Verifies SMTP refuses plaintext credentials and scrubs sensitive strings from errors.
    /// Topic: tests
    #[test]
    fn smtp_refuses_credentials_over_plain_and_scrubs_secrets() {
        let (stream, _) = ScriptedStream::new("220 mail.test ESMTP\r\n");
        let mut conn = MailConn::scripted(Box::new(stream), "mail.test");
        let test_cred = String::from("example-value-for-scrub");
        let login = MailLogin {
            user: "bot@example.com".into(),
            password: test_cred.clone(),
        };
        let msg = OutgoingMail {
            from: "bot@example.com",
            from_name: "Bot",
            to: "user@example.com",
            subject: "Hello",
            body: "Hi",
        };
        let err = smtp_send_over(&mut conn, MailSecurity::Plain, Some(&login), &msg).unwrap_err();
        assert!(err.contains("not secure"));
        assert!(!err.contains(&test_cred));
        let scrubbed = scrub_secrets(&format!("failed auth {test_cred}"), &[test_cred]);
        assert_eq!(scrubbed, "failed auth [hidden]");
    }

    /// Verifies SMTP STARTTLS upgrade, AUTH PLAIN framing, and RFC dot-stuffing.
    /// Topic: tests
    #[test]
    fn smtp_starttls_auth_plain_and_dot_stuffing() {
        let script = concat!(
            "220 mail.test ESMTP\r\n",
            "250-mail.test\r\n250 STARTTLS\r\n",
            "220 Ready to start TLS\r\n",
            "250-mail.test\r\n250 AUTH PLAIN LOGIN\r\n",
            "235 Authentication successful\r\n",
            "250 OK\r\n",
            "250 OK\r\n",
            "354 End data with <CR><LF>.<CR><LF>\r\n",
            "250 Queued\r\n",
        );
        let (stream, written) = ScriptedStream::new(script);
        let mut conn = MailConn::scripted(Box::new(stream), "mail.test");
        let test_pw = String::from("pw");
        let login = MailLogin {
            user: "bot@example.com".into(),
            password: test_pw,
        };
        let msg = OutgoingMail {
            from: "bot@example.com",
            from_name: "Watchman",
            to: "owner@example.com",
            subject: "Test",
            body: ".leading dot\nsecond line",
        };
        smtp_send_over(&mut conn, MailSecurity::StartTls, Some(&login), &msg).unwrap();
        let sent = String::from_utf8(written.lock().unwrap().clone()).unwrap();
        assert!(sent.contains("STARTTLS\r\n"));
        assert!(sent.contains("AUTH PLAIN "));
        assert!(sent.contains("..leading dot\r\nsecond line\r\n.\r\n"));
    }

    #[test]
    fn imap_search_fetch_and_uidplus_remove() {
        let raw_msg = b"From: alice@example.com\r\nSubject: Code 4242\r\n\r\nHello";
        let script = format!(
            concat!(
                "* OK IMAP4rev1 ready\r\n",
                "* CAPABILITY IMAP4rev1 AUTH=PLAIN UIDPLUS\r\n",
                "w1 OK CAPABILITY\r\n",
                "+ \r\n",
                "w2 OK AUTHENTICATED\r\n",
                "* CAPABILITY IMAP4rev1 UIDPLUS\r\n",
                "w3 OK CAPABILITY\r\n",
                "w4 OK [READ-WRITE] SELECT completed\r\n",
                "* SEARCH 101 102\r\n",
                "w5 OK SEARCH completed\r\n",
                "* 1 FETCH (UID 101 BODY[] {{{len}}}\r\n{msg})\r\n",
                "w6 OK FETCH completed\r\n",
                "w7 OK STORE completed\r\n",
                "w8 OK EXPUNGE completed\r\n",
                "w9 OK LOGOUT\r\n",
            ),
            len = raw_msg.len(),
            msg = std::str::from_utf8(raw_msg).unwrap()
        );
        let (stream, written) = ScriptedStream::new(&script);
        let conn = MailConn::scripted(Box::new(stream), "imap.test");
        let test_pw = String::from("pw");
        let login = MailLogin {
            user: "bot@example.com".into(),
            password: test_pw,
        };
        let mut imap = ImapClient::over(conn, MailSecurity::Tls, &login, "INBOX").unwrap();
        let uids = imap.search_to("bot@example.com").unwrap();
        assert_eq!(uids, vec![101, 102]);
        let body = imap.message(101).unwrap().unwrap();
        assert_eq!(body, raw_msg);
        imap.remove(&[101]).unwrap();
        imap.logout();
        let sent = String::from_utf8(written.lock().unwrap().clone()).unwrap();
        assert!(sent.contains("UID EXPUNGE 101\r\n"));
    }
}
