// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! `watchman-cli`: a console program, so a terminal waits for it and sees its
//! output and exit code. (The app itself is a windowed program on Windows.)

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut out = std::io::stdout();
    std::process::exit(watchman_lib::runtime::cli::run(&args, None, &mut out));
}
