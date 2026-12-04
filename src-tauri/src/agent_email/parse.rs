// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! WHAT AN AGENT IS GIVEN OF AN EMAIL: its plain text, the links in it and any one-time code (the owner, 2026-11-22: an inbox
//! for an agent's login and auth tests). An email is attacker-writable, so everything here only READS and shortens it; what
//! comes out is data, and `agentTools.ts` marks it untrusted the way a page's text is (`PAGE_DATA_NOTE`).
//!
//! Called by `agent_email/mod.rs` (`Received::of`) for each message either backend (`internet.rs`, `local.rs`) returns; calls
//! nothing. Sibling: `web_reader.rs` and `src/features/chat/model/research/text.ts` turn a page's markup into text for the
//! chat's research; this one is for mail, with its links and codes kept apart.

/// A message's time as milliseconds since 1970: a service's RFC 3339 time or a mail's RFC 2822 `Date`; 0 when it cannot be read.
pub(crate) fn time_ms(text: &str) -> u64 {
    use time::format_description::well_known::{Rfc2822, Rfc3339};
    let text = text.trim();
    // A `Date` may end in a comment: `+0000 (UTC)`.
    let bare = text.split(" (").next().unwrap_or(text);
    time::OffsetDateTime::parse(text, &Rfc3339)
        .or_else(|_| time::OffsetDateTime::parse(bare, &Rfc2822))
        .ok()
        .and_then(|at| u64::try_from(at.unix_timestamp_nanos() / 1_000_000).ok())
        .unwrap_or(0)
}

/// The longest text handed back, in characters: a message is read, not archived.
pub(crate) const TEXT_MAX: usize = 8_000;
/// The most links handed back.
pub(crate) const LINKS_MAX: usize = 25;
/// The most one-time codes handed back.
pub(crate) const CODES_MAX: usize = 5;

/// An email's HTML as plain text: scripts, styles, the head and comments dropped, block tags as line breaks, the rest of the
/// tags dropped, entities decoded, blank runs collapsed.
pub(crate) fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let lower = html.to_ascii_lowercase();
    let bytes = html.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'<' {
            // Copy up to the next tag, whole characters.
            let next = html[i..].find('<').map_or(html.len(), |at| i + at);
            out.push_str(&html[i..next]);
            i = next;
            continue;
        }
        if lower[i..].starts_with("<!--") {
            i = lower[i..].find("-->").map_or(html.len(), |end| i + end + 3);
            continue;
        }
        // A tag starts with a letter, `/` or `!`; a `<` with no end, or one followed by anything else, is text.
        let tag_start = bytes
            .get(i + 1)
            .is_some_and(|next| next.is_ascii_alphabetic() || matches!(next, b'/' | b'!'));
        let Some(end) = html[i..].find('>').map(|at| i + at).filter(|_| tag_start) else {
            out.push('<');
            i += 1;
            continue;
        };
        let tag = &lower[i + 1..end];
        let name: String = tag
            .trim_start_matches('/')
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect();
        let closing = tag.starts_with('/');
        if !closing && matches!(name.as_str(), "script" | "style" | "head" | "title") {
            let close = format!("</{name}");
            i = lower[end..].find(&close).map_or(html.len(), |at| end + at);
            // Skip the closing tag itself.
            i = html[i..].find('>').map_or(html.len(), |at| i + at + 1);
            continue;
        }
        if matches!(
            name.as_str(),
            "br" | "p"
                | "div"
                | "tr"
                | "li"
                | "ul"
                | "ol"
                | "table"
                | "h1"
                | "h2"
                | "h3"
                | "h4"
                | "h5"
                | "h6"
                | "blockquote"
                | "hr"
                | "section"
                | "article"
                | "header"
                | "footer"
        ) {
            // One line break between blocks, however many tags close and open there.
            if !out.ends_with('\n') {
                out.push('\n');
            }
        } else if matches!(name.as_str(), "td" | "th") && closing {
            out.push(' ');
        }
        i = end + 1;
    }
    tidy(&decode_entities(&out))
}

/// `text` with each line trimmed, no more than one blank line in a row, and the whole cut to [`TEXT_MAX`].
pub(crate) fn tidy(text: &str) -> String {
    let mut out = String::new();
    let mut blank = 0;
    for line in text.replace('\r', "").lines() {
        let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if line.is_empty() {
            blank += 1;
            if blank > 1 || out.is_empty() {
                continue;
            }
        } else {
            blank = 0;
        }
        out.push_str(&line);
        out.push('\n');
    }
    let out = out.trim_end().to_string();
    if out.chars().count() > TEXT_MAX {
        let cut: String = out.chars().take(TEXT_MAX).collect();
        return format!("{cut}\n[cut]");
    }
    out
}

/// The named and numbered entities mail uses.
fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        let decoded = after
            .find(';')
            .filter(|end| *end <= 8)
            .and_then(|end| entity(&after[..end]).map(|c| (c, end)));
        match decoded {
            Some((c, end)) => {
                out.push(c);
                rest = &after[end + 1..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn entity(name: &str) -> Option<char> {
    match name {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        _ => {
            let number = name.strip_prefix('#')?;
            let code = match number.strip_prefix(['x', 'X']) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => number.parse().ok()?,
            };
            char::from_u32(code).filter(|c| !c.is_control() || *c == '\n')
        }
    }
}

/// The web addresses in a message: every `href` of its HTML and every address written out in its text, `http` and `https` only,
/// each once, in the order they appear, at most [`LINKS_MAX`]. A link in a mail is attacker-written: it is handed back as text for
/// the agent to judge, never opened here.
pub(crate) fn links_in(text: &str, html: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut add = |raw: &str| {
        let url = decode_entities(raw.trim())
            .trim_end_matches(['.', ',', ';', ':', ')', '>', ']', '\'', '"'])
            .to_string();
        let lower = url.to_ascii_lowercase();
        let web = (lower.starts_with("http://") && url.len() > 7)
            || (lower.starts_with("https://") && url.len() > 8);
        if web
            && !url.chars().any(char::is_whitespace)
            && !found.contains(&url)
            && found.len() < LINKS_MAX
        {
            found.push(url);
        }
    };
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find("href") {
        let start = from + at + 4;
        from = start;
        let rest = html[start..].trim_start();
        let Some(rest) = rest.strip_prefix('=') else {
            continue;
        };
        let rest = rest.trim_start();
        let (quote, body) = match rest.chars().next() {
            Some(q @ ('"' | '\'')) => (Some(q), &rest[1..]),
            _ => (None, rest),
        };
        let end = match quote {
            Some(q) => body.find(q),
            None => body.find(|c: char| c.is_whitespace() || c == '>'),
        };
        if let Some(end) = end {
            add(&body[..end]);
        }
    }
    for body in [text, &html_to_text(html)] {
        for word in body.split(|c: char| c.is_whitespace() || c == '<' || c == '"') {
            if let Some(at) = word.to_ascii_lowercase().find("http") {
                add(&word[at..]);
            }
        }
    }
    found
}

/// Words that say a number nearby is a code to type.
const CODE_WORDS: [&str; 12] = [
    "code",
    "otp",
    "passcode",
    "pin",
    "verification",
    "verify",
    "one-time",
    "one time",
    "security",
    "confirm",
    "token",
    "password",
];

/// The one-time codes in a message, most likely first, at most [`CODES_MAX`]. A number of 4 to 8 digits (a 6 or 8 digit one may be
/// written in groups, `123 456`, `123-456`) beside one of [`CODE_WORDS`] on its line or the line before; failing that, the only
/// 6-digit number in a short message. Years, and numbers inside a longer run of digits or letters, are not codes.
pub(crate) fn one_time_codes(text: &str) -> Vec<String> {
    let lines: Vec<&str> = text.lines().collect();
    let mut near: Vec<String> = Vec::new();
    let mut lonely: Vec<String> = Vec::new();
    for (n, line) in lines.iter().enumerate() {
        let context =
            format!("{} {}", if n > 0 { lines[n - 1] } else { "" }, line).to_ascii_lowercase();
        let keyed = CODE_WORDS.iter().any(|w| context.contains(w));
        for number in numbers_in(line) {
            let digits = number.chars().filter(char::is_ascii_digit).count();
            let year = digits == 4
                && number
                    .parse::<u32>()
                    .is_ok_and(|y| (1900..=2100).contains(&y));
            if keyed && (4..=8).contains(&digits) && (!year || introduced_as_code(line, &number)) {
                if !near.contains(&number) {
                    near.push(number);
                }
            } else if digits == 6 && !lonely.contains(&number) {
                lonely.push(number);
            }
        }
    }
    let mut out = near;
    if out.is_empty() && lonely.len() == 1 && text.chars().count() < 1_200 {
        out = lonely;
    }
    out.truncate(CODES_MAX);
    out
}

/// Whether a code word directly introduces `number` on `line` (`code: 2026`, `your OTP is 2026`): the only way a number shaped like
/// a year is taken for a code.
fn introduced_as_code(line: &str, number: &str) -> bool {
    let Some(at) = line.find(number) else {
        return false;
    };
    let before = line[..at]
        .trim_end()
        .trim_end_matches([':', '-'])
        .trim_end()
        .to_ascii_lowercase();
    let before = before
        .strip_suffix(" is")
        .unwrap_or(&before)
        .trim_end()
        .trim_end_matches([':', '-'])
        .trim_end();
    ["code", "otp", "pin", "passcode"]
        .iter()
        .any(|w| before.ends_with(w))
}

/// The standalone numbers of a line as typed: a run of digits (4 to 8), or two or three groups of digits split by one space or
/// dash that make 6 or 8 digits, none of them part of a longer word or number.
fn numbers_in(line: &str) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if !chars[i].is_ascii_digit()
            || (i > 0
                && (chars[i - 1].is_ascii_alphanumeric()
                    || matches!(chars[i - 1], '#' | '.' | ',')))
        {
            i += 1;
            continue;
        }
        // A run of digits, then up to two more groups after a single space or dash.
        let mut end = i;
        let mut groups = 0;
        let mut shortest = usize::MAX;
        let mut shown = String::new();
        loop {
            let start = end;
            while end < chars.len() && chars[end].is_ascii_digit() {
                end += 1;
            }
            if end == start {
                break;
            }
            shown.extend(&chars[start..end]);
            shortest = shortest.min(end - start);
            groups += 1;
            if groups < 3
                && end + 1 < chars.len()
                && matches!(chars[end], ' ' | '-')
                && chars[end + 1].is_ascii_digit()
            {
                shown.push(chars[end]);
                end += 1;
            } else {
                break;
            }
        }
        let trailing_ok = end >= chars.len()
            || !(chars[end].is_ascii_alphanumeric()
                || matches!(chars[end], '.' | ',')
                    && chars.get(end + 1).is_some_and(char::is_ascii_digit));
        let digits = shown.chars().filter(char::is_ascii_digit).count();
        let grouped = groups > 1;
        // Groups of at least three digits, so a date ("10 2026") or a phone's tail is not read as a code.
        let shape_ok = if grouped {
            matches!(digits, 6 | 8) && shortest >= 3
        } else {
            (4..=8).contains(&digits)
        };
        if trailing_ok && shape_ok {
            out.push(shown);
        }
        i = end.max(i + 1);
    }
    out
}

#[cfg(test)]
#[path = "parse_tests.rs"]
mod tests;
