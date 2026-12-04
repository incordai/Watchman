// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use super::*;

#[test]
fn reads_a_plain_message_with_folded_headers() {
    let raw = b"From: App <no-reply@app.example>\r\nSubject: Verify\r\n your email\r\nDate: Sun, 22 Nov 2026 10:00:00 +0000\r\n\r\nYour code is 482913.\r\n";
    let got = parse(raw);
    assert_eq!(got.from, "App <no-reply@app.example>");
    assert_eq!(got.subject, "Verify your email");
    assert_eq!(got.date, "Sun, 22 Nov 2026 10:00:00 +0000");
    assert_eq!(got.text.trim(), "Your code is 482913.");
}

#[test]
fn reads_encoded_words_in_base64_and_quoted_printable_and_joins_neighbours() {
    assert_eq!(decode_words("=?UTF-8?B?Q2Fmw6k=?= login"), "Café login");
    assert_eq!(decode_words("=?iso-8859-1?Q?Caf=E9_ok?="), "Café ok");
    assert_eq!(decode_words("=?utf-8?Q?a?= =?utf-8?Q?b?="), "ab");
    assert_eq!(decode_words("plain =? not a word"), "plain =? not a word");
}

#[test]
fn takes_the_text_and_html_parts_of_a_multipart_message_and_skips_attachments() {
    let raw = concat!(
        "From: a@app.example\r\nSubject: Hi\r\nContent-Type: multipart/mixed; boundary=\"outer\"\r\n\r\n",
        "--outer\r\nContent-Type: multipart/alternative; boundary=inner\r\n\r\n",
        "--inner\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n",
        "Caf=C3=A9 code 7319=\r\n02\r\n",
        "--inner\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n",
        "PHA+SGk8L3A+\r\n",
        "--inner--\r\n",
        "--outer\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=x.txt\r\n\r\nATTACHED\r\n",
        "--outer--\r\n",
    );
    let got = parse(raw.as_bytes());
    assert_eq!(got.text, "Café code 731902");
    assert_eq!(got.html, "<p>Hi</p>");
    assert!(!got.text.contains("ATTACHED"));
}

#[test]
fn a_header_fetch_gives_sender_subject_and_date() {
    let got =
        parse_headers(b"Subject: =?utf-8?B?UmVzZXQ=?=\r\nFrom: Acme <help@acme.example>\r\n\r\n");
    assert_eq!(
        (got.from.as_str(), got.subject.as_str()),
        ("Acme <help@acme.example>", "Reset")
    );
}

#[test]
fn a_broken_message_reads_as_what_can_be_read_and_never_panics() {
    for raw in [
        &b""[..],
        b"no headers at all",
        b"Content-Type: multipart/mixed\r\n\r\nno boundary",
        b"Content-Transfer-Encoding: base64\r\n\r\n!!!",
        b"Subject: =?x?Q?=Z",
    ] {
        let _ = parse(raw);
    }
    let deep = "Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n".repeat(20);
    let _ = parse(deep.as_bytes());
}
