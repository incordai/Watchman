// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use super::*;

#[test]
fn turns_html_into_plain_text_with_line_breaks_for_blocks() {
    let html = "<html><head><title>Hi</title><style>p{color:red}</style></head><body><h1>Welcome</h1><p>Confirm your <b>account</b>.</p><div>Thanks<br>The team</div></body></html>";
    assert_eq!(
        html_to_text(html),
        "Welcome\nConfirm your account.\nThanks\nThe team"
    );
}

#[test]
fn drops_scripts_styles_and_comments_whole() {
    let html =
        "<p>a</p><script>alert('x')</script><!-- hidden <b>note</b> --><style>.x{}</style><p>b</p>";
    assert_eq!(html_to_text(html), "a\nb");
}

#[test]
fn decodes_the_entities_mail_uses() {
    assert_eq!(
        html_to_text("<p>Tom &amp; Jerry &lt;3 &quot;you&quot; &#65;&#x42; a&nbsp;b</p>"),
        "Tom & Jerry <3 \"you\" AB a b"
    );
}

#[test]
fn leaves_an_unknown_entity_and_a_stray_angle_bracket_as_text() {
    assert_eq!(html_to_text("<p>5 < 6 &bogus; &</p>"), "5 < 6 &bogus; &");
}

#[test]
fn keeps_multibyte_text_whole() {
    assert_eq!(html_to_text("<p>Código: 123456 ✓</p>"), "Código: 123456 ✓");
}

#[test]
fn collapses_blank_runs_and_cuts_a_very_long_text() {
    assert_eq!(tidy("a\n\n\n\n  b   c \r\n"), "a\n\nb c");
    let long = "x".repeat(TEXT_MAX + 50);
    let cut = tidy(&long);
    assert!(cut.ends_with("[cut]"));
    assert_eq!(cut.chars().count(), TEXT_MAX + "\n[cut]".chars().count());
}

#[test]
fn finds_the_links_of_a_html_mail_in_order_without_repeats() {
    let html = r#"<a href="https://app.example/verify?t=abc&amp;u=1">Verify</a> <a HREF='http://app.example/help'>Help</a> <a href=https://app.example/x>x</a> <a href="https://app.example/verify?t=abc&amp;u=1">again</a>"#;
    assert_eq!(
        links_in("", html),
        vec![
            "https://app.example/verify?t=abc&u=1",
            "http://app.example/help",
            "https://app.example/x"
        ]
    );
}

#[test]
fn finds_a_link_written_out_in_plain_text_and_trims_the_punctuation_after_it() {
    let text = "Open https://app.example/reset/9f3. Or (http://app.example/alt), thanks.";
    assert_eq!(
        links_in(text, ""),
        vec!["https://app.example/reset/9f3", "http://app.example/alt"]
    );
}

#[test]
fn hands_back_web_links_only() {
    let html = r#"<a href="javascript:alert(1)">x</a><a href="mailto:a@app.example">m</a><a href="ftp://app.example/f">f</a><a href="data:text/html,x">d</a><a href="https://">empty</a>"#;
    assert!(links_in("", html).is_empty());
}

#[test]
fn hands_back_no_more_than_the_most_links() {
    let html: String = (0..LINKS_MAX + 10)
        .map(|n| format!("<a href=\"https://app.example/{n}\">l</a>"))
        .collect();
    assert_eq!(links_in("", &html).len(), LINKS_MAX);
}

#[test]
fn finds_a_code_beside_a_word_that_says_it_is_one() {
    assert_eq!(
        one_time_codes("Your verification code is 482913. It expires in 10 minutes."),
        vec!["482913"]
    );
    assert_eq!(one_time_codes("Use OTP 7731 to log in"), vec!["7731"]);
    assert_eq!(one_time_codes("Security code:\n123456"), vec!["123456"]);
}

#[test]
fn reads_a_code_written_in_groups() {
    assert_eq!(one_time_codes("Your code: 123 456"), vec!["123 456"]);
    assert_eq!(one_time_codes("Your code: 123-456"), vec!["123-456"]);
}

#[test]
fn takes_the_only_six_digit_number_of_a_short_mail_without_a_keyword() {
    assert_eq!(one_time_codes("Hello!\n\n654321\n\nBye"), vec!["654321"]);
}

#[test]
fn does_not_take_a_year_a_long_number_an_order_id_or_a_price_for_a_code() {
    assert!(one_time_codes("Copyright 2026 Example Inc. Your code will arrive later.").is_empty());
    assert!(one_time_codes("Your code is ABC1234567890").is_empty());
    assert!(one_time_codes("Order #482913 shipped").is_empty());
    assert!(one_time_codes("Total $1234.56 for the code book").is_empty());
    assert!(one_time_codes("Call 5551234567 for a code").is_empty());
    assert!(one_time_codes("Date 10 2026 code").is_empty());
}

#[test]
fn takes_a_year_shaped_number_only_when_a_code_word_introduces_it() {
    assert_eq!(one_time_codes("Your code is 2026"), vec!["2026"]);
    assert_eq!(one_time_codes("PIN: 1999"), vec!["1999"]);
    assert!(one_time_codes("Verify before 2026 ends").is_empty());
}

#[test]
fn does_not_guess_when_a_long_mail_has_a_six_digit_number_and_no_keyword() {
    let mail = format!("{} 482913 {}", "word ".repeat(300), "word ".repeat(10));
    assert!(one_time_codes(&mail).is_empty());
}

#[test]
fn does_not_guess_when_two_six_digit_numbers_have_no_keyword() {
    assert!(one_time_codes("111111 and 222222").is_empty());
}

#[test]
fn hands_back_each_code_once_and_no_more_than_the_most() {
    assert_eq!(one_time_codes("code 111111\ncode 111111"), vec!["111111"]);
    let many: String = (0..CODES_MAX + 4)
        .map(|n| format!("code {}\n", 100_000 + n))
        .collect();
    assert_eq!(one_time_codes(&many).len(), CODES_MAX);
}
